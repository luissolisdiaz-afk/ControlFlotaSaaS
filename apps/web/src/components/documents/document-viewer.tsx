import { ChevronLeft, ChevronRight, ExternalLink, Maximize2, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import { api, type RenewalFile } from '@/lib/api';
import { cn } from '@/lib/utils';

interface PdfPage {
  getViewport(o: { scale: number }): { width: number; height: number };
  render(o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> };
}
interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}
interface PdfJs {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(src: { data: Uint8Array }): { promise: Promise<PdfDoc> };
}

let pdfjsPromise: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= (async () => {
    const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    return pdfjs as unknown as PdfJs;
  })();
  return pdfjsPromise;
}

/** Escala de render del PDF: 2,5× (≈ 210 ppp en A4) para poder ampliar sin pixelar. */
const PDF_SCALE = 2.5;
const ZOOMS = [1, 1.5, 2, 3, 4];

const canvasToUrl = (c: HTMLCanvasElement) =>
  new Promise<string>((resolve, reject) => c.toBlob((b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error('canvas'))), 'image/png'));

async function rotate(url: string, deg: number): Promise<string> {
  if (!deg) return url;
  const img = await createImageBitmap(await (await fetch(url)).blob());
  const c = document.createElement('canvas');
  const swap = deg % 180 !== 0;
  c.width = swap ? img.height : img.width;
  c.height = swap ? img.width : img.height;
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  img.close();
  return canvasToUrl(c);
}

/**
 * Visor para revisar certificados: imagen o PDF (renderizado con pdf.js en alta resolución)
 * con zoom hasta 400 %, arrastre para mover, giro y "abrir original" en otra pestaña.
 */
