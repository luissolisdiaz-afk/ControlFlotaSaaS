/**
 * Pruebas de punta a punta: levantan la API compilada (dist/main.js) contra una base
 * PostgreSQL real con migraciones y seed aplicados, y la recorren por HTTP como lo harían
 * la web y las apps móviles. Uso: `npm run test:e2e` (ver README de la API).
 *
 * ⚠️ Modifica datos: usa una base desechable (DATABASE_URL de pruebas).
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { SEED_IDS } from '../prisma/seed/ids';
import { MovementMonitor } from '../src/gps/movement-monitor.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const PASSWORD = process.env.SEED_DEFAULT_PASSWORD ?? 'Demo1234!';
const prisma = new PrismaClient();
let server: ChildProcess;
let logs = '';

// PNG de 1×1 válido (para las evidencias).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

interface Res<T = any> {
  status: number;
  body: T;
}

async function api<T = any>(method: string, path: string, opts: { token?: string; body?: unknown; form?: FormData; headers?: Record<string, string> } = {}): Promise<Res<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

async function login(email: string, password = PASSWORD) {
  const res = await api('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, `login ${email}: ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string; user: { id: string } };
}

async function upload(token: string, kind = 'PHOTO'): Promise<string> {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'x.png');
  const res = await api('POST', '/uploads', { token, form });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.key;
}

const geo = (minutesAgo = 5) => ({
  latitude: -33.4489,
  longitude: -70.6693,
  accuracyM: 8,
  timestampUtc: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  timezone: 'America/Santiago',
  address: 'Santiago, Chile',
});

/** Respuestas que pasan todo el checklist de vehículo liviano. */
async function passingAnswers(token: string, odometer: number, override: Record<string, unknown> = {}) {
  const tpl = await prisma.checklistTemplateVersion.findUniqueOrThrow({ where: { templateId_version: { templateId: SEED_IDS.templates.tenantLightVehicle, version: 1 } } });
  const photo = await upload(token);
  const signature = await upload(token, 'SIGNATURE');
  const answers: Record<string, unknown> = {};
  for (const section of (tpl.schema as any).sections) {
    for (const q of section.questions) {
      if (q.type === 'boolean_tri') answers[q.id] = { value: 'PASS' };
      if (q.type === 'number') answers[q.id] = { value: q.semantic === 'odometer' ? odometer : 75 };
      if (q.type === 'photo') answers[q.id] = { photoKeys: [photo] };
      if (q.type === 'signature') answers[q.id] = { value: signature };
    }
  }
  return { ...answers, ...override };
}

