import { useEffect, useState } from "react";
import { inCourse } from "../lib/cards";
import type { Flashcard } from "../lib/types";
import type { CardsState } from "../lib/useCards";
import { CardItem, type OpenSource } from "./CardItem";
import { GenerateCards } from "./GenerateCards";
import { MenuIcon } from "./icons";
import { Study } from "./Study";

type Tab = "study" | "drafts" | "approved";

interface Props {
  state: CardsState;
  sources?: string[];
  courses: string[];
  course: string | null;
  onCourseChange: (course: string | null) => void;
  hasDocuments?: boolean;
  onOpenNav: () => void;
  onOpenSource?: OpenSource;
}

/** Flashcards: study those that are due, approve drafts, make new ones. */
export default function Cards(props: Props) {
  const { state, sources, courses, course, onCourseChange, hasDocuments, onOpenNav } = props;
  const [picked, setPicked] = useState<Tab | null>(null);
  const [rejected, setRejected] = useState<Flashcard | null>(null);

  const cards = state.cards.filter((c) => inCourse(c, course));
  const drafts = cards.filter((c) => c.status === "draft");
  const approved = cards.filter((c) => c.status === "approved");
  // At first: study if there is something to study, or else look at the drafts. Decided once, so
  // that the screen does not change by itself after the last card.
  const tab = picked ?? (state.due.length > 0 ? "study" : "drafts");
  useEffect(() => {
    if (state.loaded) setPicked((now) => now ?? tab);
  }, [state.loaded, tab]);
  const listed = tab === "drafts" ? drafts : approved;
  const tabs: [Tab, string, number][] = [
    ["study", "Study", state.due.length],
    ["drafts", "Drafts", drafts.length],
    ["approved", "Approved", approved.length],
  ];

  return (
    <section className="chat">
      <header className="chat-header">
        <button className="icon-btn menu-btn" aria-label="Open documents" onClick={onOpenNav}>
          <MenuIcon />
        </button>
        <div className="chat-title">
          <h2>Flashcards</h2>
        </div>
        {courses.length > 0 && (
          <select
            className="picker"
            aria-label="Course to study"
            value={course ?? ""}
            onChange={(e) => onCourseChange(e.target.value === "" ? null : e.target.value)}
          >
            <option value="">All courses</option>
            {courses.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
      </header>

      <div className="scroll">
        <div className="cards">
          <div className="segmented" role="group" aria-label="Cards to show">
            {tabs.map(([name, label, count]) => (
              <button
                key={name}
                type="button"
                aria-pressed={tab === name}
                onClick={() => setPicked(name)}
              >
                {label} {state.loaded && <span className="count">{count}</span>}
              </button>
            ))}
          </div>

          {state.error && (
            <p className="status failed" role="alert">
              {state.error}{" "}
              <button className="link" onClick={() => void state.refresh()}>
                Retry
              </button>
            </p>
          )}

          {tab === "drafts" && (
            <GenerateCards
              state={state}
              sources={sources}
              course={course}
              hasDocuments={hasDocuments}
            />
          )}
          {tab === "drafts" && rejected && (
            <p className="status" role="status">
              Rejected "{rejected.question}"{" "}
              <button
                className="link"
                onClick={async () => {
                  if (await state.change(rejected.id, { status: "draft" })) setRejected(null);
                }}
              >
                Undo
              </button>
            </p>
          )}

          {!state.loaded ? (
            <p className="status">Loading...</p>
          ) : tab === "study" ? (
            <Study
              due={state.due}
              cards={cards}
              onReview={state.review}
              onOpen={props.onOpenSource}
            />
          ) : listed.length > 0 ? (
            <ul className="card-list">
              {listed.map((card) => (
                <CardItem
                  key={card.id}
                  card={card}
                  onChange={(to) => state.change(card.id, to)}
                  onReject={async () => {
                    if (await state.change(card.id, { status: "rejected" })) setRejected(card);
                  }}
                  onDelete={() => state.remove(card.id)}
                  onOpen={props.onOpenSource}
                />
              ))}
            </ul>
          ) : (
            !state.error && (
              <div className="cards-empty">
                <h3>{tab === "drafts" ? "No drafts to check" : "No approved cards yet"}</h3>
                <p>
                  {tab === "drafts"
                    ? "The model makes mistakes, so new cards wait here until you approve them."
                    : "Cards you approve under Drafts are listed here."}
                </p>
              </div>
            )
          )}
        </div>
      </div>
    </section>
  );
}
