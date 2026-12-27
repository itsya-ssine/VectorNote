import { useCallback, useEffect, useMemo, useState } from "react";
import { Chat } from "./components/Chat";
import { ChatList } from "./components/ChatList";
import { DemoBanner } from "./components/DemoBanner";
import { Sidebar } from "./components/Sidebar";
import { ModelPicker } from "./components/ModelPicker";
import { DEMO_MODE } from "./lib/api";
import type { Mode } from "./lib/types";
import { useChats } from "./lib/useChats";
import { useModels } from "./lib/useModels";

export default function App() {
  const [documents, setDocuments] = useState<string[]>([]);
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>("ask");
  const { chats, session, error, start, open, save, remove } = useChats();
  const { models, current: model, pick, refresh: refreshModels } = useModels();
  const [navOpen, setNavOpen] = useState(false);
  const closeNav = useCallback(() => setNavOpen(false), []);
  useEffect(() => {
    if (!navOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") closeNav();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen, closeNav]);

  const onDocumentsChange = useCallback((names: string[]) => {
    setDocuments(names);
    setDocumentsLoaded(true);
  }, []);

  // No filter at all unless the person unticked something, so new uploads are searched by default.
  const sources = useMemo(
    () => (excluded.length === 0 ? undefined : documents.filter((d) => !excluded.includes(d))),
    [documents, excluded],
  );

  return (
    <div className="shell">
      {DEMO_MODE && <DemoBanner />}
      <div className="layout">
        <Sidebar
          open={navOpen}
          onClose={closeNav}
          excluded={excluded}
          onExcludedChange={setExcluded}
          onDocumentsChange={onDocumentsChange}
        >
          <ChatList
            chats={chats}
            current={session.id}
            error={error}
            onOpen={(id) => {
              if (id !== session.id) void open(id);
              closeNav();
            }}
            onDelete={(id) => {
              remove(id);
              if (id === session.id) start();
            }}
          />
        </Sidebar>
        {navOpen && <div className="backdrop" onClick={closeNav} aria-hidden="true" />}
        <main className="main">
          <Chat
            key={session.id}
            initialMessages={session.messages}
            onSave={(messages) => save(session.id, messages)}
            onNewChat={start}
            mode={mode}
            onModeChange={setMode}
            model={models && model !== models.default ? model : undefined}
            onAnswerFailed={() => void refreshModels()}
            modelPicker={
              models && (
                <ModelPicker
                  models={models}
                  value={model}
                  onChange={pick}
                  onRefresh={() => void refreshModels()}
                />
              )
            }
            sources={sources}
            hasDocuments={documentsLoaded ? documents.length > 0 : undefined}
            onOpenNav={() => setNavOpen(true)}
          />
        </main>
      </div>
    </div>
  );
}
