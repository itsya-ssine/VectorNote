import { splitAnswer } from "../lib/answer";
import type { Source } from "../lib/types";

interface CiteProps {
  number: number;
  /** The sources of this answer. A marker without a matching source is shown but not clickable. */
  sources?: Source[];
  onCite: (number: number) => void;
}

/** One citation marker: a numbered chip that jumps to its source. */
export function Cite({ number, sources, onCite }: CiteProps) {
  const source = sources?.find((s) => s.number === number);
  if (!source) {
    return (
      <span className="cite" aria-label={`Source ${number}`}>
        {number}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="cite"
      title={`${source.source}, p. ${source.page}`}
      aria-label={`Source ${number}: ${source.source}, page ${source.page}`}
      onClick={() => onCite(number)}
    >
      {number}
    </button>
  );
}

interface Props {
  text: string;
  sources?: Source[];
  onCite: (number: number) => void;
}

/** An answer as plain text with citation chips, shown until the Markdown renderer is loaded. */
export function AnswerText({ text, sources, onCite }: Props) {
  return (
    <p>
      {splitAnswer(text).map((part, i) =>
        part.kind === "text" ? (
          part.text
        ) : (
          <Cite key={i} number={part.number} sources={sources} onCite={onCite} />
        ),
      )}
    </p>
  );
}
