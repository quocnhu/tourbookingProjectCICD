import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { systemNow, systemNowMs } from '@/common/utils/system-clock.util';
import {
  BookingProvider,
  BookingStatus,
  PaymentMethod,
  PaymentRecordStatus,
  PaymentStatus,
  PayerType,
  Prisma,
  RoleType,
} from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/audit/audit.service';
import { AuthenticatedUser } from '@/common/interfaces/authenticated-user.interface';
import { QueryBookingPaymentsDto } from './dto/payment.dto';
import { Interval } from '@nestjs/schedule';
import { MailService } from '@/mail/mail.service';
import { AssignmentQueue } from '@/queues/assignment.queue';
import { DispatchPolicyService } from '@/dispatch-policy/dispatch-policy.service';
import {
  unpaidCancelAt,
} from '@/common/utils/unpaid-booking.util';
import {
  convertBookingAmount,
  DEFAULT_VND_PER_USD,
  parseVndPerUsd,
} from './currency.util';

type PayPalCapture = {
  id?: string;
  status?: string;
  amount?: { currency_code?: string; value?: string };
  supplementary_data?: {
    related_ids?: { order_id?: string };
  };
};

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private tokenCache: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly assignmentQueue: AssignmentQueue,
    private readonly dispatchPolicy: DispatchPolicyService,
  ) {}

  private get mode(): 'sandbox' | 'live' {
    return (process.env.PAYPAL_MODE ?? 'sandbox').toLowerCase() === 'live'
      ? 'live'
      : 'sandbox';
  }

  private get baseUrl(): string {
    return this.mode === 'live'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';
  }

  private get clientId(): string {
    return process.env.PAYPAL_CLIENT_ID?.trim() ?? '';
  }

  private get clientSecret(): string {
    return process.env.PAYPAL_CLIENT_SECRET?.trim() ?? '';
  }

  private get currency(): string {
    return (process.env.PAYPAL_CURRENCY ?? 'USD').toUpperCase();
  }

  /**
   * Server-side VND/USD rate. Read from the backend env only; the browser can
   * never supply or override it. Returns null when the configured value is not
   * a sane rate, so a typo fails closed instead of charging the wrong amount.
   */
  private get vndPerUsd(): number | null {
    return parseVndPerUsd(process.env.PAYPAL_VND_PER_USD);
  }

  isConfigured(): boolean {
    return !!this.clientId && !!this.clientSecret;
  }

  publicConfig() {
    const rate = this.vndPerUsd;
    return {
      // A broken/missing VND->USD rate must fail closed: don't offer PayPal,
      // because the server refuses to compute an amount with it.
      enabled: this.isConfigured() && rate != null,
      provider: 'paypal',
      mode: this.mode,
      clientId: this.clientId || null,
      currency: this.currency,
      vndPerUsd: rate ?? DEFAULT_VND_PER_USD,
    };
  }

  private pendingTtlMinutes(): number {
    const value = Number(process.env.PAYPAL_PENDING_TTL_MINUTES ?? 180);
    return Number.isFinite(value) && value >= 5 ? value : 180;
  }

  @Interval(30 * 60 * 1000)
  async expireStalePayPalPaymentsJob() {
    try {
      await this.expireStalePayPalPayments();
    } catch (e) {
      this.logger.warn(
        `PayPal pending cleanup failed: ${(e as Error).message}`,
      );
    }
  }

  private async expireStalePayPalPayments() {
    const cutoff = new Date(systemNowMs() - this.pendingTtlMinutes() * 60 * 1000);
    const stale = await this.prisma.bookingPayment.findMany({
      where: {
        provider: 'PAYPAL',
        status: PaymentRecordStatus.PENDING,
        createdAt: { lt: cutoff },
      },
      select: { id: true, bookingId: true, providerOrderId: true },
    });
    if (stale.length === 0) return 0;
    await this.prisma.bookingPayment.updateMany({
      where: { id: { in: stale.map((p) => p.id) } },
      data: {
        status: PaymentRecordStatus.FAILED,
        note: `PayPal order expired after ${this.pendingTtlMinutes()} minutes without approval`,
      },
    });
    await this.audit.log({
      entityType: 'BookingPayment',
      entityId: stale.map((p) => p.id).join(','),
      action: 'PAYPAL_ORDERS_EXPIRED',
      afterData: {
        count: stale.length,
        orders: stale.map((p) => p.providerOrderId).filter(Boolean),
      } as Prisma.InputJsonValue,
      changedBy: null,
    });
    return stale.length;
  }

  async cancelPayPalOrder(
    bookingId: string,
    actor?: AuthenticatedUser,
    guestToken?: string,
  ) {
    const booking = await this.bookingForCustomer(bookingId, actor, guestToken);
    const result = await this.prisma.bookingPayment.updateMany({
      where: {
        bookingId: booking.id,
        provider: 'PAYPAL',
        status: PaymentRecordStatus.PENDING,
      },
      data: {
        status: PaymentRecordStatus.FAILED,
        note: 'PayPal checkout was cancelled before payment',
      },
    });
    if (result.count > 0) {
      await this.audit.log({
        entityType: 'BookingPayment',
        entityId: booking.id,
        action: 'PAYPAL_ORDER_CANCELLED',
        afterData: { bookingRef: booking.bookingRef, count: result.count },
        changedBy: actor?.id ?? null,
      });
    }
    return { cancelled: result.count };
  }

  async listBookingPayments(query: QueryBookingPaymentsDto) {
    await this.expireStalePayPalPayments();
    const { page, limit, payment, channel, search, fromDate, toDate } = query;
    const where: Prisma.BookingWhereInput = { parentBookingId: null };
    if (payment) where.payment = payment;
    if (channel) where.channel = channel;
    if (fromDate || toDate) {
      where.createdAt = {
        ...(fromDate ? { gte: new Date(fromDate) } : {}),
        ...(toDate ? { lte: new Date(`${toDate}T23:59:59.999Z`) } : {}),
      };
    }
    const q = search?.trim();
    if (q) {
      where.OR = [
        { bookingRef: { contains: q, mode: 'insensitive' } },
        { confirmationCode: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { mail: { contains: q, mode: 'insensitive' } },
      ];
    }
    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: {
          tour: { select: { id: true, name: true, type: true } },
          customerUser: { select: { id: true, name: true, email: true } },
          payments: { orderBy: { createdAt: 'desc' } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.booking.count({ where }),
    ]);
    return { items, total, page, limit };
  }

  private assertConfigured() {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(
        'PayPal is not configured. Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET.',
      );
    }
  }

  private async accessToken(): Promise<string> {
    this.assertConfigured();
    const now = systemNowMs();
    if (this.tokenCache && this.tokenCache.expiresAt > now + 60_000) {
      return this.tokenCache.value;
    }
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString(
      'base64',
    );
    const res = await fetch(`${this.baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body?.access_token) {
      this.logger.error(
        `PayPal token failed: ${res.status} ${JSON.stringify(body)}`,
      );
      throw new BadGatewayException('PayPal authentication failed');
    }
    this.tokenCache = {
      value: body.access_token,
      expiresAt: now + Number(body.expires_in ?? 3000) * 1000,
    };
    return body.access_token;
  }

  private async request<T>(
    path: string,
    init: RequestInit & { idempotencyKey?: string } = {},
  ): Promise<T> {
    const token = await this.accessToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('Content-Type', 'application/json');
    if (init.idempotencyKey) {
      headers.set('PayPal-Request-Id', init.idempotencyKey);
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      this.logger.error(
        `PayPal ${path} failed: ${res.status} ${JSON.stringify(body)}`,
      );
      throw new BadGatewayException(
        body?.message ||
          body?.details?.[0]?.description ||
          'PayPal request failed',
      );
    }
    return body as T;
  }

  /**
   * Read one PayPal order. A 404 / RESOURCE_NOT_FOUND means PayPal no longer
   * knows the order (expired or purged): it cannot have been charged, so the
   * unpaid cleanup can treat it as safe to cancel. Other failures still throw
   * and the cleanup fails closed.
   */
  private async getPayPalOrder(orderId: string): Promise<any | null> {
    const token = await this.accessToken();
    const res = await fetch(
      `${this.baseUrl}/v2/checkout/orders/${encodeURIComponent(orderId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(20_000),
      },
    );
    const body = await res.json().catch(() => ({}));
    if (
      res.status === 404 ||
      body?.name === 'RESOURCE_NOT_FOUND' ||
      body?.details?.[0]?.issue === 'ORDER_NOT_FOUND'
    ) {
      return null;
    }
    if (!res.ok) {
      this.logger.error(
        `PayPal order lookup ${orderId} failed: ${res.status} ${JSON.stringify(body)}`,
      );
      throw new BadGatewayException(
        body?.message ||
          body?.details?.[0]?.description ||
          'PayPal request failed',
      );
    }
    return body;
  }

  private async bookingForCustomer(
    bookingId: string,
    actor?: AuthenticatedUser,
    guestToken?: string,
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        tour: { select: { name: true } },
        payments: {
          where: { provider: 'PAYPAL' },
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    const isStaff =
      actor?.role === RoleType.ADMIN || actor?.role === RoleType.OFFICE;
    const isOwner = !!actor?.id && booking.customerUserId === actor.id;
    const normalizedGuestToken = (guestToken ?? '').trim();
    const isGuest =
      !isOwner &&
      !!normalizedGuestToken &&
      booking.guestAccessToken === normalizedGuestToken &&
      (!booking.guestAccessTokenExpiresAt ||
        booking.guestAccessTokenExpiresAt.getTime() >= systemNowMs());
    if (!isStaff && !isOwner && !isGuest) {
      throw new UnauthorizedException('This booking does not belong to you');
    }
    if (booking.status === BookingStatus.CANCELED) {
      throw new ConflictException(
        'This booking has been cancelled. Please book again.',
      );
    }
    if (booking.channel !== BookingProvider.WEBSITE) {
      throw new BadRequestException(
        'PayPal is only available for website bookings',
      );
    }
    if (booking.payLater) {
      throw new BadRequestException('This booking is set to pay later');
    }
    if (booking.payment === PaymentStatus.PAID) {
      throw new ConflictException('Booking is already paid');
    }
    if (!booking.totalAmount || Number(booking.totalAmount) <= 0) {
      throw new BadRequestException('Booking total is missing');
    }
    return booking;
  }

  private providerAmount(bookingCurrency: string, amount: number) {
    const result = convertBookingAmount(
      amount,
      bookingCurrency,
      this.currency,
      this.vndPerUsd,
    );
    if (!result.ok) {
      if (result.reason === 'INVALID_RATE') {
        this.logger.error(
          `PayPal VND/USD rate is missing or outside the allowed range: ${process.env.PAYPAL_VND_PER_USD ?? '(unset)'}`,
        );
        throw new ServiceUnavailableException(
          'PayPal exchange rate is not configured correctly',
        );
      }
      if (result.reason === 'UNSUPPORTED_CURRENCY') {
        throw new BadRequestException(
          `Cannot convert ${bookingCurrency} to PayPal currency ${this.currency}`,
        );
      }
      throw new BadRequestException('Booking total is invalid for PayPal');
    }
    return result.converted;
  }

  async createPayPalOrder(
    bookingId: string,
    actor?: AuthenticatedUser,
    guestToken?: string,
  ) {
    this.assertConfigured();
    await this.expireStalePayPalPayments();
    const booking = await this.bookingForCustomer(bookingId, actor, guestToken);
    const mode = await this.dispatchPolicy.getMode();
    const cutoffAt = booking.startingDate
      ? this.dispatchPolicy.cutoffFor(booking.startingDate, mode.cutoffTime)
      : null;
    const paymentDeadline = unpaidCancelAt(booking.createdAt, cutoffAt);
    if (systemNowMs() > paymentDeadline.getTime()) {
      throw new BadRequestException(
        'The payment window for this booking has closed. Please book again.',
      );
    }

    const reusable = booking.payments.find(
      (p) =>
        p.status === PaymentRecordStatus.PENDING &&
        p.providerOrderId &&
        systemNowMs() - new Date(p.createdAt).getTime() < 3 * 60 * 60 * 1000,
    );
    if (reusable?.providerOrderId) {
      return {
        orderId: reusable.providerOrderId,
        status: reusable.status,
        providerAmount: Number(reusable.providerAmount ?? 0),
        providerCurrency: reusable.providerCurrency,
        bookingTotal: Number(booking.totalAmount),
        bookingCurrency: booking.currency,
      };
    }

    const converted = this.providerAmount(
      booking.currency,
      Number(booking.totalAmount),
    );
    if (converted.value < 0.01) {
      throw new BadRequestException('PayPal amount is too small');
    }
    const bucket = Math.floor(systemNowMs() / (15 * 60 * 1000));
    const idempotencyKey = `booking-${booking.id}-${converted.value}-${bucket}`;
    const order = await this.request<{
      id: string;
      status: string;
      links?: { rel: string; href: string }[];
    }>('/v2/checkout/orders', {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: booking.id,
            custom_id: booking.bookingRef,
            description:
              `${booking.tour?.name ?? 'Tour booking'} (${booking.bookingRef})`.slice(
                0,
                127,
              ),
            amount: {
              currency_code: converted.currency,
              value: converted.value.toFixed(2),
            },
          },
        ],
        application_context: {
          brand_name: 'Hana Tourist',
          user_action: 'PAY_NOW',
          shipping_preference: 'NO_SHIPPING',
        },
      }),
    });
    if (!order?.id) {
      throw new BadGatewayException('PayPal did not return an order id');
    }

    const existing = await this.prisma.bookingPayment.findUnique({
      where: { providerOrderId: order.id },
    });
    if (existing) {
      return {
        orderId: order.id,
        status: existing.status,
        providerAmount: Number(existing.providerAmount ?? converted.value),
        providerCurrency: existing.providerCurrency,
        bookingTotal: Number(booking.totalAmount),
        bookingCurrency: booking.currency,
      };
    }

    try {
      await this.prisma.bookingPayment.create({
        data: {
          bookingId: booking.id,
          amount: new Prisma.Decimal(Number(booking.totalAmount)),
          currency: booking.currency,
          method: PaymentMethod.PAYPAL,
          payerType: PayerType.CUSTOMER,
          status: PaymentRecordStatus.PENDING,
          provider: 'PAYPAL',
          providerOrderId: order.id,
          providerAmount: new Prisma.Decimal(converted.value),
          providerCurrency: converted.currency,
          exchangeRate: new Prisma.Decimal(converted.rate),
          createdById: actor?.id ?? null,
          note: booking.customerUserId
            ? 'PayPal order created'
            : 'PayPal order created (guest checkout)',
          rawPayload: order as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (e) {
      if ((e as { code?: string })?.code !== 'P2002') throw e;
    }

    return {
      orderId: order.id,
      status: order.status,
      approveUrl: order.links?.find((l) => l.rel === 'approve')?.href ?? null,
      providerAmount: converted.value,
      providerCurrency: converted.currency,
      bookingTotal: Number(booking.totalAmount),
      bookingCurrency: booking.currency,
    };
  }

  private captureDetails(order: any): PayPalCapture | null {
    const unit = order?.purchase_units?.[0];
    const captures = unit?.payments?.captures;
    return Array.isArray(captures) && captures.length ? captures[0] : null;
  }

  private async markCaptured(
    paymentId: string,
    capture: PayPalCapture,
    raw: unknown,
    note?: string,
  ) {
    const payment = await this.prisma.bookingPayment.findUnique({
      where: { id: paymentId },
      include: { booking: true },
    });
    if (!payment) throw new NotFoundException('Payment record not found');
    if (payment.status === PaymentRecordStatus.PAID) return payment;

    const capturedValue = Number(capture.amount?.value ?? NaN);
    const capturedCurrency = String(capture.amount?.currency_code ?? '');
    const expectedValue = Number(payment.providerAmount ?? NaN);
    const expectedCurrency = String(payment.providerCurrency ?? '');
    if (
      !Number.isFinite(capturedValue) ||
      Math.abs(capturedValue - expectedValue) > 0.01 ||
      capturedCurrency !== expectedCurrency
    ) {
      await this.prisma.bookingPayment.update({
        where: { id: payment.id },
        data: {
          status: PaymentRecordStatus.FAILED,
          rawPayload: raw as Prisma.InputJsonValue,
          note: `Amount/currency mismatch: captured ${capturedValue} ${capturedCurrency}, expected ${expectedValue} ${expectedCurrency}`,
        },
      });
      throw new ConflictException(
        'PayPal capture amount does not match the booking',
      );
    }
    const captureId = capture.id ?? null;
    if (captureId) {
      const duplicate = await this.prisma.bookingPayment.findUnique({
        where: { providerCaptureId: captureId },
      });
      if (duplicate && duplicate.id !== payment.id) return duplicate;
    }

    const now = systemNow();
    const [updated] = await this.prisma.$transaction([
      this.prisma.bookingPayment.update({
        where: { id: payment.id },
        data: {
          status: PaymentRecordStatus.PAID,
          providerCaptureId: captureId,
          paidAt: now,
          rawPayload: raw as Prisma.InputJsonValue,
          ...(note ? { note } : {}),
        },
      }),
      this.prisma.booking.update({
        where: { id: payment.bookingId },
        data: {
          payment: PaymentStatus.PAID,
          paymentMethod: PaymentMethod.PAYPAL,
          paymentConfirmedAt: now,
          paymentConfirmedByName: 'PayPal',
          paymentNote: note ?? payment.booking.paymentNote,
        },
      }),
    ]);
    await this.audit.log({
      entityType: 'BookingPayment',
      entityId: payment.id,
      action: 'PAYPAL_CAPTURE',
      afterData: {
        status: PaymentRecordStatus.PAID,
        providerCaptureId: captureId,
        providerAmount: capturedValue,
        providerCurrency: capturedCurrency,
      } as Prisma.InputJsonValue,
      changedBy: null,
    });
    // Payment is confirmed: send the booking-confirmation template to the
    // tourist. Idempotent per booking (capture + webhook can race).
    void this.mail.sendBookingConfirmation(payment.bookingId);
    // The booking was held off the board while unpaid; now that the money is
    // confirmed it can join a bus / get crew like any other booking.
    if (
      payment.booking.startingDate &&
      !payment.booking.assignmentId &&
      payment.booking.status !== BookingStatus.CANCELED
    ) {
      await this.assignmentQueue.enqueue(payment.bookingId);
    }
    return updated;
  }

  async capturePayPalOrder(
    bookingId: string,
    orderId: string,
    actor?: AuthenticatedUser,
    note?: string,
    guestToken?: string,
  ) {
    this.assertConfigured();
    const booking = await this.bookingForCustomer(bookingId, actor, guestToken);
    const payment = await this.prisma.bookingPayment.findFirst({
      where: {
        bookingId: booking.id,
        provider: 'PAYPAL',
        providerOrderId: orderId,
      },
    });
    if (!payment) {
      throw new NotFoundException(
        'PayPal order does not belong to this booking',
      );
    }
    if (payment.status === PaymentRecordStatus.PAID) {
      return {
        status: 'COMPLETED',
        alreadyCaptured: true,
        paymentId: payment.id,
      };
    }

    let order: any;
    try {
      order = await this.request(
        '/v2/checkout/orders/' + encodeURIComponent(orderId) + '/capture',
        {
          method: 'POST',
          idempotencyKey: `capture-${orderId}`,
          body: '{}',
        },
      );
    } catch {
      // Capture can fail as ALREADY_CAPTURED after a network retry. Re-read the
      // order and only accept it when PayPal reports a completed capture.
      order = await this.request(
        '/v2/checkout/orders/' + encodeURIComponent(orderId),
        {
          method: 'GET',
        },
      );
    }
    const capture = this.captureDetails(order);
    if (
      !capture ||
      capture.status !== 'COMPLETED' ||
      order?.status !== 'COMPLETED'
    ) {
      throw new ConflictException('PayPal payment is not completed');
    }
    const updated = await this.markCaptured(
      payment.id,
      capture,
      order,
      note ?? 'Paid with PayPal',
    );
    return {
      status: 'COMPLETED',
      paymentId: updated.id,
      orderId,
      captureId: capture.id ?? null,
    };
  }

  /**
   * Reconcile an unpaid booking with PayPal before the cleanup job cancels it.
   *
   * - COMPLETED order → mark the booking PAID (lost capture response / power cut).
   * - APPROVED but still capturable → wait, never cancel.
   * - CREATED / VOIDED / expired APPROVED → the customer was not charged.
   * - PayPal unreachable → fail closed: do not cancel this run.
   */
  async reconcileUnpaidBooking(bookingId: string): Promise<{
    paid: boolean;
    safeToCancel: boolean;
    pendingApproval: boolean;
    checkedOrders: number;
  }> {
    if (!this.isConfigured()) {
      return {
        paid: false,
        safeToCancel: false,
        pendingApproval: false,
        checkedOrders: 0,
      };
    }
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        payments: {
          where: { provider: 'PAYPAL' },
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
    });
    if (!booking) {
      return {
        paid: false,
        safeToCancel: true,
        pendingApproval: false,
        checkedOrders: 0,
      };
    }
    if (
      booking.payment === PaymentStatus.PAID ||
      booking.payments.some(
        (payment) => payment.status === PaymentRecordStatus.PAID,
      )
    ) {
      return {
        paid: true,
        safeToCancel: false,
        pendingApproval: false,
        checkedOrders: 0,
      };
    }

    let checkedOrders = 0;
    let pendingApproval = false;
    for (const payment of booking.payments) {
      if (!payment.providerOrderId) continue;
      checkedOrders += 1;
      let order: any;
      try {
        order = await this.getPayPalOrder(payment.providerOrderId);
      } catch (error) {
        this.logger.warn(
          `PayPal reconcile lookup failed for ${payment.providerOrderId}: ${(error as Error).message}`,
        );
        return {
          paid: false,
          safeToCancel: false,
          pendingApproval,
          checkedOrders,
        };
      }
      if (!order) continue;

      if (order.status === 'COMPLETED') {
        const capture = this.captureDetails(order);
        if (!capture || capture.status !== 'COMPLETED') {
          return {
            paid: false,
            safeToCancel: false,
            pendingApproval,
            checkedOrders,
          };
        }
        await this.markCaptured(
          payment.id,
          capture,
          order,
          'Paid with PayPal (reconciled)',
        );
        return {
          paid: true,
          safeToCancel: false,
          pendingApproval: false,
          checkedOrders,
        };
      }

      if (order?.status === 'APPROVED') {
        // PayPal approvals expire after ~3 hours; keep a small safety margin.
        const age = systemNowMs() - new Date(payment.createdAt).getTime();
        if (age < 3.25 * 60 * 60 * 1000) pendingApproval = true;
      }
    }

    return {
      paid: false,
      safeToCancel: !pendingApproval,
      pendingApproval,
      checkedOrders,
    };
  }

  /**
   * OTA money is not direct customer cash. The booking is already marked PAID
   * by the OTA, while this receipt records the net remittance after commission
   * (or the actual gross/commission split) into the company's ledger.
   */
  async recordOtaRemittance(
    bookingId: string,
    dto: {
      netAmount: number;
      grossAmount?: number;
      commissionAmount?: number;
      paidAt?: string;
      reference?: string;
      note?: string;
    },
    actor: AuthenticatedUser,
  ) {
    const canManage =
      actor.role === RoleType.ADMIN ||
      (actor.role === RoleType.OFFICE &&
        !!actor.permissions?.includes('accounting.money.verify'));
    if (!canManage) {
      throw new UnauthorizedException(
        'Only Accounting can record an OTA remittance',
      );
    }
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (
      booking.channel === BookingProvider.WEBSITE ||
      booking.channel === BookingProvider.MANUAL
    ) {
      throw new BadRequestException(
        'Only OTA bookings use the remittance ledger',
      );
    }
    const net = Number(dto.netAmount);
    const gross = dto.grossAmount != null ? Number(dto.grossAmount) : undefined;
    const commission =
      dto.commissionAmount != null
        ? Number(dto.commissionAmount)
        : gross != null
          ? Math.round((gross - net) * 100) / 100
          : undefined;
    if (!Number.isFinite(net) || net <= 0) {
      throw new BadRequestException('Net remittance amount is required');
    }
    if (gross != null && gross + 0.01 < net) {
      throw new BadRequestException('Gross amount cannot be less than net');
    }
    if (commission != null && commission < 0) {
      throw new BadRequestException('Commission cannot be negative');
    }
    const paidAt = dto.paidAt ? new Date(dto.paidAt) : systemNow();
    if (Number.isNaN(paidAt.getTime())) {
      throw new BadRequestException('Invalid remittance date');
    }
    const payment = await this.prisma.bookingPayment.create({
      data: {
        bookingId: booking.id,
        amount: new Prisma.Decimal(net),
        currency: booking.currency,
        method: PaymentMethod.OTA,
        payerType: PayerType.OTA,
        status: PaymentRecordStatus.PAID,
        paidAt,
        grossAmount: gross != null ? new Prisma.Decimal(gross) : undefined,
        commissionAmount:
          commission != null ? new Prisma.Decimal(commission) : undefined,
        confirmedById: actor.id,
        confirmedByName: actor.name ?? actor.email ?? null,
        createdById: actor.id,
        note: [
          booking.channel,
          dto.reference ? `ref ${dto.reference}` : null,
          dto.note ?? null,
        ]
          .filter(Boolean)
          .join(' · '),
      },
    });
    await this.audit.log({
      entityType: 'BookingPayment',
      entityId: payment.id,
      action: 'OTA_REMITTANCE',
      afterData: {
        bookingId: booking.id,
        netAmount: net,
        grossAmount: gross ?? null,
        commissionAmount: commission ?? null,
        paidAt: paidAt.toISOString(),
        reference: dto.reference ?? null,
      } as Prisma.InputJsonValue,
      changedBy: actor.id,
    });
    return payment;
  }

  async verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    event: any,
  ) {
    const webhookId = process.env.PAYPAL_WEBHOOK_ID?.trim();
    if (!webhookId) {
      this.logger.error('PAYPAL_WEBHOOK_ID is not configured');
      throw new ServiceUnavailableException('PayPal webhook is not configured');
    }
    this.assertConfigured();
    const header = (name: string) => {
      const value = headers[name.toLowerCase()];
      return Array.isArray(value) ? value[0] : value;
    };
    const transmissionId = header('paypal-transmission-id');
    const transmissionTime = header('paypal-transmission-time');
    const certUrl = header('paypal-cert-url');
    const authAlgo = header('paypal-auth-algo');
    const transmissionSig = header('paypal-transmission-sig');
    if (
      !transmissionId ||
      !transmissionTime ||
      !certUrl ||
      !authAlgo ||
      !transmissionSig
    ) {
      throw new UnauthorizedException(
        'Missing PayPal webhook signature headers',
      );
    }
    const verification = await this.request<{ verification_status?: string }>(
      '/v1/notifications/verify-webhook-signature',
      {
        method: 'POST',
        body: JSON.stringify({
          auth_algo: authAlgo,
          cert_url: certUrl,
          transmission_id: transmissionId,
          transmission_sig: transmissionSig,
          transmission_time: transmissionTime,
          webhook_id: webhookId,
          webhook_event: event,
        }),
      },
    );
    if (verification.verification_status !== 'SUCCESS') {
      this.logger.warn(
        `PayPal webhook signature rejected: ${rawBody.slice(0, 200)}`,
      );
      throw new UnauthorizedException('Invalid PayPal webhook signature');
    }
    return this.handleWebhookEvent(event);
  }

  private async handleWebhookEvent(event: any) {
    const type = String(event?.event_type ?? '');
    const resource = event?.resource ?? {};
    const related = resource?.supplementary_data?.related_ids ?? {};
    const orderId = related?.order_id ?? null;
    const captureId =
      related?.capture_id ??
      (type === 'PAYMENT.CAPTURE.REFUNDED' ? null : (resource?.id ?? null));
    const payment = await this.prisma.bookingPayment.findFirst({
      where: orderId
        ? { provider: 'PAYPAL', providerOrderId: orderId }
        : captureId
          ? { provider: 'PAYPAL', providerCaptureId: captureId }
          : { id: '__never__' },
    });
    if (!payment) return { received: true, ignored: true };

    if (type === 'PAYMENT.CAPTURE.COMPLETED') {
      const capture: PayPalCapture = {
        id: captureId ?? undefined,
        status: resource?.status,
        amount: resource?.amount,
      };
      if (capture.status === 'COMPLETED') {
        await this.markCaptured(
          payment.id,
          capture,
          event,
          'Paid with PayPal (webhook)',
        );
      }
    } else if (type === 'PAYMENT.CAPTURE.REVERSED') {
      await this.prisma.bookingPayment.update({
        where: { id: payment.id },
        data: {
          status: PaymentRecordStatus.REFUNDED,
          rawPayload: event as Prisma.InputJsonValue,
          note: 'PayPal capture reversed',
        },
      });
      await this.prisma.booking.update({
        where: { id: payment.bookingId },
        data: { payment: PaymentStatus.REFUNDED },
      });
    } else if (type === 'PAYMENT.CAPTURE.DENIED') {
      await this.prisma.bookingPayment.update({
        where: { id: payment.id },
        data: {
          status: PaymentRecordStatus.FAILED,
          rawPayload: event as Prisma.InputJsonValue,
          note: 'PayPal capture denied',
        },
      });
    } else if (type === 'PAYMENT.CAPTURE.REFUNDED') {
      await this.prisma.bookingPayment.update({
        where: { id: payment.id },
        data: {
          status: PaymentRecordStatus.REFUNDED,
          rawPayload: event as Prisma.InputJsonValue,
          note: 'PayPal capture refunded',
        },
      });
      await this.prisma.booking.update({
        where: { id: payment.bookingId },
        data: { payment: PaymentStatus.REFUNDED },
      });
    }
    return { received: true };
  }
}
