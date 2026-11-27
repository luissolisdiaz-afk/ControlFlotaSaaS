import { CircleCheck, CircleDashed, CircleX, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import type { KpiNormalizer, KpiStatus, KpiUnit } from '@/lib/api';
import { formatDate } from '@/lib/format';

export const STATUS_TONE: Record<KpiStatus, BadgeTone> = { MET: 'ok', AT_RISK: 'warn', MISSED: 'danger', NO_DATA: 'neutral' };
/** Color de barra por estado (tokens del tema). */
export const STATUS_BAR: Record<KpiStatus, string> = { MET: 'bg-ok', AT_RISK: 'bg-warn', MISSED: 'bg-danger', NO_DATA: 'bg-line-strong' };
const STATUS_ICON = { MET: CircleCheck, AT_RISK: TriangleAlert, MISSED: CircleX, NO_DATA: CircleDashed } as const;

/** Estado con ícono y texto (nunca solo color). */
export function KpiStatusBadge({ status }: { status: KpiStatus }) {
  const { t } = useTranslation();
  const Icon = STATUS_ICON[status];
  return (
    <Badge tone={STATUS_TONE[status]}>
      <Icon aria-hidden="true" />
      {t(`kpis.status.${status}`)}
    </Badge>
  );
}

/** Formatea valores y metas de KPI según su unidad y su divisor. */
export function useKpiFormat(currency: string) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const number = (n: number, max = 2) => new Intl.NumberFormat(lng, { maximumFractionDigits: max }).format(n);
  const money = (n: number) =>
    new Intl.NumberFormat(lng, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: Math.abs(n) < 100 && !Number.isInteger(n) ? 2 : 0 }).format(n);
  const value = (n: number | null, unit: KpiUnit, normalizer: KpiNormalizer = 'NONE') => {
    if (n === null) return '—';
    const suffix = normalizer === 'NONE' ? '' : t(`kpis.normalizerSuffix.${normalizer}`);
    switch (unit) {
      case 'CURRENCY':
        return `${money(n)}${suffix}`;
      case 'CURRENCY_PER_KM':
        return `${money(n)}/km`;
      case 'KM':
        return `${number(n, 0)} km${suffix}`;
      case 'PERCENT':
        return `${number(n, 1)} %`;
      case 'HOURS':
        return `${number(n, 1)} h`;
      case 'COUNT':
        return `${number(n)}${suffix}`;
    }
  };
  const period = (p: { key: string; from: string; to: string }) => t('kpis.periodRange', { key: p.key, from: formatDate(p.from, lng), to: formatDate(p.to, lng) });
  return { value, period, number };
}
