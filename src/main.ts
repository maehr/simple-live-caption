import "./style.css";
import { TinyAsrClient } from "./tinyasr-client";
import { type Captions, type Language, MODEL_BYTES, SAMPLE_RATE } from "./tinyasr-events";
import { captionTail, completeSentences, englishText, joinTranscript, type Sentence, splitSentences } from "./transcript";
import { canTranslate, loadTranslator, needsDownload } from "./translation";

// Batch 20 ms worklet frames into 200 ms worker requests.
const PUSH_SAMPLES = SAMPLE_RATE / 5;
// Audio sent to the worker but not yet processed. Above this, capture stops with an error.
const MAX_BACKLOG_MS = 4000;
// Longest wait for the final flush on Stop before it counts as an engine failure.
const FLUSH_TIMEOUT_MS = 15000;
const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  de: "German",
  fr: "French",
  es: "Spanish",
  it: "Italian",
  pt: "Portuguese",
};
// The origin can be shared with other apps, so the key has the app name.
const LANGUAGE_KEY = "simple-live-caption.language";
const PACK_NOTE = "The browser needs a one-time download of a language pack.";
const SCALE_MIN = 0.5;
const SCALE_MAX = 3;

type AppState = "loading" | "ready" | "starting" | "recording" | "stopping" | "error";

interface MicrophoneSession {
  context: AudioContext;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  worklet: AudioWorkletNode;
}

const byId = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
};

const statusText = byId("status");
const fsStatusText = byId("fs-status");
const errorBox = byId("error");
const transcriptBox = byId("transcript-box");
const transcriptEl = byId("transcript");
const captionsEl = byId("captions");
const toggleButton = byId<HTMLButtonElement>("toggle");
const fsToggleButton = byId<HTMLButtonElement>("fs-toggle");
const fsOverlay = byId("fs");
const setupBox = byId("setup");
const downloadModelButton = byId<HTMLButtonElement>("download-model");
const progressBar = byId<HTMLProgressElement>("progress");
const progressLabel = byId("progress-label");
const languageSelect = byId<HTMLSelectElement>("language");
const translateSwitch = byId<HTMLInputElement>("translate");
const englishSection = byId("english-section");
const englishBox = byId("english-box");
const englishEl = byId("english");
const englishCaptionsEl = byId("english-captions");
const packButton = byId<HTMLButtonElement>("download-pack");
const translateNote = byId("translate-note");

let model = new TinyAsrClient();
let downloadedBytes = 0;
let state: AppState = "loading";
let modelReady = false;
let committed = ""; // text of finished streams in this session
let live = ""; // final text of the running stream
let provisional = ""; // newest text of the running stream; the engine can still change it
let language: Language | null = null; // language of the running stream; null until it is detected
let finished: Sentence[] = []; // sentences of `committed`
let current: Sentence[] = []; // sentences of `live`
let translating = false;
let packNeeded: Language | null = null; // the download button offers this language pack
const missingPacks = new Set<Language>(); // sentences in these languages wait for a download
let generation = 0; // incremented by Clear and by failures; stale results are dropped
let microphone: MicrophoneSession | null = null;
let batch: Float32Array[] = [];
let batchSamples = 0;
let sentSamples = 0;
let ackedSamples = 0;
let captionScale = 1;
let renderQueued = false;

// ---- Rendering -------------------------------------------------------------

function fullText(): string {
  return joinTranscript(finalText(), provisional);
}

function finalText(): string {
  return joinTranscript(committed, live);
}

function showCaptions(captions: Captions): void {
  live = captions.text;
  provisional = captions.provisional;
  if (captions.language && captions.language !== language) setLanguage(captions.language);
  if (language) current = splitSentences(live, language, current);
  void translatePending();
  render();
}

