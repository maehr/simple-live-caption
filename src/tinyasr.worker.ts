import type { TinyAsrRequest, TinyAsrResponse } from "./tinyasr-client";
import {
  applyEvents,
  CACHE_NAME,
  type Captions,
  EMPTY_CAPTIONS,
  type Language,
  MODEL_URLS,
  SAMPLE_RATE,
  type TinyAsrEvent,
} from "./tinyasr-events";
import wasmUrl from "./vendor/tinyasr.wasm?url";

// tsconfig uses the DOM lib, not WebWorker, so cast the worker global to the bits we use.
const ctx = self as unknown as {
  postMessage(message: TinyAsrResponse): void;
  onmessage: ((event: MessageEvent<TinyAsrRequest>) => void) | null;
};

// The C ABI of tinyasr.wasm. Pointers and handles are numbers; 0 means failure.
interface Wasm {
  memory: WebAssembly.Memory;
  tinyasr_version(): number;
  tinyasr_alloc(length: number): number;
  tinyasr_dealloc(pointer: number, length: number): void;
  tinyasr_load(model: number, modelLength: number, vad: number, vadLength: number, error: number, errorLength: number): number;
  tinyasr_clock(): number;
  tinyasr_session_new(
    model: number,
    language: number,
    clock: number,
    beam: number,
    lowCpu: number,
    error: number,
    errorLength: number,
  ): number;
  tinyasr_session_push(session: number, samples: number, count: number): number;
  tinyasr_session_finish(session: number): number;
  tinyasr_session_free(session: number): void;
  tinylid_load(model: number, modelLength: number): number;
  tinylid_set_vad(detector: number, vad: number, vadLength: number): number;
  tinylid_speech(detector: number, samples: number, count: number, speech: number): bigint;
  tinylid_detect(
    detector: number,
    samples: number,
    count: number,
    candidates: number,
    code: number,
    codeLength: number,
    probability: number,
  ): number;
}

const ABI_VERSION = 10;
const ERROR_LENGTH = 512;
// 0 is the library default (4). The demo uses 1, which is about 15% faster, but it drops more words at sentence starts.
const BEAM = 0;

// Speech needed to detect the language. In the test clips, 1 of 234 start points gives a wrong language. With 1 s, 7 are wrong.
const MIN_SPEECH = 1.5 * SAMPLE_RATE;
// Audio kept before the detection: without speech, and with too little speech.
const KEEP_SILENCE = 10 * SAMPLE_RATE;
const KEEP_SPEECH = 30 * SAMPLE_RATE;
const CANDIDATES = new TextEncoder().encode("en,de,fr,es,it,pt\0");
const CODE_LENGTH = 32;

let wasm: Wasm | null = null;
let models: Record<Language, number> | null = null;
let detector = 0;
let session = 0; // 0 until the language is known
let captions: Captions = EMPTY_CAPTIONS;
let waiting = new Float32Array(0); // audio from before the session
let unchecked = 0; // samples in `waiting` since the last speech check
let queue: Promise<unknown> = Promise.resolve();

ctx.onmessage = ({ data }) => {
  // Serialize: model state is order-sensitive, so each request finishes before the next.
  queue = queue.then(() => handle(data)).catch(() => {});
};

