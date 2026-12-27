import { useCallback, useEffect, useRef, useState } from "react";
import { deleteChat, getChat, listChats, saveChat } from "./api";
import { chatTitle } from "./export";
import { newId } from "./id";
import { loadOpenChat, storeOpenChat } from "./storage";
import type { ChatMessage, ChatSummary } from "./types";

/** The conversation on screen: `id` never changes, `messages` is what it started with. */
interface Session {
  id: string;
  messages: ChatMessage[];
}

const fresh = (): Session => ({ id: newId(), messages: [] });
const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/** Saved conversations and the one that is open. */
export function useChats() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [session, setSession] = useState<Session>(fresh);
  const [error, setError] = useState<string | null>(null);
  // Writes happen one after the other, so an older save can never overwrite a newer one.
  const writes = useRef<Promise<void>>(Promise.resolve());
  // An answer that is stopped by deleting its chat is still saved at the end: not any more.
  const deleted = useRef(new Set<string>());
  const current = useRef(session.id);
  // Only the latest click on a chat counts, however long the requests take.
  const opening = useRef(0);

  const refresh = useCallback(async () => {
    try {
      setChats(await listChats());
    } catch {
      // The document list already says that the backend cannot be reached.
    }
  }, []);

  const start = useCallback(() => {
    opening.current++;
    storeOpenChat(null);
    setError(null);
    const next = fresh();
    current.current = next.id;
    setSession(next);
  }, []);

  const open = useCallback(async (id: string, quiet = false) => {
    const ticket = ++opening.current;
    setError(null);
    try {
      await writes.current;
      const messages = await getChat(id);
      if (ticket !== opening.current) return;
      storeOpenChat(id);
      current.current = id;
      setSession({ id, messages });
    } catch (err) {
      if (ticket !== opening.current) return;
      if (quiet) storeOpenChat(null);
      else setError(messageOf(err, "Could not open the chat."));
    }
  }, []);

  const save = useCallback((id: string, messages: ChatMessage[]) => {
    writes.current = writes.current.then(async () => {
      if (deleted.current.has(id)) return;
      try {
        const summary = await saveChat(id, chatTitle(messages), messages);
        if (deleted.current.has(id)) return;
        setChats((all) => [summary, ...all.filter((c) => c.id !== id)]);
        setError(null);
        if (id === current.current) storeOpenChat(id); // a refresh comes back to it
      } catch (err) {
        setError(`This chat is not saved: ${messageOf(err, "unknown error.")}`);
      }
    });
  }, []);

  const remove = useCallback((id: string) => {
    deleted.current.add(id);
    writes.current = writes.current.then(async () => {
      try {
        await deleteChat(id);
        setChats((all) => all.filter((c) => c.id !== id));
      } catch (err) {
        deleted.current.delete(id);
        setError(messageOf(err, "Could not delete the chat."));
        await refresh();
      }
    });
  }, [refresh]);

  useEffect(() => {
    void refresh();
    const last = loadOpenChat();
    if (last) void open(last, true);
  }, [refresh, open]);

  return { chats, session, error, start, open, save, remove };
}
