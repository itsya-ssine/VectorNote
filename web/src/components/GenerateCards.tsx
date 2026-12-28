import { useState } from "react";
import { isActive, runSummary } from "../lib/cards";
import type { CardsState } from "../lib/useCards";

interface Props {
  state: CardsState;
  /** The files to use, or undefined for all of them. */
  sources?: string[];
  course: string | null;
  hasDocuments?: boolean;
}

/** Starts a run in the background and shows how far it is. */
export function GenerateCards({ state, sources, course, hasDocuments }: Props) {
  const { run, generate, stop } = state;
  const [count, setCount] = useState(10);
  const [starting, setStarting] = useState(false);
  const blocked = hasDocuments === false || sources?.length === 0;
  const from =
    sources === undefined
      ? "all documents"
      : `${sources.length} document${sources.length === 1 ? "" : "s"}${course === null ? "" : ` in ${course}`}`;

  const missing = run?.missing_model && (
    <p className="card-warning">
      {run.missing_model} is not installed, so {run.model} writes the cards and you will reject more
      of them. For better ones, run <code>ollama pull {run.missing_model}</code>.
    </p>
  );

  if (run && isActive(run)) {
    return (
      <section className="generate" aria-label="Making cards">
        <div className="generate-row">
          <span>
            {run.state === "stopping"
              ? "Stopping after this passage..."
              : `Making cards: ${run.made} of ${run.wanted}`}
          </span>
          <button
            type="button"
            className="btn-ghost"
            disabled={run.state === "stopping"}
            onClick={() => void stop()}
          >
            Stop
          </button>
        </div>
        <progress value={Math.min(run.made, run.wanted)} max={run.wanted} aria-label="Cards made" />
        <p className="status">
          Passages read: {run.passages}. This takes a while; you can leave this page.
        </p>
        {missing}
      </section>
    );
  }

  return (
    <section className="generate" aria-label="Make cards">
      <div className="generate-row">
        <label>
          Make{" "}
          <select
            className="picker"
            aria-label="Number of cards"
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
          >
            {[5, 10, 20, 50].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>{" "}
          cards from {from}
        </label>
        <button
          type="button"
          className="btn-primary"
          disabled={blocked || starting}
          onClick={async () => {
            setStarting(true);
            await generate(count, sources);
            setStarting(false);
          }}
        >
          Make cards
        </button>
      </div>
      <p className={`status${run?.state === "failed" ? " failed" : ""}`} role="status">
        {blocked
          ? "Add or tick a document in the sidebar first."
          : run
            ? runSummary(run)
            : "It can take over a minute per card. The documents ticked in the sidebar are used."}
      </p>
      {missing}
    </section>
  );
}
