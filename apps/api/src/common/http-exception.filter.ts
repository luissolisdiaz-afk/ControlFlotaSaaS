import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';

interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

const STATUS_CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  422: 'validation_failed',
  429: 'too_many_requests',
};

/**
 * Traduce cualquier excepción al formato `{ code, message, details? }`.
 * Los errores inesperados se registran con su stack y se responden como 500 genérico
 * (sin filtrar detalles internos al cliente).
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const [status, body] = this.toResponse(exception);

    if (status >= 500) {
      this.logger.error(`${req.method} ${req.originalUrl} -> ${status}`, exception instanceof Error ? exception.stack : String(exception));
    }
    res.status(status).json(body);
  }

  private toResponse(exception: unknown): [number, ErrorBody] {
    if (exception instanceof ZodError) {
      return [422, { code: 'validation_failed', message: 'Datos inválidos', details: exception.issues }];
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();
      if (typeof raw === 'object' && raw !== null && 'code' in raw && typeof raw.code === 'string') {
        return [status, raw as ErrorBody];
      }
      const message =
        typeof raw === 'string' ? raw : typeof raw === 'object' && raw && 'message' in raw ? String((raw as { message: unknown }).message) : exception.message;
      return [status, { code: STATUS_CODES[status] ?? `http_${status}`, message }];
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      // Red de seguridad: los servicios traducen estos casos a códigos propios cuando importa.
      if (exception.code === 'P2002') return [409, { code: 'conflict', message: 'Registro duplicado' }];
      if (exception.code === 'P2025') return [404, { code: 'not_found', message: 'No encontrado' }];
      if (exception.code === 'P2003') return [409, { code: 'conflict', message: 'Referencia inválida' }];
    }
    return [500, { code: 'internal_error', message: 'Error interno' }];
  }
}
