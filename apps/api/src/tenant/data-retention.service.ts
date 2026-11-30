/**
 * Retención de datos por empresa (decisión de Luis, 2026-11-26).
 *
 * - Mientras la empresa está activa (TRIAL / ACTIVE) se guarda TODO, sin límite de años.
 * - Cuando deja de pagar (CANCELLED o SUSPENDED) se fija `data_purge_at` = hoy + 6 meses.
 * - Enseguida se arma una exportación completa (ZIP con planillas CSV, datos en JSON y todos
 *   los archivos: facturas, fotos, firmas, documentos) y se envía a los Admin un enlace de
 *   descarga que vence el mismo día del borrado.
 * - Al cumplirse el plazo se borran los archivos, la exportación y los datos operativos.
 *   Se conserva solo lo que la ley exige guardar: la ficha mínima de la empresa (nombre,
 *   razón social, RUT), las facturas y pagos del servicio y las aceptaciones legales (con
 *   el usuario anonimizado).
 * - Si la empresa vuelve a pagar antes del plazo, todo se anula (PlatformService.setStatus).
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { unusablePasswordHash } from '../auth/auth.service';
import { safeFileName, ZipWriter } from '../common/zip';
import { env } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../uploads/storage.service';

export const RETENTION_MONTHS = 6;
const SWEEP_MS = 30 * 60_000;
/** Cada ZIP queda bajo 2 GB (se descarga bien en cualquier navegador y no requiere ZIP64). */
const PART_MAX_BYTES = 2 * 1024 ** 3;
const PART_MAX_FILES = 60_000;
const ROWS_PER_FILE = 20_000;
/** Si una exportación quedó "armándose" más de esto (el servidor se reinició), se reintenta. */
const BUILD_STALE_MS = 6 * 3_600_000;

export type DataExportPart = { key: string; sizeBytes: number };
export type DataExportState = { status: 'BUILDING'; startedAt: string } | { status: 'READY'; createdAt: string; parts: DataExportPart[] };

export function addMonths(d: Date, months: number): Date {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + months);
  return r;
}

export function exportPartsOf(value: unknown): DataExportPart[] {
  const v = value as DataExportState | null;
  return v?.status === 'READY' ? v.parts : [];
}

