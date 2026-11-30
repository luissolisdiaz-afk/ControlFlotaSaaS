/**
 * Carga el catálogo base (planes, plantillas globales y textos legales) sin datos demo.
 * La API lo ejecuta en cada arranque; es idempotente y no pisa lo editado.
 *   npx tsx prisma/seed-base.ts
 */
import { PrismaClient } from '@prisma/client';
import { seedBase } from './seed/base';

const prisma = new PrismaClient();

seedBase(prisma)
  .then(() => console.log('[controlflota] Catálogo base al día (planes, plantillas globales y textos legales).'))
  .catch((error: unknown) => {
    console.error('❌ Error en el catálogo base:', error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
