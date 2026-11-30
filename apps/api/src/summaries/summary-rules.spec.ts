import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dueSummary, localHour, previousPeriod, summaryPrefsOf } from './summary-rules';

describe('resumen periódico', () => {
  it('lee las preferencias y migra el antiguo "resumen diario"', () => {
    assert.deepEqual(summaryPrefsOf(null), { frequency: 'OFF', hour: 8, toSupervisors: false });
    assert.equal(summaryPrefsOf({ notifications: { dailyDigest: true } }).frequency, 'DAILY');
    assert.deepEqual(summaryPrefsOf({ notifications: { summaryFrequency: 'WEEKLY', summaryHour: 7, summaryToSupervisors: true, dailyDigest: true } }), { frequency: 'WEEKLY', hour: 7, toSupervisors: true });
    assert.equal(summaryPrefsOf({ notifications: { summaryFrequency: 'MONTHLY', summaryHour: 99 } }).hour, 8);
  });

  it('calcula el período cerrado anterior', () => {
    assert.deepEqual(
      { from: previousPeriod('DAILY', '2026-11-30').from, key: previousPeriod('DAILY', '2026-11-30').deliveryKey },
      { from: '2026-11-29', key: 'D:2026-11-29' },
    );
    const w = previousPeriod('WEEKLY', '2026-11-30'); // lunes
    assert.equal(w.from, '2026-11-23');
    assert.equal(w.to, '2026-11-29');
    assert.equal(w.deliveryKey, 'W:2026-W48');
    const m = previousPeriod('MONTHLY', '2026-12-01');
    assert.deepEqual([m.from, m.to, m.deliveryKey], ['2026-11-01', '2026-11-30', 'M:2026-11']);
    assert.equal(previousPeriod('MONTHLY', '2026-01-15').deliveryKey, 'M:2025-12');
  });

  it('espera la hora elegida el primer día y después envía lo pendiente', () => {
    const daily = { frequency: 'DAILY' as const, hour: 8, toSupervisors: false };
    assert.equal(dueSummary(daily, '2026-11-30', 7), null);
    assert.equal(dueSummary(daily, '2026-11-30', 8)?.deliveryKey, 'D:2026-11-29');
    const weekly = { ...daily, frequency: 'WEEKLY' as const };
    assert.equal(dueSummary(weekly, '2026-11-30', 6), null); // lunes antes de la hora
    assert.equal(dueSummary(weekly, '2026-12-01', 0)?.deliveryKey, 'W:2026-W48'); // martes: pendiente
    assert.equal(dueSummary({ ...daily, frequency: 'OFF' }, '2026-11-30', 12), null);
  });

  it('hora local según zona horaria', () => {
    assert.equal(localHour(new Date('2026-11-30T12:00:00Z'), 'America/Santiago'), 9);
    assert.equal(localHour(new Date('2026-11-30T03:30:00Z'), 'UTC'), 3);
  });
});
