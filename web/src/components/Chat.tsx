import {
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
  type UIEvent,
} from "react";
import { MAX_HISTORY, askStream, isAbort, searchPassages } from "../lib/api";
import { downloadMarkdown } from "../lib/export";
import { newId } from "../lib/id";
import type { ChatMessage, ChatTurn, Mode, Source } from "../lib/types";
import { answerForClipboard, sourceDomId } from "../lib/answer";
import { AnswerText } from "./AnswerText";
import { CopyButton } from "./CopyButton";
import { Fallback } from "./Fallback";
import {
  ArrowDownIcon,
  ArrowIcon,
  ChevronIcon,
  DownloadIcon,
  LogoMark,
  MenuIcon,
  PlusIcon,
  RetryIcon,
  SendIcon,
  StopIcon,
} from "./icons";
import { SourceCard } from "./SourceCard";

// The Markdown and formula renderers are large, so they load after the first paint.
const Markdown = lazy(() => import("./Markdown"));

const SUGGESTIONS = [
  "What is a mutex and how can it cause a deadlock?",
  "How does a subnet mask work?",
  "What is the difference between TCP and UDP?",
];

const MAX_TURN_CHARS = 8000; // the API rejects longer messages

interface Props {
  /** False while another screen covers the chat, which keeps running; shortcuts are off then. */
  active: boolean;
  /** The messages of a saved chat, or none. Render with a new `key` to switch chats. */
  initialMessages: ChatMessage[];
  /** Called with the whole conversation when a question is sent and when its reply ends. */
  onSave: (messages: ChatMessage[]) => void;
  onNewChat: () => void;
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  /** Answers with this model; undefined means the configured one. */
  model?: string;
  onAnswerFailed: () => void;
  modelPicker: ReactNode;
  /** Files to search in, or undefined to search everything. */
  sources?: string[];
  courses: string[];
  /** The course to search in, or null for all of them. */
  course: string | null;
  onCourseChange: (course: string | null) => void;
  /** False when no document is indexed yet; undefined while the list is still loading. */
  hasDocuments?: boolean;
  /** Opens the document sidebar (small screens only). */
  onOpenNav: () => void;
  /** Opens the file of a passage; undefined in the demo, which has no files. */
  onOpenSource?: (source: Source, button: HTMLElement) => void;
}

function historyOf(messages: ChatMessage[]): ChatTurn[] {
  return messages
    .filter((m) => !m.error && m.kind !== "search" && m.content.trim() !== "")
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_TURN_CHARS) }));
}

function passagesFound(count: number): string {
  if (count === 0) return "No matching passage.";
  return count === 1 ? "1 passage" : `${count} passages, best match first`;
}

/** The formatted answer, or its plain text while the renderer loads and if it fails. */
function RichAnswer(props: ComponentProps<typeof AnswerText>) {
  const plain = <AnswerText {...props} />;
  return (
    <Fallback fallback={plain}>
      <Suspense fallback={plain}>
        <Markdown {...props} />
      </Suspense>
    </Fallback>
  );
}

