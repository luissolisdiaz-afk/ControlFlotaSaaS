import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import type { TicketPriority, TicketStatus } from '@/lib/api';

const STATUS_TONE: Record<TicketStatus, BadgeTone> = { OPEN: 'warn', IN_PROGRESS: 'info', WAITING_CUSTOMER: 'neutral', RESOLVED: 'ok', CLOSED: 'neutral' };
const PRIORITY_TONE: Record<TicketPriority, BadgeTone> = { LOW: 'neutral', NORMAL: 'neutral', HIGH: 'warn', URGENT: 'danger' };

export function TicketStatusBadge({ status }: { status: TicketStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]}>{t(`ops.ticketStatus.${status}`)}</Badge>;
}

export function TicketPriorityBadge({ priority }: { priority: TicketPriority }) {
  const { t } = useTranslation();
  if (priority === 'NORMAL') return null;
  return <Badge tone={PRIORITY_TONE[priority]}>{t(`ops.ticketPriority.${priority}`)}</Badge>;
}
