import type { ChatSummary } from "../lib/types";
import { TrashIcon } from "./icons";

interface Props {
  chats: ChatSummary[];
  /** The conversation that is open. */
  current: string;
  error: string | null;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}

export function ChatList({ chats, current, error, onOpen, onDelete }: Props) {
  if (chats.length === 0 && !error) return null;
  return (
    <section aria-label="Saved chats">
      <h2 className="section-title">
        Chats
        {chats.length > 0 && <span className="count">{chats.length}</span>}
      </h2>
      {error && (
        <p className="status failed" role="alert">
          {error}
        </p>
      )}
      <ul className="chat-list">
        {chats.map((c) => (
          <li key={c.id} className={`doc${c.id === current ? " current" : ""}`}>
            <button
              className="chat-open"
              title={c.title}
              aria-current={c.id === current ? "true" : undefined}
              onClick={() => onOpen(c.id)}
            >
              <span className="doc-name">{c.title}</span>
              <span className="doc-size">{new Date(c.updated_at).toLocaleDateString()}</span>
            </button>
            <button
              className="doc-delete"
              aria-label={`Delete chat ${c.title}`}
              title="Delete"
              onClick={() => {
                if (window.confirm(`Delete the chat "${c.title}"?`)) onDelete(c.id);
              }}
            >
              <TrashIcon size={16} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
