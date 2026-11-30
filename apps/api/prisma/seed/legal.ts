/**
 * Registra en `legal_documents` las versiones vigentes de los textos de docs/legal y
 * la aceptación de los usuarios demo. El hash SHA-256 se calcula del archivo
 * Markdown, así la base de datos prueba qué texto exacto se aceptó.
 *
 * `legal_documents` es inmutable (trigger): si cambias el texto de un documento debes
 * subir su `version` aquí; el seed falla si el hash guardado no coincide.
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
const DOCUMENTS = [
  { id: SEED_IDS.legal.terms, type: LegalDocumentType.TERMS_OF_SERVICE, version: '2026-11-25', file: 'versiones/terminos-y-condiciones.2026-11-25.md', title: 'Términos y Condiciones', url: '/legal/terminos' },
  { id: SEED_IDS.legal.termsV2, type: LegalDocumentType.TERMS_OF_SERVICE, version: '2026-11-27', file: 'terminos-y-condiciones.md', title: 'Términos y Condiciones', url: '/legal/terminos' },
  { id: SEED_IDS.legal.privacy, type: LegalDocumentType.PRIVACY_POLICY, version: '2026-11-25', file: 'versiones/politica-de-privacidad.2026-11-25.md', title: 'Política de Privacidad', url: '/legal/privacidad' },
  { id: SEED_IDS.legal.privacyV2, type: LegalDocumentType.PRIVACY_POLICY, version: '2026-11-27', file: 'politica-de-privacidad.md', title: 'Política de Privacidad', url: '/legal/privacidad' },
  { id: SEED_IDS.legal.cookies, type: LegalDocumentType.COOKIE_POLICY, version: '2026-11-25', file: 'politica-de-cookies.md', title: 'Política de Cookies', url: '/legal/cookies' },
] as const;

export function sha256OfLegalFile(file: string): string {
  return createHash('sha256').update(readFileSync(join(LEGAL_DIR, file))).digest('hex');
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
    effectiveAt: new Date(`${d.version}T00:00:00Z`),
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
  for (const { id: documentId, version } of acceptedDocs) {
    const acceptedAt = new Date(`${version}T00:00:00Z`);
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
