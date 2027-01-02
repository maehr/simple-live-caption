// Pure TinyASR logic and constants. No DOM access: scripts/selfcheck.ts runs this file in Node.
import type { Captions } from "./engine";

export type TinyAsrLanguage = "en" | "de" | "fr";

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

export const EMPTY_CAPTIONS: Captions = { text: "", provisional: "" };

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
  return { text, provisional };
}

// The model files are pinned. Do not use models.json: its links are not pinned.
const MODEL_ROOT =
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/688bb321efd4609a4ff1378647faba0a6ce4e48e/models/";

export const CACHE_NAME = "tinyasr-688bb321";

// The speech model and the voice activity detector, in this order.
export function modelUrls(language: TinyAsrLanguage): [string, string] {
  const model = language === "en" ? "en-ru-uk.tzf.gz" : "fr-de.tzf.gz";
  return [MODEL_ROOT + model, `${MODEL_ROOT}silero_vad.onnx.gz`];
}
