import { Eraser, Keyboard, PenLine } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { saveLocalFile } from '@/lib/offline/outbox';

/**
 * Firma táctil en canvas (Pointer Events: dedo, lápiz o mouse) con alternativa de firma por
 * teclado para quien no puede dibujar (WCAG 2.5.7 "movimientos de arrastre": siempre hay una
 * alternativa sin arrastrar). Valor: clave local del PNG o "typed:<nombre>".
 */
export function SignaturePad({ value, onChange }: { value: string | undefined; onChange: (v: string | undefined) => void }) {
  const { t } = useTranslation();
  const typedId = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const [mode, setMode] = useState<'draw' | 'type'>(value?.startsWith('typed:') ? 'type' : 'draw');
  const [typed, setTyped] = useState(value?.startsWith('typed:') ? value.slice(6) : '');

  useEffect(() => {
    const c = canvas.current;
    if (!c || mode !== 'draw') return;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const ctx = c.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#16181d';
  }, [mode]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const finish = async () => {
    if (!drawing.current) return;
    drawing.current = false;
    if (!dirty.current || !canvas.current) return;
    const blob = await new Promise<Blob | null>((res) => canvas.current!.toBlob(res, 'image/png'));
    if (blob) onChange(await saveLocalFile(blob));
  };

  const clear = () => {
    const c = canvas.current;
    if (c) c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    dirty.current = false;
    setTyped('');
    onChange(undefined);
  };

  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-2">
        <Button size="sm" variant={mode === 'draw' ? 'dark' : 'outline'} aria-pressed={mode === 'draw'} onClick={() => { setMode('draw'); clear(); }}>
          <PenLine aria-hidden="true" />
          {t('checklist.signatureDraw')}
        </Button>
        <Button size="sm" variant={mode === 'type' ? 'dark' : 'outline'} aria-pressed={mode === 'type'} onClick={() => { setMode('type'); clear(); }}>
          <Keyboard aria-hidden="true" />
          {t('checklist.signatureType')}
        </Button>
      </div>
      {mode === 'draw' ? (
        <div className="relative">
          <canvas
            ref={canvas}
            role="img"
            aria-label={value ? t('checklist.signatureDone') : t('checklist.signatureCanvas')}
            className="h-44 w-full touch-none rounded-md border-2 border-dashed border-line-strong bg-surface"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drawing.current = true;
              const ctx = e.currentTarget.getContext('2d')!;
              const p = point(e);
              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
            }}
            onPointerMove={(e) => {
              if (!drawing.current) return;
              const ctx = e.currentTarget.getContext('2d')!;
              const p = point(e);
              ctx.lineTo(p.x, p.y);
              ctx.stroke();
              dirty.current = true;
            }}
            onPointerUp={() => void finish()}
            onPointerLeave={() => void finish()}
          />
          <span aria-hidden="true" className="pointer-events-none absolute inset-x-6 bottom-8 border-b border-line" />
        </div>
      ) : (
        <div>
          <label htmlFor={typedId} className="text-sm font-semibold">{t('checklist.signatureTypeLabel')}</label>
          <Input
            id={typedId}
            className="mt-1 font-serif text-xl italic"
            autoComplete="name"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              onChange(e.target.value.trim().length >= 3 ? `typed:${e.target.value.trim()}` : undefined);
            }}
          />
        </div>
      )}
      <div className="mt-2 flex items-center gap-3">
        <Button size="sm" variant="ghost" onClick={clear}>
          <Eraser aria-hidden="true" />
          {t('checklist.signatureClear')}
        </Button>
        {value ? <span role="status" className="text-sm font-semibold text-ok">{t('checklist.signatureDone')}</span> : null}
      </div>
    </div>
  );
}
