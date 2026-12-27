"""Saved conversations, in one SQLite file on this machine.

They live outside the index folder on purpose: people are told to delete that folder when they
change the embedding model, and that must not take their conversations with it.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, TypeAdapter

FILE_NAME = "chats.db"
MAX_TITLE_CHARS = 200

_SCHEMA = """
CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    messages TEXT NOT NULL
)
"""


class SavedSource(BaseModel):
    number: int
    source: str
    page: int
    snippet: str
    score: float


class SavedMessage(BaseModel):
    """One message as the UI shows it."""

    role: Literal["user", "assistant"]
    content: str = Field(max_length=200_000)
    kind: Literal["ask", "search"] = "ask"
    sources: list[SavedSource] = Field(default_factory=list, max_length=50)
    searched_for: str | None = None
    answered: bool | None = None
    stopped: bool = False
    error: bool = False


class ChatSummary(BaseModel):
    id: str
    title: str
    created_at: datetime
    updated_at: datetime


class SavedChat(ChatSummary):
    messages: list[SavedMessage]


_MESSAGES = TypeAdapter(list[SavedMessage])


class ChatStore:
    """Opens a connection per call, so it can be used from any thread."""

    def __init__(self, directory: Path) -> None:
        self._path = directory / FILE_NAME

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self._path, timeout=10)) as connection:
            connection.execute(_SCHEMA)
            with connection:  # commits, or rolls back on an error
                yield connection

    def list(self) -> list[ChatSummary]:
        """Every conversation, the most recently used first."""
        if not self._path.exists():
            return []
        with self._connect() as db:
            rows = db.execute(
                "SELECT id, title, created_at, updated_at FROM chats ORDER BY updated_at DESC, id"
            ).fetchall()
        return [
            ChatSummary(id=row[0], title=row[1], created_at=row[2], updated_at=row[3])
            for row in rows
        ]

    def get(self, chat_id: str) -> SavedChat | None:
        if not self._path.exists():
            return None
        with self._connect() as db:
            row = db.execute(
                "SELECT id, title, created_at, updated_at, messages FROM chats WHERE id = ?",
                (chat_id,),
            ).fetchone()
        if row is None:
            return None
        return SavedChat(
            id=row[0],
            title=row[1],
            created_at=row[2],
            updated_at=row[3],
            messages=_MESSAGES.validate_json(row[4]),
        )

    def save(self, chat_id: str, title: str, messages: Sequence[SavedMessage]) -> ChatSummary:
        """Create the conversation, or replace its title and messages."""
        now = datetime.now(UTC)
        body = _MESSAGES.dump_json(list(messages)).decode()
        with self._connect() as db:
            created = db.execute(
                "INSERT INTO chats (id, title, created_at, updated_at, messages) "
                "VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET "
                "title = excluded.title, updated_at = excluded.updated_at, "
                "messages = excluded.messages RETURNING created_at",
                (chat_id, title, now.isoformat(), now.isoformat(), body),
            ).fetchone()[0]
        return ChatSummary(id=chat_id, title=title, created_at=created, updated_at=now)

    def delete(self, chat_id: str) -> bool:
        """Remove a conversation. Returns False when there is none with this ID."""
        if not self._path.exists():
            return False
        with self._connect() as db:
            return db.execute("DELETE FROM chats WHERE id = ?", (chat_id,)).rowcount > 0