before(async () => {
  server = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(PORT), DISABLE_JOBS: 'true', DISABLE_THROTTLE: 'true', ALLOW_PRIVATE_URLS: 'true', NODE_ENV: 'test', API_PUBLIC_URL: `http://127.0.0.1:${PORT}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout!.on('data', (d) => (logs += d));
  server.stderr!.on('data', (d) => (logs += d));
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch {
      /* aún arrancando */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`La API no arrancó:\n${logs}`);
});

after(async () => {
  server?.kill();
  await prisma.$disconnect();
});

describe('autenticación', () => {
  it('rechaza credenciales inválidas sin revelar si el correo existe', async () => {
    const a = await api('POST', '/auth/login', { body: { email: 'admin@transportes-andinos.example', password: 'mala-clave' } });
    const b = await api('POST', '/auth/login', { body: { email: 'nadie@example.com', password: 'mala-clave' } });
    assert.equal(a.status, 401);
    assert.equal(a.body.code, 'invalid_credentials');
    assert.deepEqual(a.body, b.body);
  });

  it('exige token y responde 401 con código estable', async () => {
    const res = await api('GET', '/vehicles');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'unauthorized');
  });

  it('rota el refresh token y detecta su reuso (revoca la familia)', async () => {
    const s = await login('supervisor@transportes-andinos.example');
    const r1 = await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert.equal(r1.status, 200);
    assert.notEqual(r1.body.refreshToken, s.refreshToken);
    const reuse = await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert.equal(reuse.status, 401);
    // El token nuevo también quedó revocado (robo probable).
    const r2 = await api('POST', '/auth/refresh', { body: { refreshToken: r1.body.refreshToken } });
    assert.equal(r2.status, 401);
  });

  it('GET /auth/me devuelve usuario, empresa con cargo mensual y legales pendientes', async () => {
    const s = await login('admin@transportes-andinos.example');
    const me = await api('GET', '/auth/me', { token: s.accessToken });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.role, 'ADMIN');
    assert.equal(me.body.tenant.slug, 'transportes-andinos-demo');
    assert.deepEqual(me.body.pendingLegal, []);
    assert.equal(me.body.user.passwordHash, undefined);
  });
});

describe('roles, permisos y aislamiento entre empresas', () => {
  let otherAdmin: string;
  before(async () => {
    const sa = await login('superadmin@controlflota.example');
    const email = `admin-${randomUUID().slice(0, 8)}@otra.example`;
    const logStart = logs.length;
    const created = await api('POST', '/platform/tenants', {
      token: sa.accessToken,
      body: {
        name: 'Otra Empresa', countryCode: 'cl', plan: 'standard', defaultLocale: 'es', timezone: 'America/Santiago',
        distanceUnit: 'KM', volumeUnit: 'LITERS', vehicleIdentifierLabel: 'Patente', adminEmail: email, adminFirstName: 'Ana', adminLastName: 'Otra',
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.status, 'TRIAL');
    // Invitación: el enlace aparece en el log (driver de correo `log`). Lo usamos para definir la clave.
    // Se busca solo en lo escrito después de crear la empresa y se espera a que llegue la línea.
    let token = '';
    for (let i = 0; i < 50 && !token; i++) {
      token = decodeURIComponent(/reset-password\?token=([^&\s]+)&invite=1/.exec(logs.slice(logStart))?.[1] ?? '');
      if (!token) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(token, 'no se encontró el enlace de invitación en el log');
    const reset = await api('POST', '/auth/password/reset', { body: { token, password: 'ClaveNueva123' } });
    assert.equal(reset.status, 204, JSON.stringify(reset.body));
    // El enlace es de un solo uso.
    assert.equal((await api('POST', '/auth/password/reset', { body: { token, password: 'OtraClave1234' } })).status, 400);
    const s = await login(email, 'ClaveNueva123');
    // Usuario nuevo: debe aceptar los términos antes de usar la app.
    const blocked = await api('GET', '/vehicles', { token: s.accessToken });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'legal_acceptance_required');
    const docs = await api('GET', '/legal/documents/current');
    const accepted = await api('POST', '/legal/acceptances', { token: s.accessToken, body: { documents: docs.body, method: 'ADMIN_ON_BEHALF_OF_TENANT' } });
    assert.equal(accepted.status, 201);
    assert.equal(accepted.body.length, docs.body.length);
    otherAdmin = s.accessToken;
  });

  it('una empresa no ve ni modifica datos de otra', async () => {
    assert.equal((await api('GET', `/vehicles/${SEED_IDS.vehicles.hilux}`, { token: otherAdmin })).status, 404);
    assert.equal((await api('PATCH', `/vehicles/${SEED_IDS.vehicles.hilux}`, { token: otherAdmin, body: { color: 'Negro' } })).status, 404);
    const users = await api('GET', '/users', { token: otherAdmin });
    assert.equal(users.body.length, 1);
    const vehicles = await api('GET', '/vehicles', { token: otherAdmin });
    assert.deepEqual(vehicles.body, []);
    // Las plantillas globales se copiaron a la empresa nueva.
    const tpls = await api('GET', '/checklist-templates?scope=tenant', { token: otherAdmin });
    assert.equal(tpls.body.length, 2);
    assert.equal((await api('GET', `/checklist-templates/${SEED_IDS.templates.tenantLightVehicle}`, { token: otherAdmin })).status, 404);
  });

  it('el trabajador no accede a la gestión y el subadmin respeta sus permisos', async () => {
    const w = await login('conductor1@transportes-andinos.example');
    assert.equal((await api('GET', '/vehicles', { token: w.accessToken })).status, 403);
    const sub = await login('supervisor@transportes-andinos.example');
    const create = await api('POST', '/users', {
      token: sub.accessToken,
      body: { role: 'WORKER', email: 'x@example.com', firstName: 'X', lastName: 'Y' },
    });
    assert.equal(create.status, 403);
    assert.equal(create.body.code, 'forbidden');
    assert.equal((await api('GET', '/platform/tenants', { token: sub.accessToken })).status, 403);
  });

  it('solo el Admin crea vehículos y conductores, aunque el supervisor tenga todos los permisos', async () => {
    const admin = await login('admin@transportes-andinos.example');
    const all = ['dashboard.view', 'trips.view', 'submissions.view', 'submissions.review', 'alerts.manage', 'maintenance.close', 'assignments.write', 'vehicles.write', 'users.write', 'templates.write'];
    assert.equal((await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { permissions: all } })).status, 200);
    const sub = await login('supervisor@transportes-andinos.example');
    const vehicle = await api('POST', '/vehicles', {
      token: sub.accessToken,
      body: { identifier: 'ZZZZ99', brand: 'Kia', model: 'Rio', year: 2024, type: 'LIGHT_VEHICLE', currentOdometerKm: 0 },
    });
    assert.equal(vehicle.status, 403);
    const user = await api('POST', '/users', { token: sub.accessToken, body: { role: 'WORKER', email: 'nuevo@example.com', firstName: 'N', lastName: 'C' } });
    assert.equal(user.status, 403);
    // Sí edita los vehículos de su alcance, pero no desactiva conductores.
    assert.equal((await api('PATCH', `/vehicles/${SEED_IDS.vehicles.volvo}`, { token: sub.accessToken, body: { color: 'Blanco' } })).status, 200);
    assert.equal((await api('PATCH', `/users/${SEED_IDS.users.worker1}`, { token: sub.accessToken, body: { isActive: false } })).status, 403);
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { permissions: null } });
  });

  it('el alcance por conductores limita a quién ve y asigna el supervisor', async () => {
    const admin = await login('admin@transportes-andinos.example');
    const patched = await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, {
      token: admin.accessToken,
      body: { driverScope: [SEED_IDS.users.worker1], permissions: ['assignments.write', 'users.write'] },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.deepEqual(patched.body.driverScope, [SEED_IDS.users.worker1]);
    // Solo acepta conductores de la empresa.
    const bad = await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { driverScope: [SEED_IDS.users.admin] } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 'invalid_driver_scope');

    const sub = await login('supervisor@transportes-andinos.example');
    const users = await api('GET', '/users', { token: sub.accessToken });
    assert.deepEqual(users.body.filter((u: any) => u.role === 'WORKER').map((u: any) => u.id), [SEED_IDS.users.worker1]);
    const assign = await api('POST', '/assignments', { token: sub.accessToken, body: { vehicleId: SEED_IDS.vehicles.volvo, driverId: SEED_IDS.users.worker2 } });
    assert.equal(assign.status, 404);
    assert.equal((await api('PATCH', `/users/${SEED_IDS.users.worker2}`, { token: sub.accessToken, body: { phone: '+56900000000' } })).status, 404);

    // El cambio de alcance queda auditado.
    const logs = await api('GET', `/audit-logs?entityType=user&entityId=${SEED_IDS.users.subadmin}`, { token: admin.accessToken });
    assert.equal(logs.status, 200);
    assert.ok(logs.body.some((l: any) => l.action === 'user.scope_changed' && l.data.after.driverScope?.[0] === SEED_IDS.users.worker1));
    assert.equal((await api('GET', '/audit-logs', { token: sub.accessToken })).status, 403);

    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { driverScope: null, permissions: null } });
    const again = await api('GET', '/users', { token: sub.accessToken });
    assert.equal(again.body.filter((u: any) => u.role === 'WORKER').length, 2);
  });

  it('modo vacaciones: el reemplazante hereda el alcance del titular solo durante el periodo', async () => {
    const admin = await login('admin@transportes-andinos.example');
    // Titular: solo ve el Volvo.
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { vehicleScope: [SEED_IDS.vehicles.volvo] } });
    // Reemplazante nuevo, sin vehículos ni conductores propios.
    const email = `reemplazo-${randomUUID().slice(0, 8)}@transportes-andinos.example`;
    const created = await api('POST', '/users', {
      token: admin.accessToken,
      body: { role: 'SUBADMIN', email, firstName: 'Rita', lastName: 'Reemplazo', vehicleScope: [], driverScope: [], permissions: ['dashboard.view'] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const subId = created.body.id as string;
    const bcrypt = await import('bcryptjs');
    await prisma.user.update({ where: { id: subId }, data: { passwordHash: await bcrypt.hash(PASSWORD, 4) } });
    const sub2 = await login(email);
    const docs = await api('GET', '/legal/documents/current');
    await api('POST', '/legal/acceptances', { token: sub2.accessToken, body: { documents: docs.body, method: 'SIGNUP_CHECKBOX' } });
    assert.equal((await api('GET', '/vehicles', { token: sub2.accessToken })).body.length, 0);

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
    const plus = (d: number) => new Date(Date.parse(`${today}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
    // Solo el Admin activa el modo vacaciones.
    const denied = await api('POST', '/substitutions', { token: sub2.accessToken, body: { absentId: SEED_IDS.users.subadmin, substituteId: subId, startsOn: plus(-1), endsOn: plus(3) } });
    assert.equal(denied.status, 403);
    const bad = await api('POST', '/substitutions', { token: admin.accessToken, body: { absentId: SEED_IDS.users.subadmin, substituteId: SEED_IDS.users.worker1, startsOn: today, endsOn: plus(3) } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 'substitution_requires_supervisors');

    const vac = await api('POST', '/substitutions', {
      token: admin.accessToken,
      body: { absentId: SEED_IDS.users.subadmin, substituteId: subId, startsOn: plus(-1), endsOn: plus(3), reason: 'Vacaciones de verano' },
    });
    assert.equal(vac.status, 201, JSON.stringify(vac.body));
    assert.equal(vac.body.status, 'ACTIVE');
    // No puede haber dos reemplazos del mismo titular a la vez.
    const overlap = await api('POST', '/substitutions', { token: admin.accessToken, body: { absentId: SEED_IDS.users.subadmin, substituteId: subId, startsOn: plus(2), endsOn: plus(5) } });
    assert.equal(overlap.status, 409);
    assert.equal(overlap.body.code, 'substitution_overlap');

    const vehicles = await api('GET', '/vehicles', { token: sub2.accessToken });
    assert.deepEqual(vehicles.body.map((v: any) => v.id), [SEED_IDS.vehicles.volvo]);
    const me = await api('GET', '/auth/me', { token: sub2.accessToken });
    assert.equal(me.body.access.coveringFor.length, 1);
    assert.equal(me.body.access.coveringFor[0].endsOn, plus(3));
    assert.deepEqual(me.body.access.vehicleScope, [SEED_IDS.vehicles.volvo]);

    // Terminar antes revierte en el acto.
    const ended = await api('POST', `/substitutions/${vac.body.id}/cancel`, { token: admin.accessToken });
    assert.equal(ended.status, 201);
    assert.equal(ended.body.status, 'CANCELLED');
    assert.equal((await api('GET', '/vehicles', { token: sub2.accessToken })).body.length, 0);
    assert.equal((await api('POST', `/substitutions/${vac.body.id}/cancel`, { token: admin.accessToken })).status, 409);

    // Licencia médica: mismo mecanismo, con prórroga de la fecha de término.
    const leave = await api('POST', '/substitutions', {
      token: admin.accessToken,
      body: { kind: 'MEDICAL_LEAVE', absentId: SEED_IDS.users.subadmin, substituteId: subId, startsOn: today, endsOn: plus(2) },
    });
    assert.equal(leave.status, 201, JSON.stringify(leave.body));
    assert.equal(leave.body.kind, 'MEDICAL_LEAVE');
    assert.equal((await api('GET', '/vehicles', { token: sub2.accessToken })).body.length, 1);
    const extended = await api('PATCH', `/substitutions/${leave.body.id}`, { token: admin.accessToken, body: { endsOn: plus(6) } });
    assert.equal(extended.status, 200, JSON.stringify(extended.body));
    assert.equal(extended.body.endsOn, plus(6));
    assert.equal((await api('PATCH', `/substitutions/${leave.body.id}`, { token: admin.accessToken, body: { endsOn: plus(-3) } })).status, 422);
    const leaveLog = await api('GET', `/audit-logs?entityType=substitution&entityId=${leave.body.id}`, { token: admin.accessToken });
    assert.equal(leaveLog.body[0].action, 'substitution.end_changed');
    assert.equal(leaveLog.body[0].data.previousEndsOn, plus(2));
    await api('POST', `/substitutions/${leave.body.id}/cancel`, { token: admin.accessToken });
    assert.equal((await api('GET', '/vehicles', { token: sub2.accessToken })).body.length, 0);

    // Un reemplazo programado para el futuro todavía no da acceso.
    const future = await api('POST', '/substitutions', { token: admin.accessToken, body: { absentId: SEED_IDS.users.subadmin, substituteId: subId, startsOn: plus(10), endsOn: plus(20) } });
    assert.equal(future.body.status, 'SCHEDULED');
    assert.equal((await api('GET', '/vehicles', { token: sub2.accessToken })).body.length, 0);

    const list = await api('GET', '/substitutions', { token: admin.accessToken });
    assert.deepEqual(list.body.map((s: any) => s.status).sort(), ['CANCELLED', 'CANCELLED', 'SCHEDULED']);
    assert.equal(list.body.find((s: any) => s.status === 'SCHEDULED').kind, 'VACATION');
    const audit = await api('GET', '/audit-logs?entityType=substitution', { token: admin.accessToken });
    assert.deepEqual(audit.body.map((l: any) => l.action), [
      'substitution.created', // programado
      'substitution.ended_early', // fin de la licencia
      'substitution.end_changed', // prórroga de la licencia
      'substitution.created', // licencia
      'substitution.ended_early', // fin de las vacaciones
      'substitution.created', // vacaciones
    ]);

    await api('POST', `/substitutions/${future.body.id}/cancel`, { token: admin.accessToken });
    await api('PATCH', `/users/${subId}`, { token: admin.accessToken, body: { isActive: false } });
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { vehicleScope: null } });
  });

  it('el alcance por vehículo del supervisor filtra lo que ve', async () => {
    const admin = await login('admin@transportes-andinos.example');
    const patched = await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { vehicleScope: [SEED_IDS.vehicles.volvo] } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const sub = await login('supervisor@transportes-andinos.example');
    const list = await api('GET', '/vehicles', { token: sub.accessToken });
    assert.deepEqual(list.body.map((v: any) => v.id), [SEED_IDS.vehicles.volvo]);
    assert.equal((await api('GET', `/vehicles/${SEED_IDS.vehicles.hilux}`, { token: sub.accessToken })).status, 404);
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin.accessToken, body: { vehicleScope: null } });
    assert.equal((await api('GET', '/vehicles', { token: sub.accessToken })).body.length, 3);
  });
});

