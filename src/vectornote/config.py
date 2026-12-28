"""Runtime settings, read from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _env(name: str, default: str) -> str:
    return os.environ.get(f"VECTORNOTE_{name}", default)


@dataclass(frozen=True)
class Settings:
    """Central configuration for VectorNote."""

    ollama_url: str = field(default_factory=lambda: _env("OLLAMA_URL", "http://localhost:11434"))
    llm_model: str = field(default_factory=lambda: _env("LLM_MODEL", "llama3.2:3b"))
    cards_model: str = field(default_factory=lambda: _env("CARDS_MODEL", "qwen2.5:7b"))
    embedding_model: str = field(
        default_factory=lambda: _env(
            "EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2"
        )
    )
    data_dir: Path = field(default_factory=lambda: Path(_env("DATA_DIR", "data")))
    chroma_dir: Path = field(default_factory=lambda: Path(_env("CHROMA_DIR", "chroma_db")))
    chats_dir: Path = field(default_factory=lambda: Path(_env("CHATS_DIR", "chats")))
    cards_dir: Path = field(default_factory=lambda: Path(_env("CARDS_DIR", "cards")))
    retrieval_mode: str = field(default_factory=lambda: _env("RETRIEVAL_MODE", "hybrid"))
    min_relevance: float = field(default_factory=lambda: float(_env("MIN_RELEVANCE", "0.35")))
    chunk_size: int = field(default_factory=lambda: int(_env("CHUNK_SIZE", "800")))
    chunk_overlap: int = field(default_factory=lambda: int(_env("CHUNK_OVERLAP", "100")))
    top_k: int = 5
    max_upload_mb: int = field(default_factory=lambda: int(_env("MAX_UPLOAD_MB", "50")))

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024