@Injectable()
export class DataRetentionService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DataRetentionService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
  ) {}

  onModuleInit(): void {
    if (env().DISABLE_JOBS) return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
    setTimeout(() => void this.sweep(), 30_000).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Una pasada del job: programar plazos, armar exportaciones pendientes y borrar las vencidas. */
  async sweep(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.schedule(now);
      for (const t of await this.prisma.tenant.findMany({ where: { dataPurgeAt: { gt: now }, dataPurgedAt: null }, select: { id: true, dataExport: true } })) {
        const state = t.dataExport as DataExportState | null;
        const stale = state?.status === 'BUILDING' && Date.now() - Date.parse(state.startedAt) > BUILD_STALE_MS;
        if (!state || stale) await this.buildExport(t.id).catch((e) => this.logger.error(`Exportación de ${t.id} falló: ${(e as Error).stack ?? e}`));
      }
      for (const t of await this.prisma.tenant.findMany({ where: { dataPurgeAt: { lte: now }, dataPurgedAt: null }, select: { id: true } })) {
        await this.purge(t.id).catch((e) => this.logger.error(`Borrado de ${t.id} falló: ${(e as Error).stack ?? e}`));
      }
    } finally {
      this.running = false;
    }
  }

  /** Fija la fecha de borrado (hoy + 6 meses) de las empresas que dejaron de estar activas. */
  async schedule(now = new Date()): Promise<number> {
    const { count } = await this.prisma.tenant.updateMany({
      where: { status: { in: ['CANCELLED', 'SUSPENDED'] }, dataPurgeAt: null, dataPurgedAt: null },
      data: { dataPurgeAt: addMonths(now, RETENTION_MONTHS) },
    });
    if (count) this.logger.log(`${count} empresa(s) con borrado programado en ${RETENTION_MONTHS} meses`);
    return count;
  }

  // ---------------------------------------------------------------------------
  // Exportación
  // ---------------------------------------------------------------------------

  /** Arma la exportación completa, la sube al almacenamiento y avisa a los Admin. */
  async buildExport(tenantId: string): Promise<DataExportPart[] | null> {
    // Reclamo atómico: si hay varias instancias de la API, solo una la arma.
    const startedAt = new Date().toISOString();
    const claimed = await this.prisma.$executeRaw`
      UPDATE tenants SET data_export = ${JSON.stringify({ status: 'BUILDING', startedAt })}::jsonb
      WHERE id = ${tenantId}::uuid AND data_purge_at IS NOT NULL AND data_purged_at IS NULL
        AND (data_export IS NULL OR (data_export->>'status' = 'BUILDING' AND (data_export->>'startedAt')::timestamptz < ${new Date(Date.now() - BUILD_STALE_MS)}))`;
    if (!claimed) return null;

    const dir = await mkdtemp(join(tmpdir(), 'cf-export-'));
    const parts: DataExportPart[] = [];
    try {
      const month = new Date().toISOString().slice(0, 7);
      const builder = new ExportBuilder(dir, async (path) => {
        const key = `tenants/${tenantId}/export/${month}/${randomUUID()}.zip`;
        await this.storage.putFile(key, path, 'application/zip');
        parts.push({ key, sizeBytes: (await stat(path)).size });
      });
      await this.writeExport(tenantId, builder);
      await builder.close();

      // Si la empresa se reactivó mientras se armaba, se descarta.
      const saved = await this.prisma.tenant.updateMany({
        where: { id: tenantId, dataPurgeAt: { not: null }, dataPurgedAt: null },
        data: { dataExport: { status: 'READY', createdAt: new Date().toISOString(), parts } satisfies DataExportState },
      });
      if (!saved.count) {
        await Promise.all(parts.map((p) => this.storage.remove(p.key).catch(() => undefined)));
        return null;
      }
      this.logger.log(`Exportación de ${tenantId} lista: ${parts.length} ZIP, ${parts.reduce((n, p) => n + p.sizeBytes, 0)} bytes`);
      await this.notifyAdmins(tenantId);
      return parts;
    } catch (e) {
      await Promise.all(parts.map((p) => this.storage.remove(p.key).catch(() => undefined)));
      await this.prisma.tenant.updateMany({ where: { id: tenantId, dataPurgedAt: null }, data: { dataExport: Prisma.DbNull } });
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async writeExport(tenantId: string, zip: ExportBuilder): Promise<void> {
    const where = { tenantId };
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const { alertWebhookSecret: _secret, dataExport: _export, ...tenantData } = tenant;
    void _secret;
    void _export;
    const purgeAt = tenant.dataPurgeAt!;

    await zip.addText('LEEME.txt', readme(tenant.name, purgeAt));
    await zip.addJson('datos/empresa.json', tenantData);

    // Planillas (se abren con Excel / Google Sheets).
    const vehicles = await this.prisma.vehicle.findMany({ where, orderBy: { createdAt: 'asc' } });
    await zip.addCsv('planillas/vehiculos.csv', vehicles as unknown as Record<string, unknown>[]);
    const users = await this.prisma.user.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      select: { id: true, role: true, email: true, firstName: true, lastName: true, phone: true, nationalId: true, driverLicenseNumber: true, driverLicenseClass: true, driverLicenseExpiresAt: true, isActive: true, lastLoginAt: true, createdAt: true },
    });
    await zip.addCsv('planillas/usuarios.csv', users);
    const expenses = await this.prisma.expenseInvoice.findMany({ where, orderBy: { createdAt: 'asc' }, include: { vehicle: { select: { identifier: true } } } });
    await zip.addCsv(
      'planillas/gastos.csv',
      expenses.map(({ vehicle, ...e }) => ({ ...e, vehicle: vehicle?.identifier ?? '' })),
    );

    // Datos completos (JSON), en lotes para no cargar millones de filas en memoria.
    await zip.addJson('datos/usuarios.json', users);
    await zip.addJson('datos/vehiculos.json', vehicles);
    await zip.addJson('datos/gastos.json', expenses);
    const tables: [string, (cursor: string | undefined) => Promise<{ id: string }[]>][] = [
      ['documentos_vehiculos', (c) => this.prisma.vehicleDocument.findMany({ where, ...page(c) })],
      ['asignaciones', (c) => this.prisma.vehicleAssignment.findMany({ where, ...page(c) })],
      ['plantillas_checklist', (c) => this.prisma.checklistTemplate.findMany({ where, ...page(c), include: { versions: true } })],
      ['checklists', (c) => this.prisma.checklistSubmission.findMany({ where, ...page(c) })],
      ['viajes', (c) => this.prisma.trip.findMany({ where, ...page(c) })],
      ['alertas_mantenimiento', (c) => this.prisma.maintenanceAlert.findMany({ where, ...page(c) })],
      ['archivos', (c) => this.prisma.attachment.findMany({ where, ...page(c) })],
      ['telemetria_gps', (c) => this.prisma.telemetryReading.findMany({ where, ...page(c) })],
      // Sin credenciales (van cifradas y no sirven fuera del sistema).
      ['integraciones_gps', (c) => this.prisma.gpsIntegration.findMany({ where, ...page(c), omit: { credentialsEnc: true } })],
      ['facturas_servicio', (c) => this.prisma.invoice.findMany({ where, ...page(c) })],
      ['pagos_servicio', (c) => this.prisma.payment.findMany({ where, ...page(c) })],
      ['comprobantes_pago', (c) => this.prisma.paymentProof.findMany({ where, ...page(c) })],
    ];
    for (const [name, fetch] of tables) {
      let cursor: string | undefined;
      let n = 0;
      let batch: { id: string }[] = [];
      for (;;) {
        const rows = await fetch(cursor);
        batch.push(...rows);
        const last = rows.length < PAGE;
        if (batch.length >= ROWS_PER_FILE || last) {
          if (batch.length || n === 0) await zip.addJson(`datos/${name}${last && n === 0 ? '' : `-${String(++n).padStart(4, '0')}`}.json`, batch);
          batch = [];
        }
        if (last) break;
        cursor = rows[rows.length - 1].id;
      }
    }

    // Archivos originales: facturas, fotos, firmas y documentos.
    const vehicleById = new Map(vehicles.map((v) => [v.id, v.identifier]));
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.attachment.findMany({
        where,
        ...page(cursor),
        select: { id: true, kind: true, storageKey: true, createdAt: true, submission: { select: { vehicleId: true } }, expenseInvoice: { select: { documentNumber: true, supplierName: true, vehicleId: true } } },
      });
      for (const a of rows) {
        const ext = a.storageKey.slice(a.storageKey.lastIndexOf('.') + 1);
        const month = a.createdAt.toISOString().slice(0, 7);
        const vehicleId = a.expenseInvoice?.vehicleId ?? a.submission?.vehicleId;
        const vehicle = vehicleId ? `${safeFileName(vehicleById.get(vehicleId) ?? 'vehiculo', 30)} - ` : '';
        const label = a.expenseInvoice
          ? `facturas/${month}/${vehicle}${safeFileName(`${a.expenseInvoice.supplierName ?? 'proveedor'} ${a.expenseInvoice.documentNumber ?? ''}`, 60)}.${ext}`
          : `${FOLDER[a.kind] ?? 'otros'}/${month}/${vehicle}${a.id}.${ext}`;
        try {
          await zip.addFile(`archivos/${label}`, await this.storage.read(a.storageKey), a.createdAt);
        } catch (e) {
          this.logger.warn(`Archivo faltante en exportación (${a.storageKey}): ${(e as Error).message}`);
        }
      }
      if (rows.length < PAGE) break;
      cursor = rows[rows.length - 1].id;
    }
  }

  private async notifyAdmins(tenantId: string): Promise<void> {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, dataPurgeAt: true, dataExport: true } });
    const parts = exportPartsOf(t.dataExport);
    if (!t.dataPurgeAt || !parts.length) return;
    const admins = await this.prisma.user.findMany({ where: { tenantId, role: 'ADMIN', isActive: true }, select: { email: true } });
    const date = t.dataPurgeAt.toISOString().slice(0, 10);
    const links = parts.map((_, i) => `${parts.length > 1 ? `Parte ${i + 1}: ` : ''}${this.downloadUrl(tenantId, t.dataPurgeAt!, i)}`);
    for (const { email } of admins) {
      await this.mail.send({
        to: email,
        subject: `Descarga la información de ${t.name} antes del ${date}`,
        template: 'data_export_ready',
        text: `Guardaremos la información de ${t.name} hasta el ${date}. Ese día se borrarán de forma definitiva los vehículos, checklists, viajes, gastos, fotos, facturas y documentos.\n\nPuedes descargar todo (planillas, datos y archivos) con ${parts.length > 1 ? 'estos enlaces' : 'este enlace'}, que funciona hasta esa fecha. Si vuelves a contratar el servicio antes, no se borra nada.`,
        link: links.join('\n'),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Enlace de descarga (público, firmado, vence el día del borrado)
  // ---------------------------------------------------------------------------

  downloadUrl(tenantId: string, purgeAt: Date, part: number): string {
    const exp = Math.floor(purgeAt.getTime() / 1000);
    return `${env().API_PUBLIC_URL}/api/v1/data-export/${tenantId}.${exp}.${part}.${this.sign(tenantId, exp, part)}`;
  }

  /** Verifica el token y devuelve una URL temporal (5 min) del ZIP, o null. */
  async resolveDownload(token: string): Promise<string | null> {
    const [tenantId, expRaw, partRaw, sig] = token.split('.');
    const exp = Number(expRaw);
    const part = Number(partRaw);
    if (!tenantId || !sig || !/^[0-9a-f-]{36}$/.test(tenantId) || !Number.isInteger(exp) || !Number.isInteger(part) || part < 0) return null;
    if (exp * 1000 <= Date.now()) return null;
    const expected = Buffer.from(this.sign(tenantId, exp, part), 'base64url');
    const given = Buffer.from(sig, 'base64url');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { dataPurgeAt: true, dataPurgedAt: true, dataExport: true } });
    // El enlace deja de servir si la empresa se reactivó (o se reprogramó el plazo).
    if (!t?.dataPurgeAt || t.dataPurgedAt || Math.floor(t.dataPurgeAt.getTime() / 1000) !== exp) return null;
    const p = exportPartsOf(t.dataExport)[part];
    return p ? this.storage.signedUrl(p.key) : null;
  }

  /** Para la pantalla de Configuración del Admin (empresa cancelada: solo lectura). */
  async exportInfo(tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { dataPurgeAt: true, dataPurgedAt: true, dataExport: true } });
    const state = t.dataExport as DataExportState | null;
    return {
      purgeAt: t.dataPurgeAt?.toISOString() ?? null,
      status: !t.dataPurgeAt ? 'NONE' : state?.status === 'READY' ? 'READY' : 'BUILDING',
      parts: t.dataPurgeAt && !t.dataPurgedAt ? exportPartsOf(state).map((p, i) => ({ sizeBytes: p.sizeBytes, url: this.downloadUrl(tenantId, t.dataPurgeAt!, i) })) : [],
    };
  }

  private sign(tenantId: string, exp: number, part: number): string {
    return createHmac('sha256', env().FILE_URL_SECRET).update(`data-export|${tenantId}|${exp}|${part}`).digest('base64url');
  }

  // ---------------------------------------------------------------------------
  // Borrado definitivo
  // ---------------------------------------------------------------------------

  /** Borra archivos y datos operativos de la empresa. Idempotente: si se corta, se reanuda. */
  async purge(tenantId: string): Promise<void> {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { status: true, dataPurgeAt: true, dataPurgedAt: true } });
    if (!t || t.dataPurgedAt || !t.dataPurgeAt || t.dataPurgeAt > new Date() || !['CANCELLED', 'SUSPENDED'].includes(t.status)) return;
    this.logger.warn(`Borrando datos de la empresa ${tenantId} (plazo de retención cumplido)`);

    // Primero los archivos (incluida la exportación): sin filas que apunten a archivos inexistentes.
    await this.storage.removeTenant(tenantId);

    const where = { tenantId };
    const p = this.prisma;
    // Tablas grandes por lotes, para no bloquear la base con una sola transacción enorme.
    await deleteInBatches(() => p.telemetryReading.findMany({ where, select: { id: true }, take: 10_000 }), (ids) => p.telemetryReading.deleteMany({ where: { id: { in: ids } } }));

    const keptUsers = await p.legalAcceptance.findMany({ where: { user: { tenantId } }, select: { userId: true }, distinct: ['userId'] });
    const keep = keptUsers.map((u) => u.userId);
    const unusable = await unusablePasswordHash();

    await p.$transaction(
      async (tx) => {
        await tx.expenseInvoice.deleteMany({ where });
        // Los comprobantes de pago apuntan a archivos ya borrados; el pago confirmado (payments) se conserva.
        await tx.paymentProof.deleteMany({ where });
        await tx.leaveRequest.deleteMany({ where }); // apunta a attachments (licencias)
        await tx.vehicleDocumentRenewal.deleteMany({ where }); // sus archivos también apuntan a attachments
        await tx.summaryDelivery.deleteMany({ where });
        await tx.attachment.deleteMany({ where });
        await tx.maintenanceAlert.deleteMany({ where });
        await tx.trip.deleteMany({ where });
        await tx.checklistSubmission.deleteMany({ where });
        await tx.vehicleAssignment.deleteMany({ where });
        await tx.vehicleDocument.deleteMany({ where });
        await tx.vehicle.deleteMany({ where });
        await tx.vehicleGroup.deleteMany({ where });
        await tx.checklistTemplate.deleteMany({ where }); // versiones en cascada
        await tx.gpsIntegration.deleteMany({ where });
        await tx.supportTicket.deleteMany({ where }); // mensajes en cascada
        await tx.tenant.update({ where: { id: tenantId }, data: { cancelRequestedById: null } });
        // Usuarios: se borran, salvo los que aceptaron términos (esa prueba se guarda por ley);
        // a esos se les quitan todos los datos personales.
        await tx.refreshToken.deleteMany({ where: { user: { tenantId } } });
        await tx.user.deleteMany({ where: { tenantId, id: { notIn: keep } } });
        for (const id of keep) {
          await tx.user.update({
            where: { id },
            data: {
              email: `eliminado+${id}@invalid.controlflota`,
              passwordHash: unusable,
              firstName: 'Usuario',
              lastName: 'eliminado',
              phone: null,
              nationalId: null,
              driverLicenseNumber: null,
              driverLicenseClass: null,
              driverLicenseExpiresAt: null,
              permissions: Prisma.DbNull,
              vehicleScope: Prisma.DbNull,
              isActive: false,
            },
          });
        }
        await tx.emailPreference.deleteMany({ where: { userId: { in: keep } } });
        await tx.tenant.update({
          where: { id: tenantId },
          data: { settings: {}, alertWebhookUrl: null, alertWebhookSecret: null, dataExport: Prisma.DbNull, dataPurgedAt: new Date() },
        });
      },
      { timeout: 10 * 60_000, maxWait: 30_000 },
    );
    this.logger.warn(`Datos de la empresa ${tenantId} borrados`);
  }
}

