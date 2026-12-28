"""Drafting cards in the background, since 20 of them take about half an hour on a CPU.

One run at a time, because the model is the bottleneck. Cards are saved as they are made, so
stopping, an error or closing the server only loses the passage being worked on. The progress is
kept in memory: after a restart there is no run to show.
"""

from __future__ import annotations

import logging
import threading
from collections import Counter
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from vectornote.cards.generate import Outcome
from vectornote.cards.store import CardStore
from vectornote.embeddings.encoder import EmbedderUnavailableError
from vectornote.generation import OllamaError

logger = logging.getLogger(__name__)


class CardRun(BaseModel):
    """The progress of a run."""

    # "stopping" lasts until the model is done with the current passage.
    state: Literal["running", "stopping", "stopped", "done", "failed"] = "running"
    wanted: int
    made: int = 0  # can end one above `wanted`: a passage gives up to two cards
    passages: int = 0  # read so far
    rejected: dict[str, int] = Field(default_factory=dict)  # cards left out, by reason
    model: str
    missing_model: str | None = None  # the recommended model, when it is not installed
    error: str | None = None
    started_at: datetime
    finished_at: datetime | None = None


class AlreadyRunningError(Exception):
    """Only one run at a time."""


class CardJobs:
    def __init__(self, store: CardStore) -> None:
        self._store = store
        self._lock = threading.Lock()
        self._run: CardRun | None = None
        self._renamed: dict[str, str] = {}  # files moved during the run: name at its start, now

    def current(self) -> CardRun | None:
        """The run in progress, or the last one."""
        with self._lock:
            return self._run.model_copy(deep=True) if self._run else None

    def start(
        self,
        outcomes: Iterator[Outcome],
        wanted: int,
        model: str,
        missing_model: str | None = None,
    ) -> CardRun:
        """Save the cards of `outcomes` in a thread. Raises `AlreadyRunningError`."""
        with self._lock:
            if self._run and self._run.finished_at is None:
                raise AlreadyRunningError
            run = CardRun(
                wanted=wanted,
                model=model,
                missing_model=missing_model,
                started_at=datetime.now(UTC),
            )
            self._run = run
            self._renamed = {}
            started = run.model_copy(deep=True)
        # A daemon, so that the server can be closed during a run.
        threading.Thread(
            target=self._work, args=(run, outcomes), name="cards", daemon=True
        ).start()
        return started

    def stop(self) -> CardRun | None:
        """Stop after the current passage. Harmless when nothing is running."""
        with self._lock:
            if self._run and self._run.state == "running":
                self._run.state = "stopping"
        return self.current()

    def rename_source(self, name: str, new_name: str) -> None:
        """A file was moved: keep its cards, also those the run has yet to make."""
        with self._lock:
            for original, now in self._renamed.items():
                if now == name:
                    self._renamed[original] = new_name
            self._renamed.setdefault(name, new_name)
            self._store.rename_source(name, new_name)

    def _work(self, run: CardRun, outcomes: Iterator[Outcome]) -> None:
        error: str | None = None
        try:
            for outcome in outcomes:
                if not self._save(run, outcome):
                    break
        except (OllamaError, EmbedderUnavailableError) as exc:
            error = str(exc)
        except Exception:  # whatever it is, the run must not look alive forever
            logger.exception("Drafting cards failed")
            error = "Drafting cards failed unexpectedly. The server's log says why."
        with self._lock:
            if error:
                run.state, run.error = "failed", error
            else:
                run.state = "stopped" if run.state == "stopping" else "done"
            run.finished_at = datetime.now(UTC)

    def _save(self, run: CardRun, outcome: Outcome) -> bool:
        """Keep the cards of one passage. Returns whether to go on."""
        with self._lock:
            self._store.add(
                [
                    card.model_copy(
                        update={"source": self._renamed.get(card.source, card.source)}
                    )
                    for card in outcome.cards
                ]
            )
            run.made += len(outcome.cards)
            run.passages += 1
            reasons = Counter(run.rejected)
            reasons.update(reason for _, reason in outcome.rejected)
            run.rejected = dict(reasons)
            return run.state == "running"
