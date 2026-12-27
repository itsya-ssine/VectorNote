import type { ChatMessage } from "./types";

const MAX_TITLE = 80;

/** A conversation is named after its first question. */
export function chatTitle(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === "user")?.content ?? "";
  const text = first.replace(/\s+/g, " ").trim();
  if (!text) return "Conversation";
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text;
}

/** The conversation as a Markdown document, with the sources of every answer. */
export function chatToMarkdown(messages: ChatMessage[]): string {
  const parts = [`# ${chatTitle(messages)}`];
  for (const m of messages) {
    if (m.role === "user") {
      const text = m.content.replace(/\s+/g, " ").trim();
      parts.push(`## ${m.kind === "search" ? "Search: " : ""}${text}`);
      continue;
    }
    if (m.error) continue;
    if (m.content) parts.push(m.content);
    if (m.stopped) parts.push("*(stopped)*");
    const sources = m.sources ?? [];
    if (m.kind === "search") {
      for (const s of sources) {
        parts.push(`**${s.source}, p. ${s.page}**\n\n> ${s.snippet.replace(/\n/g, "\n> ")}`);
      }
    } else if (sources.length > 0) {
      const lines = sources.map((s) => `- [${s.number}] ${s.source}, p. ${s.page}`);
      parts.push(`**Sources**\n\n${lines.join("\n")}`);
    }
  }
  return `${parts.join("\n\n")}\n`;
}

export function downloadMarkdown(messages: ChatMessage[]): void {
  const name = chatTitle(messages).replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
  const url = URL.createObjectURL(new Blob([chatToMarkdown(messages)], { type: "text/markdown" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name || "conversation"}.md`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
