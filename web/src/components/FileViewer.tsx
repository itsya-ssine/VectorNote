import { useEffect, useRef, useState } from "react";
import type { Source } from "../lib/types";
import { Fallback } from "./Fallback";
import { CloseIcon } from "./icons";
import { PdfView } from "./PdfView";
import { TextView } from "./TextView";

/** Why the passage is shown as text above the file. */
export type ViewerProblem = { message: string; failed: boolean } | null;

interface Props {
  source: Source;
  onClose: () => void;
}

/** The file a passage came from, opened next to the chat with the passage highlighted. */
export default function FileViewer({ source, onClose }: Props) {
  const [problem, setProblem] = useState<ViewerProblem>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setProblem(null);
    closeButton.current?.focus({ preventScroll: true });
  }, [source]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const View = source.source.toLowerCase().endsWith(".pdf") ? PdfView : TextView;

  return (
    <aside className="viewer" aria-label={`File: ${source.source}`}>
      <header className="viewer-head">
        <h2 title={source.source}>{source.source}</h2>
        <button
          ref={closeButton}
          type="button"
          className="icon-btn"
          aria-label="Close file"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      {problem && (
        <div className="viewer-note" role="status">
          <p className={problem.failed ? "status failed" : "status"}>{problem.message}</p>
          <blockquote>{source.snippet}</blockquote>
        </div>
      )}
      {!problem?.failed && (
        <Fallback fallback={<p className="viewer-note status failed">Could not show this file.</p>}>
          <View key={source.source} source={source} onProblem={setProblem} />
        </Fallback>
      )}
    </aside>
  );
}