export function DocumentViewer({ files, label }: { files: RenewalFile[]; label: string }) {
  const { t } = useTranslation();
  const [fileIndex, setFileIndex] = useState(0);
  const [pages, setPages] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState<string | null>(null);
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(false);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const file = files[fileIndex];

  // Carga el archivo (URL temporal) y, si es PDF, dibuja cada página.
  useEffect(() => {
    if (!file) return;
    let alive = true;
    const created: string[] = [];
    setPages([]);
    setPage(0);
    setRotation(0);
    setZoom(1);
    setError(false);
    (async () => {
      const url = await api.fileUrl(file.key);
      if (!url) throw new Error('no url');
      if (!alive) return;
      setSourceUrl(url);
      const isPdf = file.mimeType === 'application/pdf' || url.startsWith('data:application/pdf') || /\.pdf$/i.test(url.split('?')[0]);
      if (!isPdf) {
        setPages([url]);
        return;
      }
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const pdf = await (await loadPdfJs()).getDocument({ data: bytes }).promise;
      const out: string[] = [];
      for (let n = 1; n <= Math.min(pdf.numPages, 10); n++) {
        const p = await pdf.getPage(n);
        const viewport = p.getViewport({ scale: PDF_SCALE });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await p.render({ canvasContext: ctx, viewport }).promise;
        const u = await canvasToUrl(canvas);
        created.push(u);
        out.push(u);
      }
      if (alive) setPages(out);
    })().catch(() => alive && setError(true));
    return () => {
      alive = false;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [file]);

  useEffect(() => {
    const src = pages[page];
    if (!src) return setShown(null);
    let alive = true;
    let made: string | null = null;
    rotate(src, rotation)
      .then((u) => {
        if (u !== src) made = u;
        if (alive) setShown(u);
      })
      .catch(() => alive && setShown(src));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [pages, page, rotation]);

  const step = useCallback((dir: 1 | -1) => {
    setZoom((z) => {
      const i = ZOOMS.findIndex((x) => x >= z - 0.01);
      return ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? 0 : i) + dir))];
    });
  }, []);

  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    step(e.deltaY < 0 ? 1 : -1);
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType !== 'mouse' || zoom === 1 || !box.current) return;
    drag.current = { x: e.clientX, y: e.clientY, left: box.current.scrollLeft, top: box.current.scrollTop };
    box.current.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    if (!drag.current || !box.current) return;
    box.current.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
    box.current.scrollTop = drag.current.top - (e.clientY - drag.current.y);
  };
  const openOriginal = async () => {
    if (!sourceUrl) return;
    const href = sourceUrl.startsWith('data:') ? URL.createObjectURL(await (await fetch(sourceUrl)).blob()) : sourceUrl;
    window.open(href, '_blank', 'noopener');
  };

  return (
    <div className="flex flex-col gap-2">
      {files.length > 1 ? (
        <div role="tablist" aria-label={t('documents.viewer.files')} className="flex flex-wrap gap-1">
          {files.map((f, i) => (
            <Button key={f.key} role="tab" aria-selected={i === fileIndex} size="sm" variant={i === fileIndex ? 'dark' : 'outline'} onClick={() => setFileIndex(i)}>
              {t('documents.viewer.fileN', { n: i + 1 })} · {f.mimeType === 'application/pdf' ? 'PDF' : t('documents.viewer.photo')}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label={t('documents.viewer.toolbar')}>
        <Button size="icon" variant="outline" onClick={() => step(-1)} disabled={zoom <= 1} aria-label={t('documents.viewer.zoomOut')}>
          <ZoomOut aria-hidden="true" />
        </Button>
        <span className="min-w-14 text-center text-sm tabular" aria-live="polite">{Math.round(zoom * 100)} %</span>
        <Button size="icon" variant="outline" onClick={() => step(1)} disabled={zoom >= ZOOMS.at(-1)!} aria-label={t('documents.viewer.zoomIn')}>
          <ZoomIn aria-hidden="true" />
        </Button>
        <Button size="icon" variant="outline" onClick={() => setZoom(1)} aria-label={t('documents.viewer.fit')}>
          <Maximize2 aria-hidden="true" />
        </Button>
        <Button size="icon" variant="outline" onClick={() => setRotation((r) => (r + 90) % 360)} aria-label={t('documents.viewer.rotate')}>
          <RotateCw aria-hidden="true" />
        </Button>
        {pages.length > 1 ? (
          <span className="ml-1 flex items-center gap-1">
            <Button size="icon" variant="ghost" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} aria-label={t('documents.viewer.prevPage')}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <span className="text-sm tabular">{t('documents.viewer.page', { n: page + 1, total: pages.length })}</span>
            <Button size="icon" variant="ghost" onClick={() => setPage((p) => Math.min(pages.length - 1, p + 1))} disabled={page === pages.length - 1} aria-label={t('documents.viewer.nextPage')}>
              <ChevronRight aria-hidden="true" />
            </Button>
          </span>
        ) : null}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void openOriginal()} disabled={!sourceUrl}>
          <ExternalLink aria-hidden="true" />
          {t('documents.viewer.openOriginal')}
        </Button>
      </div>
      <div
        ref={box}
        tabIndex={0}
        aria-label={t('documents.viewer.area', { label })}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => (drag.current = null)}
        className={cn('relative h-[60vh] min-h-72 overflow-auto rounded-md border border-line bg-sunken', zoom > 1 && 'cursor-grab active:cursor-grabbing')}
      >
        {error ? (
          <p className="p-6 text-center text-danger">{t('documents.viewer.error')}</p>
        ) : !shown ? (
          <div className="grid h-full place-items-center">
            <Spinner label={t('documents.viewer.loading')} />
          </div>
        ) : (
          <img
            src={shown}
            alt={label}
            draggable={false}
            style={zoom > 1 ? { width: `${zoom * 100}%`, maxWidth: 'none' } : undefined}
            className={cn('mx-auto block select-none bg-white', zoom === 1 && 'max-h-full max-w-full object-contain')}
          />
        )}
      </div>
      <p className="text-xs text-ink-muted">{t('documents.viewer.hint')}</p>
    </div>
  );
}
