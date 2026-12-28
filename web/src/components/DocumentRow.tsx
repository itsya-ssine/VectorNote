import { useState } from "react";
import { nameInCourse } from "../lib/courses";
import type { DocumentInfo } from "../lib/types";
import { CourseField } from "./CourseField";
import { FolderIcon, TrashIcon } from "./icons";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function describeDocument(doc: DocumentInfo): string {
  const size = doc.size_bytes === null ? "File not in the data folder" : formatSize(doc.size_bytes);
  return doc.chunks === 0 ? `${size} · Not indexed` : size;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "FILE" : name.slice(dot + 1, dot + 5).toUpperCase();
}

interface Props {
  doc: DocumentInfo;
  courses: string[];
  /** Ticked: included in searches. */
  picked: boolean;
  /** Being moved or removed. */
  busy: boolean;
  onToggle: () => void;
  onDelete: () => void;
  /** Resolves to whether the file was moved. */
  onMove: (course: string | null) => Promise<boolean>;
}

export function DocumentRow({ doc, courses, picked, busy, onToggle, onDelete, onMove }: Props) {
  const [moving, setMoving] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const pending = doc.chunks === 0;
  const off = pending || !picked;
  const name = nameInCourse(doc);

  return (
    <li className={`doc${off ? " off" : ""}`}>
      <label className="doc-pick" title="Include in searches">
        <input type="checkbox" checked={!off} disabled={pending} onChange={onToggle} />
        <span className="file-badge" aria-hidden="true">
          {extensionOf(doc.name)}
        </span>
        <span className="doc-meta">
          <span className="doc-name" title={doc.name}>
            {name}
          </span>
          <span className="doc-size">{describeDocument(doc)}</span>
        </span>
      </label>
      {doc.size_bytes !== null && (
        <button
          type="button"
          className="doc-delete doc-move"
          aria-label={`Move ${name} to a course`}
          aria-expanded={moving}
          title="Move to a course"
          disabled={busy}
          onClick={() => {
            setTarget(doc.course);
            setMoving(!moving);
          }}
        >
          <FolderIcon size={16} />
        </button>
      )}
      <button
        type="button"
        className="doc-delete"
        aria-label={`Remove ${name}`}
        title="Remove"
        disabled={busy}
        onClick={onDelete}
      >
        <TrashIcon size={16} />
      </button>
      {moving && (
        <form
          className="move-form"
          onSubmit={(e) => {
            e.preventDefault();
            void onMove(target).then((moved) => moved && setMoving(false));
          }}
        >
          <CourseField
            label={`Course of ${name}`}
            courses={courses}
            value={target}
            onChange={setTarget}
            disabled={busy}
          />
          <button type="submit" className="btn-ghost" disabled={busy || target === doc.course}>
            {busy ? "Moving..." : "Move"}
          </button>
        </form>
      )}
    </li>
  );
}