describe('motor de checklists', () => {
  let worker: string;
  let admin: string;
  before(async () => {
    worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    admin = (await login('admin@transportes-andinos.example')).accessToken;
    // Estado limpio de la Hilux para que la prueba sea repetible.
    await prisma.trip.updateMany({ where: { vehicleId: SEED_IDS.vehicles.hilux, status: 'IN_PROGRESS' }, data: { status: 'CANCELLED', endedAt: new Date() } });
    await prisma.trip.updateMany({ where: { driverId: SEED_IDS.users.worker1, status: 'IN_PROGRESS' }, data: { status: 'CANCELLED', endedAt: new Date() } });
    await prisma.maintenanceAlert.updateMany({ where: { vehicleId: SEED_IDS.vehicles.hilux, status: { notIn: ['RESOLVED', 'DISMISSED'] } }, data: { status: 'DISMISSED' } });
    await prisma.vehicle.update({ where: { id: SEED_IDS.vehicles.hilux }, data: { status: 'OPERATIONAL' } });
  });

  async function submit(answers: unknown, extra: Record<string, unknown> = {}) {
    return api('POST', '/checklist-submissions', {
      token: worker,
      body: {
        clientSubmissionId: randomUUID(),
        templateId: SEED_IDS.templates.tenantLightVehicle,
        templateVersion: 1,
        vehicleId: SEED_IDS.vehicles.hilux,
        kind: 'PRE_TRIP',
        answers,
        start: geo(10),
        end: geo(2),
        capturedOffline: false,
        deviceInfo: { platform: 'test', appVersion: '1.0.0' },
        ...extra,
      },
    });
  }

  it('el inicio del conductor muestra sus vehículos con la plantilla publicada', async () => {
    const home = await api('GET', '/dashboard/worker', { token: worker });
    assert.equal(home.status, 200);
    const hilux = home.body.vehicles.find((v: any) => v.id === SEED_IDS.vehicles.hilux);
    assert.equal(hilux.template.status, 'PUBLISHED');
    assert.equal(hilux.shiftLabel, 'Turno día');
  });

  it('rechaza respuestas inválidas (odómetro menor, evidencia faltante)', async () => {
    const odo = (await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.hilux } })).currentOdometerKm;
    const low = await submit(await passingAnswers(worker, odo - 10));
    assert.equal(low.status, 422);
    assert.equal(low.body.code, 'invalid_answers');
    assert.equal(low.body.details.odometer, 'odometerBelowLast');
    const fail = await submit(await passingAnswers(worker, odo + 1, { horn: { value: 'FAIL', comment: 'No suena', photoKeys: ['local:abc'] } }));
    assert.equal(fail.status, 422);
    assert.equal(fail.body.code, 'evidence_not_uploaded');
  });

  it('aprobado abre la ruta; el reenvío es idempotente; no se puede abrir otra', async () => {
    const odo = (await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.hilux } })).currentOdometerKm + 25;
    const clientSubmissionId = randomUUID();
    const answers = await passingAnswers(worker, odo);
    const first = await submit(answers, { clientSubmissionId });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.submission.status, 'APPROVED');
    assert.equal(first.body.vehicleStatus, 'IN_ROUTE');
    assert.equal(first.body.trip.status, 'IN_PROGRESS');
    assert.equal(first.body.submission.templateName, 'Vehículo Liviano');
    const again = await submit(answers, { clientSubmissionId });
    assert.equal(again.body.submission.id, first.body.submission.id);
    assert.equal(await prisma.checklistSubmission.count({ where: { clientSubmissionId } }), 1);
    const second = await submit(await passingAnswers(worker, odo + 1));
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'trip_already_in_progress');

    const end = await api('POST', `/trips/${first.body.trip.id}/end`, { token: worker, body: { odometerKm: odo + 120, end: geo(0) } });
    assert.equal(end.status, 200, JSON.stringify(end.body));
    assert.equal(end.body.status, 'COMPLETED');
    const v = await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.hilux } });
    assert.equal(v.status, 'OPERATIONAL');
    assert.equal(v.currentOdometerKm, odo + 120);
  });

  it('descarga todas las fotos de un checklist en un ZIP', async () => {
    const att = await prisma.attachment.findFirstOrThrow({ where: { tenantId: SEED_IDS.tenant, submissionId: { not: null }, submission: { driverId: SEED_IDS.users.worker1 } }, orderBy: { createdAt: 'desc' } });
    const expected = await prisma.attachment.count({ where: { submissionId: att.submissionId } });
    const res = await fetch(`${BASE}/checklist-submissions/${att.submissionId}/photos.zip`, { headers: { Authorization: `Bearer ${admin}` } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename=".*\.zip"/);
    const zip = Buffer.from(await res.arrayBuffer());
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    const eocd = zip.subarray(zip.length - 22);
    assert.equal(eocd.readUInt32LE(0), 0x06054b50);
    assert.equal(eocd.readUInt16LE(10), expected);
    assert.ok(zip.includes(Buffer.from('Firma del conductor.png')));
    // Otro conductor no puede descargar el checklist ajeno.
    const other = (await login('conductor2@transportes-andinos.example')).accessToken;
    const denied = await fetch(`${BASE}/checklist-submissions/${att.submissionId}/photos.zip`, { headers: { Authorization: `Bearer ${other}` } });
    assert.equal(denied.status, 404);
  });

  it('falla crítica bloquea el vehículo, crea la alerta y el Admin lo libera al resolver', async () => {
    const odo = (await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.hilux } })).currentOdometerKm;
    const photo = await upload(worker);
    const res = await submit(await passingAnswers(worker, odo, { service_brake: { value: 'FAIL', comment: 'Pedal esponjoso', photoKeys: [photo] } }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.submission.status, 'REJECTED_CRITICAL');
    assert.equal(res.body.vehicleStatus, 'MAINTENANCE_REQUIRED');
    assert.equal(res.body.trip, null);
    assert.equal(res.body.alert.severity, 'CRITICAL');
    assert.equal(res.body.alert.blocksVehicle, true);
    assert.equal(res.body.alert.failedItems[0].questionId, 'service_brake');

    const blocked = await submit(await passingAnswers(worker, odo));
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'vehicle_blocked');

    const kpis = await api('GET', '/dashboard/company', { token: admin });
    assert.ok(kpis.body.criticalAlertsOpen >= 1);
    assert.ok(kpis.body.fleetBlocked >= 1);

    const resolved = await api('PATCH', `/alerts/${res.body.alert.id}`, { token: admin, body: { status: 'RESOLVED', resolutionNotes: 'Pastillas cambiadas' } });
    assert.equal(resolved.status, 200);
    const v = await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.hilux } });
    assert.equal(v.status, 'OPERATIONAL');
    const reopen = await api('PATCH', `/alerts/${res.body.alert.id}`, { token: admin, body: { status: 'OPEN' } });
    assert.equal(reopen.body.code, 'alert_closed');
  });

  it('incidente en ruta idempotente por clientIncidentId', async () => {
    const clientIncidentId = randomUUID();
    const body = { clientIncidentId, vehicleId: SEED_IDS.vehicles.navara, title: 'Pinchazo', description: 'Neumático trasero', severity: 'MEDIUM', blocksVehicle: false, photoKeys: [], location: geo(1) };
    const a = await api('POST', '/alerts/incidents', { token: worker, body });
    const b = await api('POST', '/alerts/incidents', { token: worker, body });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(a.body.id, b.body.id);
    assert.equal(a.body.source, 'ROUTE_INCIDENT');
  });

  it('editar la plantilla no afecta al conductor hasta publicar (versión nueva)', async () => {
    const tpl = await api('GET', `/checklist-templates/${SEED_IDS.templates.tenantLightVehicle}`, { token: admin });
    const edited = await api('PATCH', `/checklist-templates/${tpl.body.id}`, {
      token: admin,
      body: { name: tpl.body.name, description: tpl.body.description, kind: 'PRE_TRIP', vehicleTypes: tpl.body.vehicleTypes, schema: tpl.body.schema },
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.status, 'DRAFT');
    const seen = await api('GET', `/checklist-templates/${tpl.body.id}`, { token: worker });
    assert.equal(seen.body.status, 'PUBLISHED');
    const published = await api('POST', `/checklist-templates/${tpl.body.id}/publish`, { token: admin });
    assert.equal(published.body.status, 'PUBLISHED');
    assert.equal(published.body.version, tpl.body.version + 1);
    const invalid = await api('POST', '/checklist-templates', { token: admin, body: { name: 'Mala', kind: 'PRE_TRIP', vehicleTypes: [], schema: { schemaVersion: 1, sections: [] } } });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.code, 'invalid_template');
  });
});

