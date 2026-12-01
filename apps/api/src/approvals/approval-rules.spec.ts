import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { summarizeApprovals } from './approval-rules';

describe('summarizeApprovals', () => {
  it('suma solo los tipos con pendientes, en orden fijo', () => {
    assert.deepEqual(summarizeApprovals({ renewals: 2, leaves: 1, expenses: 0, maintenance: 3 }), {
      total: 6,
      items: [
        { kind: 'leaves', count: 1 },
        { kind: 'renewals', count: 2 },
        { kind: 'maintenance', count: 3 },
      ],
    });
  });

  it('un tipo que no aplica (null, p. ej. sin la función Pro) no aparece', () => {
    assert.deepEqual(summarizeApprovals({ expenses: null, leaves: 0 }), { total: 0, items: [] });
  });
});
