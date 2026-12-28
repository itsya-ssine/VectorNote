import type { CardRun, Flashcard } from "./types";

/** Cards are filed under the course of the document they were made from. */
export function inCourse(card: Flashcard, course: string | null): boolean {
  return course === null || card.source.startsWith(`${course}/`);
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** When a card comes back: "in 10 minutes", "tomorrow", or "now" when it is due. */
export function dueText(due: string, now: number): string {
  const minutes = Math.ceil((Date.parse(due) - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  return hours < 24 ? relative.format(hours, "hour") : relative.format(Math.round(hours / 24), "day");
}

/** The next time an approved card is due after `now`, or null. */
export function nextDue(cards: Flashcard[], now: number): string | null {
  const later = cards.flatMap((c) =>
    c.status === "approved" && c.due !== null && Date.parse(c.due) > now ? [c.due] : [],
  );
  return later.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}

export function isActive(run: CardRun | null): boolean {
  return run?.state === "running" || run?.state === "stopping";
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** How a finished run ended. */
export function runSummary(run: CardRun): string {
  const made = `${plural(run.made, "card")} made`;
  const dropped = Object.values(run.rejected).reduce((sum, n) => sum + n, 0);
  const left = dropped > 0 ? ` ${dropped} did not pass the automatic checks.` : "";
  if (run.state === "failed") return `${made} before it failed: ${run.error ?? "unknown error"}`;
  if (run.state === "stopped") return `Stopped. ${made}.${left}`;
  const fewer = run.made < run.wanted ? " No other suitable passages were found." : "";
  return `${made}.${left}${fewer}`;
}
