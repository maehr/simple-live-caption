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
