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
const VERSION = '2026-11-25';
const EFFECTIVE_AT = new Date('2026-11-25T00:00:00Z');

const DOCUMENTS = [
  { id: SEED_IDS.legal.terms, type: LegalDocumentType.TERMS_OF_SERVICE, file: 'terminos-y-condiciones.md', title: 'Términos y Condiciones', url: '/legal/terminos' },
  { id: SEED_IDS.legal.privacy, type: LegalDocumentType.PRIVACY_POLICY, file: 'politica-de-privacidad.md', title: 'Política de Privacidad', url: '/legal/privacidad' },
  { id: SEED_IDS.legal.cookies, type: LegalDocumentType.COOKIE_POLICY, file: 'politica-de-cookies.md', title: 'Política de Cookies', url: '/legal/cookies' },
] as const;

export function sha256OfLegalFile(file: string): string {
  return createHash('sha256').update(readFileSync(join(LEGAL_DIR, file))).digest('hex');
}

export async function seedLegal(prisma: PrismaClient): Promise<void> {
  const rows: Prisma.LegalDocumentCreateManyInput[] = DOCUMENTS.map((d) => ({
    id: d.id,
    type: d.type,
    version: VERSION,
    locale: 'es',
    title: d.title,
    url: `${d.url}/${VERSION}`,
    contentSha256: sha256OfLegalFile(d.file),
    requiresReacceptance: d.type !== LegalDocumentType.COOKIE_POLICY,
    effectiveAt: EFFECTIVE_AT,
  }));
  // createMany + skipDuplicates: nunca hace UPDATE (la tabla es inmutable).
  await prisma.legalDocument.createMany({ data: rows, skipDuplicates: true });

  const stored = await prisma.legalDocument.findMany({ where: { id: { in: rows.map((r) => r.id!) } } });
  for (const row of rows) {
    const current = stored.find((s) => s.id === row.id);
    if (current && current.contentSha256 !== row.contentSha256) {
      throw new Error(
        `El texto de ${row.url} cambió pero su versión sigue siendo ${VERSION}. ` +
          'Publica una versión nueva en prisma/seed/legal.ts (legal_documents es inmutable).',
      );
    }
  }

  // Los usuarios demo del tenant aceptan Términos y Privacidad (las cookies se
  // consienten por visitante, no por usuario).
  const { admin, subadmin, worker1, worker2 } = SEED_IDS.users;
  const tenantUsers = [admin, subadmin, worker1, worker2];
  const acceptances: Prisma.LegalAcceptanceCreateManyInput[] = [];
  for (const documentId of [SEED_IDS.legal.terms, SEED_IDS.legal.privacy]) {
    acceptances.push({
      userId: SEED_IDS.users.superadmin,
      tenantId: null,
      documentId,
      method: LegalAcceptanceMethod.SIGNUP_CHECKBOX,
      acceptedAt: EFFECTIVE_AT,
      userAgent: 'seed',
    });
    for (const userId of tenantUsers) {
      acceptances.push({
        userId,
        tenantId: SEED_IDS.tenant,
        documentId,
        method: userId === admin ? LegalAcceptanceMethod.ADMIN_ON_BEHALF_OF_TENANT : LegalAcceptanceMethod.SIGNUP_CHECKBOX,
        acceptedAt: EFFECTIVE_AT,
        userAgent: 'seed',
      });
    }
  }
  await prisma.legalAcceptance.createMany({ data: acceptances, skipDuplicates: true });
}
