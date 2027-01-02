import { CACHE_NAME, type Captions, type Language, MODEL_URLS } from "./tinyasr-events";

export type TinyAsrRequest =
  | { id: number; type: "load" }
  | { id: number; type: "startStream"; language: Language | null | undefined }
  | { id: number; type: "changeLanguage"; language: Language | null }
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

export class TinyAsrClient {
  private worker = new Worker(new URL("./tinyasr.worker.ts", import.meta.url), { type: "module" });
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private failure: Error | null = null;

  constructor() {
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

  async isCached(): Promise<boolean> {
    if (!("caches" in globalThis)) return false;
    try {
      const cache = await caches.open(CACHE_NAME);
      const matches = await Promise.all(MODEL_URLS.map((url) => cache.match(url)));
      return matches.every(Boolean);
    } catch {
      return false;
    }
  }

  // `onBytes` gets the total number of model bytes downloaded so far.
  load(onStatus: (message: string) => void, onBytes: (loaded: number) => void): Promise<void> {
    void navigator.storage?.persist?.().catch(() => false);
    return this.request<void>({ id: this.nextId++, type: "load" }, [], { onStatus, onBytes });
  }

  // Resets the stream. With `null`, the language is detected. With `undefined`, the language of the old stream stays.
  startStream(language: Language | null | undefined): void {
    // Fire-and-forget: a dead worker also rejects the next pushAudio.
    void this.request<void>({ id: this.nextId++, type: "startStream", language }).catch(() => {});
  }

  // Ends the stream and starts a new one with this language. With `null`, the language is detected.
  // Resolves with the final text of the old stream. Audio that waits for the detection goes to the new stream.
  changeLanguage(language: Language | null): Promise<Captions> {
    return this.request<Captions>({ id: this.nextId++, type: "changeLanguage", language });
  }

  // Takes ownership of `samples` (16 kHz mono). `flush` ends the stream and finalizes its text.
  pushAudio(samples: Float32Array, flush: boolean): Promise<Captions> {
    const buffer = samples.buffer as ArrayBuffer;
    return this.request<Captions>({ id: this.nextId++, type: "pushAudio", samples: buffer, flush }, [buffer]);
  }

  dispose(): void {
    this.worker.terminate();
    this.fail(new Error("The speech engine was closed."));
  }
}
