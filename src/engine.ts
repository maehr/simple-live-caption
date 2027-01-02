import { enableModelCache, hasCompleteModelCache } from "./model-cache";
import { NemotronClient } from "./nemotron-client";
import { TinyAsrClient } from "./tinyasr-client";

// The text of the running stream. `provisional` can still change; `text` is final.
export interface Captions {
  text: string;
  provisional: string;
}

export interface SpeechEngine {
  // Checks the browser requirements. Resolves true if the model is already in the browser cache.
  prepare(): Promise<boolean>;
  // `onBytes` gets the total number of model bytes downloaded so far.
  load(onStatus: (message: string) => void, onBytes: (loaded: number) => void): Promise<void>;
  // Resets the stream. Text of the previous stream must not appear in later results.
  startStream(): void;
  // Takes ownership of `samples` (16 kHz mono). `flush` ends the stream and finalizes its text.
  pushAudio(samples: Float32Array, flush: boolean, onPartial: (captions: Captions) => void): Promise<Captions>;
  dispose(): void;
}

export interface EngineInfo {
  id: string;
  label: string;
  bytes: number; // download size of the model files at the pinned revision
  runtime: "webgpu" | "wasm";
  modelName: string;
  modelUrl: string;
  create(): SpeechEngine;
}

// The engine needs a prompt index. 101 is the model's own automatic language mode.
const LANGUAGE_AUTO = 101;

interface CacheProgressMessage {
  type: "model-cache-progress";
  url: string;
  loaded: number;
  error: boolean;
}

class NemotronEngine implements SpeechEngine {
  private client = new NemotronClient();
  private downloaded = new Map<string, number>();
  private onBytes: ((loaded: number) => void) | null = null;

  // Download progress comes from the service worker.
  private onMessage = (event: MessageEvent<CacheProgressMessage>): void => {
    const progress = event.data;
    if (progress?.type !== "model-cache-progress" || progress.error) return;
    this.downloaded.set(progress.url, progress.loaded);
    this.onBytes?.([...this.downloaded.values()].reduce((sum, bytes) => sum + bytes, 0));
  };

  constructor() {
    navigator.serviceWorker?.addEventListener("message", this.onMessage);
  }

  async prepare(): Promise<boolean> {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    const adapter = await gpu?.requestAdapter().catch(() => null);
    if (!adapter) {
      throw new Error("Nemotron needs WebGPU, and WebGPU is not available. Select a TinyASR engine, or use a current desktop Chrome or Edge.");
    }
    const cacheEnabled = await enableModelCache().catch(() => false);
    if ("serviceWorker" in navigator && !cacheEnabled) {
      throw new Error("The model cache could not start. Reload the page. Serve the app over HTTPS or localhost.");
    }
    return hasCompleteModelCache().catch(() => false);
  }

  load(onStatus: (message: string) => void, onBytes: (loaded: number) => void): Promise<void> {
    this.downloaded.clear();
    this.onBytes = onBytes;
    return this.client.load(onStatus);
  }

  startStream(): void {
    this.client.startStream(LANGUAGE_AUTO);
  }

  // Nemotron never changes text that it has emitted, so all its text is final.
  async pushAudio(samples: Float32Array, flush: boolean, onPartial: (captions: Captions) => void): Promise<Captions> {
    const progress = await this.client.pushAudio(samples, flush, (text) => onPartial({ text, provisional: "" }));
    return { text: progress.text, provisional: "" };
  }

  dispose(): void {
    navigator.serviceWorker?.removeEventListener("message", this.onMessage);
    this.client.dispose();
  }
}

const tinyAsr = (language: "en" | "de" | "fr", name: string, modelBytes: number): EngineInfo => ({
  id: `tiny-${language}`,
  label: `TinyASR: ${name}`,
  bytes: modelBytes + 1_936_861, // plus Silero VAD
  runtime: "wasm",
  modelName: "TinyASR (INT4)",
  modelUrl: "https://huggingface.co/TelegramMessenger/TinyASR",
  create: () => new TinyAsrClient(language),
});

// The first entry is the default.
export const ENGINES: readonly EngineInfo[] = [
  {
    id: "nemotron",
    label: "Nemotron 3.5: automatic language",
    bytes: 791_030_625,
    runtime: "webgpu",
    modelName: "NVIDIA Nemotron 3.5 ASR Streaming 0.6B (ONNX int4)",
    modelUrl: "https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b",
    create: () => new NemotronEngine(),
  },
  tinyAsr("en", "English", 33_400_935),
  tinyAsr("de", "German", 32_274_593),
  tinyAsr("fr", "French", 32_274_593),
];
