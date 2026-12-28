import { DEMO_DOCUMENTS, demoResult, demoSearch, sleep } from "./demo";
import { newId } from "./id";
import { parseSse } from "./sse";
import type {
  AskResult,
  CardRun,
  ChatMessage,
  ChatSummary,
  ChatTurn,
  DocumentInfo,
  Flashcard,
  IndexedFile,
  IngestResult,
  ModelsInfo,
  Source,
} from "./types";

export const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === "true";
export const API_URL: string = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

/** Earlier messages sent along with a question, so follow-ups can be understood. */
export const MAX_HISTORY = 10;

function describe(status: number, body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string" && detail) return detail;
  if (status === 413) return "The file is too large.";
  if (status === 422) return "The request was not valid.";
  return `Request failed (${status})`;
}

async function failure(res: Response): Promise<Error> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // keep the default message
  }
  return new Error(describe(res.status, body));
}

export function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

/** `fetch` for the calls that just return JSON (or nothing), with readable errors. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, init);
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new Error("Could not reach the backend.");
  }
  if (!res.ok) throw await failure(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// ---- questions -----------------------------------------------------------

export interface AskOptions {
  history?: ChatTurn[];
  /** Only search these files. Leave out to search everything. */
  sources?: string[];
  /** Another installed model than the configured one. */
  model?: string;
  signal?: AbortSignal;
}

export interface StreamHandlers {
  /** A follow-up was rewritten into this standalone question before searching. */
  onQuery?: (question: string) => void;
  /** The next piece of the answer. */
  onToken: (text: string) => void;
}

/**
 * Ask a question and receive the answer piece by piece (Server-Sent Events).
 *
 * Resolves with the final result (answer, citations). Rejects with an `Error` whose message
 * can be shown to the person, or with an `AbortError` when `signal` is aborted.
 */
