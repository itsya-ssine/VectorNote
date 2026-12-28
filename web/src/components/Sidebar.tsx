import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import {
  DEMO_MODE,
  deleteDocument,
  indexDocuments,
  listDocuments,
  moveDocument,
  uploadDocument,
} from "../lib/api";
import { groupByCourse, listCourses } from "../lib/courses";
import { newId } from "../lib/id";
import type { DocumentInfo, UploadItem } from "../lib/types";
import { CourseField } from "./CourseField";
import { CourseHeader } from "./CourseHeader";
import { DocumentRow } from "./DocumentRow";
import { CloseIcon, LockIcon, LogoMark, UploadIcon } from "./icons";

function resultMessage(status: string, chunks: number): string {
  if (status === "unchanged") return "Already indexed, nothing changed.";
  const verb = status === "updated" ? "Updated" : "Indexed";
  return `${verb}: ${chunks} passage${chunks === 1 ? "" : "s"}.`;
}

interface Props {
  /** Whether the sidebar is shown as a drawer (small screens only). */
  open: boolean;
  onClose: () => void;
  /** Names of the files that are left out of searches. */
  excluded: string[];
  onExcludedChange: (names: string[]) => void;
  /** The course that is searched, or null for all of them. */
  course: string | null;
  /** Called with the searchable documents whenever the list changes. */
  onDocumentsChange: (docs: DocumentInfo[]) => void;
  /** Shown above the documents (the saved chats). */
  children?: ReactNode;
}

