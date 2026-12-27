// Fenced blocks (also one that is still being written) and inline code are left alone.
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;
const ONLY_CITATIONS = /^\s*\d+(?:\s*,\s*\d+)*\s*$/;

const block = (body: string) => `\n\n$$\n${body.trim()}\n$$\n\n`;
const inline = (body: string) => `$$${body.trim()}$$`;

function convert(text: string): string {
  return text
    .replace(/^[ \t]*\$\$([^$\n]+)\$\$[ \t]*$/gm, (_, body: string) => block(body))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, body: string) =>
      // Some models escape their citations: \[1\] is a source, not a formula.
      ONLY_CITATIONS.test(body) ? `[${body.trim()}]` : block(body),
    )
    .replace(/\\\((.+?)\\\)/g, (_, body: string) => inline(body))
    // $x$ is math, "$5 and $10" is money: no space inside the dollars, no digit after them.
    .replace(/(?<![\\$\w])\$(?![\s$])([^$\n]*?[^\s$\\])\$(?![\d$])/g, (_, body: string) =>
      inline(body),
    );
}

/** Rewrites the ways models write LaTeX to `$$`, the only form the renderer is told to accept. */
export function normalizeMath(text: string): string {
  return text
    .split(CODE)
    .map((part, i) => (i % 2 === 1 ? part : convert(part)))
    .join("");
}
