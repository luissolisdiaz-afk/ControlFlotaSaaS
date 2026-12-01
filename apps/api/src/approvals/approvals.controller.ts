import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { Roles, TenantUser } from '../common/decorators';
import type { TenantPrincipal } from '../common/principal';
import { RenewalsModule } from '../documents/renewals.controller';
import { RenewalsService } from '../documents/renewals.service';
import { ExpensesModule } from '../expenses/expenses.controller';
import { ExpensesService } from '../expenses/expenses.service';
import { LeavesModule } from '../leaves/leaves.controller';
import { LeavesService } from '../leaves/leaves.service';
import { MaintenancesModule } from '../maintenances/maintenances.controller';
import { MaintenancesService } from '../maintenances/maintenances.service';
import { summarizeApprovals, type PendingApprovals } from './approval-rules';

/**
 * "Por aprobar": lo que espera la decisión del gerente o del supervisor (vacaciones y licencias,
 * rendiciones de gastos, renovaciones de documentos y cambios a mantenciones). Cada servicio
 * aplica sus propias reglas de alcance y permisos, las mismas que usa al aprobar.
 */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly leaves: LeavesService,
    private readonly expenses: ExpensesService,
    private readonly renewals: RenewalsService,
    private readonly maintenances: MaintenancesService,
  ) {}

  async pending(user: TenantPrincipal): Promise<PendingApprovals> {
    const [leaves, expenses, renewals, maintenance] = await Promise.all([
      this.leaves.pendingCount(user),
      // Rendición de gastos es función Pro: sin ella no se cuenta.
      user.features?.has('expenses') ? this.expenses.pendingCount(user) : null,
      this.renewals.pendingCount(user),
      this.maintenances.pendingCount(user),
    ]);
    return summarizeApprovals({ leaves, expenses, renewals, maintenance });
  }
}

@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  /** Conteo liviano que la web consulta cada minuto para el aviso junto al nombre. */
  @Roles('ADMIN', 'SUBADMIN')
  @Get('pending')
  pending(@TenantUser() user: TenantPrincipal) {
    return this.approvals.pending(user);
  }
}

@Module({ imports: [LeavesModule, ExpensesModule, RenewalsModule, MaintenancesModule], controllers: [ApprovalsController], providers: [ApprovalsService] })
export class ApprovalsModule {}
