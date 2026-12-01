/**
 * Registra en `legal_documents` las versiones vigentes de los textos de docs/legal y
 * la aceptación de los usuarios demo. El hash SHA-256 se calcula del archivo
 * Markdown, así la base de datos prueba qué texto exacto se aceptó.
 *
 * `legal_documents` es inmutable (trigger): si cambias el texto de un documento debes
 * subir su `version` aquí; el seed falla si el hash guardado no coincide.
 *
 * Los textos usan marcadores {{CLAVE}} (razón social, RUT, domicilio, correos) que se
 * completan con docs/legal/datos-empresa.json. El hash se calcula del texto ya completado,
 * así que cambiar un dato de la empresa también exige publicar una versión nueva.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LegalAcceptanceMethod, LegalDocumentType, Prisma, PrismaClient } from '@prisma/client';
import { SEED_IDS } from './ids';

const LEGAL_DIR = join(__dirname, '..', '..', '..', '..', 'docs', 'legal');
/**
 * Cada fila es una versión publicada. Al cambiar un texto, el archivo anterior se copia a
 * docs/legal/versiones/<archivo>.<versión>.md (su hash no puede cambiar) y se agrega una
 * fila nueva con id propio; la API toma como vigente la de `effectiveAt` más reciente.
 */
/**
 * `effectiveAt` ordena las versiones en la base (la vigente es la más reciente). Las V1
 * se publicaron en el sistema el 2026-12-01, después de los borradores 2026-11-27; la
 * fecha "Vigente desde" que muestra el texto es la del texto aprobado (2026-11-25).
 */
const TERMS = { type: LegalDocumentType.TERMS_OF_SERVICE, title: 'Términos y Condiciones', url: '/legal/terminos' } as const;
const PRIVACY = { type: LegalDocumentType.PRIVACY_POLICY, title: 'Política de Privacidad', url: '/legal/privacidad' } as const;
const COOKIES = { type: LegalDocumentType.COOKIE_POLICY, title: 'Política de Cookies', url: '/legal/cookies' } as const;
const DOCUMENTS = [
  { ...TERMS, id: SEED_IDS.legal.terms, version: '2026-11-25', effectiveAt: '2026-11-25', file: 'versiones/terminos-y-condiciones.2026-11-25.md' },
  { ...TERMS, id: SEED_IDS.legal.termsV2, version: '2026-11-27', effectiveAt: '2026-11-27', file: 'versiones/terminos-y-condiciones.2026-11-27.md' },
  { ...TERMS, id: SEED_IDS.legal.termsV1, version: 'V1', effectiveAt: '2026-12-01', file: 'terminos-y-condiciones.md' },
  { ...PRIVACY, id: SEED_IDS.legal.privacy, version: '2026-11-25', effectiveAt: '2026-11-25', file: 'versiones/politica-de-privacidad.2026-11-25.md' },
  { ...PRIVACY, id: SEED_IDS.legal.privacyV2, version: '2026-11-27', effectiveAt: '2026-11-27', file: 'versiones/politica-de-privacidad.2026-11-27.md' },
  { ...PRIVACY, id: SEED_IDS.legal.privacyV1, version: 'V1', effectiveAt: '2026-12-01', file: 'politica-de-privacidad.md' },
  { ...COOKIES, id: SEED_IDS.legal.cookies, version: '2026-11-25', effectiveAt: '2026-11-25', file: 'versiones/politica-de-cookies.2026-11-25.md' },
  { ...COOKIES, id: SEED_IDS.legal.cookiesV1, version: 'V1', effectiveAt: '2026-12-01', file: 'politica-de-cookies.md' },
] as const;

/** Datos de la empresa para los marcadores {{CLAVE}} de los textos legales. */
function companyData(): Record<string, string> {
  return JSON.parse(readFileSync(join(LEGAL_DIR, 'datos-empresa.json'), 'utf8')) as Record<string, string>;
}

/** Texto legal tal como se publica: con los marcadores {{CLAVE}} completados. */
export function legalText(file: string): string {
  const data = companyData();
  return readFileSync(join(LEGAL_DIR, file), 'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => {
    const value = data[key];
    if (typeof value !== 'string') throw new Error(`docs/legal/datos-empresa.json no tiene ${key} (usado en ${file})`);
    return value;
  });
}

export function sha256OfLegalFile(file: string): string {
  return createHash('sha256').update(legalText(file), 'utf8').digest('hex');
}

/** Publica los textos legales vigentes (sin usuarios): lo usa también la instalación en producción. */
export async function seedLegalDocuments(prisma: PrismaClient): Promise<void> {
  const rows: Prisma.LegalDocumentCreateManyInput[] = DOCUMENTS.map((d) => ({
    id: d.id,
    type: d.type,
    version: d.version,
    locale: 'es',
    title: d.title,
    url: `${d.url}/${d.version}`,
    contentSha256: sha256OfLegalFile(d.file),
    requiresReacceptance: d.type !== LegalDocumentType.COOKIE_POLICY,
    effectiveAt: new Date(`${d.effectiveAt}T00:00:00Z`),
  }));
  // createMany + skipDuplicates: nunca hace UPDATE (la tabla es inmutable).
  await prisma.legalDocument.createMany({ data: rows, skipDuplicates: true });

  const stored = await prisma.legalDocument.findMany({ where: { id: { in: rows.map((r) => r.id!) } } });
  for (const row of rows) {
    const current = stored.find((s) => s.id === row.id);
    if (current && current.contentSha256 !== row.contentSha256) {
      throw new Error(
        `El texto de ${row.url} cambió pero su versión sigue siendo ${row.version}. ` +
          'Publica una versión nueva en prisma/seed/legal.ts (legal_documents es inmutable).',
      );
    }
  }

}

/** Textos legales y la aceptación de los usuarios demo. */
export async function seedLegal(prisma: PrismaClient): Promise<void> {
  await seedLegalDocuments(prisma);
  // Los usuarios demo del tenant aceptan todas las versiones de Términos y Privacidad
  // (las cookies se consienten por visitante, no por usuario).
  const { admin, subadmin, worker1, worker2 } = SEED_IDS.users;
  const tenantUsers = [admin, subadmin, worker1, worker2];
  const acceptances: Prisma.LegalAcceptanceCreateManyInput[] = [];
  const acceptedDocs = DOCUMENTS.filter((d) => d.type !== LegalDocumentType.COOKIE_POLICY);
  for (const { id: documentId, effectiveAt } of acceptedDocs) {
    const acceptedAt = new Date(`${effectiveAt}T00:00:00Z`);
    acceptances.push({
      userId: SEED_IDS.users.superadmin,
      tenantId: null,
      documentId,
      method: LegalAcceptanceMethod.SIGNUP_CHECKBOX,
      acceptedAt,
      userAgent: 'seed',
    });
    for (const userId of tenantUsers) {
      acceptances.push({
        userId,
        tenantId: SEED_IDS.tenant,
        documentId,
        method: userId === admin ? LegalAcceptanceMethod.ADMIN_ON_BEHALF_OF_TENANT : LegalAcceptanceMethod.SIGNUP_CHECKBOX,
        acceptedAt,
        userAgent: 'seed',
      });
    }
  }
  await prisma.legalAcceptance.createMany({ data: acceptances, skipDuplicates: true });
}
