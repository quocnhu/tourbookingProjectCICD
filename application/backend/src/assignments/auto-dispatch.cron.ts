import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { systemNow, systemNowMs } from '@/common/utils/system-clock.util';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob, CronTime } from 'cron';
import { AssignmentOrigin } from '@prisma/client';
import { AutoCrewService } from '@/queues/auto-crew.service';
import {
  AUTO_DISPATCH_CRON_KEY,
  AUTO_DISPATCH_ENABLED_KEY,
  AUTO_MODE_ACTIVATED_AT_KEY,
  DEFAULT_AUTO_DISPATCH_CRON,
  DISPATCH_TIMEZONE,
  DispatchPolicyService,
} from '@/dispatch-policy/dispatch-policy.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/audit/audit.service';
import { AssignmentsService } from './assignments.service';

export {
  AUTO_DISPATCH_ENABLED_KEY,
  AUTO_DISPATCH_CRON_KEY,
  DEFAULT_AUTO_DISPATCH_CRON,
};
export const AUTO_DISPATCH_TIMEZONE =
  process.env.AUTO_DISPATCH_TIMEZONE || DISPATCH_TIMEZONE;

const AUTO_DISPATCH_JOB = 'auto-dispatch';

export interface AutoDispatchSettings {
  enabled: boolean;
  cron: string;
  cutoffTime: string;
  timezone: string;
  nextRun: string | null;
}

/**
 * Scheduled auto-dispatch. The time and on/off switch are stored in
 * `SystemSetting` (`autoDispatchCron`, `autoDispatchEnabled`) and the job is
 * registered dynamically through `SchedulerRegistry`, so changes apply at
 * runtime without a restart.
 *
 * At each run (default 21:00 Asia/Ho_Chi_Minh):
 * 1. Fill in missing crew (guide + driver) for upcoming trips.
 * 2. Dispatch all ready trips that start the NEXT day (AUTO mode only —
 *    MANUAL never auto-dispatches; the admin must dispatch by hand before 21:00).
 * The run defines the cutoff, so it bypasses the manual dispatch window guard.
 * Disabling the switch skips the whole scheduled run.
 */
@Injectable()
export class AutoDispatchCron implements OnModuleInit {
  private readonly logger = new Logger(AutoDispatchCron.name);

  constructor(
    private readonly autoCrewService: AutoCrewService,
    private readonly assignmentsService: AssignmentsService,
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly dispatchPolicy: DispatchPolicyService,
  ) {}

  async onModuleInit() {
    try {
      const settings = await this.ensureSettings();
      this.reschedule(settings.cron);
      this.logger.log(
        `Auto-dispatch ${settings.enabled ? 'enabled' : 'disabled'} at "${settings.cron}" (${AUTO_DISPATCH_TIMEZONE}) — next run: ${this.getNextRun() ?? 'n/a'}`,
      );
    } catch (error) {
      this.logger.error(
        'Failed to initialize auto-dispatch schedule',
        (error as Error).stack,
      );
    }
  }

  async getSettings(): Promise<AutoDispatchSettings> {
    const settings = await this.ensureSettings();
    return {
      ...settings,
      cutoffTime: this.dispatchPolicy.cronToCutoff(settings.cron),
      timezone: AUTO_DISPATCH_TIMEZONE,
      nextRun: this.getNextRun(),
    };
  }

  async updateSettings(
    input: { enabled?: boolean; cron?: string },
    actorId?: string | null,
  ): Promise<AutoDispatchSettings> {
    const before = await this.getSettings();

    if (input.cron !== undefined) {
      this.validateCron(input.cron);
      const { openTime } = await this.dispatchPolicy.getMode();
      const newCutoff = this.dispatchPolicy.cronToCutoff(input.cron.trim());
      if (!this.dispatchPolicy.windowOrderIsValid(openTime, newCutoff)) {
        throw new BadRequestException(
          `Auto-dispatch cutoff ${newCutoff} must be after the ${openTime} dispatch opening time.`,
        );
      }
    }

    const updates: Array<{ key: string; value: string }> = [];
    if (input.enabled !== undefined) {
      const wasAuto = await this.dispatchPolicy.getMode();
      updates.push({
        key: AUTO_DISPATCH_ENABLED_KEY,
        value: input.enabled ? 'true' : 'false',
      });
      if (input.enabled && !wasAuto.autoMode) {
        updates.push({
          key: AUTO_MODE_ACTIVATED_AT_KEY,
          value: systemNow().toISOString(),
        });
      }
    }
    if (input.cron !== undefined) {
      updates.push({ key: AUTO_DISPATCH_CRON_KEY, value: input.cron.trim() });
    }

    for (const entry of updates) {
      await this.prisma.systemSetting.upsert({
        where: { key: entry.key },
        update: { value: entry.value },
        create: entry,
      });
    }

    if (input.cron !== undefined) {
      this.reschedule(input.cron.trim());
    }
    const after = await this.getSettings();

    await this.auditService.log({
      entityType: 'SystemSetting',
      entityId: AUTO_DISPATCH_CRON_KEY,
      action: 'UPDATE_AUTO_DISPATCH',
      beforeData: before,
      afterData: after,
      changedBy: actorId ?? null,
    });

    this.logger.log(
      `Auto-dispatch ${after.enabled ? 'enabled' : 'disabled'} at "${after.cron}" — next run: ${after.nextRun ?? 'n/a'}`,
    );
    return after;
  }

