// Pure TinyASR logic and constants. No DOM access: scripts/selfcheck.ts runs this file in Node.

export const SAMPLE_RATE = 16_000;

export type Language = "en" | "de" | "fr" | "es" | "it" | "pt";

// The text of the running stream. `provisional` can still change; `text` is final.
export interface Captions {
  text: string;
  provisional: string;
  language: Language | null; // null until it is detected
}

export interface TinyAsrWord {
  text: string;
  start: number;
  end: number;
  join?: boolean; // no space before this word
}

export type TinyAsrEvent =
  | { type: "commit"; words: TinyAsrWord[] }
  | { type: "replace"; words: TinyAsrWord[] }
  | { type: "partial"; open: TinyAsrWord[]; tail: TinyAsrWord[] }
  | { type: "eou"; at: number; p: number };

export const EMPTY_CAPTIONS: Captions = { text: "", provisional: "", language: null };

function appendWords(text: string, words: TinyAsrWord[]): string {
  for (const word of words) text += !text || word.join ? word.text : ` ${word.text}`;
  return text;
}

export function applyEvents(state: Captions, events: readonly TinyAsrEvent[]): Captions {
  let { text, provisional } = state;
  for (const event of events) {
    if (event.type === "commit") {
      text = appendWords(text, event.words);
      provisional = "";
    } else if (event.type === "replace") {
      text = appendWords("", event.words);
      provisional = "";
    } else if (event.type === "partial") {
      provisional = appendWords(appendWords("", event.open), event.tail);
    }
  }
  return { ...state, text, provisional };
}

export const CACHE_NAME = "tinyasr-688bb321";

// The model files are pinned. Do not use models.json: its links are not pinned.
// The worker depends on this order: English, Spanish, Italian and Portuguese, then German and French, voice activity, language detection.
export const MODEL_URLS = ["en-es-it-pt.tzf.gz", "fr-de.tzf.gz", "silero_vad.onnx.gz", "tinylid.bin.gz"].map(
  (file) => `https://huggingface.co/TelegramMessenger/TinyASR/resolve/688bb321efd4609a4ff1378647faba0a6ce4e48e/models/${file}`,
);
export const MODEL_BYTES = 70_291_291;
