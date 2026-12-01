import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AlertsModule } from './alerts/alerts.controller';
import { ApprovalsModule } from './approvals/approvals.controller';
import { AuditModule } from './audit/audit.service';
import { RenewalsModule } from './documents/renewals.controller';
import { AssignmentsModule } from './assignments/assignments.controller';
import { AuthModule } from './auth/auth.module';
import { BillingPortalModule } from './billing-portal/billing-portal.controller';
import { env } from './config/env';
import { ExpensesModule } from './expenses/expenses.controller';
import { ErutModule } from './erut/erut.controller';
import { DriverScoringModule } from './driver-scoring/driver-scoring.controller';
import { DashboardModule } from './dashboard/dashboard.controller';
import { KpisModule } from './kpis/kpis.controller';
import { LeavesModule } from './leaves/leaves.controller';
import { MaintenancesModule } from './maintenances/maintenances.controller';
import { SummaryModule } from './summaries/summary.service';
import { GeoModule } from './geo/geo.service';
import { GpsModule } from './gps/gps.controller';
import { HealthModule } from './health/health.module';
import { LegalModule } from './legal/legal.module';
import { MailModule } from './mail/mail.service';
import { MessagingModule } from './messaging/platform-settings.controller';
import { PlatformModule } from './platform/platform.module';
import { PrismaModule } from './prisma/prisma.module';
import { SetupModule } from './setup/setup.controller';
import { SupportModule } from './support/tickets.controller';
import { SubstitutionsModule } from './supervisors/substitutions.controller';
import { ReportingModule } from './reporting/reporting.controller';
import { SubmissionsModule } from './submissions/submissions.controller';
import { TemplatesModule } from './templates/templates.controller';
import { TenantModule } from './tenant/tenant.module';
import { TripsModule } from './trips/trips.controller';
import { UploadsModule } from './uploads/uploads.controller';
import { UsersModule } from './users/users.module';
import { VehiclesModule } from './vehicles/vehicles.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // Límite general por IP; las rutas sensibles (login, públicas) tienen límites propios.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }],
      skipIf: () => env().NODE_ENV === 'test' && env().DISABLE_THROTTLE,
    }),
    PrismaModule,
    AuditModule,
    MailModule,
    MessagingModule,
    GeoModule,
    LegalModule,
    AuthModule,
    HealthModule,
    PlatformModule,
    SetupModule,
    SupportModule,
    TenantModule,
    UsersModule,
    VehiclesModule,
    AssignmentsModule,
    TemplatesModule,
    UploadsModule,
    AlertsModule,
    SubmissionsModule,
    TripsModule,
    DashboardModule,
    ApprovalsModule,
    GpsModule,
    ExpensesModule,
    ErutModule,
    SubstitutionsModule,
    RenewalsModule,
    ReportingModule,
    DriverScoringModule,
    KpisModule,
    BillingPortalModule,
    LeavesModule,
    MaintenancesModule,
    SummaryModule,
  ],
  // El throttler va antes del guard de autenticación (registrado en AuthModule).
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
