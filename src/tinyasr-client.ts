import type { Captions, SpeechEngine } from "./engine";
import { CACHE_NAME, modelUrls, type TinyAsrLanguage } from "./tinyasr-events";

export type TinyAsrRequest =
  | { id: number; type: "load"; language: TinyAsrLanguage }
  | { id: number; type: "startStream" }
  | { id: number; type: "pushAudio"; samples: ArrayBuffer; flush: boolean };

export type TinyAsrResponse =
  | { id: number; type: "status"; message: string }
  | { id: number; type: "bytes"; loaded: number }
  | { id: number; type: "result"; value: unknown }
  | { id: number; type: "error"; message: string };

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onStatus?: (message: string) => void;
  onBytes?: (loaded: number) => void;
};

export class TinyAsrClient implements SpeechEngine {
  private worker = new Worker(new URL("./tinyasr.worker.ts", import.meta.url), { type: "module" });
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private failure: Error | null = null;

  constructor(private language: TinyAsrLanguage) {
    this.worker.onerror = (event) => this.fail(new Error(`Speech recognition worker failed: ${event.message || "unknown error"}`));
    this.worker.onmessage = ({ data }: MessageEvent<TinyAsrResponse>) => {
      const entry = this.pending.get(data.id);
      if (!entry) return;
      if (data.type === "status") entry.onStatus?.(data.message);
      else if (data.type === "bytes") entry.onBytes?.(data.loaded);
      else {
        this.pending.delete(data.id);
        if (data.type === "result") entry.resolve(data.value);
        else entry.reject(new Error(data.message));
      }
    };
  }

  // Rejects every pending and later request, because the worker cannot answer anymore.
  private fail(error: Error): void {
    this.failure = error;
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }

  private request<T>(
    message: TinyAsrRequest,
    transfer: Transferable[] = [],
    handlers: Pick<Pending, "onStatus" | "onBytes"> = {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.failure) {
        reject(this.failure);
        return;
      }
      this.pending.set(message.id, { resolve: resolve as Pending["resolve"], reject, ...handlers });
      this.worker.postMessage(message, transfer);
    });
  }

  async prepare(): Promise<boolean> {
    if (!("caches" in globalThis)) return false;
    try {
      const cache = await caches.open(CACHE_NAME);
      const matches = await Promise.all(modelUrls(this.language).map((url) => cache.match(url)));
      return matches.every(Boolean);
    } catch {
      return false;
    }
  }

  load(onStatus: (message: string) => void, onBytes: (loaded: number) => void): Promise<void> {
    void navigator.storage?.persist?.().catch(() => false);
    return this.request<void>({ id: this.nextId++, type: "load", language: this.language }, [], { onStatus, onBytes });
  }

  startStream(): void {
    // Fire-and-forget: the worker keeps a failure and reports it on the next pushAudio.
    void this.request<void>({ id: this.nextId++, type: "startStream" }).catch(() => {});
  }

  async pushAudio(samples: Float32Array, flush: boolean, onPartial: (captions: Captions) => void): Promise<Captions> {
    const buffer = samples.buffer as ArrayBuffer;
    const captions = await this.request<Captions>(
      { id: this.nextId++, type: "pushAudio", samples: buffer, flush },
      [buffer],
    );
    onPartial(captions);
    return captions;
  }

  dispose(): void {
    this.worker.terminate();
    this.fail(new Error("The speech engine was closed."));
  }
}
