/**
 * Seed de datos demo de ControlFlota SaaS.
 *
 * Crea (o actualiza, si ya existen):
 *   - 2 plantillas GLOBALES predefinidas: Vehículo Liviano y Camión de Carga.
 *   - 1 Superadmin de la plataforma.
 *   - 1 empresa demo con configuración regional, sus copias heredadas de las plantillas,
 *     1 Admin, 1 Subadmin, 2 Trabajadores, 3 vehículos con documentos y asignaciones.
 *
 * Es idempotente: usa IDs fijos y `upsert`, así que puede ejecutarse varias veces
 * (`npm run db:seed`) sin duplicar datos. Volver a ejecutarlo restablece los datos demo
 * y la contraseña de los usuarios demo.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import { Prisma, PrismaClient, UserRole, VehicleDocumentType, VehicleType } from '@prisma/client';
import { parseTemplateSchema } from '../src/checklists/template-schema';
import { SEED_IDS } from './seed/ids';
import { seedLegal } from './seed/legal';

const prisma = new PrismaClient();

const BCRYPT_ROUNDS = 12;
const DAY_MS = 24 * 60 * 60 * 1000;

function loadTemplate(file: string): Prisma.InputJsonValue {
  const raw: unknown = JSON.parse(readFileSync(join(__dirname, 'seed', 'templates', file), 'utf8'));
  // Valida contra el esquema zod y guarda la versión normalizada (con defaults explícitos).
  return parseTemplateSchema(raw) as unknown as Prisma.InputJsonValue;
}

/** Fecha (solo día, UTC) a `days` días de hoy. */
function daysFromToday(days: number): Date {
  const d = new Date(Date.now() + days * DAY_MS);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** Versión publicada inmutable (v1) de una plantilla del seed. */
async function upsertVersion(tx: Prisma.TransactionClient, templateId: string, name: string, schema: Prisma.InputJsonValue, publishedById: string) {
  await tx.checklistTemplateVersion.upsert({
    where: { templateId_version: { templateId, version: 1 } },
    create: { templateId, version: 1, name, schema, publishedById },
    update: { name, schema },
  });
}

/** Mes `offset` relativo al actual: [inicio, fin] como fechas UTC sin hora. */
function monthRange(offset: number): [Date, Date] {
  const now = new Date();
  return [new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)), new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset + 1, 0))];
}

async function seedInvoices(tx: Prisma.TransactionClient, tenantId: string, createdById: string) {
  // Plan Profesional: 129.000 + IVA 19 % = 153.510 CLP (3 vehículos, dentro de los 20 incluidos).
  const subtotal = new Prisma.Decimal(129_000);
  const taxAmount = new Prisma.Decimal(24_510);
  const total = subtotal.add(taxAmount);
  const lines = [{ description: 'Plan Profesional', quantity: 1, unitPrice: 129_000, amount: 129_000 }];
  const [prevStart, prevEnd] = monthRange(-1);
  const [curStart, curEnd] = monthRange(0);
  const issuedPrev = new Date(prevStart.getTime() + DAY_MS);
  const paidPrev = new Date(prevStart.getTime() + 8 * DAY_MS);

  await tx.invoice.upsert({
    where: { id: SEED_IDS.invoices.paid },
    create: {
      id: SEED_IDS.invoices.paid, tenantId, number: 'CF-DEMO-000001', status: 'PAID', currency: 'CLP', periodStart: prevStart, periodEnd: prevEnd,
      lines, subtotal, taxAmount, total, amountPaid: total, issuedAt: issuedPrev, dueAt: new Date(issuedPrev.getTime() + 15 * DAY_MS), paidAt: paidPrev, createdById,
    },
    update: {},
  });
  const hasPayment = await tx.payment.count({ where: { invoiceId: SEED_IDS.invoices.paid } });
  if (!hasPayment) {
    await tx.payment.create({ data: { tenantId, invoiceId: SEED_IDS.invoices.paid, amount: total, currency: 'CLP', method: 'BANK_TRANSFER', reference: 'TRX-DEMO-001', paidAt: paidPrev, recordedById: createdById } });
  }
  const issuedCur = new Date(curStart.getTime() + DAY_MS);
  await tx.invoice.upsert({
    where: { id: SEED_IDS.invoices.open },
    create: {
      id: SEED_IDS.invoices.open, tenantId, number: 'CF-DEMO-000002', status: 'ISSUED', currency: 'CLP', periodStart: curStart, periodEnd: curEnd,
      lines, subtotal, taxAmount, total, issuedAt: issuedCur, dueAt: new Date(issuedCur.getTime() + 15 * DAY_MS), createdById,
    },
    update: {},
  });
}

