import { Module } from '@nestjs/common';
import { PlatformModule } from '../platform/platform.module';
import { TenantController } from './tenant.controller';
import { TenantService } from './tenant.service';

@Module({ imports: [PlatformModule], controllers: [TenantController], providers: [TenantService] })
export class TenantModule {}
