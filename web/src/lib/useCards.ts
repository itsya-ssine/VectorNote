import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEMO_MODE,
  generateCards,
  getCardRun,
  listCards,
  listDueCards,
  removeCard,
  reviewCard,
  stopCardRun,
  updateCard,
  type CardChange,
} from "./api";
import { isActive } from "./cards";
import type { CardRun, Flashcard } from "./types";

const RUN_POLL = 3_000;
const DUE_POLL = 60_000; // a card that was forgotten comes back within minutes

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

/** The flashcards, those to study now in the course, and the run that makes new ones. */
function useLiveCards(course: string | null) {
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [due, setDue] = useState<Flashcard[]>([]);
  const [run, setRun] = useState<CardRun | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Answers that were overtaken by a newer request, or by a change, are dropped.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const [all, now, progress] = await Promise.all([
        listCards(),
        listDueCards(course),
        getCardRun(),
      ]);
      if (request !== latest.current) return;
      setCards(all);
      setDue(now);
      setRun(progress);
      setError(null);
    } catch (err) {
      if (request === latest.current) setError(message(err));
    } finally {
      if (request === latest.current) setLoaded(true);
    }
  }, [course]);

  const active = isActive(run);
  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    const timer = window.setInterval(onFocus, active ? RUN_POLL : DUE_POLL);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh, active]);

  /** Runs a change and loads the result. Returns whether it worked. */
  const attempt = useCallback(
    async (change: () => Promise<unknown>): Promise<boolean> => {
      try {
        await change();
      } catch (err) {
        latest.current++; // a refresh under way must not clear the message
        setError(message(err));
        return false;
      }
      await refresh();
      return true;
    },
    [refresh],
  );

  return {
    cards,
    due,
    run,
    loaded,
    error,
    refresh,
    change: useCallback((id: number, to: CardChange) => attempt(() => updateCard(id, to)), [attempt]),
    remove: useCallback((id: number) => attempt(() => removeCard(id)), [attempt]),
    review: useCallback(
      (id: number, rating: number) => attempt(() => reviewCard(id, rating)),
      [attempt],
    ),
    generate: useCallback(
      (count: number, sources?: string[]) => attempt(() => generateCards(count, sources)),
      [attempt],
    ),
    stop: useCallback(() => attempt(stopCardRun), [attempt]),
  };
}

export type CardsState = ReturnType<typeof useLiveCards>;

const no = async () => false;
const NO_CARDS: CardsState = {
  cards: [],
  due: [],
  run: null,
  loaded: true,
  error: null,
  refresh: async () => {},
  change: no,
  remove: no,
  review: no,
  generate: no,
  stop: no,
};

/** The demo has no flashcards, and leaves the code that asks the API for them out of the bundle. */
export const useCards: typeof useLiveCards = DEMO_MODE ? () => NO_CARDS : useLiveCards;
