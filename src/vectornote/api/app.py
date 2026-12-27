"""FastAPI application factory."""

from __future__ import annotations

import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from vectornote import __version__
from vectornote.api.deps import get_settings
from vectornote.api.limits import UploadSizeLimit
from vectornote.api.origins import LocalRequestsOnly
from vectornote.api.routes import router
from vectornote.embeddings.encoder import EmbedderUnavailableError
from vectornote.store import EmbeddingModelMismatchError


def _env_list(name: str, default: str) -> list[str]:
    return [item.strip() for item in os.environ.get(name, default).split(",") if item.strip()]


def _model_mismatch(request: Request, exc: Exception) -> JSONResponse:
    # The exception text has the index's path, which the API does not show.
    detail = (
        "The index was built with a different embedding model. Switch "
        "VECTORNOTE_EMBEDDING_MODEL back, or delete the index folder and ingest again."
    )
    return JSONResponse({"detail": detail}, status_code=503)


def _embedder_unavailable(request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse({"detail": str(exc)}, status_code=503)


def create_app() -> FastAPI:
    app = FastAPI(title="VectorNote API", version=__version__)
    # Added before CORS, so that CORS wraps it and a refusal still reaches the browser.
    app.add_middleware(
        UploadSizeLimit,
        limit_mb=lambda: app.dependency_overrides.get(get_settings, get_settings)().max_upload_mb,
    )
    origins = _env_list("VECTORNOTE_CORS_ORIGINS", "http://localhost:3000")
    hosts = _env_list("VECTORNOTE_ALLOWED_HOSTS", "localhost,127.0.0.1,::1")
    app.add_middleware(LocalRequestsOnly, hosts=hosts, origins=origins)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_exception_handler(EmbeddingModelMismatchError, _model_mismatch)
    app.add_exception_handler(EmbedderUnavailableError, _embedder_unavailable)
    app.include_router(router)
    return app


app = create_app()
