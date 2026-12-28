import { useEffect, useRef, useState } from "react";
import { dueText, nextDue } from "../lib/cards";
import type { Flashcard } from "../lib/types";
import { CardSource, type OpenSource } from "./CardItem";

const RATINGS = [
  { rating: 1, label: "Again", hint: "I did not know it" },
  { rating: 2, label: "Hard", hint: "I knew it with effort" },
  { rating: 3, label: "Good", hint: "I knew it" },
  { rating: 4, label: "Easy", hint: "I knew it at once" },
];

interface Props {
  due: Flashcard[];
  /** Every card of the course, to say when the next one is due. */
  cards: Flashcard[];
  onReview: (id: number, rating: number) => Promise<boolean>;
  onOpen?: OpenSource;
}

/** One card at a time: think, show the answer, say how well it was known. */
export function Study({ due, cards, onReview, onOpen }: Props) {
  // The card on screen stays there when another one becomes due.
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [shownId, setShownId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const rating = useRef(false); // a key held down must not rate twice
  const card = due.find((c) => c.id === currentId) ?? due[0];
  const id = card?.id ?? null;
  const shown = id !== null && shownId === id;
  const question = useRef<HTMLHeadingElement>(null);
  const answer = useRef<HTMLDivElement>(null);

  useEffect(() => setCurrentId(id), [id]);
  // The button that was pressed is gone, so the focus moves on for screen readers and Tab.
  useEffect(() => {
    if (shown) answer.current?.focus();
    else question.current?.focus();
  }, [id, shown]);

  async function rate(value: number) {
    if (id === null || rating.current) return;
    rating.current = true;
    setBusy(true);
    if (await onReview(id, value)) {
      setCurrentId(null);
      setShownId(null); // the same card can come back later
    }
    rating.current = false;
    setBusy(false);
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("input, textarea, select, .viewer")) return;
      if (!shown && e.key === " " && !target?.closest("button")) {
        e.preventDefault();
        setShownId(id);
      } else if (shown && ["1", "2", "3", "4"].includes(e.key)) {
        e.preventDefault();
        void rate(Number(e.key));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!card) {
    const next = nextDue(cards, Date.now());
    const approved = cards.some((c) => c.status === "approved");
    return (
      <div className="cards-empty">
        <h3>{approved ? "Nothing to study right now" : "No cards to study yet"}</h3>
        <p>
          {next
            ? `The next card is due ${dueText(next, Date.now())}.`
            : approved
              ? "The new cards for today are done. More come tomorrow."
              : "Make some cards and approve the good ones under Drafts."}
        </p>
      </div>
    );
  }

  return (
    <div className="study">
      <p className="status" role="status">
        {due.length} left
      </p>
      <article className="card">
        <h3 ref={question} tabIndex={-1}>
          {card.question}
        </h3>
        {shown && (
          <div ref={answer} tabIndex={-1} className="study-answer">
            <p>{card.answer}</p>
            <CardSource card={card} onOpen={onOpen} />
          </div>
        )}
      </article>
      {shown ? (
        <div className="ratings" role="group" aria-label="How well did you know it?">
          {RATINGS.map((r) => (
            <button
              key={r.rating}
              type="button"
              className="btn-ghost"
              title={r.hint}
              disabled={busy}
              onClick={() => void rate(r.rating)}
            >
              {r.label} <kbd>{r.rating}</kbd>
            </button>
          ))}
        </div>
      ) : (
        <button type="button" className="btn-primary" onClick={() => setShownId(card.id)}>
          Show answer <kbd>Space</kbd>
        </button>
      )}
    </div>
  );
}
