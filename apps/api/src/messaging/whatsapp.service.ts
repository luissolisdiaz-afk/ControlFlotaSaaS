import { Injectable, Logger } from '@nestjs/common';
import { assertPublicUrl } from '../common/safe-url';
import { PlatformSettingsService, type WhatsappConfig } from './platform-settings.service';

/** Número en formato internacional sin "+" ni espacios: "+56 9 1234 5678" → "56912345678". */
export function normalizeWhatsappNumber(value: string): string {
  return value.replace(/[^\d]/g, '');
}

export const WHATSAPP_NUMBER = /^\+?[1-9][\d\s-]{7,18}$/;

export class WhatsappError extends Error {}

/**
 * Envío de WhatsApp por Evolution API desde el número central "Control Flota" que configura
 * el SUPERADMIN. Se usa solo para alertas críticas (ver AlertNotifier).
 * API: POST {baseUrl}/message/sendText/{instance} con header `apikey` y `{ number, text }`.
 */
@Injectable()
export class WhatsappService {
  private readonly logger = new Logger('WhatsApp');

  constructor(private readonly settings: PlatformSettingsService) {}

  async isEnabled(): Promise<boolean> {
    const c = await this.settings.whatsapp().catch(() => null);
    return Boolean(c?.enabled && c.apiKey);
  }

  /** Envía a varios números; devuelve cuántos se entregaron. No lanza errores. */
  async sendToMany(numbers: string[], text: string): Promise<number> {
    const c = await this.settings.whatsapp().catch(() => null);
    if (!c?.enabled || !c.apiKey) return 0;
    let ok = 0;
    for (const n of new Set(numbers.map(normalizeWhatsappNumber))) {
      try {
        await this.sendText(c, n, text);
        ok++;
      } catch (e) {
        this.logger.error(`No se pudo enviar WhatsApp a •••${n.slice(-4)}: ${(e as Error).message}`);
      }
    }
    return ok;
  }

  /** Estado de la instancia (botón "probar conexión" del panel). */
  async connectionState(c: WhatsappConfig): Promise<string> {
    const body = await this.call<{ instance?: { state?: string }; state?: string }>(c, 'GET', `/instance/connectionState/${encodeURIComponent(c.instance)}`);
    return body.instance?.state ?? body.state ?? 'unknown';
  }

  async sendText(c: WhatsappConfig, number: string, text: string): Promise<void> {
    // Un reintento ante fallas de red o 5xx: las alertas críticas no deberían perderse por un corte breve.
    try {
      await this.call(c, 'POST', `/message/sendText/${encodeURIComponent(c.instance)}`, { number: normalizeWhatsappNumber(number), text });
    } catch (e) {
      if (e instanceof WhatsappError && /HTTP 4\d\d/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 1500));
      await this.call(c, 'POST', `/message/sendText/${encodeURIComponent(c.instance)}`, { number: normalizeWhatsappNumber(number), text });
    }
  }

  private async call<T>(c: WhatsappConfig, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    if (!c.apiKey) throw new WhatsappError('Falta la API key de Evolution');
    const url = `${c.baseUrl}${path}`;
    await assertPublicUrl(url);
    const res = await fetch(url, {
      method,
      headers: { apikey: c.apiKey, 'Content-Type': 'application/json', 'User-Agent': 'ControlFlota/1.0' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    const text = await res.text();
    if (!res.ok) throw new WhatsappError(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }
}