const PAGE = 2_000;
function page(cursor: string | undefined) {
  return { orderBy: { id: 'asc' as const }, take: PAGE, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) };
}

async function deleteInBatches(find: () => Promise<{ id: string }[]>, del: (ids: string[]) => Promise<unknown>): Promise<void> {
  for (;;) {
    const rows = await find();
    if (!rows.length) return;
    await del(rows.map((r) => r.id));
  }
}

const FOLDER: Record<string, string> = { PHOTO: 'fotos', SIGNATURE: 'firmas', DOCUMENT: 'documentos' };

function readme(name: string, purgeAt: Date): string {
  return [
    `Exportación de datos de ${name} - ControlFlota`,
    '',
    `Esta información se borrará de nuestros servidores el ${purgeAt.toISOString().slice(0, 10)}.`,
    'Guárdala en un lugar seguro.',
    '',
    'planillas/  Vehículos, usuarios y gastos en CSV (se abren con Excel o Google Sheets).',
    'datos/      Toda la información en JSON: checklists, viajes, alertas, documentos, GPS, facturas y pagos del servicio.',
    'archivos/   Facturas de gastos (PDF), fotos y firmas de los checklists y documentos, por mes.',
    '',
    'Si la exportación pesa más de 2 GB viene en varias partes (varios ZIP).',
    'No incluye contraseñas ni credenciales de integraciones.',
    '',
  ].join('\r\n');
}

