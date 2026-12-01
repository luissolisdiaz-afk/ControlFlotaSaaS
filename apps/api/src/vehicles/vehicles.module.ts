import { VehicleGroupsController, VehicleGroupsService } from './vehicle-groups.controller';
import { Module } from '@nestjs/common';
import { VehicleScheduleController, VehicleScheduleService } from './vehicle-schedule.controller';
import { VehiclesController } from './vehicles.controller';
import { VehiclesService } from './vehicles.service';

@Module({ controllers: [VehicleScheduleController, VehiclesController, VehicleGroupsController], providers: [VehiclesService, VehicleGroupsService, VehicleScheduleService] })
export class VehiclesModule {}