// `null` means that the language is not detected yet.
function setLanguage(next: Language | null): void {
  language = next;
  if (state === "recording") setState("recording", `Listening: ${next ? LANGUAGE_NAMES[next] : "detecting language…"}`);
  if (next && next !== "en") void preparePack(next);
}

// Moves the text of the running stream into the session transcript.
function commitLive(): void {
  if (language) finished.push(...splitSentences(joinTranscript(live, provisional), language, current));
  current = [];
  committed = fullText();
  live = "";
  provisional = "";
  void translatePending();
  render();
}

// Shows `text` and dims its provisional end. An empty element keeps its placeholder.
function setCaptionText(element: HTMLElement, text: string): void {
  const start = Math.max(0, text.length - (fullText().length - finalText().length));
  element.textContent = text.slice(0, start);
  if (start === text.length) return;
  const span = document.createElement("span");
  span.className = "provisional";
  span.textContent = text.slice(start);
  element.append(span);
}

function render(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const text = fullText();
    const atBottom = transcriptBox.scrollHeight - transcriptBox.scrollTop - transcriptBox.clientHeight < 40;
    setCaptionText(transcriptEl, text);
    if (atBottom) transcriptBox.scrollTop = transcriptBox.scrollHeight;
    if (!fsOverlay.hidden) setCaptionText(captionsEl, captionTail(text));
    renderEnglish();
  });
}

// ---- Translation -----------------------------------------------------------

function english(): string {
  return translateSwitch.checked ? englishText([...finished, ...current]) : "";
}

function renderEnglish(): void {
  const text = english();
  englishSection.hidden = !translateSwitch.checked;
  fsOverlay.classList.toggle("bilingual", text !== "");
  englishCaptionsEl.textContent = captionTail(text);
  if (englishEl.textContent === text) return;
  englishEl.textContent = text;
  englishBox.scrollTop = englishBox.scrollHeight;
}

// Offers one missing pack, first the one for the running stream. The browser needs a click for the download.
function showMissingPack(): void {
  packNeeded = language && missingPacks.has(language) ? language : [...missingPacks][0] ?? null;
  packButton.hidden = !packNeeded;
  if (packNeeded) {
    packButton.textContent = `Download ${LANGUAGE_NAMES[packNeeded]} translation`;
    translateNote.textContent = PACK_NOTE;
  } else if (translateNote.textContent === PACK_NOTE) translateNote.textContent = "";
}

// Checks all packs again, for example after Clear removed the sentences that waited.
function resetPacks(): void {
  missingPacks.clear();
  showMissingPack();
  if (language && language !== "en") void preparePack(language);
}

// Returns false if translation from this language must wait for a language pack.
async function preparePack(source: Language): Promise<boolean> {
  if (!translateSwitch.checked) return false;
  const needed = await needsDownload(source).catch(() => false);
  if (needed) missingPacks.add(source);
  else missingPacks.delete(source);
  showMissingPack();
  return !needed;
}

// Translates the final sentences in order, one at a time. A missing pack stops only the sentences in its language. Errors stay here, so the captions continue.
// Clear replaces the sentence lists, so a late result has no effect.
async function translatePending(): Promise<void> {
  if (translating || !translateSwitch.checked) return;
  translating = true;
  try {
    for (;;) {
      const sentence = [...finished, ...completeSentences(current)].find((item) => item.english === undefined && !missingPacks.has(item.language as Language));
      if (!sentence || !translateSwitch.checked) return;
      const source = sentence.language as Language;
      if (!(await preparePack(source))) continue;
      try {
        sentence.english = await (await loadTranslator(source)).translate(sentence.text);
        translateNote.textContent = "";
      } catch (error) {
        console.error(error);
        sentence.english = sentence.text;
        translateNote.textContent = "A sentence could not be translated. The original text is shown.";
      }
      render();
    }
  } finally {
    translating = false;
  }
}

