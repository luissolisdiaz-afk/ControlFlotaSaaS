import { HttpException } from '@nestjs/common';

/**
 * Error de negocio con código estable. La respuesta JSON siempre tiene la forma
 * `{ code, message, details? }`; la web y las apps traducen `code` (`errors.<code>`).
 */
export class ApiError extends HttpException {
  constructor(
    public readonly code: string,
    status: number,
    message?: string,
    public readonly details?: unknown,
  ) {
    super({ code, message: message ?? code, ...(details !== undefined ? { details } : {}) }, status);
  }
}

export const notFound = (what = 'not_found') => new ApiError(what, 404);
export const forbidden = (code = 'forbidden') => new ApiError(code, 403);
export const conflict = (code: string, message?: string) => new ApiError(code, 409, message);
export const unprocessable = (code: string, details?: unknown, message?: string) => new ApiError(code, 422, message, details);
