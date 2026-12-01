import { FileText, Paperclip, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/auth/auth-context';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, ApiError, MAX_MAINTENANCE_FILES, type Maintenance, type MaintenanceField, type MaintenanceFile, type MaintenanceStatus } from '@/lib/api';
import { DEFAULT_REGIONAL, formatDate, formatDistance, formatMoney } from '@/lib/format';

const STATUS_TONE: Record<MaintenanceStatus, BadgeTone> = { IN_WORKSHOP: 'warn', COMPLETED: 'ok', CANCELLED: 'neutral' };
const ACCEPT = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

/** Hoy (YYYY-MM-DD) en la zona horaria de la empresa: tope de los campos de fecha. */
export function useTenantToday(): string {
  const session = useSession();
  return new Intl.DateTimeFormat('en-CA', { timeZone: session.tenant?.timezone ?? 'UTC' }).format(new Date());
}

/** Traduce los errores propios (`maintenance.errors.*`) y cae en el mensaje general. */
export function useMaintenanceError() {
  const { t, i18n } = useTranslation();
  const generic = useErrorMessage();
  return (e: unknown) => {
    if (e instanceof ApiError && i18n.exists(`maintenance.errors.${e.code}`)) return t(`maintenance.errors.${e.code}` as 'maintenance.errors.no_changes');
    return generic(e);
  };
}

export function MaintenanceStatusBadge({ status }: { status: MaintenanceStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]}>{t(`maintenance.status.${status}`)}</Badge>;
}

/** Valor legible de un campo (fechas, km y moneda con el formato de la empresa). */
export function useFieldText() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  return (field: MaintenanceField, value: unknown, currency = 'CLP'): string => {
    if (value === null || value === undefined || value === '') return t('maintenance.noValue');
    switch (field) {
      case 'sentOn':
      case 'returnedOn':
        return formatDate(String(value), i18n.language, 'UTC');
      case 'odometerKm':
        return formatDistance(Number(value), regional, i18n.language);
      case 'cost':
        return formatMoney(Number(value), currency, i18n.language);
      case 'kind':
        return t(`maintenance.kind.${value as 'PREVENTIVE'}`);
      default:
        return String(value);
    }
  };
}

/** Abre un adjunto (URL temporal). */
export function MaintenanceFiles({ files }: { files: MaintenanceFile[] }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  if (!files.length) return null;
  const open = async (key: string) => {
    // Se abre la pestaña antes del await para que el navegador no la bloquee.
    const win = window.open('about:blank', '_blank');
    try {
      const url = await api.fileUrl(key);
      if (url && win) win.location.href = url;
      else win?.close();
    } catch (e) {
      win?.close();
      toast(errorMessage(e), 'danger');
    }
  };
  return (
    <ul className="flex flex-wrap gap-2">
      {files.map((f, i) => (
        <li key={f.key}>
          <Button size="sm" variant="outline" onClick={() => void open(f.key)} aria-label={t('maintenance.openFile', { n: i + 1 })}>
            {f.mimeType === 'application/pdf' ? <FileText aria-hidden="true" /> : <Paperclip aria-hidden="true" />}
            {i + 1}. {f.mimeType === 'application/pdf' ? 'PDF' : t('maintenance.photo')}
            {f.addedLater ? <span className="text-xs font-normal text-ink-muted">· {t('maintenance.addedLater')}</span> : null}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Selector de adjuntos (fotos o PDF). Sube al guardar: el servidor comprime fotos y PDF. */
export function FilePicker({ files, onChange, max = MAX_MAINTENANCE_FILES, label }: { files: File[]; onChange: (f: File[]) => void; max?: number; label?: string }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const add = (list: FileList | null) => {
    if (!list) return;
    const picked = [...list];
    const ok = picked.filter((f) => ACCEPT.includes(f.type));
    setError(ok.length < picked.length ? t('maintenance.complete.badFile') : null);
    onChange([...files, ...ok].slice(0, max));
  };
  return (
    <div className="flex flex-col gap-2">
      {files.length ? (
        <ul className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-1 rounded-md border border-line bg-sunken py-1 pl-2 pr-1 text-sm">
              {f.type === 'application/pdf' ? <FileText aria-hidden="true" className="size-4" /> : <Paperclip aria-hidden="true" className="size-4" />}
              <span className="max-w-48 truncate">{f.name}</span>
              <Button size="sm" variant="ghost" className="min-h-8 px-1.5" aria-label={t('maintenance.complete.removeFile', { name: f.name })} onClick={() => onChange(files.filter((_, j) => j !== i))}>
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length < max ? (
        <div>
          <input ref={input} type="file" accept={ACCEPT.join(',')} multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
          <Button size="sm" variant="outline" onClick={() => input.current?.click()}>
            <Paperclip aria-hidden="true" />
            {label ?? t('maintenance.complete.addFiles')}
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
    </div>
  );
}

/** Sube los archivos elegidos: fotos como PHOTO (se comprimen), PDF como DOCUMENT. */
export async function uploadMaintenanceFiles(files: File[]): Promise<string[]> {
  const keys: string[] = [];
  for (const f of files) keys.push((await api.uploadFile(f, f.type === 'application/pdf' ? 'DOCUMENT' : 'PHOTO')).key);
  return keys;
}

/** Línea "12 nov → 15 nov · 4 días en taller". */
export function MaintenancePeriod({ m }: { m: Pick<Maintenance, 'sentOn' | 'returnedOn' | 'days' | 'status'> }) {
  const { t, i18n } = useTranslation();
  const from = formatDate(m.sentOn, i18n.language, 'UTC');
  const to = m.returnedOn ? formatDate(m.returnedOn, i18n.language, 'UTC') : t('maintenance.stillThere');
  return (
    <span className="tabular-nums">
      {t('maintenance.period', { from, to })}
      {m.days != null ? ` · ${t('maintenance.days', { count: m.days })}` : ''}
    </span>
  );
}
