"""Saved flashcards with their schedule and review history, in one SQLite file on this machine.

FSRS decides when a card comes back. Its state is stored with the card, and every review is kept,
so the schedule can later be recomputed or tuned to the person.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import fsrs
from pydantic import BaseModel

from vectornote.cards.generate import CardDraft

FILE_NAME = "cards.db"
NEW_PER_DAY = 20

_SCHEMA = """
CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    status TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    quote TEXT NOT NULL,
    source TEXT NOT NULL,
    page INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    due TEXT,
    schedule TEXT
);
CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY,
    card_id INTEGER NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    rating INTEGER NOT NULL,
    reviewed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_by_card ON reviews (card_id, reviewed_at);
"""
_COLUMNS = "id, status, question, answer, quote, source, page, created_at, due"

# Rejected cards are kept, so that the same question is not drafted again.
CardStatus = Literal["draft", "approved", "rejected"]


class SavedCard(CardDraft):
    id: int
    status: CardStatus
    created_at: datetime
    due: datetime | None  # None: never reviewed


class Review(BaseModel):
    rating: int  # 1 again, 2 hard, 3 good, 4 easy
    reviewed_at: datetime


class NotApprovedError(Exception):
    """Only approved cards are reviewed."""


def _stamp(moment: datetime) -> str:
    """UTC with a fixed width, so that the text sorts by time."""
    return moment.astimezone(UTC).isoformat(timespec="microseconds")


def _card(row: Sequence[object]) -> SavedCard:
    return SavedCard.model_validate(dict(zip(_COLUMNS.split(", "), row, strict=True)))


def _in_course(course: str | None) -> tuple[str, list[str]]:
    """A condition for the files of a course (the first folder of the name), or for all."""
    if course is None:
        return "1", []
    return "substr(source, 1, length(?)) = ?", [f"{course}/"] * 2


class CardStore:
    """Opens a connection per call, so it can be used from any thread."""

    def __init__(self, directory: Path, scheduler: fsrs.Scheduler | None = None) -> None:
        self._path = directory / FILE_NAME
        self._scheduler = scheduler or fsrs.Scheduler()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self._path, timeout=10)) as connection:
            connection.executescript(_SCHEMA)
            connection.execute("PRAGMA foreign_keys = ON")
            with connection:  # commits, or rolls back on an error
                yield connection

    def add(self, drafts: Sequence[CardDraft]) -> list[SavedCard]:
        """Save new cards as drafts."""
        now = _stamp(datetime.now(UTC))
        with self._connect() as db:
            return [
                _card(
                    db.execute(
                        "INSERT INTO cards (status, question, answer, quote, source, page, "
                        "created_at) VALUES ('draft', ?, ?, ?, ?, ?, ?) "
                        f"RETURNING {_COLUMNS}",
                        (d.question, d.answer, d.quote, d.source, d.page, now),
                    ).fetchone()
                )
                for d in drafts
            ]

    def update(
        self,
        card_id: int,
        status: CardStatus | None = None,
        question: str | None = None,
        answer: str | None = None,
    ) -> SavedCard | None:
        """Change what is given. Returns None when there is no such card."""
        if not self._path.exists():
            return None
        with self._connect() as db:
            row = db.execute(
                "UPDATE cards SET status = coalesce(?, status), "
                "question = coalesce(?, question), answer = coalesce(?, answer) "
                f"WHERE id = ? RETURNING {_COLUMNS}",
                (status, question, answer, card_id),
            ).fetchone()
        return _card(row) if row else None

    def delete(self, card_id: int) -> bool:
        """Remove a card and its reviews. Returns False when there is no such card."""
        if not self._path.exists():
            return False
        with self._connect() as db:
            return db.execute("DELETE FROM cards WHERE id = ?", (card_id,)).rowcount > 0

    def rename_source(self, name: str, new_name: str) -> None:
        """Keep the cards of a file that was moved."""
        if self._path.exists():
            with self._connect() as db:
                db.execute("UPDATE cards SET source = ? WHERE source = ?", (new_name, name))

    def due(self, course: str | None = None, now: datetime | None = None) -> list[SavedCard]:
        """The cards to review now: those that are due, then new ones, a few per day.

        The day starts at midnight on this machine. The daily limit counts all courses together.
        """
        if not self._path.exists():
            return []
        now = now or datetime.now(UTC)
        midnight = now.astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
        condition, values = _in_course(course)
        select = f"SELECT {_COLUMNS} FROM cards WHERE status = 'approved' AND {condition}"
        with self._connect() as db:
            started = db.execute(
                "SELECT count(*) FROM (SELECT min(reviewed_at) AS first FROM reviews "
                "GROUP BY card_id) WHERE first >= ?",
                (_stamp(midnight),),
            ).fetchone()[0]
            rows = db.execute(
                f"{select} AND due <= ? ORDER BY due, id", (*values, _stamp(now))
            ).fetchall()
            rows += db.execute(
                f"{select} AND due IS NULL ORDER BY id LIMIT ?",
                (*values, max(0, NEW_PER_DAY - started)),
            ).fetchall()
        return [_card(row) for row in rows]

    def review(
        self, card_id: int, rating: int, now: datetime | None = None
    ) -> SavedCard | None:
        """Record how well the card was remembered and schedule it again.

        Returns None when there is no such card, and raises `NotApprovedError` for a draft or a
        rejected card.
        """
        if not self._path.exists():
            return None
        now = (now or datetime.now(UTC)).astimezone(UTC)
        with self._connect() as db:
            # Locked before reading, so that two reviews at once do not lose one of them.
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT status, schedule FROM cards WHERE id = ?", (card_id,)
            ).fetchone()
            if row is None:
                return None
            if row[0] != "approved":
                raise NotApprovedError(card_id)
            state = (
                fsrs.Card.from_json(row[1]) if row[1] else fsrs.Card(card_id=card_id, due=now)
            )
            state, _ = self._scheduler.review_card(state, fsrs.Rating(rating), now)
            db.execute(
                "INSERT INTO reviews (card_id, rating, reviewed_at) VALUES (?, ?, ?)",
                (card_id, rating, _stamp(now)),
            )
            saved = db.execute(
                f"UPDATE cards SET due = ?, schedule = ? WHERE id = ? RETURNING {_COLUMNS}",
                (_stamp(state.due), state.to_json(), card_id),
            ).fetchone()
        return _card(saved)

    def reviews(self, card_id: int) -> Sequence[Review]:
        """The review history of a card, the oldest first."""
        if not self._path.exists():
            return []
        with self._connect() as db:
            rows = db.execute(
                "SELECT rating, reviewed_at FROM reviews WHERE card_id = ? "
                "ORDER BY reviewed_at, id",
                (card_id,),
            ).fetchall()
        return [Review(rating=row[0], reviewed_at=row[1]) for row in rows]

    # Last in the class, because `list` hides the type of that name below it.
    def list(
        self, status: CardStatus | None = None, course: str | None = None
    ) -> list[SavedCard]:
        """The cards, the oldest first."""
        if not self._path.exists():
            return []
        condition, values = _in_course(course)
        with self._connect() as db:
            rows = db.execute(
                f"SELECT {_COLUMNS} FROM cards WHERE (? IS NULL OR status = ?) AND {condition} "
                "ORDER BY id",
                (status, status, *values),
            ).fetchall()
        return [_card(row) for row in rows]
