import { ClipboardList } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import type { ChecklistTemplate } from '@/lib/api';
import { iterateQuestions } from '@/lib/checklist/types';

export function templateStats(tpl: ChecklistTemplate) {
  const questions = [...iterateQuestions(tpl.schema)].map((x) => x.question);
  return { sections: tpl.schema.sections.length, questions: questions.length, critical: questions.filter((q) => q.isCritical).length };
}

export function TemplateCard({ template, actions }: { template: ChecklistTemplate; actions?: ReactNode }) {
  const { t } = useTranslation();
  const stats = templateStats(template);
  return (
    <article className="flex flex-col rounded-lg border border-line bg-surface animate-rise">
      <div className="flex items-start gap-3 border-b border-line px-4 py-3">
        <ClipboardList aria-hidden="true" className="mt-1 size-5 shrink-0 text-ink-muted" />
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-xl font-semibold uppercase leading-tight tracking-wide">{template.name}</h3>
          <p className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge tone={template.status === 'PUBLISHED' ? 'ok' : template.status === 'DRAFT' ? 'warn' : 'neutral'}>
              {t(`enums.templateStatus.${template.status}`)}
            </Badge>
            <Badge>{t('templates.version', { version: template.version })}</Badge>
            <Badge tone="info">{t(`enums.kind.${template.kind}`)}</Badge>
          </p>
        </div>
      </div>
      <div className="flex-1 px-4 py-3 text-sm">
        {template.description ? <p className="text-ink-muted">{template.description}</p> : null}
        <p className="mt-2">
          {t('templates.sections', { count: stats.sections })} · {t('templates.questions', { count: stats.questions })} ·{' '}
          <span className="font-semibold text-danger">{t('templates.critical', { count: stats.critical })}</span>
        </p>
        {template.vehicleTypes.length ? (
          <p className="mt-1 text-ink-muted">
            {t('templates.appliesTo')}: {template.vehicleTypes.map((v) => t(`enums.vehicleType.${v}`)).join(', ')}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3">{actions}</div> : null}
    </article>
  );
}
