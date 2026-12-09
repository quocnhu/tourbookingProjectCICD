import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { RawBodyRequest } from '@nestjs/common';
import { Public } from '@/common/decorators/public.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '@/common/interfaces/authenticated-user.interface';
import { PaymentService } from './payment.service';
import {
  CancelPayPalOrderDto,
  CapturePayPalOrderDto,
  CreatePayPalOrderDto,
  QueryBookingPaymentsDto,
  RecordOtaRemittanceDto,
} from './dto/payment.dto';

@Controller('payments')
export class PaymentController {
  constructor(private readonly payments: PaymentService) {}

  @Get('bookings')
  @Permissions('accounting.read')
  bookingPayments(@Query() query: QueryBookingPaymentsDto) {
    return this.payments.listBookingPayments(query);
  }

  @Public()
  @Get('paypal/config')
  paypalConfig() {
    return this.payments.publicConfig();
  }

  @Public()
  @Post('paypal/orders')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  createOrder(
    @Body() dto: CreatePayPalOrderDto,
    @CurrentUser() actor?: AuthenticatedUser,
  ) {
    return this.payments.createPayPalOrder(dto.bookingId, actor, dto.guestToken);
  }

  @Public()
  @Post('paypal/cancel')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  cancelOrder(
    @Body() dto: CancelPayPalOrderDto,
    @CurrentUser() actor?: AuthenticatedUser,
  ) {
    return this.payments.cancelPayPalOrder(dto.bookingId, actor, dto.guestToken);
  }

  @Public()
  @Post('paypal/capture')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  captureOrder(
    @Body() dto: CapturePayPalOrderDto,
    @CurrentUser() actor?: AuthenticatedUser,
  ) {
    return this.payments.capturePayPalOrder(
      dto.bookingId,
      dto.orderId,
      actor,
      dto.note,
      dto.guestToken,
    );
  }

  @Post('ota/remittance')
  recordOtaRemittance(
    @Body() dto: RecordOtaRemittanceDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.payments.recordOtaRemittance(dto.bookingId, dto, actor);
  }

  @Public()
  @Post('paypal/webhook')
  webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ) {
    const raw = req.rawBody?.toString('utf8') ?? JSON.stringify(req.body ?? {});
    return this.payments.verifyWebhook(headers, raw, req.body);
  }
}
