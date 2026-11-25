import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type ChecklistKind, type ChecklistSubmission, type Trip, type Vehicle } from '@prisma/client';
import { conflict, forbidden, notFound, unprocessable } from '../common/api-error';
import { haversineM } from '../common/geo';
import { canSeeVehicle, vehicleFilter, type TenantPrincipal } from '../common/principal';
import { serializeAlert, serializeSubmission, serializeTrip } from '../common/serialize';
import type { GeoFixInput } from '../common/zod';
import { evaluateSubmission, validateAnswers, type AnswerMap } from '../checklists/rules';
import { iterateQuestions, templateSchema, type ChecklistTemplateSchema } from '../checklists/template-schema';
import { AlertNotifier } from '../alerts/alert-notifier.service';
import { GeoService } from '../geo/geo.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../uploads/storage.service';
import { BLOCKED_STATUSES, recomputeVehicleStatus } from '../vehicles/vehicle-status';

export interface SubmitInput {
  clientSubmissionId: string;
  templateId: string;
  templateVersion: number;
  vehicleId: string;
  kind: ChecklistKind;
  answers: AnswerMap;
  start: GeoFixInput;
  end: GeoFixInput;
  capturedOffline: boolean;
  deviceInfo: { platform: string; appVersion: string; model?: string };
  tripId?: string;
}

/** Tolerancia de reloj del dispositivo hacia el futuro. */
const CLOCK_SKEW_MS = 10 * 60_000;
/** Posición GPS del vehículo válida para el cruce con el teléfono si es así de reciente. */
const VEHICLE_GPS_MAX_AGE_MS = 30 * 60_000;

@Injectable()
export class SubmissionsService {
  private readonly logger = new Logger(SubmissionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly geo: GeoService,
    private readonly notifier: AlertNotifier,
  ) {}

