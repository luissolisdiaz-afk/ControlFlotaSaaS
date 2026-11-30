/**
 * API de reportes para Power BI / Excel (OData v4). Contrato de
 * apps/api/src/reporting/reporting.controller.ts.
 */
import type { ISODate, UUID } from './types';

export interface ReportingColumn {
  name: string;
  type: string;
  description: string;
}

export interface ReportingDataset {
  name: string;
  title: string;
  description: string;
  /** Columna de fecha recomendada para la actualización incremental. */
  incrementalColumn: string;
  columns: ReportingColumn[];
}

export interface ApiKey {
  id: UUID;
  name: string;
  /** Usuario en Power BI (autenticación Básica). */
  keyId: string;
  /** Vacío = todas las tablas. */
  datasets: string[];
  createdAt: ISODate;
  createdByName: string | null;
  expiresAt: ISODate | null;
  lastUsedAt: ISODate | null;
  revokedAt: ISODate | null;
}

export interface ReportingOverview {
  /** El plan de la empresa incluye la función "powerbi". */
  enabled: boolean;
  feature: string;
  odataUrl: string;
  maxActiveKeys: number;
  /** Claves de supervisor: solo leen los datos de su alcance. */
  scoped?: boolean;
  datasets: ReportingDataset[];
  keys: ApiKey[];
}

export interface ApiKeyInput {
  name: string;
  datasets: string[];
  expiresAt: ISODate | null;
}

/** La contraseña (`secret`) solo llega en esta respuesta. */
export interface CreatedApiKey {
  key: ApiKey;
  secret: string;
  token: string;
}
