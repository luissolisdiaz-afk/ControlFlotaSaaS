import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canApproveExpense, canDeleteExpense, canEditExpense, canSubmitExpense, statusOnSubmit, type ExpenseViewer } from './expense-rules';

const admin: ExpenseViewer = { userId: 'a', role: 'ADMIN', driverScope: null };
const sup: ExpenseViewer = { userId: 's', role: 'SUBADMIN', driverScope: ['w1'] };
const supAll: ExpenseViewer = { userId: 's2', role: 'SUBADMIN', driverScope: null };
const w1: ExpenseViewer = { userId: 'w1', role: 'WORKER', driverScope: null };

describe('rendición de gastos: quién aprueba', () => {
  it('el gasto del supervisor lo aprueba el Admin, no otro supervisor', () => {
    const e = { uploadedById: 's', uploaderRole: 'SUBADMIN' as const, reviewStatus: 'SUBMITTED' as const };
    assert.equal(canApproveExpense(admin, e), true);
    assert.equal(canApproveExpense(supAll, e), false);
    assert.equal(canApproveExpense(sup, e), false); // ni el mismo
  });

  it('el gasto del conductor lo aprueba su supervisor (alcance) o el Admin', () => {
    const e = { uploadedById: 'w1', uploaderRole: 'WORKER' as const, reviewStatus: 'SUBMITTED' as const };
    assert.equal(canApproveExpense(sup, e), true);
    assert.equal(canApproveExpense(admin, e), true);
    assert.equal(canApproveExpense(sup, { ...e, uploadedById: 'w9' }), false);
    assert.equal(canApproveExpense(w1, e), false);
    assert.equal(canApproveExpense(sup, { ...e, reviewStatus: 'PENDING_REVIEW' }), false);
  });

  it('el Admin queda aprobado al enviar; los demás quedan por aprobar', () => {
    assert.equal(statusOnSubmit('ADMIN'), 'CONFIRMED');
    assert.equal(statusOnSubmit('SUBADMIN'), 'SUBMITTED');
    assert.equal(statusOnSubmit('WORKER'), 'SUBMITTED');
  });

  it('editar, enviar y borrar según el estado', () => {
    const draft = { uploadedById: 'w1', uploaderRole: 'WORKER' as const, reviewStatus: 'PENDING_REVIEW' as const };
    assert.equal(canEditExpense(w1, draft), true);
    assert.equal(canSubmitExpense(w1, draft), true);
    assert.equal(canSubmitExpense(w1, { ...draft, reviewStatus: 'REJECTED' }), true);
    assert.equal(canEditExpense(w1, { ...draft, reviewStatus: 'SUBMITTED' }), false);
    assert.equal(canEditExpense(sup, { ...draft, reviewStatus: 'SUBMITTED' }), true); // corrige antes de aprobar
    assert.equal(canSubmitExpense(sup, { ...draft, reviewStatus: 'SUBMITTED' }), false);
    assert.equal(canEditExpense(admin, { ...draft, reviewStatus: 'CONFIRMED' }), true);
    assert.equal(canDeleteExpense(w1, { ...draft, reviewStatus: 'CONFIRMED' }), false);
    assert.equal(canDeleteExpense(w1, { ...draft, reviewStatus: 'SUBMITTED' }), true);
    assert.equal(canDeleteExpense(admin, { ...draft, reviewStatus: 'CONFIRMED' }), true);
  });
});