  /**
   * Recibe un checklist del conductor. Pasos:
   * 1. Idempotencia por (tenant, clientSubmissionId): un reenvío de la cola offline devuelve
   *    el mismo resultado sin duplicar nada.
   * 2. El vehículo debe estar asignado al conductor y no archivado.
   * 3. Se valida contra la VERSIÓN de plantilla que vio el conductor (copia inmutable).
   * 4. Evidencias: toda clave de foto/firma debe ser un archivo subido por la empresa.
   * 5. PRE_TRIP: vehículo bloqueado o ruta en curso → 409.
   * 6. Evaluación: falla crítica → REJECTED_CRITICAL, alerta bloqueante y vehículo en
   *    MAINTENANCE_REQUIRED; sin críticas abre la ruta. POST_TRIP cierra la ruta.
   * Todo en una transacción; los índices únicos parciales garantizan una ruta por vehículo/conductor.
   */
  async submit(user: TenantPrincipal, input: SubmitInput) {
    const existing = await this.prisma.checklistSubmission.findUnique({
      where: { tenantId_clientSubmissionId: { tenantId: user.tenantId, clientSubmissionId: input.clientSubmissionId } },
    });
    if (existing) {
      if (existing.driverId !== user.userId) throw conflict('duplicate_client_submission_id');
      return this.resultOf(existing);
    }

    this.checkTimes(input);
    const vehicle = await this.prisma.vehicle.findFirst({ where: { id: input.vehicleId, tenantId: user.tenantId, archivedAt: null } });
    if (!vehicle) throw notFound();
    const assigned = await this.prisma.vehicleAssignment.count({
      where: { tenantId: user.tenantId, vehicleId: vehicle.id, driverId: user.userId, unassignedAt: null },
    });
    if (!assigned) throw forbidden('vehicle_not_assigned');

    const { template, schema } = await this.templateVersion(user.tenantId, input.templateId, input.templateVersion);

    const errors = validateAnswers(schema, input.answers, { lastOdometerKm: vehicle.currentOdometerKm });
    if (Object.keys(errors).length) throw unprocessable('invalid_answers', errors);
    const { photoKeys, signatureKey } = this.collectKeys(schema, input.answers);
    await this.checkAttachments(user.tenantId, photoKeys, signatureKey);

    const evaluation = evaluateSubmission(schema, input.answers);
    const [startAddress, endAddress] = await Promise.all([
      input.start.address ?? this.geo.reverse(input.start.latitude, input.start.longitude),
      input.end.address ?? this.geo.reverse(input.end.latitude, input.end.longitude),
    ]);
    const vehicleGps = this.vehicleGps(vehicle, input.start);

    const labels = new Map([...iterateQuestions(schema)].map(({ section, question }) => [question.id, { label: question.label.es ?? question.label.en ?? question.label.pt ?? question.id, section: section.title.es ?? section.title.en ?? section.title.pt ?? section.id }]));

    try {
      const { submission, alertId } = await this.prisma.$transaction(async (tx) => {
        // Re-lee el vehículo dentro de la transacción y lo bloquea: otro envío simultáneo espera.
        await tx.$queryRaw`SELECT id FROM vehicles WHERE id = ${vehicle.id}::uuid FOR UPDATE`;
        const fresh = await tx.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } });

        let tripToClose: Trip | null = null;
        if (input.kind === 'PRE_TRIP') {
          if (BLOCKED_STATUSES.includes(fresh.status)) throw conflict('vehicle_blocked');
          const open = await tx.trip.count({
            where: { tenantId: user.tenantId, status: 'IN_PROGRESS', OR: [{ vehicleId: vehicle.id }, { driverId: user.userId }] },
          });
          if (open) throw conflict('trip_already_in_progress');
        } else if (input.tripId) {
          tripToClose = await tx.trip.findFirst({ where: { id: input.tripId, tenantId: user.tenantId, driverId: user.userId, vehicleId: vehicle.id } });
          if (!tripToClose) throw notFound('trip_not_found');
        }

        const submission = await tx.checklistSubmission.create({
          data: {
            tenantId: user.tenantId,
            templateId: template.id,
            templateVersion: input.templateVersion,
            templateSnapshot: { name: template.name, version: input.templateVersion, ...(schema as object) } as Prisma.InputJsonValue,
            vehicleId: vehicle.id,
            driverId: user.userId,
            kind: input.kind,
            status: evaluation.status,
            answers: input.answers as Prisma.InputJsonValue,
            odometerKm: evaluation.odometerKm,
            fuelLevelPercent: evaluation.fuelLevelPercent,
            nonCompliantCount: evaluation.nonCompliantCount,
            criticalFailCount: evaluation.criticalFailCount,
            signatureKey,
            startedAt: new Date(input.start.timestampUtc),
            startLatitude: input.start.latitude,
            startLongitude: input.start.longitude,
            startAccuracyM: input.start.accuracyM,
            startTimezone: input.start.timezone,
            startAddress,
            completedAt: new Date(input.end.timestampUtc),
            endLatitude: input.end.latitude,
            endLongitude: input.end.longitude,
            endAccuracyM: input.end.accuracyM,
            endTimezone: input.end.timezone,
            endAddress,
            ...vehicleGps,
            clientSubmissionId: input.clientSubmissionId,
            capturedOffline: input.capturedOffline,
            deviceInfo: input.deviceInfo as Prisma.InputJsonValue,
          },
        });

        // Vincula las evidencias al envío (auditoría: qué foto respalda qué respuesta).
        for (const [questionId, keys] of photoKeys) {
          await tx.attachment.updateMany({ where: { tenantId: user.tenantId, storageKey: { in: keys } }, data: { submissionId: submission.id, questionId } });
        }
        if (signatureKey) {
          await tx.attachment.updateMany({ where: { tenantId: user.tenantId, storageKey: signatureKey }, data: { submissionId: submission.id } });
        }

        if (evaluation.odometerKm !== null && evaluation.odometerKm > fresh.currentOdometerKm) {
          await tx.vehicle.update({ where: { id: vehicle.id }, data: { currentOdometerKm: evaluation.odometerKm, odometerUpdatedAt: new Date() } });
        }

        let alertId: string | null = null;
        if (evaluation.nonCompliantCount > 0) {
          const critical = evaluation.criticalFailCount > 0;
          const failedItems = evaluation.failedItems.map((f) => ({
            questionId: f.questionId,
            sectionTitle: labels.get(f.questionId)?.section ?? null,
            label: labels.get(f.questionId)?.label ?? f.questionId,
            isCritical: f.isCritical,
            comment: f.comment ?? null,
            photoKeys: input.answers[f.questionId]?.photoKeys ?? [],
          }));
          const alert = await tx.maintenanceAlert.create({
            data: {
              tenantId: user.tenantId,
              vehicleId: vehicle.id,
              submissionId: submission.id,
              tripId: tripToClose?.id ?? null,
              source: critical ? 'CRITICAL_CHECKLIST_FAILURE' : 'CHECKLIST_OBSERVATION',
              severity: critical ? 'CRITICAL' : 'MEDIUM',
              title: critical ? `Falla crítica en ${vehicle.identifier}: vehículo bloqueado` : `Observaciones en checklist de ${vehicle.identifier}`,
              description: failedItems.map((f) => `${f.label}: ${f.comment ?? ''}`).join('\n').slice(0, 5000),
              failedItems: failedItems as Prisma.InputJsonValue,
              blocksVehicle: critical,
              dedupeKey: `submission:${submission.id}`,
              reportedById: user.userId,
            },
          });
          alertId = alert.id;
        }

        if (input.kind === 'PRE_TRIP' && evaluation.status !== 'REJECTED_CRITICAL') {
          await tx.trip.create({
            data: {
              tenantId: user.tenantId,
              vehicleId: vehicle.id,
              driverId: user.userId,
              preTripSubmissionId: submission.id,
              startedAt: submission.completedAt,
              startLatitude: input.end.latitude,
              startLongitude: input.end.longitude,
              startAddress: endAddress,
              startOdometerKm: evaluation.odometerKm ?? fresh.currentOdometerKm,
            },
          });
        }
        if (tripToClose && tripToClose.status === 'IN_PROGRESS') {
          const endOdometer = Math.max(evaluation.odometerKm ?? fresh.currentOdometerKm, tripToClose.startOdometerKm);
          await tx.trip.update({
            where: { id: tripToClose.id },
            data: {
              status: 'COMPLETED',
              postTripSubmissionId: submission.id,
              endedAt: submission.completedAt,
              endLatitude: input.end.latitude,
              endLongitude: input.end.longitude,
              endAddress,
              endOdometerKm: endOdometer,
            },
          });
        }
        await recomputeVehicleStatus(tx, user.tenantId, vehicle.id);
        return { submission, alertId };
      });

      if (alertId) this.notifier.notify(alertId);
      return this.resultOf(submission);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const target = String((e.meta as { target?: unknown })?.target ?? '');
        // Carrera entre dos reenvíos del mismo checklist: devuelve el que ganó.
        if (target.includes('client_submission_id')) {
          const winner = await this.prisma.checklistSubmission.findUnique({
            where: { tenantId_clientSubmissionId: { tenantId: user.tenantId, clientSubmissionId: input.clientSubmissionId } },
          });
          if (winner) return this.resultOf(winner);
        }
        throw conflict('trip_already_in_progress');
      }
      throw e;
    }
  }

  private checkTimes(input: SubmitInput): void {
    const start = Date.parse(input.start.timestampUtc);
    const end = Date.parse(input.end.timestampUtc);
    if (end < start) throw unprocessable('invalid_timestamps', undefined, 'El fin no puede ser anterior al inicio');
    if (end > Date.now() + CLOCK_SKEW_MS) throw unprocessable('invalid_timestamps', undefined, 'Fecha en el futuro: revisa el reloj del teléfono');
  }

  /** Versión publicada que llenó el conductor; la plantilla debe ser de su empresa o global. */
  private async templateVersion(tenantId: string, templateId: string, version: number) {
    const template = await this.prisma.checklistTemplate.findFirst({ where: { id: templateId, OR: [{ tenantId }, { tenantId: null }] } });
    if (!template) throw notFound('template_not_found');
    const v = await this.prisma.checklistTemplateVersion.findUnique({ where: { templateId_version: { templateId, version } } });
    if (!v) throw unprocessable('template_version_not_found');
    return { template: { id: template.id, name: v.name }, schema: templateSchema.parse(v.schema) as ChecklistTemplateSchema };
  }

  private collectKeys(schema: ChecklistTemplateSchema, answers: AnswerMap) {
    const photoKeys = new Map<string, string[]>();
    let signatureKey: string | null = null;
    for (const { question } of iterateQuestions(schema)) {
      const a = answers[question.id];
      if (!a) continue;
      if (a.photoKeys?.length) photoKeys.set(question.id, a.photoKeys);
      if (question.type === 'signature' && typeof a.value === 'string' && !a.value.startsWith('typed:')) signatureKey = a.value;
    }
    return { photoKeys, signatureKey };
  }

  /** Las claves deben corresponder a archivos ya subidos por esta empresa (nada de `local:` ni ajenos). */
  private async checkAttachments(tenantId: string, photoKeys: Map<string, string[]>, signatureKey: string | null) {
    const keys = [...new Set([...[...photoKeys.values()].flat(), ...(signatureKey ? [signatureKey] : [])])];
    if (keys.length === 0) return;
    const bad = keys.filter((k) => !StorageService.isSafeKey(k));
    if (bad.length) throw unprocessable('evidence_not_uploaded', { keys: bad }, 'Hay evidencias que aún no se subieron');
    const found = await this.prisma.attachment.findMany({ where: { tenantId, storageKey: { in: keys } }, select: { storageKey: true } });
    if (found.length !== keys.length) {
      const have = new Set(found.map((f) => f.storageKey));
      throw unprocessable('evidence_not_uploaded', { keys: keys.filter((k) => !have.has(k)) });
    }
  }

  /** Cruce teléfono ↔ GPS del vehículo (si la telemetría es reciente respecto del inicio). */
  private vehicleGps(vehicle: Vehicle, start: GeoFixInput) {
    if (vehicle.lastKnownLatitude === null || vehicle.lastKnownLongitude === null || !vehicle.lastKnownAt) return {};
    if (Math.abs(vehicle.lastKnownAt.getTime() - Date.parse(start.timestampUtc)) > VEHICLE_GPS_MAX_AGE_MS) return {};
    return {
      vehicleGpsLatitude: vehicle.lastKnownLatitude,
      vehicleGpsLongitude: vehicle.lastKnownLongitude,
      vehicleGpsRecordedAt: vehicle.lastKnownAt,
      phoneToVehicleDistanceM: haversineM(start.latitude, start.longitude, vehicle.lastKnownLatitude, vehicle.lastKnownLongitude),
    };
  }

  private async resultOf(s: ChecklistSubmission) {
    const [vehicle, trip, alert] = await Promise.all([
      this.prisma.vehicle.findUniqueOrThrow({ where: { id: s.vehicleId }, select: { status: true } }),
      this.prisma.trip.findFirst({ where: { tenantId: s.tenantId, OR: [{ preTripSubmissionId: s.id }, { postTripSubmissionId: s.id }] } }),
      this.prisma.maintenanceAlert.findFirst({ where: { tenantId: s.tenantId, submissionId: s.id } }),
    ]);
    return {
      submission: serializeSubmission(s),
      vehicleStatus: vehicle.status,
      trip: trip ? serializeTrip(trip) : null,
      alert: alert ? serializeAlert(alert) : null,
    };
  }

  // --- Consulta y revisión ------------------------------------------------------------------
  async list(user: TenantPrincipal, filter: { vehicleId?: string; driverId?: string; mine?: boolean; status?: string[]; from?: string; to?: string; limit: number; offset: number }) {
    if (filter.vehicleId && !canSeeVehicle(user, filter.vehicleId)) return { items: [], total: 0 };
    const where: Prisma.ChecklistSubmissionWhereInput = {
      tenantId: user.tenantId,
      ...(user.role === 'WORKER' || filter.mine ? { driverId: user.userId } : filter.driverId ? { driverId: filter.driverId } : {}),
      vehicleId: filter.vehicleId ?? vehicleFilter(user),
      ...(filter.status?.length ? { status: { in: filter.status as ChecklistSubmission['status'][] } } : {}),
      ...(filter.from || filter.to ? { completedAt: { ...(filter.from ? { gte: new Date(filter.from) } : {}), ...(filter.to ? { lte: new Date(filter.to) } : {}) } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.checklistSubmission.findMany({ where, orderBy: { completedAt: 'desc' }, take: filter.limit, skip: filter.offset }),
      this.prisma.checklistSubmission.count({ where }),
    ]);
    return { items: items.map(serializeSubmission), total };
  }

  async get(user: TenantPrincipal, id: string) {
    const s = await this.prisma.checklistSubmission.findFirst({
      where: { id, tenantId: user.tenantId, vehicleId: vehicleFilter(user), ...(user.role === 'WORKER' ? { driverId: user.userId } : {}) },
    });
    if (!s) throw notFound();
    return serializeSubmission(s);
  }

  async review(user: TenantPrincipal, id: string, notes: string | null) {
    const s = await this.prisma.checklistSubmission.findFirst({ where: { id, tenantId: user.tenantId, vehicleId: vehicleFilter(user) } });
    if (!s) throw notFound();
    const updated = await this.prisma.checklistSubmission.update({
      where: { id },
      data: { reviewedById: user.userId, reviewedAt: new Date(), reviewNotes: notes },
    });
    return serializeSubmission(updated);
  }
}

