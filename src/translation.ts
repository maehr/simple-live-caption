// Translation to English with the built-in Translator API of the browser. Main thread only.
// The browser downloads the language packs and translates on the device.
import type { Language } from "./tinyasr-events";

// TypeScript has no types for this API yet. These are only the parts that the app uses.
interface LanguagePair {
  sourceLanguage: string;
  targetLanguage: string;
}
interface Translator {
  translate(text: string): Promise<string>;
}
interface TranslatorApi {
  availability(pair: LanguagePair): Promise<"unavailable" | "downloadable" | "downloading" | "available">;
  create(options: LanguagePair & { monitor(target: EventTarget): void }): Promise<Translator>;
}

const api = (globalThis as { Translator?: TranslatorApi }).Translator;
const translators = new Map<Language, Translator>();
const pair = (source: Language): LanguagePair => ({ sourceLanguage: source, targetLanguage: "en" });

export const canTranslate = api !== undefined;

// An unavailable language gives false here, and then an error from loadTranslator.
export async function needsDownload(source: Language): Promise<boolean> {
  if (!api || translators.has(source)) return false;
  const status = await api.availability(pair(source));
  return status === "downloadable" || status === "downloading";
}

// If the language pack must be downloaded, call this directly from a click handler.
export async function loadTranslator(source: Language, onProgress?: (fraction: number) => void): Promise<Translator> {
  if (!api) throw new Error("This browser cannot translate.");
  const loaded = translators.get(source);
  if (loaded) return loaded;
  const translator = await api.create({
    ...pair(source),
    monitor(target) {
      target.addEventListener("downloadprogress", (event) => onProgress?.((event as ProgressEvent).loaded));
    },
  });
  translators.set(source, translator);
  return translator;
}
