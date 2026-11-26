import { Controller, Get, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { notFound } from '../common/api-error';
import { Public, Roles, SkipLegalCheck, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { DataRetentionService } from './data-retention.service';

@Controller()
export class DataExportController {
  constructor(private readonly retention: DataRetentionService) {}

  /** Fecha de borrado y enlaces de la exportación (Admin de una empresa cancelada, en solo lectura). */
  @Roles('ADMIN')
  @SkipLegalCheck()
  @Get('tenant/data-export')
  info(@TenantUser() user: TenantPrincipal) {
    return this.retention.exportInfo(user.tenantId);
  }

  /**
   * Enlace del correo de exportación: no pide sesión (la empresa puede estar suspendida),
   * va firmado y vence el día del borrado. Redirige a una URL temporal del ZIP.
   */
  @Public()
  @Get('data-export/:token')
  async download(@Param('token') token: string, @Res() res: Response) {
    const url = await this.retention.resolveDownload(token);
    if (!url) throw notFound();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(302, url);
  }
}