/** Escribe archivos en ZIPs de hasta 2 GB; cada parte terminada se entrega a `onPart`. */
export class ExportBuilder {
  private zip: ZipWriter | null = null;
  private path = '';
  private done: Promise<void> | null = null;
  private bytes = 0;
  private files = 0;
  private n = 0;

  constructor(
    private readonly dir: string,
    private readonly onPart: (path: string) => Promise<void>,
  ) {}

  addText(name: string, text: string) {
    return this.addFile(name, Buffer.from(`﻿${text}`, 'utf8'));
  }

  addJson(name: string, value: unknown) {
    return this.addFile(name, Buffer.from(JSON.stringify(value, jsonReplacer, 1), 'utf8'));
  }

  addCsv(name: string, rows: Record<string, unknown>[]) {
    return this.addFile(name, Buffer.from(`﻿${toCsv(rows)}`, 'utf8'));
  }

  async addFile(name: string, data: Buffer, modified?: Date): Promise<void> {
    const size = data.length + name.length * 2 + 128;
    if (this.zip && (this.bytes + size > PART_MAX_BYTES || this.files >= PART_MAX_FILES)) await this.flush();
    if (!this.zip) {
      this.path = join(this.dir, `parte-${++this.n}.zip`);
      const out = createWriteStream(this.path);
      this.done = new Promise((res, rej) => {
        out.on('finish', () => res());
        out.on('error', rej);
      });
      this.zip = new ZipWriter(out);
      this.bytes = 0;
      this.files = 0;
    }
    await this.zip.add(name, data, modified);
    this.bytes += size;
    this.files++;
  }

  async close(): Promise<void> {
    if (this.zip) await this.flush();
  }

  private async flush(): Promise<void> {
    await this.zip!.finish();
    await this.done;
    this.zip = null;
    await this.onPart(this.path);
    await rm(this.path, { force: true });
  }
}

function jsonReplacer(_key: string, value: unknown) {
  return typeof value === 'bigint' ? value.toString() : value;
}

/** CSV con separador ";" (Excel en español lo abre en columnas) y fechas ISO. */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    let s = v instanceof Date ? v.toISOString() : typeof v === 'object' && !(v instanceof Prisma.Decimal) ? JSON.stringify(v) : String(v);
    // Texto que Excel interpretaría como fórmula (=, +, -, @): se antepone un apóstrofo.
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`;
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(';'), ...rows.map((r) => cols.map((c) => cell(r[c])).join(';'))].join('\r\n') + '\r\n';
}
