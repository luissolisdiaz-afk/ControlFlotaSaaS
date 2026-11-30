import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { effectiveFeatures } from '../common/features';
import { Prisma, type GpsIntegration, type GpsProvider } from '@prisma/client';
import { ApiError, notFound, unprocessable } from '../common/api-error';
import { assertPublicUrl } from '../common/safe-url';
import { env } from '../config/env';
import { DrivingEventsDetector } from '../driver-scoring/driving-events.detector';
import { PrismaService } from '../prisma/prisma.service';
import { adapterFor } from './adapters';
import { GpsProviderError, type GpsAdapter, type GpsConnection, type GpsPosition } from './adapters/types';
import { decryptSecret, encryptSecret, webhookToken } from './credentials';
import { matchUnitToVehicle } from './plate-match';

export interface IntegrationInput {
  provider: GpsProvider;
  name?: string;
  baseUrl?: string | null;
  username?: string | null;
  secret?: string | null;
  pollIntervalSeconds?: number;
}

const WORKER_TICK_MS = 30_000;
const MAX_BACKOFF_S = 3600;
const ERROR_AFTER_FAILURES = 5;
const PROVIDER_NAMES: Record<GpsProvider, string> = { TRACCAR: 'Traccar', WIALON: 'Wialon', GPSWOX: 'GPSWOX', PLASPY: 'Plaspy', GENERIC_WEBHOOK: 'Webhook' };

/**
 * Integraciones GPS por empresa: alta con credenciales cifradas, prueba de conexión,
 * listado de equipos, vínculo equipo ↔ vehículo, ingesta de posiciones (webhook o consulta
 * periódica) y actualización de la última ubicación del vehículo.
 *
 * La telemetría NO sobrescribe el odómetro del vehículo: el contador del GPS puede diferir
 * del tablero y haría fallar la validación del checklist. Se guarda en telemetry_readings.
 */