export async function askStream(
  question: string,
  handlers: StreamHandlers,
  options: AskOptions = {},
): Promise<AskResult> {
  if (DEMO_MODE) return demoStream(question, handlers, options);

  let res: Response;
  try {
    res = await fetch(`${API_URL}/ask/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question,
        history: options.history ?? [],
        sources: options.sources,
        model: options.model,
      }),
      signal: options.signal,
    });
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new Error("Could not reach the backend. Is `vectornote serve` running?");
  }
  if (!res.ok) throw await failure(res);
  if (!res.body) throw new Error("The browser did not provide a response stream.");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let result: AskResult | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    const parsed = parseSse(done ? pending + "\n\n" : pending);
    pending = parsed.rest;
    for (const event of parsed.events) {
      const data = JSON.parse(event.data) as Record<string, unknown>;
      if (event.event === "query") handlers.onQuery?.(String(data.question ?? ""));
      else if (event.event === "token") handlers.onToken(String(data.text ?? ""));
      else if (event.event === "done") result = data as unknown as AskResult;
      else if (event.event === "error") {
        throw new Error(String(data.detail ?? "The model failed while answering."));
      }
    }
    if (done) break;
  }
  if (result === null) throw new Error("The connection closed before the answer was complete.");
  return result;
}

async function demoStream(
  question: string,
  handlers: StreamHandlers,
  options: AskOptions,
): Promise<AskResult> {
  const { signal } = options;
  await sleep(500, signal);
  const result = demoResult(question, options.history, options.sources);
  if (result.standalone_question) handlers.onQuery?.(result.standalone_question);
  for (const word of result.answer.split(/(?<= )/)) {
    await sleep(35, signal);
    handlers.onToken(word);
  }
  return result;
}

interface SearchHit {
  number: number;
  source: string;
  page: number;
  text: string;
  score: number;
}

/** The best passages for a query, without asking the model. */
export async function searchPassages(
  query: string,
  options: { sources?: string[]; signal?: AbortSignal } = {},
): Promise<Source[]> {
  if (DEMO_MODE) {
    await sleep(150, options.signal);
    return demoSearch(query, options.sources);
  }
  const hits = await request<SearchHit[]>("/search", {
    ...jsonBody("POST", { query, sources: options.sources }),
    signal: options.signal,
  });
  return hits.map(({ text, ...rest }) => ({ ...rest, snippet: text }));
}

/** The installed models, or null in the demo, which has none. */
export async function getModels(): Promise<ModelsInfo | null> {
  return DEMO_MODE ? null : request<ModelsInfo>("/models");
}

// ---- conversations -------------------------------------------------------

/** A message as the API stores it. */
interface SavedMessage {
  role: ChatMessage["role"];
  content: string;
  kind: "ask" | "search";
  sources: Source[];
  searched_for: string | null;
  answered: boolean | null;
  stopped: boolean;
  error: boolean;
}

const toSaved = (m: ChatMessage): SavedMessage => ({
  role: m.role,
  content: m.content,
  kind: m.kind ?? "ask",
  sources: m.sources ?? [],
  searched_for: m.searchedFor ?? null,
  answered: m.answered ?? null,
  stopped: m.stopped ?? false,
  error: m.error ?? false,
});

const fromSaved = (m: SavedMessage): ChatMessage => ({
  id: newId(),
  role: m.role,
  content: m.content,
  kind: m.kind,
  sources: m.role === "assistant" ? m.sources : undefined,
  searchedFor: m.searched_for ?? undefined,
  answered: m.answered ?? undefined,
  stopped: m.stopped,
  error: m.error,
});

// The demo keeps conversations in the page only.
const demoChats = new Map<string, { summary: ChatSummary; messages: SavedMessage[] }>();

export async function listChats(): Promise<ChatSummary[]> {
  return DEMO_MODE ? [] : request<ChatSummary[]>("/chats");
}

export async function getChat(id: string): Promise<ChatMessage[]> {
  if (DEMO_MODE) {
    const chat = demoChats.get(id);
    if (!chat) throw new Error("This conversation no longer exists.");
    return chat.messages.map(fromSaved);
  }
  const chat = await request<{ messages: SavedMessage[] }>(`/chats/${id}`);
  return chat.messages.map(fromSaved);
}

export async function saveChat(
  id: string,
  title: string,
  messages: ChatMessage[],
): Promise<ChatSummary> {
  const saved = messages.map(toSaved);
  if (DEMO_MODE) {
    const summary = { id, title, updated_at: new Date().toISOString() };
    demoChats.set(id, { summary, messages: saved });
    return summary;
  }
  return request<ChatSummary>(`/chats/${id}`, jsonBody("PUT", { title, messages: saved }));
}

export async function deleteChat(id: string): Promise<void> {
  if (DEMO_MODE) {
    demoChats.delete(id);
    return;
  }
  await request<void>(`/chats/${id}`, { method: "DELETE" });
}

// ---- documents -----------------------------------------------------------

let demoDocuments: DocumentInfo[] = [...DEMO_DOCUMENTS];

export async function listDocuments(): Promise<DocumentInfo[]> {
  if (DEMO_MODE) return [...demoDocuments];
  let res: Response;
  try {
    res = await fetch(`${API_URL}/documents`);
  } catch {
    throw new Error("Could not reach the backend.");
  }
  if (!res.ok) throw await failure(res);
  return (await res.json()) as DocumentInfo[];
}

/** The original file of a document. Rejects when it was moved or deleted. */
export async function fetchFile(name: string, signal?: AbortSignal): Promise<Response> {
  if (DEMO_MODE) throw new Error("The demo has no files.");
  // Segment by segment, so that the slashes of a folder stay slashes on the way through nginx.
  const path = name.split("/").map(encodeURIComponent).join("/");
  let res: Response;
  try {
    res = await fetch(`${API_URL}/files/${path}`, { signal });
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new Error("Could not reach the backend.");
  }
  if (res.status === 404) throw new Error("This file is no longer in the data folder.");
  if (!res.ok) throw await failure(res);
  return res;
}

/** Index the files that were copied into the data folder by hand. */
export async function indexDocuments(): Promise<IndexedFile[]> {
  if (DEMO_MODE) return [];
  let res: Response;
  try {
    res = await fetch(`${API_URL}/documents/index`, { method: "POST" });
  } catch {
    throw new Error("Could not reach the backend.");
  }
  if (!res.ok) throw await failure(res);
  return (await res.json()) as IndexedFile[];
}

/**
 * Upload one file (into a course, or null for none) and index it. `onProgress` reports the upload (bytes sent, bytes total);
 * once it reaches 100% the server is still reading and embedding the file, which is the
 * slow part for a large PDF.
 */
export function uploadDocument(
  file: File,
  course: string | null,
  onProgress: (loaded: number, total: number) => void,
): Promise<IngestResult> {
  if (DEMO_MODE) return demoUpload(file, course, onProgress);
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    if (course !== null) form.append("course", course);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}/ingest`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // not JSON: fall back to the status message
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as IngestResult);
      else reject(new Error(describe(xhr.status, body)));
    };
    xhr.onerror = () => reject(new Error("Could not reach the backend."));
    xhr.send(form);
  });
}

