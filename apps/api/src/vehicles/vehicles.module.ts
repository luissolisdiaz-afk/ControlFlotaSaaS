import { VehicleGroupsController, VehicleGroupsService } from './vehicle-groups.controller';
import { Module } from '@nestjs/common';
import { VehiclesController } from './vehicles.controller';
import { VehiclesService } from './vehicles.service';

@Module({ controllers: [VehiclesController, VehicleGroupsController], providers: [VehiclesService, VehicleGroupsService] })
export class VehiclesModule {}
