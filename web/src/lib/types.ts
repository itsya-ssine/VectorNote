export interface Source {
  number: number;
  source: string;
  page: number;
  snippet: string;
  score: number;
}

/** The final result of a question, as returned by `/ask` and by the `done` stream event. */
export interface AskResult {
  answer: string;
  answered: boolean;
  standalone_question: string;
  cited: boolean;
  sources: Source[];
}

/** One earlier message, in the shape the API expects for follow-up questions. */
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** What the composer does with the text: ask the model, or only look for passages. */
export type Mode = "ask" | "search";

export interface ModelsInfo {
  default: string;
  installed: string[];
  /** Why no model can answer right now, or null. */
  problem: string | null;
}

export interface ChatSummary {
  id: string;
  title: string;
  updated_at: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** "search" shows passages only; such messages are not part of the model's conversation. */
  kind?: Mode;
  sources?: Source[];
  /** The question as it was rewritten for searching (follow-ups only). */
  searchedFor?: string;
  /** False when the assistant said it could not find the answer in the documents. */
  answered?: boolean;
  streaming?: boolean;
  stopped?: boolean;
  error?: boolean;
}

export interface DocumentInfo {
  name: string;
  /** The first folder of the name, or null when the file is in none. */
  course: string | null;
  /** Null when the document is indexed but its file is not in the data folder. */
  size_bytes: number | null;
  /** Indexed passages; 0 means the file is not searchable yet. */
  chunks: number;
}

/** Outcome for one file of `POST /documents/index`. */
export interface IndexedFile {
  filename: string;
  status: string;
  chunks_added: number;
  error: string | null;
}

export interface IngestResult {
  filename: string;
  status: string;
  chunks_added: number;
}

export type UploadPhase = "uploading" | "indexing" | "done" | "error";

export interface UploadItem {
  id: string;
  name: string;
  /** 0 to 100, only meaningful while uploading. */
  percent: number;
  phase: UploadPhase;
  message?: string;
}

export type CardStatus = "draft" | "approved" | "rejected";

export interface Flashcard {
  id: number;
  status: CardStatus;
  question: string;
  answer: string;
  /** The sentence of the document that the card is based on. */
  quote: string;
  source: string;
  page: number;
  /** Null until the first review. */
  due: string | null;
  /** Has a formula or large number, which reading a PDF can garble. */
  check_numbers: boolean;
}

/** The progress of making cards in the background. */
export interface CardRun {
  state: "running" | "stopping" | "stopped" | "done" | "failed";
  wanted: number;
  made: number;
  passages: number;
  /** How many cards were left out, by reason. */
  rejected: Record<string, number>;
  model: string;
  /** The recommended model, when it is not installed. */
  missing_model: string | null;
  error: string | null;
}
