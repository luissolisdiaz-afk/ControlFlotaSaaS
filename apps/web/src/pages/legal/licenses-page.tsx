import { useTranslation } from 'react-i18next';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import licenses from '@/generated/licenses.json';
import { PublicLayout } from './legal-layout';

interface Pkg {
  name: string;
  version: string;
  license: string;
  repository: string | null;
}

/** Avisos de licencias de código abierto (cumplimiento de atribución MIT/BSD/Apache/OFL). */
export function LicensesPage() {
  const { t } = useTranslation();
  const pkgs = licenses as Pkg[];
  return (
    <PublicLayout>
      <h1 className="font-display text-4xl font-bold uppercase tracking-wide">{t('legal.licensesTitle')}</h1>
      <p className="mt-2 max-w-prose text-ink-muted">{t('legal.licensesIntro')}</p>

      <section aria-labelledby="fonts-title" className="mt-8">
        <h2 id="fonts-title" className="font-display text-2xl font-semibold uppercase">{t('legal.fontsTitle')}</h2>
        <p className="mt-1 max-w-prose">{t('legal.fontsBody')}</p>
      </section>
      <section aria-labelledby="images-title" className="mt-6">
        <h2 id="images-title" className="font-display text-2xl font-semibold uppercase">{t('legal.imagesTitle')}</h2>
        <p className="mt-1 max-w-prose">{t('legal.imagesBody')}</p>
      </section>

      <section aria-labelledby="packages-title" className="mt-8">
        <h2 id="packages-title" className="font-display text-2xl font-semibold uppercase">
          npm · {t('legal.totalPackages', { count: pkgs.length })}
        </h2>
        <Table label={t('legal.licensesTitle')} className="mt-3 rounded-lg border border-line bg-surface">
          <thead>
            <tr>
              <Th>{t('legal.package')}</Th>
              <Th>{t('legal.version_col')}</Th>
              <Th>{t('legal.license')}</Th>
            </tr>
          </thead>
          <tbody>
            {pkgs.map((p) => (
              <Tr key={`${p.name}@${p.version}`}>
                <Td>{p.repository?.startsWith('https://') ? <a href={p.repository} rel="noopener noreferrer">{p.name}</a> : p.name}</Td>
                <Td className="font-mono">{p.version}</Td>
                <Td>{p.license}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </section>
    </PublicLayout>
  );
}
