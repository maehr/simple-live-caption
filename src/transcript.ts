// Pure transcript helpers. Kept free of DOM access so scripts/selfcheck.ts can test them.

// Joins the retained transcript and the current stream text with one space.
export function joinTranscript(committed: string, stream: string): string {
  return [committed, stream].filter(Boolean).join(" ");
}

// The newest part of the transcript for fullscreen captions, cut at a word boundary.
export function captionTail(text: string, maxChars = 1200): string {
  if (text.length <= maxChars) return text;
  const tail = text.slice(-maxChars);
  const space = tail.indexOf(" ");
  return space >= 0 ? tail.slice(space + 1) : tail;
}

export interface Sentence {
  text: string;
  language: string;
  english?: string; // missing until it is translated
}

// Splits final text into sentences. Sentences that did not change keep their translation.
export function splitSentences(text: string, language: string, previous: readonly Sentence[] = []): Sentence[] {
  const segments = new Intl.Segmenter(language, { granularity: "sentence" }).segment(text);
  return Array.from(segments, ({ segment }) => segment.trim())
    .filter(Boolean)
    .map((sentence, index) => {
      const old = previous[index];
      if (old?.text === sentence && old.language === language) return old;
      return { text: sentence, language, ...(language === "en" && { english: sentence }) };
    });
}

// The last sentence of a running stream can still grow, unless it has an end mark.
export function completeSentences(sentences: Sentence[]): Sentence[] {
  return /[.!?…]$/.test(sentences.at(-1)?.text ?? "") ? sentences : sentences.slice(0, -1);
}

// Empty if all speech is English, because the transcript shows it already.
export function englishText(sentences: readonly Sentence[]): string {
  if (sentences.every((sentence) => sentence.language === "en")) return "";
  return sentences.map((sentence) => sentence.english).filter(Boolean).join(" ");
}
