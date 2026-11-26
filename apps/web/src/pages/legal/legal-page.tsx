import { marked } from 'marked';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { Callout } from '@/components/ui/callout';
import legalDocs from '@/generated/legal-docs.json';
import { NotFoundPage } from '@/pages/not-found-page';
import { PublicLayout } from './legal-layout';

interface LegalDoc {
  file: string;
  version: string | null;
  markdown: string;
}
const DOCS = legalDocs as Record<string, LegalDoc>;
const KNOWN = ['terminos', 'privacidad', 'cookies', 'sla'];
const TITLE_KEY = { terminos: 'layout.terms', privacidad: 'layout.privacy', cookies: 'layout.cookies', sla: 'layout.sla' } as const;

/**
 * /legal/:doc y /legal/:doc/:version. El texto viene de docs/legal (repositorio, contenido
 * confiable revisado en PR). Hoy se publica en español; las traducciones se agregarán como
 * archivos docs/legal/<doc>.<locale>.md cuando estén revisadas legalmente.
 */
export function LegalPage() {
  const { t } = useTranslation();
  const { doc = '', version } = useParams();
  const entry = DOCS[doc];
  const html = useMemo(() => (entry ? (marked.parse(entry.markdown, { async: false }) as string) : ''), [entry]);

  if (!KNOWN.includes(doc)) return <NotFoundPage />;
  return (
    <PublicLayout>
      {!entry || (version && entry.version && version !== entry.version) ? (
        <h1 className="mb-4 font-display text-3xl font-bold uppercase">{t(TITLE_KEY[doc as keyof typeof TITLE_KEY])}</h1>
      ) : null}
      {!entry ? (
        <Callout tone="warn">{t('legal.missing')}</Callout>
      ) : version && entry.version && version !== entry.version ? (
        <Callout tone="info">
          {t('legal.missing')} <Link to={`/legal/${doc}`}>{t('legal.version', { version: entry.version })}</Link>
        </Callout>
      ) : (
        <article lang="es" className="prose-legal" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </PublicLayout>
  );
}
