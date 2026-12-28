/** Characters `start` to `end` (exclusive) of the text item number `item`. */
export interface TextRange {
  item: number;
  start: number;
  end: number;
}

interface Folded {
  text: string;
  /** For each character of `text`, where it came from. */
  from: { item: number; start: number; end: number }[];
}

/**
 * Letters and digits only, in lower case and without accents. The index stores cleaned text, so
 * spacing, ligatures, hyphens at line ends and split accents differ from what the file contains.
 */
function fold(items: string[]): Folded {
  let text = "";
  const from: Folded["from"] = [];
  items.forEach((value, item) => {
    let start = 0;
    for (const char of value) {
      const end = start + char.length;
      const kept = char.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      for (let i = 0; i < kept.length; i++) from.push({ item, start, end });
      text += kept;
      start = end;
    }
  });
  return { text, from };
}

// Shorter lines ("Example", "2.") would be found all over the page.
const MIN_LINE = 8;
// Below this share of the passage, the lines found are more likely a coincidence.
const MIN_FOUND = 0.5;

function rangesOf({ from }: Folded, start: number, end: number): TextRange[] {
  const ranges: TextRange[] = [];
  for (const at of from.slice(start, end)) {
    const last = ranges.at(-1);
    if (last?.item === at.item) last.end = at.end;
    else ranges.push({ ...at });
  }
  return ranges;
}

/**
 * Finds a passage in the text of a page, given as the pieces the page is drawn with.
 *
 * Looks for the whole passage first. When the page lists its text in another order, it looks for
 * the lines of the passage one by one. Returns nothing when too little of it is found.
 */
export function findPassage(items: string[], passage: string): TextRange[] {
  const page = fold(items);
  const wanted = fold([passage]).text;
  if (!wanted) return [];
  const whole = page.text.indexOf(wanted);
  if (whole !== -1) return rangesOf(page, whole, whole + wanted.length);

  const spans: [number, number][] = [];
  let found = 0;
  let after = 0;
  for (const line of passage.split("\n")) {
    const text = fold([line]).text;
    if (text.length < MIN_LINE) continue;
    let at = page.text.indexOf(text, after);
    if (at === -1) at = page.text.indexOf(text);
    if (at === -1) continue;
    after = at + text.length;
    if (spans.some(([start, end]) => at < end && after > start)) continue;
    spans.push([at, after]);
    found += text.length;
  }
  if (found < wanted.length * MIN_FOUND) return [];
  return spans.sort((a, b) => a[0] - b[0]).flatMap(([start, end]) => rangesOf(page, start, end));
}
