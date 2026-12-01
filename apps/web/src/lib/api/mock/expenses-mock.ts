/**
 * Facturas de gastos en el modo demo: mismas reglas que la API (apps/api/src/expenses).
 * El PDF se lee en el navegador con pdf.js y el mismo lector de montos que usa la API.
 */
import { extractInvoice, normalizeRut, roundTo, type AmountField, type InvoiceExtraction } from '@expenses/invoice-extract';
import { pdfToLines, type PdfJsLike } from '@expenses/pdf-lines';
import { buildDemoInvoicePdf, type DemoInvoice } from '@expenses/simple-pdf';
import { canApproveExpense, canDeleteExpense, canEditExpense, canSubmitExpense, statusOnSubmit, type ExpenseRef } from '@expenses/expense-rules';
import { createZip } from '@/lib/zip';
import { ApiError, type ApiClient } from '../client';
import type { ErutFile, ErutOverview, ExpenseCategory, ExpenseInvoice, ExpenseTotals } from '../expense-types';
import type { UserRole } from '../types';
import type { MockDb, MockUser } from './seed-data';
import { DEMO_IDS } from './seed-data';
import { SEED_IDS } from '@seed/ids';

export type MockExpense = Omit<ExpenseInvoice, 'can'> & { tenantId: string; sha256: string; readValues: Partial<Record<AmountField, number | null>> };
type DbWithExpenses = MockDb & { expenses?: MockExpense[]; eruts?: Record<string, ErutFile> };

interface Ctx {
  me(...roles: UserRole[]): Promise<{ db: MockDb; user: MockUser }>;
  persist(): Promise<void>;
  visibleVehicleIds(db: MockDb, user: MockUser): Set<string>;
  /** Conductores que maneja el supervisor (incluye modo vacaciones). null = todos. */
  driverScope(db: MockDb, user: MockUser): string[] | null;
}

const AMOUNTS: AmountField[] = ['netAmount', 'exemptAmount', 'taxAmount', 'otherTaxesAmount', 'totalAmount'];

/** Igual que la API: con "Otro" hay que escribir qué es; con otra categoría no se guarda detalle. */
function categoryDetailOf(category: ExpenseCategory, detail: string | null | undefined): string | null {
  if (category !== 'OTHER') return null;
  const d = detail?.trim().slice(0, 120);
  if (!d) throw new ApiError('category_detail_required', 422);
  return d;
}
const clone = <T>(v: T): T => structuredClone(v);

