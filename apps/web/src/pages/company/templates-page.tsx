import { Copy, Eye, Pencil, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '@/auth/auth-context';
import { TemplateCard } from '@/components/templates/template-card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, type ChecklistTemplate } from '@/lib/api';

/**
 * Lista de plantillas. `scope="global"` (Superadmin) gestiona las predefinidas;
 * `scope="tenant"` (empresa) muestra las predefinidas para clonar y las propias para editar.
 */
export function TemplatesPage({ scope }: { scope: 'global' | 'tenant' }) {
  const { t } = useTranslation();
  const { session, can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const base = scope === 'global' ? '/platform/templates' : '/company/templates';
  const own = useResource(() => api.listTemplates(scope), [scope]);
  const globals = useResource(() => (scope === 'tenant' ? api.listTemplates('global') : Promise.resolve([])), [scope]);
  const [archiveTarget, setArchiveTarget] = useState<ChecklistTemplate | null>(null);
  const canWrite = scope === 'global' || can('templates.write');
  const canArchive = scope === 'global' || session?.user.role === 'ADMIN';

  const run = async (fn: () => Promise<ChecklistTemplate>, message: (tpl: ChecklistTemplate) => string, open = false) => {
    try {
      const tpl = await fn();
      toast(message(tpl));
      if (open) navigate(`${base}/${tpl.id}`);
      else void own.reload();
    } catch (err) {
      toast(errorMessage(err), 'danger');
    }
  };

  return (
    <>
      <PageHeader
        title={scope === 'global' ? t('superadmin.templatesTitle') : t('templates.title')}
        subtitle={scope === 'global' ? t('superadmin.templatesSubtitle') : t('templates.subtitle')}
        actions={
          canWrite ? (
            <Link to={`${base}/new`} className={buttonVariants()}>
              <Plus aria-hidden="true" />
              {t('templates.newTemplate')}
            </Link>
          ) : null
        }
      />

      {scope === 'tenant' ? (
        <section aria-labelledby="predefined-title" className="mb-10">
          <h2 id="predefined-title" className="font-display text-2xl font-semibold uppercase tracking-wider">
            {t('templates.predefined')}
          </h2>
          <p className="mb-4 text-ink-muted">{t('templates.predefinedHelp')}</p>
          {globals.loading && !globals.data ? <Spinner /> : null}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {globals.data
              ?.filter((g) => g.status === 'PUBLISHED')
              .map((g) => (
                <TemplateCard
                  key={g.id}
                  template={g}
                  actions={
                    <>
                      <Link to={`${base}/${g.id}`} className={buttonVariants({ variant: 'outline', size: 'sm' })} aria-label={`${t('builder.preview')}: ${g.name}`}>
                        <Eye aria-hidden="true" />
                        {t('builder.preview')}
                      </Link>
                      {canWrite ? (
                        <Button size="sm" variant="outline" onClick={() => void run(() => api.cloneTemplate(g.id), () => t('templates.cloned'), true)} aria-label={`${t('templates.clone')}: ${g.name}`}>
                          <Copy aria-hidden="true" />
                          {t('templates.clone')}
                        </Button>
                      ) : null}
                    </>
                  }
                />
              ))}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="own-title">
        {scope === 'tenant' ? (
          <h2 id="own-title" className="mb-4 font-display text-2xl font-semibold uppercase tracking-wider">
            {t('templates.own')}
          </h2>
        ) : (
          <h2 id="own-title" className="sr-only">{t('superadmin.templatesTitle')}</h2>
        )}
        {own.loading && !own.data ? <Spinner /> : null}
        {own.data && own.data.length === 0 ? <EmptyState>{t('templates.empty')}</EmptyState> : null}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {own.data?.map((tpl) => (
            <TemplateCard
              key={tpl.id}
              template={tpl}
              actions={
                <>
                  <Link to={`${base}/${tpl.id}`} className={buttonVariants({ variant: 'outline', size: 'sm' })} aria-label={`${canWrite ? t('common.edit') : t('builder.preview')}: ${tpl.name}`}>
                    {canWrite ? <Pencil aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    {canWrite ? t('common.edit') : t('builder.preview')}
                  </Link>
                  {canWrite && tpl.status === 'DRAFT' ? (
                    <Button size="sm" onClick={() => void run(() => api.publishTemplate(tpl.id), (p) => t('templates.published', { version: p.version }))} aria-label={`${t('templates.publish')}: ${tpl.name}`}>
                      <Send aria-hidden="true" />
                      {t('templates.publish')}
                    </Button>
                  ) : null}
                  {canWrite ? (
                    <Button size="sm" variant="ghost" onClick={() => void run(() => api.cloneTemplate(tpl.id), () => t('templates.cloned'), true)} aria-label={`${t('templates.clone')}: ${tpl.name}`}>
                      <Copy aria-hidden="true" />
                      {t('templates.clone')}
                    </Button>
                  ) : null}
                  {canArchive ? (
                    <Button size="sm" variant="ghost" className="text-danger" onClick={() => setArchiveTarget(tpl)} aria-label={`${t('templates.archive')}: ${tpl.name}`}>
                      {t('templates.archive')}
                    </Button>
                  ) : null}
                </>
              }
            />
          ))}
        </div>
      </section>

      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(o) => !o && setArchiveTarget(null)}
        title={t('templates.archiveTitle', { name: archiveTarget?.name ?? '' })}
        description={t('templates.archiveBody')}
        confirmLabel={t('templates.archive')}
        destructive
        onConfirm={() => {
          const target = archiveTarget;
          setArchiveTarget(null);
          if (target) void run(() => api.archiveTemplate(target.id), () => t('common.saved'));
        }}
      />
    </>
  );
}
