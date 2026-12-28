import { useState, type FormEvent } from "react";
import type { CardChange } from "../lib/api";
import { dueText } from "../lib/cards";
import type { Flashcard, Source } from "../lib/types";

export type OpenSource = (source: Source, button: HTMLElement) => void;

/** Where the card comes from: the quoted sentence, and its page one click away. */
export function CardSource({ card, onOpen }: { card: Flashcard; onOpen?: OpenSource }) {
  return (
    <div className="card-source">
      <blockquote>{card.quote}</blockquote>
      <p className="status">
        {card.source}, p. {card.page}
        {onOpen && (
          <button
            type="button"
            className="source-more"
            aria-label={`Open ${card.source}, page ${card.page}`}
            onClick={(e) =>
              onOpen(
                { number: 1, source: card.source, page: card.page, snippet: card.quote, score: 1 },
                e.currentTarget,
              )
            }
          >
            Open page
          </button>
        )}
      </p>
      {card.check_numbers && (
        <p className="card-warning">
          Compare the numbers with the page: exponents get lost when a PDF is read.
        </p>
      )}
    </div>
  );
}

interface Props {
  card: Flashcard;
  onChange: (to: CardChange) => Promise<boolean>;
  onReject: () => Promise<void>;
  onDelete: () => Promise<boolean>;
  onOpen?: OpenSource;
}

/** A card in a list: a draft to approve, or an approved one. */
export function CardItem({ card, onChange, onReject, onDelete, onOpen }: Props) {
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState(card.question);
  const [answer, setAnswer] = useState(card.answer);
  const [busy, setBusy] = useState(false);

  async function during(action: () => Promise<unknown>) {
    setBusy(true);
    await action();
    setBusy(false);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void during(async () => {
      const saved = await onChange({ question: question.trim(), answer: answer.trim() });
      if (saved) setEditing(false);
    });
  }

  function edit() {
    setQuestion(card.question);
    setAnswer(card.answer);
    setEditing(true);
  }

  if (editing) {
    return (
      <li className="card">
        <form className="card-form" onSubmit={onSubmit}>
          <label>
            Question
            <textarea
              autoFocus
              rows={2}
              maxLength={2000}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </label>
          <label>
            Answer
            <textarea
              rows={3}
              maxLength={2000}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />
          </label>
          <CardSource card={card} onOpen={onOpen} />
          <div className="card-actions">
            <button
              type="submit"
              className="btn-primary"
              disabled={busy || question.trim() === "" || answer.trim() === ""}
            >
              Save
            </button>
            <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className="card">
      <h3>{card.question}</h3>
      <p>{card.answer}</p>
      <CardSource card={card} onOpen={onOpen} />
      <div className="card-actions">
        {card.status === "draft" && (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void during(() => onChange({ status: "approved" }))}
          >
            Approve
          </button>
        )}
        <button type="button" className="btn-ghost" disabled={busy} onClick={edit}>
          Edit
        </button>
        {card.status === "draft" ? (
          <button
            type="button"
            className="btn-ghost"
            disabled={busy}
            onClick={() => void during(onReject)}
          >
            Reject
          </button>
        ) : (
          <>
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Delete this card and its review history?")) {
                  void during(onDelete);
                }
              }}
            >
              Delete
            </button>
            <span className="status card-due">
              {card.due === null ? "New" : `Due ${dueText(card.due, Date.now())}`}
            </span>
          </>
        )}
      </div>
    </li>
  );
}