/** What the API does with the name of a course, as far as the demo needs it. */
function demoDocument(name: string, course: string | null): Pick<DocumentInfo, "name" | "course"> {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const folder = course?.replaceAll("/", "_").trim() || null;
  return { name: folder === null ? base : `${folder}/${base}`, course: folder };
}

async function demoUpload(
  file: File,
  course: string | null,
  onProgress: (loaded: number, total: number) => void,
): Promise<IngestResult> {
  const total = Math.max(file.size, 1);
  for (let step = 1; step <= 5; step++) {
    await sleep(120);
    onProgress((total * step) / 5, total);
  }
  await sleep(500);
  const added = { ...demoDocument(file.name, course), size_bytes: file.size, chunks: 1 };
  demoDocuments = [...demoDocuments.filter((d) => d.name !== added.name), added].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  return { filename: added.name, status: "added", chunks_added: 1 };
}

/** Move a file to another course (null for none). Returns its new name. */
export async function moveDocument(name: string, course: string | null): Promise<string> {
  if (DEMO_MODE) {
    const moved = demoDocument(name, course);
    if (moved.name !== name && demoDocuments.some((d) => d.name === moved.name)) {
      throw new Error(`There is already a document named '${moved.name}'`);
    }
    demoDocuments = demoDocuments.map((d) => (d.name === name ? { ...d, ...moved } : d));
    return moved.name;
  }
  const result = await request<{ filename: string }>(
    "/documents/move",
    jsonBody("POST", { name, course }),
  );
  return result.filename;
}

export async function deleteDocument(name: string): Promise<void> {
  if (DEMO_MODE) {
    demoDocuments = demoDocuments.filter((d) => d.name !== name);
    return;
  }
  let res: Response;
  try {
    res = await fetch(`${API_URL}/documents/${encodeURIComponent(name)}`, { method: "DELETE" });
  } catch {
    throw new Error("Could not reach the backend.");
  }
  if (!res.ok) throw await failure(res);
}

// ---- flashcards ----------------------------------------------------------
// The demo does not have them, so none of these is called there.

export type CardChange = Partial<Pick<Flashcard, "status" | "question" | "answer">>;

export const listCards = () => request<Flashcard[]>("/cards");

/** The approved cards to review now, those that are due first. */
export const listDueCards = (course: string | null) =>
  request<Flashcard[]>(`/cards/due${course === null ? "" : `?course=${encodeURIComponent(course)}`}`);

export const updateCard = (id: number, change: CardChange) =>
  request<Flashcard>(`/cards/${id}`, jsonBody("PATCH", change));

export const removeCard = (id: number) => request<void>(`/cards/${id}`, { method: "DELETE" });

/** `rating` goes from 1 (again) to 4 (easy). */
export const reviewCard = (id: number, rating: number) =>
  request<Flashcard>(`/cards/${id}/review`, jsonBody("POST", { rating }));

/** Starts making cards in the background; `getCardRun` has the progress. */
export const generateCards = (count: number, sources?: string[]) =>
  request<CardRun>("/cards/generate", jsonBody("POST", { count, sources }));

export const getCardRun = () => request<CardRun | null>("/cards/generate");

export const stopCardRun = () =>
  request<CardRun | null>("/cards/generate", { method: "DELETE" });
