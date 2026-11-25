import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  // Todas las rutas versionadas bajo /api/v1 (consumidas por la web y las apps móviles).
  app.setGlobalPrefix('api/v1');
  app.enableCors();
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  Logger.log(`API escuchando en http://localhost:${port}/api/v1`, 'Bootstrap');
}

void bootstrap();
