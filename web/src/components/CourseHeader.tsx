import { useEffect, useRef } from "react";
import type { CourseGroup } from "../lib/courses";
import { ChevronIcon } from "./icons";

interface Props {
  group: CourseGroup;
  excluded: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ticks or unticks every document of the course. */
  onPick: (picked: boolean) => void;
}

export function CourseHeader({ group, excluded, open, onOpenChange, onPick }: Props) {
  const box = useRef<HTMLInputElement>(null);
  const name = group.course ?? "No course";
  const usable = group.docs.filter((d) => d.chunks > 0);
  const picked = usable.filter((d) => !excluded.includes(d.name)).length;
  const partly = picked > 0 && picked < usable.length;

  // There is no HTML attribute for this state.
  useEffect(() => {
    if (box.current) box.current.indeterminate = partly;
  }, [partly]);

  return (
    <div className="course-head">
      <input
        ref={box}
        type="checkbox"
        aria-label={`Include ${name} in searches`}
        title="Include in searches"
        checked={picked > 0 && !partly}
        disabled={usable.length === 0}
        onChange={() => onPick(picked < usable.length)}
      />
      <button type="button" aria-expanded={open} onClick={() => onOpenChange(!open)}>
        <ChevronIcon size={14} className="chevron" />
        <span className="doc-name">{name}</span>
        <span className="count">{group.docs.length}</span>
      </button>
    </div>
  );
}