describe('panel del dueño: facturación', () => {
  let sa: string;
  before(async () => {
    sa = (await login('superadmin@controlflota.example')).accessToken;
  });

  it('resumen con MRR, cuentas por cobrar y meses', async () => {
    const res = await api('GET', '/platform/billing/summary', { token: sa });
    assert.equal(res.status, 200);
    const clp = res.body.byCurrency.find((c: any) => c.currency === 'CLP');
    assert.ok(clp.mrr >= 129_000);
    assert.equal(clp.revenueByMonth.length, 12);
    assert.ok('pending' in clp.revenueByMonth[0]);
  });

  it('marca pagada una factura (pago por el saldo) y no permite pagar de más', async () => {
    const list = await api('GET', `/platform/invoices?tenantId=${SEED_IDS.tenant}&status=ISSUED`, { token: sa });
    const open = list.body.items[0];
    if (!open) return; // ya pagada en una ejecución anterior
    const over = await api('POST', `/platform/invoices/${open.id}/payments`, { token: sa, body: { amount: open.balance + 1, method: 'CASH' } });
    assert.equal(over.status, 422);
    const paid = await api('POST', `/platform/invoices/${open.id}/mark-paid`, { token: sa, body: { reference: 'TRX-1' } });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.status, 'PAID');
    assert.equal(paid.body.balance, 0);
  });

  it('facturar un mes es idempotente', async () => {
    const month = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 1)).toISOString().slice(0, 7);
    const a = await api('POST', '/platform/invoices/generate', { token: sa, body: { month } });
    const b = await api('POST', '/platform/invoices/generate', { token: sa, body: { month } });
    assert.equal(a.status, 200);
    assert.equal(b.body.created.length, 0);
  });

  it('la empresa ve sus facturas', async () => {
    const admin = await login('admin@transportes-andinos.example');
    const res = await api('GET', '/tenant/invoices', { token: admin.accessToken });
    assert.equal(res.status, 200);
    assert.ok(res.body.items.every((i: any) => i.tenantId === SEED_IDS.tenant));
  });
});