async function downloadPack(): Promise<void> {
  const source = packNeeded;
  if (!source) return;
  packButton.disabled = true;
  try {
    await loadTranslator(source, (fraction) => {
      translateNote.textContent = `Downloading language pack: ${Math.round(fraction * 100)}%`;
    });
    missingPacks.delete(source);
    translateNote.textContent = "";
    showMissingPack();
  } catch (error) {
    console.error(error);
    translateNote.textContent = "The language pack download failed. Try again.";
  } finally {
    packButton.disabled = false;
  }
  void translatePending();
}

function toggleTranslation(): void {
  resetPacks();
  void translatePending();
  render();
}

function setState(next: AppState, message: string): void {
  state = next;
  const busy = next === "starting" || next === "stopping";
  document.body.dataset.state = busy ? "recording" : next;
  statusText.textContent = message;
  fsStatusText.textContent = message;
  const label = next === "recording" ? "Stop" : next === "stopping" ? "Stopping…" : "Start";
  const enabled = modelReady && !busy && next !== "loading";
  for (const button of [toggleButton, fsToggleButton]) {
    button.textContent = label;
    button.disabled = !enabled;
  }
}

function showError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  errorBox.textContent = message;
  errorBox.hidden = false;
  console.error(error);
}

function clearError(): void {
  errorBox.hidden = true;
  errorBox.textContent = "";
}

// ---- Model loading ---------------------------------------------------------

async function initialize(): Promise<void> {
  void removeOldModelCache().catch(() => {});
  // A cached model loads at once. Otherwise the user starts the download.
  if (await model.isCached()) {
    await loadModel("Loading cached model…");
    return;
  }
  setupBox.hidden = false;
  downloadModelButton.disabled = false;
  setState("loading", "Model not downloaded");
}

// Version 0.1.0 kept a 791 MB model in this cache, behind a service worker. Free that space for earlier visitors.
// Other apps can share this origin, so remove only these two items.
async function removeOldModelCache(): Promise<void> {
  await caches.delete("nemotron-8364d9e2");
  const oldWorker = new URL(`${import.meta.env.BASE_URL}model-cache-sw.js`, location.href).href;
  for (const registration of await navigator.serviceWorker.getRegistrations()) {
    if (registration.active?.scriptURL === oldWorker) await registration.unregister();
  }
}

function showDownload(loaded: number): void {
  downloadedBytes = loaded;
  const fraction = Math.min(1, loaded / MODEL_BYTES);
  progressBar.value = fraction;
  progressLabel.textContent = `Downloading model: ${(loaded / 1e6).toFixed(0)} / ${(MODEL_BYTES / 1e6).toFixed(0)} MB (${Math.round(fraction * 100)}%)`;
}

async function loadModel(message: string): Promise<void> {
  setupBox.hidden = false;
  downloadModelButton.disabled = true;
  progressBar.hidden = false;
  progressBar.removeAttribute("value"); // indeterminate until bytes arrive
  progressLabel.textContent = message;
  downloadedBytes = 0;
  setState("loading", message);
  try {
    await model.load((step) => {
      // Do not replace the progress of a running download.
      if (!downloadedBytes || downloadedBytes >= MODEL_BYTES) progressLabel.textContent = `Preparing model: ${step}`;
      setState("loading", `Loading model: ${step}`);
    }, showDownload);
    modelReady = true;
    setupBox.hidden = true;
    setState("ready", "Ready");
  } catch (error) {
    failLoading(error);
  }
}

function failLoading(error: unknown): void {
  showError(new Error(`Model loading failed. ${error instanceof Error ? error.message : String(error)}`));
  progressBar.hidden = true;
  downloadModelButton.disabled = false; // the user can retry
  setState("error", "Error");
}

// ---- Capture and streaming -------------------------------------------------

function pushToModel(samples: Float32Array, flush: boolean): Promise<void> {
  const requestGeneration = generation;
  const count = samples.length;
  sentSamples += count;
  return model
    .pushAudio(samples, flush)
    .finally(() => { ackedSamples += count; })
    .then((captions) => {
      if (requestGeneration === generation) showCaptions(captions);
    }, (error: unknown) => {
      if (requestGeneration === generation) void fail(error);
    });
}

