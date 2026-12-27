from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def allow_test_client(monkeypatch: pytest.MonkeyPatch) -> None:
    """Starlette's TestClient calls itself `testserver`."""
    monkeypatch.setenv("VECTORNOTE_ALLOWED_HOSTS", "localhost,127.0.0.1,::1,testserver")
