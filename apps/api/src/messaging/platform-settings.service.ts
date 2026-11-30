import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { assertPublicUrl } from '../common/safe-url';
import { decryptSecret, encryptSecret } from '../gps/credentials';
import { PrismaService } from '../prisma/prisma.service';

/** Seguridad de la conexión SMTP: TLS directo (465), STARTTLS (587) o sin cifrar (solo redes internas). */
export type SmtpSecurity = 'TLS' | 'STARTTLS' | 'NONE';

export interface SmtpConfig {
  enabled: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string | null;
  password: string | null;
  fromEmail: string;
  fromName: string;
  replyTo: string | null;
}

export interface WhatsappConfig {
  enabled: boolean;
  /** URL del servidor Evolution API, p. ej. https://evo.midominio.cl */
  baseUrl: string;
  /** Nombre de la instancia (el número "Control Flota" conectado en Evolution). */
  instance: string;
  apiKey: string | null;
}

type Stored<T, S extends keyof T> = Omit<T, S> & { [K in S as `${string & K}Enc`]: string | null };
type StoredSmtp = Stored<SmtpConfig, 'password'>;
type StoredWhatsapp = Stored<WhatsappConfig, 'apiKey'>;
type SettingKey = 'smtp' | 'whatsapp' | 'branding';

const CACHE_MS = 30_000;

/** Marca blanca: nombre con que se presenta la plataforma (login, menú, correos). */
export interface BrandingConfig {
  name: string;
}
export const DEFAULT_BRANDING: BrandingConfig = { name: 'ControlFlota' };

/**
 * Configuración de la plataforma que edita el SUPERADMIN desde su panel: servidor SMTP para
 * los correos y WhatsApp (Evolution API, número central) para las alertas críticas.
 * Los secretos se guardan cifrados y nunca se devuelven: la API solo informa `hasPassword`.
 */
@Injectable()
export class PlatformSettingsService {
  private cache = new Map<string, { at: number; value: unknown }>();

  constructor(private readonly prisma: PrismaService) {}

  // --- SMTP ---------------------------------------------------------------------------------
  async smtp(): Promise<SmtpConfig | null> {
    const s = await this.load<StoredSmtp>('smtp');
    if (!s) return null;
    const { passwordEnc, ...rest } = s;
    return { ...rest, password: passwordEnc ? decryptSecret(passwordEnc) : null };
  }

  async smtpPublic() {
    const s = await this.load<StoredSmtp>('smtp');
    if (!s) return null;
    const { passwordEnc, ...rest } = s;
    return { ...rest, hasPassword: Boolean(passwordEnc) };
  }

  /** `password`: undefined conserva la actual, null la borra. */
  async saveSmtp(input: Omit<SmtpConfig, 'password'> & { password?: string | null }, userId: string) {
    const current = await this.load<StoredSmtp>('smtp');
    const { password, ...rest } = input;
    const passwordEnc = password === undefined ? (current?.passwordEnc ?? null) : password ? encryptSecret(password) : null;
    await this.store('smtp', { ...rest, passwordEnc }, userId);
    return this.smtpPublic();
  }

  // --- WhatsApp -----------------------------------------------------------------------------
  async whatsapp(): Promise<WhatsappConfig | null> {
    const s = await this.load<StoredWhatsapp>('whatsapp');
    if (!s) return null;
    const { apiKeyEnc, ...rest } = s;
    return { ...rest, apiKey: apiKeyEnc ? decryptSecret(apiKeyEnc) : null };
  }

  async whatsappPublic() {
    const s = await this.load<StoredWhatsapp>('whatsapp');
    if (!s) return null;
    const { apiKeyEnc, ...rest } = s;
    return { ...rest, hasApiKey: Boolean(apiKeyEnc) };
  }

  async saveWhatsapp(input: Omit<WhatsappConfig, 'apiKey'> & { apiKey?: string | null }, userId: string) {
    await assertPublicUrl(input.baseUrl);
    const current = await this.load<StoredWhatsapp>('whatsapp');
    const { apiKey, ...rest } = input;
    const apiKeyEnc = apiKey === undefined ? (current?.apiKeyEnc ?? null) : apiKey ? encryptSecret(apiKey) : null;
    await this.store('whatsapp', { ...rest, baseUrl: rest.baseUrl.replace(/\/+$/, ''), apiKeyEnc }, userId);
    return this.whatsappPublic();
  }

  // --- Marca --------------------------------------------------------------------------------
  async branding(): Promise<BrandingConfig> {
    return { ...DEFAULT_BRANDING, ...((await this.load<Partial<BrandingConfig>>('branding')) ?? {}) };
  }

  async saveBranding(input: BrandingConfig, userId: string | null) {
    await this.store('branding', input, userId);
    return this.branding();
  }

  // --- Persistencia -------------------------------------------------------------------------
  private async load<T>(key: SettingKey): Promise<T | null> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T | null;
    const row = await this.prisma.platformSetting.findUnique({ where: { key } });
    const value = (row?.value ?? null) as T | null;
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private async store(key: SettingKey, value: object, userId: string | null) {
    const json = value as Prisma.InputJsonValue;
    await this.prisma.platformSetting.upsert({ where: { key }, create: { key, value: json, updatedById: userId }, update: { value: json, updatedById: userId } });
    this.cache.delete(key);
  }
}