export function Chat({
  active,
  initialMessages,
  onSave,
  onNewChat,
  mode,
  onModeChange,
  model,
  onAnswerFailed,
  modelPicker,
  sources,
  courses,
  course,
  onCourseChange,
  hasDocuments,
  onOpenNav,
  onOpenSource,
}: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Follow the answer as it streams, unless the person scrolled up to read something.
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const [highlight, setHighlight] = useState<{ messageId: string; number: number } | null>(null);

  const noDocuments = hasDocuments === false;
  const nothingSelected = sources !== undefined && sources.length === 0;
  const blocked = noDocuments || nothingSelected;

  useEffect(() => {
    if (!following.current) return;
    bottom.current?.scrollIntoView({ behavior: busy ? "auto" : "smooth" });
  }, [messages, busy]);

  function onScroll(e: UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    following.current = atBottom;
    setAway(!atBottom);
  }

  function jumpToLatest() {
    following.current = true;
    setAway(false);
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }

  // Keyboard shortcuts: "/" focuses the question, Esc stops the answer, Alt+N starts over.
  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;
      if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        field.current?.focus();
      } else if (e.key === "Escape" && abort.current) {
        e.preventDefault();
        abort.current.abort();
      } else if (e.altKey && e.code === "KeyN") {
        e.preventDefault();
        onNewChat();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNewChat, active]);

  // A new chat replaces this component, so the field is ready to type in. Not on touch screens,
  // where focus opens the keyboard.
  useEffect(() => {
    if (window.matchMedia("(hover: hover)").matches) field.current?.focus();
  }, []);

  // Leaving the page stops the model instead of letting it write for nobody.
  useEffect(() => () => abort.current?.abort(), []);

  // The highlight of a clicked citation fades after a moment.
  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(null), 1800);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  /** `base` is the conversation the question continues; a retry passes the messages before it. */
  async function send(question: string, base: ChatMessage[] = messages, kind: Mode = mode) {
    const text = question.trim();
    if (!text || busy || blocked) return;

    const history = historyOf(base);
    const asked: ChatMessage = { id: newId(), role: "user", content: text, kind };
    let reply: ChatMessage = {
      id: newId(),
      role: "assistant",
      content: "",
      kind,
      streaming: true,
    };
    const update = (change: Partial<ChatMessage>) => {
      reply = { ...reply, ...change };
      setMessages([...base, asked, reply]);
    };
    setInput("");
    following.current = true;
    setAway(false);
    update({});
    onSave([...base, asked]);
    setBusy(true);
    const controller = new AbortController();
    abort.current = controller;

    try {
      if (kind === "search") {
        const found = await searchPassages(text, { sources, signal: controller.signal });
        update({ content: passagesFound(found.length), sources: found, streaming: false });
      } else {
        const result = await askStream(
          text,
          {
            onQuery: (q) => update({ searchedFor: q }),
            onToken: (piece) => update({ content: reply.content + piece }),
          },
          { history, sources, model, signal: controller.signal },
        );
        update({
          content: result.answer,
          sources: result.sources,
          answered: result.answered,
          streaming: false,
        });
      }
    } catch (err) {
      if (isAbort(err)) {
        update({ streaming: false, stopped: true });
      } else {
        const message = err instanceof Error ? err.message : "Something went wrong.";
        update({
          content: reply.content ? `${reply.content}\n\n${message}` : message,
          streaming: false,
          error: true,
        });
        if (kind === "ask") onAnswerFailed();
      }
    } finally {
      onSave([...base, asked, reply]);
      abort.current = null;
      setBusy(false);
    }
  }

  function stop() {
    abort.current?.abort();
  }

  /** Asks the question of a failed reply again, replacing the failed exchange. */
  function retry(replyId: string) {
    const index = messages.findIndex((m) => m.id === replyId);
    const question = index > 0 ? messages[index - 1] : undefined;
    if (!question || question.role !== "user") return;
    void send(question.content, messages.slice(0, index - 1), question.kind);
  }

  /** A citation marker was pressed: open the sources, scroll to the card and flash it. */
  function openSource(messageId: string, number: number) {
    const card = document.getElementById(sourceDomId(messageId, number));
    if (!card) return;
    const details = card.closest("details");
    if (details) details.open = true;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    card.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "nearest" });
    card.focus({ preventScroll: true });
    setHighlight({ messageId, number });
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(input);
  }

  const scope = noDocuments
    ? "No documents yet"
    : sources === undefined
      ? "All documents"
      : nothingSelected
        ? "No document selected"
        : `${sources.length} document${sources.length === 1 ? "" : "s"} ${course === null ? "selected" : `in ${course}`}`;

  return (
    <section className="chat">
      <header className="chat-header">
        <button className="icon-btn menu-btn" aria-label="Open documents" onClick={onOpenNav}>
          <MenuIcon />
        </button>
        <div className="chat-title">
          <h2>Chat</h2>
          <span className={`pill${blocked ? " warn" : ""}`} role="status">
            {scope}
          </span>
        </div>
        {messages.length > 0 && (
          <>
            <button
              className="icon-btn"
              aria-label="Export chat as Markdown"
              title="Export as Markdown"
              disabled={busy}
              onClick={() => downloadMarkdown(messages)}
            >
              <DownloadIcon />
            </button>
            <button className="btn-ghost" onClick={onNewChat}>
              <PlusIcon size={16} />
              New chat
            </button>
          </>
        )}
      </header>

      <div className="scroll" onScroll={onScroll}>
        <div className="messages">
          {messages.length === 0 && (
            <div className="welcome">
              <div className="welcome-logo">
                <LogoMark size={52} />
              </div>
              {noDocuments ? (
                <>
                  <h2>Add a document to get started</h2>
                  <p>
                    Upload a PDF, Markdown or text file in the sidebar. VectorNote indexes it on
                    your machine, then answers with the page each passage came from.
                  </p>
                  <button className="btn-ghost mobile-only" onClick={onOpenNav}>
                    Open documents
                  </button>
                </>
              ) : (
                <>
                  <h2>Ask anything about your notes</h2>
                  <p>Answers come only from your documents, with the page they were found on.</p>
                  <div className="suggestions">
                    {SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        className="chip"
                        disabled={blocked}
                        onClick={() => void send(s)}
                      >
                        <span>{s}</span>
                        <ArrowIcon size={16} />
                      </button>
                    ))}
                  </div>
                  {nothingSelected && (
                    <p className="welcome-note">
                      Tick at least one document{course !== null && ` of ${course}`} in the sidebar to
                      start.
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {messages.map((m) => (
            <div
              key={m.id}
              className={
                `msg ${m.role}` +
                (m.error ? " error" : "") +
                (m.answered === false ? " refused" : "")
              }
            >
              {m.role === "assistant" && (
                <div className="avatar">
                  <LogoMark size={28} />
                </div>
              )}
              <div className="msg-body">
                {m.searchedFor && <p className="searched">Searching for: {m.searchedFor}</p>}
                {m.streaming && m.content === "" ? (
                  <p className="typing" aria-label="Searching your documents">
                    <span className="dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    Searching your documents
                  </p>
                ) : m.role === "user" || m.error || m.kind === "search" ? (
                  <p>{m.content}</p>
                ) : (
                  <div className={`answer${m.streaming ? " streaming" : ""}`}>
                    <RichAnswer
                      text={m.content}
                      sources={m.sources}
                      onCite={(n) => openSource(m.id, n)}
                    />
                  </div>
                )}
                {m.stopped && <p className="stopped">Stopped.</p>}
                {m.answered === false && !m.streaming && (
                  <p className="refused-hint">
                    Try rephrasing the question, or check which documents are ticked in the sidebar.
                  </p>
                )}
                {m.sources && m.sources.length > 0 && (
                  <details className="sources" open>
                    <summary>
                      <ChevronIcon size={14} className="chevron" />
                      {m.kind === "search"
                        ? "Passages"
                        : `${m.sources.length} source${m.sources.length === 1 ? "" : "s"}`}
                    </summary>
                    <ul>
                      {m.sources.map((s) => (
                        <SourceCard
                          key={`${s.number}-${s.source}-${s.page}`}
                          id={sourceDomId(m.id, s.number)}
                          source={s}
                          highlighted={highlight?.messageId === m.id && highlight.number === s.number}
                          onOpen={onOpenSource}
                        />
                      ))}
                    </ul>
                  </details>
                )}
                {m.role === "assistant" && !m.streaming && m.content !== "" && (
                  <div className="msg-actions">
                    {m.error ? (
                      <button
                        type="button"
                        className="action-btn"
                        disabled={busy || blocked}
                        onClick={() => retry(m.id)}
                      >
                        <RetryIcon size={14} />
                        <span>Try again</span>
                      </button>
                    ) : (
                      m.answered !== false &&
                      m.kind !== "search" && (
                        <CopyButton getText={() => answerForClipboard(m.content, m.sources)} />
                      )
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          <div ref={bottom} />
        </div>
        <div className="jump-wrap">
          {away && messages.length > 0 && (
            <button type="button" className="jump" onClick={jumpToLatest}>
              <ArrowDownIcon size={14} />
              {busy ? "Follow answer" : "Latest"}
            </button>
          )}
        </div>
      </div>

      <div className="composer-wrap">
        <div className="composer-bar">
          <div className="segmented" role="group" aria-label="Mode">
            <button
              type="button"
              aria-pressed={mode === "ask"}
              title="The model writes an answer from your documents"
              onClick={() => onModeChange("ask")}
            >
              Ask
            </button>
            <button
              type="button"
              aria-pressed={mode === "search"}
              title="Shows the matching passages at once, without the model"
              onClick={() => onModeChange("search")}
            >
              Search
            </button>
          </div>
          {courses.length > 0 && (
            <select
              className="picker"
              aria-label="Course to search in"
              value={course ?? ""}
              onChange={(e) => onCourseChange(e.target.value === "" ? null : e.target.value)}
            >
              <option value="">All courses</option>
              {courses.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
          {mode === "ask" && modelPicker}
        </div>
        <form className="composer" onSubmit={onSubmit}>
          <input
            ref={field}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              noDocuments
                ? "Upload a document to start asking"
                : mode === "search"
                  ? "Find passages in your documents"
                  : "Ask a question about your documents"
            }
            aria-label={mode === "search" ? "Search" : "Question"}
            disabled={blocked}
          />
          {busy ? (
            <button type="button" className="send stop" onClick={stop} aria-label="Stop generating">
              <StopIcon size={16} />
            </button>
          ) : (
            <button
              type="submit"
              className="send"
              aria-label="Send"
              disabled={blocked || input.trim() === ""}
            >
              <SendIcon size={18} />
            </button>
          )}
        </form>
        <p className="composer-note">
          Answers are generated locally and grounded in your documents.
          <span className="shortcuts">
            <kbd>/</kbd> ask <kbd>Esc</kbd> stop <kbd>Alt</kbd>+<kbd>N</kbd> new chat
          </span>
        </p>
      </div>
    </section>
  );
}
