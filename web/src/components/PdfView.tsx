import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  GlobalWorkerOptions,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker&url";
import { fetchFile, isAbort } from "../lib/api";
import { findPassage } from "../lib/passage";
import type { Source } from "../lib/types";
import type { ViewerProblem } from "./FileViewer";
import { ChevronIcon, MinusIcon, PlusIcon } from "./icons";

GlobalWorkerOptions.workerSrc = workerUrl;

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const MAX_PIXELS = 16_000_000; // phones refuse to draw a larger canvas

interface Props {
  source: Source;
  onProblem: (problem: ViewerProblem) => void;
}

/** Wraps the passage in <mark> inside the invisible text that lies over the page. */
function highlight(layer: TextLayer, passage: string): HTMLElement | null {
  const texts = layer.textContentItemsStr;
  let first: HTMLElement | null = null;
  for (const { item, start, end } of findPassage(texts, passage)) {
    const mark = document.createElement("mark");
    mark.textContent = texts[item].slice(start, end);
    layer.textDivs[item].replaceChildren(texts[item].slice(0, start), mark, texts[item].slice(end));
    first ??= mark;
  }
  return first;
}

/** One page of a PDF at a time, starting with the page of the passage. */
export function PdfView({ source, onProblem }: Props) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(source.page);
  const [typed, setTyped] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const name = source.source;

  // Another passage of the same file was opened.
  const [shown, setShown] = useState(source);
  if (shown !== source) {
    setShown(source);
    setPage(source.page);
    setTyped(null);
  }

  useEffect(() => {
    const controller = new AbortController();
    let close: (() => Promise<void>) | undefined;
    async function open() {
      const data = await (await fetchFile(name, controller.signal)).arrayBuffer();
      if (controller.signal.aborted) return;
      const files = `${import.meta.env.BASE_URL}pdfjs/`;
      const task = getDocument({
        data,
        cMapUrl: `${files}cmaps/`,
        standardFontDataUrl: `${files}standard_fonts/`,
        wasmUrl: `${files}wasm/`,
        iccUrl: `${files}iccs/`,
      });
      close = () => task.destroy();
      const opened = await task.promise;
      if (!controller.signal.aborted) setPdf(opened);
    }
    open().catch((err: unknown) => {
      if (controller.signal.aborted || isAbort(err)) return;
      const message = err instanceof Error ? err.message : "Could not open this file.";
      onProblem({ message, failed: true });
    });
    return () => {
      controller.abort();
      void close?.();
    };
  }, [name, onProblem]);

  // The page fills the width of the panel, also after the window was resized.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let timer = 0;
    const measure = () => {
      const style = getComputedStyle(el);
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      setWidth(Math.max(0, Math.floor(el.clientWidth - padding)));
    };
    measure();
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 120);
    });
    observer.observe(el);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!pdf || width === 0) return;
    let cancelled = false;
    let drawing: RenderTask | undefined;
    async function draw(document_: PDFDocumentProxy) {
      const current = await document_.getPage(Math.min(page, document_.numPages));
      if (cancelled) return;
      const scale = (width / current.getViewport({ scale: 1 }).width) * zoom;
      const viewport = current.getViewport({ scale });
      const pixels = viewport.width * viewport.height;
      const density = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / pixels));

      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * density);
      canvas.height = Math.floor(viewport.height * density);
      canvas.setAttribute("aria-hidden", "true");
      drawing = current.render({
        canvas,
        viewport,
        transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
      });
      const text = document.createElement("div");
      text.className = "pdf-text";
      const layer = new TextLayer({
        textContentSource: await current.getTextContent(),
        container: text,
        viewport,
      });
      await Promise.all([drawing.promise, layer.render()]);
      if (cancelled || !sheet.current) return;

      const cited = page === source.page;
      const mark = cited ? highlight(layer, source.snippet) : null;
      sheet.current.style.width = `${viewport.width}px`;
      sheet.current.style.height = `${viewport.height}px`;
      sheet.current.style.setProperty("--total-scale-factor", String(viewport.scale));
      sheet.current.replaceChildren(canvas, text);
      if (mark) mark.scrollIntoView({ block: "center", inline: "nearest" });
      else scroller.current?.scrollTo({ top: 0 });
      onProblem(
        cited && !mark
          ? { message: "The passage could not be highlighted on this page.", failed: false }
          : null,
      );
    }
    draw(pdf).catch((err: unknown) => {
      if (cancelled) return;
      console.error(err);
      onProblem({ message: "Could not show this page.", failed: false });
    });
    return () => {
      cancelled = true;
      drawing?.cancel();
    };
  }, [pdf, page, zoom, width, source, onProblem]);

  const pages = pdf?.numPages ?? 0;
  const zoomIndex = ZOOMS.indexOf(zoom);

  function goTo(e?: FormEvent) {
    e?.preventDefault();
    const wanted = Number.parseInt(typed ?? "", 10);
    if (wanted >= 1) setPage(Math.min(wanted, pages));
    setTyped(null);
  }

  return (
    <>
      <div className="viewer-bar">
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous page"
          disabled={!pdf || page <= 1}
          onClick={() => setPage(page - 1)}
        >
          <ChevronIcon className="flip" />
        </button>
        <form onSubmit={goTo}>
          <input
            aria-label="Page"
            inputMode="numeric"
            value={typed ?? page}
            disabled={!pdf}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => goTo()}
          />
          <span>/ {pages || "..."}</span>
        </form>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next page"
          disabled={!pdf || page >= pages}
          onClick={() => setPage(page + 1)}
        >
          <ChevronIcon />
        </button>
        <span className="viewer-gap" />
        <button
          type="button"
          className="icon-btn"
          aria-label="Zoom out"
          disabled={!pdf || zoomIndex === 0}
          onClick={() => setZoom(ZOOMS[zoomIndex - 1])}
        >
          <MinusIcon />
        </button>
        <span className="viewer-zoom">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Zoom in"
          disabled={!pdf || zoomIndex === ZOOMS.length - 1}
          onClick={() => setZoom(ZOOMS[zoomIndex + 1])}
        >
          <PlusIcon />
        </button>
      </div>
      <div ref={scroller} className="viewer-scroll" tabIndex={0} role="region" aria-label={`Page ${page}`}>
        {!pdf && <p className="status">Opening...</p>}
        <div ref={sheet} className="pdf-page" />
      </div>
    </>
  );
}
