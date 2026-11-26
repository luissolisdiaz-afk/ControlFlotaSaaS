import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import type { AlertSeverity, AlertStatus, ChecklistSubmissionStatus, TenantStatus, VehicleStatus } from '@/lib/api/types';

const vehicleTone: Record<VehicleStatus, BadgeTone> = {
  OPERATIONAL: 'ok',
  IN_ROUTE: 'info',
  MAINTENANCE_REQUIRED: 'danger',
  IN_MAINTENANCE: 'warn',
  OUT_OF_SERVICE: 'neutral',
};
const submissionTone: Record<ChecklistSubmissionStatus, BadgeTone> = {
  APPROVED: 'ok',
  APPROVED_WITH_OBSERVATIONS: 'warn',
  REJECTED_CRITICAL: 'danger',
};
const severityTone: Record<AlertSeverity, BadgeTone> = { LOW: 'neutral', MEDIUM: 'warn', HIGH: 'warn', CRITICAL: 'danger' };
const alertStatusTone: Record<AlertStatus, BadgeTone> = { OPEN: 'danger', ACKNOWLEDGED: 'info', IN_PROGRESS: 'info', RESOLVED: 'ok', DISMISSED: 'neutral' };
const tenantTone: Record<TenantStatus, BadgeTone> = { TRIAL: 'info', ACTIVE: 'ok', SUSPENDED: 'danger', CANCELLED: 'neutral' };

export function VehicleStatusBadge({ status }: { status: VehicleStatus }) {
  const { t } = useTranslation();
  return <Badge tone={vehicleTone[status]}>{t(`enums.vehicleStatus.${status}`)}</Badge>;
}
export function SubmissionStatusBadge({ status }: { status: ChecklistSubmissionStatus }) {
  const { t } = useTranslation();
  return <Badge tone={submissionTone[status]}>{t(`enums.submissionStatus.${status}`)}</Badge>;
}
export function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  const { t } = useTranslation();
  return <Badge tone={severityTone[severity]}>{t(`enums.alertSeverity.${severity}`)}</Badge>;
}
export function AlertStatusBadge({ status }: { status: AlertStatus }) {
  const { t } = useTranslation();
  return <Badge tone={alertStatusTone[status]}>{t(`enums.alertStatus.${status}`)}</Badge>;
}
export function TenantStatusBadge({ status }: { status: TenantStatus }) {
  const { t } = useTranslation();
  return <Badge tone={tenantTone[status]}>{t(`enums.tenantStatus.${status}`)}</Badge>;
}
