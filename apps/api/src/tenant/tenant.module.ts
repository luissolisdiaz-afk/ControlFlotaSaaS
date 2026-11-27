import { Module } from '@nestjs/common';
import { PlatformModule } from '../platform/platform.module';
import { UploadsModule } from '../uploads/uploads.controller';
import { DataExportController } from './data-export.controller';
import { DataRetentionService } from './data-retention.service';
import { TenantController } from './tenant.controller';
import { TenantService } from './tenant.service';

@Module({ imports: [PlatformModule, UploadsModule], controllers: [TenantController, DataExportController], providers: [TenantService, DataRetentionService] })
export class TenantModule {}
