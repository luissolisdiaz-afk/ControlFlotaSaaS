import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { ColumnDef, DatasetDef } from './datasets';
import { DATASETS } from './datasets';
import { encodeSkipToken, type ODataQuery } from './odata-query';
import type { ReportScope } from './api-keys.service';

const ids = (list: readonly string[]) => Prisma.sql`${[...list]}::uuid[]`;

/**
 * Filtro por alcance del supervisor dueño de la clave. NULL = conjunto no disponible para
 * supervisores (no tiene regla de alcance).
 */
export function scopeSql(ds: DatasetDef, s: ReportScope): Prisma.Sql | null {
  const v = s.vehicleIds;
  const g = s.groupIds;
  switch (ds.scope) {
    case 'VEHICLE':
      return v ? Prisma.sql`t.id = ANY(${ids(v)})` : Prisma.sql`TRUE`;
    case 'VEHICLE_ID':
      return v ? Prisma.sql`t.vehicle_id = ANY(${ids(v)})` : Prisma.sql`TRUE`;
    case 'GROUP':
      if (!v) return Prisma.sql`TRUE`;
      return Prisma.sql`(t.id = ANY(${ids(g ?? [])}) OR t.id IN (SELECT gv.group_id FROM vehicles gv WHERE gv.id = ANY(${ids(v)})))`;
    case 'PERSON':
      return s.driverIds
        ? Prisma.sql`(t.id = ${s.userId}::uuid OR (t.role = 'WORKER' AND t.id = ANY(${ids(s.driverIds)})))`
        : Prisma.sql`(t.id = ${s.userId}::uuid OR t.role = 'WORKER')`;
    case 'EXPENSE':
      if (!v) return Prisma.sql`TRUE`;
      return Prisma.sql`(t.vehicle_id = ANY(${ids(v)}) OR (t.vehicle_id IS NULL AND t.group_id = ANY(${ids(g ?? [])})) OR t.uploaded_by_id = ${s.userId}::uuid)`;
    default:
      return null;
  }
}

