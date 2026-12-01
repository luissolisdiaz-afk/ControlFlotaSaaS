import { AlertOctagon, ArrowRight, CalendarClock, CalendarHeart, CheckCircle2, ClipboardCheck, Clock, Route, Truck, Wrench } from 'lucide-react';
import { lazy, Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAuth, useSession } from '@/auth/auth-context';
import { APPROVALS_ANCHOR, PendingApprovalsCard, usePendingApprovals } from '@/components/approvals/pending-approvals';
import { Kpi } from '@/components/domain/kpi';
import { SpendCard } from '@/components/expenses/spend-card';
import { Plate } from '@/components/domain/plate';
import { SeverityBadge, SubmissionStatusBadge } from '@/components/domain/status';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Callout } from '@/components/ui/callout';
import { PageHeader, Spinner } from '@/components/ui/misc';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { useErrorMessage } from '@/hooks/use-error-message';
import { useResource } from '@/hooks/use-resource';
import { api, SUBADMIN_PERMISSIONS } from '@/lib/api';
import { daysUntil, DEFAULT_REGIONAL, formatDate, formatDateTime, formatDistance, formatRelative, formatTime } from '@/lib/format';

const FleetMap = lazy(() => import('@/components/map/fleet-map'));

export function CompanyDashboardPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const errorMessage = useErrorMessage();
  const regional = session.tenant ?? DEFAULT_REGIONAL;
  const tz = session.tenant?.timezone;
  const lng = i18n.language;
  const kpis = useResource(() => api.getCompanyKpis(), []);
  const alerts = useResource(() => api.listAlerts({ status: ['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS'] }), []);
  const vehicles = useResource(() => api.listVehicles(), []);
  const submissions = useResource(() => api.listSubmissions({ limit: 8 }), []);
  const users = useResource(() => api.listUsers(), []);

  const plateOf = (id: string) => vehicles.data?.find((v) => v.id === id)?.identifier ?? '—';
  const nameOf = (id: string) => {
    const u = users.data?.find((x) => x.id === id);
    return u ? `${u.firstName} ${u.lastName}` : '—';
  };

  const { can } = useAuth();
  // El aviso de la barra lateral lleva a /company#por-aprobar: llevar la vista y el foco a la tarjeta.
  const { hash } = useLocation();
  const approvals = usePendingApprovals();
  const approvalsReady = !!approvals.data?.items.length && !!kpis.data;
  useEffect(() => {
    if (hash !== `#${APPROVALS_ANCHOR}` || !approvalsReady) return;
    // Después del foco que la estructura pone en <main> al cambiar de página.
    const id = requestAnimationFrame(() => {
      const el = document.getElementById(APPROVALS_ANCHOR);
      el?.scrollIntoView({ block: 'start' });
      el?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [hash, approvalsReady]);
  const isSupervisor = session.user.role === 'SUBADMIN';
  const k = kpis.data;

  // "Necesita atención": lo que alguien tiene que resolver hoy, de lo más grave a lo menos
  type Item = { key: string; tone: 'danger' | 'warn'; plate?: string; text: string; to?: string; action?: string };
  const attention: Item[] = [];
  if (k && alerts.data) {
    for (const a of alerts.data.filter((x) => x.blocksVehicle)) {
      attention.push({ key: a.id, tone: 'danger', plate: plateOf(a.vehicleId), text: t('attention.blocked', { title: a.failedItems?.[0]?.label ?? a.title }), to: '/company/alerts', action: t('attention.review') });
    }
    // Un aviso por vehículo (basta un checklist aunque tenga varios conductores); primero los
    // que se movieron sin checklist.
    const drivers = (p: (typeof k.pendingToday)[number]) =>
      new Intl.ListFormat(lng, { type: 'disjunction' }).format(p.drivers.map((d) => `${d.shiftLabel ? `${d.driverName} (${d.shiftLabel})` : d.driverName}${d.onLeave ? ` (${t('leaves.driverOnLeave')})` : ''}`));
    for (const p of k.pendingToday) {
      attention.push({
        key: `p-${p.vehicleId}`,
        tone: p.reason === 'ACTIVITY' ? 'danger' : 'warn',
        plate: p.identifier,
        text: t(p.activity === 'TRIP' ? 'attention.pendingTrip' : p.activity === 'GPS' ? 'attention.pendingGps' : 'attention.pending', { drivers: drivers(p) }),
      });
    }
    for (const d of k.expiringDocuments.filter((x) => daysUntil(x.expiresAt) <= 15)) {
      attention.push({ key: `d-${d.vehicleId}-${d.type}`, tone: 'warn', plate: d.identifier, text: t('attention.document', { doc: t(`enums.docType.${d.type}`), count: daysUntil(d.expiresAt) }), to: '/company/fleet', action: t('attention.update') });
    }
    for (const l of k.expiringLicenses.filter((x) => daysUntil(x.expiresAt) <= 30)) {
      attention.push({ key: `l-${l.driverId}`, tone: 'warn', text: t('attention.license', { name: l.name, count: daysUntil(l.expiresAt) }), to: '/company/users', action: t('attention.update') });
    }
  }
  // Efectivos (incluye lo heredado si hoy reemplaza a otro supervisor).
  const myPerms = session.access?.permissions ?? session.user.permissions ?? session.tenant?.settings.subadminPermissions ?? [];
  const myVehicles = session.access ? session.access.vehicleScope : session.user.vehicleScope;
  const myDrivers = session.access ? session.access.driverScope : session.user.driverScope;

  return (
    <>
      <PageHeader title={t('company.dashboardTitle')} subtitle={t('company.dashboardSubtitle', { date: formatDate(new Date().toISOString(), lng, tz) })} />
      {kpis.error ? <Callout tone="danger" role="alert">{errorMessage(kpis.error)}</Callout> : null}
      {isSupervisor ? (
        <Callout tone="info" className="mb-6" title={myVehicles ? t('scope.bannerSome', { count: myVehicles.length }) : t('scope.bannerAll')}>
          {myVehicles && vehicles.data ? (
            <span className="mt-1 flex flex-wrap gap-2">
              {vehicles.data.map((v) => (
                <Plate key={v.id} size="sm">{v.identifier}</Plate>
              ))}
            </span>
          ) : null}
          <span className="mt-2 block text-sm">{myDrivers ? t('scope.bannerDriversSome', { count: myDrivers.length }) : t('scope.bannerDriversAll')}</span>
          <span className="mt-1 block text-sm">
            {t('scope.bannerPerms', { list: SUBADMIN_PERMISSIONS.filter((p) => myPerms.includes(p)).map((p) => t(`enums.permission.${p}`).toLowerCase()).join(', ') })}
          </span>
        </Callout>
      ) : null}
      {!k ? (
        <Spinner />
      ) : (
        <>
          <Card className="mb-6 border-2 border-ink">
            <CardHeader className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>{t('attention.title')}</CardTitle>
              <span className="text-sm text-ink-muted">{t('attention.subtitle')}</span>
            </CardHeader>
            <CardBody>
              {k.checklistDay && !k.checklistDay.operating ? (
                <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-sunken px-3 py-2 text-sm">
                  <CalendarClock aria-hidden="true" className="size-4 shrink-0" />
                  <span className="flex-1">
                    {t(k.checklistDay.requireWhen === 'ACTIVITY_ONLY' ? 'attention.dayActivityOnly' : k.checklistDay.reason === 'HOLIDAY' ? 'attention.dayHoliday' : 'attention.dayOff')}
                  </span>
                  {session.user.role === 'ADMIN' ? (
                    <Link to="/company/settings?tab=checklist" className="font-semibold underline underline-offset-2">{t('attention.dayChange')}</Link>
                  ) : null}
                </p>
              ) : null}
              {attention.length === 0 ? (
                <p className="flex items-center gap-2 font-semibold text-ok">
                  <CheckCircle2 aria-hidden="true" className="size-5" />
                  {t('attention.allClear')}
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {attention.map((a) => (
                    <li key={a.key} className="flex flex-wrap items-center gap-3 py-2.5">
                      <span aria-hidden="true" className={a.tone === 'danger' ? 'h-8 w-1.5 shrink-0 rounded-full hazard-stripes' : 'h-8 w-1.5 shrink-0 rounded-full bg-signal'} />
                      {a.tone === 'danger' ? <AlertOctagon aria-hidden="true" className="size-5 shrink-0 text-danger" /> : <Clock aria-hidden="true" className="size-5 shrink-0 text-warn" />}
                      {a.plate ? <Plate size="sm">{a.plate}</Plate> : null}
                      <span className={a.tone === 'danger' ? 'flex-1 font-semibold text-danger' : 'flex-1'}>{a.text}</span>
                      {a.to && a.action && (a.to !== '/company/alerts' || can('alerts.manage')) ? (
                        <Link to={a.to} className={buttonVariants({ size: 'sm', variant: 'outline' })}>
                          {a.action}
                          <ArrowRight aria-hidden="true" />
                        </Link>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi
              label={t('company.fleetOperational')}
              value={`${k.fleetTotal ? Math.round(((k.fleetOperational + k.fleetInRoute) / k.fleetTotal) * 100) : 0}%`}
              detail={t('company.fleetOperationalValue', { value: k.fleetOperational + k.fleetInRoute, total: k.fleetTotal })}
              tone="ok"
              icon={<Truck aria-hidden="true" className="size-4" />}
            />
            <Kpi label={t('company.inRoute')} value={k.fleetInRoute} icon={<Route aria-hidden="true" className="size-4" />} />
            <Kpi label={t('company.blocked')} value={k.fleetBlocked} tone={k.fleetBlocked ? 'danger' : 'neutral'} icon={<Wrench aria-hidden="true" className="size-4" />} />
            <Kpi label={t('company.checklistsToday')} value={k.checklistsToday} icon={<ClipboardCheck aria-hidden="true" className="size-4" />} />
            <Kpi label={t('company.pendingToday')} value={k.pendingChecklistsToday} tone={k.pendingChecklistsToday ? 'warn' : 'neutral'} icon={<Clock aria-hidden="true" className="size-4" />} />
            <Kpi
              label={t('company.criticalAlerts')}
              value={k.criticalAlertsOpen}
              tone={k.criticalAlertsOpen ? 'danger' : 'neutral'}
              icon={<AlertOctagon aria-hidden="true" className="size-4" />}
            />
          </dl>

          {/* "Por aprobar": vacaciones y licencias, gastos, renovaciones y cambios a mantenciones. */}
          <PendingApprovalsCard />

          {k.driversOnLeave?.length ? (
            <section aria-labelledby="on-leave-title" className="mt-4 rounded-lg border border-line bg-surface px-4 py-3">
              <h2 id="on-leave-title" className="flex items-center gap-2 font-semibold">
                <CalendarHeart aria-hidden="true" className="size-5" />
                {t('leaves.onLeaveToday')}
                <span className="text-sm font-normal text-ink-muted">· {t('leaves.onLeaveHint')}</span>
              </h2>
              <ul className="mt-1 grid gap-0.5 text-sm">
                {k.driversOnLeave.map((d) => (
                  <li key={d.driverId}>{t('leaves.onLeaveItem', { name: d.name, kind: t(`vacations.kindLower.${d.kind}`), date: formatDate(d.endsOn, lng) })}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <SpendCard isAdmin={!isSupervisor} />

          <div className="mt-6 grid gap-6 xl:grid-cols-[1.6fr_1fr]">
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>{t('company.mapTitle')}</CardTitle>
                  <p className="text-sm text-ink-muted">{t('company.mapDescription')}</p>
                </div>
              </CardHeader>
              <CardBody>
                {k.tripStartsToday.length === 0 ? (
                  <p className="text-ink-muted">{t('company.mapEmpty')}</p>
                ) : (
                  <>
                    <Suspense fallback={<Spinner />}>
                      <FleetMap
                        label={t('company.mapTitle')}
                        pins={k.tripStartsToday.map((trip) => ({
                          id: trip.id,
                          latitude: trip.startLatitude,
                          longitude: trip.startLongitude,
                          label: `${trip.vehicleIdentifier} · ${trip.driverName} · ${formatTime(trip.startedAt, lng, tz)}`,
                          tone: trip.status === 'IN_PROGRESS' ? 'info' : 'ok',
                        }))}
                      />
                    </Suspense>
                    <Table label={t('company.startsTable')} caption={t('company.startsTable')} className="mt-4">
                      <thead>
                        <tr>
                          <Th>{t('company.vehicle')}</Th>
                          <Th>{t('company.driver')}</Th>
                          <Th>{t('company.startedAt')}</Th>
                          <Th>{t('company.location')}</Th>
                          <Th>{t('common.status')}</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {k.tripStartsToday.map((trip) => (
                          <Tr key={trip.id}>
                            <Td><Plate size="sm">{trip.vehicleIdentifier}</Plate></Td>
                            <Td>{trip.driverName}</Td>
                            <Td className="tabular">{formatTime(trip.startedAt, lng, tz)}</Td>
                            <Td>{trip.startAddress ?? `${trip.startLatitude.toFixed(4)}, ${trip.startLongitude.toFixed(4)}`}</Td>
                            <Td>{t(`enums.tripStatus.${trip.status}`)}</Td>
                          </Tr>
                        ))}
                      </tbody>
                    </Table>
                  </>
                )}
              </CardBody>
            </Card>

            <div className="flex flex-col gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>{t('company.alertsTitle')}</CardTitle>
                  <Link to="/company/alerts" className={buttonVariants({ variant: 'link', size: 'sm' })}>
                    {t('company.viewAll')}
                  </Link>
                </CardHeader>
                <CardBody>
                  {alerts.data?.length === 0 ? <p className="text-ink-muted">{t('company.noAlerts')}</p> : null}
                  <ul className="flex flex-col gap-3">
                    {alerts.data?.slice(0, 5).map((a) => (
                      <li key={a.id} className={`rounded-md border-l-4 bg-paper px-3 py-2 ${a.blocksVehicle ? 'border-danger' : 'border-signal'}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Plate size="sm">{plateOf(a.vehicleId)}</Plate>
                          <SeverityBadge severity={a.severity} />
                        </div>
                        <p className="mt-1 font-semibold">{a.title}</p>
                        <p className="text-xs text-ink-muted">{t('alerts.reportedAt', { time: formatRelative(a.createdAt, lng) })}</p>
                      </li>
                    ))}
                  </ul>
                </CardBody>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>{t('company.expiringTitle')}</CardTitle>
                </CardHeader>
                <CardBody>
                  {k.expiringDocuments.length + k.expiringLicenses.length === 0 ? <p className="text-ink-muted">{t('company.noExpiring')}</p> : null}
                  <ul className="flex flex-col gap-2">
                    {k.expiringDocuments.map((d) => {
                      const days = daysUntil(d.expiresAt);
                      return (
                        <li key={`${d.vehicleId}-${d.type}`} className="flex flex-wrap items-center gap-2">
                          <CalendarClock aria-hidden="true" className="size-4 text-warn" />
                          <Plate size="sm">{d.identifier}</Plate>
                          <span>{t(`enums.docType.${d.type}`)}</span>
                          <span className={`text-sm font-semibold ${days < 0 ? 'text-danger' : 'text-warn'}`}>
                            {days < 0 ? t('company.expired') : t('company.expiresIn', { days: t('common.days', { count: days }) })}
                          </span>
                        </li>
                      );
                    })}
                    {k.expiringLicenses.map((l) => {
                      const days = daysUntil(l.expiresAt);
                      return (
                        <li key={l.driverId} className="flex flex-wrap items-center gap-2">
                          <CalendarClock aria-hidden="true" className="size-4 text-warn" />
                          <span className="font-semibold">{l.name}</span>
                          <span>{t('company.license')}</span>
                          <span className={`text-sm font-semibold ${days < 0 ? 'text-danger' : 'text-warn'}`}>
                            {days < 0 ? t('company.expired') : t('company.expiresIn', { days: t('common.days', { count: days }) })}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </CardBody>
              </Card>
            </div>
          </div>

          <Card className="mt-6">
            <CardHeader>
              <CardTitle>{t('company.auditTitle')}</CardTitle>
              <Link to="/company/audit" className={buttonVariants({ variant: 'link', size: 'sm' })}>
                {t('company.viewAll')}
              </Link>
            </CardHeader>
            <CardBody>
              <Table label={t('company.auditTitle')}>
                <thead>
                  <tr>
                    <Th>{t('audit.date')}</Th>
                    <Th>{t('company.vehicle')}</Th>
                    <Th>{t('company.driver')}</Th>
                    <Th>{t('audit.result')}</Th>
                    <Th>{t('company.odometer')}</Th>
                    <Th>{t('company.location')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {submissions.data?.items.map((s) => (
                    <Tr key={s.id}>
                      <Td className="whitespace-nowrap">{formatDateTime(s.start.timestampUtc, lng, tz)}</Td>
                      <Td><Plate size="sm">{plateOf(s.vehicleId)}</Plate></Td>
                      <Td>{nameOf(s.driverId)}</Td>
                      <Td><SubmissionStatusBadge status={s.status} /></Td>
                      <Td className="tabular">{s.odometerKm !== null ? formatDistance(s.odometerKm, regional, lng) : '—'}</Td>
                      <Td>{s.start.address ?? `${s.start.latitude.toFixed(4)}, ${s.start.longitude.toFixed(4)}`}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          </Card>
        </>
      )}
    </>
  );
}
