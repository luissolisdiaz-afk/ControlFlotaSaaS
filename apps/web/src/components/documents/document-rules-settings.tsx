import { DOCUMENT_RULE_PRESETS, documentRulesOf, INSPECTION_REGIMES, VEHICLE_TYPES, type DocumentRulePreset, type DocumentRules, type EmissionsRegime, type InspectionRegime } from '@documents/prt-rules';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { useErrorMessage } from '@/hooks/use-error-message';
import { api, type Tenant } from '@/lib/api';

/**
 * Configuración de la empresa para la revisión técnica y la de gases: periodicidad por tipo
 * de vehículo (DS 156/1990 MTT, art. 7) y desde cuándo el conductor puede subir la renovación.
 */
export function DocumentRulesSettings({ tenant, onSaved }: { tenant: Tenant; onSaved: (t: Tenant) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [rules, setRules] = useState<DocumentRules>(() => documentRulesOf(tenant.settings));
  const [busy, setBusy] = useState(false);

  useEffect(() => setRules(documentRulesOf(tenant.settings)), [tenant]);

  const preset = (p: DocumentRulePreset) => setRules((r) => ({ ...r, technicalByType: { ...DOCUMENT_RULE_PRESETS[p].technicalByType }, emissionsByType: { ...DOCUMENT_RULE_PRESETS[p].emissionsByType } }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved(await api.updateTenantSettings({ documentRules: rules }));
      toast(t('common.saved'));
    } catch (err) {
      toast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="grid max-w-4xl gap-6">
      <p className="text-ink-muted">{t('documents.settings.intro')}</p>
      <Callout tone="info">{t('documents.settings.law')}</Callout>
      <Field label={t('documents.settings.window')} hint={t('documents.settings.windowHelp')}>
        {(p) => (
          <div className="flex items-center gap-2">
            <Input {...p} type="number" min={1} max={120} className="max-w-28 tabular" value={rules.renewalWindowDays} onChange={(e) => setRules((r) => ({ ...r, renewalWindowDays: Math.max(1, Math.min(120, Number(e.target.value) || 1)) }))} />
            <span className="text-sm text-ink-muted">{t('documents.settings.days')}</span>
          </div>
        )}
      </Field>
      <div>
        <p className="mb-2 font-semibold">{t('documents.settings.presets')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => preset('CHILE_REGIONS')}>{t('documents.settings.presetRegions')}</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => preset('CHILE_RM_COMPANY')}>{t('documents.settings.presetRm')}</Button>
        </div>
      </div>
      <Table label={t('documents.settings.tableLabel')} className="rounded-lg border border-line bg-surface">
        <thead>
          <tr>
            <Th>{t('fleet.type')}</Th>
            <Th>{t('enums.docType.TECHNICAL_INSPECTION')}</Th>
            <Th>{t('enums.docType.EMISSIONS')}</Th>
          </tr>
        </thead>
        <tbody>
          {VEHICLE_TYPES.map((vt) => (
            <Tr key={vt}>
              <Td>{t(`enums.vehicleType.${vt}`)}</Td>
              <Td>
                <Select aria-label={`${t('enums.docType.TECHNICAL_INSPECTION')}: ${t(`enums.vehicleType.${vt}`)}`} value={rules.technicalByType[vt]} onChange={(e) => setRules((r) => ({ ...r, technicalByType: { ...r.technicalByType, [vt]: e.target.value as InspectionRegime } }))}>
                  {INSPECTION_REGIMES.map((x) => <option key={x} value={x}>{t(`documents.regime.${x}`)}</option>)}
                </Select>
              </Td>
              <Td>
                <Select aria-label={`${t('enums.docType.EMISSIONS')}: ${t(`enums.vehicleType.${vt}`)}`} value={rules.emissionsByType[vt]} onChange={(e) => setRules((r) => ({ ...r, emissionsByType: { ...r.emissionsByType, [vt]: e.target.value as EmissionsRegime } }))}>
                  <option value="SAME_AS_TECHNICAL">{t('documents.regime.SAME_AS_TECHNICAL')}</option>
                  {INSPECTION_REGIMES.map((x) => <option key={x} value={x}>{t(`documents.regime.${x}`)}</option>)}
                </Select>
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <p className="text-sm text-ink-muted">{t('documents.settings.perVehicle')}</p>
      <div>
        <Button type="submit" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button>
      </div>
    </form>
  );
}
