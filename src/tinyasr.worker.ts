import type { Captions } from "./engine";
import type { TinyAsrRequest, TinyAsrResponse } from "./tinyasr-client";
import { applyEvents, CACHE_NAME, EMPTY_CAPTIONS, modelUrls, type TinyAsrEvent, type TinyAsrLanguage } from "./tinyasr-events";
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
}

const ABI_VERSION = 10;
const ERROR_LENGTH = 512;
// 0 is the library default (4). The demo uses 1, which is about 15% faster, but it drops more words at sentence starts.
const BEAM = 0;

let wasm: Wasm | null = null;
let model = 0;
let language: TinyAsrLanguage = "en";
let session = 0;
let sessionError = "No audio stream is open.";
let captions: Captions = EMPTY_CAPTIONS;
let queue: Promise<unknown> = Promise.resolve();

ctx.onmessage = ({ data }) => {
  // Serialize: model state is order-sensitive, so each request finishes before the next.
  queue = queue.then(() => handle(data)).catch(() => {});
};

async function handle(request: TinyAsrRequest): Promise<void> {
  const { id } = request;
  try {
    let value: Captions | undefined;
    if (request.type === "load") await load(id, request.language);
    else if (request.type === "startStream") startStream();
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

async function load(id: number, requested: TinyAsrLanguage): Promise<void> {
  if (model && requested === language) return;
  ctx.postMessage({ id, type: "status", message: "Starting the speech engine…" });
  wasm ??= await instantiate();

  const urls = modelUrls(requested);
  const cache = "caches" in globalThis ? await caches.open(CACHE_NAME).catch(() => null) : null;
  const loaded = [0, 0];
  let lastPost = 0;
  const report = (force: boolean): void => {
    const now = performance.now();
    if (!force && now - lastPost < 100) return;
    lastPost = now;
    ctx.postMessage({ id, type: "bytes", loaded: loaded[0] + loaded[1] });
  };
  const files = await Promise.all(
    urls.map((url, index) =>
      fetchCached(cache, url, (bytes) => {
        loaded[index] = bytes;
        report(false);
      }),
    ),
  );
  report(true);

  ctx.postMessage({ id, type: "status", message: "Loading the speech model…" });
  try {
    const [modelBytes, vadBytes] = await Promise.all(files.map(gunzip));
    model = loadModel(wasm, modelBytes, vadBytes);
    language = requested;
  } catch (error) {
    // A damaged file must not stay in the cache, and a trap can leave the instance unusable.
    await Promise.all(urls.map((url) => cache?.delete(url))).catch(() => {});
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

// Frees the session without finish, so no text of the old stream appears.
function freeSession(x: Wasm): void {
  const old = session;
  session = 0;
  if (old) x.tinyasr_session_free(old);
}

function startStream(): void {
  captions = EMPTY_CAPTIONS;
  try {
    if (!wasm || !model) throw new Error("The speech model is not loaded.");
    freeSession(wasm);
    const code = new TextEncoder().encode(`${language}\0`);
    const codePointer = copyIn(wasm, code);
    const error = copyIn(wasm, new Uint8Array(ERROR_LENGTH));
    session = wasm.tinyasr_session_new(model, codePointer, wasm.tinyasr_clock(), BEAM, 0, error, ERROR_LENGTH);
    const message = session ? "" : readString(wasm, error);
    wasm.tinyasr_dealloc(codePointer, code.length);
    wasm.tinyasr_dealloc(error, ERROR_LENGTH);
    if (!session) throw new Error(`Could not start the audio stream: ${message || "unknown error"}`);
    sessionError = "No audio stream is open.";
  } catch (error) {
    sessionError = errorMessage(error);
    throw error;
  }
}

function fold(x: Wasm, pointer: number): void {
  captions = applyEvents(captions, JSON.parse(readString(x, pointer)) as TinyAsrEvent[]);
}

function pushAudio(samples: Float32Array, flush: boolean): Captions {
  if (!wasm || !session) throw new Error(sessionError);
  try {
    if (samples.length > 0) {
      const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
      const pointer = copyIn(wasm, bytes);
      fold(wasm, wasm.tinyasr_session_push(session, pointer, samples.length));
      wasm.tinyasr_dealloc(pointer, bytes.length);
    }
    if (flush) fold(wasm, wasm.tinyasr_session_finish(session));
  } finally {
    if (flush) {
      freeSession(wasm);
      sessionError = "No audio stream is open.";
    }
  }
  return captions;
}
