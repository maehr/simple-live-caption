import assert from "node:assert/strict";
import { applyEvents, EMPTY_CAPTIONS } from "../src/tinyasr-events.ts";
import { captionTail, completeSentences, englishText, joinTranscript, splitSentences } from "../src/transcript.ts";

assert.equal(joinTranscript("", "first"), "first");
assert.equal(joinTranscript("first", ""), "first");
assert.equal(joinTranscript("first", "second"), "first second");
assert.equal(captionTail("short"), "short");
assert.equal(captionTail("alpha beta gamma delta", 10), "delta");

// Sentences: unchanged ones keep their translation, and an open one waits.
const first = splitSentences("Guten Tag. Das Budget", "de");
assert.deepEqual(first.map((sentence) => sentence.text), ["Guten Tag.", "Das Budget"]);
assert.equal(completeSentences(first).length, 1);
if (first[0]) first[0].english = "Hello.";
const grown = splitSentences("Guten Tag. Das Budget ist da.", "de", first);
assert.equal(grown[0]?.english, "Hello.");
assert.equal(grown[1]?.english, undefined);
assert.equal(completeSentences(grown).length, 2);
assert.equal(englishText(grown), "Hello.");
const spokenEnglish = splitSentences("It is done.", "en");
assert.equal(englishText(spokenEnglish), "");
assert.equal(englishText([...grown, ...spokenEnglish]), "Hello. It is done.");
console.log("transcript selfcheck ok");

// TinyASR event reducer.
const word = (text: string, join?: boolean) => ({ text, start: 0, end: 0, join });
const partial = applyEvents(EMPTY_CAPTIONS, [{ type: "partial", open: [word("hel")], tail: [word("wor")] }]);
assert.deepEqual(partial, { text: "", provisional: "hel wor", language: null });
assert.equal(applyEvents(partial, [{ type: "partial", open: [word("hello")], tail: [] }]).provisional, "hello");
assert.equal(applyEvents(partial, [{ type: "partial", open: [], tail: [] }]).provisional, "");
const committed = applyEvents(partial, [{ type: "commit", words: [word("Hello")] }]);
assert.deepEqual(committed, { text: "Hello", provisional: "", language: null });
assert.deepEqual(applyEvents(committed, [{ type: "commit", words: [word("world"), word("s", true)] }]), {
  text: "Hello worlds",
  provisional: "",
  language: null,
});
assert.deepEqual(applyEvents(partial, [{ type: "replace", words: [word("New"), word("text.")] }]), {
  text: "New text.",
  provisional: "",
  language: null,
});
assert.deepEqual(applyEvents(partial, [{ type: "eou", at: 1, p: 0.9 }]), partial);

// The language is set by the worker, so applyEvents must keep it.
const german = { ...EMPTY_CAPTIONS, language: "de" as const };
assert.deepEqual(applyEvents(german, [{ type: "commit", words: [word("Hallo")] }]), {
  text: "Hallo",
  provisional: "",
  language: "de",
});
console.log("tinyasr events selfcheck ok");
