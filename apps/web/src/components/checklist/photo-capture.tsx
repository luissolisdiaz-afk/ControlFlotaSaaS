import { Camera, ImagePlus, X } from 'lucide-react';
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { EvidenceImage } from '@/components/domain/evidence-image';
import { Button } from '@/components/ui/button';
import { compressImage, hasNativeCamera, takeNativePhoto } from '@/lib/device/camera';
import { removeLocalFile, saveLocalFile } from '@/lib/offline/outbox';

/**
 * Captura de fotos: cámara nativa (Capacitor) en Android/iOS; en la web, <input capture>
 * que abre la cámara del teléfono o el selector de archivos. Las fotos se guardan primero en
 * el dispositivo (IndexedDB) para funcionar sin conexión.
 */
export function PhotoCapture({
  keys,
  max,
  label,
  onChange,
  describedBy,
}: {
  keys: string[];
  max: number;
  label: string;
  onChange: (keys: string[]) => void;
  describedBy?: string;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const native = hasNativeCamera();

  const add = async (blobs: Blob[]) => {
    const room = Math.max(0, max - keys.length);
    const saved: string[] = [];
    for (const blob of blobs.slice(0, room)) saved.push(await saveLocalFile(await compressImage(blob)));
    if (saved.length) onChange([...keys, ...saved]);
  };

  const remove = async (key: string) => {
    onChange(keys.filter((k) => k !== key));
    if (key.startsWith('local:')) await removeLocalFile(key);
  };

  return (
    <div>
      {keys.length ? (
        <ul className="mb-2 flex flex-wrap gap-2">
          {keys.map((k, i) => (
            <li key={k} className="relative">
              <EvidenceImage fileKey={k} alt={t('checklist.photoAlt', { n: i + 1, label })} className="size-24" />
              <Button
                variant="dark"
                size="icon"
                className="absolute -right-2 -top-2 size-9 rounded-full"
                aria-label={t('checklist.removePhoto', { n: i + 1 })}
                onClick={() => void remove(k)}
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {keys.length < max ? (
        native ? (
          <Button variant="outline" onClick={async () => { const b = await takeNativePhoto(); if (b) await add([b]); }} aria-describedby={describedBy}>
            <Camera aria-hidden="true" />
            {t('checklist.takePhoto')}
          </Button>
        ) : (
          <>
            <input
              ref={input}
              id={inputId}
              type="file"
              accept="image/*"
              capture="environment"
              multiple={max - keys.length > 1}
              className="sr-only"
              aria-describedby={describedBy}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                void add(files);
              }}
            />
            <label
              htmlFor={inputId}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-line-strong bg-surface px-4 font-semibold hover:bg-sunken has-[:focus-visible]:outline-3 [input:focus-visible+&]:outline [input:focus-visible+&]:outline-3 [input:focus-visible+&]:outline-offset-2 [input:focus-visible+&]:outline-focus"
            >
              <ImagePlus aria-hidden="true" className="size-5" />
              {t('checklist.addPhoto')}
            </label>
          </>
        )
      ) : null}
      <p className="mt-1 text-xs text-ink-muted">{t('checklist.photosCount', { count: keys.length, max })}</p>
    </div>
  );
}
