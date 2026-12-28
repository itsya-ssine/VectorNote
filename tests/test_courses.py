"""Courses: the folders of the data directory."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from vectornote.api.app import create_app
from vectornote.api.deps import get_service, get_settings
from vectornote.cli import main
from vectornote.config import Settings
from vectornote.service import RagService, safe_course


@pytest.fixture
def service(tmp_path: Path) -> RagService:
    data = tmp_path / "data"
    (data / "Networks" / "week 1").mkdir(parents=True)
    (data / "os.md").write_text("A mutex protects a critical section.")
    (data / "Networks" / "ip.md").write_text("A subnet mask splits an address.")
    (data / "Networks" / "week 1" / "tcp.md").write_text("TCP opens with a handshake.")
    service = RagService(
        Settings(data_dir=data, chroma_dir=tmp_path / "db", embedding_model="hashing")
    )
    assert len(list(service.ingest_directory(data))) == 3
    return service


@pytest.fixture
def client(service: RagService) -> TestClient:
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: service.settings
    app.dependency_overrides[get_service] = lambda: service
    return TestClient(app, raise_server_exceptions=False)


def _names(service: RagService) -> set[str]:
    """The documents, after checking that the files and the index agree."""
    documents = service.documents()
    assert all(d.size_bytes is not None and d.chunks > 0 for d in documents), documents
    return {d.name for d in documents}


START = {"os.md", "Networks/ip.md", "Networks/week 1/tcp.md"}


def test_the_first_folder_is_the_course(client: TestClient) -> None:
    listed = {d["name"]: d["course"] for d in client.get("/documents").json()}
    assert listed == {
        "os.md": None,
        "Networks/ip.md": "Networks",
        "Networks/week 1/tcp.md": "Networks",
    }


@pytest.mark.parametrize(
    ("name", "folder"),
    [
        (" Databases ", "Databases"),
        ("Réseaux 2", "Réseaux 2"),
        ("a/b", "a_b"),
        ("../up", "_up"),
        (".hidden", "hidden"),
        ("é" * 200, "é" * 50),
    ],
)
def test_course_names_are_safe_folder_names(name: str, folder: str) -> None:
    assert safe_course(name) == folder


def _upload(client: TestClient, course: str | None, name: str = "new.md") -> tuple[int, str]:
    data = {} if course is None else {"course": course}
    r = client.post("/ingest", files={"file": (name, b"Some new text.")}, data=data)
    return r.status_code, r.json().get("filename", "")


def test_uploads_go_into_the_course(client: TestClient, service: RagService) -> None:
    assert _upload(client, None) == (200, "new.md")
    assert _upload(client, " ", "blank.md") == (200, "blank.md")
    assert _upload(client, "networks") == (200, "Networks/new.md")  # the course that exists
    assert _upload(client, "../Databases") == (200, "_Databases/new.md")
    (service.settings.data_dir / "C++").mkdir()
    assert _upload(client, "c++") == (200, "C++/new.md")
    assert _names(service) == START | {
        "new.md", "blank.md", "Networks/new.md", "_Databases/new.md", "C++/new.md"
    }


@pytest.mark.parametrize("course", ["..", "...", "os.md", "x" * 201])
def test_unusable_course_names_are_refused(
    client: TestClient, service: RagService, course: str
) -> None:
    assert _upload(client, course)[0] == 422
    move = client.post("/documents/move", json={"name": "Networks/ip.md", "course": course})
    assert move.status_code == 422
    assert _names(service) == START


def test_a_failed_upload_leaves_no_course_behind(client: TestClient, service: RagService) -> None:
    assert _upload(client, "Empty", "scan.exe")[0] == 415
    r = client.post("/ingest", files={"file": ("a.md", b" ")}, data={"course": "Empty"})
    assert r.status_code == 422
    assert not (service.settings.data_dir / "Empty").exists()


def test_a_linked_course_cannot_lead_outside(client: TestClient, service: RagService) -> None:
    outside = service.settings.data_dir.parent / "outside"
    outside.mkdir()
    (service.settings.data_dir / "Link").symlink_to(outside)
    assert _upload(client, "Link")[0] == 422
    move = client.post("/documents/move", json={"name": "os.md", "course": "Link"})
    assert move.status_code == 422
    assert list(outside.iterdir()) == []
    assert _names(service) == START


@pytest.mark.parametrize(
    ("name", "course", "new_name"),
    [
        ("os.md", "Systems", "Systems/os.md"),
        ("os.md", "networks", "Networks/os.md"),
        ("Networks/ip.md", None, "ip.md"),
        ("Networks/week 1/tcp.md", "Networks", "Networks/tcp.md"),
        ("Networks/ip.md", "Networks", "Networks/ip.md"),
    ],
)
def test_a_document_moves_with_its_passages(
    client: TestClient, service: RagService, name: str, course: str | None, new_name: str
) -> None:
    text = (service.settings.data_dir / name).read_text()
    r = client.post("/documents/move", json={"name": name, "course": course})
    assert (r.status_code, r.json()) == (200, {"filename": new_name})
    assert _names(service) == (START - {name}) | {new_name}
    assert service.search(text)[0].chunk.source == new_name
    # The next `ingest` has nothing to do.
    results = service.ingest_directory(service.settings.data_dir, prune=True)
    assert {result.status for result in results} == {"unchanged"}


def test_a_move_never_overwrites(client: TestClient, service: RagService) -> None:
    (service.settings.data_dir / "ip.md").write_text("Other notes.")
    r = client.post("/documents/move", json={"name": "Networks/ip.md", "course": None})
    assert r.status_code == 409
    assert (service.settings.data_dir / "ip.md").read_text() == "Other notes."
    assert (service.settings.data_dir / "Networks" / "ip.md").is_file()


def test_only_existing_files_move(client: TestClient) -> None:
    for name, status in (("missing.md", 404), ("../os.md", 422), ("Networks", 404)):
        r = client.post("/documents/move", json={"name": name, "course": "Systems"})
        assert r.status_code == status, name


@pytest.mark.parametrize("step", ["index", "rename"])
def test_a_failed_move_changes_nothing(
    service: RagService, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    def fail(*args: object, **kwargs: object) -> None:
        raise OSError("disk full")

    with monkeypatch.context() as patch:
        if step == "index":
            patch.setattr(service.embedder, "encode", fail)
        else:
            patch.setattr(Path, "rename", fail)
        with pytest.raises(OSError, match="disk full"):
            service.move_document("os.md", "Networks")
    assert _names(service) == START


# ---- command line --------------------------------------------------------


@pytest.fixture
def workspace(service: RagService, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VECTORNOTE_DATA_DIR", str(service.settings.data_dir))
    monkeypatch.setenv("VECTORNOTE_CHROMA_DIR", str(service.settings.chroma_dir))
    monkeypatch.setenv("VECTORNOTE_EMBEDDING_MODEL", "hashing")


@pytest.mark.usefixtures("workspace")
def test_search_in_a_course(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["search", "mutex address handshake", "--course", "Networks"]) == 0
    out = capsys.readouterr().out
    assert "Networks/ip.md" in out and "Networks/week 1/tcp.md" in out
    assert "os.md" not in out

    assert main(["search", "mutex", "--course", "Networks", "--source", "os.md"]) == 0
    assert "os.md" in capsys.readouterr().out


@pytest.mark.usefixtures("workspace")
@pytest.mark.parametrize("command", [["search", "x"], ["ask", "x"], ["chat"]])
def test_an_unknown_course_is_an_error(
    command: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    assert main([*command, "--course", "Physics"]) == 2
    err = capsys.readouterr().err
    assert "no such course: Physics" in err
    assert "courses: Networks" in err
