import { useEffect, useMemo, useRef, useState } from "react";
import { fetchFile, isAbort } from "../lib/api";
import { findPassage } from "../lib/passage";
import type { Source } from "../lib/types";
import type { ViewerProblem } from "./FileViewer";

interface Props {
  source: Source;
  onProblem: (problem: ViewerProblem) => void;
}

/** A Markdown or text file, as it was written. */
export function TextView({ source, onProblem }: Props) {
  const [text, setText] = useState<string | null>(null);
  const mark = useRef<HTMLElement>(null);
  const name = source.source;

  useEffect(() => {
    const controller = new AbortController();
    fetchFile(name, controller.signal)
      .then((res) => res.text())
      .then(setText)
      .catch((err: unknown) => {
        if (isAbort(err)) return;
        const message = err instanceof Error ? err.message : "Could not open this file.";
        onProblem({ message, failed: true });
      });
    return () => controller.abort();
  }, [name, onProblem]);

  // One piece per line, so that a passage whose lines were rearranged is still found.
  const lines = useMemo(() => text?.split(/(?<=\n)/) ?? [], [text]);
  const ranges = useMemo(() => findPassage(lines, source.snippet), [lines, source]);

  useEffect(() => {
    if (text === null) return;
    if (ranges.length === 0) {
      onProblem({ message: "This passage is not in the file any more.", failed: false });
    }
    mark.current?.scrollIntoView({ block: "center" });
  }, [text, ranges, onProblem]);

  if (text === null) return <p className="viewer-note status">Opening...</p>;

  const byLine = new Map(ranges.map((r) => [r.item, r]));
  return (
    <div className="viewer-scroll" tabIndex={0} role="region" aria-label="Text of the file">
      <pre className="viewer-text">
        {lines.map((line, i) => {
          const range = byLine.get(i);
          if (!range) return line;
          return (
            <span key={i}>
              {line.slice(0, range.start)}
              <mark ref={range === ranges[0] ? mark : undefined}>
                {line.slice(range.start, range.end)}
              </mark>
              {line.slice(range.end)}
            </span>
          );
        })}
      </pre>
    </div>
  );
}
