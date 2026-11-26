import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { getLocalFile, isLocalKey } from '@/lib/offline/outbox';
import { cn } from '@/lib/utils';

/** Muestra una foto/firma por su clave (S3 o local offline). `alt` es obligatorio. */
export function EvidenceImage({ fileKey, alt, className }: { fileKey: string; alt: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let revoke: string | null = null;
    let alive = true;
    (async () => {
      if (isLocalKey(fileKey)) {
        const blob = await getLocalFile(fileKey);
        if (blob && alive) {
          revoke = URL.createObjectURL(blob);
          setSrc(revoke);
        }
      } else {
        const url = await api.fileUrl(fileKey).catch(() => null);
        if (alive) setSrc(url);
      }
    })();
    return () => {
      alive = false;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [fileKey]);
  if (!src) return <span role="img" aria-label={alt} className={cn('block animate-pulse rounded bg-sunken', className)} />;
  return <img src={src} alt={alt} className={cn('rounded border border-line object-cover', className)} loading="lazy" decoding="async" />;
}