// The choice in the menu. `null` means automatic detection.
function selectedLanguage(): Language | null {
  return Object.hasOwn(LANGUAGE_NAMES, languageSelect.value) ? (languageSelect.value as Language) : null;
}

function initLanguageMenu(): void {
  for (const [code, name] of Object.entries(LANGUAGE_NAMES)) languageSelect.add(new Option(name, code));
  let saved: string | null = null;
  try { saved = localStorage.getItem(LANGUAGE_KEY); } catch { /* storage is blocked */ }
  if (saved && Object.hasOwn(LANGUAGE_NAMES, saved)) languageSelect.value = saved;
}

async function changeLanguage(): Promise<void> {
  const next = selectedLanguage();
  try { localStorage.setItem(LANGUAGE_KEY, next ?? ""); } catch { /* the choice applies to this visit only */ }
  // During a failure the microphone is gone, but the state can still be "recording".
  if (state !== "recording" || !microphone) return;
  const session = microphone;
  const requestGeneration = generation;
  // The batch holds audio from before the change.
  if (batchSamples) void pushToModel(takeBatch(), false);
  try {
    // The worker answers in order, so later captions belong to the new stream.
    const last = await model.changeLanguage(next);
    if (requestGeneration === generation) {
      showCaptions(last);
      commitLive();
    }
    // After Clear, the old text is stale, but the new language still applies.
    if (microphone === session) setLanguage(next);
  } catch (error) {
    if (requestGeneration === generation) void fail(error);
  }
}

function backlogMs(): number {
  return ((sentSamples - ackedSamples) / SAMPLE_RATE) * 1000;
}

function onSamples(samples: Float32Array): void {
  if (state !== "recording") return;
  batch.push(samples);
  batchSamples += samples.length;
  if (batchSamples < PUSH_SAMPLES) return;
  void pushToModel(takeBatch(), false);
  if (backlogMs() > MAX_BACKLOG_MS) {
    void fail(new Error("Speech recognition cannot keep up with live audio on this device. Capture stopped. The transcript is kept."));
  }
}

function takeBatch(): Float32Array {
  const joined = new Float32Array(batchSamples);
  let offset = 0;
  for (const part of batch) {
    joined.set(part, offset);
    offset += part.length;
  }
  batch = [];
  batchSamples = 0;
  return joined;
}

async function start(): Promise<void> {
  if (!modelReady || microphone || (state !== "ready" && state !== "error")) return;
  clearError();
  setState("starting", "Starting microphone…");
  // After a failure the worker may still process queued audio. Wait for it, so that
  // new audio does not queue behind it.
  const waitUntil = performance.now() + 30000;
  while (backlogMs() > 0 && performance.now() < waitUntil) {
    setState("starting", "Finishing previous audio…");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  try {
    microphone = await createMicrophone();
  } catch (error) {
    const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
    showError(denied
      ? new Error("Microphone access was denied. Allow the microphone for this site, then press Start again.")
      : new Error(`The microphone could not start. ${error instanceof Error ? error.message : String(error)}`));
    setState("error", "Error");
    return;
  }
  model.startStream(selectedLanguage());
  live = "";
  provisional = "";
  batch = [];
  batchSamples = 0;
  const session = microphone;
  session.worklet.port.onmessage = ({ data }: MessageEvent<{ samples?: ArrayBuffer }>) => {
    if (data.samples) onSamples(new Float32Array(data.samples));
  };
  session.worklet.addEventListener("processorerror", () => void fail(new Error("The audio processor stopped.")), { once: true });
  session.stream.getAudioTracks()[0]?.addEventListener("ended", () => {
    if (microphone === session) void fail(new Error("The microphone input ended unexpectedly. The transcript is kept."));
  }, { once: true });
  state = "recording";
  setLanguage(selectedLanguage());
}

async function stop(): Promise<void> {
  if (state !== "recording" || !microphone) return;
  setState("stopping", "Finishing…");
  const stopGeneration = generation;
  const session = microphone;
  microphone = null;
  stopTracks(session);
  try {
    // Collect the samples that the worklet still holds, then flush the engine.
    await drainWorklet(session);
    // A Clear or a failure during the drain makes the flushed text stale.
    if (stopGeneration === generation) {
      let timer = 0;
      const timeout = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Speech recognition stopped responding. The transcript is kept.")), FLUSH_TIMEOUT_MS);
      });
      await Promise.race([pushToModel(takeBatch(), true), timeout])
        .finally(() => clearTimeout(timer))
        .catch((error: unknown) => fail(error));
      if (stopGeneration === generation) {
        commitLive();
      }
    }
  } finally {
    batch = [];
    batchSamples = 0;
    await closeContext(session);
  }
  if ((state as AppState) === "stopping") setState("ready", "Ready");
}

