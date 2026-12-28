# Screenshots and publishing a release

There is no video demo. The README shows three screenshots, and the [live demo](https://vector-note.vercel.app/) lets anyone try the UI.

## Take the screenshots

Save them in `docs/assets/` as **`screenshot.png`** (chat), **`screenshot-study.png`** and **`screenshot-drafts.png`** (the README already points to those paths).

```bash
git switch main && git pull --ff-only origin main
make install
ollama pull llama3.2:3b
ollama pull qwen2.5:7b

VECTORNOTE_DATA_DIR=/tmp/demo-data VECTORNOTE_CHROMA_DIR=/tmp/demo-chroma \
  VECTORNOTE_CHATS_DIR=/tmp/demo-chats VECTORNOTE_CARDS_DIR=/tmp/demo-cards make dev
```

1. Open <http://localhost:3000> in a private window, 1920x1080, bookmarks bar hidden, light theme.
2. Upload `eval/example/corpus/os-lecture.pdf` into a course "Systems" and `reseaux.md` into "Networks" (original notes, safe to show). Do not use a real course PDF.
3. Ask **What is the difference between a mutex and a semaphore?** then a follow-up such as **Explain that more, with how each one works**, and wait for the answers.
4. Press **Open page** on the source, so that the page is next to the answer with the passage highlighted. Take the chat screenshot.
5. Under **Flashcards**, make a few cards and approve some of them. Take one screenshot of **Drafts**, and one of **Study** with the answer shown and its page open.
6. Save them as PNG, each under about 500 KB (squoosh.app or `pngquant` if one is larger).

## Publish a version

Set the version and the changelog first (see "Releasing" in the [README](../README.md)). After that pull request is merged:

1. **Tag the release**, with the new version instead of `X.Y.Z`. The workflow checks that the tag matches the version in the code, publishes the two Docker images and creates the GitHub release from `CHANGELOG.md`.
   ```bash
   VERSION=X.Y.Z
   git switch main && git pull --ff-only origin main
   git tag -a "v$VERSION" -m "VectorNote $VERSION"
   git push origin "v$VERSION"
   ```
   Watch it under the **Actions** tab (three jobs: verify, images, release). If `verify` fails, it says which file has another version; fix it, then delete and recreate the tag (`git tag -d "v$VERSION" && git push origin ":refs/tags/v$VERSION"`).
2. **Try the one-command path** in an empty folder: `mkdir t && cd t && mkdir data && curl -O https://raw.githubusercontent.com/itsya-ssine/VectorNote/main/docker-compose.prebuilt.yml && docker compose -f docker-compose.prebuilt.yml up`, then open <http://localhost:3000>.

## Only for the first release

1. **Make the images public.** A new package on ghcr.io starts out private. On GitHub open your profile, **Packages**, `vectornote-api`, **Package settings**, **Change visibility**, **Public**. Do the same for `vectornote-web`. Check it from a machine that is not logged in: `docker logout ghcr.io; docker pull ghcr.io/itsya-ssine/vectornote-api:latest`.
2. **Fill in the repository page** (the gear next to **About**):
   - Description: `Offline, privacy-first RAG study assistant: cited answers from your own PDFs and notes. FastAPI, ChromaDB, Ollama, React.`
   - Website: `https://vector-note.vercel.app/`
   - Topics: `rag`, `retrieval-augmented-generation`, `ollama`, `chromadb`, `fastapi`, `react`, `typescript`, `llm`, `offline`, `privacy`, `vector-search`, `bm25`, `sentence-transformers`, `study-assistant`
3. **Social preview:** Settings, General, Social preview, upload `docs/assets/social-preview.png` (1280×640). Links to the repository then show that card on LinkedIn and Slack.
4. **Pin the repository** on your GitHub profile and link it from your portfolio.
