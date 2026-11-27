import { Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';
import { UploadsModule } from '../uploads/uploads.controller';

@Module({ imports: [UploadsModule], controllers: [PlatformController], providers: [PlatformService, BillingService], exports: [BillingService] })
export class PlatformModule {}