async function fail(error: unknown): Promise<void> {
  showError(error);
  // Keep the text that was already recognized and drop output that is still queued.
  commitLive();
  generation++;
  const session = microphone;
  microphone = null;
  if (session) {
    stopTracks(session);
    await closeContext(session);
  }
  setState("error", "Error");
}

function clearTranscript(): void {
  generation++;
  finished = [];
  current = [];
  committed = "";
  live = "";
  provisional = "";
  // Audio captured before Clear must not reach the new stream.
  batch = [];
  batchSamples = 0;
  if (state === "recording") model.startStream(undefined);
  resetPacks();
  render();
}

function stopTracks(session: MicrophoneSession): void {
  session.worklet.port.onmessage = null;
  for (const track of session.stream.getTracks()) {
    try { track.stop(); } catch { /* already stopped */ }
  }
}

function drainWorklet(session: MicrophoneSession): Promise<void> {
  return new Promise<void>((resolve) => {
    const timeout = window.setTimeout(resolve, 1000);
    session.worklet.port.onmessage = ({ data }: MessageEvent<{ samples?: ArrayBuffer; flushed?: boolean }>) => {
      if (data.samples) {
        const samples = new Float32Array(data.samples);
        batch.push(samples);
        batchSamples += samples.length;
      }
      if (data.flushed) {
        clearTimeout(timeout);
        resolve();
      }
    };
    session.worklet.port.postMessage("flush");
  });
}

async function closeContext(session: MicrophoneSession): Promise<void> {
  session.worklet.port.onmessage = null;
  try { session.source.disconnect(); session.worklet.disconnect(); } catch { /* already disconnected */ }
  if (session.context.state !== "closed") await session.context.close().catch(() => undefined);
}

// Upstream microphone setup (Nemotron_Web), unchanged.
async function createMicrophone(): Promise<MicrophoneSession> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, sampleRate: SAMPLE_RATE, echoCancellation: true, noiseSuppression: true },
  });
  let context: AudioContext | null = null;
  try {
    context = new AudioContext({ sampleRate: SAMPLE_RATE });
    if (context.sampleRate !== SAMPLE_RATE) throw new Error(`Browser returned ${context.sampleRate}Hz; 16000Hz is required`);
    const moduleUrl = URL.createObjectURL(new Blob([workletSource], { type: "text/javascript" }));
    try { await context.audioWorklet.addModule(moduleUrl); }
    finally { URL.revokeObjectURL(moduleUrl); }
    const source = context.createMediaStreamSource(stream);
    const worklet = new AudioWorkletNode(context, "pcm-capture", { numberOfOutputs: 1, outputChannelCount: [1] });
    source.connect(worklet);
    worklet.connect(context.destination);
    await context.resume();
    return { context, stream, source, worklet };
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    if (context && context.state !== "closed") await context.close();
    throw error;
  }
}