describe('integraciones GPS', () => {
  let admin: string;
  let traccar: Server;
  before(async () => {
    admin = (await login('admin@transportes-andinos.example')).accessToken;
    await prisma.vehicle.updateMany({ where: { tenantId: SEED_IDS.tenant, id: { not: SEED_IDS.vehicles.volvo } }, data: { gpsIntegrationId: null, externalGpsId: null, externalGpsProvider: null } });
    await prisma.vehicle.update({ where: { id: SEED_IDS.vehicles.volvo }, data: { gpsIntegrationId: null } });
    await prisma.gpsIntegration.deleteMany({ where: { tenantId: SEED_IDS.tenant } });
    // Servidor Traccar simulado.
    traccar = createServer((req, res) => {
      if (req.headers.authorization !== `Basic ${Buffer.from('demo:secreto').toString('base64')}`) {
        res.writeHead(401).end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/devices') res.end(JSON.stringify([{ id: 7, name: 'Camión Volvo', uniqueId: '357073291234567', positionId: 1 }, { id: 8, name: 'Hilux rk·tb 21 (Juan)', uniqueId: 'IMEI-HILUX', positionId: 2 }]));
      else if (req.url === '/api/positions')
        res.end(JSON.stringify([{ deviceId: 7, latitude: -33.45, longitude: -70.66, fixTime: new Date().toISOString(), speed: 10, course: 90, attributes: { totalDistance: 312_500_000 } }]));
      else res.writeHead(404).end();
    }).listen(0);
  });
  after(() => traccar.close());

  it('Traccar: prueba la conexión y lista equipos con el vehículo vinculado', async () => {
    const port = (traccar.address() as { port: number }).port;
    const created = await api('POST', '/integrations/gps', { token: admin, body: { provider: 'TRACCAR', baseUrl: `http://127.0.0.1:${port}`, username: 'demo', secret: 'secreto' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.hasSecret, true);
    assert.equal(created.body.secret, undefined);
    assert.match(created.body.webhookUrl, /\/webhooks\/gps\//);
    const test = await api('POST', `/integrations/gps/${created.body.id}/test`, { token: admin });
    assert.equal(test.body.ok, true);
    assert.equal(test.body.deviceCount, 2);
    const devices = await api('GET', `/integrations/gps/${created.body.id}/devices`, { token: admin });
    assert.equal(devices.body[0].externalId, '357073291234567');
    // El Volvo del seed tiene ese IMEI con proveedor "traccar".
    assert.equal(devices.body[0].linkedVehicleId, SEED_IDS.vehicles.volvo);
    // La patente RKTB-21 de la Hilux aparece en el nombre de la unidad: se sugiere y se vincula sola.
    assert.equal(devices.body[1].suggestedVehicleId, SEED_IDS.vehicles.hilux);
    const auto = await api('POST', `/integrations/gps/${created.body.id}/auto-link`, { token: admin });
    assert.equal(auto.status, 200, JSON.stringify(auto.body));
    assert.deepEqual(auto.body.linked.map((l: any) => [l.vehicleId, l.externalId]), [[SEED_IDS.vehicles.hilux, 'IMEI-HILUX']]);
    const again = await api('POST', `/integrations/gps/${created.body.id}/auto-link`, { token: admin });
    assert.equal(again.body.linked.length, 0);
    // Se deja como estaba para que la suite sea repetible.
    assert.equal((await api('PUT', `/vehicles/${SEED_IDS.vehicles.hilux}/gps-link`, { token: admin, body: null })).status, 204);
  });

  it('webhook genérico: con token válido actualiza la ubicación; con token malo responde 404', async () => {
    const created = await api('POST', '/integrations/gps', { token: admin, body: { provider: 'GENERIC_WEBHOOK', name: 'WOX' } });
    assert.equal(created.status, 201);
    const link = await api('PUT', `/vehicles/${SEED_IDS.vehicles.navara}/gps-link`, { token: admin, body: { integrationId: created.body.id, externalId: 'IMEI-NAVARA' } });
    assert.equal(link.status, 204, JSON.stringify(link.body));
    const url = new URL(created.body.webhookUrl);
    const recordedAt = new Date().toISOString();
    const ok = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ positions: [{ imei: 'IMEI-NAVARA', latitude: -33.4, longitude: -70.6, timestamp: recordedAt, speedKph: 50 }, { imei: 'DESCONOCIDO', latitude: 1, longitude: 1, timestamp: recordedAt }] }) });
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.deepEqual(body, { accepted: 1, unknownDevices: 1 });
    const v = await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.navara } });
    assert.equal(v.lastKnownLatitude, -33.4);
    const bad = await fetch(`${BASE}/webhooks/gps/${created.body.id}/token-malo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(bad.status, 404);
  });

  it('alertas de ruta: sin movimiento (se cierra sola al moverse), conductor lejos y movimiento sin ruta', async () => {
    const monitor = new MovementMonitor(prisma as unknown as PrismaService, { notify: () => undefined });
    const worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    await prisma.maintenanceAlert.deleteMany({ where: { tenantId: SEED_IDS.tenant, dedupeKey: { startsWith: 'gps:' } } });
    await prisma.trip.updateMany({ where: { driverId: SEED_IDS.users.worker1, status: 'IN_PROGRESS' }, data: { status: 'CANCELLED', endedAt: new Date() } });
    await prisma.trip.updateMany({ where: { vehicleId: { in: [SEED_IDS.vehicles.navara, SEED_IDS.vehicles.volvo] }, status: 'IN_PROGRESS' }, data: { status: 'CANCELLED', endedAt: new Date() } });
    await prisma.telemetryReading.deleteMany({ where: { vehicleId: { in: [SEED_IDS.vehicles.navara, SEED_IDS.vehicles.volvo] } } });
    await prisma.maintenanceAlert.updateMany({ where: { vehicleId: SEED_IDS.vehicles.navara, status: { notIn: ['RESOLVED', 'DISMISSED'] } }, data: { status: 'DISMISSED', resolvedAt: new Date() } });
    await prisma.vehicle.update({ where: { id: SEED_IDS.vehicles.navara }, data: { status: 'OPERATIONAL' } });
    const reading = (vehicleId: string, at: number, latitude: number, speedKph = 0) =>
      prisma.telemetryReading.create({ data: { tenantId: SEED_IDS.tenant, vehicleId, provider: 'webhook', latitude, longitude: -70.6, speedKph, recordedAt: new Date(at) } });

    // La Navara (vinculada por webhook en la prueba anterior) reportó hace poco a ~8 km del conductor.
    const navara = await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.navara } });
    await prisma.vehicle.update({ where: { id: navara.id }, data: { lastKnownAt: new Date(Date.now() - 12 * 60_000), lastKnownLatitude: -33.4, lastKnownLongitude: -70.6 } });
    const odo = navara.currentOdometerKm + 10;
    const res = await api('POST', '/checklist-submissions', {
      token: worker,
      body: {
        clientSubmissionId: randomUUID(),
        templateId: SEED_IDS.templates.tenantLightVehicle,
        templateVersion: 1,
        vehicleId: navara.id,
        kind: 'PRE_TRIP',
        answers: await passingAnswers(worker, odo),
        start: geo(10),
        end: geo(2),
        capturedOffline: false,
        deviceInfo: { platform: 'test', appVersion: '1.0.0' },
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const trip = res.body.trip;
    const start = Date.parse(trip.startedAt);
    await reading(navara.id, start - 5 * 60_000, -33.4);
    await reading(navara.id, start + 10 * 60_000, -33.4001, 40); // pico aislado: no es movimiento

    // 40 minutos después del inicio sin moverse: alerta. También avisa que el teléfono estaba lejos.
    const t1 = new Date(start + 40 * 60_000);
    // (Puede sumar avisos de rutas de corridas anteriores de esta suite; se revisan las de esta ruta.)
    await monitor.runOnce(t1, SEED_IDS.tenant);
    const still = await prisma.maintenanceAlert.findFirstOrThrow({ where: { tenantId: SEED_IDS.tenant, dedupeKey: `gps:trip-still:${trip.id}` } });
    assert.equal(still.source, 'TELEMETRY');
    assert.match(still.title, /no se mueve/);
    assert.ok(await prisma.maintenanceAlert.findFirst({ where: { tenantId: SEED_IDS.tenant, dedupeKey: `gps:far:${trip.id}` } }));
    assert.equal((await monitor.runOnce(t1, SEED_IDS.tenant)).created, 0, 'idempotente');

    // El camión arranca: la alerta se cierra sola.
    await reading(navara.id, start + 45 * 60_000, -33.39);
    const r2 = await monitor.runOnce(new Date(start + 46 * 60_000), SEED_IDS.tenant);
    assert.equal(r2.resolved, 1);
    assert.equal((await prisma.maintenanceAlert.findUniqueOrThrow({ where: { id: still.id } })).status, 'RESOLVED');
    const ended = await api('POST', `/trips/${trip.id}/end`, { token: worker, body: { odometerKm: odo + 30, end: geo(0) } });
    assert.equal(ended.status, 200, JSON.stringify(ended.body));

    // El Volvo se mueve hace 30 minutos y nadie inició ruta: alerta alta.
    const now = Date.now();
    await prisma.vehicle.update({ where: { id: SEED_IDS.vehicles.volvo }, data: { lastKnownAt: new Date(now - 60_000) } });
    await reading(SEED_IDS.vehicles.volvo, now - 40 * 60_000, -33.5);
    await reading(SEED_IDS.vehicles.volvo, now - 30 * 60_000, -33.49, 35);
    await reading(SEED_IDS.vehicles.volvo, now - 29 * 60_000, -33.48, 50);
    await monitor.runOnce(new Date(now), SEED_IDS.tenant);
    const moving = await prisma.maintenanceAlert.findFirstOrThrow({ where: { tenantId: SEED_IDS.tenant, vehicleId: SEED_IDS.vehicles.volvo, dedupeKey: { startsWith: 'gps:moving-no-trip:' } } });
    assert.equal(moving.severity, 'HIGH');
    assert.equal((await monitor.runOnce(new Date(now), SEED_IDS.tenant)).created, 0, 'un aviso por episodio');
  });

  it('cada empresa ajusta los umbrales del GPS', async () => {
    const res = await api('PATCH', '/tenant', { token: admin, body: { gpsRules: { tripNoMovementMinutes: 45, movementSpeedKph: 15 } } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.settings.gpsRules.tripNoMovementMinutes, 45);
    assert.equal(res.body.settings.gpsRules.movementSpeedKph, 15);
    assert.equal(res.body.settings.gpsRules.movementDistanceM, 300);
    const bad = await api('PATCH', '/tenant', { token: admin, body: { gpsRules: { movementConsecutiveReadings: 0 } } });
    assert.equal(bad.status, 422);
    await api('PATCH', '/tenant', { token: admin, body: { gpsRules: { tripNoMovementMinutes: 30, movementSpeedKph: 10 } } });
  });

  it('GPSWOX aún no está disponible (501)', async () => {
    const res = await api('POST', '/integrations/gps', { token: admin, body: { provider: 'GPSWOX', baseUrl: 'https://example.com', secret: 'x' } });
    assert.equal(res.status, 501);
  });
});

describe('cumplimiento', () => {
  it('cancelación en un paso y reanudación', async () => {
    const admin = await login('admin@transportes-andinos.example');
    const cancel = await api('POST', '/tenant/subscription/cancel', { token: admin.accessToken, body: { reason: 'Prueba' } });
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    assert.ok(cancel.body.cancelEffectiveAt);
    const resume = await api('POST', '/tenant/subscription/resume', { token: admin.accessToken });
    assert.equal(resume.body.cancelRequestedAt, null);
  });

  it('cookie consent público y preferencias de correo opt-in', async () => {
    const consent = await api('POST', '/cookie-consents', { body: { visitorId: randomUUID(), policyVersion: '2026-11-25', analytics: false, marketing: false } });
    assert.equal(consent.status, 204);
    const w = await login('conductor2@transportes-andinos.example');
    const prefs = await api('PUT', '/me/email-preferences', { token: w.accessToken, body: { MARKETING: true } });
    assert.equal(prefs.body.MARKETING, true);
    assert.equal(prefs.body.PRODUCT_UPDATES, false);
  });
});