  private async ensureSettings(): Promise<{ enabled: boolean; cron: string }> {
    const rows = await this.prisma.systemSetting.findMany({
      where: {
        key: {
          in: [
            AUTO_DISPATCH_ENABLED_KEY,
            AUTO_DISPATCH_CRON_KEY,
            AUTO_MODE_ACTIVATED_AT_KEY,
          ],
        },
      },
    });
    const map = new Map(rows.map((row) => [row.key, row.value]));

    let cron = map.get(AUTO_DISPATCH_CRON_KEY) ?? DEFAULT_AUTO_DISPATCH_CRON;
    try {
      this.validateCron(cron);
    } catch {
      this.logger.warn(
        `Invalid stored auto-dispatch cron "${cron}" — falling back to "${DEFAULT_AUTO_DISPATCH_CRON}"`,
      );
      cron = DEFAULT_AUTO_DISPATCH_CRON;
    }

    const enabled =
      (map.get(AUTO_DISPATCH_ENABLED_KEY) ?? 'true').toLowerCase() !== 'false';

    const defaults: Array<{ key: string; value: string }> = [];
    if (!map.has(AUTO_DISPATCH_CRON_KEY)) {
      defaults.push({ key: AUTO_DISPATCH_CRON_KEY, value: cron });
    }
    if (!map.has(AUTO_DISPATCH_ENABLED_KEY)) {
      defaults.push({
        key: AUTO_DISPATCH_ENABLED_KEY,
        value: enabled ? 'true' : 'false',
      });
    }
    if (!map.has(AUTO_MODE_ACTIVATED_AT_KEY)) {
      defaults.push({
        key: AUTO_MODE_ACTIVATED_AT_KEY,
        value: new Date(0).toISOString(),
      });
    }
    for (const entry of defaults) {
      await this.prisma.systemSetting.upsert({
        where: { key: entry.key },
        update: {},
        create: entry,
      });
    }

    return { enabled, cron };
  }

  private validateCron(cron: string) {
    if (!cron || !cron.trim()) {
      throw new BadRequestException('Cron expression is required');
    }
    try {
      new CronTime(cron.trim(), AUTO_DISPATCH_TIMEZONE);
    } catch {
      throw new BadRequestException(
        `Invalid cron expression "${cron}". Example: "0 21 * * *" (daily at 21:00).`,
      );
    }
  }

  private reschedule(cron: string) {
    if (this.schedulerRegistry.doesExist('cron', AUTO_DISPATCH_JOB)) {
      this.schedulerRegistry.deleteCronJob(AUTO_DISPATCH_JOB);
    }
    const job = CronJob.from({
      cronTime: cron,
      onTick: () => this.runScheduledDispatch(),
      start: true,
      timeZone: AUTO_DISPATCH_TIMEZONE,
    });
    this.schedulerRegistry.addCronJob(AUTO_DISPATCH_JOB, job);
  }

  private getNextRun(): string | null {
    try {
      const job = this.schedulerRegistry.getCronJob(AUTO_DISPATCH_JOB);
      return job.nextDate().toJSDate().toISOString();
    } catch {
      return null;
    }
  }

  private async runScheduledDispatch() {
    const settings = await this.ensureSettings();
    if (!settings.enabled) {
      this.logger.log('Auto-dispatch disabled — skipping scheduled run');
      return;
    }

    this.logger.log('Auto-dispatch started: auto crew + tomorrow dispatch');
    try {
      const crewResult = await this.autoCrewService.assignMissingCrew({
        horizonDays: 1,
        ignoreWindow: true,
      });
      this.logger.log(
        `Auto crew: scanned=${crewResult.scanned}, guide+${crewResult.guideAssigned}, driver+${crewResult.driverAssigned}`,
      );
    } catch (error) {
      this.logger.error('Auto crew failed', (error as Error).stack);
    }

    // The single behavioral difference between the modes: MANUAL skips the
    // automatic dispatch. Everything else (bus init, crew fill) is shared.
    const modeRow = await this.prisma.systemSetting.findUnique({
      where: { key: 'assignMode' },
    });
    if (modeRow?.value === AssignmentOrigin.MANUAL) {
      this.logger.log('Manual mode — skipping auto-dispatch (admin must dispatch by 21:00)');
      return;
    }

    const today = this.dispatchPolicy.todayHcm();
    const tomorrow = this.dispatchPolicy.addDays(today.start, 1);
    try {
      const dispatch = await this.assignmentsService.dispatchAllBoard(
        tomorrow,
        { ignoreWindow: true, autoPickProvider: true },
      );
      this.logger.log(
        `Auto dispatch (${this.dispatchPolicy.dayKey(tomorrow)}): dispatched=${dispatch.dispatched}, skipped=${dispatch.skipped}, skippedOnLeave=${dispatch.skippedOnLeave}, skippedUnpaid=${dispatch.skippedUnpaid}, skippedUnconfirmed=${dispatch.skippedUnconfirmed}, skippedProvider=${dispatch.skippedProvider}`,
      );
    } catch (error) {
      this.logger.error('Auto dispatch failed', (error as Error).stack);
    }
  }
}
