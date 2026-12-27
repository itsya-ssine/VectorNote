import "katex/dist/katex.min.css";
import { memo, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { splitAnswer } from "../lib/answer";
import { normalizeMath } from "../lib/math";
import type { Source } from "../lib/types";
import { Cite } from "./AnswerText";

interface Props {
  text: string;
  sources?: Source[];
  onCite: (number: number) => void;
}

interface Node {
  type: string;
  value?: string;
  children?: Node[];
  data?: { hName: string; hProperties: { value: string } };
}

/** Turns `[1]` in running text (not in code or formulas) into <data value="1"> elements. */
function remarkCitations() {
  return function walk(node: Node): void {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text") {
        walk(child);
        return [child];
      }
      return splitAnswer(child.value ?? "").map((part): Node =>
        part.kind === "text"
          ? { type: "text", value: part.text }
          : {
              type: "citation",
              children: [],
              data: { hName: "data", hProperties: { value: String(part.number) } },
            },
      );
    });
  };
}

const REMARK = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: false }] as [typeof remarkMath, object],
  remarkCitations,
];
const REHYPE = [[rehypeKatex, { strict: false }] as [typeof rehypeKatex, object]];

/**
 * A model answer rendered as Markdown. Raw HTML is not interpreted, and images are replaced by
 * their description: loading one would tell a remote server what was asked, and the text of an
 * untrusted document could make the model write such a link.
 */
function MarkdownAnswer({ text, sources, onCite }: Props) {
  const components = useMemo<Components>(
    () => ({
      data: ({ value }) => <Cite number={Number(value)} sources={sources} onCite={onCite} />,
      img: ({ alt }) => <>{alt}</>,
      a: ({ href, children }) => (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      ),
      table: ({ children }) => (
        <div className="table-wrap">
          <table>{children}</table>
        </div>
      ),
    }),
    // `onCite` is a new function on every render but always does the same for one message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sources],
  );
  return (
    <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} components={components}>
      {normalizeMath(text)}
    </ReactMarkdown>
  );
}

// Finished answers are not parsed again while the next one streams in.
export default memo(
  MarkdownAnswer,
  (before, after) => before.text === after.text && before.sources === after.sources,
);
