/**
 * Reglas de la rendición de gastos (compartidas con la web, alias `@expenses`).
 *
 * - Quien sube la boleta o factura revisa los datos (PENDING_REVIEW) y la envía (SUBMITTED).
 * - El gasto del supervisor lo aprueba el Admin (gerente).
 * - El gasto del conductor lo aprueba su supervisor (el conductor debe estar en su alcance) o el Admin.
 * - El gasto del Admin queda aprobado al enviarlo: no hay nadie sobre él.
 * - Rechazada (REJECTED) vuelve a quien la subió para corregirla y reenviarla.
 * - Solo CONFIRMED (aprobada) suma al gasto del mes.
 */
export type ExpenseRole = 'ADMIN' | 'SUBADMIN' | 'WORKER';
export type ExpenseStatus = 'PENDING_REVIEW' | 'SUBMITTED' | 'CONFIRMED' | 'REJECTED';

export interface ExpenseViewer {
  userId: string;
  role: ExpenseRole | 'SUPERADMIN' | 'STAFF';
  /** Solo supervisor: conductores que maneja (null = todos). */
  driverScope: readonly string[] | null;
}

export interface ExpenseRef {
  uploadedById: string;
  uploaderRole: ExpenseRole | 'SUPERADMIN' | 'STAFF';
  reviewStatus: ExpenseStatus;
}

/** Estado al que pasa una rendición cuando quien la subió la envía. */
export function statusOnSubmit(uploaderRole: ExpenseRole): ExpenseStatus {
  return uploaderRole === 'ADMIN' ? 'CONFIRMED' : 'SUBMITTED';
}

export function canApproveExpense(v: ExpenseViewer, e: ExpenseRef): boolean {
  if (e.reviewStatus !== 'SUBMITTED' || e.uploadedById === v.userId) return false;
  if (v.role === 'ADMIN') return e.uploaderRole === 'SUBADMIN' || e.uploaderRole === 'WORKER';
  return v.role === 'SUBADMIN' && e.uploaderRole === 'WORKER' && (!v.driverScope || v.driverScope.includes(e.uploadedById));
}

/** Quien la subió la edita mientras es borrador o está rechazada; quien aprueba, antes de aprobar; el Admin, siempre. */
export function canEditExpense(v: ExpenseViewer, e: ExpenseRef): boolean {
  if (e.uploadedById === v.userId && (e.reviewStatus === 'PENDING_REVIEW' || e.reviewStatus === 'REJECTED')) return true;
  if (canApproveExpense(v, e)) return true;
  return v.role === 'ADMIN' && e.reviewStatus === 'CONFIRMED';
}

/** Quien la subió puede retirarla mientras no esté aprobada; el Admin, siempre. */
export function canDeleteExpense(v: ExpenseViewer, e: ExpenseRef): boolean {
  if (v.role === 'ADMIN') return true;
  return e.uploadedById === v.userId && e.reviewStatus !== 'CONFIRMED';
}

export function canSubmitExpense(v: ExpenseViewer, e: ExpenseRef): boolean {
  return e.uploadedById === v.userId && (e.reviewStatus === 'PENDING_REVIEW' || e.reviewStatus === 'REJECTED');
}