export function Sidebar({
  open,
  onClose,
  excluded,
  onExcludedChange,
  course,
  onDocumentsChange,
  children,
}: Props) {
  const [docs, setDocs] = useState<DocumentInfo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  /** The document that is being moved or removed. */
  const [changing, setChanging] = useState<string | null>(null);
  const [closed, setClosed] = useState<(string | null)[]>([]);
  // Uploads go into the course that is searched, unless another one was picked.
  const [target, setTarget] = useState<string | null | undefined>(undefined);
  const uploadCourse = target === undefined ? course : target;
  const [uploading, setUploading] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await listDocuments();
      setDocs(list);
      setLoadError(null);
      onDocumentsChange(list.filter((d) => d.chunks > 0));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the documents.");
    } finally {
      setLoading(false);
    }
  }, [onDocumentsChange]);

  // When the drawer opens on a small screen, keyboard focus moves into it.
  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function updateUpload(id: string, change: Partial<UploadItem>) {
    setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...change } : u)));
  }

  async function onFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const batch = Array.from(files);
    const items: UploadItem[] = batch.map((file) => ({
      id: newId(),
      name: file.name,
      percent: 0,
      phase: "uploading",
    }));
    setNotice(null);
    setUploads(items);
    setUploading(true);
    // One file at a time: indexing is heavy, and a failure should not stop the others.
    for (const [index, file] of batch.entries()) {
      const id = items[index].id;
      try {
        const result = await uploadDocument(file, uploadCourse, (loaded, total) => {
          const percent = Math.round((loaded / total) * 100);
          updateUpload(id, percent >= 100 ? { percent, phase: "indexing" } : { percent });
        });
        updateUpload(id, {
          phase: "done",
          percent: 100,
          message: resultMessage(result.status, result.chunks_added),
        });
        // The API may have adapted the name of a new course.
        if (uploadCourse !== null && !courses.includes(uploadCourse)) {
          setTarget(result.filename.split("/")[0]);
        }
      } catch (err) {
        updateUpload(id, {
          phase: "error",
          message: err instanceof Error ? err.message : "Upload failed.",
        });
      }
    }
    setUploading(false);
    if (input.current) input.current.value = ""; // allow choosing the same file again
    await refresh();
  }

  async function onIndex() {
    setIndexing(true);
    setNotice(null);
    try {
      const results = await indexDocuments();
      const problems = results.flatMap((r) => {
        if (r.status === "failed") return [r.error ?? `Could not read ${r.filename}.`];
        if (r.status === "empty") return [`${r.filename} contains no readable text.`];
        return [];
      });
      if (problems.length > 0) setNotice(problems.join(" "));
      await refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not index the documents.");
    } finally {
      setIndexing(false);
    }
  }

  async function onDelete(name: string) {
    if (!window.confirm(`Remove "${name}" and its indexed passages?`)) return;
    setChanging(name);
    setNotice(null);
    try {
      await deleteDocument(name);
      onExcludedChange(excluded.filter((n) => n !== name));
      await refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not remove the document.");
    } finally {
      setChanging(null);
    }
  }

  async function onMove(name: string, to: string | null): Promise<boolean> {
    setChanging(name);
    setNotice(null);
    try {
      const moved = await moveDocument(name, to);
      onExcludedChange(excluded.map((n) => (n === name ? moved : n)));
      await refresh();
      return true;
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not move the document.");
      return false;
    } finally {
      setChanging(null);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (!uploading) void onFiles(e.dataTransfer.files);
  }

  function toggle(name: string) {
    onExcludedChange(
      excluded.includes(name) ? excluded.filter((n) => n !== name) : [...excluded, name],
    );
  }

  /** Ticks or unticks all documents of a course. */
  function pickAll(names: string[], picked: boolean) {
    const others = excluded.filter((n) => !names.includes(n));
    onExcludedChange(picked ? others : [...others, ...names]);
  }

  const courses = listCourses(docs);
  const groups = groupByCourse(docs);
  const rows = (list: DocumentInfo[]) =>
    list.map((d) => (
      <DocumentRow
        key={d.name}
        doc={d}
        courses={courses}
        picked={!excluded.includes(d.name)}
        busy={changing === d.name}
        onToggle={() => toggle(d.name)}
        onDelete={() => void onDelete(d.name)}
        onMove={(to) => onMove(d.name, to)}
      />
    ));

  const waiting = docs.filter((d) => d.chunks === 0).length;

  return (
    <aside className={`sidebar${open ? " open" : ""}`} aria-label="Documents">
      <div className="sidebar-head">
        <div className="brand-row">
          <LogoMark size={34} />
          <div className="brand-text">
            <h1 className="brand">VectorNote</h1>
            <p className="tagline">Offline study assistant</p>
          </div>
          <button
            ref={closeButton}
            className="icon-btn sidebar-close"
            aria-label="Close sidebar"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <button
          className={`dropzone${dragging ? " dragging" : ""}`}
          disabled={uploading}
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <span className="dropzone-icon">
            <UploadIcon size={18} />
          </span>
          <span className="dropzone-title">{uploading ? "Uploading..." : "Upload documents"}</span>
          <span className="dropzone-sub">PDF, Markdown or text. Drop files here.</span>
        </button>
        <input
          ref={input}
          type="file"
          multiple
          accept=".pdf,.md,.txt"
          hidden
          onChange={(e) => void onFiles(e.target.files)}
        />
        <div className="upload-course">
          <span>Add to</span>
          <CourseField
            key={courses.join("/")} // a new course is in the list from now on
            label="Course for uploads"
            courses={courses}
            value={uploadCourse}
            onChange={setTarget}
            disabled={uploading}
          />
        </div>
      </div>

      <div className="sidebar-body">
        {uploads.length > 0 && (
          <ul className="uploads" aria-live="polite">
            {uploads.map((u) => (
              <li key={u.id} className={`upload-item ${u.phase}`}>
                <span className="doc-name">{u.name}</span>
                {u.phase === "uploading" && (
                  <progress value={u.percent} max={100} aria-label={`Uploading ${u.name}`} />
                )}
                {u.phase === "indexing" && (
                  <span className="status">Indexing, this can take a while...</span>
                )}
                {(u.phase === "done" || u.phase === "error") && (
                  <span className={u.phase === "error" ? "status failed" : "status"}>
                    {u.message}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {notice && <p className="status failed">{notice}</p>}

        {children}

        <h2 className="section-title">
          Documents
          {docs.length > 0 && <span className="count">{docs.length}</span>}
        </h2>
        {loadError && (
          <p className="status failed">
            {loadError}{" "}
            <button className="link" onClick={() => void refresh()}>
              Retry
            </button>
          </p>
        )}
        {waiting > 0 && (
          <p className="status index-note" role="status">
            {waiting === 1 ? "1 file is" : `${waiting} files are`} not searchable yet.{" "}
            <button
              className="link"
              disabled={indexing || uploading}
              onClick={() => void onIndex()}
            >
              {indexing ? "Indexing, this can take a while..." : "Index now"}
            </button>
          </p>
        )}
        <ul className="docs" aria-busy={loading}>
          {loading &&
            [0, 1, 2].map((i) => (
              <li key={i} className="skeleton-row" aria-hidden="true">
                <span className="skeleton skeleton-badge" />
                <span className="skeleton-lines">
                  <span className="skeleton skeleton-line" />
                  <span className="skeleton skeleton-line short" />
                </span>
              </li>
            ))}
          {!loading && docs.length === 0 && !loadError && (
            <li className="empty">No documents yet.</li>
          )}
          {courses.length === 0
            ? rows(docs)
            : groups.map((g) => {
                const open = !closed.includes(g.course);
                return (
                  <li
                    key={g.course ?? ""}
                    className={`course${course !== null && g.course !== course ? " unused" : ""}`}
                  >
                    <CourseHeader
                      group={g}
                      excluded={excluded}
                      open={open}
                      onOpenChange={(show) =>
                        setClosed(show ? closed.filter((c) => c !== g.course) : [...closed, g.course])
                      }
                      onPick={(picked) => pickAll(g.docs.map((d) => d.name), picked)}
                    />
                    {open && <ul className="docs">{rows(g.docs)}</ul>}
                  </li>
                );
              })}
        </ul>
        {docs.length > 1 && <p className="hint">Untick a document to leave it out of the search.</p>}
      </div>

      {!DEMO_MODE && (
        <div className="sidebar-foot">
          <LockIcon size={14} />
          <span>Runs locally. Your files never leave this machine.</span>
        </div>
      )}
    </aside>
  );
}
