import "./style.css";
import { SAMPLE_RATE } from "./audio";
import { enableModelCache, hasCompleteModelCache } from "./model-cache";
import { NemotronClient } from "./nemotron-client";
import { captionTail, joinTranscript } from "./transcript";

// The engine needs a prompt index. 101 is the model's own automatic language mode.
const LANGUAGE_AUTO = 101;
// Batch 20 ms worklet frames into 200 ms worker requests.
const PUSH_SAMPLES = SAMPLE_RATE / 5;
// Audio sent to the worker but not yet processed. Above this, capture stops with an error.
const MAX_BACKLOG_MS = 4000;
// Longest wait for the final flush on Stop before it counts as an engine failure.
const FLUSH_TIMEOUT_MS = 15000;
const SCALE_MIN = 0.5;
const SCALE_MAX = 3;
// Bytes of the required model files at the pinned revision (see README).
const MODEL_BYTES = 791_030_625;

type AppState = "loading" | "ready" | "starting" | "recording" | "stopping" | "error";

interface MicrophoneSession {
  context: AudioContext;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  worklet: AudioWorkletNode;
}

interface CacheProgressMessage {
  type: "model-cache-progress";
  url: string;
  loaded: number;
  total: number;
  done: boolean;
  error: boolean;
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
const downloaded = new Map<string, number>();

const model = new NemotronClient();
let state: AppState = "loading";
let modelReady = false;
let committed = ""; // text of finished streams in this session
let live = ""; // cumulative text of the running stream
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
  return joinTranscript(committed, live);
}

function render(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const text = fullText();
    const atBottom = transcriptBox.scrollHeight - transcriptBox.scrollTop - transcriptBox.clientHeight < 40;
    transcriptEl.textContent = text;
    if (atBottom) transcriptBox.scrollTop = transcriptBox.scrollHeight;
    if (!fsOverlay.hidden) captionsEl.textContent = captionTail(text);
  });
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

navigator.serviceWorker?.addEventListener("message", (event: MessageEvent<CacheProgressMessage>) => {
  const progress = event.data;
  if (progress?.type !== "model-cache-progress" || progress.error) return;
  downloaded.set(progress.url, progress.loaded);
  const loaded = [...downloaded.values()].reduce((sum, bytes) => sum + bytes, 0);
  const fraction = Math.min(1, loaded / MODEL_BYTES);
  progressBar.value = fraction;
  progressLabel.textContent = `Downloading model: ${(loaded / 1e6).toFixed(0)} / ${(MODEL_BYTES / 1e6).toFixed(0)} MB (${Math.round(fraction * 100)}%)`;
});

async function initialize(): Promise<void> {
  setState("loading", "Checking WebGPU…");
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    const adapter = await gpu?.requestAdapter().catch(() => null);
    if (!adapter) {
      throw new Error("WebGPU is required but not available. Use a current desktop Chrome or Edge with WebGPU enabled.");
    }
    setState("loading", "Preparing model cache…");
    const cacheEnabled = await enableModelCache().catch(() => false);
    if ("serviceWorker" in navigator && !cacheEnabled) {
      throw new Error("The model cache could not start. Reload the page. Serve the app over HTTPS or localhost.");
    }
    // A cached model loads at once. Otherwise the user starts the download.
    if (await hasCompleteModelCache().catch(() => false)) {
      await loadModel("Loading cached model…");
      return;
    }
    setupBox.hidden = false;
    downloadModelButton.disabled = false;
    setState("loading", "Model not downloaded");
  } catch (error) {
    failLoading(error);
  }
}

async function loadModel(message: string): Promise<void> {
  setupBox.hidden = false;
  downloadModelButton.disabled = true;
  progressBar.hidden = false;
  progressBar.removeAttribute("value"); // indeterminate until bytes arrive
  progressLabel.textContent = message;
  setState("loading", message);
  try {
    await model.load((step) => {
      // Download progress comes from the service worker; this shows the other steps.
      if (!downloaded.size || [...downloaded.values()].reduce((a, b) => a + b, 0) >= MODEL_BYTES) {
        progressLabel.textContent = `Preparing model: ${step}`;
      }
      setState("loading", `Loading model: ${step}`);
    });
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
  // Offer a retry only when the download panel is shown (a download or load failure).
  downloadModelButton.disabled = setupBox.hidden;
  setState("error", "Error");
}

// ---- Capture and streaming -------------------------------------------------

function pushToModel(samples: Float32Array, flush: boolean): Promise<void> {
  const requestGeneration = generation;
  const count = samples.length;
  sentSamples += count;
  return model
    .pushAudio(samples, flush, (text) => {
      if (requestGeneration !== generation) return;
      live = text;
      render();
    })
    .then((progress) => {
      ackedSamples += count;
      if (requestGeneration !== generation) return;
      live = progress.text;
      render();
    }, (error: unknown) => {
      ackedSamples += count;
      if (requestGeneration === generation) void fail(error);
    });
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
  model.startStream(LANGUAGE_AUTO);
  live = "";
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
  setState("recording", "Recording");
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
        committed = fullText();
        live = "";
        render();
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
  committed = fullText();
  live = "";
  generation++;
  render();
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
  committed = "";
  live = "";
  // Audio captured before Clear must not reach the new stream.
  batch = [];
  batchSamples = 0;
  if (state === "recording") model.startStream(LANGUAGE_AUTO);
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
  captionsEl.textContent = captionTail(fullText());
  fsOverlay.hidden = false;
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

async function copyTranscript(): Promise<void> {
  try {
    await navigator.clipboard.writeText(fullText());
    flashStatus("Copied");
  } catch (error) {
    showError(new Error(`Copy failed. ${error instanceof Error ? error.message : String(error)}`));
  }
}

function downloadTranscript(): void {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const url = URL.createObjectURL(new Blob([fullText() + "\n"], { type: "text/plain;charset=utf-8" }));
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
  downloaded.clear();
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

// Test hook for scripts/e2e. It exposes state only, never audio.
Object.assign(window, {
  __slc: {
    text: fullText,
    backlogMs,
    ep: () => (modelReady ? "webgpu" : ""),
    micActive: () => microphone?.stream.getTracks().some((track) => track.readyState === "live") ?? false,
  },
});

void initialize();
