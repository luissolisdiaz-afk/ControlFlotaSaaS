/** La pestaña e-RUT la habilita el Admin en Configuración (tenant.settings.erutEnabled). */
export function erutEnabledOf(settings: unknown): boolean {
  return (settings as { erutEnabled?: unknown } | null)?.erutEnabled === true;
}
