/**
 * Funciones Pro. El plan define cuáles vienen por defecto (`plans.features`) y el dueño de la
 * plataforma puede activar o desactivar cada una por empresa (`tenants.feature_overrides`),
 * sin importar el plan: por ejemplo, para cobrarlas aparte o si el cliente no quiere alguna.
 */
export const PRO_FEATURES = [
  /** Rendición de gastos con aprobación y pestaña e-RUT. */
  'expenses',
  /** Conexión con Power BI / Excel (feed OData). */
  'powerbi',
  /** Integración con servidores GPS (Traccar, Wialon…) y avisos de movimiento. */
  'gps',
  /** Evaluación de conductores 1-100 (usa los datos del GPS). */
  'driver_scoring',
  /** Checklists preoperacionales, plantillas y rutas. */
  'checklists',
  /** Mantenciones de vehículos. */
  'maintenance',
  /** Documentos de vehículos con vencimiento y renovación de revisión técnica. */
  'documents',
] as const;
export type ProFeature = (typeof PRO_FEATURES)[number];

/**
 * Módulos base: vienen activos aunque el plan no los nombre (así las empresas existentes no
 * pierden nada), y el dueño puede apagarlos por empresa, por ejemplo para clientes de Roadsafe
 * que solo contratan algunos módulos.
 */
export const DEFAULT_ON_FEATURES: readonly ProFeature[] = ['checklists', 'maintenance', 'documents'];

/** ¿El plan trae la función? (los módulos base siempre, salvo excepción). */
export function planIncludes(planFeatures: readonly string[] | null | undefined, f: ProFeature): boolean {
  return DEFAULT_ON_FEATURES.includes(f) || (planFeatures ?? []).includes(f);
}

export type FeatureOverrides = Partial<Record<ProFeature, boolean>>;

const isFeature = (v: unknown): v is ProFeature => (PRO_FEATURES as readonly unknown[]).includes(v);

/** Lee las excepciones guardadas (JSON) quedándose solo con funciones conocidas. */
export function featureOverridesOf(raw: unknown): FeatureOverrides {
  const out: FeatureOverrides = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) if (isFeature(k) && typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** Funciones efectivas de una empresa: las del plan más/menos las excepciones del dueño. */
export function effectiveFeatures(planFeatures: readonly string[] | null | undefined, overrides: unknown): ProFeature[] {
  const o = featureOverridesOf(overrides);
  return PRO_FEATURES.filter((f) => o[f] ?? planIncludes(planFeatures, f));
}

/** Guarda solo lo que difiere del plan, para que cambiar de plan siga aplicando sus valores. */
export function normalizeOverrides(planFeatures: readonly string[], wanted: FeatureOverrides): FeatureOverrides {
  const out: FeatureOverrides = {};
  for (const f of PRO_FEATURES) {
    const v = wanted[f];
    if (typeof v === 'boolean' && v !== planIncludes(planFeatures, f)) out[f] = v;
  }
  return out;
}

/** Mensaje en español cuando la empresa no tiene la función. */
export const FEATURE_LABEL: Record<ProFeature, string> = {
  expenses: 'la rendición de gastos y el e-RUT',
  powerbi: 'la conexión con Power BI',
  gps: 'la integración GPS',
  driver_scoring: 'la evaluación de conductores',
  checklists: 'los checklists y rutas',
  maintenance: 'las mantenciones',
  documents: 'los documentos de vehículos',
};