export const ODATA_NAMESPACE = 'ControlFlota';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Documento $metadata (CSDL XML) con los conjuntos que la clave puede leer. */
export function buildMetadata(datasets: readonly DatasetDef[]): string {
  const types = datasets
    .map((d) => {
      const props = d.columns
        .map((c) => {
          const facets = c.type === 'Edm.Decimal' ? ' Scale="variable"' : c.type === 'Edm.DateTimeOffset' ? ' Precision="3"' : '';
          return `        <Property Name="${c.name}" Type="${c.type}" Nullable="${c.nullable}"${facets}>
          <Annotation Term="Core.Description" String="${xml(c.description)}"/>
        </Property>`;
        })
        .join('\n');
      return `      <EntityType Name="${d.entityType}">
        <Key><PropertyRef Name="Id"/></Key>
${props}
        <Annotation Term="Core.Description" String="${xml(d.description)}"/>
      </EntityType>`;
    })
    .join('\n');
  const sets = datasets
    .map(
      (d) => `        <EntitySet Name="${d.name}" EntityType="${ODATA_NAMESPACE}.${d.entityType}">
          <Annotation Term="Core.Description" String="${xml(d.title)}"/>
        </EntitySet>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://oasis-tcs.github.io/odata-vocabularies/vocabularies/Org.OData.Core.V1.xml">
    <edmx:Include Namespace="Org.OData.Core.V1" Alias="Core"/>
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="${ODATA_NAMESPACE}" xmlns="http://docs.oasis-open.org/odata/ns/edm">
${types}
      <EntityContainer Name="Reportes">
${sets}
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>
`;
}

/** Documento de servicio: lista de tablas disponibles. */
export function buildServiceDocument(baseUrl: string, datasets: readonly DatasetDef[]) {
  return {
    '@odata.context': `${baseUrl}/$metadata`,
    value: datasets.map((d) => ({ name: d.name, kind: 'EntitySet', url: d.name, title: d.title })),
  };
}

function toJson(col: ColumnDef, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return col.type === 'Edm.Date' ? v.toISOString().slice(0, 10) : v.toISOString();
  if (v instanceof Prisma.Decimal) return v.toNumber();
  if (typeof v === 'bigint') return Number(v);
  return v;
}

@Injectable()
export class ODataService {
  constructor(private readonly prisma: PrismaService) {}

  datasets(): readonly DatasetDef[] {
    return DATASETS;
  }

  private where(ds: DatasetDef, tenantId: string, q: ODataQuery, scope: ReportScope | null): Prisma.Sql {
    const parts: Prisma.Sql[] = [Prisma.sql`t.tenant_id = ${tenantId}::uuid`];
    if (scope) parts.push(scopeSql(ds, scope) ?? Prisma.sql`FALSE`);
    if (ds.where) parts.push(Prisma.raw(ds.where));
    if (q.filter) parts.push(q.filter);
    return Prisma.join(parts, ' AND ');
  }

  async count(ds: DatasetDef, tenantId: string, q: ODataQuery, scope: ReportScope | null = null): Promise<number> {
    const [{ n }] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM ${Prisma.raw(ds.from)} WHERE ${this.where(ds, tenantId, q, scope)}`;
    return Number(n);
  }

  /**
   * Una página de resultados. Sin $orderby se pagina por Id (keyset: rápido aunque la tabla
   * tenga millones de filas); con $orderby, por desplazamiento.
   */
  async page(ds: DatasetDef, tenantId: string, q: ODataQuery, scope: ReportScope | null = null): Promise<{ rows: Record<string, unknown>[]; next: string | null }> {
    const remaining = q.skipToken?.r ?? q.top;
    const limit = Math.min(q.pageSize, remaining ?? Number.POSITIVE_INFINITY);
    if (limit <= 0) return { rows: [], next: null };

    const idCol = ds.columns.find((c) => c.name === 'Id')!;
    // Siempre se lee el Id para poder continuar la paginación aunque no esté en $select.
    const cols = q.select.some((c) => c.name === 'Id') ? q.select : [...q.select, idCol];
    const selectSql = Prisma.raw(cols.map((c) => `${c.sql} AS "${c.name}"`).join(', '));

    const keyset = q.orderBy.length === 0;
    let where = this.where(ds, tenantId, q, scope);
    let offset = 0;
    if (keyset) {
      if (q.skipToken && 'k' in q.skipToken) where = Prisma.sql`${where} AND t.id > ${q.skipToken.k}::uuid`;
      else offset = q.skip; // $skip solo aplica a la primera página
    } else {
      offset = q.skipToken && 'o' in q.skipToken ? q.skipToken.o : q.skip;
    }
    const order = keyset
      ? Prisma.raw('t.id ASC')
      : Prisma.raw([...q.orderBy.map((o) => `${o.col.sql} ${o.desc ? 'DESC' : 'ASC'} NULLS ${o.desc ? 'LAST' : 'FIRST'}`), 't.id ASC'].join(', '));

    const raw = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT ${selectSql} FROM ${Prisma.raw(ds.from)}
      WHERE ${where}
      ORDER BY ${order}
      LIMIT ${limit + 1} OFFSET ${offset}`;

    const hasMore = raw.length > limit;
    const pageRows = hasMore ? raw.slice(0, limit) : raw;
    const left = remaining == null ? undefined : remaining - pageRows.length;
    let next: string | null = null;
    if (hasMore && (left === undefined || left > 0)) {
      next = keyset
        ? encodeSkipToken({ k: String(pageRows[pageRows.length - 1].Id), r: left })
        : encodeSkipToken({ o: offset + pageRows.length, r: left });
    }
    const rows = pageRows.map((r) => {
      const out: Record<string, unknown> = {};
      for (const c of q.select) out[c.name] = toJson(c, r[c.name]);
      return out;
    });
    return { rows, next };
  }
}