const workletSource = `
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(320);
    this.length = 0;
    this.port.onmessage = (event) => {
      if (event.data === "flush") {
        this.send();
        this.port.postMessage({ flushed: true });
      }
    };
  }
  send() {
    if (!this.length) return;
    const samples = this.buffer.slice(0, this.length);
    this.port.postMessage({ samples: samples.buffer }, [samples.buffer]);
    this.length = 0;
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    let offset = 0;
    while (offset < input.length) {
      const count = Math.min(input.length - offset, this.buffer.length - this.length);
      this.buffer.set(input.subarray(offset, offset + count), this.length);
      this.length += count;
      offset += count;
      if (this.length === this.buffer.length) this.send();
    }
    return true;
  }
}
registerProcessor("pcm-capture", PcmCapture);
`;

// ---- Views and controls ----------------------------------------------------

function toggleCapture(): void {
  if (state === "recording") void stop();
  else void start();
}

async function enterFullscreen(): Promise<void> {
  fsOverlay.hidden = false;
  render();
  // The overlay fills the viewport even when the Fullscreen API is unavailable or refused.
  await document.documentElement.requestFullscreen?.().catch(() => undefined);
}

function leaveFullscreen(): void {
  fsOverlay.hidden = true;
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
}

// Only view changes here: capture and the model are never touched.
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) fsOverlay.hidden = true;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !fsOverlay.hidden && !document.fullscreenElement) fsOverlay.hidden = true;
});

function scaleCaptions(step: number): void {
  captionScale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round((captionScale + step) * 10) / 10));
  document.documentElement.style.setProperty("--cap-scale", String(captionScale));
}

// The original text, then the English text if translation is on.
function exportText(): string {
  return [fullText(), english()].filter(Boolean).join("\n\n");
}

async function copyTranscript(): Promise<void> {
  try {
    await navigator.clipboard.writeText(exportText());
    flashStatus("Copied");
  } catch (error) {
    showError(new Error(`Copy failed. ${error instanceof Error ? error.message : String(error)}`));
  }
}

function downloadTranscript(): void {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const url = URL.createObjectURL(new Blob([exportText() + "\n"], { type: "text/plain;charset=utf-8" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: `transcript-${stamp}.txt` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function flashStatus(message: string): void {
  const previous = statusText.textContent;
  statusText.textContent = message;
  setTimeout(() => {
    if (statusText.textContent === message) statusText.textContent = previous;
  }, 1500);
}

downloadModelButton.addEventListener("click", () => {
  clearError();
  if (state === "error") {
    // A crashed worker cannot load again, so a retry starts a new one.
    model.dispose();
    model = new TinyAsrClient();
  }
  void loadModel("Starting download…");
});
toggleButton.addEventListener("click", toggleCapture);
fsToggleButton.addEventListener("click", toggleCapture);
byId("fullscreen").addEventListener("click", () => void enterFullscreen());
byId("fs-exit").addEventListener("click", leaveFullscreen);
byId("fs-smaller").addEventListener("click", () => scaleCaptions(-0.1));
byId("fs-larger").addEventListener("click", () => scaleCaptions(0.1));
byId("copy").addEventListener("click", () => void copyTranscript());
byId("download").addEventListener("click", downloadTranscript);
byId("clear").addEventListener("click", clearTranscript);
initLanguageMenu();
languageSelect.addEventListener("change", () => void changeLanguage());
byId("translate-control").hidden = !canTranslate;
translateSwitch.addEventListener("change", toggleTranslation);
packButton.addEventListener("click", () => void downloadPack());

// Test hook for scripts/e2e. It exposes state only, never audio.
Object.assign(window, {
  __slc: {
    text: fullText,
    english,
    backlogMs,
    micActive: () => microphone?.stream.getTracks().some((track) => track.readyState === "live") ?? false,
  },
});

void initialize();