async function handle(request: TinyAsrRequest): Promise<void> {
  const { id } = request;
  try {
    let value: Captions | undefined;
    if (request.type === "load") await load(id);
    else if (request.type === "startStream") startStream(request.language);
    else if (request.type === "changeLanguage") value = changeLanguage(request.language);
    else value = pushAudio(new Float32Array(request.samples), request.flush);
    ctx.postMessage({ id, type: "result", value });
  } catch (error) {
    ctx.postMessage({ id, type: "error", message: errorMessage(error) });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function instantiate(): Promise<Wasm> {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error(`Could not load the speech engine: HTTP ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
    env: { now: () => performance.now() / 1000 },
  });
  const exports = instance.exports as unknown as Wasm;
  if (exports.tinyasr_version() !== ABI_VERSION) throw new Error("The speech engine has an unexpected version.");
  return exports;
}

async function load(id: number): Promise<void> {
  ctx.postMessage({ id, type: "status", message: "Starting the speech engine…" });
  wasm ??= await instantiate();

  const cache = "caches" in globalThis ? await caches.open(CACHE_NAME).catch(() => null) : null;
  const loaded = MODEL_URLS.map(() => 0);
  let lastPost = 0;
  const report = (force: boolean): void => {
    const now = performance.now();
    if (!force && now - lastPost < 100) return;
    lastPost = now;
    ctx.postMessage({ id, type: "bytes", loaded: loaded.reduce((sum, bytes) => sum + bytes, 0) });
  };
  const files = await Promise.all(
    MODEL_URLS.map((url, index) =>
      fetchCached(cache, url, (bytes) => {
        loaded[index] = bytes;
        report(false);
      }),
    ),
  );
  report(true);

  ctx.postMessage({ id, type: "status", message: "Loading the speech model…" });
  try {
    const [enEsItPt, frDe, vad, lid] = await Promise.all(files.map(gunzip));
    const en = loadModel(wasm, enEsItPt, vad);
    const de = loadModel(wasm, frDe, vad);
    detector = loadDetector(wasm, lid, vad);
    models = { en, es: en, it: en, pt: en, de, fr: de };
  } catch (error) {
    // A damaged file must not stay in the cache, and a trap can leave the instance unusable.
    await Promise.all(MODEL_URLS.map((url) => cache?.delete(url))).catch(() => {});
    wasm = null;
    throw error;
  }
}

async function fetchCached(
  cache: Cache | null,
  url: string,
  onProgress: (bytes: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const cached = await cache
    ?.match(url)
    .then((response) => response?.arrayBuffer())
    .catch(() => undefined);
  if (cached) {
    const bytes = new Uint8Array(cached);
    onProgress(bytes.length);
    return bytes;
  }

  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Model download failed: HTTP ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array<ArrayBuffer>);
    received += value.length;
    onProgress(received);
  }
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  // A cache failure, for example a full quota, only means a new download next time.
  await cache?.put(url, new Response(bytes)).catch(() => {});
  return bytes;
}

// A server can deliver the file already unpacked, so check the gzip magic number.
async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Memory can grow in any call, so create each view right before its use.
function copyIn(x: Wasm, bytes: Uint8Array): number {
  const pointer = x.tinyasr_alloc(bytes.length);
  if (!pointer) throw new Error("The speech engine is out of memory.");
  new Uint8Array(x.memory.buffer).set(bytes, pointer);
  return pointer;
}

function readString(x: Wasm, pointer: number): string {
  const memory = new Uint8Array(x.memory.buffer);
  return new TextDecoder().decode(memory.subarray(pointer, memory.indexOf(0, pointer)));
}

function loadModel(x: Wasm, modelBytes: Uint8Array, vadBytes: Uint8Array): number {
  const modelPointer = copyIn(x, modelBytes);
  const vadPointer = copyIn(x, vadBytes);
  const error = copyIn(x, new Uint8Array(ERROR_LENGTH));
  const handle = x.tinyasr_load(modelPointer, modelBytes.length, vadPointer, vadBytes.length, error, ERROR_LENGTH);
  const message = handle ? "" : readString(x, error);
  x.tinyasr_dealloc(modelPointer, modelBytes.length);
  x.tinyasr_dealloc(vadPointer, vadBytes.length);
  x.tinyasr_dealloc(error, ERROR_LENGTH);
  if (!handle) throw new Error(`Could not load the speech model: ${message || "unknown error"}`);
  return handle;
}

function loadDetector(x: Wasm, lidBytes: Uint8Array, vadBytes: Uint8Array): number {
  const lidPointer = copyIn(x, lidBytes);
  const vadPointer = copyIn(x, vadBytes);
  const handle = x.tinylid_load(lidPointer, lidBytes.length);
  const failed = !handle || x.tinylid_set_vad(handle, vadPointer, vadBytes.length) !== 0;
  x.tinyasr_dealloc(lidPointer, lidBytes.length);
  x.tinyasr_dealloc(vadPointer, vadBytes.length);
  if (failed) throw new Error("Could not load the language detection model.");
  return handle;
}

// Frees the session without finish, so no text of the old stream appears.
function freeSession(x: Wasm): void {
  const old = session;
  session = 0;
  if (old) x.tinyasr_session_free(old);
}

function startStream(language: Language | null = captions.language): void {
  if (wasm) freeSession(wasm);
  captions = { ...EMPTY_CAPTIONS, language };
  waiting = new Float32Array(0);
  unchecked = 0;
}

// Keeps `waiting`: without a session, its audio has no text yet and belongs to the new language.
function changeLanguage(language: Language | null): Captions {
  try {
    if (wasm && session) fold(wasm, wasm.tinyasr_session_finish(session));
    return captions;
  } finally {
    if (wasm) freeSession(wasm);
    captions = { ...EMPTY_CAPTIONS, language };
  }
}

// Returns null while there is too little speech. `flush` decides with the audio available.
function detectLanguage(x: Wasm, flush: boolean): Language | null {
  if (!waiting.length || (!flush && unchecked < SAMPLE_RATE)) return null;
  unchecked = 0;
  const audio = copyIn(x, new Uint8Array(waiting.buffer));
  const speechOnly = copyIn(x, new Uint8Array(waiting.byteLength));
  const candidates = copyIn(x, CANDIDATES);
  const code = copyIn(x, new Uint8Array(CODE_LENGTH));
  const speech = Number(x.tinylid_speech(detector, audio, waiting.length, speechOnly));
  const found = flush || speech >= MIN_SPEECH
    ? x.tinylid_detect(detector, audio, waiting.length, candidates, code, CODE_LENGTH, 0)
    : 0;
  const language = found === 1 ? (readString(x, code) as Language) : null;
  x.tinyasr_dealloc(audio, waiting.byteLength);
  x.tinyasr_dealloc(speechOnly, waiting.byteLength);
  x.tinyasr_dealloc(candidates, CANDIDATES.length);
  x.tinyasr_dealloc(code, CODE_LENGTH);
  if (found < 0) throw new Error("The language detection failed.");
  if (!language) waiting = waiting.slice(speech > 0 ? -KEEP_SPEECH : -KEEP_SILENCE);
  return language;
}

function openSession(x: Wasm, model: number, language: Language): number {
  const code = new TextEncoder().encode(`${language}\0`);
  const codePointer = copyIn(x, code);
  const error = copyIn(x, new Uint8Array(ERROR_LENGTH));
  const handle = x.tinyasr_session_new(model, codePointer, x.tinyasr_clock(), BEAM, 0, error, ERROR_LENGTH);
  const message = handle ? "" : readString(x, error);
  x.tinyasr_dealloc(codePointer, code.length);
  x.tinyasr_dealloc(error, ERROR_LENGTH);
  if (!handle) throw new Error(`Could not start the audio stream: ${message || "unknown error"}`);
  return handle;
}

function fold(x: Wasm, pointer: number): void {
  captions = applyEvents(captions, JSON.parse(readString(x, pointer)) as TinyAsrEvent[]);
}

function pushAudio(samples: Float32Array<ArrayBuffer>, flush: boolean): Captions {
  if (!wasm || !models) throw new Error("The speech model is not loaded.");
  if (!session) {
    const joined = new Float32Array(waiting.length + samples.length);
    joined.set(waiting);
    joined.set(samples, waiting.length);
    waiting = joined;
    unchecked += samples.length;
    const language = captions.language ?? detectLanguage(wasm, flush);
    if (!language) return captions;
    session = openSession(wasm, models[language], language);
    captions = { ...captions, language };
    // The session gets all the audio from before the detection, so no words are lost.
    samples = waiting;
    waiting = new Float32Array(0);
  }
  try {
    if (samples.length > 0) {
      const pointer = copyIn(wasm, new Uint8Array(samples.buffer));
      fold(wasm, wasm.tinyasr_session_push(session, pointer, samples.length));
      wasm.tinyasr_dealloc(pointer, samples.byteLength);
    }
    if (flush) fold(wasm, wasm.tinyasr_session_finish(session));
  } finally {
    if (flush) freeSession(wasm);
  }
  return captions;
}
