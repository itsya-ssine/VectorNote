// Unit tests for the pure helpers. Node runs the TypeScript files directly (22.18 or newer).
import assert from "node:assert/strict";
import { test } from "node:test";
import { splitAnswer } from "../src/lib/answer.ts";
import { chatTitle, chatToMarkdown } from "../src/lib/export.ts";
import { normalizeMath } from "../src/lib/math.ts";

test("LaTeX delimiters become $$", () => {
  assert.equal(normalizeMath(String.raw`so \(x^2\) holds`), "so $$x^2$$ holds");
  assert.equal(normalizeMath("so $x^2$ holds"), "so $$x^2$$ holds");
  assert.equal(normalizeMath("$$E = mc^2$$").trim(), "$$\nE = mc^2\n$$");
  assert.equal(normalizeMath(String.raw`\[E = mc^2\]`).trim(), "$$\nE = mc^2\n$$");
});

test("money, shell variables and code are not math", () => {
  for (const text of [
    "It costs $5 and $10.",
    "between $5-$10",
    "use $HOME and $PATH here",
    "run `echo $a$` now",
    "```sh\necho $x$ \\(y\\)\n```",
    "```sh\necho $x$",
  ]) {
    assert.equal(normalizeMath(text), text);
  }
});

test("escaped citations stay citations", () => {
  assert.equal(normalizeMath(String.raw`A lock \[1\] and \[2, 3\].`), "A lock [1] and [2, 3].");
  assert.deepEqual(
    splitAnswer("A [1, 2].").filter((p) => p.kind === "cite").map((p) => p.number),
    [1, 2],
  );
});

test("a chat is exported with its sources, without failed replies", () => {
  const source = { number: 1, source: "os.pdf", page: 3, snippet: "line one\nline two", score: 1 };
  const text = chatToMarkdown([
    { id: "1", role: "user", content: "What is\na mutex?" },
    { id: "2", role: "assistant", content: "A lock [1].", sources: [source] },
    { id: "3", role: "user", content: "mutex", kind: "search" },
    { id: "4", role: "assistant", content: "1 passage", kind: "search", sources: [source] },
    { id: "5", role: "user", content: "Again" },
    { id: "6", role: "assistant", content: "Cannot reach Ollama", error: true },
  ]);
  assert.match(text, /^# What is a mutex\?\n\n## What is a mutex\?\n\nA lock \[1\]\./);
  assert.match(text, /- \[1\] os\.pdf, p\. 3/);
  assert.match(text, /## Search: mutex/);
  assert.match(text, /> line one\n> line two/);
  assert.doesNotMatch(text, /Cannot reach/);
});

test("titles are one short line", () => {
  assert.equal(chatTitle([]), "Conversation");
  assert.equal(chatTitle([{ id: "1", role: "user", content: "x".repeat(200) }]).length, 80);
});
