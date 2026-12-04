import { Module } from '@nestjs/common';
import { PlatformServices } from './core/platform-services.js';
import { GovernanceController } from './modules/governance.controller.js';
import { ThreadsController } from './modules/threads.controller.js';

@Module({
  controllers: [ThreadsController, GovernanceController],
  providers: [PlatformServices],
})
export class AppModule {}
