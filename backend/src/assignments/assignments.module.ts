import { Module } from '@nestjs/common';
import { AssignmentsController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { AutoDispatchCron } from './auto-dispatch.cron';
import { TourReminderCron } from './tour-reminder.cron';
import { PickupReminderCron } from './pickup-reminder.cron';
import { WaitingListCron } from './waiting-list.cron';
import { DispatchReadinessCron } from './dispatch-readiness.cron';
import { AuditModule } from '@/audit/audit.module';
import { LeavesModule } from '@/leaves/leaves.module';
import { AccountingModule } from '@/accounting/accounting.module';
import { DriveModule } from '@/drive/drive.module';
import { MailModule } from '@/mail/mail.module';
import { TransportRequestsModule } from '@/transport-requests/transport-requests.module';

@Module({
  imports: [
    AuditModule,
    LeavesModule,
    AccountingModule,
    DriveModule,
    MailModule,
    TransportRequestsModule,
  ],
  controllers: [AssignmentsController],
  providers: [
    AssignmentsService,
    AutoDispatchCron,
    TourReminderCron,
    PickupReminderCron,
    WaitingListCron,
    DispatchReadinessCron,
  ],
  exports: [AssignmentsService],
})
export class AssignmentsModule {}
