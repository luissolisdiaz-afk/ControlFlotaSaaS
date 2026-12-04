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
import { createServer as createTcpServer } from 'node:net';
import { deflateSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { SEED_IDS } from '../prisma/seed/ids';
import { buildDemoInvoicePdf, buildSimplePdf } from '../src/expenses/simple-pdf';
import { documentRulesOf, regimeFor, suggestDueDate } from '../src/documents/prt-rules';
import { computeDriverScore, DEFAULT_DRIVER_SCORING_RULES } from '../src/driver-scoring/scoring';
import { MovementMonitor } from '../src/gps/movement-monitor.service';
import type { MailMessage, MailService } from '../src/mail/mail.service';
import { DataRetentionService } from '../src/tenant/data-retention.service';
import { StorageService } from '../src/uploads/storage.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const PASSWORD = process.env.SEED_DEFAULT_PASSWORD ?? 'Demo1234!';
const prisma = new PrismaClient();
let server: ChildProcess;
let logs = '';
/** Traccar simulado para la entrada desde Roadsafe GPS: sesión (JSESSIONID) → usuario. */
const traccarSessions: Record<string, object> = {};
let traccarSso: Server;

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
  // Sin SMTP ni WhatsApp configurados: los correos van al log (las pruebas leen enlaces de ahí).
  await prisma.platformSetting.deleteMany();
  traccarSso = createServer((req, res) => {
    const sid = /JSESSIONID=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const user = req.url === '/api/session' && sid ? traccarSessions[sid] : undefined;
    if (!user) return void res.writeHead(404).end();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(user));
  });
  await new Promise<void>((r) => traccarSso.listen(0, '127.0.0.1', () => r()));
  const traccarUrl = `http://127.0.0.1:${(traccarSso.address() as { port: number }).port}`;
  server = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(PORT), DISABLE_JOBS: 'true', DISABLE_THROTTLE: 'true', ALLOW_PRIVATE_URLS: 'true', NODE_ENV: 'test', API_PUBLIC_URL: `http://127.0.0.1:${PORT}`, TRACCAR_SSO_URL: traccarUrl },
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
  if (process.env.E2E_LOGS) console.log(logs.slice(-6000));
  server?.kill();
  traccarSso?.close();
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
    assert.equal(created.body.status, 'ACTIVE');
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
    // Checklist diario: un aviso por vehículo y nunca por un vehículo bloqueado.
    assert.ok(kpis.body.checklistDay);
    assert.equal(kpis.body.pendingChecklistsToday, kpis.body.pendingToday.length);
    assert.equal(new Set(kpis.body.pendingToday.map((p: { vehicleId: string }) => p.vehicleId)).size, kpis.body.pendingToday.length);
    assert.ok(!kpis.body.pendingToday.some((p: { vehicleId: string }) => p.vehicleId === SEED_IDS.vehicles.hilux));
    // Solo con actividad: sin rutas ni GPS hoy, los vehículos detenidos no se piden.
    const onlyActivity = await api('PATCH', '/tenant', { token: admin, body: { checklistRules: { requireWhen: 'ACTIVITY_ONLY', holidays: ['2026-12-25'] } } });
    assert.equal(onlyActivity.status, 200, JSON.stringify(onlyActivity.body));
    assert.deepEqual(onlyActivity.body.settings.checklistRules, { requireWhen: 'ACTIVITY_ONLY', operatingDays: [1, 2, 3, 4, 5, 6], holidays: ['2026-12-25'] });
    const quiet = await api('GET', '/dashboard/company', { token: admin });
    assert.equal(quiet.body.checklistDay.operating, false);
    assert.ok(quiet.body.pendingToday.every((p: { reason: string }) => p.reason === 'ACTIVITY'));
    const bad = await api('PATCH', '/tenant', { token: admin, body: { checklistRules: { operatingDays: [8] } } });
    assert.equal(bad.status, 422);
    await api('PATCH', '/tenant', { token: admin, body: { checklistRules: { requireWhen: 'OPERATING_DAYS', holidays: [] } } });
    // Días de operación propios del móvil (vacío = los de la empresa).
    const own = await api('PATCH', `/vehicles/${SEED_IDS.vehicles.navara}`, { token: admin, body: { operatingDays: [5, 1, 3, 3] } });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual(own.body.operatingDays, [1, 3, 5]);
    const badDays = await api('PATCH', `/vehicles/${SEED_IDS.vehicles.navara}`, { token: admin, body: { operatingDays: [0] } });
    assert.equal(badDays.status, 422);
    const back = await api('PATCH', `/vehicles/${SEED_IDS.vehicles.navara}`, { token: admin, body: { operatingDays: [] } });
    assert.deepEqual(back.body.operatingDays, []);
    assert.equal(own.body.scheduleMode, 'WEEKLY');
    assert.equal(back.body.scheduleMode, 'COMPANY');

    // Calendario personalizado y planilla: un solo modo por móvil, cada uno con sus fechas.
    const navara = SEED_IDS.vehicles.navara;
    await api('PATCH', '/tenant', { token: admin, body: { checklistRules: { requireWhen: 'OPERATING_DAYS', operatingDays: [1, 2, 3, 4, 5, 6, 7], holidays: [] } } });
    const scheduled = async () => {
      const k = await api('GET', '/dashboard/company', { token: admin });
      return k.body.pendingToday.some((p: { vehicleId: string; reason: string }) => p.vehicleId === navara && p.reason === 'SCHEDULED');
    };
    const eligible = await scheduled(); // con la empresa operando todos los días
    const { today } = (await api('GET', `/vehicles/${navara}/operating-dates`, { token: admin })).body;
    const plus = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const dmy = (d: string) => d.split('-').reverse().join('-');
    const cal = await api('PATCH', `/vehicles/${navara}`, { token: admin, body: { scheduleMode: 'CALENDAR', calendarDates: [plus(1), plus(3), '2020-01-01'] } });
    assert.equal(cal.status, 200, JSON.stringify(cal.body));
    assert.equal(cal.body.scheduleMode, 'CALENDAR');
    assert.deepEqual((await api('GET', `/vehicles/${navara}/operating-dates`, { token: admin })).body.calendar, [plus(1), plus(3)]);
    assert.equal(await scheduled(), false); // hoy no está marcado
    await api('PATCH', `/vehicles/${navara}`, { token: admin, body: { calendarDates: [today, plus(1)] } });
    // Feriado de la empresa: la fecha marcada en el calendario manda igual.
    await api('PATCH', '/tenant', { token: admin, body: { checklistRules: { holidays: [today] } } });
    assert.equal(await scheduled(), eligible);
    // Enviar operatingDays (cliente antiguo) no saca al móvil del calendario.
    assert.equal((await api('PATCH', `/vehicles/${navara}`, { token: admin, body: { operatingDays: [1] } })).body.scheduleMode, 'CALENDAR');

    const rows = [
      { row: 1, date: 'Fecha', plate: 'Patente' },
      { row: 2, date: dmy(plus(2)), plate: 'sfgh 58' },
      { row: 3, date: '31-02-2026', plate: 'SFGH-58' },
      { row: 4, date: plus(2), plate: 'NO-EXISTE' },
      { row: 5, date: plus(4), plate: 'SFGH58' },
    ];
    assert.equal((await api('POST', '/vehicles/operating-dates/import', { token: worker, body: { rows } })).status, 403);
    const preview = await api('POST', '/vehicles/operating-dates/import', { token: admin, body: { rows } });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.applied, false);
    assert.equal(preview.body.counts.OK, 2);
    assert.equal(preview.body.counts.INVALID_DATE, 2);
    assert.equal(preview.body.counts.UNKNOWN_PLATE, 1);
    assert.deepEqual(preview.body.vehicles, [{ vehicleId: navara, identifier: 'SFGH-58', dates: [plus(2), plus(4)], previousMode: 'CALENDAR' }]);
    assert.equal((await prisma.vehicle.findUniqueOrThrow({ where: { id: navara } })).scheduleMode, 'CALENDAR');
    const applied = await api('POST', '/vehicles/operating-dates/import', { token: admin, body: { rows, dryRun: false } });
    assert.equal(applied.body.applied, true);
    const after = (await api('GET', `/vehicles/${navara}/operating-dates`, { token: admin })).body;
    assert.equal(after.scheduleMode, 'IMPORT');
    assert.deepEqual(after.import, [plus(2), plus(4)]);
    assert.deepEqual(after.calendar, [today, plus(1)]); // se conservan aparte, sin mezclarse
    assert.equal(await scheduled(), false); // en modo planilla, hoy no viene en la planilla
    // Volver a subir un periodo reemplaza las fechas de ese periodo; fuera de él se conservan.
    await api('POST', '/vehicles/operating-dates/import', { token: admin, body: { rows: [{ row: 2, date: plus(3), plate: 'SFGH-58' }, { row: 3, date: plus(5), plate: 'SFGH-58' }], dryRun: false } });
    assert.deepEqual((await api('GET', `/vehicles/${navara}/operating-dates`, { token: admin })).body.import, [plus(2), plus(3), plus(5)]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: 'vehicle.operating_dates_imported', tenantId: SEED_IDS.tenant } }));
    await api('PATCH', `/vehicles/${navara}`, { token: admin, body: { scheduleMode: 'COMPANY' } });
    await api('PATCH', '/tenant', { token: admin, body: { checklistRules: { operatingDays: [1, 2, 3, 4, 5, 6], holidays: [] } } });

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
    // Medio de pago desconocido → 422 (la web mandaba 'TRANSFER' por error).
    const bad = await api('POST', `/platform/invoices/${open.id}/mark-paid`, { token: sa, body: { method: 'TRANSFER' } });
    assert.equal(bad.status, 422);
    // Lo que envía el botón "Registrar pago" de la web.
    const paid = await api('POST', `/platform/invoices/${open.id}/mark-paid`, { token: sa, body: { method: 'BANK_TRANSFER', reference: 'TRX-1' } });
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

describe('portal de pago: la empresa sube el comprobante y el dueño lo confirma', () => {
  let sa: string;
  let admin: string;
  let tenantId: string;
  let adminEmail: string;
  let invoiceId: string;

  const receipt = (fields: Record<string, string>, file: Blob = new Blob([PNG], { type: 'image/png' })) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', file, 'comprobante.png');
    return form;
  };
  // Fecha de hoy en Chile (la API compara con la zona horaria de la empresa; en UTC ya puede ser mañana).
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());

  before(async () => {
    sa = (await login('superadmin@controlflota.example')).accessToken;
    adminEmail = `admin-${randomUUID().slice(0, 8)}@portal-pago.example`;
    const created = await api('POST', '/platform/tenants', {
      token: sa,
      body: {
        name: 'Transportes Paga Bien', countryCode: 'cl', plan: 'standard', defaultLocale: 'es', timezone: 'America/Santiago',
        distanceUnit: 'KM', volumeUnit: 'LITERS', vehicleIdentifierLabel: 'Patente', adminEmail, adminFirstName: 'Paula', adminLastName: 'Pagos',
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    tenantId = created.body.id;
    await prisma.user.update({ where: { email: adminEmail }, data: { passwordHash: await bcrypt.hash('ClaveNueva123', 4) } });
    admin = (await login(adminEmail, 'ClaveNueva123')).accessToken;
    const docs = await api('GET', '/legal/documents/current');
    assert.equal((await api('POST', '/legal/acceptances', { token: admin, body: { documents: docs.body, method: 'ADMIN_ON_BEHALF_OF_TENANT' } })).status, 201);
    const inv = await api('POST', '/platform/invoices', {
      token: sa,
      body: { tenantId, periodStart: '2026-10-01', periodEnd: '2026-10-31', lines: [{ description: 'Plan mensual', quantity: 1, unitPrice: 100_000 }], dueDays: 0 },
    });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    invoiceId = inv.body.id;
    assert.equal(inv.body.total, 119_000);
  });

  it('la empresa ve lo que debe y los datos para transferir que configura el dueño', async () => {
    let portal = await api('GET', '/billing', { token: admin });
    assert.equal(portal.status, 200, JSON.stringify(portal.body));
    assert.deepEqual(portal.body.balances, [{ currency: 'CLP', balance: 119_000, overdue: 0, awaitingConfirmation: 0 }]);
    assert.equal(portal.body.bankTransfer, null);
    assert.equal(portal.body.onlinePayment.available, false, 'aún no hay pasarela integrada');
    assert.equal(portal.body.invoices[0].notes, undefined, 'las notas internas del dueño no se muestran');

    const bank = { enabled: true, bankName: 'Banco de Chile', accountType: 'Cuenta corriente', accountNumber: '00-123-45678-9', holderName: 'Control Flota SpA', holderTaxId: '77.123.456-7', email: 'pagos@controlflota.example', instructions: 'Indica el número de factura.' };
    assert.equal((await api('PUT', '/platform/settings/bank-transfer', { token: admin, body: bank })).status, 403, 'solo el dueño');
    assert.equal((await api('PUT', '/platform/settings/bank-transfer', { token: sa, body: bank })).status, 200);
    portal = await api('GET', '/billing', { token: admin });
    assert.equal(portal.body.bankTransfer.accountNumber, '00-123-45678-9');

    // Solo el Admin de la empresa entra al portal.
    assert.equal((await api('GET', '/billing', { token: sa })).status, 403);
  });

  it('valida el comprobante y deja uno solo por confirmar por factura', async () => {
    const bad = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '119000', paidOn: today() }, new Blob(['hola'], { type: 'text/plain' })) });
    assert.equal(bad.status, 415);
    const over = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '119001', paidOn: today() }) });
    assert.equal(over.status, 422);
    assert.equal(over.body.code, 'invalid_amount');
    const future = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '119000', paidOn: '2099-01-01' }) });
    assert.equal(future.body.code, 'paid_on_in_future');

    const ok = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '119000', paidOn: today(), reference: 'OP-778899' }) });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'PENDING');
    assert.equal(ok.body.reference, 'OP-778899');
    const dup = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '119000', paidOn: today() }) });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'proof_already_pending');

    const portal = await api('GET', '/billing', { token: admin });
    assert.equal(portal.body.invoices[0].pendingProof.id, ok.body.id);
    assert.equal(portal.body.balances[0].awaitingConfirmation, 119_000);

    // La empresa y el dueño ven el archivo; otra empresa no.
    const url = await api('GET', `/billing/proofs/${ok.body.id}/file`, { token: admin });
    assert.equal(url.status, 200);
    assert.equal((await fetch(url.body.url)).status, 200);
    assert.equal((await api('GET', `/platform/payment-proofs/${ok.body.id}/file`, { token: sa })).status, 200);
    const other = (await login('admin@transportes-andinos.example')).accessToken;
    assert.equal((await api('GET', `/billing/proofs/${ok.body.id}/file`, { token: other })).status, 404);
    assert.equal((await api('POST', `/billing/proofs/${ok.body.id}/cancel`, { token: other })).status, 404);

    // Retirarlo libera la factura para subir otro.
    const cancelled = await api('POST', `/billing/proofs/${ok.body.id}/cancel`, { token: admin });
    assert.equal(cancelled.body.status, 'CANCELLED');
  });

  it('el dueño rechaza con motivo o confirma: el pago queda registrado en la factura', async () => {
    const first = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '119000', paidOn: today() }) });
    assert.equal(first.status, 201);
    const summary = await api('GET', '/platform/billing/summary', { token: sa });
    assert.ok(summary.body.pendingPaymentProofs >= 1);
    const pending = await api('GET', '/platform/payment-proofs?status=PENDING', { token: sa });
    assert.ok(pending.body.items.some((p: any) => p.id === first.body.id && p.tenantName === 'Transportes Paga Bien'));

    assert.equal((await api('POST', `/platform/payment-proofs/${first.body.id}/reject`, { token: sa, body: {} })).status, 422, 'el rechazo exige motivo');
    const rejected = await api('POST', `/platform/payment-proofs/${first.body.id}/reject`, { token: sa, body: { reason: 'No llegó la transferencia' } });
    assert.equal(rejected.body.status, 'REJECTED');
    assert.equal(rejected.body.reviewNote, 'No llegó la transferencia');

    // Transfirió solo una parte: el dueño confirma lo que llegó y la factura sigue con saldo.
    const second = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '119000', paidOn: today(), reference: 'OP-1' }) });
    const partial = await api('POST', `/platform/payment-proofs/${second.body.id}/confirm`, { token: sa, body: { amount: 100_000, note: 'Llegaron 100.000' } });
    assert.equal(partial.status, 200, JSON.stringify(partial.body));
    assert.equal(partial.body.proof.status, 'CONFIRMED');
    assert.equal(partial.body.invoice.status, 'ISSUED');
    assert.equal(partial.body.invoice.balance, 19_000);
    assert.equal((await api('POST', `/platform/payment-proofs/${second.body.id}/confirm`, { token: sa, body: {} })).status, 409);

    const third = await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '19000', paidOn: today() }) });
    const done = await api('POST', `/platform/payment-proofs/${third.body.id}/confirm`, { token: sa, body: {} });
    assert.equal(done.body.invoice.status, 'PAID');
    assert.equal(done.body.invoice.payments.length, 2);
    assert.equal((await api('POST', `/billing/invoices/${invoiceId}/proofs`, { token: admin, form: receipt({ amount: '1', paidOn: today() }) })).status, 409, 'una factura pagada no recibe comprobantes');
    assert.deepEqual((await api('GET', '/billing', { token: admin })).body.balances, []);
  });

  it('con la empresa suspendida su Admin solo entra al portal de pago', async () => {
    const inv = await api('POST', '/platform/invoices', {
      token: sa,
      body: { tenantId, periodStart: '2026-11-01', periodEnd: '2026-11-30', lines: [{ description: 'Plan mensual', quantity: 1, unitPrice: 50_000 }], dueDays: 0 },
    });
    assert.equal((await api('POST', `/platform/tenants/${tenantId}/status`, { token: sa, body: { status: 'SUSPENDED', reason: 'No pagó' } })).status, 200);
    try {
      const s = await login(adminEmail, 'ClaveNueva123');
      assert.equal((await api('GET', '/auth/me', { token: s.accessToken })).body.tenant.status, 'SUSPENDED');
      const blocked = await api('GET', '/vehicles', { token: s.accessToken });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.code, 'tenant_suspended');
      assert.equal((await api('GET', '/billing', { token: s.accessToken })).status, 200);
      const proof = await api('POST', `/billing/invoices/${inv.body.id}/proofs`, { token: s.accessToken, form: receipt({ amount: '59500', paidOn: today() }) });
      assert.equal(proof.status, 201, JSON.stringify(proof.body));
      assert.equal((await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } })).status, 200);
    } finally {
      await api('POST', `/platform/tenants/${tenantId}/status`, { token: sa, body: { status: 'ACTIVE' } });
    }
  });

  it('pasarela (base del cobro automático): el mismo aviso no registra el pago dos veces', async () => {
    const { BillingService } = await import('../src/platform/billing.service');
    const billing = new BillingService(prisma as unknown as PrismaService);
    const inv = await api('POST', '/platform/invoices', {
      token: sa,
      body: { tenantId, periodStart: '2026-12-01', periodEnd: '2026-12-31', lines: [{ description: 'Plan mensual', quantity: 1, unitPrice: 10_000 }], dueDays: 5 },
    });
    const event = { provider: 'FLOW' as const, providerPaymentId: `flow-${randomUUID()}`, invoiceId: inv.body.id, amount: 11_900, method: 'CARD' as const, paidAt: new Date() };
    const a = await billing.recordGatewayPayment(event);
    const b = await billing.recordGatewayPayment(event);
    assert.equal(a.duplicate, false);
    assert.equal(b.duplicate, true);
    assert.equal(a.payment.id, b.payment.id);
    assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.body.id } })).status, 'PAID');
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

