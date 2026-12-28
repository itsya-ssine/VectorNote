# Changelog

All notable changes to VectorNote. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-12-28

Your documents, index, chats and settings keep working; there is nothing to migrate.

### Added

- **Flashcards:** the local model drafts cards from your documents, and you approve, edit or reject each one. A card quotes the sentence it is based on, and cards that fail the automatic checks are dropped before you see them.
- **Study:** approved cards come back on an FSRS schedule, with at most 20 new ones a day. Every review is kept.
- **Flashcards screen** in the web UI: study by keyboard or mouse, make cards in the background with progress and a Stop button, and open the original page next to a card.
- `vectornote cards generate`, and `/cards` in the API.
- `VECTORNOTE_CARDS_MODEL` (default `qwen2.5:7b`). **Get it with `ollama pull qwen2.5:7b`** (about 4.7 GB); without it the chat model writes the cards, and you will reject more of them.
- `VECTORNOTE_CARDS_DIR` for the saved cards, and a `cards` volume with Docker. **With the prebuilt images, download `docker-compose.prebuilt.yml` again**, or your cards are lost when the container is replaced.

## [1.2.0] - 2026-12-28

### Added

- **File viewer:** "Open page" on a source opens the file next to the chat, on the cited page and with the passage highlighted (PDF, Markdown and text, `GET /files/{name}`).
- **Courses:** a folder in `data/` is a course. The web UI groups documents by course, searches a single course, uploads into one and moves files between them (`POST /documents/move`, `course` in `/documents` and `/ingest`).
- `--course` for `vectornote search`, `ask` and `chat`.

### Changed

- The sidebar shows documents in folders under their course instead of with their full path.

## [1.1.0] - 2026-12-27

### Added

- **Saved chats:** conversations in the web UI are saved on your machine (`VECTORNOTE_CHATS_DIR`), listed in the sidebar, reopened after a refresh, and can be exported as Markdown.
- **Formatted answers:** lists, tables, code and LaTeX formulas. Images in answers are never loaded.
- **Model picker:** choose any installed Ollama model, and see when Ollama is not running (`GET /models`, `model` in `/ask`).
- **Search mode:** see the matching passages without waiting for the model (`POST /search`).
- Unit tests for the web helpers (`npm test`).

### Fixed

- The web UI works when opened from another machine over plain HTTP, where browsers do not offer `crypto.randomUUID`.

## [1.0.1] - 2026-12-27

After upgrading, the next `vectornote ingest` re-indexes every file once, because the index now also records the chunk settings.

### Added

- `POST /documents/index` and an "Index now" button for files copied into `data/` by hand.
- `VECTORNOTE_ALLOWED_HOSTS`. **If you open VectorNote from another machine, add the address you use**, or requests get a 403.

### Changed

- `GET /documents` lists files in folders and everything indexed, with a `chunks` count. `size_bytes` is null when the file is not in `data/`.
- Uploading a file without any text (such as a scan) is refused with 422 instead of being stored as `empty`.

### Fixed

- Uploading a scan no longer replaces an existing document of the same name.
- Documents in folders of `data/` can be deleted through the API and the UI.
- An empty `sources` list finds nothing instead of searching every document.
- Changing the chunk settings re-indexes files on the next `ingest`.
- A dropped connection to Ollama, or an index built with another embedding model, gives a clear 503 instead of a 500.

### Security

- Other websites can no longer send requests to the API through your browser: unknown `Host` and foreign `Origin` headers are refused.
- Updated dependencies with known vulnerabilities, including Vite.

## [1.0.0] - 2026-11-05

First release: an offline, privacy-first RAG study assistant. Ask questions about your own PDFs, slides and notes and get answers that cite the file and page they came from, with everything running on your machine.

### Added

- **Ingestion:** PDF, Markdown and text files, with cleaning (running headers and footers, page numbers, ligatures, hyphenated line breaks), sentence-aware chunking that never crosses a page, stable chunk IDs, and incremental indexing by content hash.
- **Search:** vector search (`all-MiniLM-L6-v2`), BM25 keyword search and hybrid search with Reciprocal Rank Fusion, which is the default. On the 35 answerable evaluation questions it finds the right page in the top 3 every time (hit@3 100%, hit@1 77%), with a search latency of about 20 ms.
- **Answers:** grounded in the retrieved passages through a local LLM (Ollama, `llama3.2:3b` by default), with `[1]` `[2]` citations mapped back to file and page, and an "I couldn't find it in your documents" answer (also in French) when nothing relevant is found. On the evaluation set it refused all 7 unanswerable questions.
- **Streaming answers** word by word (Server-Sent Events), which stop generating when the client disconnects.
- **Conversation memory:** follow-ups such as "explain that more" are rewritten into standalone questions before searching. The server stores nothing; clients send the history.
- **HTTP API** (FastAPI): `/health`, `/documents` (list and delete), `/ingest`, `/ask` and `/ask/stream`.
- **Web UI** (React and TypeScript): streaming chat with a Stop button, clickable citations that open and highlight the source passage, copy buttons, upload with progress, per-document search filter, keyboard shortcuts, empty and error states, and a layout for phones.
- **Command line:** `ingest`, `search`, `ask`, `chat`, `inspect`, `serve` and `eval`.
- **Evaluation:** a harness (`vectornote eval run`), a 46-question evaluation set with expected pages, and benchmarks for retrieval modes, chunk sizes, the relevance threshold and answer quality, with the raw results in `eval/results/`.
- **Static demo** on Vercel, with canned answers and no backend: <https://vector-note.vercel.app/>.
- **Docker:** `docker compose up --build` starts the API, the web UI and Ollama. Images use the CPU build of PyTorch and include the embedding model, so they run offline. Images for each release are published to `ghcr.io/itsya-ssine/vectornote-api` and `vectornote-web`, and `docker-compose.prebuilt.yml` runs them without cloning the repository.
- `make dev` runs the API and the web UI together.

### Security

- Uploads are limited to `.pdf`, `.md` and `.txt` files of at most `VECTORNOTE_MAX_UPLOAD_MB` (50 by default); an oversized upload is refused with 413 before it is stored.
- File names are reduced to a plain name inside the data directory (no folders, no `..`, no hidden files, at most 200 bytes). Errors name the file and never a path on the server.
- The API has no login and listens on `127.0.0.1` by default; the Docker setup publishes its ports on `127.0.0.1` only.

### Known limitations

See [Limitations](https://github.com/itsya-ssine/VectorNote#limitations) in the README: scanned PDFs need OCR, which is not included; retrieval was measured on English text only; and the 3B model cites the expected page in about 79% of answers.

[2.0.0]: https://github.com/itsya-ssine/VectorNote/releases/tag/v2.0.0
[1.2.0]: https://github.com/itsya-ssine/VectorNote/releases/tag/v1.2.0
[1.1.0]: https://github.com/itsya-ssine/VectorNote/releases/tag/v1.1.0
[1.0.1]: https://github.com/itsya-ssine/VectorNote/releases/tag/v1.0.1
[1.0.0]: https://github.com/itsya-ssine/VectorNote/releases/tag/v1.0.0
