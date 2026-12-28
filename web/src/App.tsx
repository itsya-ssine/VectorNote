import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chat } from "./components/Chat";
import { ChatList } from "./components/ChatList";
import { DemoBanner } from "./components/DemoBanner";
import { Fallback } from "./components/Fallback";
import { Sidebar } from "./components/Sidebar";
import { CardsIcon, ChatIcon } from "./components/icons";
import { ModelPicker } from "./components/ModelPicker";
import { DEMO_MODE } from "./lib/api";
import { listCourses, searchScope } from "./lib/courses";
import { loadCourse, storeCourse } from "./lib/storage";
import type { DocumentInfo, Mode, Source } from "./lib/types";
import { useCards } from "./lib/useCards";
import { useChats } from "./lib/useChats";
import { useModels } from "./lib/useModels";

// The PDF renderer is large, so it loads when a file is opened. The demo has no files.
const FileViewer = DEMO_MODE ? null : lazy(() => import("./components/FileViewer"));
// The demo has no model to make cards with.
const Cards = DEMO_MODE ? null : lazy(() => import("./components/Cards"));

export default function App() {
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [pickedCourse, setPickedCourse] = useState<string | null>(loadCourse);
  const [mode, setMode] = useState<Mode>("ask");
  const { chats, session, error, start, open, save, remove } = useChats();
  const { models, current: model, pick, refresh: refreshModels } = useModels();
  const [view, setView] = useState<"chat" | "cards">("chat");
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

  const [viewing, setViewing] = useState<Source | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const openSource = useCallback((source: Source, button: HTMLElement) => {
    opener.current = button;
    setViewing({ ...source }); // a new object, so opening the same passage again goes back to it
  }, []);
  const closeSource = useCallback(() => setViewing(null), []);
  // Once the file is closed, the keyboard continues where it was opened.
  useEffect(() => {
    if (viewing === null) opener.current?.focus({ preventScroll: true });
  }, [viewing]);

  const onDocumentsChange = useCallback((docs: DocumentInfo[]) => {
    setDocuments(docs);
    setDocumentsLoaded(true);
  }, []);

  const courses = useMemo(() => listCourses(documents), [documents]);
  // A course that has no documents any more is ignored. Until the documents are known, a
  // remembered course counts, so that a quick question does not search all of them.
  const course =
    pickedCourse !== null && (!documentsLoaded || courses.includes(pickedCourse))
      ? pickedCourse
      : null;
  const pickCourse = useCallback((name: string | null) => {
    setPickedCourse(name);
    storeCourse(name);
  }, []);
  const sources = useMemo(
    () => searchScope(documents, excluded, course),
    [documents, excluded, course],
  );
  const cards = useCards(course);
  const show = (next: typeof view) => {
    if (next !== view) closeSource();
    setView(next);
    closeNav();
  };

  return (
    <div className="shell">
      {DEMO_MODE && <DemoBanner />}
      <div className={`layout${viewing ? " viewing" : ""}`}>
        <Sidebar
          open={navOpen}
          onClose={closeNav}
          excluded={excluded}
          onExcludedChange={setExcluded}
          course={course}
          onDocumentsChange={onDocumentsChange}
        >
          {Cards && (
            <nav className="views" aria-label="Screens">
              <button aria-current={view === "chat" ? "page" : undefined} onClick={() => show("chat")}>
                <ChatIcon />
                Chat
              </button>
              <button
                aria-current={view === "cards" ? "page" : undefined}
                onClick={() => show("cards")}
              >
                <CardsIcon />
                Flashcards
                {cards.due.length > 0 && <span className="count">{cards.due.length} due</span>}
              </button>
            </nav>
          )}
          <ChatList
            chats={chats}
            current={view === "chat" ? session.id : ""}
            error={error}
            onOpen={(id) => {
              if (id !== session.id) void open(id);
              show("chat");
            }}
            onDelete={(id) => {
              remove(id);
              if (id === session.id) start();
            }}
          />
        </Sidebar>
        {navOpen && <div className="backdrop" onClick={closeNav} aria-hidden="true" />}
        {/* Hidden instead of removed, so that an answer keeps coming in meanwhile. */}
        <main className="main" hidden={view !== "chat"}>
          <Chat
            active={view === "chat"}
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
            courses={courses}
            course={course}
            onCourseChange={pickCourse}
            hasDocuments={documentsLoaded ? documents.length > 0 : undefined}
            onOpenNav={() => setNavOpen(true)}
            onOpenSource={FileViewer ? openSource : undefined}
          />
        </main>
        {Cards && view === "cards" && (
          <main className="main">
            <Fallback fallback={<p className="cards status failed">Could not show the cards.</p>}>
              <Suspense fallback={<section className="chat" aria-busy="true" />}>
                <Cards
                  state={cards}
                  sources={sources}
                  courses={courses}
                  course={course}
                  onCourseChange={pickCourse}
                  hasDocuments={documentsLoaded ? documents.length > 0 : undefined}
                  onOpenNav={() => setNavOpen(true)}
                  onOpenSource={FileViewer ? openSource : undefined}
                />
              </Suspense>
            </Fallback>
          </main>
        )}
        {FileViewer && viewing && (
          <Fallback fallback={null}>
            <Suspense fallback={<aside className="viewer" aria-busy="true" />}>
              <FileViewer source={viewing} onClose={closeSource} />
            </Suspense>
          </Fallback>
        )}
      </div>
    </div>
  );
}
