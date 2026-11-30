import {
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  Get,
  Header,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { Public, RequirePermission, Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { parse } from '../common/zod';
import { env } from '../config/env';
import { ApiKeysService, MAX_ACTIVE_KEYS, POWERBI_FEATURE, type ApiKeyPrincipal } from './api-keys.service';
import { DATASET_NAMES, DATASETS, findDataset } from './datasets';
import { buildMetadata, buildServiceDocument, ODataService } from './odata.service';
import { parseQuery } from './odata-query';

type RequestWithKey = Request & { apiKey?: ApiKeyPrincipal };

export const odataBaseUrl = () => `${env().API_PUBLIC_URL.replace(/\/+$/, '')}/api/v1/odata`;

/**
 * Autenticación de la API de reportes con clave de empresa (nunca con el JWT de un usuario):
 * - `Authorization: Basic base64(keyId:secreto)`: lo que usa Power BI / Excel con "Básica".
 * - `Authorization: Bearer keyId.secreto`: scripts e integraciones.
 * Responde 401 con `WWW-Authenticate: Basic` para que Power BI pida las credenciales.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly keys: ApiKeysService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<RequestWithKey>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const header = req.headers.authorization ?? '';
    let keyId = '';
    let secret = '';
    if (/^basic /i.test(header)) {
      const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      if (i > 0) {
        keyId = decoded.slice(0, i).trim();
        secret = decoded.slice(i + 1).trim();
      }
    } else if (/^bearer /i.test(header)) {
      const token = header.slice(7).trim();
      const i = token.indexOf('.');
      if (i > 0) {
        keyId = token.slice(0, i);
        secret = token.slice(i + 1);
      }
    }
    const principal = keyId && secret ? await this.keys.authenticate(keyId, secret, req.ip?.replace(/^::ffff:/, '')) : null;
    if (!principal) {
      res.setHeader('WWW-Authenticate', 'Basic realm="ControlFlota Reportes", charset="UTF-8"');
      throw new ApiError('invalid_api_key', 401, 'Clave de API inválida, vencida o revocada');
    }
    req.apiKey = principal;
    return true;
  }
}

function odataHeaders(res: Response): void {
  res.setHeader('OData-Version', '4.0');
  res.setHeader('Cache-Control', 'no-store');
}

/**
 * Feed OData v4 de solo lectura para Power BI, Excel y otras herramientas de BI.
 * URL para "Obtener datos > Fuente OData": `{API_PUBLIC_URL}/api/v1/odata`.
 * Todo se filtra por la empresa dueña de la clave; ningún parámetro puede cambiarla.
 */
@Controller('odata')
@Public()
@UseGuards(ApiKeyGuard)
export class ODataController {
  constructor(private readonly odata: ODataService) {}

  /** Conjuntos de la clave; la de un supervisor solo recibe los que se pueden acotar a su alcance. */
  private allowed(req: RequestWithKey) {
    const { datasets: names, scope } = req.apiKey!;
    return DATASETS.filter((d) => names.includes(d.name) && (!scope || !!d.scope));
  }

  @Get()
  service(@Req() req: RequestWithKey, @Res({ passthrough: true }) res: Response) {
    odataHeaders(res);
    res.type('application/json; odata.metadata=minimal');
    return buildServiceDocument(odataBaseUrl(), this.allowed(req));
  }

  @Get('$metadata')
  @Header('Content-Type', 'application/xml; charset=utf-8')
  metadata(@Req() req: RequestWithKey, @Res({ passthrough: true }) res: Response) {
    odataHeaders(res);
    return buildMetadata(this.allowed(req));
  }

  @Get(':set/$count')
  async count(@Req() req: RequestWithKey, @Param('set') set: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const ds = this.dataset(req, set);
    odataHeaders(res);
    res.type('text/plain');
    const query = parseQuery(ds, q);
    return String(await this.odata.count(ds, req.apiKey!.tenantId, query, req.apiKey!.scope));
  }

  @Get(':set')
  async collection(@Req() req: RequestWithKey, @Param('set') set: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const ds = this.dataset(req, set);
    const prefer = typeof req.headers.prefer === 'string' ? req.headers.prefer : undefined;
    const query = parseQuery(ds, q, prefer);
    const { tenantId, scope } = req.apiKey!;
    const [page, total] = await Promise.all([this.odata.page(ds, tenantId, query, scope), query.count ? this.odata.count(ds, tenantId, query, scope) : Promise.resolve(null)]);

    odataHeaders(res);
    res.type('application/json; odata.metadata=minimal');
    if (prefer && /odata\.maxpagesize/i.test(prefer)) res.setHeader('Preference-Applied', `odata.maxpagesize=${query.pageSize}`);

    const base = odataBaseUrl();
    const body: Record<string, unknown> = { '@odata.context': `${base}/$metadata#${ds.name}` };
    if (total !== null) body['@odata.count'] = total;
    body.value = page.rows;
    if (page.next) {
      // El nextLink repite las opciones originales (salvo $skip, ya aplicado) más el token.
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(q)) if (typeof v === 'string' && k !== '$skiptoken' && k !== '$skip' && k !== '$top') params.set(k, v);
      params.set('$skiptoken', page.next);
      body['@odata.nextLink'] = `${base}/${ds.name}?${params.toString().replace(/%24/g, '$')}`;
    }
    return body;
  }

  private dataset(req: RequestWithKey, set: string) {
    const ds = findDataset(set);
    if (!ds) throw new ApiError('odata_not_found', 404, `No existe el conjunto de datos "${set}"`);
    if (!this.allowed(req).includes(ds)) throw new ApiError('dataset_not_allowed', 403, `Esta clave no tiene acceso a ${ds.name}`);
    return ds;
  }
}

const createKeySchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    /** Vacío = todos los conjuntos de datos. */
    datasets: z.array(z.enum(DATASET_NAMES as [string, ...string[]])).max(DATASET_NAMES.length).default([]),
    expiresAt: z.string().datetime({ offset: true }).nullish().transform((v) => v ?? null),
  })
  .strict();

