import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';

async function bootstrap(): Promise<void> {
  // Carga apps/api/.env antes de validar la configuración (en producción las variables vienen del entorno).
  try {
    process.loadEnvFile('.env');
  } catch {
    /* sin archivo .env */
  }
  const { env } = await import('./config/env');
  const config = env(); // valida o aborta con un mensaje claro
  const { AppModule } = await import('./app.module');
  const { HttpExceptionFilter } = await import('./common/http-exception.filter');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  // Todas las rutas versionadas bajo /api/v1 (consumidas por la web y las apps móviles).
  app.setGlobalPrefix('api/v1');
  app.useBodyParser('json', { limit: '2mb', strict: false });
  app.useBodyParser('urlencoded', { extended: false, limit: '64kb' });
  app.set('trust proxy', config.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-site' } }));
  const origins = config.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
  app.enableCors({
    // Las apps Capacitor usan estos orígenes; sin Origin (apps nativas, servidores) no aplica CORS.
    origin: [...origins, 'capacitor://localhost', 'https://localhost'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept'],
    maxAge: 600,
  });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();

  await app.listen(config.PORT);
  Logger.log(`API escuchando en http://localhost:${config.PORT}/api/v1`, 'Bootstrap');
}

void bootstrap().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
