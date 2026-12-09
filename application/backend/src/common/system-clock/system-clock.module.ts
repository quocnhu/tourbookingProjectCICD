import { Module } from '@nestjs/common';
import { SystemClockController } from './system-clock.controller';

@Module({
  controllers: [SystemClockController],
})
export class SystemClockModule {}
