"""The original files, as served to the viewer."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tests.pdf_helpers import make_pdf
from vectornote.api.app import create_app
from vectornote.api.deps import get_service, get_settings
from vectornote.config import Settings
from vectornote.service import RagService


@pytest.fixture
def data(tmp_path: Path) -> Path:
    folder = tmp_path / "data"
    (folder / "networks").mkdir(parents=True)
    (folder / "networks" / "ip, v4 é.md").write_text("<script>alert(1)</script> Un résumé.")
    make_pdf(folder / "os.pdf", ["A mutex protects a critical section."])
    return folder


@pytest.fixture
def client(data: Path, tmp_path: Path) -> TestClient:
    settings = Settings(data_dir=data, chroma_dir=tmp_path / "db", embedding_model="hashing")
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_service] = lambda: RagService(settings)
    return TestClient(app, raise_server_exceptions=False)


def test_a_pdf_is_served_as_it_is(client: TestClient, data: Path) -> None:
    r = client.get("/files/os.pdf")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["cross-origin-resource-policy"] == "same-origin"
    assert r.content == (data / "os.pdf").read_bytes()


def test_text_in_a_folder_is_never_served_as_a_web_page(client: TestClient) -> None:
    r = client.get("/files/networks/ip, v4 é.md")
    assert r.status_code == 200
    assert r.headers["content-type"] == "text/plain; charset=utf-8"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "Un résumé." in r.text


def test_other_files_and_missing_files_are_not_found(client: TestClient, data: Path) -> None:
    (data / "notes.html").write_text("<p>hi</p>")
    for name in ("missing.pdf", "notes.html", "networks", "networks/missing.md"):
        assert client.get(f"/files/{name}").status_code == 404, name


def test_names_outside_the_data_folder_are_refused(client: TestClient, data: Path) -> None:
    (data.parent / "secret.md").write_text("secret")
    (data / ".hidden.md").write_text("secret")
    (data / ".git").mkdir()
    (data / ".git" / "x.md").write_text("secret")
    absolute = str(data.parent / "secret.md").replace("/", "%2F")
    for name in (
        "%2E%2E/secret.md",
        "..%2Fsecret.md",
        "networks/%2E%2E/%2E%2E/secret.md",
        "..%5Csecret.md",
        ".hidden.md",
        ".git/x.md",
        "secret.md%00.pdf",
        absolute,
    ):
        r = client.get(f"/files/{name}")
        assert r.status_code in (404, 422), name
        assert "secret" not in r.text.replace("secret.md", ""), name


def test_links_that_lead_outside_are_refused(client: TestClient, data: Path) -> None:
    outside = data.parent / "outside"
    outside.mkdir()
    (outside / "secret.md").write_text("secret")
    (data / "link").symlink_to(outside)
    (data / "link.md").symlink_to(outside / "secret.md")
    assert client.get("/files/link/secret.md").status_code == 422
    assert client.get("/files/link.md").status_code == 422
