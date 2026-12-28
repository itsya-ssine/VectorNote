// Unit tests for the pure helpers. Node runs the TypeScript files directly (22.18 or newer).
import assert from "node:assert/strict";
import { test } from "node:test";
import { splitAnswer } from "../src/lib/answer.ts";
import { dueText, inCourse, nextDue, runSummary } from "../src/lib/cards.ts";
import { groupByCourse, listCourses, nameInCourse, searchScope } from "../src/lib/courses.ts";
import { chatTitle, chatToMarkdown } from "../src/lib/export.ts";
import { normalizeMath } from "../src/lib/math.ts";
import { findPassage } from "../src/lib/passage.ts";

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

const found = (items, passage) =>
  findPassage(items, passage).map((r) => items[r.item].slice(r.start, r.end));

test("a passage is found across the pieces of a page", () => {
  const items = ["Header", "A mutex protects ", "a critical sec-", "tion. Next one."];
  assert.deepEqual(found(items, "mutex protects a critical section."), [
    "mutex protects",
    "a critical sec",
    "tion",
  ]);
});

test("ligatures, accents, symbols and wide characters do not matter", () => {
  assert.deepEqual(found(["the \ufb01le of\u00a0\u{1d465} e\u0301te\u0301"], "The file of x \u00e9t\u00e9"), [
    "the \ufb01le of\u00a0\u{1d465} e\u0301te",
  ]);
  // Cut in the middle of a word, as the passages under an answer are.
  assert.deepEqual(found(["address resolution"], "address reso"), ["address reso"]);
});

test("lines in another order are found one by one", () => {
  const items = ["Second column text", "First column text", "Unrelated words"];
  assert.deepEqual(found(items, "First column text\nSecond column text"), items.slice(0, 2));
});

test("a passage that is not on the page is not highlighted", () => {
  assert.deepEqual(found(["Something else"], "A mutex protects a section"), []);
  assert.deepEqual(found(["Common line here"], "Common line here\n" + "missing words ".repeat(5)), []);
  assert.deepEqual(found(["abc"], "--- ..."), []);
  assert.deepEqual(found([], "text"), []);
});

const doc = (name) => ({ name, course: name.includes("/") ? name.split("/")[0] : null });
const docs = ["os.md", "Week 10/a.md", "Week 2/b.md", "Week 2/sub/c.md"].map(doc);

test("documents are grouped by course, the others last", () => {
  assert.deepEqual(listCourses(docs), ["Week 2", "Week 10"]);
  assert.deepEqual(
    groupByCourse(docs).map((g) => [g.course, g.docs.map(nameInCourse)]),
    [["Week 2", ["b.md", "sub/c.md"]], ["Week 10", ["a.md"]], [null, ["os.md"]]],
  );
  assert.deepEqual(groupByCourse([]), []);
});

test("a course and unticked files both narrow the search", () => {
  assert.equal(searchScope(docs, [], null), undefined);
  assert.deepEqual(searchScope(docs, ["os.md"], null), docs.slice(1).map((d) => d.name));
  assert.deepEqual(searchScope(docs, ["Week 2/b.md"], "Week 2"), ["Week 2/sub/c.md"]);
  assert.deepEqual(searchScope([], [], "Week 2"), []);
});

test("a card says when it comes back", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const after = (minutes) => dueText(new Date(now + minutes * 60_000).toISOString(), now);
  assert.equal(after(-5), "now");
  assert.equal(after(0.5), "in 1 minute");
  assert.equal(after(10), "in 10 minutes");
  assert.equal(after(120), "in 2 hours");
  assert.equal(after(24 * 60), "tomorrow");
  assert.equal(after(24 * 60 * 9), "in 9 days");
});

test("cards belong to the course of their document", () => {
  const card = (source, due = null, status = "approved") => ({ source, due, status });
  assert.ok(inCourse(card("OS/a.pdf"), "OS") && inCourse(card("a.pdf"), null));
  assert.ok(!inCourse(card("OS 2/a.pdf"), "OS"));
  const now = Date.parse("2026-01-01T12:00:00Z");
  const cards = [
    card("a", "2026-01-03T00:00:00Z"),
    card("b", "2026-01-02T00:00:00.5Z"),
    card("c", "2026-01-01T00:00:00Z"),
    card("d", "2026-01-01T13:00:00Z", "rejected"),
    card("e"),
  ];
  assert.equal(nextDue(cards, now), "2026-01-02T00:00:00.5Z");
  assert.equal(nextDue([card("e")], now), null);
});

test("a finished run says what came out", () => {
  const run = { state: "done", wanted: 5, made: 1, rejected: { duplicate: 2, incomplete: 1 }, error: null };
  assert.equal(
    runSummary(run),
    "1 card made. 3 did not pass the automatic checks. No other suitable passages were found.",
  );
  assert.equal(runSummary({ ...run, state: "stopped", rejected: {} }), "Stopped. 1 card made.");
  assert.match(runSummary({ ...run, state: "failed", error: "Ollama is down" }), /Ollama is down/);
});