/**
 * Gestión de claves de la API de reportes. El Admin ve y revoca todas; el supervisor, solo si
 * el gerente le dio el permiso "reporting.connect", crea y revoca las suyas (que solo leen su alcance).
 */
@Controller('tenant/reporting')
@Roles('ADMIN', 'SUBADMIN')
@RequirePermission('reporting.connect')
export class ReportingKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  /** Estado de la función, URL del feed, catálogo de conjuntos y claves existentes. */
  @Get()
  async overview(@TenantUser() user: TenantPrincipal) {
    const [enabled, keys] = await Promise.all([this.keys.featureEnabled(user.tenantId), this.keys.list(user)]);
    return {
      enabled,
      feature: POWERBI_FEATURE,
      odataUrl: odataBaseUrl(),
      maxActiveKeys: MAX_ACTIVE_KEYS,
      /** Las claves de un supervisor solo leen los datos de su alcance. */
      scoped: user.role !== 'ADMIN',
      datasets: DATASETS.filter((d) => user.role === 'ADMIN' || !!d.scope).map((d) => ({
        name: d.name,
        title: d.title,
        description: d.description,
        incrementalColumn: d.incrementalColumn,
        columns: d.columns.map((c) => ({ name: c.name, type: c.type, description: c.description })),
      })),
      keys,
    };
  }

  @Post('keys')
  create(@TenantUser() user: TenantPrincipal, @Body() body: unknown) {
    const input = parse(createKeySchema, body);
    return this.keys.create(user.tenantId, user.userId, input);
  }

  @Delete('keys/:id')
  revoke(@TenantUser() user: TenantPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.keys.revoke(user, id);
  }
}

@Module({
  controllers: [ODataController, ReportingKeysController],
  providers: [ODataService, ApiKeysService, ApiKeyGuard],
})
export class ReportingModule {}
