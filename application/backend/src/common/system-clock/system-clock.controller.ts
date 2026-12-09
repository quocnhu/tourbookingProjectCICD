import { Body, Controller, Get, Post } from '@nestjs/common';
import { Public } from '@/common/decorators/public.decorator';
import { Roles } from '@/common/decorators/roles.decorator';
import { RoleType } from '@prisma/client';
import { getSystemClockOffsetMs, setSystemClock, systemNow } from '@/common/utils/system-clock.util';

@Controller('system')
export class SystemClockController {
  @Public()
  @Get('time')
  time() {
    const now = systemNow();
    return {
      now: now.toISOString(),
      epochMs: now.getTime(),
      offsetMs: getSystemClockOffsetMs(),
      fake: getSystemClockOffsetMs() !== 0 || !!process.env.FAKE_NOW?.trim(),
      timezone: 'Asia/Ho_Chi_Minh',
    };
  }

  @Post('time')
  @Roles(RoleType.ADMIN)
  setTime(@Body() body: { now?: string | null; clear?: boolean }) {
    const enabled = process.env.ALLOW_CLOCK_OVERRIDE === 'true' || process.env.NODE_ENV !== 'production';
    if (!enabled) {
      return { ok: false, reason: 'CLOCK_OVERRIDE_DISABLED' };
    }
    const now = body?.clear || body?.now === null ? setSystemClock(null) : setSystemClock(String(body?.now ?? ''));
    return {
      ok: true,
      now: now.toISOString(),
      epochMs: now.getTime(),
      offsetMs: getSystemClockOffsetMs(),
      fake: getSystemClockOffsetMs() !== 0,
    };
  }
}
