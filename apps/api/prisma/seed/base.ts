/**
 * Catálogo base de la plataforma, sin usuarios ni empresas: planes comerciales, plantillas
 * globales de checklist y textos legales vigentes. Lo necesita toda instalación (también la
 * de producción, que no carga datos demo) y se ejecuta en cada arranque de la API.
 *
 * Solo CREA lo que falta: nunca pisa lo que el dueño de la plataforma haya editado
 * (precios, nombres de planes, plantillas globales).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma, type PrismaClient, VehicleType } from '@prisma/client';
import { parseTemplateSchema } from '../../src/checklists/template-schema';
import { SEED_IDS } from './ids';
import { seedLegalDocuments } from './legal';

export function loadTemplate(file: string): Prisma.InputJsonValue {
  const raw: unknown = JSON.parse(readFileSync(join(__dirname, 'templates', file), 'utf8'));
  // Valida contra el esquema zod y guarda la versión normalizada (con defaults explícitos).
  return parseTemplateSchema(raw) as unknown as Prisma.InputJsonValue;
}

/** Planes que se ofrecen al crear un cliente (la demo usa uno de ellos durante N días). Precios en CLP sin IVA. */
export const BASE_PLANS = [
  { id: SEED_IDS.plans.standard, code: 'standard', name: 'Plan Básico', monthlyPrice: 49_000, pricePerVehicle: 4_500, includedVehicles: 5, maxVehicles: 10, maxUsers: 20, features: [] as string[] },
  { id: SEED_IDS.plans.professional, code: 'professional', name: 'Plan Pro', monthlyPrice: 129_000, pricePerVehicle: 3_500, includedVehicles: 20, maxVehicles: 50, maxUsers: 100, features: ['expenses', 'powerbi', 'gps', 'driver_scoring'] },
];

export function globalTemplates() {
  return [
    {
      id: SEED_IDS.templates.globalLightVehicle,
      code: 'LIGHT_VEHICLE',
      name: 'Vehículo Liviano',
      description: 'Checklist pre-operacional para autos, camionetas y furgones.',
      vehicleTypes: [VehicleType.LIGHT_VEHICLE, VehicleType.PICKUP, VehicleType.VAN],
      schema: loadTemplate('light-vehicle.json'),
    },
    {
      id: SEED_IDS.templates.globalCargoTruck,
      code: 'CARGO_TRUCK',
      name: 'Camión de Carga',
      description: 'Checklist pre-operacional para camiones rígidos y tracto-camiones con remolque.',
      vehicleTypes: [VehicleType.CARGO_TRUCK, VehicleType.TRACTOR_TRAILER],
      schema: loadTemplate('cargo-truck.json'),
    },
  ];
}

export async function seedBase(prisma: PrismaClient): Promise<void> {
  for (const { id, ...plan } of BASE_PLANS) {
    const data = { ...plan, currency: 'CLP', taxRate: new Prisma.Decimal('0.19'), isActive: true };
    await prisma.plan.upsert({ where: { code: plan.code }, create: { id, ...data }, update: {} });
  }

  // Plantillas globales: solo si la plataforma aún no tiene ninguna (el dueño puede borrarlas o cambiarlas).
  if ((await prisma.checklistTemplate.count({ where: { tenantId: null } })) === 0) {
    const now = new Date();
    for (const tpl of globalTemplates()) {
      await prisma.checklistTemplate.create({
        data: {
          id: tpl.id,
          tenantId: null,
          code: tpl.code,
          name: tpl.name,
          description: tpl.description,
          kind: 'PRE_TRIP',
          vehicleTypes: tpl.vehicleTypes,
          status: 'PUBLISHED',
          version: 1,
          schema: tpl.schema,
          publishedAt: now,
          versions: { create: { version: 1, name: tpl.name, schema: tpl.schema } },
        },
      });
    }
  }

  await seedLegalDocuments(prisma);
}