interface SeedUser {
  id: string;
  role: UserRole;
  email: string;
  firstName: string;
  lastName: string;
  phone?: string;
  nationalId?: string;
  driverLicenseNumber?: string;
  driverLicenseClass?: string;
  driverLicenseExpiresAt?: Date;
}

async function main(): Promise<void> {
  const password = process.env.SEED_DEFAULT_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('Define SEED_DEFAULT_PASSWORD (mínimo 8 caracteres) en apps/api/.env antes de ejecutar el seed.');
  }
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const now = new Date();

  const lightVehicleSchema = loadTemplate('light-vehicle.json');
  const cargoTruckSchema = loadTemplate('cargo-truck.json');

  await prisma.$transaction(
    async (tx) => {
      // ---------------------------------------------------------------------
      // 1. Superadmin (sin tenant)
      // ---------------------------------------------------------------------
      const superadminData = {
        role: UserRole.SUPERADMIN,
        tenantId: null,
        passwordHash,
        firstName: 'Sofía',
        lastName: 'Plataforma',
        locale: 'es' as const,
        isActive: true,
      };
      const superadmin = await tx.user.upsert({
        where: { email: 'superadmin@controlflota.example' },
        create: { id: SEED_IDS.users.superadmin, email: 'superadmin@controlflota.example', ...superadminData },
        update: superadminData,
      });

      // ---------------------------------------------------------------------
      // 1b. Planes comerciales (precios demo en CLP, sin IVA)
      // ---------------------------------------------------------------------
      const plans = [
        { id: SEED_IDS.plans.standard, code: 'standard', name: 'Estándar', monthlyPrice: 49_000, pricePerVehicle: 4_500, includedVehicles: 5, maxVehicles: 10, maxUsers: 20, features: [] as string[] },
        { id: SEED_IDS.plans.professional, code: 'professional', name: 'Profesional', monthlyPrice: 129_000, pricePerVehicle: 3_500, includedVehicles: 20, maxVehicles: 50, maxUsers: 100, features: ['powerbi', 'driver_scoring'] },
      ];
      for (const { id, ...plan } of plans) {
        const data = { ...plan, currency: 'CLP', taxRate: new Prisma.Decimal('0.19'), isActive: true };
        await tx.plan.upsert({ where: { code: plan.code }, create: { id, ...data }, update: data });
      }

      // ---------------------------------------------------------------------
      // 2. Plantillas globales predefinidas (tenant_id NULL)
      // ---------------------------------------------------------------------
      const globalTemplates = [
        {
          id: SEED_IDS.templates.globalLightVehicle,
          code: 'LIGHT_VEHICLE',
          name: 'Vehículo Liviano',
          description: 'Checklist pre-operacional para autos, camionetas y furgones.',
          vehicleTypes: [VehicleType.LIGHT_VEHICLE, VehicleType.PICKUP, VehicleType.VAN],
          schema: lightVehicleSchema,
        },
        {
          id: SEED_IDS.templates.globalCargoTruck,
          code: 'CARGO_TRUCK',
          name: 'Camión de Carga',
          description: 'Checklist pre-operacional para camiones rígidos y tracto-camiones con remolque.',
          vehicleTypes: [VehicleType.CARGO_TRUCK, VehicleType.TRACTOR_TRAILER],
          schema: cargoTruckSchema,
        },
      ];

      for (const tpl of globalTemplates) {
        const data = {
          tenantId: null,
          code: tpl.code,
          name: tpl.name,
          description: tpl.description,
          kind: 'PRE_TRIP' as const,
          vehicleTypes: tpl.vehicleTypes,
          status: 'PUBLISHED' as const,
          version: 1,
          schema: tpl.schema,
          createdById: superadmin.id,
          publishedAt: now,
        };
        await tx.checklistTemplate.upsert({ where: { id: tpl.id }, create: { id: tpl.id, ...data }, update: data });
        await upsertVersion(tx, tpl.id, tpl.name, tpl.schema, superadmin.id);
      }

      // ---------------------------------------------------------------------
      // 3. Empresa demo
      // ---------------------------------------------------------------------
      const tenantData = {
        name: 'Transportes Andinos Demo',
        legalName: 'Transportes Andinos Demo SpA',
        taxId: '76.123.456-7',
        countryCode: 'CL',
        status: 'ACTIVE' as const,
        plan: 'professional',
        currentPeriodEndsAt: monthRange(1)[0], // Fin del periodo = inicio del mes siguiente (el último día del mes también es del periodo)
        maxVehicles: 50,
        maxUsers: 100,
        defaultLocale: 'es' as const,
        timezone: 'America/Santiago',
        distanceUnit: 'KM' as const,
        volumeUnit: 'LITERS' as const,
        vehicleIdentifierLabel: 'Patente',
        settings: {
          subadminPermissions: [
            'dashboard.view',
            'trips.view',
            'submissions.view',
            'submissions.review',
            'alerts.manage',
            'maintenance.close',
            'assignments.write',
            'vehicles.write',
            'documents.review',
            'drivers.scoring',
          ],
        },
        suspendedAt: null,
        suspendedReason: null,
      };
      const tenant = await tx.tenant.upsert({
        where: { slug: 'transportes-andinos-demo' },
        create: { id: SEED_IDS.tenant, slug: 'transportes-andinos-demo', ...tenantData },
        update: tenantData,
      });

      // ---------------------------------------------------------------------
      // 4. Usuarios de la empresa
      // ---------------------------------------------------------------------
      const tenantUsers: SeedUser[] = [
        {
          id: SEED_IDS.users.admin,
          role: UserRole.ADMIN,
          email: 'admin@transportes-andinos.example',
          firstName: 'Carolina',
          lastName: 'Muñoz',
          phone: '+56911110001',
          nationalId: '12.345.678-5',
        },
        {
          id: SEED_IDS.users.subadmin,
          role: UserRole.SUBADMIN,
          email: 'supervisor@transportes-andinos.example',
          firstName: 'Andrés',
          lastName: 'Rojas',
          phone: '+56911110002',
          nationalId: '13.456.789-0',
        },
        {
          id: SEED_IDS.users.worker1,
          role: UserRole.WORKER,
          email: 'conductor1@transportes-andinos.example',
          firstName: 'Juan',
          lastName: 'Pérez',
          phone: '+56911110003',
          nationalId: '15.678.901-2',
          driverLicenseNumber: '15678901',
          driverLicenseClass: 'B',
          driverLicenseExpiresAt: daysFromToday(540),
        },
        {
          id: SEED_IDS.users.worker2,
          role: UserRole.WORKER,
          email: 'conductor2@transportes-andinos.example',
          firstName: 'Marcela',
          lastName: 'González',
          phone: '+56911110004',
          nationalId: '16.789.012-3',
          driverLicenseNumber: '16789012',
          driverLicenseClass: 'A5',
          driverLicenseExpiresAt: daysFromToday(25), // Por vencer: alimenta el KPI de vencimientos
        },
      ];

      for (const u of tenantUsers) {
        const { id, email, ...profile } = u;
        const data = { ...profile, tenantId: tenant.id, passwordHash, locale: 'es' as const, isActive: true };
        await tx.user.upsert({ where: { email }, create: { id, email, ...data }, update: data });
      }

      // ---------------------------------------------------------------------
      // 5. Plantillas heredadas por la empresa (clones editables de las globales)
      // ---------------------------------------------------------------------
      const tenantTemplateIds = {
        LIGHT_VEHICLE: SEED_IDS.templates.tenantLightVehicle,
        CARGO_TRUCK: SEED_IDS.templates.tenantCargoTruck,
      } as const;

      for (const tpl of globalTemplates) {
        const id = tenantTemplateIds[tpl.code as keyof typeof tenantTemplateIds];
        const data = {
          tenantId: tenant.id,
          code: tpl.code,
          name: tpl.name,
          description: tpl.description,
          kind: 'PRE_TRIP' as const,
          vehicleTypes: tpl.vehicleTypes,
          status: 'PUBLISHED' as const,
          version: 1,
          schema: tpl.schema,
          sourceTemplateId: tpl.id,
          createdById: SEED_IDS.users.admin,
          publishedAt: now,
        };
        await tx.checklistTemplate.upsert({ where: { id }, create: { id, ...data }, update: data });
        await upsertVersion(tx, id, tpl.name, tpl.schema, SEED_IDS.users.admin);
      }

      // ---------------------------------------------------------------------
      // 6. Grupos (clientes finales B2B) y vehículos
      // ---------------------------------------------------------------------
      for (const g of [
        { id: SEED_IDS.groups.pedrito, name: 'Verduras Pedrito', kind: 'CLIENT' as const, clientTaxId: '76123456-0', notes: 'Reparto de verduras en Santiago' },
        { id: SEED_IDS.groups.minera, name: 'Minera Los Andes', kind: 'CLIENT' as const, clientTaxId: null, notes: null },
      ]) {
        const { id, ...data } = g;
        await tx.vehicleGroup.upsert({ where: { id }, create: { id, tenantId: tenant.id, ...data }, update: { ...data, archivedAt: null } });
      }
      const vehicles = [
        {
          id: SEED_IDS.vehicles.hilux,
          identifier: 'RKTB-21',
          vin: 'MR0FA3CD5N0012345',
          brand: 'Toyota',
          model: 'Hilux 2.4 4x4',
          year: 2022,
          type: VehicleType.PICKUP,
          color: 'Blanco',
          currentOdometerKm: 48_250,
          fuelCapacityLiters: new Prisma.Decimal(80),
          defaultTemplateId: tenantTemplateIds.LIGHT_VEHICLE,
          externalGpsProvider: null,
          externalGpsId: null,
          groupId: SEED_IDS.groups.pedrito,
          unitLabel: 'Camión 1',
        },
        {
          id: SEED_IDS.vehicles.navara,
          identifier: 'SFGH-58',
          vin: '3N6CD33B9PK801234',
          brand: 'Nissan',
          model: 'Navara NP300',
          year: 2023,
          type: VehicleType.PICKUP,
          color: 'Gris',
          currentOdometerKm: 21_730,
          fuelCapacityLiters: new Prisma.Decimal(80),
          defaultTemplateId: tenantTemplateIds.LIGHT_VEHICLE,
          externalGpsProvider: null,
          externalGpsId: null,
          groupId: null,
          unitLabel: null,
        },
        {
          id: SEED_IDS.vehicles.volvo,
          identifier: 'PZLW-90',
          vin: 'YV2RT40A8LB123456',
          brand: 'Volvo',
          model: 'FH 460 6x2',
          year: 2020,
          type: VehicleType.CARGO_TRUCK,
          color: 'Rojo',
          currentOdometerKm: 312_480,
          fuelCapacityLiters: new Prisma.Decimal(600),
          defaultTemplateId: tenantTemplateIds.CARGO_TRUCK,
          externalGpsProvider: 'traccar',
          externalGpsId: '357073291234567', // IMEI del equipo GPS
          groupId: SEED_IDS.groups.minera,
          unitLabel: 'Móvil Norte 1',
        },
      ];

      for (const v of vehicles) {
        const { id, ...rest } = v;
        const data = {
          ...rest,
          tenantId: tenant.id,
          status: 'OPERATIONAL' as const,
          odometerUpdatedAt: now,
          archivedAt: null,
        };
        await tx.vehicle.upsert({ where: { id }, create: { id, ...data }, update: data });
      }

      // ---------------------------------------------------------------------
      // 7. Documentos de vehículos (uno por vencer para el KPI de alertas)
      // ---------------------------------------------------------------------
      const documents = [
        { id: SEED_IDS.documents.hiluxInsurance, vehicleId: SEED_IDS.vehicles.hilux, type: VehicleDocumentType.INSURANCE, number: 'SOAP-2026-118822', expiresIn: 180 },
        { id: SEED_IDS.documents.hiluxInspection, vehicleId: SEED_IDS.vehicles.hilux, type: VehicleDocumentType.TECHNICAL_INSPECTION, number: 'RT-55821', expiresIn: 12 },
        // La revisión de gases es un certificado aparte (en la RM las camionetas de empresas la hacen cada 6 meses).
        { id: SEED_IDS.documents.hiluxEmissions, vehicleId: SEED_IDS.vehicles.hilux, type: VehicleDocumentType.EMISSIONS, number: 'EG-55821', expiresIn: 12 },
        { id: SEED_IDS.documents.navaraInsurance, vehicleId: SEED_IDS.vehicles.navara, type: VehicleDocumentType.INSURANCE, number: 'SOAP-2026-118823', expiresIn: 180 },
        { id: SEED_IDS.documents.navaraRegistration, vehicleId: SEED_IDS.vehicles.navara, type: VehicleDocumentType.REGISTRATION, number: 'PC-2026-77310', expiresIn: 150 },
        { id: SEED_IDS.documents.volvoInsurance, vehicleId: SEED_IDS.vehicles.volvo, type: VehicleDocumentType.INSURANCE, number: 'SOAP-2026-118824', expiresIn: 180 },
        { id: SEED_IDS.documents.volvoInspection, vehicleId: SEED_IDS.vehicles.volvo, type: VehicleDocumentType.TECHNICAL_INSPECTION, number: 'RT-90412', expiresIn: 75 },
        { id: SEED_IDS.documents.volvoEmissions, vehicleId: SEED_IDS.vehicles.volvo, type: VehicleDocumentType.EMISSIONS, number: 'EG-90412', expiresIn: 75 },
        { id: SEED_IDS.documents.volvoPermit, vehicleId: SEED_IDS.vehicles.volvo, type: VehicleDocumentType.OPERATING_PERMIT, number: 'MTT-CARGA-4471', expiresIn: 300 },
      ];

      for (const d of documents) {
        const data = {
          tenantId: tenant.id,
          vehicleId: d.vehicleId,
          type: d.type,
          number: d.number,
          issuedAt: daysFromToday(d.expiresIn - 365),
          expiresAt: daysFromToday(d.expiresIn),
        };
        await tx.vehicleDocument.upsert({ where: { id: d.id }, create: { id: d.id, ...data }, update: data });
      }

      // ---------------------------------------------------------------------
      // 8. Asignaciones: la Hilux la comparten ambos conductores en turnos distintos.
      // ---------------------------------------------------------------------
      const assignments = [
        { id: SEED_IDS.assignments.w1Hilux, vehicleId: SEED_IDS.vehicles.hilux, driverId: SEED_IDS.users.worker1, shiftLabel: 'Turno día' },
        { id: SEED_IDS.assignments.w1Navara, vehicleId: SEED_IDS.vehicles.navara, driverId: SEED_IDS.users.worker1, shiftLabel: null },
        { id: SEED_IDS.assignments.w2Volvo, vehicleId: SEED_IDS.vehicles.volvo, driverId: SEED_IDS.users.worker2, shiftLabel: null },
        { id: SEED_IDS.assignments.w2Hilux, vehicleId: SEED_IDS.vehicles.hilux, driverId: SEED_IDS.users.worker2, shiftLabel: 'Turno noche' },
      ];

      for (const a of assignments) {
        const data = {
          tenantId: tenant.id,
          vehicleId: a.vehicleId,
          driverId: a.driverId,
          shiftLabel: a.shiftLabel,
          assignedById: SEED_IDS.users.admin,
          unassignedAt: null,
        };
        await tx.vehicleAssignment.upsert({ where: { id: a.id }, create: { id: a.id, ...data }, update: data });
      }

      // ---------------------------------------------------------------------
      // 9. Facturación demo: el mes pasado pagado y el actual emitido (por cobrar)
      // ---------------------------------------------------------------------
      await seedInvoices(tx, tenant.id, superadmin.id);
    },
    { timeout: 30_000 },
  );

  // Documentos legales vigentes y aceptación de los usuarios demo.
  await seedLegal(prisma);

  const [tenants, users, vehicles, templates, assignments] = await Promise.all([
    prisma.tenant.count(),
    prisma.user.count(),
    prisma.vehicle.count(),
    prisma.checklistTemplate.count(),
    prisma.vehicleAssignment.count({ where: { unassignedAt: null } }),
  ]);
  const legalAcceptances = await prisma.legalAcceptance.count();

  console.log('\n✅ Seed completado');
  console.log(`   Empresas: ${tenants} · Usuarios: ${users} · Vehículos: ${vehicles} · Plantillas: ${templates} · Asignaciones vigentes: ${assignments} · Aceptaciones legales: ${legalAcceptances}`);
  console.log('\n   Usuarios demo (misma contraseña: SEED_DEFAULT_PASSWORD)');
  console.table([
    { rol: 'SUPERADMIN', email: 'superadmin@controlflota.example' },
    { rol: 'ADMIN', email: 'admin@transportes-andinos.example' },
    { rol: 'SUBADMIN', email: 'supervisor@transportes-andinos.example' },
    { rol: 'WORKER', email: 'conductor1@transportes-andinos.example' },
    { rol: 'WORKER', email: 'conductor2@transportes-andinos.example' },
  ]);
}

main()
  .catch((error: unknown) => {
    console.error('❌ Error en el seed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
