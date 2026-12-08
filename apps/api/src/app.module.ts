import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { PlatformServices } from './core/platform-services.js';
import { TenantIsolationFilter } from './core/tenant-isolation.filter.js';
import { AuthController } from './modules/auth.controller.js';
import { GovernanceController } from './modules/governance.controller.js';
import { FinanceController } from './modules/finance.controller.js';
import { ThreadsController } from './modules/threads.controller.js';

@Module({
  controllers: [ThreadsController, GovernanceController, FinanceController, AuthController],
  providers: [
    { provide: PlatformServices, useFactory: () => PlatformServices.create() },
    { provide: APP_FILTER, useClass: TenantIsolationFilter },
  ],
})
export class AppModule {}
