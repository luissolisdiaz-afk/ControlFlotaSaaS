import { Injectable } from '@nestjs/common';
import { EmailCategory, EmailPreferenceSource, LegalAcceptanceMethod, LegalDocumentType, UserRole } from '@prisma/client';
import { ApiError, forbidden, unprocessable } from '../common/api-error';
import { truncateIp } from '../common/request-meta';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { EMAIL_CATEGORIES, verifyUnsubscribeToken } from './unsubscribe-token';

export interface LegalDocumentRef {
  type: LegalDocumentType;
  version: string;
}

export interface ClientMeta {
  ip: string | null;
  userAgent: string | null;
}

export type EmailPreferences = Record<EmailCategory, boolean>;

/** Cache corto de los documentos vigentes: cambian solo al publicar una versión nueva. */
const CURRENT_TTL_MS = 60_000;

@Injectable()
export class LegalService {
  private current: { at: number; docs: { id: string; type: LegalDocumentType; version: string; requiresReacceptance: boolean }[] } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Última versión vigente (effective_at <= ahora) de cada tipo de documento, en español. */
  private async currentDocuments() {
    if (this.current && Date.now() - this.current.at < CURRENT_TTL_MS) return this.current.docs;
    const rows = await this.prisma.legalDocument.findMany({
      where: { locale: 'es', effectiveAt: { lte: new Date() } },
      orderBy: [{ type: 'asc' }, { effectiveAt: 'desc' }],
      select: { id: true, type: true, version: true, requiresReacceptance: true },
    });
    const latest = new Map<LegalDocumentType, (typeof rows)[number]>();
    for (const row of rows) if (!latest.has(row.type)) latest.set(row.type, row);
    const docs = [...latest.values()];
    this.current = { at: Date.now(), docs };
    return docs;
  }

  /** Documentos que el usuario debe aceptar para usar la app (Términos y Privacidad). */
  async requiredDocuments(): Promise<LegalDocumentRef[]> {
    return (await this.currentDocuments()).filter((d) => d.requiresReacceptance).map(({ type, version }) => ({ type, version }));
  }

  async pendingFor(userId: string): Promise<LegalDocumentRef[]> {
    const required = (await this.currentDocuments()).filter((d) => d.requiresReacceptance);
    if (required.length === 0) return [];
    const accepted = await this.prisma.legalAcceptance.findMany({
      where: { userId, documentId: { in: required.map((d) => d.id) } },
      select: { documentId: true },
    });
    const ids = new Set(accepted.map((a) => a.documentId));
    return required.filter((d) => !ids.has(d.id)).map(({ type, version }) => ({ type, version }));
  }

  /** Registra quién aceptó qué versión, cuándo, desde qué IP y user agent (solo inserción). */
  async accept(
    user: { userId: string; role: UserRole; tenantId: string | null },
    refs: LegalDocumentRef[],
    method: LegalAcceptanceMethod,
    meta: ClientMeta,
  ) {
    if (method === LegalAcceptanceMethod.ADMIN_ON_BEHALF_OF_TENANT && user.role !== UserRole.ADMIN) throw forbidden();
    const docs = await this.prisma.legalDocument.findMany({
      where: { OR: refs.map((r) => ({ type: r.type, version: r.version, locale: 'es' as const })) },
    });
    if (docs.length !== refs.length) throw unprocessable('unknown_legal_document');

    await this.prisma.legalAcceptance.createMany({
      data: docs.map((d) => ({
        userId: user.userId,
        tenantId: user.tenantId,
        documentId: d.id,
        method,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      })),
      skipDuplicates: true, // aceptar dos veces la misma versión no duplica ni reescribe la prueba
    });
    return this.acceptancesOf(user.userId, docs.map((d) => d.id));
  }

  async acceptancesOf(userId: string, documentIds?: string[]) {
    const rows = await this.prisma.legalAcceptance.findMany({
      where: { userId, ...(documentIds ? { documentId: { in: documentIds } } : {}) },
      include: { document: { select: { type: true, version: true } } },
      orderBy: { acceptedAt: 'desc' },
    });
    return rows.map((r) => ({
      documentType: r.document.type,
      version: r.document.version,
      method: r.method,
      acceptedAt: r.acceptedAt.toISOString(),
    }));
  }

  async recordCookieConsent(
    input: { visitorId: string; policyVersion: string; analytics: boolean; marketing: boolean },
    userId: string | null,
    meta: ClientMeta,
  ): Promise<void> {
    await this.prisma.cookieConsent.create({
      data: {
        visitorId: input.visitorId,
        userId,
        policyVersion: input.policyVersion,
        analytics: input.analytics,
        marketing: input.marketing,
        ipTruncated: truncateIp(meta.ip),
        userAgent: meta.userAgent,
      },
    });
  }

  // --- Preferencias de correo (opt-in: sin fila = no suscrito) ---------------------------
  async emailPreferences(userId: string): Promise<EmailPreferences> {
    const rows = await this.prisma.emailPreference.findMany({ where: { userId } });
    const prefs = Object.fromEntries(EMAIL_CATEGORIES.map((c) => [c, false])) as EmailPreferences;
    for (const r of rows) prefs[r.category] = r.subscribed;
    return prefs;
  }

  async setEmailPreferences(userId: string, prefs: Partial<EmailPreferences>, source: EmailPreferenceSource): Promise<EmailPreferences> {
    const entries = Object.entries(prefs) as [EmailCategory, boolean][];
    await this.prisma.$transaction(
      entries.map(([category, subscribed]) =>
        this.prisma.emailPreference.upsert({
          where: { userId_category: { userId, category } },
          create: { userId, category, subscribed, source },
          update: { subscribed, source },
        }),
      ),
    );
    return this.emailPreferences(userId);
  }

  private unsubscribeSecrets(): string[] {
    const { UNSUBSCRIBE_TOKEN_SECRET, UNSUBSCRIBE_TOKEN_PREVIOUS_SECRETS } = env();
    return [UNSUBSCRIBE_TOKEN_SECRET, ...UNSUBSCRIBE_TOKEN_PREVIOUS_SECRETS.split(',').map((s) => s.trim()).filter((s) => s.length >= 32)];
  }

  /** Muestra a quién afecta el enlace de baja SIN dar de baja (los antivirus abren los enlaces). */
  async inspectUnsubscribe(token: string) {
    const parsed = verifyUnsubscribeToken(token, this.unsubscribeSecrets());
    if (!parsed) throw new ApiError('invalid_token', 400);
    const user = await this.prisma.user.findUnique({ where: { id: parsed.userId }, select: { email: true } });
    if (!user) throw new ApiError('invalid_token', 400);
    return { maskedEmail: maskEmail(user.email), category: parsed.category, userId: parsed.userId };
  }

  /** Baja idempotente: responde igual aunque ya estuviera dado de baja. */
  async unsubscribe(token: string, source: EmailPreferenceSource) {
    const info = await this.inspectUnsubscribe(token);
    await this.setEmailPreferences(info.userId, { [info.category]: false }, source);
    return { maskedEmail: info.maskedEmail, category: info.category };
  }
}

export function maskEmail(email: string): string {
  const [name = '', domain = ''] = email.split('@');
  return `${name.slice(0, 2)}•••@${domain}`;
}

