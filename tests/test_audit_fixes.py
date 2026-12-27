"""Regression tests for the problems found in the 1.0 audit."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from vectornote.api.app import create_app
from vectornote.api.deps import get_service, get_settings
from vectornote.config import Settings
from vectornote.embeddings.hashing import HashingEmbedder
from vectornote.generation import OllamaClient, OllamaUnavailableError
from vectornote.service import RagService


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    data = tmp_path / "data"
    (data / "networks").mkdir(parents=True)
    (data / "os.md").write_text("A mutex protects a critical section. " * 40)
    (data / "networks" / "ip, v4.md").write_text("A subnet mask splits an address.")
    return Settings(
        data_dir=data, chroma_dir=tmp_path / "db", embedding_model="hashing", min_relevance=0.0
    )


@pytest.fixture
def service(settings: Settings) -> RagService:
    return RagService(settings)


@pytest.fixture
def client(settings: Settings, service: RagService) -> TestClient:
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_service] = lambda: service
    return TestClient(app, raise_server_exceptions=False)


# ---- other websites ------------------------------------------------------


@pytest.mark.parametrize(
    ("headers", "status"),
    [
        ({}, 200),  # curl and scripts send no Origin
        ({"Origin": "http://localhost:3000"}, 200),
        ({"Origin": "http://127.0.0.1:8000"}, 200),
        ({"Host": "localhost:8000"}, 200),
        ({"Host": "[::1]:8000"}, 200),
        ({"Origin": "https://evil.example"}, 403),
        ({"Origin": "http://localhost.evil.example"}, 403),
        ({"Origin": "null"}, 403),
        ({"Host": "evil.example"}, 403),
        ({"Host": "evil.example:8000", "Origin": "http://evil.example:8000"}, 403),
    ],
)
def test_only_local_pages_can_upload(
    client: TestClient, settings: Settings, headers: dict[str, str], status: int
) -> None:
    r = client.post("/ingest", files={"file": ("new.md", b"Some text.")}, headers=headers)
    assert r.status_code == status
    assert (settings.data_dir / "new.md").exists() == (status == 200)


def test_a_configured_origin_and_host_are_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VECTORNOTE_CORS_ORIGINS", "https://notes.example")
    monkeypatch.setenv("VECTORNOTE_ALLOWED_HOSTS", "192.168.1.20")
    client = TestClient(create_app())
    lan = {"Host": "192.168.1.20"}
    assert client.get("/health", headers=lan).status_code == 200
    assert client.get("/health", headers=lan | {"Origin": "https://notes.example"}).is_success
    assert client.get("/health", headers={"Host": "localhost"}).status_code == 403


# ---- the document list matches the index ---------------------------------


def test_files_copied_by_hand_are_listed_then_indexed(client: TestClient) -> None:
    before = {d["name"]: d["chunks"] for d in client.get("/documents").json()}
    assert before == {"networks/ip, v4.md": 0, "os.md": 0}
    assert {r["status"] for r in client.post("/documents/index").json()} == {"added"}
    assert all(d["chunks"] > 0 for d in client.get("/documents").json())


def test_one_unreadable_file_does_not_stop_the_others(
    client: TestClient, settings: Settings
) -> None:
    (settings.data_dir / "broken.pdf").write_bytes(b"not a pdf")
    results = {r["filename"]: r for r in client.post("/documents/index").json()}
    assert results["broken.pdf"]["status"] == "failed"
    assert "broken.pdf" in results["broken.pdf"]["error"]
    assert results["os.md"]["status"] == "added"


def test_a_document_in_a_folder_can_be_deleted(client: TestClient, settings: Settings) -> None:
    client.post("/documents/index")
    assert client.delete("/documents/networks%2Fip%2C%20v4.md").status_code == 200
    assert not (settings.data_dir / "networks" / "ip, v4.md").exists()
    assert [d["name"] for d in client.get("/documents").json()] == ["os.md"]


def test_an_indexed_document_without_a_file_is_listed(
    client: TestClient, settings: Settings
) -> None:
    client.post("/documents/index")
    (settings.data_dir / "os.md").unlink()
    [orphan] = [d for d in client.get("/documents").json() if d["name"] == "os.md"]
    assert orphan["size_bytes"] is None and orphan["chunks"] > 0


def test_delete_does_not_follow_a_linked_folder_outside(
    service: RagService, settings: Settings, tmp_path: Path
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.md").write_text("keep me")
    (settings.data_dir / "link").symlink_to(outside)
    with pytest.raises(ValueError):
        service.delete_document("link/keep.md")
    assert (outside / "keep.md").exists()


# ---- search and indexing -------------------------------------------------


@pytest.mark.parametrize("mode", ["vector", "bm25", "hybrid"])
def test_an_empty_source_list_finds_nothing(
    service: RagService, settings: Settings, mode: str
) -> None:
    list(service.ingest_directory(settings.data_dir))
    assert service.search("mutex", mode=mode)
    assert service.search("mutex", sources=[], mode=mode) == []


def test_changed_chunk_settings_reindex_the_files(service: RagService, settings: Settings) -> None:
    list(service.ingest_directory(settings.data_dir))
    before = service.index_size()
    smaller = RagService(replace(settings, chunk_size=200, chunk_overlap=20), store=service.store)
    assert {r.status for r in smaller.ingest_directory(settings.data_dir)} == {"updated"}
    assert smaller.index_size() > before
    assert {r.status for r in smaller.ingest_directory(settings.data_dir)} == {"unchanged"}


# ---- clear errors --------------------------------------------------------


@pytest.mark.parametrize("error", [httpx.ReadError, httpx.RemoteProtocolError])
def test_a_lost_ollama_connection_is_reported(error: type[httpx.TransportError]) -> None:
    def drop(request: httpx.Request) -> httpx.Response:
        raise error("connection reset")

    llm = OllamaClient("http://ollama", "m", transport=httpx.MockTransport(drop))
    messages = [{"role": "user", "content": "hi"}]
    with pytest.raises(OllamaUnavailableError, match="connection to Ollama was lost"):
        llm.complete(messages)
    with pytest.raises(OllamaUnavailableError, match="connection to Ollama was lost"):
        list(llm.stream(messages))


@pytest.mark.parametrize("path", ["/ask", "/ask/stream"])
def test_a_different_embedding_model_is_explained(
    client: TestClient, service: RagService, settings: Settings, path: str
) -> None:
    list(service.ingest_directory(settings.data_dir))
    other = HashingEmbedder()
    other.name = "another-model"
    service._store, service._embedder = None, other
    r = client.post(path, json={"question": "What is a mutex?"})
    assert r.status_code == 503
    assert "different embedding model" in r.json()["detail"]
    assert str(settings.chroma_dir) not in r.json()["detail"]