describe('rendición de gastos: supervisor, Admin y conductor', () => {
  let sup: string;
  let adm: string;
  let vehicleId: string;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const month = today.slice(0, 7);
  // Folios únicos por ejecución: la prueba se puede repetir sobre la misma base.
  // Sin cero inicial: el folio se lee como número y el 0 de adelante se pierde.
  const run = String(1_000_000 + (Date.now() % 9_000_000));
  const folio = (n: number) => `${run}${n}`;
  const invoicePdf = (folio: string, items: { description: string; quantity: number; unitPrice: number }[]) =>
    buildDemoInvoicePdf({
      supplierName: 'Taller Mecánico Los Andes SpA', supplierGiro: 'Reparación de vehículos', supplierAddress: 'Av. Matta 1234, Santiago',
      supplierTaxId: '76.543.210-3', documentNumber: folio, issueDate: today,
      customerName: 'Transportes Andinos SpA', customerTaxId: '76.123.456-7', items,
    });
  const send = (token: string, pdf: Uint8Array | Buffer, fields: Record<string, string>, type = 'application/pdf') => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', new Blob([pdf], { type }), 'factura.pdf');
    return api('POST', '/expenses', { token, form });
  };

  before(async () => {
    sup = (await login('supervisor@transportes-andinos.example')).accessToken;
    adm = (await login('admin@transportes-andinos.example')).accessToken;
    vehicleId = (await api('GET', '/vehicles', { token: sup })).body[0].id;
  });

  it('el supervisor sube un PDF y la API lee neto, IVA y total', async () => {
    const res = await send(sup, invoicePdf(folio(1), [{ description: 'Mantención 10.000 km', quantity: 1, unitPrice: 100_000 }]), { category: 'MAINTENANCE', vehicleId });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const e = res.body;
    assert.equal(e.extractionStatus, 'EXTRACTED');
    assert.equal(e.reviewStatus, 'PENDING_REVIEW');
    assert.deepEqual([e.netAmount, e.taxAmount, e.totalAmount, e.documentNumber, e.supplierTaxId, e.issueDate], [100000, 19000, 119000, folio(1), '76543210-3', today]);
    assert.equal(e.vehicleId, vehicleId);

    // Mismo archivo otra vez: 409.
    const dup = await send(sup, invoicePdf(folio(1), [{ description: 'Mantención 10.000 km', quantity: 1, unitPrice: 100_000 }]), { category: 'MAINTENANCE' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'duplicate_invoice');

    // Aún no suma: está por revisar.
    const before = (await api('GET', `/expenses/summary?month=${month}`, { token: sup })).body;
    assert.ok(before.pendingReview.count >= 1);

    // Total que no cuadra → 422; luego confirma.
    const bad = await api('PATCH', `/expenses/${e.id}`, { token: sup, body: { totalAmount: 120000, confirm: true } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 'totals_do_not_add_up');
    const ok = await api('PATCH', `/expenses/${e.id}`, { token: sup, body: { confirm: true } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    // El gasto del supervisor lo aprueba el Admin: queda enviado y aún no suma.
    assert.equal(ok.body.reviewStatus, 'SUBMITTED');
    assert.equal(ok.body.manuallyEdited, false);
    assert.deepEqual(ok.body.can, { edit: false, submit: false, approve: false, delete: true });
    const waiting = (await api('GET', `/expenses/summary?month=${month}`, { token: sup })).body;
    assert.equal(waiting.monthTotals.total, before.monthTotals.total);
    assert.ok(waiting.awaitingApproval.count >= 1);
    assert.equal((await api('PATCH', `/expenses/${e.id}`, { token: sup, body: { notes: 'cambio' } })).body.code, 'expense_locked');
    assert.equal((await api('POST', `/expenses/${e.id}/approve`, { token: sup, body: {} })).status, 403);

    const toApprove = await api('GET', '/expenses?approvable=true', { token: adm });
    assert.ok(toApprove.body.some((x: any) => x.id === e.id && x.can.approve), JSON.stringify(toApprove.body));
    const approved = await api('POST', `/expenses/${e.id}/approve`, { token: adm, body: {} });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.reviewStatus, 'CONFIRMED');
    assert.ok(approved.body.reviewedByName);
    // Dos aprobaciones de la misma: la segunda choca.
    assert.equal((await api('POST', `/expenses/${e.id}/approve`, { token: adm, body: {} })).status, 403);

    const sum = await api('GET', `/expenses/summary?month=${month}`, { token: sup });
    const m = sum.body.monthTotals;
    assert.deepEqual(
      [sum.body.currency, m.net - before.monthTotals.net, m.tax - before.monthTotals.tax, m.total - before.monthTotals.total, m.count - before.monthTotals.count],
      ['CLP', 100000, 19000, 119000, 1],
    );
    assert.equal(sum.body.pendingReview.count, before.pendingReview.count - 1);
    assert.equal(sum.body.months.length, 12);
    assert.ok(sum.body.byCategory.some((c: any) => c.category === 'MAINTENANCE'));
    assert.ok(sum.body.byUploader.every((u: any) => u.userId === SEED_IDS.users.subadmin || u.userId === SEED_IDS.users.worker1 || u.userId === SEED_IDS.users.worker2));
  });

  it('PDF escaneado: se ingresan los montos a mano', async () => {
    const res = await send(sup, buildSimplePdf([], [{ x: 10, y: 10, w: 200, h: Number(run) % 500 }]), { category: 'TIRES' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.extractionStatus, 'FAILED');
    assert.ok(res.body.extraction.warnings.includes('no_text'));
    const incomplete = await api('PATCH', `/expenses/${res.body.id}`, { token: sup, body: { confirm: true } });
    assert.equal(incomplete.body.code, 'expense_incomplete');
    const ok = await api('PATCH', `/expenses/${res.body.id}`, {
      token: sup,
      body: { issueDate: today, supplierName: 'Neumáticos Sur', supplierTaxId: '11.111.111-1', documentNumber: folio(3), netAmount: 200000, exemptAmount: 0, taxAmount: 38000, otherTaxesAmount: 0, totalAmount: 238000, confirm: true },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.manuallyEdited, true);
    assert.equal(ok.body.supplierTaxId, '11111111-1');

    // El Admin la rechaza con motivo; el supervisor la corrige y la reenvía; el Admin la aprueba.
    assert.equal((await api('POST', `/expenses/${res.body.id}/reject`, { token: adm, body: { reason: '' } })).status, 422);
    const rejected = await api('POST', `/expenses/${res.body.id}/reject`, { token: adm, body: { reason: 'Falta la patente en la nota' } });
    assert.equal(rejected.body.reviewStatus, 'REJECTED', JSON.stringify(rejected.body));
    const mine = await api('GET', `/expenses/${res.body.id}`, { token: sup });
    assert.deepEqual([mine.body.rejectionReason, mine.body.can.edit, mine.body.can.submit], ['Falta la patente en la nota', true, true]);
    const again = await api('PATCH', `/expenses/${res.body.id}`, { token: sup, body: { notes: 'Camión KJTR-21', confirm: true } });
    assert.deepEqual([again.body.reviewStatus, again.body.rejectionReason], ['SUBMITTED', null]);
    assert.equal((await api('POST', `/expenses/${res.body.id}/approve`, { token: adm, body: {} })).body.reviewStatus, 'CONFIRMED');

    // Aprobada: el supervisor ya no la toca; el Admin sí (y se valida el RUT).
    assert.equal((await api('DELETE', `/expenses/${res.body.id}`, { token: sup })).body.code, 'expense_locked');
    const badRut = await api('PATCH', `/expenses/${res.body.id}`, { token: adm, body: { supplierTaxId: '11.111.111-2' } });
    assert.equal(badRut.body.code, 'invalid_rut');
  });

  it('foto de una boleta: se guarda y los datos se ingresan a mano', async () => {
    const res = await send(sup, PNG, { category: 'FUEL' }, 'image/png');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual([res.body.extractionStatus, res.body.fileMimeType, res.body.totalAmount], ['MANUAL', 'image/png', null]);
    assert.equal((await api('DELETE', `/expenses/${res.body.id}`, { token: sup })).status, 204);
    const txt = await send(sup, Buffer.from('esto no es un archivo válido de nada'), { category: 'OTHER' }, 'text/plain');
    assert.deepEqual([txt.status, txt.body.code], [415, 'file_type_not_allowed']);
  });

  it('gasto "Otro": hay que escribir qué es, y se ve en el detalle', async () => {
    const noDetail = await send(sup, PNG, { category: 'OTHER' }, 'image/png');
    assert.deepEqual([noDetail.status, noDetail.body.code], [422, 'category_detail_required']);
    const res = await send(sup, PNG, { category: 'OTHER', categoryDetail: '  Estacionamiento aeropuerto  ' }, 'image/png');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual([res.body.category, res.body.categoryDetail], ['OTHER', 'Estacionamiento aeropuerto']);
    try {
      // Vaciar el detalle con "Otro": no.
      const empty = await api('PATCH', `/expenses/${res.body.id}`, { token: sup, body: { categoryDetail: '' } });
      assert.deepEqual([empty.status, empty.body.code], [422, 'category_detail_required']);
      // Otra categoría: el detalle se borra. Volver a "Otro" sin detalle: no.
      const fuel = await api('PATCH', `/expenses/${res.body.id}`, { token: sup, body: { category: 'FUEL', categoryDetail: 'se ignora' } });
      assert.deepEqual([fuel.status, fuel.body.categoryDetail], [200, null]);
      const back = await api('PATCH', `/expenses/${res.body.id}`, { token: sup, body: { category: 'OTHER' } });
      assert.equal(back.body.code, 'category_detail_required');
      const ok = await api('PATCH', `/expenses/${res.body.id}`, { token: sup, body: { category: 'OTHER', categoryDetail: 'Colación' } });
      assert.deepEqual([ok.status, ok.body.categoryDetail], [200, 'Colación']);
      assert.equal((await api('GET', `/expenses/${res.body.id}`, { token: sup })).body.categoryDetail, 'Colación');
    } finally {
      await api('DELETE', `/expenses/${res.body.id}`, { token: sup });
    }
  });

  it('el conductor rinde gastos solo si su supervisor lo habilita, y el supervisor los aprueba', async () => {
    const worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    const w1 = SEED_IDS.users.worker1;
    try {
      const denied = await api('GET', '/expenses', { token: worker });
      assert.deepEqual([denied.status, denied.body.code], [403, 'expenses_disabled']);
      assert.equal((await api('GET', '/expenses/drivers', { token: worker })).status, 403);

      const drivers = await api('GET', '/expenses/drivers', { token: sup });
      assert.ok(drivers.body.some((d: any) => d.id === w1 && d.expensesEnabled === false), JSON.stringify(drivers.body));
      const on = await api('PUT', `/expenses/drivers/${w1}`, { token: sup, body: { enabled: true } });
      assert.equal(on.body.expensesEnabled, true, JSON.stringify(on.body));
      assert.equal((await api('GET', '/auth/me', { token: worker })).body.user.expensesEnabled, true);

      // Un vehículo que no tiene asignado: no.
      const others = (await api('GET', '/vehicles', { token: adm })).body.map((v: any) => v.id);
      const assigned = new Set((await api('GET', '/assignments', { token: adm })).body.filter((a: any) => a.driverId === w1).map((a: any) => a.vehicleId));
      const foreign = others.find((id: string) => !assigned.has(id));
      if (foreign) assert.equal((await send(worker, PNG, { category: 'FUEL', vehicleId: foreign }, 'image/png')).status, 404);

      const photo = await send(worker, Buffer.concat([PNG, Buffer.from(run)]), { category: 'FUEL' }, 'image/png');
      assert.equal(photo.status, 201, JSON.stringify(photo.body));
      assert.equal(photo.body.extractionStatus, 'MANUAL');
      // El supervisor no ve el borrador del conductor.
      assert.equal((await api('GET', `/expenses/${photo.body.id}`, { token: sup })).status, 404);
      const sent = await api('PATCH', `/expenses/${photo.body.id}`, {
        token: worker,
        body: { issueDate: today, supplierName: 'Copec Ruta 5', documentType: 'BOLETA', netAmount: 25210, exemptAmount: 0, taxAmount: 4790, otherTaxesAmount: 0, totalAmount: 30000, confirm: true },
      });
      assert.equal(sent.body.reviewStatus, 'SUBMITTED', JSON.stringify(sent.body));
      assert.equal((await api('POST', `/expenses/${photo.body.id}/approve`, { token: worker, body: {} })).status, 403);

      const sum = (await api('GET', `/expenses/summary?month=${month}`, { token: sup })).body;
      assert.ok(sum.toApprove.count >= 1);
      const queue = await api('GET', '/expenses?approvable=true', { token: sup });
      assert.ok(queue.body.some((x: any) => x.id === photo.body.id && x.uploadedByRole === 'WORKER'));
      const ok = await api('POST', `/expenses/${photo.body.id}/approve`, { token: sup, body: { notes: 'Revisado por supervisor' } });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.deepEqual([ok.body.reviewStatus, ok.body.notes], ['CONFIRMED', 'Revisado por supervisor']);
      assert.equal((await api('DELETE', `/expenses/${photo.body.id}`, { token: worker })).body.code, 'expense_locked');
      assert.ok((await api('GET', '/expenses', { token: worker })).body.some((x: any) => x.id === photo.body.id));
      // Historial "Mis gastos": todas las mías de todos los meses, con estado y quién la aprobó.
      const history = await api('GET', '/expenses?mine=true', { token: worker });
      const item = history.body.find((x: any) => x.id === photo.body.id);
      assert.deepEqual([item?.reviewStatus, typeof item?.reviewedByName, history.body.every((x: any) => x.uploadedById === w1)], ['CONFIRMED', 'string', true]);
      const supHistory = await api('GET', '/expenses?mine=true', { token: sup });
      assert.ok(supHistory.body.every((x: any) => x.uploadedById === SEED_IDS.users.subadmin), JSON.stringify(supHistory.body.map((x: any) => x.uploadedById)));
    } finally {
      await api('PUT', `/expenses/drivers/${w1}`, { token: sup, body: { enabled: false } });
    }
    assert.equal((await api('GET', '/expenses', { token: worker })).status, 403);
  });

  it('el admin ve las de todos con desglose por supervisor; el supervisor solo las suyas', async () => {
    const mine = await send(adm, invoicePdf(folio(2), [{ description: 'Lavado', quantity: 2, unitPrice: 10_000 }]), { category: 'WASHING' });
    assert.equal(mine.status, 201, JSON.stringify(mine.body));
    const supList = await api('GET', `/expenses?month=${month}`, { token: sup });
    assert.ok(!supList.body.some((x: any) => x.id === mine.body.id));
    assert.equal((await api('GET', `/expenses/${mine.body.id}`, { token: sup })).status, 404);
    const all = await api('GET', `/expenses?month=${month}`, { token: adm });
    assert.ok(all.body.length >= supList.body.length + 1);
    const sum = await api('GET', `/expenses/summary?month=${month}`, { token: adm });
    assert.ok(sum.body.byUploader.some((u: any) => u.name.length && u.total >= 357000), JSON.stringify(sum.body.byUploader));
    // Misma factura (RUT + folio) con otro archivo → 409.
    const again = await send(adm, invoicePdf(folio(2), [{ description: 'Lavado completo', quantity: 2, unitPrice: 10_000 }]), { category: 'WASHING' });
    assert.equal(again.status, 409);
    assert.equal((await api('DELETE', `/expenses/${mine.body.id}`, { token: adm })).status, 204);
    assert.equal((await api('GET', `/expenses/${mine.body.id}`, { token: adm })).status, 404);
  });

  it('e-RUT: lo habilita el Admin, cada persona tiene el suyo (sin carga masiva) y el conductor lo ve', async () => {
    const worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    const w1 = SEED_IDS.users.worker1;
    const sendErut = (token: string, file: Buffer | Uint8Array, userId?: string) => {
      const form = new FormData();
      if (userId) form.append('userId', userId);
      form.append('file', new Blob([file], { type: 'application/pdf' }), 'erut.pdf');
      return api('POST', '/erut', { token, form });
    };
    // Cada persona tiene su propio e-RUT (un PDF distinto).
    const erutOf = (who: string) => buildSimplePdf([{ x: 60, y: 760, text: `e-RUT ${who}` }, { x: 60, y: 740, text: `76.123.456-7 ${run}` }]);
    const erutPdf = erutOf('supervisor');
    const driverPdf = erutOf('conductor 1');
    assert.equal((await api('GET', '/erut', { token: adm })).body.enabled, false);
    assert.equal((await sendErut(adm, erutPdf)).body.code, 'erut_disabled');
    await api('PATCH', '/tenant', { token: adm, body: { erutEnabled: true } });
    try {
      assert.equal((await api('GET', '/tenant', { token: adm })).body.settings.erutEnabled, true);
      const own = await sendErut(sup, erutPdf);
      assert.equal(own.status, 201, JSON.stringify(own.body));
      assert.ok(own.body.mine?.fileKey);
      assert.ok(own.body.people.every((p: any) => p.role === 'WORKER'));
      // El supervisor no carga el del Admin; sí el de su conductor.
      assert.equal((await sendErut(sup, erutPdf, SEED_IDS.users.admin)).status, 404);
      // El e-RUT del supervisor no se puede cargar a otra persona, ni varios a la vez.
      const shared = await sendErut(sup, erutPdf, w1);
      assert.deepEqual([shared.status, shared.body.code], [409, 'erut_belongs_to_other']);
      assert.equal((await sendErut(sup, driverPdf, `${w1},${SEED_IDS.users.worker2}`)).status, 422);
      const forDriver = await sendErut(sup, driverPdf, w1);
      assert.ok(forDriver.body.people.find((p: any) => p.userId === w1)?.erut, JSON.stringify(forDriver.body));
      assert.equal((await sendErut(sup, PNG, w1)).status, 415);
      assert.equal((await sendErut(worker, erutPdf)).status, 403);

      const mine = await api('GET', '/erut', { token: worker });
      assert.ok(mine.body.mine?.fileKey, JSON.stringify(mine.body));
      assert.deepEqual(mine.body.people, []);
      const url = await api('GET', `/uploads/${encodeURIComponent(mine.body.mine.fileKey)}/url`, { token: worker });
      assert.equal(url.status, 200, JSON.stringify(url.body));
      // Reemplazar deja uno solo; el Admin ve a todos.
      assert.equal((await sendErut(adm, driverPdf, w1)).status, 201);
      const all = await api('GET', '/erut', { token: adm });
      assert.ok(all.body.people.some((p: any) => p.role === 'SUBADMIN' && p.erut));
      assert.equal((await api('DELETE', `/erut/${w1}`, { token: sup })).status, 204);
      assert.equal((await api('GET', '/erut', { token: worker })).body.mine, null);
    } finally {
      await api('PATCH', '/tenant', { token: adm, body: { erutEnabled: false } });
    }
  });

  it('descarga el mes en ZIP con los PDF y resumen.csv', async () => {
    const res = await fetch(`${BASE}/expenses/export.zip?month=${month}`, { headers: { Authorization: `Bearer ${sup}` } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.readUInt32LE(0), 0x04034b50);
    assert.ok(buf.includes(Buffer.from('resumen.csv')));
    assert.ok(buf.includes(Buffer.from('Taller Mec')));
  });
});

describe('mensajería: SMTP y WhatsApp configurados por el dueño', () => {
  let sa: string;
  let admin: string;
  const mails: string[] = [];
  const evolution: { path: string; apikey: string | undefined; body: any }[] = [];
  let smtpPort = 0;
  let evoPort = 0;
  // Servidor SMTP mínimo (sin TLS) que guarda cada mensaje recibido.
  const smtp = createTcpServer((socket) => {
    let data = false;
    let buf = '';
    socket.write('220 test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buf += chunk.toString();
      if (data) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        mails.push(buf.slice(0, end));
        buf = buf.slice(end + 5);
        data = false;
        socket.write('250 OK\r\n');
      }
      let i;
      while (!data && (i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') socket.write('250-test\r\n250 8BITMIME\r\n');
        else if (cmd === 'DATA') {
          data = true;
          socket.write('354 go\r\n');
        } else if (cmd === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  // Evolution API simulada.
  const evo = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      evolution.push({ path: req.url ?? '', apikey: req.headers.apikey as string | undefined, body: raw ? JSON.parse(raw) : null });
      res.setHeader('Content-Type', 'application/json');
      if (req.headers.apikey !== 'clave-evo') return void res.writeHead(401).end('{}');
      if (req.url === '/instance/connectionState/controlflota') return void res.end(JSON.stringify({ instance: { instanceName: 'controlflota', state: 'open' } }));
      if (req.url === '/message/sendText/controlflota' && req.method === 'POST') return void res.writeHead(201).end(JSON.stringify({ key: { id: 'x' }, status: 'PENDING' }));
      res.writeHead(404).end('{}');
    });
  });

  before(async () => {
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => evo.listen(0, '127.0.0.1', r));
    smtpPort = (smtp.address() as { port: number }).port;
    evoPort = (evo.address() as { port: number }).port;
    sa = (await login('superadmin@controlflota.example')).accessToken;
    admin = (await login('admin@transportes-andinos.example')).accessToken;
  });
  after(async () => {
    // Vuelve al modo log y apaga el WhatsApp de la empresa para no afectar otras corridas.
    await prisma.platformSetting.deleteMany();
    await api('PATCH', '/tenant', { token: admin, body: { notifications: { criticalEmail: true, recipients: [], documentExpiryDays: 30, dailyDigest: false } } });
    smtp.close();
    evo.close();
  });

  const waitFor = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 50 && !cond(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(cond(), `no llegó: ${what}`);
  };

  it('solo el dueño configura el SMTP; la clave nunca se devuelve; el correo de prueba y los reales salen por SMTP', async () => {
    assert.equal((await api('GET', '/platform/settings/smtp', { token: admin })).status, 403);
    const saved = await api('PUT', '/platform/settings/smtp', {
      token: sa,
      body: { enabled: true, host: '127.0.0.1', port: smtpPort, security: 'NONE', username: null, password: 'secreta', fromEmail: 'alertas@controlflota.example', fromName: 'Control Flota', replyTo: null },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.hasPassword, true);
    assert.equal(saved.body.password, undefined);
    assert.equal(saved.body.passwordEnc, undefined);

    const test = await api('POST', '/platform/settings/smtp/test', { token: sa, body: { to: 'luis@cliente.example' } });
    assert.equal(test.status, 200, JSON.stringify(test.body));
    assert.ok(mails.some((m) => m.includes('Subject: Correo de prueba de ControlFlota') && m.includes('From: Control Flota <alertas@controlflota.example>')));

    // Un correo real (recuperar contraseña) sale por el SMTP con el enlace.
    await api('POST', '/auth/password/forgot', { body: { email: 'admin@transportes-andinos.example' } });
    await waitFor(() => mails.some((m) => m.includes('reset-password?token=')), 'correo de recuperación');

    // SMTP caído: la prueba informa el error del servidor.
    await api('PUT', '/platform/settings/smtp', { token: sa, body: { enabled: true, host: '127.0.0.1', port: 1, security: 'NONE', fromEmail: 'alertas@controlflota.example', fromName: 'Control Flota' } });
    const down = await api('POST', '/platform/settings/smtp/test', { token: sa, body: { to: 'luis@cliente.example' } });
    assert.equal(down.status, 502);
    assert.equal(down.body.code, 'smtp_error');
    // Omitir la clave la conserva.
    assert.equal((await api('GET', '/platform/settings/smtp', { token: sa })).body.hasPassword, true);
  });

  it('WhatsApp central por Evolution API solo para alertas críticas', async () => {
    const saved = await api('PUT', '/platform/settings/whatsapp', { token: sa, body: { enabled: true, baseUrl: `http://127.0.0.1:${evoPort}/`, instance: 'controlflota', apiKey: 'clave-evo' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.hasApiKey, true);
    assert.equal(saved.body.apiKey, undefined);
    const test = await api('POST', '/platform/settings/whatsapp/test', { token: sa, body: { to: '+56 9 1234 5678' } });
    assert.equal(test.status, 200, JSON.stringify(test.body));
    assert.equal(test.body.state, 'open');
    assert.equal(evolution.at(-1)!.body.number, '56912345678');

    const bad = await api('PATCH', '/tenant', { token: admin, body: { notifications: { criticalEmail: false, recipients: [], documentExpiryDays: 30, dailyDigest: false, whatsappCritical: true, whatsappNumbers: ['abc'] } } });
    assert.equal(bad.status, 422);
    const prefs = await api('PATCH', '/tenant', {
      token: admin,
      body: { notifications: { criticalEmail: false, recipients: [], documentExpiryDays: 30, dailyDigest: false, whatsappCritical: true, whatsappNumbers: ['+56911112222'] } },
    });
    assert.equal(prefs.status, 200, JSON.stringify(prefs.body));
    assert.deepEqual(prefs.body.settings.notifications.whatsappNumbers, ['+56911112222']);

    const worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    const incident = (severity: string, title: string) =>
      api('POST', '/alerts/incidents', { token: worker, body: { clientIncidentId: randomUUID(), vehicleId: SEED_IDS.vehicles.navara, title, description: 'Prueba de WhatsApp', severity, photoKeys: [] } });

    // Una alerta media no se envía por WhatsApp.
    const before = evolution.length;
    assert.equal((await incident('MEDIUM', 'Ruido leve')).status, 201);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(evolution.filter((e, i) => i >= before && e.body?.number === '56911112222').length, 0);

    // Una crítica sí, desde el número central.
    const crit = await incident('CRITICAL', 'Choque en ruta');
    assert.equal(crit.status, 201);
    await waitFor(() => evolution.some((e) => e.body?.number === '56911112222' && /Alerta crítica/.test(e.body.text) && /Choque en ruta/.test(e.body.text)), 'WhatsApp de la alerta crítica');
    await prisma.maintenanceAlert.updateMany({ where: { id: crit.body.id }, data: { status: 'DISMISSED', resolvedAt: new Date() } });
  });
});

/** PNG gris válido del tamaño pedido (para probar el mínimo de resolución de documentos). */
function pngOf(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 0; // escala de grises
  const raw = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0; // filtro "none"
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('renovación de documentos: el conductor sube y el supervisor aprueba', () => {
  const todayCl = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const uploadDoc = async (token: string, file: Buffer, type: string, name: string) => {
    const form = new FormData();
    form.append('kind', 'DOCUMENT');
    form.append('file', new Blob([new Uint8Array(file)], { type }), name);
    return api('POST', '/uploads', { token, form });
  };

  before(async () => {
    await prisma.vehicleDocumentRenewal.deleteMany({ where: { tenantId: SEED_IDS.tenant } });
    // Revisión técnica y de gases de la Hilux por vencer (dentro de la ventana de 45 días).
    const soon = new Date(Date.now() + 10 * 86_400_000);
    await prisma.vehicleDocument.updateMany({ where: { vehicleId: SEED_IDS.vehicles.hilux, type: { in: ['TECHNICAL_INSPECTION', 'EMISSIONS'] } }, data: { expiresAt: soon } });
  });

  it('exige fotos legibles, valida asignación, ventana y fechas, y solo cambia el vencimiento al aprobar', async () => {
    const worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    const supervisor = await login('supervisor@transportes-andinos.example');
    const today = todayCl();

    // Una foto chica no sirve para leer un certificado.
    const small = await uploadDoc(worker, PNG, 'image/png', 'rt.png');
    assert.equal(small.status, 422);
    assert.equal(small.body.code, 'document_image_too_small');
    const photo = await uploadDoc(worker, pngOf(2000, 1400), 'image/png', 'rt.png');
    assert.equal(photo.status, 201, JSON.stringify(photo.body));
    const pdf = await uploadDoc(worker, Buffer.from(buildSimplePdf([{ text: 'CERTIFICADO DE REVISION TECNICA', x: 50, y: 780 }, { text: 'RKTB-21', x: 50, y: 760 }])), 'application/pdf', 'rt.pdf');
    assert.equal(pdf.status, 201, JSON.stringify(pdf.body));

    // Patente RKTB-21 termina en 1 → abril; la sugerencia sale del calendario.
    const rules = documentRulesOf(null);
    const expected = suggestDueDate({ regime: regimeFor({ identifier: 'RKTB-21', type: 'PICKUP', inspectionRegime: null, emissionsRegime: null }, 'TECHNICAL_INSPECTION', rules), identifier: 'RKTB-21', inspectedOn: today }).dueOn!;
    assert.match(expected, /-04-30$/);

    const body = { vehicleId: SEED_IDS.vehicles.hilux, type: 'TECHNICAL_INSPECTION', fileKeys: [pdf.body.key, photo.body.key], issuedAt: today, expiresAt: expected, number: 'RT-777' };
    // Vehículo no asignado a este conductor
    const notMine = await api('POST', '/document-renewals', { token: worker, body: { ...body, vehicleId: SEED_IDS.vehicles.volvo } });
    assert.equal(notMine.status, 403);
    // Fechas imposibles
    const past = await api('POST', '/document-renewals', { token: worker, body: { ...body, expiresAt: today } });
    assert.equal(past.status, 422);
    assert.equal(past.body.code, 'renewal_already_expired');
    // SOAP vigente por 180 días: aún no se puede renovar
    const early = await api('POST', '/document-renewals', { token: worker, body: { ...body, type: 'INSURANCE' } });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'renewal_window_closed');

    const created = await api('POST', '/document-renewals', { token: worker, body });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.status, 'PENDING');
    assert.equal(created.body.suggestedExpiresAt, expected);
    assert.equal(created.body.dateMismatch, false);
    assert.equal(created.body.files.length, 2);
    assert.equal(created.body.files[0].mimeType, 'application/pdf');

    // Una sola pendiente por documento, y un archivo no se reutiliza.
    const dup = await api('POST', '/document-renewals', { token: worker, body });
    assert.equal(dup.status, 409);
    // El otro conductor de la Hilux la ve "en revisión" en su inicio.
    const w2 = (await login('conductor2@transportes-andinos.example')).accessToken;
    const home = await api('GET', '/dashboard/worker', { token: w2 });
    const hilux = home.body.vehicles.find((v: any) => v.id === SEED_IDS.vehicles.hilux);
    assert.equal(hilux.renewals.find((r: any) => r.type === 'TECHNICAL_INSPECTION')?.status, 'PENDING');

    // Mientras está pendiente, el vencimiento del vehículo no cambia.
    const before = await prisma.vehicleDocument.findFirstOrThrow({ where: { vehicleId: SEED_IDS.vehicles.hilux, type: 'TECHNICAL_INSPECTION' } });
    assert.notEqual(before.expiresAt.toISOString().slice(0, 10), expected);

    // Un supervisor sin la Hilux en su alcance no la ve ni la aprueba.
    await prisma.user.update({ where: { id: SEED_IDS.users.subadmin }, data: { vehicleScope: [SEED_IDS.vehicles.volvo] } });
    try {
      const hidden = await api('POST', `/document-renewals/${created.body.id}/approve`, { token: supervisor.accessToken, body: {} });
      assert.equal(hidden.status, 404);
      const list = await api('GET', '/document-renewals?status=PENDING', { token: supervisor.accessToken });
      assert.equal(list.body.length, 0);
    } finally {
      await prisma.user.update({ where: { id: SEED_IDS.users.subadmin }, data: { vehicleScope: Prisma.DbNull } });
    }

    const kpis = await api('GET', '/dashboard/company', { token: supervisor.accessToken });
    assert.equal(kpis.body.pendingRenewals, 1);
    const detail = await api('GET', `/document-renewals/${created.body.id}`, { token: supervisor.accessToken });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.currentDocument.expiresAt, before.expiresAt.toISOString().slice(0, 10));

    // El supervisor puede ver el archivo que subió el conductor.
    const url = await api('GET', `/uploads/${encodeURIComponent(created.body.files[0].key)}/url`, { token: supervisor.accessToken });
    assert.equal(url.status, 200);

    // Aprueba corrigiendo el folio: recién ahí se actualiza el vehículo.
    const ok = await api('POST', `/document-renewals/${created.body.id}/approve`, { token: supervisor.accessToken, body: { number: 'RT-778' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'APPROVED');
    assert.equal(ok.body.approvedExpiresAt, expected);
    const after = await prisma.vehicleDocument.findFirstOrThrow({ where: { vehicleId: SEED_IDS.vehicles.hilux, type: 'TECHNICAL_INSPECTION' } });
    assert.equal(after.expiresAt.toISOString().slice(0, 10), expected);
    assert.equal(after.number, 'RT-778');
    assert.equal(after.fileKey, pdf.body.key);
    const again = await api('POST', `/document-renewals/${created.body.id}/approve`, { token: supervisor.accessToken, body: {} });
    assert.equal(again.status, 409);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'document_renewal.approved', entityId: SEED_IDS.vehicles.hilux } });
    assert.ok(audit);
  });

  it('gases va por separado; el rechazo exige motivo y el conductor lo ve', async () => {
    const worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const today = todayCl();
    const photo = await uploadDoc(worker, pngOf(1800, 1200), 'image/png', 'gases.png');
    const nextYear = `${Number(today.slice(0, 4)) + 1}${today.slice(4, 8)}28`;
    const created = await api('POST', '/document-renewals', {
      token: worker,
      body: { vehicleId: SEED_IDS.vehicles.hilux, type: 'EMISSIONS', fileKeys: [photo.body.key], issuedAt: today, expiresAt: nextYear },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    // Solo el revisor decide; el conductor no puede aprobar.
    assert.equal((await api('POST', `/document-renewals/${created.body.id}/approve`, { token: worker, body: {} })).status, 403);
    assert.equal((await api('POST', `/document-renewals/${created.body.id}/reject`, { token: admin, body: { reason: '' } })).status, 422);
    const rejected = await api('POST', `/document-renewals/${created.body.id}/reject`, { token: admin, body: { reason: 'La foto está cortada: no se ve la fecha de vencimiento' } });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.status, 'REJECTED');
    const mine = await api('GET', '/document-renewals', { token: worker });
    assert.equal(mine.body.find((r: any) => r.id === created.body.id)?.reviewNote, 'La foto está cortada: no se ve la fecha de vencimiento');
    assert.equal((await api('POST', `/document-renewals/${created.body.id}/cancel`, { token: worker })).status, 409);

    // La empresa puede separar la periodicidad de gases (RM, persona jurídica: cada 6 meses).
    const patched = await api('PATCH', '/tenant', { token: admin, body: { documentRules: { renewalWindowDays: 60, emissionsByType: { PICKUP: 'SEMIANNUAL' } } } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.settings.documentRules.emissionsByType.PICKUP, 'SEMIANNUAL');
    assert.equal(patched.body.settings.documentRules.technicalByType.PICKUP, 'ANNUAL_BY_PLATE');
    const photo2 = await uploadDoc(worker, pngOf(1800, 1200), 'image/png', 'gases2.png');
    const second = await api('POST', '/document-renewals', {
      token: worker,
      body: { vehicleId: SEED_IDS.vehicles.hilux, type: 'EMISSIONS', fileKeys: [photo2.body.key], issuedAt: today, expiresAt: nextYear },
    });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    // Semestral con dígito 1 → abril / octubre: la fecha a un año no calza y se marca.
    assert.equal(second.body.dateMismatch, true);
    assert.equal((await api('POST', `/document-renewals/${second.body.id}/cancel`, { token: worker })).status, 200);
    await api('PATCH', '/tenant', { token: admin, body: { documentRules: { renewalWindowDays: 45, emissionsByType: { PICKUP: 'SAME_AS_TECHNICAL' } } } });
  });
});

describe('retención de datos al dejar de pagar', () => {
  let sa: string;
  let tenantId: string;
  let adminId: string;
  let photoKey: string;
  const mails: MailMessage[] = [];
  let retention: DataRetentionService;

  before(async () => {
    // El job corre en este proceso con la misma configuración que la API.
    try {
      process.loadEnvFile('.env');
    } catch {
      /* sin .env: variables ya definidas */
    }
    process.env.API_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
    retention = new DataRetentionService(prisma as unknown as PrismaService, new StorageService(), { send: async (m: MailMessage) => void mails.push(m) } as unknown as MailService);

    sa = (await login('superadmin@controlflota.example')).accessToken;
    const email = `admin-${randomUUID().slice(0, 8)}@retencion.example`;
    const created = await api('POST', '/platform/tenants', {
      token: sa,
      body: {
        name: 'Empresa que se va', countryCode: 'cl', plan: 'standard', defaultLocale: 'es', timezone: 'America/Santiago',
        distanceUnit: 'KM', volumeUnit: 'LITERS', vehicleIdentifierLabel: 'Patente', adminEmail: email, adminFirstName: 'Rita', adminLastName: 'Retención',
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    tenantId = created.body.id;
    // La prueba de mensajería deja un SMTP configurado: la clave se define directo en la base.
    await prisma.user.update({ where: { email }, data: { passwordHash: await bcrypt.hash('ClaveNueva123', 4) } });
    const s = await login(email, 'ClaveNueva123');
    adminId = s.user.id;
    const docs = await api('GET', '/legal/documents/current');
    assert.equal((await api('POST', '/legal/acceptances', { token: s.accessToken, body: { documents: docs.body, method: 'ADMIN_ON_BEHALF_OF_TENANT' } })).status, 201);
    photoKey = await upload(s.accessToken);
  });

  const status = (st: 'ACTIVE' | 'SUSPENDED') => api('POST', `/platform/tenants/${tenantId}/status`, { token: sa, body: { status: st, reason: st === 'SUSPENDED' ? 'No pagó' : null } });
  const linkOf = (m: MailMessage) => m.link!.split('\n')[0].replace(/^Parte \d+: /, '');

  it('al suspender se programa el borrado a 6 meses y se envía la descarga completa', async () => {
    assert.equal((await status('SUSPENDED')).status, 200);
    const now = new Date();
    await retention.sweep(now);
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    assert.ok(t.dataPurgeAt);
    const months = (t.dataPurgeAt.getUTCFullYear() - now.getUTCFullYear()) * 12 + t.dataPurgeAt.getUTCMonth() - now.getUTCMonth();
    assert.equal(months, 6);
    assert.equal((t.dataExport as any).status, 'READY');

    const mail = mails.find((m) => m.template === 'data_export_ready');
    assert.ok(mail, 'debió avisar al Admin');
    assert.match(mail.subject, /Empresa que se va/);
    const res = await fetch(linkOf(mail), { redirect: 'manual' });
    assert.equal(res.status, 302);
    const zip = Buffer.from(await (await fetch(res.headers.get('location')!)).arrayBuffer());
    assert.equal(zip.subarray(0, 2).toString(), 'PK');
    const names = zip.toString('latin1');
    for (const n of ['LEEME.txt', 'planillas/usuarios.csv', 'planillas/gastos.csv', 'datos/empresa.json', 'archivos/fotos/']) assert.ok(names.includes(n), `falta ${n}`);
    assert.ok(!names.includes('password_hash') && !names.includes('passwordHash'), 'no debe incluir contraseñas');

    // Un token alterado no sirve.
    assert.equal((await fetch(linkOf(mail).slice(0, -2) + 'xx', { redirect: 'manual' })).status, 404);
    const listed = await api('GET', '/platform/tenants', { token: sa });
    const row = (Array.isArray(listed.body) ? listed.body : listed.body.items).find((x: any) => x.id === tenantId);
    assert.equal(row.dataPurgeAt, t.dataPurgeAt.toISOString());
  });

  it('si vuelve a pagar se anula el borrado y el enlace deja de servir', async () => {
    const link = linkOf(mails.find((m) => m.template === 'data_export_ready')!);
    const res = await status('ACTIVE');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.dataPurgeAt, null);
    assert.equal((await fetch(link, { redirect: 'manual' })).status, 404);
    await retention.sweep();
    assert.equal((await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).dataPurgeAt, null);
  });

  it('cumplido el plazo se borran archivos y datos; queda la ficha mínima', async () => {
    assert.equal((await status('SUSPENDED')).status, 200);
    await retention.sweep();
    // Simula que pasaron los 6 meses.
    await prisma.tenant.update({ where: { id: tenantId }, data: { dataPurgeAt: new Date(Date.now() - 1000) } });
    await retention.sweep();

    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    assert.ok(t.dataPurgedAt);
    assert.equal(t.name, 'Empresa que se va');
    assert.equal(await prisma.attachment.count({ where: { tenantId } }), 0);
    assert.equal(await prisma.checklistTemplate.count({ where: { tenantId } }), 0);
    await assert.rejects(new StorageService().read(photoKey));
    // El Admin aceptó términos: se conserva esa prueba, pero sin datos personales.
    const u = await prisma.user.findUniqueOrThrow({ where: { id: adminId } });
    assert.match(u.email, /^eliminado\+/);
    assert.equal(u.isActive, false);
    assert.ok((await prisma.legalAcceptance.count({ where: { userId: adminId } })) > 0);

    const again = await status('ACTIVE');
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'tenant_data_purged');
  });
});

describe('API de reportes para Power BI (OData)', () => {
  const odata = async (path: string, auth: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${BASE}/odata${path}`, { headers: { Authorization: auth, ...headers } });
    const text = await res.text();
    let body: any = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* XML o texto */
    }
    return { status: res.status, headers: res.headers, body };
  };
  const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

  it('el Admin crea una clave y Power BI lee solo los datos de su empresa', async () => {
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const created = await api('POST', '/tenant/reporting/keys', { token: admin, body: { name: 'Power BI e2e' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const auth = basic(created.body.key.keyId, created.body.secret);

    // Sin credenciales: 401 con desafío Basic (Power BI pide usuario y contraseña).
    const anon = await odata('', '');
    assert.equal(anon.status, 401);
    assert.match(anon.headers.get('www-authenticate') ?? '', /^Basic/);

    const service = await odata('', auth);
    assert.equal(service.status, 200);
    assert.equal(service.headers.get('odata-version'), '4.0');
    assert.ok(service.body.value.some((s: any) => s.name === 'Gastos'));

    const metadata = await odata('/$metadata', auth);
    assert.match(metadata.headers.get('content-type') ?? '', /xml/);
    assert.match(metadata.body, /<EntitySet Name="Checklists"/);

    // Solo vehículos de la propia empresa, aunque existan otras.
    const vehicles = await odata('/Vehiculos?$select=Id,Patente', auth);
    const expected = await prisma.vehicle.count({ where: { tenantId: SEED_IDS.tenant } });
    assert.equal(vehicles.body.value.length, expected);
    const foreign = await prisma.vehicle.count({ where: { id: { in: vehicles.body.value.map((v: any) => v.Id) }, NOT: { tenantId: SEED_IDS.tenant } } });
    assert.equal(foreign, 0);
    assert.deepEqual(Object.keys(vehicles.body.value[0]), ['Id', 'Patente']);

    // Filtro de actualización incremental y paginación con nextLink.
    const checklists = await prisma.checklistSubmission.count({ where: { tenantId: SEED_IDS.tenant, completedAt: { gte: new Date('2020-01-01T00:00:00Z') } } });
    let url = `/Checklists?$filter=${encodeURIComponent('Completado ge 2020-01-01T00:00:00Z and Completado lt 2100-01-01T00:00:00Z')}`;
    let rows = 0;
    for (let i = 0; i < 50 && url; i++) {
      const page = await odata(url, auth, { Prefer: 'odata.maxpagesize=2' });
      assert.equal(page.status, 200, JSON.stringify(page.body));
      rows += page.body.value.length;
      const next: string | undefined = page.body['@odata.nextLink'];
      url = next ? next.slice(next.indexOf('/odata') + '/odata'.length) : '';
    }
    assert.equal(rows, checklists);
    const count = await odata('/Checklists/$count', auth);
    assert.equal(Number(count.body), checklists);

    // Filtros inválidos: 400 con mensaje, nunca datos sin filtrar.
    assert.equal((await odata(`/Gastos?$filter=${encodeURIComponent("tenant_id eq 'x'")}`, auth)).status, 400);

    // Bearer también sirve (scripts).
    assert.equal((await odata('/Gastos?$top=1', `Bearer ${created.body.token}`)).status, 200);

    // El JWT de un usuario no abre la API de reportes.
    assert.equal((await odata('/Vehiculos', `Bearer ${admin}`)).status, 401);

    // Revocada deja de funcionar al instante.
    assert.equal((await api('DELETE', `/tenant/reporting/keys/${created.body.key.id}`, { token: admin })).status, 200);
    assert.equal((await odata('/Vehiculos', auth)).status, 401);
  });

  it('una clave limitada solo ve sus tablas y el supervisor no gestiona claves', async () => {
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const created = await api('POST', '/tenant/reporting/keys', { token: admin, body: { name: 'Solo gastos', datasets: ['Gastos'] } });
    const auth = basic(created.body.key.keyId, created.body.secret);
    assert.equal((await odata('/Gastos', auth)).status, 200);
    assert.equal((await odata('/Personas', auth)).status, 403);
    assert.deepEqual((await odata('', auth)).body.value.map((s: any) => s.name), ['Gastos']);
    await api('DELETE', `/tenant/reporting/keys/${created.body.key.id}`, { token: admin });

    const supervisor = (await login('supervisor@transportes-andinos.example')).accessToken;
    assert.equal((await api('GET', '/tenant/reporting', { token: supervisor })).status, 403);
  });

  it('con permiso del gerente, el supervisor conecta Power BI / Excel solo con su alcance', async () => {
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const sid = SEED_IDS.users.subadmin;
    assert.equal((await api('PATCH', `/users/${sid}`, { token: admin, body: { permissions: ['dashboard.view', 'reporting.connect'] } })).status, 200);
    try {
      const sup = (await login('supervisor@transportes-andinos.example')).accessToken;
      const overview = await api('GET', '/tenant/reporting', { token: sup });
      assert.equal(overview.status, 200, JSON.stringify(overview.body));
      assert.equal(overview.body.scoped, true);
      const created = await api('POST', '/tenant/reporting/keys', { token: sup, body: { name: 'Mi Excel' } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const auth = basic(created.body.key.keyId, created.body.secret);

      const mineVehicles = (await api('GET', '/vehicles', { token: sup })).body.map((v: any) => v.id).sort();
      const rows = (await odata('/Vehiculos?$select=Id', auth)).body.value.map((v: any) => v.Id).sort();
      assert.deepEqual(rows, mineVehicles, 'solo los vehículos de su alcance');
      const people = (await odata('/Personas?$select=Id,RolCodigo', auth)).body.value;
      assert.ok(!people.some((p: any) => p.RolCodigo === 'ADMIN'), 'no ve a los administradores');
      const alerts = (await odata('/Alertas?$select=VehiculoId', auth)).body.value;
      assert.ok(alerts.every((a: any) => mineVehicles.includes(a.VehiculoId)));
      assert.equal(Number((await odata('/Alertas/$count', auth)).body), alerts.length);

      // El gerente ve todas las claves; el supervisor solo las suyas.
      const adminKey = await api('POST', '/tenant/reporting/keys', { token: admin, body: { name: 'Del gerente' } });
      assert.ok(!(await api('GET', '/tenant/reporting', { token: sup })).body.keys.some((k: any) => k.id === adminKey.body.key.id));
      assert.equal((await api('DELETE', `/tenant/reporting/keys/${adminKey.body.key.id}`, { token: sup })).status, 404);
      await api('DELETE', `/tenant/reporting/keys/${adminKey.body.key.id}`, { token: admin });

      // Al quitarle el permiso, su clave deja de funcionar.
      await api('PATCH', `/users/${sid}`, { token: admin, body: { permissions: ['dashboard.view'] } });
      const denied = await odata('/Vehiculos', auth);
      assert.equal(denied.status, 403);
      assert.equal(denied.body.code, 'reporting_not_allowed');
      await api('DELETE', `/tenant/reporting/keys/${created.body.key.id}`, { token: admin });
    } finally {
      await api('PATCH', `/users/${sid}`, { token: admin, body: { permissions: null } });
    }
  });

  it('sin la función en el plan no se crean claves ni se leen datos', async () => {
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const created = await api('POST', '/tenant/reporting/keys', { token: admin, body: { name: 'Antes del cambio de plan' } });
    const auth = basic(created.body.key.keyId, created.body.secret);
    const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'professional' } });
    await prisma.plan.update({ where: { code: 'professional' }, data: { features: plan.features.filter((f) => f !== 'powerbi') } });
    try {
      assert.equal((await api('POST', '/tenant/reporting/keys', { token: admin, body: { name: 'Nueva' } })).status, 403);
      const res = await odata('/Vehiculos', auth);
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'feature_not_in_plan');
      assert.equal((await api('GET', '/tenant/reporting', { token: admin })).body.enabled, false);
    } finally {
      await prisma.plan.update({ where: { code: 'professional' }, data: { features: plan.features } });
      await api('DELETE', `/tenant/reporting/keys/${created.body.key.id}`, { token: admin });
    }
  });
});

describe('evaluación de conductores (puntaje 1-100)', () => {
  let admin: string;
  let worker: string;
  let webhookUrl: string;
  let tripId: string;
  let tripStart: number;
  const IMEI = 'IMEI-SCORING-NAVARA';

  const post = (positions: unknown[]) => fetch(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ positions }) });
  const rowOf = async (token: string, driverId = SEED_IDS.users.worker1) => {
    const res = await api('GET', '/driver-scoring', { token });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return { res, row: res.body.drivers?.find((d: any) => d.driverId === driverId) };
  };

  before(async () => {
    admin = (await login('admin@transportes-andinos.example')).accessToken;
    worker = (await login('conductor1@transportes-andinos.example')).accessToken;
    await prisma.drivingEvent.deleteMany({ where: { tenantId: SEED_IDS.tenant } });
    await prisma.trafficFine.deleteMany({ where: { tenantId: SEED_IDS.tenant } });
    await prisma.tenant.update({ where: { id: SEED_IDS.tenant }, data: { settings: { ...((await prisma.tenant.findUniqueOrThrow({ where: { id: SEED_IDS.tenant } })).settings as object), driverScoring: undefined } } });
    await prisma.trip.updateMany({ where: { OR: [{ driverId: SEED_IDS.users.worker1 }, { vehicleId: SEED_IDS.vehicles.navara }], status: 'IN_PROGRESS' }, data: { status: 'CANCELLED', endedAt: new Date() } });
    await prisma.maintenanceAlert.updateMany({ where: { vehicleId: SEED_IDS.vehicles.navara, status: { notIn: ['RESOLVED', 'DISMISSED'] } }, data: { status: 'DISMISSED', resolvedAt: new Date() } });
    await prisma.vehicle.update({ where: { id: SEED_IDS.vehicles.navara }, data: { status: 'OPERATIONAL' } });
    const integration = await api('POST', '/integrations/gps', { token: admin, body: { provider: 'GENERIC_WEBHOOK', name: 'Evaluación e2e' } });
    assert.equal(integration.status, 201);
    webhookUrl = integration.body.webhookUrl;
    assert.equal((await api('PUT', `/vehicles/${SEED_IDS.vehicles.navara}/gps-link`, { token: admin, body: { integrationId: integration.body.id, externalId: IMEI } })).status, 204);
  });

  it('detecta excesos de velocidad y frenadas bruscas desde el GPS, sin duplicar reenvíos', async () => {
    const navara = await prisma.vehicle.findUniqueOrThrow({ where: { id: SEED_IDS.vehicles.navara } });
    const odo = navara.currentOdometerKm + 5;
    const opened = await api('POST', '/checklist-submissions', {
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
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    tripId = opened.body.trip.id;
    // La ruta empezó hace 10 minutos (las posiciones de abajo ya ocurrieron).
    tripStart = Date.now() - 10 * 60_000;
    await prisma.trip.update({ where: { id: tripId }, data: { startedAt: new Date(tripStart) } });
    const at = (s: number) => new Date(tripStart + s * 1000).toISOString();
    // Camioneta: límite 100 km/h + 5 de tolerancia. Tres lecturas seguidas sobre 105 = un episodio (máx. 125: grave).
    const batch = [
      { imei: IMEI, latitude: -33.40, longitude: -70.60, timestamp: at(30), speedKph: 112 },
      { imei: IMEI, latitude: -33.41, longitude: -70.61, timestamp: at(90), speedKph: 125 },
      { imei: IMEI, latitude: -33.42, longitude: -70.62, timestamp: at(150), speedKph: 108 },
      { imei: IMEI, latitude: -33.43, longitude: -70.63, timestamp: at(210), speedKph: 60, alarm: 'hardBraking' },
    ];
    assert.equal((await post(batch)).status, 200);
    assert.equal((await post(batch)).status, 200); // reenvío del proveedor
    // El episodio continúa en el lote siguiente si vuelve a acelerar enseguida… pero aquí hubo una lectura normal: episodio nuevo.
    assert.equal((await post([{ imei: IMEI, latitude: -33.44, longitude: -70.64, timestamp: at(240), speedKph: 104 }])).status, 200);

    const events = await prisma.drivingEvent.findMany({ where: { vehicleId: navara.id }, orderBy: { startedAt: 'asc' } });
    assert.deepEqual(events.map((e) => e.type), ['SPEEDING', 'HARSH_BRAKING']);
    assert.equal(events[0]!.maxSpeedKph, 125);
    assert.equal(events[0]!.limitKph, 100);
    assert.equal(events[0]!.readings, 3);
    assert.ok(events.every((e) => e.driverId === SEED_IDS.users.worker1 && e.tripId === tripId), 'atribuidos al conductor de la ruta');

    const ended = await api('POST', `/trips/${tripId}/end`, { token: worker, body: { odometerKm: odo + 150, end: geo(0) } });
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
  });

  it('el ranking calcula el puntaje con los pesos de la empresa y explica cada factor', async () => {
    const { res, row } = await rowOf(admin);
    assert.equal(res.body.enabled, true);
    assert.ok(row.gpsKm >= 150, `km con GPS: ${row.gpsKm}`);
    assert.equal(row.factors.speeding.count, 1);
    assert.equal(row.speedingByLevel.SEVERE, 1);
    assert.equal(row.factors.harsh.count, 1);
    assert.equal(row.maxSpeedKph, 125);
    const expected = computeDriverScore({ gpsKm: row.gpsKm, totalKm: row.totalKm, speeding: [{ maxSpeedKph: 125, limitKph: 100 }], harshCount: 1, fines: [] }, DEFAULT_DRIVER_SCORING_RULES);
    assert.equal(row.score, expected.score);
    assert.ok(row.score < 100 && row.score >= 1);
    // El otro conductor no manejó con GPS en el período: sin puntaje, al final de la lista.
    const other = res.body.drivers.find((d: any) => d.driverId === SEED_IDS.users.worker2);
    assert.equal(other.score, null);
    assert.equal(other.reason, 'insufficient_km');
    assert.equal(res.body.drivers.at(-1).score, null);

    const detail = await api('GET', `/driver-scoring/drivers/${SEED_IDS.users.worker1}`, { token: admin });
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.score.score, row.score);
    assert.equal(detail.body.trend.length, 6);
    assert.equal(detail.body.events[0].type, 'HARSH_BRAKING');
    assert.equal(detail.body.events[1].level, 'SEVERE');
  });

  it('una multa sin conductor se atribuye al de la ruta de ese momento y baja el puntaje', async () => {
    const before = (await rowOf(admin)).row.score;
    const occurredAt = new Date(tripStart + 60_000).toISOString();
    const suggestion = await api('GET', `/driver-scoring/fines/suggest-driver?vehicleId=${SEED_IDS.vehicles.navara}&at=${encodeURIComponent(occurredAt)}`, { token: admin });
    assert.equal(suggestion.status, 200, JSON.stringify(suggestion.body));
    assert.deepEqual([suggestion.body.driverId, suggestion.body.source], [SEED_IDS.users.worker1, 'trip']);

    const fine = await api('POST', '/driver-scoring/fines', {
      token: admin,
      body: { vehicleId: SEED_IDS.vehicles.navara, occurredAt, category: 'SPEEDING', severity: 'GRAVE', ticketNumber: 'ROL-1234-2026', authority: 'JPL de Santiago', amount: 105000 },
    });
    assert.equal(fine.status, 201, JSON.stringify(fine.body));
    assert.equal(fine.body.driverId, SEED_IDS.users.worker1);
    assert.equal(fine.body.driverAutoAssigned, true);
    assert.equal(fine.body.amount, 105000);
    const after = (await rowOf(admin)).row;
    assert.equal(after.factors.fines.score, 75);
    assert.ok(after.score < before);

    // Anulada (p. ej. la ganó en el juzgado) deja de contar.
    const annulled = await api('PATCH', `/driver-scoring/fines/${fine.body.id}`, { token: admin, body: { status: 'ANNULLED' } });
    assert.equal(annulled.status, 200);
    assert.equal((await rowOf(admin)).row.score, before);
    await api('PATCH', `/driver-scoring/fines/${fine.body.id}`, { token: admin, body: { status: 'PENDING' } });
    assert.equal((await api('POST', '/driver-scoring/fines', { token: admin, body: { vehicleId: SEED_IDS.vehicles.navara, occurredAt: new Date(Date.now() + 86_400_000).toISOString(), category: 'OTHER', severity: 'LEVE' } })).body.code, 'fine_in_future');
  });

  it('un evento descartado con motivo deja de contar y queda auditado', async () => {
    const speeding = await prisma.drivingEvent.findFirstOrThrow({ where: { vehicleId: SEED_IDS.vehicles.navara, type: 'SPEEDING' } });
    const noReason = await api('PATCH', `/driver-scoring/events/${speeding.id}`, { token: admin, body: { dismissed: true } });
    assert.equal(noReason.status, 422);
    assert.equal(noReason.body.code, 'dismiss_reason_required');
    const ok = await api('PATCH', `/driver-scoring/events/${speeding.id}`, { token: admin, body: { dismissed: true, reason: 'Traslado de un herido a urgencias' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.dismissedAt);
    assert.equal((await rowOf(admin)).row.factors.speeding.count, 0);
    const logs = await api('GET', `/audit-logs?entityType=driving_event&entityId=${speeding.id}`, { token: admin });
    assert.ok(logs.body.some((l: any) => l.action === 'driving_event.dismissed'));
    assert.equal((await api('PATCH', `/driver-scoring/events/${speeding.id}`, { token: admin, body: { dismissed: false } })).status, 200);
    assert.equal((await rowOf(admin)).row.factors.speeding.count, 1);
  });

  it('el Admin ajusta los pesos; la configuración se valida', async () => {
    const current = await api('GET', '/driver-scoring/settings', { token: admin });
    assert.deepEqual(current.body.rules, DEFAULT_DRIVER_SCORING_RULES);
    const onlyFines = { ...DEFAULT_DRIVER_SCORING_RULES, weights: { speeding: 0, harsh: 0, fines: 100 } };
    const put = await api('PUT', '/driver-scoring/settings', { token: admin, body: onlyFines });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const row = (await rowOf(admin)).row;
    assert.equal(row.score, 75); // solo la multa grave
    assert.equal(row.factors.speeding.score, null);
    // El otro conductor, sin km pero sin multas, ahora sí tiene puntaje.
    assert.equal((await rowOf(admin, SEED_IDS.users.worker2)).row.score, 100);

    const zero = await api('PUT', '/driver-scoring/settings', { token: admin, body: { ...DEFAULT_DRIVER_SCORING_RULES, weights: { speeding: 0, harsh: 0, fines: 0 } } });
    assert.equal(zero.status, 422);
    assert.equal(zero.body.code, 'weights_all_zero');
    const sub = (await login('supervisor@transportes-andinos.example')).accessToken;
    assert.equal((await api('PUT', '/driver-scoring/settings', { token: sub, body: DEFAULT_DRIVER_SCORING_RULES })).status, 403);
    assert.equal((await api('PUT', '/driver-scoring/settings', { token: admin, body: DEFAULT_DRIVER_SCORING_RULES })).status, 200);
  });

  it('el supervisor necesita el permiso y solo ve a los conductores de su alcance', async () => {
    const sub = (await login('supervisor@transportes-andinos.example')).accessToken;
    const saved = await prisma.user.findUniqueOrThrow({ where: { id: SEED_IDS.users.subadmin }, select: { permissions: true, driverScope: true, vehicleScope: true } });
    try {
      await prisma.user.update({ where: { id: SEED_IDS.users.subadmin }, data: { permissions: ['dashboard.view'], driverScope: Prisma.DbNull, vehicleScope: Prisma.DbNull } });
      assert.equal((await api('GET', '/driver-scoring', { token: sub })).status, 403);
      await prisma.user.update({ where: { id: SEED_IDS.users.subadmin }, data: { permissions: ['drivers.scoring'], driverScope: [SEED_IDS.users.worker2] } });
      const list = await api('GET', '/driver-scoring', { token: sub });
      assert.equal(list.status, 200);
      assert.deepEqual(list.body.drivers.map((d: any) => d.driverId), [SEED_IDS.users.worker2]);
      assert.equal((await api('GET', `/driver-scoring/drivers/${SEED_IDS.users.worker1}`, { token: sub })).status, 404);
      const fines = await api('GET', '/driver-scoring/fines', { token: sub });
      assert.equal(fines.body.length, 0);
      const outOfScope = await api('POST', '/driver-scoring/fines', { token: sub, body: { vehicleId: SEED_IDS.vehicles.navara, driverId: SEED_IDS.users.worker1, occurredAt: new Date().toISOString(), category: 'PARKING', severity: 'LEVE' } });
      assert.equal(outOfScope.status, 403);
    } finally {
      await prisma.user.update({ where: { id: SEED_IDS.users.subadmin }, data: { permissions: saved.permissions ?? Prisma.DbNull, driverScope: saved.driverScope ?? Prisma.DbNull, vehicleScope: saved.vehicleScope ?? Prisma.DbNull } });
    }
  });

  it('sin la función en el plan no hay datos ni detección', async () => {
    const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'professional' } });
    await prisma.plan.update({ where: { code: 'professional' }, data: { features: plan.features.filter((f) => f !== 'driver_scoring') } });
    try {
      const res = await api('GET', '/driver-scoring', { token: admin });
      assert.equal(res.status, 200);
      assert.equal(res.body.enabled, false);
      assert.equal(res.body.drivers, undefined);
      const fine = await api('GET', '/driver-scoring/fines', { token: admin });
      assert.equal(fine.status, 403);
      assert.equal(fine.body.code, 'feature_not_in_plan');
    } finally {
      await prisma.plan.update({ where: { code: 'professional' }, data: { features: plan.features } });
    }
  });
});

describe('grupos de vehículos por cliente final (B2B)', () => {
  let adm: string;
  let groupId: string;
  const run = String(Date.now()).slice(-7);
  const pdf = (folio: string, unitPrice: number) =>
    buildDemoInvoicePdf({
      supplierName: 'Neumáticos del Norte SpA', supplierGiro: 'Venta de neumáticos', supplierAddress: 'Av. Argentina 55, Antofagasta',
      supplierTaxId: '76.543.210-3', documentNumber: folio, issueDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date()),
      customerName: 'Transportes Andinos SpA', customerTaxId: '76.123.456-7', items: [{ description: 'Neumático', quantity: 1, unitPrice }],
    });
  const send = (token: string, folio: string, fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', new Blob([pdf(folio, 50_000 + Number(folio.slice(-1)))], { type: 'application/pdf' }), 'factura.pdf');
    return api('POST', '/expenses', { token, form });
  };

  before(async () => {
    adm = (await login('admin@transportes-andinos.example')).accessToken;
  });

  it('el Admin crea un grupo, le agrega vehículos, les pone el nombre de móvil que quiere y no se repiten nombres', async () => {
    const list = await api('GET', '/vehicle-groups', { token: adm });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const pedrito = list.body.groups.find((g: any) => g.id === SEED_IDS.groups.pedrito);
    assert.equal(pedrito.name, 'Verduras Pedrito');
    assert.equal(pedrito.vehicleCount, 1);

    const created = await api('POST', '/vehicle-groups', { token: adm, body: { name: `Encomiendas ${run}`, kind: 'CLIENT', clientTaxId: '76.543.210-3' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.clientTaxId, '76543210-3');
    groupId = created.body.id;
    const dup = await api('POST', '/vehicle-groups', { token: adm, body: { name: `encomiendas ${run}` } });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'group_name_taken');

    const added = await api('POST', `/vehicle-groups/${groupId}/vehicles`, { token: adm, body: { vehicleIds: [SEED_IDS.vehicles.navara] } });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const navara = (await api('GET', `/vehicles/${SEED_IDS.vehicles.navara}`, { token: adm })).body;
    assert.deepEqual([navara.groupId, navara.unitLabel], [groupId, null]);
    // El cliente decide el nombre del móvil.
    const named = await api('PATCH', `/vehicles/${SEED_IDS.vehicles.navara}`, { token: adm, body: { unitLabel: 'Reparto Sur 7' } });
    assert.equal(named.body.unitLabel, 'Reparto Sur 7');
    const inGroup = await api('GET', `/vehicles?groupId=${groupId}`, { token: adm });
    assert.deepEqual(inGroup.body.map((v: any) => v.id), [SEED_IDS.vehicles.navara]);

    // Ese nombre ya existe en el grupo (sin distinguir mayúsculas).
    const clash = await api('PATCH', `/vehicles/${SEED_IDS.vehicles.hilux}`, { token: adm, body: { groupId, unitLabel: 'reparto sur 7' } });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.code, 'unit_label_taken');

    // El supervisor no cambia el grupo de un vehículo.
    const sub = (await login('supervisor@transportes-andinos.example')).accessToken;
    assert.equal((await api('PATCH', `/vehicles/${SEED_IDS.vehicles.hilux}`, { token: sub, body: { groupId } })).status, 403);
    assert.equal((await api('POST', '/vehicle-groups', { token: sub, body: { name: 'X' } })).status, 403);
  });

  it('un supervisor acotado a un grupo ve solo sus vehículos, también los que se agregan después', async () => {
    const patched = await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: [SEED_IDS.groups.minera], vehicleScope: [] } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.deepEqual(patched.body.groupScope, [SEED_IDS.groups.minera]);
    try {
      const sub = (await login('supervisor@transportes-andinos.example')).accessToken;
      assert.deepEqual((await api('GET', '/vehicles', { token: sub })).body.map((v: any) => v.id), [SEED_IDS.vehicles.volvo]);
      const groups = await api('GET', '/vehicle-groups', { token: sub });
      assert.deepEqual(groups.body.groups.map((g: any) => g.id), [SEED_IDS.groups.minera]);
      const me = await api('GET', '/auth/me', { token: sub });
      assert.deepEqual(me.body.access.groupScope, [SEED_IDS.groups.minera]);

      // Se agrega la Hilux a la minera: el supervisor la ve sin tocar su alcance.
      await api('PATCH', `/vehicles/${SEED_IDS.vehicles.hilux}`, { token: adm, body: { groupId: SEED_IDS.groups.minera, unitLabel: 'Móvil Norte 2' } });
      const now = (await api('GET', '/vehicles', { token: sub })).body.map((v: any) => v.id).sort();
      assert.deepEqual(now, [SEED_IDS.vehicles.hilux, SEED_IDS.vehicles.volvo].sort());
      assert.equal((await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: [randomUUID()] } })).status, 422);
    } finally {
      await api('PATCH', `/vehicles/${SEED_IDS.vehicles.hilux}`, { token: adm, body: { groupId: SEED_IDS.groups.pedrito, unitLabel: 'Camión 1' } });
      await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: null, vehicleScope: null } });
    }
  });

  it('el gasto se imputa al grupo del vehículo y se ve total de la flota y por cliente', async () => {
    const withVehicle = await send(adm, `${run}71`, { category: 'TIRES', vehicleId: SEED_IDS.vehicles.volvo });
    assert.equal(withVehicle.status, 201, JSON.stringify(withVehicle.body));
    assert.deepEqual([withVehicle.body.groupId, withVehicle.body.groupName], [SEED_IDS.groups.minera, 'Minera Los Andes']);
    // Gasto general (sin vehículo) imputado a mano a un cliente.
    const general = await send(adm, `${run}72`, { category: 'OTHER', categoryDetail: 'Estacionamiento', groupId: SEED_IDS.groups.pedrito });
    assert.equal(general.status, 201, JSON.stringify(general.body));
    assert.equal(general.body.groupId, SEED_IDS.groups.pedrito);
    for (const e of [withVehicle.body, general.body]) {
      const ok = await api('PATCH', `/expenses/${e.id}`, { token: adm, body: { confirm: true } });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
    }
    try {
      const fleet = (await api('GET', '/expenses/summary', { token: adm })).body;
      const minera = fleet.byGroup.find((g: any) => g.groupId === SEED_IDS.groups.minera);
      assert.ok(minera && minera.total >= withVehicle.body.totalAmount, JSON.stringify(fleet.byGroup));
      assert.equal(fleet.byGroup.reduce((n: number, g: any) => n + g.total, 0), fleet.monthTotals.total);

      const only = (await api('GET', `/expenses/summary?groupId=${SEED_IDS.groups.minera}`, { token: adm })).body;
      assert.equal(only.monthTotals.total, minera.total);
      const list = (await api('GET', `/expenses?groupId=${SEED_IDS.groups.pedrito}`, { token: adm })).body;
      assert.ok(list.some((x: any) => x.id === general.body.id) && !list.some((x: any) => x.id === withVehicle.body.id));

      // Por supervisor (su zona) y bajando a cada móvil, con lo que gastó el mes anterior.
      await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: [SEED_IDS.groups.minera], vehicleScope: [] } });
      try {
        const zone = (await api('GET', `/expenses/summary?supervisorId=${SEED_IDS.users.subadmin}`, { token: adm })).body;
        assert.ok(zone.byVehicle.length >= 1 && zone.byVehicle.every((v: any) => v.vehicleId === SEED_IDS.vehicles.volvo), JSON.stringify(zone.byVehicle));
        assert.equal(zone.byVehicle[0].unitLabel, 'Móvil Norte 1');
        assert.equal(typeof zone.byVehicle[0].previousTotal, 'number');
        const zoneList = (await api('GET', `/expenses?supervisorId=${SEED_IDS.users.subadmin}`, { token: adm })).body;
        assert.ok(zoneList.some((x: any) => x.id === withVehicle.body.id) && !zoneList.some((x: any) => x.id === general.body.id));
        const one = (await api('GET', `/expenses/summary?vehicleId=${SEED_IDS.vehicles.volvo}`, { token: adm })).body;
        assert.equal(one.monthTotals.total, zone.byVehicle[0].total);
      } finally {
        await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: null, vehicleScope: null } });
      }

      // Cambiar el vehículo de la factura toma el grupo del nuevo vehículo.
      const moved = await api('PATCH', `/expenses/${withVehicle.body.id}`, { token: adm, body: { vehicleId: SEED_IDS.vehicles.hilux } });
      assert.equal(moved.body.groupId, SEED_IDS.groups.pedrito);
    } finally {
      for (const e of [withVehicle.body, general.body]) await api('DELETE', `/expenses/${e.id}`, { token: adm });
    }
  });

  it('eliminar un grupo deja sus vehículos sin grupo y lo saca del alcance de los supervisores', async () => {
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: [groupId] } });
    assert.equal((await api('DELETE', `/vehicle-groups/${groupId}`, { token: adm })).status, 204);
    const navara = (await api('GET', `/vehicles/${SEED_IDS.vehicles.navara}`, { token: adm })).body;
    assert.deepEqual([navara.groupId, navara.unitLabel], [null, null]);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: SEED_IDS.users.subadmin }, select: { groupScope: true } });
    assert.deepEqual(user.groupScope, []);
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: null } });
    assert.ok(!(await api('GET', '/vehicle-groups', { token: adm })).body.groups.some((g: any) => g.id === groupId));
    const logs = await api('GET', '/audit-logs?entityType=vehicle_group', { token: adm });
    assert.ok(logs.body.some((l: any) => l.action === 'vehicle_group.archived' && l.entityId === groupId));
  });
});

describe('KPI de supervisores: el gerente los define, asigna metas y arma su dashboard', () => {
  let adm: string;
  let sub: string;
  let northId: string;
  let budgetId: string;
  const run = String(Date.now()).slice(-7);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const send = (token: string, folio: string, vehicleId: string, unitPrice: number) => {
    const form = new FormData();
    form.append('category', 'FUEL');
    form.append('vehicleId', vehicleId);
    const pdf = buildDemoInvoicePdf({
      supplierName: 'Combustibles del Norte SpA', supplierGiro: 'Venta de combustibles', supplierAddress: 'Av. Grecia 10, Antofagasta',
      supplierTaxId: '76.543.210-3', documentNumber: folio, issueDate: today,
      customerName: 'Transportes Andinos SpA', customerTaxId: '76.123.456-7', items: [{ description: 'Diésel', quantity: 1, unitPrice }],
    });
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'factura.pdf');
    return api('POST', '/expenses', { token, form });
  };

  before(async () => {
    adm = (await login('admin@transportes-andinos.example')).accessToken;
    // Supervisor "Zona Norte" a cargo de la minera; el supervisor demo queda con Verduras Pedrito.
    const north = await prisma.user.create({
      data: {
        tenantId: SEED_IDS.tenant, role: 'SUBADMIN', email: `norte-${run}@transportes-andinos.example`, passwordHash: await bcrypt.hash(PASSWORD, 4),
        firstName: 'Zona', lastName: `Norte ${run}`, groupScope: [SEED_IDS.groups.minera], vehicleScope: [],
      },
    });
    northId = north.id;
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: [SEED_IDS.groups.pedrito], vehicleScope: [] } });
    sub = (await login('supervisor@transportes-andinos.example')).accessToken;
  });

  after(async () => {
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: adm, body: { groupScope: null, vehicleScope: null } });
    await prisma.kpiAssignment.deleteMany({ where: { supervisorId: northId } });
    await prisma.user.update({ where: { id: northId }, data: { isActive: false } });
  });

  it('el gerente crea un KPI a su medida; la configuración se valida y el supervisor no crea KPI', async () => {
    const catalog = await api('GET', '/kpis/catalog', { token: adm });
    assert.equal(catalog.status, 200);
    assert.ok(catalog.body.metrics.some((m: any) => m.metric === 'EXPENSE_TOTAL' && m.unit === 'CURRENCY'));

    const created = await api('POST', '/kpis/definitions', { token: adm, body: { name: `Presupuesto combustible ${run}`, metric: 'EXPENSE_TOTAL', filters: { expenseCategories: ['FUEL'] }, period: 'MONTHLY', tolerancePct: 10 } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.direction, 'LOWER_IS_BETTER', 'dirección natural del gasto');
    budgetId = created.body.id;

    const dup = await api('POST', '/kpis/definitions', { token: adm, body: { name: `presupuesto COMBUSTIBLE ${run}`, metric: 'KM_DRIVEN' } });
    assert.equal(dup.status, 409);
    const bad = await api('POST', '/kpis/definitions', { token: adm, body: { name: `Checklists ${run}`, metric: 'CHECKLIST_COMPLIANCE', normalizer: 'PER_VEHICLE', filters: { alertSeverities: ['CRITICAL'] } } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 'invalid_kpi');
    assert.equal((await api('POST', '/kpis/definitions', { token: sub, body: { name: 'X', metric: 'KM_DRIVEN' } })).status, 403);
  });

  it('asigna el KPI a cada supervisor con su meta y mide solo su zona', async () => {
    for (const [supervisorId, target] of [[northId, 100_000], [SEED_IDS.users.subadmin, 900_000]] as const) {
      const r = await api('POST', `/kpis/definitions/${budgetId}/assignments`, { token: adm, body: { supervisorId, target } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
    // Reasignar cambia la meta en vez de duplicar.
    const again = await api('POST', `/kpis/definitions/${budgetId}/assignments`, { token: adm, body: { supervisorId: northId, target: 120_000 } });
    assert.equal(again.body.assignments.length, 2);
    assert.equal(again.body.assignments.find((a: any) => a.supervisorId === northId).target, 120_000);
    // Solo supervisores activos de la empresa.
    assert.equal((await api('POST', `/kpis/definitions/${budgetId}/assignments`, { token: adm, body: { supervisorId: SEED_IDS.users.worker1, target: 1 } })).status, 422);

    // Zona Norte (minera = Volvo) gasta en combustible: sube su gasto y no el de Pedrito.
    const before = (await api('GET', '/kpis/results', { token: adm })).body;
    const valueOf = (body: any, supervisorId: string) => body.results.find((r: any) => r.definitionId === budgetId && r.supervisorId === supervisorId);
    const inv = await send(adm, `${run}81`, SEED_IDS.vehicles.volvo, 200_000);
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal((await api('PATCH', `/expenses/${inv.body.id}`, { token: adm, body: { confirm: true } })).status, 200);
    try {
      const now = (await api('GET', '/kpis/results', { token: adm })).body;
      const north = valueOf(now, northId);
      assert.equal(north.value - (valueOf(before, northId).value ?? 0), inv.body.totalAmount);
      assert.equal(valueOf(now, SEED_IDS.users.subadmin).value, valueOf(before, SEED_IDS.users.subadmin).value);
      assert.equal(north.status, 'MISSED', 'pasó la meta de 120.000');
      assert.equal(north.period.key, today.slice(0, 7));
      const row = now.supervisors.find((s: any) => s.supervisorId === northId);
      assert.deepEqual([row.groups, row.missed >= 1], [['Minera Los Andes'], true]);

      // Tendencia de los últimos 3 meses.
      const hist = await api('GET', `/kpis/assignments/${north.assignmentId}/history?periods=3`, { token: adm });
      assert.equal(hist.status, 200, JSON.stringify(hist.body));
      assert.equal(hist.body.points.length, 3);
      assert.equal(hist.body.points[2].value, north.value);

      // El supervisor ve solo sus KPI y no la tendencia de otro.
      const mine = (await api('GET', '/kpis/results', { token: sub })).body;
      assert.ok(mine.results.length >= 1 && mine.results.every((r: any) => r.supervisorId === SEED_IDS.users.subadmin));
      assert.deepEqual(mine.supervisors.map((s: any) => s.supervisorId), [SEED_IDS.users.subadmin]);
      assert.equal((await api('GET', `/kpis/assignments/${north.assignmentId}/history`, { token: sub })).status, 404);
      const defs = (await api('GET', '/kpis/definitions', { token: sub })).body;
      assert.ok(defs.every((d: any) => d.assignments.every((a: any) => a.supervisorId === SEED_IDS.users.subadmin)));
    } finally {
      await api('DELETE', `/expenses/${inv.body.id}`, { token: adm });
    }
  });

  it('un KPI limitado a un grupo cuenta solo las alertas de ese grupo', async () => {
    const def = await api('POST', '/kpis/definitions', { token: adm, body: { name: `Alertas críticas abiertas ${run}`, metric: 'ALERTS_OPEN', filters: { alertSeverities: ['CRITICAL'] }, period: 'WEEKLY' } });
    assert.equal(def.status, 201, JSON.stringify(def.body));
    const a = await api('POST', `/kpis/definitions/${def.body.id}/assignments`, { token: adm, body: { supervisorId: northId, groupId: SEED_IDS.groups.minera, target: 0 } });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    const alert = await prisma.maintenanceAlert.create({ data: { tenantId: SEED_IDS.tenant, vehicleId: SEED_IDS.vehicles.volvo, source: 'MANUAL', severity: 'CRITICAL', title: `KPI ${run}` } });
    const other = await prisma.maintenanceAlert.create({ data: { tenantId: SEED_IDS.tenant, vehicleId: SEED_IDS.vehicles.hilux, source: 'MANUAL', severity: 'CRITICAL', title: `KPI otro ${run}` } });
    try {
      const results = (await api('GET', `/kpis/results?supervisorId=${northId}`, { token: adm })).body;
      const r = results.results.find((x: any) => x.definitionId === def.body.id);
      const expected = await prisma.maintenanceAlert.count({ where: { vehicleId: SEED_IDS.vehicles.volvo, severity: 'CRITICAL', status: { notIn: ['RESOLVED', 'DISMISSED'] } } });
      assert.equal(r.value, expected);
      assert.equal(r.groupName, 'Minera Los Andes');
      assert.equal(r.status, 'MISSED');
      assert.ok(results.results.every((x: any) => x.supervisorId === northId));
    } finally {
      await prisma.maintenanceAlert.deleteMany({ where: { id: { in: [alert.id, other.id] } } });
    }
  });

  it('cada uno arma su dashboard; archivar un KPI lo saca de los resultados', async () => {
    const initial = await api('GET', '/kpis/dashboard', { token: adm });
    assert.equal(initial.body.custom, false);
    assert.ok(initial.body.widgets.some((w: any) => w.type === 'SUPERVISOR_TABLE'));
    assert.equal((await api('PUT', '/kpis/dashboard', { token: adm, body: { widgets: [{ id: 'b', type: 'BAR' }] } })).status, 422);
    const saved = await api('PUT', '/kpis/dashboard', {
      token: adm,
      body: { widgets: [{ id: 'trend', type: 'TREND', title: 'Combustible', definitionIds: [budgetId], periods: 6, width: 'HALF' }, { id: 'sum', type: 'SUMMARY' }] },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.widgets.map((w: any) => w.type), ['TREND', 'SUMMARY']);
    assert.equal((await api('GET', '/kpis/dashboard', { token: sub })).body.custom, false, 'el del supervisor es aparte');
    assert.equal((await api('DELETE', '/kpis/dashboard', { token: adm })).body.custom, false);

    // El gerente arma el dashboard del supervisor y se lo entrega; el supervisor no puede armar el suyo hasta que se lo habilite.
    const sid = SEED_IDS.users.subadmin;
    assert.equal((await api('PUT', `/kpis/dashboards/${sid}`, { token: adm, body: { widgets: [{ id: 't', type: 'SUPERVISOR_TABLE' }] } })).status, 422);
    const delivered = await api('PUT', `/kpis/dashboards/${sid}`, { token: adm, body: { widgets: [{ id: 'bar', type: 'BAR', definitionIds: [budgetId], supervisorIds: [northId] }, { id: 'cards', type: 'SCORECARDS' }] } });
    assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
    assert.deepEqual(delivered.body.widgets[0].supervisorIds, [], 'el dashboard del supervisor muestra solo lo suyo');
    const seen = (await api('GET', '/kpis/dashboard', { token: sub })).body;
    assert.deepEqual([seen.custom, seen.widgets.map((w: any) => w.type), seen.allowCustom, seen.customWidgets], [true, ['BAR', 'SCORECARDS'], false, null]);
    const mineBody = { widgets: [{ id: 'sum', type: 'SUMMARY' }] };
    assert.equal((await api('PUT', '/kpis/dashboard', { token: sub, body: mineBody })).status, 403);
    assert.equal((await api('PUT', `/kpis/dashboards/${sid}`, { token: sub, body: { allowCustom: true } })).status, 403, 'solo el gerente lo habilita');
    assert.equal((await api('PUT', `/kpis/dashboards/${sid}`, { token: adm, body: { allowCustom: true } })).body.allowCustom, true);
    const own = await api('PUT', '/kpis/dashboard', { token: sub, body: mineBody });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual([own.body.widgets.map((w: any) => w.type), own.body.customWidgets.map((w: any) => w.type)], [['BAR', 'SCORECARDS'], ['SUMMARY']], 'su sub-dashboard no pisa el del gerente');
    const adminView = (await api('GET', `/kpis/dashboards/${sid}`, { token: adm })).body;
    assert.deepEqual(adminView.customWidgets.map((w: any) => w.type), ['SUMMARY']);
    // Al quitarle el permiso deja de ver su sub-dashboard.
    await api('PUT', `/kpis/dashboards/${sid}`, { token: adm, body: { allowCustom: false, widgets: null } });
    const back = (await api('GET', '/kpis/dashboard', { token: sub })).body;
    assert.deepEqual([back.custom, back.allowCustom, back.customWidgets], [false, false, null]);

    assert.equal((await api('DELETE', `/kpis/definitions/${budgetId}`, { token: adm })).status, 204);
    const after = (await api('GET', '/kpis/results', { token: adm })).body;
    assert.ok(!after.results.some((r: any) => r.definitionId === budgetId));
    const logs = await api('GET', '/audit-logs?entityType=kpi_definition', { token: adm });
    assert.ok(logs.body.some((l: any) => l.action === 'kpi.archived' && l.entityId === budgetId));
  });

  it('gráficos de torta: bloques de reparto y alcance del supervisor', async () => {
    assert.equal((await api('PUT', '/kpis/dashboard', { token: adm, body: { widgets: [{ id: 'p', type: 'BREAKDOWN', chart: 'PIE' }] } })).status, 422, 'sin dato que repartir');
    const saved = await api('PUT', '/kpis/dashboard', {
      token: adm,
      body: { widgets: [{ id: 'p', type: 'BREAKDOWN', chart: 'PIE', dimension: 'EXPENSE_BY_CATEGORY', period: 'QUARTERLY' }, { id: 's', type: 'STATUS_DONUT' }] },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.widgets.map((w: any) => [w.type, w.chart]), [['BREAKDOWN', 'PIE'], ['STATUS_DONUT', 'DONUT']]);
    await api('DELETE', '/kpis/dashboard', { token: adm });
    const initial = (await api('GET', '/kpis/dashboard', { token: adm })).body;
    assert.ok(initial.widgets.some((w: any) => w.type === 'BREAKDOWN' && w.dimension === 'EXPENSE_BY_CATEGORY'), 'el dashboard inicial trae tortas');

    const fleet = await api('GET', '/kpis/breakdown?dimension=VEHICLES_BY_STATUS', { token: adm });
    assert.equal(fleet.status, 200, JSON.stringify(fleet.body));
    assert.equal(fleet.body.total, await prisma.vehicle.count({ where: { tenantId: SEED_IDS.tenant, archivedAt: null } }));
    assert.ok(fleet.body.slices.length <= 6);
    assert.equal(fleet.body.slices.reduce((n: number, s: any) => n + s.value, 0), fleet.body.total);

    const mine = await api('GET', '/kpis/breakdown?dimension=VEHICLES_BY_STATUS', { token: sub });
    const visible = (await api('GET', '/vehicles', { token: sub })).body;
    assert.equal(mine.body.total, visible.length, 'el supervisor solo ve su alcance');
    assert.ok(mine.body.total < fleet.body.total);
    // El supervisor no puede pedir la zona de otro: siempre recibe la suya.
    assert.equal((await api('GET', `/kpis/breakdown?dimension=VEHICLES_BY_STATUS&supervisorId=${northId}`, { token: sub })).body.total, mine.body.total);

    const expenses = await api('GET', '/kpis/breakdown?dimension=EXPENSE_BY_CATEGORY&period=QUARTERLY', { token: adm });
    assert.equal(expenses.body.unit, 'CURRENCY');
    assert.ok(expenses.body.slices.every((s: any) => s.value > 0));
    assert.equal((await api('GET', '/kpis/breakdown?dimension=NOPE', { token: adm })).status, 422);
  });

  it('resumen por correo: frecuencia por empresa y envío de prueba', async () => {
    const tenant = (await api('GET', '/tenant', { token: adm })).body;
    const base = { criticalEmail: true, recipients: [], documentExpiryDays: 30 };
    try {
      const patched = await api('PATCH', '/tenant', { token: adm, body: { notifications: { ...base, summaryFrequency: 'WEEKLY', summaryHour: 7, summaryToSupervisors: true } } });
      assert.equal(patched.status, 200, JSON.stringify(patched.body));
      const n = (await api('GET', '/tenant', { token: adm })).body.settings.notifications;
      assert.deepEqual([n.summaryFrequency, n.summaryHour, n.summaryToSupervisors], ['WEEKLY', 7, true]);
      // El antiguo "resumen diario" equivale a frecuencia diaria.
      await api('PATCH', '/tenant', { token: adm, body: { notifications: { ...base, dailyDigest: true } } });
      assert.equal((await api('GET', '/tenant', { token: adm })).body.settings.notifications.summaryFrequency, 'DAILY');
      assert.equal((await api('PATCH', '/tenant', { token: adm, body: { notifications: { ...base, summaryFrequency: 'HOURLY' } } })).status, 422);

      const test = await api('POST', '/tenant/summary/test', { token: adm, body: { frequency: 'MONTHLY' } });
      assert.equal(test.status, 201, JSON.stringify(test.body));
      assert.match(test.body.subject, /^Resumen mensual de /);
      assert.match(test.body.text, /GASTO DEL PERÍODO/);
      assert.match(test.body.text, /VEHÍCULOS HOY/);
      assert.equal((await api('POST', '/tenant/summary/test', { token: sub, body: { frequency: 'DAILY' } })).status, 403);
    } finally {
      await api('PATCH', '/tenant', { token: adm, body: { notifications: tenant.settings.notifications } });
    }
  });
});

describe('vacaciones y licencias médicas de conductores y supervisores', () => {
  const todayCl = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const plus = (d: number) => new Date(Date.parse(`${todayCl()}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
  const fmt = (d: string) => d.split('-').reverse().join('/');
  const uploadDoc = async (token: string, file: Uint8Array | Buffer, type: string, name: string) => {
    const form = new FormData();
    form.append('kind', 'DOCUMENT');
    form.append('file', new Blob([new Uint8Array(file)], { type }), name);
    const res = await api('POST', '/uploads', { token, form });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.key as string;
  };
  let admin: string;
  let sup: string;
  let w1: string;
  let w2: string;

  before(async () => {
    await prisma.leaveRequest.deleteMany({ where: { tenantId: SEED_IDS.tenant } });
    admin = (await login('admin@transportes-andinos.example')).accessToken;
    sup = (await login('supervisor@transportes-andinos.example')).accessToken;
    w1 = (await login('conductor1@transportes-andinos.example')).accessToken;
    w2 = (await login('conductor2@transportes-andinos.example')).accessToken;
    // El supervisor tiene a cargo solo al conductor 1.
    const scoped = await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin, body: { vehicleScope: null, groupScope: null, driverScope: [SEED_IDS.users.worker1] } });
    assert.equal(scoped.status, 200, JSON.stringify(scoped.body));
  });

  after(async () => {
    await api('PATCH', `/users/${SEED_IDS.users.subadmin}`, { token: admin, body: { driverScope: null } });
  });

  it('el conductor pide vacaciones; las aprueba su supervisor y queda fuera del aviso de checklist', async () => {
    assert.equal((await api('POST', '/leave-requests', { token: w1, body: { kind: 'VACATION', startsOn: plus(-3), endsOn: plus(5) } })).body.code, 'leave_in_past');
    const req = await api('POST', '/leave-requests', { token: w1, body: { kind: 'VACATION', startsOn: todayCl(), endsOn: plus(9), note: 'Viaje familiar' } });
    assert.equal(req.status, 201, JSON.stringify(req.body));
    assert.deepEqual([req.body.status, req.body.days, req.body.onBehalf, req.body.canCancel], ['PENDING', 10, false, true]);
    // No se puede pedir otra que se cruce.
    assert.equal((await api('POST', '/leave-requests', { token: w1, body: { kind: 'VACATION', startsOn: plus(2), endsOn: plus(4) } })).status, 409);
    // El conductor no aprueba; el supervisor la ve en su bandeja y en el panel.
    assert.equal((await api('POST', `/leave-requests/${req.body.id}/approve`, { token: w1, body: {} })).status, 403);
    const inbox = await api('GET', '/leave-requests?toReview=true', { token: sup });
    assert.deepEqual(inbox.body.map((l: any) => l.id), [req.body.id]);
    assert.equal(inbox.body[0].canReview, true);
    assert.equal((await api('GET', '/dashboard/company', { token: sup })).body.pendingLeaves, 1);
    // Aviso "Por aprobar" (panel y barra lateral): el supervisor lo ve; el conductor no tiene acceso.
    const pendingSup = await api('GET', '/approvals/pending', { token: sup });
    assert.equal(pendingSup.status, 200, JSON.stringify(pendingSup.body));
    assert.equal(pendingSup.body.items.find((i: any) => i.kind === 'leaves')?.count, 1);
    assert.equal(pendingSup.body.total, pendingSup.body.items.reduce((s: number, i: any) => s + i.count, 0));
    assert.equal((await api('GET', '/approvals/pending', { token: w1 })).status, 403);

    const ok = await api('POST', `/leave-requests/${req.body.id}/approve`, { token: sup, body: { note: 'Buen viaje' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await api('GET', '/approvals/pending', { token: sup })).body.items.find((i: any) => i.kind === 'leaves'), undefined, 'aprobada, ya no aparece por aprobar');
    assert.deepEqual([ok.body.status, ok.body.phase, ok.body.reviewNote], ['APPROVED', 'ONGOING', 'Buen viaje']);
    assert.equal((await api('POST', `/leave-requests/${req.body.id}/approve`, { token: admin, body: {} })).body.code, 'leave_not_pending');
    assert.ok(/\[leave_decided\]/.test(logs), 'avisa al conductor por correo');

    // Hoy está de vacaciones: no se le pide checklist y aparece entre los ausentes.
    const dash = (await api('GET', '/dashboard/company', { token: admin })).body;
    assert.ok(dash.driversOnLeave.some((d: any) => d.driverId === SEED_IDS.users.worker1 && d.kind === 'VACATION'));
    for (const p of dash.pendingToday) {
      if (p.reason === 'SCHEDULED') assert.ok(!p.drivers.some((d: any) => d.driverId === SEED_IDS.users.worker1), 'no se le pide checklist al que está de vacaciones');
    }
    const home = (await api('GET', '/dashboard/worker', { token: w1 })).body;
    assert.equal(home.currentLeave.id, req.body.id);

    // Vuelve antes: el supervisor la termina hoy (queda hasta ayer o se anula si empezó hoy).
    const ended = await api('POST', `/leave-requests/${req.body.id}/cancel`, { token: sup });
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
    assert.equal(ended.body.status, 'CANCELLED');
    const audit = await api('GET', '/audit-logs?entityType=leave', { token: admin });
    assert.deepEqual(audit.body.slice(0, 2).map((l: any) => l.action), ['leave.cancelled', 'leave.approved']);
  });

  it('licencia médica en PDF: se autorrellena, el diagnóstico no se lee y el supervisor fuera de alcance no la aprueba', async () => {
    const start = plus(-2);
    const pdf = buildSimplePdf([
      { text: 'COMPROBANTE LICENCIA MEDICA ELECTRONICA', x: 60, y: 780, size: 14, bold: true },
      { text: 'Folio: 3-45678912', x: 60, y: 740, size: 11 },
      { text: `Fecha de emision: ${fmt(start)}`, x: 60, y: 720, size: 11 },
      { text: 'Diagnostico: J11 Influenza', x: 60, y: 700, size: 11 },
      { text: `Fecha inicio reposo: ${fmt(start)}`, x: 60, y: 680, size: 11 },
      { text: 'N de dias: 5', x: 60, y: 660, size: 11 },
    ]);
    const key = await uploadDoc(w2, pdf, 'application/pdf', 'licencia.pdf');
    // Otro usuario no puede leer el archivo ajeno.
    assert.equal((await api('POST', '/leave-requests/extract', { token: w1, body: { fileKey: key } })).body.code, 'leave_invalid_file');
    const ex = await api('POST', '/leave-requests/extract', { token: w2, body: { fileKey: key } });
    assert.equal(ex.status, 200, JSON.stringify(ex.body));
    assert.deepEqual([ex.body.status, ex.body.startsOn, ex.body.days, ex.body.endsOn, ex.body.folio], ['EXTRACTED', start, 5, plus(2), '3-45678912']);
    assert.ok(!JSON.stringify(ex.body).includes('J11'));

    // Sin archivo no hay licencia.
    assert.equal((await api('POST', '/leave-requests', { token: w2, body: { kind: 'MEDICAL_LEAVE', startsOn: start, endsOn: plus(2) } })).body.code, 'leave_file_required');
    const created = await api('POST', '/leave-requests', { token: w2, body: { kind: 'MEDICAL_LEAVE', startsOn: start, endsOn: plus(2), fileKey: key } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual([created.body.folio, created.body.manuallyEdited, created.body.extraction.status], ['3-45678912', false, 'EXTRACTED']);
    // El mismo archivo no sirve dos veces.
    assert.equal((await api('POST', '/leave-requests', { token: w2, body: { kind: 'MEDICAL_LEAVE', startsOn: plus(10), endsOn: plus(12), fileKey: key } })).status, 409);

    // El conductor 2 no es del supervisor: no la ve ni la aprueba. El gerente sí.
    assert.equal((await api('GET', `/leave-requests/${created.body.id}`, { token: sup })).status, 404);
    assert.equal((await api('POST', `/leave-requests/${created.body.id}/approve`, { token: sup, body: {} })).status, 404);
    assert.equal((await api('POST', `/leave-requests/${created.body.id}/reject`, { token: admin, body: { reason: 'no' } })).status, 422, 'el motivo es obligatorio');
    const ok = await api('POST', `/leave-requests/${created.body.id}/approve`, { token: admin, body: {} });
    assert.equal(ok.body.status, 'APPROVED');
    // El supervisor puede abrir el archivo de sus conductores; el conductor 1 no ve el de otro.
    assert.equal((await api('GET', `/uploads/${encodeURIComponent(key)}/url`, { token: w1 })).status, 404);
  });

  it('licencia en foto: se rellena a mano y se marca si se cambian las fechas leídas', async () => {
    // Foto del papel: se acepta (≥ 1600×1000) y no se autorrellena.
    const big = await (await import('sharp')).default({ create: { width: 1700, height: 1100, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
    const key = await uploadDoc(w1, big, 'image/jpeg', 'licencia.jpg');
    const ex = await api('POST', '/leave-requests/extract', { token: w1, body: { fileKey: key } });
    assert.deepEqual([ex.body.status, ex.body.warnings], ['MANUAL', ['image']]);
    const created = await api('POST', '/leave-requests', { token: w1, body: { kind: 'MEDICAL_LEAVE', startsOn: plus(-1), endsOn: plus(3), fileKey: key, folio: '99887766' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual([created.body.fileMimeType, created.body.extraction, created.body.folio], ['image/jpeg', { status: 'MANUAL', warnings: ['image'] }, '99887766']);
    // El supervisor la rechaza con motivo; el conductor lo ve.
    const no = await api('POST', `/leave-requests/${created.body.id}/reject`, { token: sup, body: { reason: 'La foto no se lee, súbela de nuevo' } });
    assert.equal(no.body.status, 'REJECTED');
    const mine = (await api('GET', '/leave-requests', { token: w1 })).body.find((l: any) => l.id === created.body.id);
    assert.equal(mine.reviewNote, 'La foto no se lee, súbela de nuevo');
  });

  it('el supervisor pide sus vacaciones y solo el gerente las aprueba, designando un reemplazante', async () => {
    const req = await api('POST', '/leave-requests', { token: sup, body: { kind: 'VACATION', startsOn: plus(20), endsOn: plus(34) } });
    assert.equal(req.status, 201, JSON.stringify(req.body));
    // No se la aprueba él mismo, ni aparece en su bandeja.
    assert.equal((await api('POST', `/leave-requests/${req.body.id}/approve`, { token: sup, body: {} })).status, 403);
    assert.ok(!(await api('GET', '/leave-requests?toReview=true', { token: sup })).body.some((l: any) => l.id === req.body.id));
    assert.ok((await api('GET', '/leave-requests?mine=true', { token: sup })).body.some((l: any) => l.id === req.body.id));

    // Reemplazante: otro supervisor activo.
    const email = `reemplazo-lic-${randomUUID().slice(0, 8)}@transportes-andinos.example`;
    const other = await api('POST', '/users', { token: admin, body: { role: 'SUBADMIN', email, firstName: 'Rosa', lastName: 'Reemplazo', vehicleScope: [], driverScope: [] } });
    assert.equal(other.status, 201, JSON.stringify(other.body));
    // El reemplazante solo se puede designar para la ausencia de un supervisor y lo hace el gerente.
    const ok = await api('POST', `/leave-requests/${req.body.id}/approve`, { token: admin, body: { substituteId: other.body.id } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.substitution.substituteName, 'Rosa Reemplazo');
    const subs = (await api('GET', '/substitutions', { token: admin })).body;
    const s = subs.find((x: any) => x.id === ok.body.substitution.id);
    assert.deepEqual([s.absentId, s.startsOn, s.endsOn, s.status], [SEED_IDS.users.subadmin, plus(20), plus(34), 'SCHEDULED']);

    // Si el supervisor retira sus vacaciones antes de empezar, el reemplazo también se cancela.
    const withdrawn = await api('POST', `/leave-requests/${req.body.id}/cancel`, { token: sup });
    assert.equal(withdrawn.body.status, 'CANCELLED');
    const after = (await api('GET', '/substitutions', { token: admin })).body.find((x: any) => x.id === s.id);
    assert.equal(after.status, 'CANCELLED');
  });

  it('el supervisor registra la licencia de su conductor en su nombre y queda aprobada; el gerente no pide para sí', async () => {
    const img = await (await import('sharp')).default({ create: { width: 1600, height: 1000, channels: 3, background: '#eeeeee' } }).png().toBuffer();
    const key = await uploadDoc(sup, img, 'image/png', 'papel.png');
    const forOther = await api('POST', '/leave-requests', { token: sup, body: { kind: 'MEDICAL_LEAVE', userId: SEED_IDS.users.worker2, startsOn: plus(-5), endsOn: plus(1), fileKey: key } });
    assert.equal(forOther.status, 403, 'el conductor 2 no es de su alcance');
    const reg = await api('POST', '/leave-requests', { token: sup, body: { kind: 'MEDICAL_LEAVE', userId: SEED_IDS.users.worker1, startsOn: plus(-5), endsOn: plus(1), fileKey: key } });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    assert.deepEqual([reg.body.status, reg.body.onBehalf, !!reg.body.reviewedByName], ['APPROVED', true, true]);
    assert.equal((await api('POST', '/leave-requests', { token: admin, body: { kind: 'VACATION', startsOn: plus(5), endsOn: plus(6) } })).body.code, 'leave_not_allowed');
  });
});

describe('panel del dueño: instalación, staff, tickets, demos y cuenta', () => {
  let sa: string;
  /** Lee del log el enlace de invitación que se envió a `email` después de `from`. */
  async function inviteToken(from: number): Promise<string> {
    for (let i = 0; i < 50; i++) {
      const token = decodeURIComponent(/reset-password\?token=([^&\s]+)&invite=1/.exec(logs.slice(from))?.[1] ?? '');
      if (token) return token;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no se encontró el enlace de invitación en el log');
  }
  async function acceptLegal(token: string) {
    const docs = await api('GET', '/legal/documents/current');
    await api('POST', '/legal/acceptances', { token, body: { documents: docs.body, method: 'SIGNUP_CHECKBOX' } });
  }

  before(async () => {
    sa = (await login('superadmin@controlflota.example')).accessToken;
    // La suite de mensajería deja un SMTP activo: sin él los enlaces de invitación van al log.
    await api('PUT', '/platform/settings/smtp', { token: sa, body: { enabled: false, host: '127.0.0.1', port: 1, security: 'NONE', fromEmail: 'alertas@controlflota.example', fromName: 'Control Flota' } });
  });

  it('primera instalación: con un administrador ya creado el asistente queda cerrado', async () => {
    const status = await api('GET', '/setup/status');
    assert.equal(status.status, 200);
    assert.equal(status.body.needsSetup, false);
    assert.ok(status.body.branding.name);
    const run = await api('POST', '/setup', { body: { platformName: 'Mi Flota', firstName: 'X', lastName: 'Y', email: `x-${randomUUID().slice(0, 6)}@x.example`, password: 'ClaveSegura123' } });
    assert.equal(run.status, 409);
    assert.equal(run.body.code, 'setup_done');
  });

  it('primera instalación: sin administradores crea el dueño, abre su sesión y fija la marca', async () => {
    // Simula una base nueva quitando temporalmente el rol a los SUPERADMIN existentes.
    const owners = await prisma.user.findMany({ where: { role: 'SUPERADMIN' }, select: { id: true } });
    const ids = owners.map((o) => o.id);
    await prisma.$executeRaw`UPDATE users SET role = 'STAFF' WHERE id = ANY(${ids}::uuid[])`;
    try {
      assert.equal((await api('GET', '/setup/status')).body.needsSetup, true);
      const email = `dueno-${randomUUID().slice(0, 6)}@flota.example`;
      const weak = await api('POST', '/setup', { body: { platformName: 'Flota Sur', firstName: 'Luis', lastName: 'Dueño', email, password: 'corta' } });
      assert.equal(weak.status, 422);
      const run = await api('POST', '/setup', { body: { platformName: 'Flota Sur', firstName: 'Luis', lastName: 'Dueño', email, password: 'ClaveSegura123' } });
      assert.equal(run.status, 201, JSON.stringify(run.body));
      assert.equal(run.body.user.role, 'SUPERADMIN');
      assert.ok(run.body.accessToken);
      assert.equal(run.body.platformPermissions.length, 6);
      assert.equal((await api('GET', '/setup/status')).body.branding.name, 'Flota Sur');
      // Ya hay dueño: no se puede volver a ejecutar.
      assert.equal((await api('POST', '/setup', { body: { platformName: 'Otra', firstName: 'A', lastName: 'B', email: `o-${email}`, password: 'ClaveSegura123' } })).status, 409);
      await prisma.user.delete({ where: { email } });
    } finally {
      await prisma.$executeRaw`UPDATE users SET role = 'SUPERADMIN', permissions = NULL WHERE id = ANY(${ids}::uuid[])`;
      await prisma.platformSetting.deleteMany({ where: { key: 'branding' } });
    }
  });

  it('el dueño crea staff con privilegios; el staff solo entra a lo otorgado y puede ser ascendido a admin', async () => {
    const email = `staff-${randomUUID().slice(0, 6)}@cf.example`;
    const from = logs.length;
    const created = await api('POST', '/platform/staff', { token: sa, body: { email, firstName: 'Paula', lastName: 'Soporte', permissions: ['tickets.answer'] } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.role, 'STAFF');
    assert.equal(created.body.tenantId, null);
    const token = await inviteToken(from);
    assert.equal((await api('POST', '/auth/password/reset', { body: { token, password: 'ClaveStaff123' } })).status, 204);
    let staff = (await login(email, 'ClaveStaff123')).accessToken;
    await acceptLegal(staff);
    const me = await api('GET', '/auth/me', { token: staff });
    assert.deepEqual(me.body.platformPermissions, ['tickets.answer']);
    // Sin tenants.view no ve empresas; sin ser admin no gestiona staff ni el SMTP.
    assert.equal((await api('GET', '/platform/tenants', { token: staff })).status, 403);
    assert.equal((await api('GET', '/platform/staff', { token: staff })).status, 403);
    assert.equal((await api('GET', '/platform/settings/smtp', { token: staff })).status, 403);
    assert.equal((await api('GET', '/support/agents', { token: staff })).status, 200);

    // Se le otorga ver empresas y activar usuarios.
    const id = created.body.id;
    const upd = await api('PATCH', `/platform/staff/${id}`, { token: sa, body: { permissions: ['tickets.answer', 'tenants.view', 'users.activate'] } });
    assert.equal(upd.status, 200);
    const tenants = await api('GET', '/platform/tenants', { token: staff });
    assert.equal(tenants.status, 200);
    assert.equal((await api('POST', `/platform/tenants/${SEED_IDS.tenant}/status`, { token: staff, body: { status: 'SUSPENDED' } })).status, 403);
    const users = await api('GET', `/platform/tenants/${SEED_IDS.tenant}/users`, { token: staff });
    assert.equal(users.status, 200);
    const worker2 = users.body.find((u: any) => u.id === SEED_IDS.users.worker2);
    assert.ok(worker2);
    const off = await api('PATCH', `/platform/tenants/${SEED_IDS.tenant}/users/${worker2.id}`, { token: staff, body: { isActive: false } });
    assert.equal(off.status, 200);
    assert.equal(off.body.isActive, false);
    assert.equal((await api('PATCH', `/platform/tenants/${SEED_IDS.tenant}/users/${worker2.id}`, { token: staff, body: { isActive: true } })).body.isActive, true);

    // Ascenso a administrador: cierra su sesión y al volver tiene todo.
    const promoted = await api('PATCH', `/platform/staff/${id}`, { token: sa, body: { role: 'SUPERADMIN' } });
    assert.equal(promoted.body.role, 'SUPERADMIN');
    assert.equal(promoted.body.permissions.length, 6);
    staff = (await login(email, 'ClaveStaff123')).accessToken;
    assert.equal((await api('GET', '/platform/staff', { token: staff })).status, 200);
    // No se puede dejar la plataforma sin administradores ni quitarse el rol a uno mismo.
    assert.equal((await api('PATCH', `/platform/staff/${id}`, { token: staff, body: { role: 'STAFF' } })).body.code, 'cannot_change_self');
    const back = await api('PATCH', `/platform/staff/${id}`, { token: sa, body: { role: 'STAFF', isActive: false } });
    assert.equal(back.status, 200);
    assert.equal(back.body.isActive, false);
  });

  it('tickets: el supervisor pregunta, soporte responde con nota interna oculta y el gerente ve los de su empresa; el conductor no usa tickets', async () => {
    const driver = (await login('conductor1@transportes-andinos.example')).accessToken;
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const sub = (await login('supervisor@transportes-andinos.example')).accessToken;
    // Los conductores no tienen soporte por tickets.
    assert.equal((await api('POST', '/support/tickets', { token: driver, body: { subject: 'Ayuda con la app', category: 'PROBLEM', body: 'No puedo subir la foto.' } })).status, 403);
    assert.equal((await api('GET', '/support/tickets', { token: driver })).status, 403);

    const opened = await api('POST', '/support/tickets', { token: sub, body: { subject: 'No puedo subir la foto del odómetro', category: 'PROBLEM', body: 'Me da error al subir la foto.' } });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    assert.equal(opened.body.status, 'OPEN');
    assert.ok(opened.body.number > 0);
    const id = opened.body.id;

    // El gerente ve los de su empresa; el supervisor no ve los ajenos.
    assert.ok((await api('GET', '/support/tickets', { token: admin })).body.items.some((t: any) => t.id === id));
    const adminTicket = await api('POST', '/support/tickets', { token: admin, body: { subject: 'Consulta de facturación', category: 'BILLING', body: '¿Cuándo vence la factura?' } });
    assert.equal(adminTicket.status, 201);
    assert.equal((await api('GET', `/support/tickets/${adminTicket.body.id}`, { token: sub })).status, 404);
    assert.equal((await api('GET', `/support/tickets/${id}`, { token: driver })).status, 403);

    const note = await api('POST', `/support/tickets/${id}/messages`, { token: sa, body: { body: 'Revisar compresión en Android', internal: true } });
    assert.equal(note.status, 201);
    assert.equal(note.body.status, 'OPEN');
    const answer = await api('POST', `/support/tickets/${id}/messages`, { token: sa, body: { body: 'Prueba con la última versión, por favor.' } });
    assert.equal(answer.body.status, 'WAITING_CUSTOMER');
    assert.ok(answer.body.assignedTo, 'quien responde se queda con el ticket');

    const seen = await api('GET', `/support/tickets/${id}`, { token: sub });
    assert.equal(seen.body.messages.length, 2, 'el cliente no ve la nota interna');
    assert.ok(seen.body.messages.every((m: any) => !m.internal));
    assert.equal((await api('POST', `/support/tickets/${id}/messages`, { token: sub, body: { body: 'x', internal: true } })).status, 403);
    // El cliente responde → vuelve a la cola; puede cerrarlo, pero no reasignarlo.
    assert.equal((await api('POST', `/support/tickets/${id}/messages`, { token: sub, body: { body: 'Ya funciona, gracias' } })).body.status, 'OPEN');
    assert.equal((await api('PATCH', `/support/tickets/${id}`, { token: sub, body: { priority: 'URGENT' } })).status, 403);
    const closed = await api('PATCH', `/support/tickets/${id}`, { token: sub, body: { status: 'RESOLVED' } });
    assert.equal(closed.body.status, 'RESOLVED');
    assert.ok(closed.body.closedAt);
    const list = await api('GET', '/support/tickets?status=RESOLVED', { token: sa });
    assert.ok(list.body.items.some((t: any) => t.id === id));
    assert.ok(list.body.counts.RESOLVED >= 1);
  });

  it('crear cliente como demo con días, avisos 7/3/1 y vencimiento; editar la empresa como al crearla', async () => {
    const email = `demo-${randomUUID().slice(0, 6)}@demo.example`;
    const created = await api('POST', '/platform/tenants', {
      token: sa,
      body: {
        name: 'Demo Transportes', countryCode: 'CL', plan: 'professional', kind: 'DEMO', demoDays: 10, defaultLocale: 'es', timezone: 'America/Santiago',
        distanceUnit: 'KM', volumeUnit: 'LITERS', vehicleIdentifierLabel: 'Patente', adminEmail: email, adminFirstName: 'Demo', adminLastName: 'Cliente', adminPhone: '+56911112222',
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.status, 'TRIAL');
    assert.equal(created.body.demoDaysLeft, 10);
    assert.equal(created.body.admin.email, email);
    assert.equal(created.body.admin.phone, '+56911112222');
    // Sin días no hay demo.
    const noDays = await api('POST', '/platform/tenants', { token: sa, body: { ...created.body, kind: 'DEMO', adminEmail: `x${email}`, adminFirstName: 'a', adminLastName: 'b' } });
    assert.equal(noDays.status, 422);
    const id = created.body.id;

    const metrics = await api('GET', '/platform/metrics', { token: sa });
    assert.ok(metrics.body.demos.some((d: any) => d.id === id && d.daysLeft === 10));

    // Editar con los mismos campos que al crear.
    const edited = await api('PATCH', `/platform/tenants/${id}`, { token: sa, body: { name: 'Demo Transportes SpA', legalName: 'Demo Transportes SpA', taxId: '77.777.777-7', timezone: 'America/Lima', vehicleIdentifierLabel: 'Placa', countryCode: 'pe', maxUsers: 30 } });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.timezone, 'America/Lima');
    assert.equal(edited.body.countryCode, 'PE');
    assert.equal(edited.body.vehicleIdentifierLabel, 'Placa');
    assert.equal(edited.body.status, 'TRIAL');

    // Avisos: el proceso diario avisa una sola vez por umbral y suspende al vencer.
    const { DemoNoticeService } = await import('../src/platform/demo-notice.service');
    const sent: MailMessage[] = [];
    const mail = { send: async (m: MailMessage) => void sent.push(m) } as unknown as MailService;
    const svc = new DemoNoticeService(prisma as unknown as PrismaService, mail);
    await prisma.tenant.update({ where: { id }, data: { trialEndsAt: new Date(Date.now() + 2.5 * 86_400_000) } });
    await svc.sweep();
    const mine = sent.filter((m) => m.template === 'demo_notice');
    assert.ok(mine.some((m) => m.to === email && /3 días/.test(m.subject)), JSON.stringify(mine.map((m) => m.subject)));
    assert.ok(mine.some((m) => m.to === 'superadmin@controlflota.example'), 'el dueño también recibe el aviso');
    const before = sent.length;
    await svc.sweep();
    assert.equal(sent.filter((m) => m.to === email).length, sent.slice(0, before).filter((m) => m.to === email).length, 'no repite el aviso');

    // Vencida: no deja entrar y el proceso la suspende.
    await prisma.tenant.update({ where: { id }, data: { trialEndsAt: new Date(Date.now() - 60_000) } });
    await svc.sweep();
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id } });
    assert.equal(t.status, 'SUSPENDED');
    assert.equal(t.suspendedReason, 'Demo vencida');

    // Pasa a plan pagado: se reactiva y deja de ser demo; luego se le da otra demo de 5 días.
    assert.equal((await api('POST', `/platform/tenants/${id}/status`, { token: sa, body: { status: 'ACTIVE' } })).status, 200);
    const plan = await api('PATCH', `/platform/tenants/${id}`, { token: sa, body: { kind: 'PLAN', plan: 'standard' } });
    assert.equal(plan.body.status, 'ACTIVE');
    assert.equal(plan.body.demoDaysLeft, null);
    const again = await api('PATCH', `/platform/tenants/${id}`, { token: sa, body: { kind: 'DEMO', demoDays: 5 } });
    assert.equal(again.body.status, 'TRIAL');
    assert.equal(again.body.demoDaysLeft, 5);
  });

  it('cuenta propia: todos cambian teléfono y contraseña; el correo solo el gerente y el dueño', async () => {
    const driver = await login('conductor2@transportes-andinos.example');
    const phone = await api('PATCH', '/auth/me', { token: driver.accessToken, body: { phone: '+56 9 8765 4321' } });
    assert.equal(phone.status, 200, JSON.stringify(phone.body));
    assert.equal(phone.body.user.phone, '+56 9 8765 4321');
    const mail = await api('PATCH', '/auth/me', { token: driver.accessToken, body: { email: 'nuevo@conductor.example', currentPassword: PASSWORD } });
    assert.equal(mail.status, 403);
    assert.equal(mail.body.code, 'email_change_not_allowed');

    // El supervisor no cambia su propio correo (ni por Mi cuenta ni por Usuarios): solo el gerente.
    const supLogin = await login('supervisor@transportes-andinos.example');
    const sub = supLogin.accessToken;
    const supId = supLogin.user.id as string;
    const ownMail = await api('PATCH', '/auth/me', { token: sub, body: { email: 'yo@supervisor.example', currentPassword: PASSWORD } });
    assert.equal(ownMail.status, 403);
    assert.equal(ownMail.body.code, 'email_change_not_allowed');
    const ownViaUsers = await api('PATCH', `/users/${supId}`, { token: sub, body: { email: 'yo@supervisor.example' } });
    assert.ok([403, 404].includes(ownViaUsers.status), `status ${ownViaUsers.status}`);
    const supStill = await prisma.user.findUniqueOrThrow({ where: { id: supId } });
    assert.equal(supStill.email, 'supervisor@transportes-andinos.example');

    // El supervisor sí cambia el correo de un conductor de su alcance (con permiso de editar usuarios),
    // pero no el de uno fuera de su alcance. Queda en la auditoría.
    const adminTok = (await login('admin@transportes-andinos.example')).accessToken;
    const grant = await api('PATCH', `/users/${supId}`, { token: adminTok, body: { driverScope: [SEED_IDS.users.worker2], permissions: ['users.write'] } });
    assert.equal(grant.status, 200, JSON.stringify(grant.body));
    const outOfScope = await api('PATCH', `/users/${SEED_IDS.users.worker1}`, { token: sub, body: { email: 'fuera@conductor.example' } });
    assert.equal(outOfScope.status, 404);
    const subMail = await api('PATCH', `/users/${SEED_IDS.users.worker2}`, { token: sub, body: { email: 'Otro@Conductor.example' } });
    assert.equal(subMail.status, 200, JSON.stringify(subMail.body));
    assert.equal(subMail.body.email, 'otro@conductor.example');
    const logged = await prisma.auditLog.findFirst({ where: { action: 'user.email_changed', entityId: SEED_IDS.users.worker2, actorId: supId }, orderBy: { createdAt: 'desc' } });
    assert.ok(logged, 'falta el registro de auditoría');
    // El correo de otro usuario no se puede repetir.
    const dup = await api('PATCH', `/users/${SEED_IDS.users.worker2}`, { token: sub, body: { email: 'admin@transportes-andinos.example' } });
    assert.equal(dup.status, 409);

    await api('PATCH', `/users/${supId}`, { token: adminTok, body: { driverScope: null, permissions: null } });

    // El gerente cambia el correo del supervisor y el de los conductores.
    const supByAdmin = await api('PATCH', `/users/${supId}`, { token: adminTok, body: { email: 'supervisor2@transportes-andinos.example' } });
    assert.equal(supByAdmin.status, 200, JSON.stringify(supByAdmin.body));
    assert.equal(supByAdmin.body.email, 'supervisor2@transportes-andinos.example');
    const drvByAdmin = await api('PATCH', `/users/${SEED_IDS.users.worker2}`, { token: adminTok, body: { email: 'conductor2@transportes-andinos.example' } });
    assert.equal(drvByAdmin.status, 200, JSON.stringify(drvByAdmin.body));
    await prisma.user.update({ where: { id: supId }, data: { email: 'supervisor@transportes-andinos.example' } });

    // El gerente cambia su propio correo confirmando su contraseña.
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const wrong = await api('PATCH', '/auth/me', { token: admin, body: { email: 'gerente@transportes-andinos.example', currentPassword: 'mala' } });
    assert.equal(wrong.status, 401);
    const ok = await api('PATCH', '/auth/me', { token: admin, body: { email: 'gerente@transportes-andinos.example', currentPassword: PASSWORD } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.user.email, 'gerente@transportes-andinos.example');
    await prisma.user.update({ where: { id: SEED_IDS.users.admin }, data: { email: 'admin@transportes-andinos.example' } });

    // Contraseña propia (todos los roles).
    const changed = await api('POST', '/auth/password/change', { token: driver.accessToken, body: { currentPassword: PASSWORD, newPassword: 'ConductorNueva1' } });
    assert.equal(changed.status, 204);
    await login('conductor2@transportes-andinos.example', 'ConductorNueva1');
    await prisma.user.update({ where: { id: SEED_IDS.users.worker2 }, data: { passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  });
});

describe('funciones Pro: el plan las trae y el dueño las activa o desactiva por empresa', () => {
  it('Plan Pro trae todas; el dueño apaga o prende cada una y la API lo respeta', async () => {
    const sa = (await login('superadmin@controlflota.example')).accessToken;
    const admin = (await login('admin@transportes-andinos.example')).accessToken;
    const features = async () => (await api('GET', '/auth/me', { token: admin })).body.tenant.features as string[];
    const patch = (body: object) => api('PATCH', `/platform/tenants/${SEED_IDS.tenant}`, { token: sa, body });
    try {
      assert.deepEqual((await features()).sort(), ['checklists', 'documents', 'driver_scoring', 'expenses', 'gps', 'maintenance', 'powerbi']);

      // Pro sin GPS: lo demás sigue.
      const off = await patch({ features: { gps: false } });
      assert.equal(off.status, 200, JSON.stringify(off.body));
      assert.deepEqual(off.body.featureOverrides, { gps: false });
      assert.ok(!off.body.features.includes('gps'));
      const gps = await api('GET', '/integrations/gps', { token: admin });
      assert.equal(gps.status, 403);
      assert.equal(gps.body.code, 'feature_not_in_plan');
      assert.equal((await api('GET', '/expenses', { token: admin })).status, 200);

      // Plan Básico: sin funciones Pro, salvo la que el dueño le activa aparte.
      const basic = await patch({ plan: 'standard', features: { expenses: true, gps: false, powerbi: false, driver_scoring: false } });
      assert.equal(basic.status, 200, JSON.stringify(basic.body));
      assert.deepEqual(basic.body.featureOverrides, { expenses: true });
      assert.deepEqual(await features(), ['expenses', 'checklists', 'maintenance', 'documents']);
      assert.equal((await api('GET', '/expenses', { token: admin })).status, 200);
      assert.equal((await api('GET', '/erut', { token: admin })).status, 200);
      assert.equal((await api('GET', '/integrations/gps', { token: admin })).status, 403);
      assert.equal((await api('GET', '/tenant/reporting', { token: admin })).body.enabled, false);
      assert.equal((await api('GET', '/driver-scoring', { token: admin })).body.enabled, false);

      // Sin la rendición: también se cierra el e-RUT.
      await patch({ features: { expenses: false } });
      assert.equal((await api('GET', '/expenses', { token: admin })).status, 403);
      assert.equal((await api('GET', '/erut', { token: admin })).status, 403);

      // El gerente de la empresa no puede tocar el endpoint del dueño.
      assert.equal((await api('PATCH', `/platform/tenants/${SEED_IDS.tenant}`, { token: admin, body: { features: { gps: true } } })).status, 403);
    } finally {
      const back = await patch({ plan: 'professional', features: {} });
      assert.equal(back.status, 200, JSON.stringify(back.body));
      assert.deepEqual(back.body.featureOverrides, {});
    }
  });
});

describe('historial de mantenciones: taller, vuelta y cambios autorizados por el gerente', () => {
  const run = String(Date.now()).slice(-6);
  let adm: string;
  let sub: string;
  let vehicleId: string;
  let otherVehicleId: string;
  let saved: { permissions: Prisma.JsonValue; vehicleScope: Prisma.JsonValue; groupScope: Prisma.JsonValue; driverScope: Prisma.JsonValue };
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const daysAgo = (n: number) => new Date(Date.parse(`${today()}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

  before(async () => {
    adm = (await login('admin@transportes-andinos.example')).accessToken;
    const mk = (identifier: string) =>
      prisma.vehicle.create({ data: { tenantId: SEED_IDS.tenant, identifier, brand: 'Toyota', model: 'Hilux', year: 2022, type: 'PICKUP', currentOdometerKm: 50_000 } });
    vehicleId = (await mk(`MT${run}`)).id;
    otherVehicleId = (await mk(`MX${run}`)).id;
    const u = await prisma.user.findUniqueOrThrow({ where: { id: SEED_IDS.users.subadmin }, select: { permissions: true, vehicleScope: true, groupScope: true, driverScope: true } });
    saved = u;
    // Supervisor con permiso de editar vehículos, acotado a uno solo.
    await prisma.user.update({ where: { id: SEED_IDS.users.subadmin }, data: { permissions: ['vehicles.write', 'dashboard.view'], vehicleScope: [vehicleId], groupScope: Prisma.DbNull } });
    sub = (await login('supervisor@transportes-andinos.example')).accessToken;
  });

  after(async () => {
    await prisma.user.update({
      where: { id: SEED_IDS.users.subadmin },
      data: {
        permissions: saved.permissions ?? Prisma.DbNull,
        vehicleScope: saved.vehicleScope ?? Prisma.DbNull,
        groupScope: saved.groupScope ?? Prisma.DbNull,
        driverScope: saved.driverScope ?? Prisma.DbNull,
      },
    });
  });

  it('enviar a taller deja el vehículo en taller y al volver se registra qué se le hizo', async () => {
    const sent = await api('POST', '/maintenances', { token: sub, body: { vehicleId, sentOn: daysAgo(2), reason: 'Ruido en frenos', kind: 'CORRECTIVE' } });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.status, 'IN_WORKSHOP');
    assert.equal(sent.body.days, 3);
    assert.equal((await api('GET', `/vehicles/${vehicleId}`, { token: adm })).body.status, 'IN_MAINTENANCE');
    // Una sola pasada abierta por vehículo.
    const again = await api('POST', '/maintenances', { token: adm, body: { vehicleId, sentOn: today() } });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'maintenance_already_open');
    // No se habilita "a mano" sin registrar la vuelta.
    const manual = await api('PATCH', `/vehicles/${vehicleId}`, { token: adm, body: { status: 'OPERATIONAL' } });
    assert.equal(manual.status, 409);
    assert.equal(manual.body.code, 'maintenance_open');
    // Fuera de su alcance no ve ni registra.
    assert.equal((await api('POST', '/maintenances', { token: sub, body: { vehicleId: otherVehicleId, sentOn: today() } })).status, 404);

    const noDesc = await api('POST', `/maintenances/${sent.body.id}/complete`, { token: sub, body: { returnedOn: today(), description: '' } });
    assert.equal(noDesc.status, 422);
    const before = await api('POST', `/maintenances/${sent.body.id}/complete`, { token: sub, body: { returnedOn: daysAgo(5), description: 'Cambio de pastillas' } });
    assert.equal(before.body.code, 'returned_before_sent');

    const photo = await upload(sub);
    const doc = await upload(sub);
    const done = await api('POST', `/maintenances/${sent.body.id}/complete`, {
      token: sub,
      body: { returnedOn: today(), description: 'Cambio de pastillas y discos delanteros', workshop: 'Taller Los Andes', cost: 185_000, odometerKm: 51_200, fileKeys: [photo, doc] },
    });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.status, 'COMPLETED');
    assert.equal(done.body.files.length, 2);
    assert.equal(done.body.cost, 185000);
    assert.equal(done.body.original.description, 'Cambio de pastillas y discos delanteros');
    const v = (await api('GET', `/vehicles/${vehicleId}`, { token: adm })).body;
    assert.equal(v.status, 'OPERATIONAL');
    assert.equal(v.currentOdometerKm, 51_200);
    // El mismo archivo no sirve para otra mantención.
    const reuse = await api('POST', '/maintenances', { token: adm, body: { vehicleId, sentOn: daysAgo(40), returnedOn: daysAgo(39), description: 'x x x', fileKeys: [photo] } });
    assert.equal(reuse.status, 422);
  });

  it('una mantención pasada se registra completa y el historial junta todo lo del vehículo', async () => {
    const past = await api('POST', '/maintenances', { token: adm, body: { vehicleId, sentOn: daysAgo(90), returnedOn: daysAgo(88), description: 'Mantención 40.000 km', cost: 210_000, workshop: 'Concesionario' } });
    assert.equal(past.status, 201, JSON.stringify(past.body));
    assert.equal(past.body.status, 'COMPLETED');
    const future = await api('POST', '/maintenances', { token: adm, body: { vehicleId, sentOn: today(), returnedOn: '2999-01-01', description: 'xxx' } });
    assert.equal(future.body.code, 'date_in_future');

    const h = await api('GET', `/vehicles/${vehicleId}/history`, { token: sub });
    assert.equal(h.status, 200, JSON.stringify(h.body));
    assert.equal(h.body.summary.maintenances, 2);
    assert.equal(h.body.summary.totalCost, 395_000);
    const types = h.body.events.map((e: any) => e.type);
    assert.deepEqual(types.filter((t: string) => t === 'MAINTENANCE').length, 2);
    // Más reciente primero.
    assert.equal(h.body.events[0].maintenance.description, 'Cambio de pastillas y discos delanteros');
    assert.equal((await api('GET', `/vehicles/${otherVehicleId}/history`, { token: sub })).status, 404);
    assert.equal((await api('GET', `/vehicles/${otherVehicleId}/history`, { token: adm })).status, 200);
    const list = await api('GET', `/maintenances?vehicleId=${vehicleId}`, { token: sub });
    assert.equal(list.body.length, 2);
  });

  it('modificar una completada: el supervisor pide con motivo y solo el gerente autoriza; queda la versión original', async () => {
    const [m] = (await api('GET', `/maintenances?vehicleId=${vehicleId}&status=COMPLETED`, { token: sub })).body.filter((x: any) => x.workshop === 'Taller Los Andes');
    const noReason = await api('POST', `/maintenances/${m.id}/changes`, { token: sub, body: { reason: '', changes: { cost: 190_000 } } });
    assert.equal(noReason.status, 422);
    const nothing = await api('POST', `/maintenances/${m.id}/changes`, { token: sub, body: { reason: 'Sin cambios reales', changes: { cost: 185_000 } } });
    assert.equal(nothing.body.code, 'no_changes');

    const extra = await upload(sub);
    const req = await api('POST', `/maintenances/${m.id}/changes`, { token: sub, body: { reason: 'La factura final salió más cara', changes: { cost: 199_990 }, addFileKeys: [extra] } });
    assert.equal(req.status, 200, JSON.stringify(req.body));
    assert.equal(req.body.cost, 185000, 'no cambia hasta que el gerente apruebe');
    assert.equal(req.body.pendingChange.status, 'PENDING');
    assert.deepEqual(req.body.pendingChange.previous, { cost: 185000 });
    assert.deepEqual(req.body.pendingChange.next, { cost: 199990 });
    const second = await api('POST', `/maintenances/${m.id}/changes`, { token: sub, body: { reason: 'Otro cambio más', changes: { workshop: 'Otro' } } });
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'change_already_pending');
    // El supervisor no aprueba.
    assert.equal((await api('POST', `/maintenances/${m.id}/changes/${req.body.pendingChange.id}/approve`, { token: sub, body: {} })).status, 403);

    const pending = await api('GET', '/maintenances?pendingChanges=true', { token: adm });
    assert.ok(pending.body.some((x: any) => x.id === m.id && x.canReview));
    const ok = await api('POST', `/maintenances/${m.id}/changes/${req.body.pendingChange.id}/approve`, { token: adm, body: { note: 'Revisada la factura' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.cost, 199990);
    assert.equal(ok.body.version, 2);
    assert.equal(ok.body.edited, true);
    assert.equal(ok.body.files.length, 3);
    assert.equal(ok.body.files.filter((f: any) => f.addedLater).length, 1);
    assert.equal(ok.body.original.cost, 185000, 'la versión original se conserva');
    assert.equal(ok.body.pendingChange, null);

    // El gerente modifica directo, también con motivo; rechazar exige nota.
    const direct = await api('POST', `/maintenances/${m.id}/changes`, { token: adm, body: { reason: 'El taller corrigió la fecha', changes: { returnedOn: daysAgo(1) } } });
    assert.equal(direct.status, 200, JSON.stringify(direct.body));
    assert.equal(direct.body.returnedOn, daysAgo(1));
    assert.equal(direct.body.changes.length, 2);
    assert.ok(direct.body.changes.every((c: any) => c.status === 'APPROVED'));

    const req2 = await api('POST', `/maintenances/${m.id}/changes`, { token: sub, body: { reason: 'Corregir el taller', changes: { workshop: 'Taller Andes Ltda.' } } });
    const noNote = await api('POST', `/maintenances/${m.id}/changes/${req2.body.pendingChange.id}/reject`, { token: adm, body: { note: '' } });
    assert.equal(noNote.status, 422);
    const rejected = await api('POST', `/maintenances/${m.id}/changes/${req2.body.pendingChange.id}/reject`, { token: adm, body: { note: 'El nombre estaba bien' } });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.workshop, 'Taller Los Andes');
    assert.equal(rejected.body.changes.at(-1).status, 'REJECTED');

    // Todo queda en auditoría con antes, después, quién y motivo.
    const audit = await api('GET', `/audit-logs?entityType=maintenance&entityId=${m.id}`, { token: adm });
    const actions = audit.body.map((a: any) => a.action);
    for (const a of ['maintenance.sent_to_workshop', 'maintenance.completed', 'maintenance.change_requested', 'maintenance.changed', 'maintenance.change_rejected']) assert.ok(actions.includes(a), a);
    const changed = audit.body.find((a: any) => a.action === 'maintenance.changed' && a.data.next.cost);
    assert.deepEqual([changed.data.previous.cost, changed.data.next.cost, changed.data.reason], [185000, 199990, 'La factura final salió más cara']);
  });

  it('enviado por error: se anula y el vehículo vuelve a operar', async () => {
    const sent = await api('POST', '/maintenances', { token: adm, body: { vehicleId: otherVehicleId, sentOn: today() } });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const c = await api('POST', `/maintenances/${sent.body.id}/cancel`, { token: adm });
    assert.equal(c.body.status, 'CANCELLED');
    assert.equal((await api('GET', `/vehicles/${otherVehicleId}`, { token: adm })).body.status, 'OPERATIONAL');
    // Una anulada o abierta no se "modifica" por el flujo de cambios.
    assert.equal((await api('POST', `/maintenances/${sent.body.id}/changes`, { token: adm, body: { reason: 'Prueba de cambio', changes: { workshop: 'X' } } })).status, 409);
  });
});

describe('entrada desde Roadsafe GPS (Traccar) y módulos por empresa', () => {
  const sso = (sid?: string) => api('POST', '/auth/traccar', { headers: sid ? { Cookie: `JSESSIONID=${sid}` } : {} });
  const createdEmails = ['gerente@empresa-traccar.example'];
  after(async () => {
    const users = await prisma.user.findMany({ where: { email: { in: createdEmails } }, select: { tenantId: true } });
    const tenantIds = users.map((u) => u.tenantId!).filter(Boolean);
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    await prisma.checklistTemplateVersion.deleteMany({ where: { template: { tenantId: { in: tenantIds } } } });
    await prisma.checklistTemplate.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.updateMany({ where: { traccarUserId: { not: null } }, data: { traccarUserId: null } });
  });

  it('sin sesión de Traccar o con una inválida no entra', async () => {
    assert.equal((await sso()).body.code, 'traccar_session_invalid');
    const bad = await sso('node0inexistente01');
    assert.equal(bad.status, 401);
    assert.equal(bad.body.code, 'traccar_session_invalid');
  });

  it('un cliente sin módulos (particular) no entra a Operación', async () => {
    traccarSessions.node0particular01 = { id: 9001, name: 'María González', email: 'maria@particular.example', administrator: false, attributes: {} };
    const res = await sso('node0particular01');
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'traccar_no_modules');
  });

  it('nunca toma una cuenta existente solo porque coincide el correo', async () => {
    traccarSessions.node0impostor001 = { id: 9002, name: 'Impostor', email: 'admin@transportes-andinos.example', administrator: false, attributes: { 'modulo.checklists': true } };
    const res = await sso('node0impostor001');
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'traccar_link_conflict');
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: 'admin@transportes-andinos.example' } })).traccarUserId, null);
  });

  it('una empresa con módulos se crea sola y Traccar decide sus funciones', async () => {
    traccarSessions.node0empresa0001 = {
      id: 9003,
      name: 'Gerente Uno',
      email: 'Gerente@Empresa-Traccar.example',
      administrator: false,
      attributes: { 'modulo.empresa': 'Empresa Traccar Demo', 'modulo.checklists': true, 'modulo.gastos': 'true' },
    };
    const first = await sso('node0empresa0001');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.user.role, 'ADMIN');
    assert.equal(first.body.user.traccarLinked, true);
    assert.equal(first.body.tenant.name, 'Empresa Traccar Demo');
    assert.deepEqual(first.body.tenant.features, ['expenses', 'checklists']);
    assert.ok(first.body.accessToken);
    const token = first.body.accessToken as string;
    // Sin el módulo de mantenciones la API lo cierra; con checklists, las plantillas abren
    // (después de aceptar los términos, como cualquier cuenta nueva).
    assert.equal(first.body.pendingLegal.length > 0, true);
    assert.equal((await api('GET', '/maintenances', { token })).body?.code, 'feature_not_in_plan');
    assert.notEqual((await api('GET', '/checklist-templates', { token })).body?.code, 'feature_not_in_plan');

    // Segunda entrada: misma cuenta; el administrador de Traccar quitó gastos y agregó mantenciones.
    (traccarSessions.node0empresa0001 as { attributes: object }).attributes = { 'modulo.checklists': true, 'modulo.mantenciones': true };
    const again = await sso('node0empresa0001');
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.user.id, first.body.user.id);
    assert.deepEqual(again.body.tenant.features, ['checklists', 'maintenance']);
    assert.equal((await api('GET', '/expenses', { token: again.body.accessToken })).body?.code, 'feature_not_in_plan');
    assert.notEqual((await api('GET', '/maintenances', { token: again.body.accessToken })).body?.code, 'feature_not_in_plan');

    // Sin ningún módulo el gerente ya no entra.
    (traccarSessions.node0empresa0001 as { attributes: object }).attributes = {};
    assert.equal((await sso('node0empresa0001')).body.code, 'traccar_no_modules');
  });

  it('el administrador de Traccar entra solo a la cuenta que se le vincula', async () => {
    traccarSessions.node0admin000001 = { id: 1, name: 'Admin', email: 'admin@roadsafe.example', administrator: true, attributes: {} };
    assert.equal((await sso('node0admin000001')).body.code, 'traccar_no_modules');
    traccarSessions.node0admin000001 = { id: 1, name: 'Admin', email: 'admin@roadsafe.example', administrator: true, attributes: { 'modulo.cuenta': 'superadmin@controlflota.example' } };
    const res = await sso('node0admin000001');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.user.role, 'SUPERADMIN');
  });
});
