import { Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { DemoNoticeService } from './demo-notice.service';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';
import { StaffController, StaffService } from './staff.controller';
import { UploadsModule } from '../uploads/uploads.controller';

@Module({
  imports: [UploadsModule],
  controllers: [PlatformController, StaffController],
  providers: [PlatformService, BillingService, StaffService, DemoNoticeService],
  exports: [BillingService],
})
export class PlatformModule {}