let pdfjsPromise: Promise<PdfJsLike> | null = null;
export function loadPdfJs(): Promise<PdfJsLike> {
  pdfjsPromise ??= (async () => {
    const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    return pdfjs as unknown as PdfJsLike;
  })();
  return pdfjsPromise;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toDataUrl(bytes: Uint8Array, mime = 'application/pdf'): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:${mime};base64,${btoa(bin)}`;
}

/** Tipo real por los primeros bytes (igual que la API). */
function sniff(bytes: Uint8Array): string | null {
  if (new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') return 'application/pdf';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  if (new TextDecoder().decode(bytes.subarray(4, 8)) === 'ftyp') return 'image/heic';
  return null;
}

function monthOf(e: Pick<ExpenseInvoice, 'issueDate' | 'createdAt'>): string {
  return (e.issueDate ?? e.createdAt).slice(0, 7);
}
function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}
const localMonth = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()).slice(0, 7);

// --- Datos demo -------------------------------------------------------------------------------

const SUPPLIERS = {
  taller: { supplierName: 'Taller Mecánico Los Andes SpA', supplierGiro: 'Mantención y reparación de vehículos', supplierAddress: 'Av. Matta 1234, Santiago', supplierTaxId: '76.543.210-3' },
  neumaticos: { supplierName: 'Neumáticos del Sur Ltda.', supplierGiro: 'Venta e instalación de neumáticos', supplierAddress: 'Ruta 5 Sur km 23, San Bernardo', supplierTaxId: '11.111.111-1' },
  frenos: { supplierName: 'Frenos y Embragues Maipú SpA', supplierGiro: 'Reparación de frenos', supplierAddress: 'Av. Pajaritos 4500, Maipú', supplierTaxId: '22.222.222-2' },
  lavado: { supplierName: 'Lavado Industrial Quilicura', supplierGiro: 'Lavado de vehículos pesados', supplierAddress: 'Lo Echevers 550, Quilicura', supplierTaxId: '33.333.333-3' },
} as const;

type Seed = {
  monthsAgo: number;
  day: number;
  who: 'sup' | 'admin';
  vehicle: string | null;
  category: ExpenseCategory;
  supplier: keyof typeof SUPPLIERS;
  items: DemoInvoice['items'];
  pending?: boolean;
};

const SEEDS: Seed[] = [
  { monthsAgo: 0, day: 3, who: 'sup', vehicle: SEED_IDS.vehicles.volvo, category: 'MAINTENANCE', supplier: 'taller', items: [{ description: 'Mantención 60.000 km (aceite y filtros)', quantity: 1, unitPrice: 285_000 }, { description: 'Filtro de aire', quantity: 1, unitPrice: 42_000 }] },
  { monthsAgo: 0, day: 8, who: 'sup', vehicle: DEMO_IDS.scania, category: 'TIRES', supplier: 'neumaticos', items: [{ description: 'Neumático 295/80 R22.5', quantity: 2, unitPrice: 238_000 }, { description: 'Alineación y balanceo', quantity: 1, unitPrice: 35_000 }] },
  // Choque del Móvil Norte 2: explica el alza del mes en la zona norte (Minera Los Andes).
  { monthsAgo: 0, day: 14, who: 'sup', vehicle: DEMO_IDS.scania, category: 'REPAIR', supplier: 'taller', items: [{ description: 'Reparación por choque: parachoques, radiador y cabina', quantity: 1, unitPrice: 1_480_000 }, { description: 'Grúa desde Calama', quantity: 1, unitPrice: 260_000 }] },
  { monthsAgo: 0, day: 12, who: 'sup', vehicle: DEMO_IDS.hino, category: 'REPAIR', supplier: 'frenos', items: [{ description: 'Cambio de pastillas y discos', quantity: 1, unitPrice: 198_000 }], pending: true },
  { monthsAgo: 0, day: 5, who: 'admin', vehicle: SEED_IDS.vehicles.hilux, category: 'MAINTENANCE', supplier: 'taller', items: [{ description: 'Mantención 20.000 km', quantity: 1, unitPrice: 145_000 }] },
  { monthsAgo: 0, day: 9, who: 'admin', vehicle: null, category: 'WASHING', supplier: 'lavado', items: [{ description: 'Lavado flota completa', quantity: 1, unitPrice: 120_000 }] },
  { monthsAgo: 1, day: 6, who: 'sup', vehicle: SEED_IDS.vehicles.volvo, category: 'REPAIR', supplier: 'frenos', items: [{ description: 'Reparación sistema de frenos de aire', quantity: 1, unitPrice: 412_000 }] },
  { monthsAgo: 1, day: 19, who: 'sup', vehicle: DEMO_IDS.hino, category: 'MAINTENANCE', supplier: 'taller', items: [{ description: 'Mantención 40.000 km', quantity: 1, unitPrice: 210_000 }] },
  { monthsAgo: 1, day: 22, who: 'admin', vehicle: SEED_IDS.vehicles.navara, category: 'TIRES', supplier: 'neumaticos', items: [{ description: 'Neumático 255/70 R16', quantity: 4, unitPrice: 98_000 }] },
  { monthsAgo: 2, day: 4, who: 'sup', vehicle: DEMO_IDS.scania, category: 'MAINTENANCE', supplier: 'taller', items: [{ description: 'Mantención 120.000 km', quantity: 1, unitPrice: 365_000 }] },
  { monthsAgo: 2, day: 15, who: 'sup', vehicle: null, category: 'WASHING', supplier: 'lavado', items: [{ description: 'Lavado camiones (3)', quantity: 3, unitPrice: 28_000 }] },
  { monthsAgo: 3, day: 10, who: 'sup', vehicle: SEED_IDS.vehicles.volvo, category: 'TIRES', supplier: 'neumaticos', items: [{ description: 'Neumático 315/80 R22.5', quantity: 4, unitPrice: 251_000 }] },
  { monthsAgo: 3, day: 21, who: 'admin', vehicle: SEED_IDS.vehicles.hilux, category: 'REPAIR', supplier: 'frenos', items: [{ description: 'Cambio de embrague', quantity: 1, unitPrice: 380_000 }] },
  { monthsAgo: 4, day: 7, who: 'sup', vehicle: DEMO_IDS.hino, category: 'REPAIR', supplier: 'taller', items: [{ description: 'Cambio de alternador', quantity: 1, unitPrice: 265_000 }] },
  { monthsAgo: 5, day: 13, who: 'sup', vehicle: DEMO_IDS.scania, category: 'MAINTENANCE', supplier: 'taller', items: [{ description: 'Mantención 100.000 km', quantity: 1, unitPrice: 340_000 }] },
];

export async function createDemoExpenses(db: MockDb): Promise<MockExpense[]> {
  const tenant = db.tenants.find((t) => t.id === SEED_IDS.tenant);
  if (!tenant) return [];
  const thisMonth = localMonth(tenant.timezone);
  const today = Number(new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date()).slice(8, 10));
  const out: MockExpense[] = [];
  let folio = 3100;
  for (const s of SEEDS) {
    const month = addMonths(thisMonth, -s.monthsAgo);
    const day = s.monthsAgo === 0 ? Math.min(s.day, Math.max(1, today)) : s.day;
    const issueDate = `${month}-${String(day).padStart(2, '0')}`;
    const sup = SUPPLIERS[s.supplier];
    const documentNumber = String(folio++);
    const pdf = buildDemoInvoicePdf({ ...sup, documentNumber, issueDate, customerName: tenant.legalName ?? tenant.name, customerTaxId: tenant.taxId ?? '', items: s.items });
    const key = `expense/demo-${documentNumber}`;
    db.files[key] = toDataUrl(pdf);
    const net = s.items.reduce((n, it) => n + it.quantity * it.unitPrice, 0);
    const tax = Math.round(net * 0.19);
    const uploader = db.users.find((u) => u.id === (s.who === 'sup' ? SEED_IDS.users.subadmin : SEED_IDS.users.admin))!;
    const vehicle = s.vehicle ? db.vehicles.find((v) => v.id === s.vehicle) : null;
    const created = `${issueDate}T15:00:00.000Z`;
    const values = { netAmount: net, exemptAmount: 0, taxAmount: tax, otherTaxesAmount: 0, totalAmount: net + tax };
    out.push({
      id: crypto.randomUUID(),
      tenantId: tenant.id,
      vehicleId: vehicle?.id ?? null,
      vehicleIdentifier: vehicle?.identifier ?? null,
      groupId: vehicle?.groupId ?? null,
      uploadedById: uploader.id,
      uploadedByName: `${uploader.firstName} ${uploader.lastName}`,
      uploadedByRole: uploader.role as 'ADMIN' | 'SUBADMIN',
      category: s.category,
      documentType: 'FACTURA',
      documentNumber,
      supplierName: sup.supplierName.toUpperCase(),
      supplierTaxId: normalizeRut(sup.supplierTaxId),
      issueDate,
      currency: 'CLP',
      taxRate: 0.19,
      ...values,
      extractionStatus: 'EXTRACTED',
      extraction: { sources: Object.fromEntries(AMOUNTS.map((f) => [f, 'PDF'])), warnings: [] },
      manuallyEdited: false,
      reviewStatus: s.pending ? 'SUBMITTED' : 'CONFIRMED',
      reviewedAt: s.pending ? null : created,
      reviewedByName: s.pending ? null : 'Admin Demo',
      submittedAt: created,
      rejectionReason: null,
      fileMimeType: 'application/pdf',
      fileKey: key,
      fileSizeBytes: pdf.length,
      notes: null,
      createdAt: created,
      sha256: await sha256(pdf),
      readValues: values,
    });
  }
  return out;
}

// --- Implementación --------------------------------------------------------------------------------

export class MockExpenses {
  constructor(private readonly ctx: Ctx) {}

  /** Igual que la API: vehículos que maneja el supervisor (los de sus grupos más los sueltos). null = todos. */
  private supervisorVehicles(db: MockDb, tenantId: string, supervisorId: string | undefined): Set<string> | null {
    if (!supervisorId) return null;
    const s = db.users.find((u) => u.id === supervisorId && u.tenantId === tenantId && u.role === 'SUBADMIN');
    if (!s) throw new ApiError('supervisor_not_found', 404);
    if (!s.groupScope) return s.vehicleScope ? new Set(s.vehicleScope) : null;
    const inGroups = db.vehicles.filter((v) => v.tenantId === tenantId && v.groupId && s.groupScope!.includes(v.groupId)).map((v) => v.id);
    return new Set([...(s.vehicleScope ?? []), ...inGroups]);
  }

  private async session(...roles: UserRole[]) {
    const { db, user } = await this.ctx.me(...(roles.length ? roles : (['ADMIN', 'SUBADMIN', 'WORKER'] as UserRole[])));
    if (user.role === 'WORKER' && !user.expensesEnabled) throw new ApiError('expenses_disabled', 403);
    const d = db as DbWithExpenses;
    if (!d.expenses) {
      d.expenses = await createDemoExpenses(db);
      await this.ctx.persist();
    }
    const tenant = db.tenants.find((t) => t.id === user.tenantId)!;
    const scope = user.role === 'SUBADMIN' ? this.ctx.driverScope(db, user) : null;
    const viewer = { userId: user.id, role: user.role, driverScope: scope };
    // Igual que la API: borradores de otros no se ven; el supervisor ve lo enviado por sus conductores.
    const mine = (e: MockExpense) => {
      if (e.tenantId !== user.tenantId) return false;
      if (e.uploadedById === user.id) return true;
      if (user.role === 'WORKER' || e.reviewStatus === 'PENDING_REVIEW') return false;
      if (user.role === 'ADMIN') return true;
      return e.uploadedByRole === 'WORKER' && (!scope || scope.includes(e.uploadedById));
    };
    return { db, user, tenant, all: d.expenses, mine, viewer };
  }

  /** Las que la persona conectada debe aprobar (aviso "Por aprobar"). */
  async pendingCount(): Promise<number> {
    const s = await this.session('ADMIN', 'SUBADMIN');
    return s.all.filter((e) => e.tenantId === s.user.tenantId && canApproveExpense(s.viewer, this.refOf(e))).length;
  }

  private refOf(e: MockExpense): ExpenseRef {
    return { uploadedById: e.uploadedById, uploaderRole: e.uploadedByRole ?? 'SUBADMIN', reviewStatus: e.reviewStatus };
  }

  private publicOf(e: MockExpense, db: MockDb, viewer?: Awaited<ReturnType<MockExpenses['session']>>['viewer']): ExpenseInvoice {
    const { tenantId: _t, sha256: _s, readValues: _r, ...rest } = e;
    const groupId = e.groupId ?? null;
    const ref = this.refOf(e);
    const can = viewer
      ? { edit: canEditExpense(viewer, ref), submit: canSubmitExpense(viewer, ref), approve: canApproveExpense(viewer, ref), delete: canDeleteExpense(viewer, ref) }
      : { edit: false, submit: false, approve: false, delete: false };
    return { ...clone(rest), groupId, groupName: groupId ? (db.vehicleGroups?.find((g) => g.id === groupId)?.name ?? null) : null, can };
  }
  /** Igual que la API: un grupo archivado o fuera del alcance del supervisor no existe. */
  private checkGroup(s: Awaited<ReturnType<MockExpenses['session']>>, groupId: string | null | undefined) {
    if (!groupId) return;
    const g = s.db.vehicleGroups?.find((x) => x.id === groupId && x.tenantId === s.user.tenantId && !x.archivedAt);
    const scope = s.user.role === 'SUBADMIN' ? s.user.groupScope : null;
    if (!g || (scope && !scope.includes(g.id))) throw new ApiError('group_not_found', 404);
  }

  private find(s: Awaited<ReturnType<MockExpenses['session']>>, id: string): MockExpense {
    const e = s.all.find((x) => x.id === id && s.mine(x));
    if (!e) throw new ApiError('not_found', 404);
    return e;
  }

  private checkVehicle(s: Awaited<ReturnType<MockExpenses['session']>>, vehicleId: string | null | undefined) {
    if (!vehicleId) return;
    if (s.user.role === 'WORKER') {
      if (!s.db.assignments.some((a) => a.vehicleId === vehicleId && a.driverId === s.user.id && !a.unassignedAt)) throw new ApiError('vehicle_not_found', 404);
      return;
    }
    if (!this.ctx.visibleVehicleIds(s.db, s.user).has(vehicleId)) throw new ApiError('vehicle_not_found', 404);
  }

  upload: ApiClient['uploadExpense'] = async (file, input) => {
    const s = await this.session();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniff(bytes);
    if (mime === 'image/heic') throw new ApiError('heic_not_supported', 415);
    if (!mime) throw new ApiError('file_type_not_allowed', 415);
    const isPdf = mime === 'application/pdf';
    const categoryDetail = categoryDetailOf(input.category, input.categoryDetail);
    this.checkVehicle(s, input.vehicleId);
    const hash = await sha256(bytes);
    const same = s.all.find((e) => e.tenantId === s.user.tenantId && e.sha256 === hash);
    if (same) throw new ApiError('duplicate_invoice', 409, undefined, { expenseId: same.id });
    const chile = s.tenant.countryCode === 'CL';
    const opts = { taxRate: 0.19, decimals: chile ? 0 : 2, ownTaxId: s.tenant.taxId };
    let ex: InvoiceExtraction;
    if (!isPdf) ex = { ...extractInvoice([], opts), documentType: 'FACTURA', status: 'MANUAL', sources: {}, warnings: [], netAmount: null, exemptAmount: null, taxAmount: null, otherTaxesAmount: null, totalAmount: null, issueDate: null, supplierName: null, supplierTaxId: null, documentNumber: null };
    else {
      try {
        ex = extractInvoice(await pdfToLines(await loadPdfJs(), bytes), opts);
      } catch {
        ex = { ...extractInvoice([], opts), warnings: ['no_text'] };
      }
    }
    if (ex.supplierTaxId && ex.documentNumber) {
      const dup = s.all.find((e) => e.tenantId === s.user.tenantId && e.supplierTaxId === ex.supplierTaxId && e.documentType === ex.documentType && e.documentNumber === ex.documentNumber);
      if (dup) throw new ApiError('duplicate_invoice', 409, undefined, { expenseId: dup.id });
    }
    const key = `expense/${crypto.randomUUID()}`;
    s.db.files[key] = toDataUrl(bytes, mime);
    const vehicle = input.vehicleId ? s.db.vehicles.find((v) => v.id === input.vehicleId) : null;
    if (!vehicle) this.checkGroup(s, input.groupId);
    const e: MockExpense = {
      id: crypto.randomUUID(),
      tenantId: s.tenant.id,
      vehicleId: vehicle?.id ?? null,
      vehicleIdentifier: vehicle?.identifier ?? null,
      // Con vehículo, el grupo del vehículo; sin vehículo, el que se eligió.
      groupId: vehicle ? (vehicle.groupId ?? null) : (input.groupId ?? null),
      uploadedById: s.user.id,
      uploadedByName: `${s.user.firstName} ${s.user.lastName}`,
      uploadedByRole: s.user.role as 'ADMIN' | 'SUBADMIN' | 'WORKER',
      category: input.category,
      categoryDetail,
      documentType: ex.documentType,
      documentNumber: ex.documentNumber,
      supplierName: ex.supplierName,
      supplierTaxId: ex.supplierTaxId,
      issueDate: ex.issueDate,
      currency: chile ? 'CLP' : 'USD',
      taxRate: 0.19,
      netAmount: ex.netAmount,
      exemptAmount: ex.exemptAmount,
      taxAmount: ex.taxAmount,
      otherTaxesAmount: ex.otherTaxesAmount,
      totalAmount: ex.totalAmount,
      extractionStatus: ex.status,
      extraction: { sources: ex.sources, warnings: ex.warnings },
      manuallyEdited: false,
      reviewStatus: 'PENDING_REVIEW',
      reviewedAt: null,
      reviewedByName: null,
      submittedAt: null,
      rejectionReason: null,
      fileKey: key,
      fileSizeBytes: bytes.length,
      fileMimeType: mime,
      notes: input.notes?.trim() || null,
      createdAt: new Date().toISOString(),
      sha256: hash,
      readValues: Object.fromEntries(AMOUNTS.map((f) => [f, ex[f]])),
    };
    s.all.push(e);
    await this.ctx.persist();
    return this.publicOf(e, s.db, s.viewer);
  };

  list: ApiClient['listExpenses'] = async (filter = {}) => {
    const s = await this.session();
    const zone = s.user.role === 'ADMIN' ? this.supervisorVehicles(s.db, s.tenant.id, filter.supervisorId) : null;
    return s.all
      .filter(
        (e) =>
          s.mine(e) &&
          (!filter.month || monthOf(e) === filter.month) &&
          (!filter.vehicleId || e.vehicleId === filter.vehicleId) &&
          (!zone || (!!e.vehicleId && zone.has(e.vehicleId))) &&
          (!filter.groupId || (e.groupId ?? 'none') === filter.groupId) &&
          (!filter.uploadedById || s.user.role === 'WORKER' || e.uploadedById === filter.uploadedById) &&
          (!filter.status || e.reviewStatus === filter.status) &&
          (!filter.approvable || canApproveExpense(s.viewer, this.refOf(e))) &&
          (!filter.mine || e.uploadedById === s.user.id),
      )
      .sort((a, b) => (filter.mine && !filter.month ? b.createdAt.localeCompare(a.createdAt) : 0) || (b.issueDate ?? '9999').localeCompare(a.issueDate ?? '9999') || b.createdAt.localeCompare(a.createdAt))
      .map((e) => this.publicOf(e, s.db, s.viewer));
  };

  summary: ApiClient['getExpenseSummary'] = async (opts = {}) => {
    const s = await this.session();
    const n = opts.months ?? 12;
    const currentMonth = localMonth(s.tenant.timezone);
    const focus = opts.month ?? currentMonth;
    const first = addMonths(focus, -(n - 1));
    const zone = s.user.role === 'ADMIN' ? this.supervisorVehicles(s.db, s.tenant.id, opts.supervisorId) : null;
    const scoped = s.all.filter(
      (e) =>
        s.mine(e) &&
        (!opts.uploadedById || s.user.role === 'WORKER' || e.uploadedById === opts.uploadedById) &&
        (!opts.groupId || (e.groupId ?? 'none') === opts.groupId) &&
        (!opts.vehicleId || e.vehicleId === opts.vehicleId) &&
        (!zone || (!!e.vehicleId && zone.has(e.vehicleId))),
    );
    const previousMonth = addMonths(focus, -1);
    const prevByVehicle = new Map<string, number>();
    const zero = (): ExpenseTotals => ({ count: 0, net: 0, exempt: 0, tax: 0, otherTaxes: 0, total: 0 });
    const add = (t: ExpenseTotals, e: MockExpense) => {
      const sign = e.documentType === 'NOTA_CREDITO' ? -1 : 1;
      t.count++;
      t.net = roundTo(t.net + sign * (e.netAmount ?? 0), 2);
      t.exempt = roundTo(t.exempt + sign * (e.exemptAmount ?? 0), 2);
      t.tax = roundTo(t.tax + sign * (e.taxAmount ?? 0), 2);
      t.otherTaxes = roundTo(t.otherTaxes + sign * (e.otherTaxesAmount ?? 0), 2);
      t.total = roundTo(t.total + sign * (e.totalAmount ?? 0), 2);
    };
    const months = new Map<string, ExpenseTotals>();
    for (let i = 0; i < n; i++) months.set(addMonths(first, i), zero());
    const byCategory = new Map<ExpenseCategory, ExpenseTotals>();
    const byVehicle = new Map<string, ExpenseTotals & { identifier: string | null; unitLabel: string | null; groupName: string | null; previousTotal: number }>();
    const byUploader = new Map<string, ExpenseTotals & { name: string }>();
    const byGroup = new Map<string, ExpenseTotals & { name: string | null; kind: string | null }>();
    const pending = { count: 0, total: 0 };
    const awaiting = { count: 0, total: 0 };
    const toApprove = { count: 0, total: 0 };
    for (const e of scoped) {
      const bump = (b: { count: number; total: number }) => {
        b.count++;
        b.total += e.totalAmount ?? 0;
      };
      if (e.uploadedById === s.user.id && (e.reviewStatus === 'PENDING_REVIEW' || e.reviewStatus === 'REJECTED')) bump(pending);
      if (e.uploadedById === s.user.id && e.reviewStatus === 'SUBMITTED') bump(awaiting);
      if (canApproveExpense(s.viewer, this.refOf(e))) bump(toApprove);
      if (e.reviewStatus !== 'CONFIRMED') continue;
      const m = e.issueDate!.slice(0, 7);
      if (months.has(m)) add(months.get(m)!, e);
      if (m === previousMonth) prevByVehicle.set(e.vehicleId ?? '', roundTo((prevByVehicle.get(e.vehicleId ?? '') ?? 0) + (e.documentType === 'NOTA_CREDITO' ? -1 : 1) * (e.totalAmount ?? 0), 2));
      if (m !== focus) continue;
      if (!byCategory.has(e.category)) byCategory.set(e.category, zero());
      add(byCategory.get(e.category)!, e);
      const vk = e.vehicleId ?? '';
      if (!byVehicle.has(vk)) {
        const v = vk ? s.db.vehicles.find((x) => x.id === vk) : undefined;
        const g = v?.groupId ? s.db.vehicleGroups?.find((x) => x.id === v.groupId) : undefined;
        byVehicle.set(vk, { ...zero(), identifier: e.vehicleIdentifier, unitLabel: v?.unitLabel ?? null, groupName: g?.name ?? null, previousTotal: 0 });
      }
      add(byVehicle.get(vk)!, e);
      const gk = e.groupId ?? '';
      const g = gk ? s.db.vehicleGroups?.find((x) => x.id === gk) : undefined;
      if (!byGroup.has(gk)) byGroup.set(gk, { ...zero(), name: g?.name ?? null, kind: g?.kind ?? null });
      add(byGroup.get(gk)!, e);
      if (!byUploader.has(e.uploadedById)) byUploader.set(e.uploadedById, { ...zero(), name: e.uploadedByName });
      add(byUploader.get(e.uploadedById)!, e);
    }
    for (const [k, v] of byVehicle) v.previousTotal = prevByVehicle.get(k) ?? 0;
    const desc = (a: ExpenseTotals, b: ExpenseTotals) => b.total - a.total;
    return {
      currency: s.tenant.countryCode === 'CL' ? 'CLP' : 'USD',
      taxRate: 0.19,
      month: focus,
      currentMonth,
      months: [...months].map(([month, t]) => ({ month, ...t })),
      monthTotals: months.get(focus) ?? zero(),
      byCategory: [...byCategory].map(([category, t]) => ({ category, ...t })).sort(desc),
      byVehicle: [...byVehicle].map(([vehicleId, t]) => ({ vehicleId: vehicleId || null, ...t })).sort(desc),
      byGroup: [...byGroup].map(([groupId, t]) => ({ groupId: groupId || null, ...t })).sort(desc),
      byUploader: s.user.role !== 'WORKER' ? [...byUploader].map(([userId, t]) => ({ userId, ...t })).sort(desc) : [],
      pendingReview: pending,
      awaitingApproval: awaiting,
      toApprove,
    };
  };

  update: ApiClient['updateExpense'] = async (id, patch) => {
    const s = await this.session();
    const e = this.find(s, id);
    if (!canEditExpense(s.viewer, this.refOf(e))) throw new ApiError('expense_locked', 409);
    if (patch.confirm && !canSubmitExpense(s.viewer, this.refOf(e))) throw new ApiError('expense_locked', 409);
    const next: MockExpense = { ...e };
    if (patch.vehicleId !== undefined) {
      this.checkVehicle(s, patch.vehicleId);
      next.vehicleId = patch.vehicleId;
      next.vehicleIdentifier = patch.vehicleId ? (s.db.vehicles.find((v) => v.id === patch.vehicleId)?.identifier ?? null) : null;
      if (patch.groupId === undefined && patch.vehicleId !== e.vehicleId) next.groupId = patch.vehicleId ? (s.db.vehicles.find((v) => v.id === patch.vehicleId)?.groupId ?? null) : null;
    }
    if (patch.groupId !== undefined) {
      this.checkGroup(s, patch.groupId);
      next.groupId = patch.groupId;
    }
    if (patch.supplierTaxId && s.tenant.countryCode === 'CL') {
      const rut = normalizeRut(patch.supplierTaxId);
      if (!rut) throw new ApiError('invalid_rut', 422);
      patch = { ...patch, supplierTaxId: rut };
    }
    for (const k of ['category', 'documentType', 'documentNumber', 'supplierName', 'supplierTaxId', 'issueDate', 'notes'] as const) {
      if (patch[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = patch[k] === '' ? null : patch[k];
    }
    if (patch.category !== undefined || patch.categoryDetail !== undefined) {
      next.categoryDetail = categoryDetailOf(next.category, patch.categoryDetail !== undefined ? patch.categoryDetail : e.categoryDetail);
    } else if (patch.confirm) categoryDetailOf(e.category, e.categoryDetail);
    for (const f of AMOUNTS) if (patch[f] !== undefined) next[f] = patch[f] == null ? null : roundTo(patch[f]!, s.tenant.countryCode === 'CL' ? 0 : 2);
    next.manuallyEdited = AMOUNTS.some((f) => (next[f] ?? null) !== (e.readValues[f] ?? null));
    if (patch.confirm || e.reviewStatus === 'CONFIRMED') this.assertComplete(next);
    if (patch.confirm) {
      next.reviewStatus = statusOnSubmit(s.user.role as 'ADMIN' | 'SUBADMIN' | 'WORKER');
      next.submittedAt = new Date().toISOString();
      next.rejectionReason = null;
      next.reviewedAt = next.reviewStatus === 'CONFIRMED' ? next.submittedAt : null;
      next.reviewedByName = next.reviewStatus === 'CONFIRMED' ? `${s.user.firstName} ${s.user.lastName}` : null;
    }
    if (next.supplierTaxId && next.documentNumber) {
      const dup = s.all.find((x) => x.id !== e.id && x.tenantId === e.tenantId && x.supplierTaxId === next.supplierTaxId && x.documentType === next.documentType && x.documentNumber === next.documentNumber);
      if (dup) throw new ApiError('duplicate_invoice', 409);
    }
    Object.assign(e, next);
    await this.ctx.persist();
    return this.publicOf(e, s.db, s.viewer);
  };

  private assertComplete(e: MockExpense) {
    if (AMOUNTS.some((f) => e[f] == null) || !e.issueDate) throw new ApiError('expense_incomplete', 422);
    const sum = roundTo(e.netAmount! + e.exemptAmount! + e.taxAmount! + e.otherTaxesAmount!, 2);
    if (sum !== e.totalAmount) throw new ApiError('totals_do_not_add_up', 422, undefined, { expectedTotal: sum });
  }

  approve: ApiClient['approveExpense'] = async (id, patch = {}) => {
    if (Object.values(patch).some((v) => v !== undefined)) await this.update(id, patch);
    const s = await this.session('ADMIN', 'SUBADMIN');
    const e = this.find(s, id);
    if (!canApproveExpense(s.viewer, this.refOf(e))) throw new ApiError('cannot_approve_expense', 403);
    this.assertComplete(e);
    Object.assign(e, { reviewStatus: 'CONFIRMED', reviewedAt: new Date().toISOString(), reviewedByName: `${s.user.firstName} ${s.user.lastName}`, rejectionReason: null });
    await this.ctx.persist();
    return this.publicOf(e, s.db, s.viewer);
  };

  reject: ApiClient['rejectExpense'] = async (id, reason) => {
    const s = await this.session('ADMIN', 'SUBADMIN');
    const e = this.find(s, id);
    if (!canApproveExpense(s.viewer, this.refOf(e))) throw new ApiError('cannot_approve_expense', 403);
    if (reason.trim().length < 3) throw new ApiError('validation_error', 400);
    Object.assign(e, { reviewStatus: 'REJECTED', reviewedAt: new Date().toISOString(), reviewedByName: `${s.user.firstName} ${s.user.lastName}`, rejectionReason: reason.trim() });
    await this.ctx.persist();
    return this.publicOf(e, s.db, s.viewer);
  };

  listDrivers: ApiClient['listExpenseDrivers'] = async () => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    const scope = user.role === 'SUBADMIN' ? this.ctx.driverScope(db, user) : null;
    return db.users
      .filter((u) => u.tenantId === user.tenantId && u.role === 'WORKER' && u.isActive && (!scope || scope.includes(u.id)))
      .map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`, expensesEnabled: !!u.expensesEnabled }));
  };

  setDriverAccess: ApiClient['setExpenseDriverAccess'] = async (driverId, enabled) => {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN');
    const scope = user.role === 'SUBADMIN' ? this.ctx.driverScope(db, user) : null;
    const d = db.users.find((u) => u.id === driverId && u.tenantId === user.tenantId && u.role === 'WORKER');
    if (!d || (scope && !scope.includes(d.id))) throw new ApiError('driver_not_found', 404);
    d.expensesEnabled = enabled;
    await this.ctx.persist();
    return { id: d.id, name: `${d.firstName} ${d.lastName}`, expensesEnabled: enabled };
  };

  // --- e-RUT -------------------------------------------------------------------------------------
  private async erutCtx() {
    const { db, user } = await this.ctx.me('ADMIN', 'SUBADMIN', 'WORKER');
    const d = db as DbWithExpenses;
    d.eruts ??= {};
    const tenant = db.tenants.find((t) => t.id === user.tenantId)!;
    const scope = user.role === 'SUBADMIN' ? this.ctx.driverScope(db, user) : null;
    const manages = (u: MockUser) =>
      u.tenantId === user.tenantId && u.isActive && u.id !== user.id && (user.role === 'ADMIN' ? u.role !== 'SUPERADMIN' : user.role === 'SUBADMIN' && u.role === 'WORKER' && (!scope || scope.includes(u.id)));
    return { db, user, eruts: d.eruts, enabled: !!tenant.settings.erutEnabled, manages };
  }

  erut: ApiClient['getErut'] = async (): Promise<ErutOverview> => {
    const c = await this.erutCtx();
    if (!c.enabled) return { enabled: false, mine: null, people: [] };
    return {
      enabled: true,
      mine: c.eruts[c.user.id] ?? null,
      people: c.db.users.filter(c.manages).map((u) => ({ userId: u.id, name: `${u.firstName} ${u.lastName}`, role: u.role as 'ADMIN' | 'SUBADMIN' | 'WORKER', erut: c.eruts[u.id] ?? null })),
    };
  };

  uploadErut: ApiClient['uploadErut'] = async (file, userId) => {
    const c = await this.erutCtx();
    if (c.user.role === 'WORKER') throw new ApiError('forbidden', 403);
    if (!c.enabled) throw new ApiError('erut_disabled', 403);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (sniff(bytes) !== 'application/pdf') throw new ApiError('pdf_required', 415);
    const id = userId ?? c.user.id;
    const u = c.db.users.find((x) => x.id === id);
    if (id !== c.user.id && (!u || !c.manages(u))) throw new ApiError('user_not_found', 404);
    // El e-RUT es personal: el mismo archivo no puede quedar a nombre de otra persona.
    const dataUrl = toDataUrl(bytes);
    if (Object.entries(c.eruts).some(([owner, f]) => owner !== id && c.db.files[f.fileKey] === dataUrl)) throw new ApiError('erut_belongs_to_other', 409);
    {
      const old = c.eruts[id];
      if (old) delete c.db.files[old.fileKey];
      const key = `erut/${crypto.randomUUID()}`;
      c.db.files[key] = dataUrl;
      c.eruts[id] = { fileKey: key, fileSizeBytes: bytes.length, uploadedByName: `${c.user.firstName} ${c.user.lastName}`, uploadedAt: new Date().toISOString() };
    }
    await this.ctx.persist();
    return this.erut();
  };

  deleteErut: ApiClient['deleteErut'] = async (userId) => {
    const c = await this.erutCtx();
    const u = c.db.users.find((x) => x.id === userId);
    if (c.user.role === 'WORKER' || (userId !== c.user.id && (!u || !c.manages(u)))) throw new ApiError('user_not_found', 404);
    const old = c.eruts[userId];
    if (!old) throw new ApiError('not_found', 404);
    delete c.db.files[old.fileKey];
    delete c.eruts[userId];
    await this.ctx.persist();
  };

  remove: ApiClient['deleteExpense'] = async (id) => {
    const s = await this.session();
    const e = this.find(s, id);
    if (!canDeleteExpense(s.viewer, this.refOf(e))) throw new ApiError('expense_locked', 409);
    s.all.splice(s.all.indexOf(e), 1);
    delete s.db.files[e.fileKey];
    await this.ctx.persist();
  };

  zip: ApiClient['downloadExpensesZip'] = async (month, uploadedById, groupId) => {
    const rows = await this.list({ month, uploadedById, groupId });
    const s = await this.session();
    if (!rows.length) throw new ApiError('no_expenses', 404);
    const clean = (x: string) => x.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    const files: { name: string; data: Uint8Array }[] = [];
    const csv = ['Fecha;Proveedor;RUT;Tipo;Folio;Vehículo;Grupo / cliente;Categoría;Neto;Exento;IVA;Otros impuestos;Total;Estado;Subida por;Archivo'];
    rows.reverse().forEach((e, i) => {
      const src = s.db.files[e.fileKey];
      const ext = e.fileMimeType === 'image/png' ? 'png' : e.fileMimeType === 'image/webp' ? 'webp' : e.fileMimeType?.startsWith('image/') ? 'jpg' : 'pdf';
      const name = `${String(i + 1).padStart(3, '0')} - ${clean(`${e.issueDate ?? 'sin-fecha'} - ${e.supplierName ?? 'Proveedor'} - ${e.documentType} ${e.documentNumber ?? ''}`)}.${ext}`;
      if (src) {
        const bin = atob(src.split(',')[1] ?? '');
        files.push({ name, data: Uint8Array.from(bin, (c) => c.charCodeAt(0)) });
      }
      csv.push(
        [e.issueDate, e.supplierName, e.supplierTaxId, e.documentType, e.documentNumber, e.vehicleIdentifier, e.groupName, e.category === 'OTHER' && e.categoryDetail ? `OTHER: ${e.categoryDetail}` : e.category, e.netAmount, e.exemptAmount, e.taxAmount, e.otherTaxesAmount, e.totalAmount, ({ PENDING_REVIEW: 'Borrador', SUBMITTED: 'Por aprobar', CONFIRMED: 'Aprobada', REJECTED: 'Rechazada' } as const)[e.reviewStatus], e.uploadedByName, name]
          .map((v) => (v == null ? '' : String(v).replace(/;/g, ',')))
          .join(';'),
      );
    });
    files.push({ name: 'resumen.csv', data: new TextEncoder().encode(`﻿${csv.join('\r\n')}\r\n`) });
    return createZip(files);
  };
}
