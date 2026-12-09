// Pure transcript helpers. Kept free of DOM access so scripts/selfcheck.ts can test them.

// With lang_id = 101 (auto), the model can emit a locale tag such as "<de-DE>"
// after terminal punctuation. The tag is metadata, not speech.
const LANGUAGE_TAG = /\s*<[a-z]{2,3}-[A-Z]{2}>\s*/g;
// A tag that is still being decoded at the end of a partial result.
const PARTIAL_TAG = /\s*<[A-Za-z-]{0,6}$/;

export function stripLanguageTags(text: string): string {
  return text.replace(LANGUAGE_TAG, " ").replace(PARTIAL_TAG, "").replace(/ {2,}/g, " ").trim();
}

// Joins the retained transcript and the current stream text with one space.
export function joinTranscript(committed: string, stream: string): string {
  const next = stripLanguageTags(stream).trim();
  if (!committed) return next;
  if (!next) return committed;
  return `${committed} ${next}`;
}

// The newest part of the transcript for fullscreen captions, cut at a word boundary.
export function captionTail(text: string, maxChars = 1200): string {
  if (text.length <= maxChars) return text;
  const tail = text.slice(-maxChars);
  const space = tail.indexOf(" ");
  return space >= 0 ? tail.slice(space + 1) : tail;
}
