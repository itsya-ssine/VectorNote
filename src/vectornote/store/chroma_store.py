"""ChromaDB-backed chunk store."""

from __future__ import annotations

import os
import tempfile
from collections import Counter
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import chromadb
from chromadb.config import Settings as ChromaSettings

from vectornote.models import Chunk, SearchResult

# Stay well below Chroma's per-call batch limit.
BATCH_SIZE = 1000


class EmbeddingModelMismatchError(RuntimeError):
    """The store was built with a different embedding model than the one requested."""


class ChromaStore:
    """Persistent vector store, one collection, cosine similarity.

    Embeddings are always computed by VectorNote (never by Chroma), and Chroma's
    telemetry is switched off. The embedding model name is saved with the
    collection, so mixing vectors from two different models is refused.
    """

    def __init__(
        self,
        path: Path,
        embedding_model: str,
        collection_name: str = "vectornote",
    ) -> None:
        path.mkdir(parents=True, exist_ok=True)
        self._revision_file = path / "vectornote.revision"
        client = chromadb.PersistentClient(
            path=str(path),
            settings=ChromaSettings(anonymized_telemetry=False),
        )
        self._collection = client.get_or_create_collection(
            name=collection_name,
            embedding_function=None,
            metadata={"hnsw:space": "cosine", "embedding_model": embedding_model},
        )
        stored = (self._collection.metadata or {}).get("embedding_model")
        if stored != embedding_model:
            raise EmbeddingModelMismatchError(
                f"The index in {path} was built with '{stored}', not '{embedding_model}'. "
                "Delete that folder and ingest again, or switch the model back."
            )

    def count(self) -> int:
        return int(self._collection.count())

    def revision(self) -> int:
        """Counter that changes whenever chunks are added or removed.

        It lives on disk, so other processes (for example a CLI `ingest` while the API
        is running) can tell that their cached keyword index is out of date.
        """
        try:
            return int(self._revision_file.read_text())
        except (FileNotFoundError, ValueError):
            return 0

    def _bump_revision(self) -> None:
        handle, temp_name = tempfile.mkstemp(dir=self._revision_file.parent)
        with os.fdopen(handle, "w") as temp:
            temp.write(str(self.revision() + 1))
        os.replace(temp_name, self._revision_file)

    def add(
        self,
        chunks: Sequence[Chunk],
        embeddings: Sequence[Sequence[float]],
        file_hash: str | None = None,
    ) -> None:
        """Insert chunks, replacing any chunk with the same ID (safe to re-run).

        `file_hash` (content hash of the source file) is stored with every chunk so
        unchanged files can be skipped on the next ingest.
        """
        if len(chunks) != len(embeddings):
            raise ValueError(f"{len(chunks)} chunks but {len(embeddings)} embeddings")
        for start in range(0, len(chunks), BATCH_SIZE):
            end = start + BATCH_SIZE
            batch = chunks[start:end]
            vectors: Any = [list(v) for v in embeddings[start:end]]
            metadatas: Any = [self._metadata(c, file_hash) for c in batch]
            self._collection.upsert(
                ids=[c.chunk_id for c in batch],
                embeddings=vectors,
                documents=[c.text for c in batch],
                metadatas=metadatas,
            )
        if len(chunks) > 0:
            self._bump_revision()

    @staticmethod
    def _metadata(chunk: Chunk, file_hash: str | None) -> dict[str, str | int]:
        meta: dict[str, str | int] = {"source": chunk.source, "page": chunk.page}
        if file_hash is not None:
            meta["file_hash"] = file_hash
        return meta

    def get_file_hash(self, source: str) -> str | None:
        """Content hash recorded when `source` was last ingested, if any."""
        found: Any = self._collection.get(
            where={"source": source}, limit=1, include=["metadatas"]
        )
        metas = found["metadatas"] or []
        value = metas[0].get("file_hash") if metas else None
        return str(value) if value is not None else None

    def query(
        self,
        embedding: Sequence[float],
        top_k: int,
        sources: Sequence[str] | None = None,
    ) -> list[SearchResult]:
        """Return the `top_k` closest chunks, best first. `sources` limits the search.

        An empty `sources` list means "no file", so it finds nothing.
        """
        total = self.count()
        if total == 0 or top_k <= 0 or (sources is not None and not sources):
            return []
        where: Any = {"source": {"$in": list(sources)}} if sources else None
        query_vectors: Any = [list(embedding)]
        raw: Any = self._collection.query(
            query_embeddings=query_vectors,
            n_results=min(top_k, total),
            where=where,
            include=["documents", "metadatas", "distances"],
        )
        results: list[SearchResult] = []
        for chunk_id, text, meta, distance in zip(
            raw["ids"][0],
            raw["documents"][0],
            raw["metadatas"][0],
            raw["distances"][0],
            strict=True,
        ):
            chunk = Chunk(
                chunk_id=chunk_id,
                text=text,
                source=str(meta["source"]),
                page=int(meta["page"]),
            )
            similarity = 1.0 - float(distance)
            results.append(SearchResult(chunk=chunk, score=similarity, vector_score=similarity))
        return results

    def delete_by_source(self, source: str) -> int:
        """Remove every chunk of one file. Returns how many were removed."""
        found: Any = self._collection.get(where={"source": source}, include=[])
        ids: list[str] = list(found["ids"])
        for start in range(0, len(ids), BATCH_SIZE):
            self._collection.delete(ids=ids[start:start + BATCH_SIZE])
        if ids:
            self._bump_revision()
        return len(ids)

    def list_sources(self) -> dict[str, int]:
        """Map each indexed file to its number of chunks."""
        found: Any = self._collection.get(include=["metadatas"])
        counts = Counter(str(meta["source"]) for meta in found["metadatas"] or [])
        return dict(sorted(counts.items()))

    def all_chunks(self) -> list[Chunk]:
        """Every indexed chunk, ordered by chunk ID (used to build the keyword index)."""
        chunks: list[Chunk] = []
        offset = 0
        while True:
            found: Any = self._collection.get(
                include=["documents", "metadatas"], limit=BATCH_SIZE, offset=offset
            )
            ids = found["ids"]
            if not ids:
                break
            rows = zip(ids, found["documents"], found["metadatas"], strict=True)
            for chunk_id, text, meta in rows:
                chunks.append(
                    Chunk(
                        chunk_id=chunk_id,
                        text=text,
                        source=str(meta["source"]),
                        page=int(meta["page"]),
                    )
                )
            offset += len(ids)
        return sorted(chunks, key=lambda c: c.chunk_id)

    def get_embeddings(self, chunk_ids: Sequence[str]) -> dict[str, list[float]]:
        """Stored vectors for the given chunk IDs (unknown IDs are left out)."""
        if not chunk_ids:
            return {}
        found: Any = self._collection.get(ids=list(chunk_ids), include=["embeddings"])
        vectors = found["embeddings"]
        if vectors is None:
            return {}
        return {
            chunk_id: [float(x) for x in vector]
            for chunk_id, vector in zip(found["ids"], vectors, strict=True)
        }