@Injectable()
export class GpsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(GpsService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly drivingEvents: DrivingEventsDetector,
  ) {}

  onModuleInit(): void {
    if (env().DISABLE_JOBS) return;
    this.timer = setInterval(() => void this.syncDue(), WORKER_TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // --- Serialización -----------------------------------------------------------------------
  serialize(i: GpsIntegration & { _count?: { vehicles: number } }) {
    const adapter = adapterFor(i.provider);
    return {
      id: i.id,
      provider: i.provider,
      name: i.name,
      status: i.status === 'PAUSED' ? 'DISCONNECTED' : i.status === 'ERROR' || i.lastError ? 'ERROR' : 'CONNECTED',
      baseUrl: i.baseUrl,
      username: i.username,
      hasSecret: !!i.credentialsEnc,
      pollIntervalSeconds: i.pollIntervalSeconds,
      lastSyncAt: i.lastSyncAt?.toISOString() ?? null,
      lastPositionAt: i.lastPositionAt?.toISOString() ?? null,
      lastError: i.lastError,
      deviceCount: i._count?.vehicles ?? 0,
      supportsPolling: adapter?.supportsPolling ?? false,
      webhookUrl: adapter?.supportsPush ? `${env().API_PUBLIC_URL}/api/v1/webhooks/gps/${i.id}/${webhookToken(i.id)}` : null,
      createdAt: i.createdAt.toISOString(),
    };
  }

  private adapter(provider: GpsProvider): GpsAdapter {
    const adapter = adapterFor(provider);
    if (!adapter) throw new ApiError('provider_not_available', 501, `${PROVIDER_NAMES[provider]} estará disponible próximamente`);
    return adapter;
  }

  private connection(i: GpsIntegration): GpsConnection {
    return { baseUrl: i.baseUrl, username: i.username, secret: i.credentialsEnc ? decryptSecret(i.credentialsEnc) : null };
  }

  private async findOwn(tenantId: string, id: string) {
    const i = await this.prisma.gpsIntegration.findFirst({ where: { id, tenantId }, include: { _count: { select: { vehicles: true } } } });
    if (!i) throw notFound();
    return i;
  }

  // --- CRUD ---------------------------------------------------------------------------------
  async list(tenantId: string) {
    const rows = await this.prisma.gpsIntegration.findMany({ where: { tenantId }, include: { _count: { select: { vehicles: true } } }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => this.serialize(r));
  }

  async create(tenantId: string, input: IntegrationInput) {
    const adapter = this.adapter(input.provider);
    const baseUrl = input.baseUrl?.trim() || adapter.defaultBaseUrl || null;
    if (adapter.requires.baseUrl === 'required' && !baseUrl) throw unprocessable('base_url_required');
    if (adapter.requires.username && !input.username) throw unprocessable('username_required');
    if (adapter.requires.secret && !input.secret) throw unprocessable('secret_required');
    if (baseUrl && adapter.requires.baseUrl !== 'none') await assertPublicUrl(baseUrl);

    const created = await this.prisma.gpsIntegration.create({
      data: {
        tenantId,
        provider: input.provider,
        name: input.name?.trim() || PROVIDER_NAMES[input.provider],
        baseUrl: adapter.requires.baseUrl === 'none' ? null : baseUrl,
        username: input.username ?? null,
        credentialsEnc: input.secret ? encryptSecret(input.secret) : null,
        pollIntervalSeconds: input.pollIntervalSeconds ?? 120,
        nextSyncAt: adapter.supportsPolling ? new Date() : null,
      },
      include: { _count: { select: { vehicles: true } } },
    });
    return this.serialize(created);
  }

  async update(tenantId: string, id: string, patch: Omit<IntegrationInput, 'provider'> & { paused?: boolean }) {
    const current = await this.findOwn(tenantId, id);
    if (patch.baseUrl) await assertPublicUrl(patch.baseUrl);
    const updated = await this.prisma.gpsIntegration.update({
      where: { id },
      data: {
        ...(patch.name ? { name: patch.name } : {}),
        ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
        ...(patch.username !== undefined ? { username: patch.username } : {}),
        ...(patch.secret ? { credentialsEnc: encryptSecret(patch.secret) } : {}),
        ...(patch.pollIntervalSeconds ? { pollIntervalSeconds: patch.pollIntervalSeconds } : {}),
        ...(patch.paused === true ? { status: 'PAUSED' } : patch.paused === false && current.status === 'PAUSED' ? { status: 'ACTIVE', nextSyncAt: new Date(), consecutiveFailures: 0 } : {}),
      },
      include: { _count: { select: { vehicles: true } } },
    });
    return this.serialize(updated);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.findOwn(tenantId, id);
    await this.prisma.$transaction([
      // Los vehículos quedan sin equipo vinculado (la FK solo anula gps_integration_id).
      this.prisma.vehicle.updateMany({ where: { tenantId, gpsIntegrationId: id }, data: { externalGpsId: null, externalGpsProvider: null } }),
      this.prisma.gpsIntegration.delete({ where: { id } }),
    ]);
  }

  /** Prueba la conexión listando equipos; guarda el resultado en la integración. */
  async test(tenantId: string, id: string) {
    const integration = await this.findOwn(tenantId, id);
    const adapter = this.adapter(integration.provider);
    try {
      const devices = adapter.supportsPolling ? await adapter.listDevices(this.connection(integration)) : [];
      await this.prisma.gpsIntegration.update({
        where: { id },
        data: { status: integration.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE', lastError: null, consecutiveFailures: 0, lastSyncAt: new Date() },
      });
      return { ok: true, deviceCount: devices.length, message: adapter.supportsPolling ? `${devices.length} equipos encontrados` : 'Listo para recibir datos por webhook' };
    } catch (e) {
      const message = e instanceof GpsProviderError ? e.message : 'Error inesperado';
      await this.prisma.gpsIntegration.update({ where: { id }, data: { lastError: message.slice(0, 500) } });
      return { ok: false, deviceCount: 0, message };
    }
  }

  /** Equipos de la plataforma con el vehículo vinculado (si lo hay). */
  async devices(tenantId: string, id: string) {
    const integration = await this.findOwn(tenantId, id);
    const devices = await this.fetchDevices(integration);
    const vehicles = await this.prisma.vehicle.findMany({
      where: { tenantId, archivedAt: null },
      select: { id: true, identifier: true, externalGpsId: true, gpsIntegrationId: true, externalGpsProvider: true },
    });
    const provider = integration.provider.toLowerCase();
    const linkedHere = (v: (typeof vehicles)[number]) => v.gpsIntegrationId === id || (v.gpsIntegrationId === null && v.externalGpsProvider === provider);
    const byExternal = new Map(vehicles.filter((v) => v.externalGpsId && linkedHere(v)).map((v) => [v.externalGpsId!, v.id]));
    // Sugerencia por patente solo entre vehículos que aún no tienen equipo GPS.
    const unlinked = vehicles.filter((v) => !v.externalGpsId);
    return devices.map((d) => {
      const linkedVehicleId = byExternal.get(d.externalId) ?? null;
      const suggestion = linkedVehicleId ? null : matchUnitToVehicle(d.name, unlinked);
      return {
        externalId: d.externalId,
        name: d.name,
        lastPositionAt: d.lastPositionAt?.toISOString() ?? null,
        latitude: d.latitude,
        longitude: d.longitude,
        linkedVehicleId,
        /** Vehículo cuya patente aparece en el nombre de la unidad (null si no hay o es ambiguo). */
        suggestedVehicleId: suggestion?.match?.id ?? null,
        suggestionAmbiguous: suggestion?.ambiguous ?? false,
      };
    });
  }

  /**
   * Vincula automáticamente cada equipo cuyo nombre contiene la patente de exactamente un
   * vehículo sin GPS. Los casos ambiguos o sin coincidencia quedan para vincular a mano.
   * Igual para todos los proveedores: solo usa el nombre e ID que entrega el adaptador.
   */
  async autoLinkByPlate(tenantId: string, id: string) {
    const integration = await this.findOwn(tenantId, id);
    const devices = await this.devices(tenantId, id);
    const linked: { vehicleId: string; externalId: string; name: string }[] = [];
    const ambiguous: { externalId: string; name: string }[] = [];
    const used = new Set<string>();
    // Si dos equipos apuntan al mismo vehículo, ninguno se vincula.
    const counts = new Map<string, number>();
    for (const d of devices) if (d.suggestedVehicleId) counts.set(d.suggestedVehicleId, (counts.get(d.suggestedVehicleId) ?? 0) + 1);
    for (const d of devices) {
      if (d.linkedVehicleId) continue;
      if (d.suggestionAmbiguous || (d.suggestedVehicleId && counts.get(d.suggestedVehicleId)! > 1)) {
        ambiguous.push({ externalId: d.externalId, name: d.name });
        continue;
      }
      if (!d.suggestedVehicleId || used.has(d.suggestedVehicleId)) continue;
      const done = await this.prisma.vehicle.updateMany({
        where: { id: d.suggestedVehicleId, tenantId, archivedAt: null, externalGpsId: null },
        data: { gpsIntegrationId: integration.id, externalGpsId: d.externalId, externalGpsProvider: integration.provider.toLowerCase() },
      }).catch((e: unknown) => {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { count: 0 };
        throw e;
      });
      if (done.count) {
        used.add(d.suggestedVehicleId);
        linked.push({ vehicleId: d.suggestedVehicleId, externalId: d.externalId, name: d.name });
      }
    }
    const unmatched = devices.filter((d) => !d.linkedVehicleId && !d.suggestedVehicleId && !d.suggestionAmbiguous).length;
    return { linked, ambiguous, unmatched };
  }

  private async fetchDevices(integration: GpsIntegration) {
    try {
      return await this.adapter(integration.provider).listDevices(this.connection(integration));
    } catch (e) {
      throw new ApiError('gps_provider_error', 502, e instanceof GpsProviderError ? e.message : 'Error del proveedor GPS');
    }
  }

  /** Vincula (o desvincula con null) un vehículo a un equipo de una integración. */
  async link(tenantId: string, vehicleId: string, link: { integrationId: string; externalId: string } | null) {
    const vehicle = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId, archivedAt: null } });
    if (!vehicle) throw notFound();
    if (!link) {
      await this.prisma.vehicle.update({ where: { id: vehicleId }, data: { gpsIntegrationId: null, externalGpsId: null, externalGpsProvider: null } });
      return;
    }
    const integration = await this.findOwn(tenantId, link.integrationId);
    try {
      await this.prisma.vehicle.update({
        where: { id: vehicleId },
        data: { gpsIntegrationId: integration.id, externalGpsId: link.externalId, externalGpsProvider: integration.provider.toLowerCase() },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ApiError('gps_id_taken', 409, 'Ese equipo ya está vinculado a otro vehículo');
      throw e;
    }
  }

  // --- Ingesta ------------------------------------------------------------------------------
  /**
   * Guarda posiciones de una integración: lecturas idempotentes (vehicle_id, recorded_at) y
   * última ubicación del vehículo si es más reciente. Devuelve cuántas se aceptaron.
   */
  async ingest(integration: Pick<GpsIntegration, 'id' | 'tenantId' | 'provider'>, positions: GpsPosition[]): Promise<{ accepted: number; unknownDevices: number }> {
    if (positions.length === 0) return { accepted: 0, unknownDevices: 0 };
    const now = Date.now();
    // Descarta posiciones con hora futura (> 10 min) o de más de 30 días.
    const valid = positions.filter((p) => !Number.isNaN(p.recordedAt.getTime()) && p.recordedAt.getTime() <= now + 600_000 && p.recordedAt.getTime() >= now - 30 * 86_400_000);
    const vehicles = await this.prisma.vehicle.findMany({
      where: {
        tenantId: integration.tenantId,
        archivedAt: null,
        externalGpsId: { in: [...new Set(valid.map((p) => p.externalId))] },
        OR: [{ gpsIntegrationId: integration.id }, { gpsIntegrationId: null, externalGpsProvider: integration.provider.toLowerCase() }],
      },
      select: { id: true, externalGpsId: true, lastKnownAt: true },
    });
    const byExternal = new Map(vehicles.map((v) => [v.externalGpsId!, v]));
    const matched = valid.filter((p) => byExternal.has(p.externalId));

    if (matched.length) {
      await this.prisma.telemetryReading.createMany({
        data: matched.map((p) => ({
          tenantId: integration.tenantId,
          vehicleId: byExternal.get(p.externalId)!.id,
          provider: integration.provider.toLowerCase(),
          latitude: p.latitude,
          longitude: p.longitude,
          speedKph: p.speedKph ?? null,
          headingDeg: p.headingDeg ?? null,
          odometerKm: p.odometerKm ?? null,
          ignitionOn: p.ignitionOn ?? null,
          recordedAt: p.recordedAt,
          raw: p.raw === undefined ? Prisma.DbNull : (JSON.parse(JSON.stringify(p.raw)) as Prisma.InputJsonValue),
        })),
        skipDuplicates: true,
      });
      // Última posición por vehículo.
      const latest = new Map<string, GpsPosition>();
      for (const p of matched) {
        const cur = latest.get(p.externalId);
        if (!cur || p.recordedAt > cur.recordedAt) latest.set(p.externalId, p);
      }
      for (const [externalId, p] of latest) {
        const v = byExternal.get(externalId)!;
        await this.prisma.vehicle.updateMany({
          where: { id: v.id, OR: [{ lastKnownAt: null }, { lastKnownAt: { lt: p.recordedAt } }] },
          data: { lastKnownLatitude: p.latitude, lastKnownLongitude: p.longitude, lastKnownAt: p.recordedAt },
        });
      }
      // Evaluación de conductores: excesos de velocidad y alarmas de manejo (si el plan la incluye).
      const byVehicle = new Map<string, GpsPosition[]>();
      for (const p of matched) {
        const id = byExternal.get(p.externalId)!.id;
        byVehicle.set(id, [...(byVehicle.get(id) ?? []), p]);
      }
      await this.drivingEvents.process(integration.tenantId, [...byVehicle].map(([vehicleId, positions]) => ({ vehicleId, positions })));
      const newest = matched.reduce((a, b) => (b.recordedAt > a ? b.recordedAt : a), matched[0]!.recordedAt);
      await this.prisma.gpsIntegration.updateMany({
        where: { id: integration.id, OR: [{ lastPositionAt: null }, { lastPositionAt: { lt: newest } }] },
        data: { lastPositionAt: newest },
      });
    }
    return { accepted: matched.length, unknownDevices: valid.length - matched.length };
  }

  /** Webhook: la integración ya fue autenticada por token. */
  async ingestWebhook(integrationId: string, body: unknown) {
    const row = await this.prisma.gpsIntegration.findUnique({ where: { id: integrationId }, include: { tenant: { select: { featureOverrides: true, planRef: { select: { features: true } } } } } });
    if (!row || row.status === 'PAUSED') throw notFound();
    const { tenant, ...integration } = row;
    if (!effectiveFeatures(tenant.planRef.features, tenant.featureOverrides).includes('gps')) throw new ApiError('feature_not_in_plan', 403, 'El plan de la empresa no incluye la integración GPS');
    const adapter = this.adapter(integration.provider);
    if (!adapter.parseWebhook) throw new ApiError('webhook_not_supported', 400);
    const result = await this.ingest(integration, adapter.parseWebhook(body));
    await this.prisma.gpsIntegration.update({ where: { id: integrationId }, data: { lastSyncAt: new Date(), lastError: null, consecutiveFailures: 0, status: 'ACTIVE' } });
    return result;
  }

  // --- Worker de consulta periódica ---------------------------------------------------------
  async syncDue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const due = await this.prisma.gpsIntegration.findMany({
        where: { status: { in: ['ACTIVE', 'ERROR'] }, nextSyncAt: { lte: new Date() } },
        orderBy: { nextSyncAt: 'asc' },
        take: 20,
        include: { tenant: { select: { featureOverrides: true, planRef: { select: { features: true } } } } },
      });
      for (const { tenant, ...integration } of due) {
        // Empresa sin la integración GPS (plan o el dueño la desactivó): no se consulta; se revisa de nuevo en una hora.
        if (!effectiveFeatures(tenant.planRef.features, tenant.featureOverrides).includes('gps')) {
          await this.prisma.gpsIntegration.update({ where: { id: integration.id }, data: { nextSyncAt: new Date(Date.now() + 3_600_000) } });
          continue;
        }
        await this.syncOne(integration);
      }
    } catch (e) {
      this.logger.error(`Sincronización GPS: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  async syncOne(integration: GpsIntegration): Promise<void> {
    const adapter = adapterFor(integration.provider);
    if (!adapter?.supportsPolling) {
      await this.prisma.gpsIntegration.update({ where: { id: integration.id }, data: { nextSyncAt: null } });
      return;
    }
    try {
      const positions = await adapter.fetchPositions(this.connection(integration));
      await this.ingest(integration, positions);
      await this.prisma.gpsIntegration.update({
        where: { id: integration.id },
        data: { status: 'ACTIVE', lastSyncAt: new Date(), lastError: null, consecutiveFailures: 0, nextSyncAt: new Date(Date.now() + integration.pollIntervalSeconds * 1000) },
      });
    } catch (e) {
      const failures = integration.consecutiveFailures + 1;
      const delay = Math.min(integration.pollIntervalSeconds * 2 ** failures, MAX_BACKOFF_S);
      const message = e instanceof GpsProviderError ? e.message : `Error inesperado: ${(e as Error).message}`;
      this.logger.warn(`Integración ${integration.id} (${integration.provider}) falló: ${message}`);
      await this.prisma.gpsIntegration.update({
        where: { id: integration.id },
        data: {
          consecutiveFailures: failures,
          lastError: message.slice(0, 500),
          status: failures >= ERROR_AFTER_FAILURES ? 'ERROR' : integration.status,
          nextSyncAt: new Date(Date.now() + delay * 1000),
        },
      });
    }
  }
}
