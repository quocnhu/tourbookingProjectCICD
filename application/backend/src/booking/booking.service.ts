import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { systemNow, systemNowMs } from '@/common/utils/system-clock.util';
import { randomUUID } from 'node:crypto';
import {
  AssignmentExecutionMode,
  AssignmentOrigin,
  AssignmentStatus,
  Booking,
  BookingProvider,
  BookingStatus,
  PaymentMethod,
  PaymentRecordStatus,
  PaymentStatus,
  PayerType,
  Prisma,
  RoleType,
  TourType,
} from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/audit/audit.service';
import {
  BookingNormalizerService,
  CleanBookingData,
} from '@/parsing/booking-normalizer.service';
import { AssignmentBoardService } from '@/queues/assignment-board.service';
import { AssignmentQueue } from '@/queues/assignment.queue';
import { MailService } from '@/mail/mail.service';
import { DispatchPolicyService } from '@/dispatch-policy/dispatch-policy.service';
import {
  CreateBookingDto,
  CreatePrivateGroupDto,
  CreateWebsiteBookingDto,
  BookingPatchDto,
  CollectBookingPaymentDto,
  ConfirmBookingPaymentDto,
  QueryBookingDto,
  UpdateBookingDto,
  WebsiteQuoteDto,
} from './dto/booking.dto';
import { PaginatedResult } from '@/common/dto/pagination.dto';
import { AuthenticatedUser } from '@/common/interfaces/authenticated-user.interface';
import {
  CANCEL_WINDOW_HOURS,
  cancelDeadline,
} from '@/common/constants/cancellation';
import {
  isUnpaidPayPalBooking,
  unpaidCancelAt,
} from '@/common/utils/unpaid-booking.util';
import { assertCrewAvailableForDates } from '@/common/utils/crew-availability.util';
import {
  buildEmailUpdateData,
  EmailFields,
  hasBookingChanges,
} from './email-merge.util';
import { RAW_DATA_OUTCOME, RawDataOutcome } from '@/raw-data/raw-data.entity';

export type WriteResult =
  | { status: 'SKIPPED'; reason: string; booking?: undefined }
  | { status: 'PROCESSED'; booking?: Booking | null };

/** Minimum name-match confidence before a parsed booking is linked to a Tour. */
const TOUR_MATCH_MIN_SCORE = 0.5;

/**
 * Normalize a tour name for comparison: lowercase, drop the OTA product-code
 * prefix ("107622P19 - ..."), parentheticals ("(Max 10)") and punctuation.
 */
function normalizeTourName(name: string): string {
  return name
    .toLowerCase()
    .replace(/^\s*[a-z0-9]{4,}\s*[-–—:]\s*/i, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Token-set overlap (intersection / smaller set) in the range 0..1. */
function tokenOverlap(a: string, b: string): number {
  const A = new Set(a.split(' ').filter(Boolean));
  const B = new Set(b.split(' ').filter(Boolean));
  if (A.size === 0 || B.size === 0) return 0;
  let common = 0;
  for (const t of A) if (B.has(t)) common += 1;
  return common / Math.min(A.size, B.size);
}

/**
 * Central service for Booking: CRUD (dashboard) + upsert from the pipeline
 * (per the .md step 17), keyed on (source, confirmationCode) — idempotent,
 * re-processing updates rather than duplicating.
 */
@Injectable()
export class BookingService {
  private readonly logger = new Logger(BookingService.name);
  private static readonly CANCELLATION_WINDOW_KEY = 'cancellationWindowHours';

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly normalizer: BookingNormalizerService,
    private readonly board: AssignmentBoardService,
    private readonly assignmentQueue: AssignmentQueue,
    private readonly mail: MailService,
    private readonly dispatchPolicy: DispatchPolicyService,
  ) {}

  // ─── Pipeline upsert (Stage 2) ──────────────────────────────────────────
  /**
   * Apply one parsed email to the Booking table.
   *
   * The booking is keyed on (source, confirmationCode): re-processing the same
   * reference updates the existing row instead of creating a second one.
   *
   * Three kinds of email reach this method:
   *  - CREATE — a new booking, or a re-sent confirmation of a known one
   *  - MODIFY — an amendment: the SAME reference with different details
   *  - CANCEL — the booking was cancelled
   *
   * `created` tells the caller whether the row was INSERTED (true) or UPDATED
   * (false), so the rawData row can be linked as the ORIGIN of the booking or
   * as an AMENDMENT of it.
   */
  async upsert(
    data: CleanBookingData,
    rawDataId?: string,
    actorId?: string,
    createdWho?: string,
    emailDate?: Date,
  ): Promise<{ booking: Booking; created: boolean; outcome: RawDataOutcome }> {
    const bookingRef = data.bookingRef;
    const existing = await this.findExisting(data.source, bookingRef);
    const isAmendment = data.action === 'MODIFY';

    // Auto-populate tourName from tourId if not provided
    let tourName = data.tourName;
    let tourType = data.tourType;
    let tourId = data.tourId;
    if (tourId && (!tourName || !tourType)) {
      const tour = await this.prisma.tour.findUnique({
        where: { id: tourId },
        select: { name: true, type: true },
      });
      if (tour) {
        tourName ??= tour.name;
        tourType ??= tour.type;
      }
    }
    // Reverse: parsed bookings only carry the OTA product name. Match it against
    // the Tours table so the booking is linked to a Tour and the dashboard can
    // show that Tour's Duration (Tour.durationDays). Never guess: below the
    // confidence threshold the booking stays unlinked.
    if (!tourId && tourName) {
      const matched = await this.resolveTourByName(tourName, tourType);
      if (matched) {
        tourId = matched.id;
        tourType ??= matched.type;
        this.logger.log(
          `Linked booking ${bookingRef} to tour "${matched.name}" (name match)`,
        );
      }
    }

    // The parsed values, WITHOUT defaults — an amendment email must only
    // write the fields it actually carried, otherwise a mail that mentions
    // only the new date silently blanks the hotel, the phone and the pax
    // count (see buildEmailUpdateData).
    const parsed: EmailFields = {
      bookingRef,
      source: data.source,
      channel:
        data.channel ??
        this.normalizer.channelForSource(data.source) ??
        BookingProvider.WEBSITE,
      tourId,
      tourName,
      tourType,
      address: data.address,
      latitude: data.latitude,
      longitude: data.longitude,
      startingDate: data.startingDate ? new Date(data.startingDate) : undefined,
      departureTime: data.departureTime,
      customerName: data.customerName,
      hotelName: data.hotelName,
      phone: data.phone,
      mail: data.mail,
      totalPax: data.totalPax,
      paxDetail: data.paxDetail,
      payment: data.payment,
      isNoShow: data.isNoShow,
      noShowReason: data.noShowReason,
      extra: data.extra as unknown as Prisma.InputJsonValue | undefined,
      emailDate: emailDate ?? existing?.emailDate ?? undefined,
    };

    const _createdWho = createdWho ?? (actorId ? undefined : 'Pub-Sub System');

    if (existing) {
      // Ordering guard: an older email must never overwrite newer state —
      // e.g. a stale booking confirmation cannot undo a later cancellation.
      if (
        emailDate &&
        existing.emailDate &&
        emailDate.getTime() < existing.emailDate.getTime()
      ) {
        this.logger.log(
          `Skipped stale email for ${bookingRef}: email ${emailDate.toISOString()} older than applied ${existing.emailDate.toISOString()}`,
        );
        return {
          booking: existing,
          created: false,
          outcome: RAW_DATA_OUTCOME.SKIPPED,
        };
      }

      // State machine — CANCELED is TERMINAL for this confirmation code
      // (standard booking lifecycle: active → CANCELED, no casual reopening).
      // Only a strictly NEWER booking email (rebooking with the same ref)
      // may reactivate it; an email with a missing/older date never can.
      if (
        existing.status === BookingStatus.CANCELED &&
        data.action !== 'CANCEL' &&
        !(
          emailDate &&
          existing.emailDate &&
          emailDate.getTime() > existing.emailDate.getTime()
        )
      ) {
        this.logger.log(
          `Ignored reactivation of canceled booking ${bookingRef}: no newer email date to justify leaving terminal state`,
        );
        return {
          booking: existing,
          created: false,
          outcome: RAW_DATA_OUTCOME.SKIPPED,
        };
      }

      const updateData = this.buildEmailUpdateData(
        parsed,
        existing,
        data.action,
      );
      const changed = hasBookingChanges(
        updateData,
        existing as unknown as Record<string, unknown>,
      );
      const booking = await this.prisma.booking.update({
        where: { id: existing.id },
        data: updateData,
      });
      await this.auditService.log({
        entityType: 'Booking',
        entityId: booking.id,
        action: isAmendment ? 'AMEND_EMAIL' : 'UPSERT_EMAIL',
        // The full before-image, so the audit trail shows WHAT the amendment
        // changed (the old code only stored {source, bookingRef}).
        beforeData: existing,
        afterData: booking,
        changedBy: actorId ?? null,
      });
      if (isAmendment) {
        this.logger.log(
          `Applied amendment to booking ${bookingRef} (${data.source})`,
        );
      }
      await this.linkHotelIfMissing(booking.id);

      // An amendment can move the passenger to another day — the trip it sits
      // on must follow, otherwise the bus keeps the old date.
      if (
        booking.assignmentId &&
        this.dateChanged(existing.startingDate, booking.startingDate)
      ) {
        await this.board.syncDatesFromBookings(booking.assignmentId);
      }

      await this.postWrite(booking);
      return {
        booking,
        created: false,
        outcome: this.outcomeFor(data.action, changed),
      };
    }

    if (isAmendment) {
      // An amendment for a booking we never saw: the email carries the full
      // details, so the booking is created from it and the row becomes the
      // origin of that booking.
      this.logger.warn(
        `Amendment email for unknown booking ${bookingRef} (${data.source}) — created from the amendment`,
      );
    }

    const booking = await this.prisma.booking.create({
      data: {
        ...parsed,
        confirmationCode: data.bookingRef,
        status:
          data.action === 'CANCEL'
            ? BookingStatus.CANCELED
            : (data.status ?? BookingStatus.PENDING),
        // A brand-new booking always carries a usable hotel / phone / pax
        // count — the dashboard and the bus sheet depend on them.
        hotelName: parsed.hotelName ?? '',
        phone: parsed.phone ?? '',
        totalPax: parsed.totalPax ?? 0,
        rawDataId,
        createdWho: _createdWho,
      },
    });
    await this.linkHotelIfMissing(booking.id);
    await this.auditService.log({
      entityType: 'Booking',
      entityId: booking.id,
      action: 'CREATE_EMAIL',
      afterData: booking,
      changedBy: actorId ?? null,
    });
    this.logger.log(`Upserted booking ${booking.bookingRef} (${data.source})`);
    await this.postWrite(booking);
    return {
      booking,
      created: true,
      outcome: RAW_DATA_OUTCOME.CREATED,
    };
  }

  /**
   * What the system did with an email that reached an existing booking.
   *
   *  - CANCEL → the booking was cancelled
   *  - changed → the booking was updated (an amendment, or a corrected
   *    confirmation)
   *  - nothing changed → a re-sent confirmation of a booking we already have
   */
  private outcomeFor(
    action: 'CREATE' | 'MODIFY' | 'CANCEL',
    changed: boolean,
  ): RawDataOutcome {
    if (action === 'CANCEL') return RAW_DATA_OUTCOME.CANCELLED;
    return changed ? RAW_DATA_OUTCOME.UPDATED : RAW_DATA_OUTCOME.UNCHANGED;
  }

  /**
   * Field-level merge for an email-driven update — see `buildEmailUpdateData`
   * (extracted so it can be unit-tested without a database).
   */
  private buildEmailUpdateData(
    parsed: EmailFields,
    existing: Booking,
    action: 'CREATE' | 'MODIFY' | 'CANCEL',
  ): Prisma.BookingUncheckedUpdateInput {
    return buildEmailUpdateData(parsed, existing, action);
  }

  /** True when the departure date moved (both dates known and different). */
  private dateChanged(a?: Date | null, b?: Date | null): boolean {
    if (!a || !b) return false;
    return a.getTime() !== b.getTime();
  }

  /**
   * After writing a booking (new / updated from the pipeline):
   * - CANCELLED booking → remove it from the current trip (if any).
   * - still-valid booking with no trip yet → enqueue auto-assign (Stage 3).
   *   (The worker itself honors the global MANUAL toggle, so every booking is
   *   always enqueued — the mode decision lives in one place: the processor.)
   * EXTENSION POINT (auto/manual): to skip the queue per channel/source (e.g.
   * manual-only channels), add the condition here as needed.
   */
  private async postWrite(booking: Booking) {
    if (booking.status === BookingStatus.CANCELED) {
      await this.board.unassign(booking.id);
      return;
    }
    // An amendment can change the pax count or the tour; keep the bus card and
    // provider/guide summaries in sync instead of leaving a stale total.
    if (booking.assignmentId) {
      await this.board.refreshSummaryForAssignment(booking.assignmentId);
    }
    if (!booking.assignmentId && booking.startingDate) {
      // An unpaid online booking must not occupy a bus or crew. The PayPal
      // capture path re-enqueues the assignment once the money is confirmed.
      if (isUnpaidPayPalBooking(booking)) return;
      if (!booking.lateBooking) {
        const seal = await this.dispatchPolicy.getSealInfo(
          booking.startingDate,
        );
        if (seal.sealed) {
          await this.prisma.booking.update({
            where: { id: booking.id },
            data: { lateBooking: true },
          });
        }
      }
      await this.assignmentQueue.enqueue(booking.id);
    }
  }

  /** Manually create a booking (queue `booking-manual`), still pushed to assignment. */
  async createManual(
    data: Record<string, any>,
    actorId?: string,
  ): Promise<Booking> {
    this.assertNotPastDeparture(data.startingDate);
    const bookingRef =
      data.bookingRef ||
      data.confirmationCode ||
      this.randomBookingRef(data.tourType);

    const existing = await this.prisma.booking.findUnique({
      where: { bookingRef },
    });
    if (existing)
      throw new ConflictException('Booking reference already exists');

    const clean: CleanBookingData = {
      action: 'CREATE',
      bookingRef,
      source: data.source ?? 'manual',
      channel: data.channel ?? BookingProvider.MANUAL,
      tourId: data.tourId,
      tourName: data.tourName,
      tourType: data.tourType,
      address: data.address,
      latitude: data.latitude,
      longitude: data.longitude,
      startingDate: data.startingDate
        ? new Date(data.startingDate + 'T00:00:00.000+07:00').toISOString()
        : undefined,
      departureTime: data.departureTime,
      customerName: data.customerName,
      hotelName: data.hotelName,
      phone: data.phone,
      mail: data.mail,
      totalPax: data.totalPax,
      paxDetail: data.paxDetail,
      payment: data.payment ?? PaymentStatus.PAID,
      isNoShow: data.isNoShow,
      noShowReason: data.noShowReason,
    };
    const { booking } = await this.upsert(
      clean,
      undefined,
      actorId,
      data.createdWho ?? 'Manual Entry',
    );
    if (
      booking.channel === BookingProvider.MANUAL &&
      !booking.parentBookingId
    ) {
      void this.mail.sendBookingConfirmation(booking.id);
    }
    return booking;
  }

  private async findExisting(source: string | undefined, bookingRef: string) {
    if (source && bookingRef) {
      const byKey = await this.prisma.booking.findUnique({
        where: {
          source_confirmationCode: { source, confirmationCode: bookingRef },
        },
      });
      if (byKey) return byKey;
    }
    return this.prisma.booking.findUnique({ where: { bookingRef } });
  }

  /**
   * Loop the Tours table and return the best name match for a parsed OTA tour
   * name, or null when nothing is confident enough (see TOUR_MATCH_MIN_SCORE).
   * A matching `tourType` nudges the score up so same-type tours win ties.
   */
  private async resolveTourByName(
    rawName: string,
    tourType?: TourType,
  ): Promise<{ id: string; name: string; type: TourType } | null> {
    const target = normalizeTourName(rawName);
    if (!target) return null;

    const tours = await this.prisma.tour.findMany({
      select: { id: true, name: true, type: true },
    });

    let best: { id: string; name: string; type: TourType } | null = null;
    let bestScore = 0;
    for (const tour of tours) {
      const norm = normalizeTourName(tour.name);
      if (!norm) continue;
      let score = tokenOverlap(norm, target);
      if (norm === target) score = 1;
      else if (norm.includes(target) || target.includes(norm))
        score = Math.max(score, 0.85);
      if (tourType && tour.type === tourType) score += 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = { id: tour.id, name: tour.name, type: tour.type };
      }
    }
    return bestScore >= TOUR_MATCH_MIN_SCORE ? best : null;
  }

  /**
   * Preview the booking ref for a tour type, so the "Add Booking" form can fill
   * the Booking Ref field as soon as the Tour type is selected.
   *
   * Because the ref is random, the preview and the real ref are two different
   * values — that's fine, the DB commits the real ref at POST time and UNIQUE
   * blocks duplicates.
   */
  async previewBookingRef(tourType?: TourType): Promise<string> {
    return this.randomBookingRef(tourType);
  }

  /**
   * Generates a booking ref: <PRV|GR|MB>-<uuid v4>.
   *
   * On security:
   * - Uses `crypto.randomUUID()` (the OS CSPRNG), NOT `Math.random()` — the
   *   latter is guessable and unacceptable for an identifier. No extra library
   *   needs to be installed.
   * - Keeps the tour type prefix so staff can tell Group/Private at a glance,
   *   and for easier filtering. The prefix is a public constant and carries no
   *   secret information.
   * - 122 random bits: the collision probability is negligible in practical use.
   *
   * `bookingRef` is UNIQUE in the DB (`Booking_bookingRef_key`), so manually
   * entered refs still have a final layer of protection.
   */
  private randomBookingRef(tourType?: TourType): string {
    const prefixCode =
      tourType === TourType.PRIVATE_TOUR
        ? 'PRV'
        : tourType === TourType.GROUP_TOUR
          ? 'GR'
          : 'MB';
    return `${prefixCode}-${randomUUID()}`;
  }

  // ─── CRUD (dashboard) ───────────────────────────────────────────────────
  async findAll(
    query: QueryBookingDto,
    actor: AuthenticatedUser,
  ): Promise<PaginatedResult<any>> {
    const {
      page,
      limit,
      status,
      channel,
      payment,
      unpaid,
      tourId,
      assignmentId,
    } = query;
    const where: any = {};
    if (unpaid) {
      where.channel = BookingProvider.WEBSITE;
      where.payment = PaymentStatus.PENDING;
      where.paymentMethod = PaymentMethod.PAYPAL;
      where.payLater = false;
      where.status = { not: BookingStatus.CANCELED };
    }
    if (status) where.status = status;
    if (channel) where.channel = channel;
    if (payment) where.payment = payment;
    if (tourId) where.tourId = tourId;
    if (assignmentId) where.assignmentId = assignmentId;
    if (actor.role !== RoleType.ADMIN) {
      where.assignment = {
        OR: [{ driverId: actor.id }, { guideId: actor.id }],
      };
    }

    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: {
          tour: {
            select: { id: true, name: true, type: true, durationDays: true },
          },
          parentBooking: { select: { id: true, bookingRef: true } },
          childBookings: {
            select: {
              id: true,
              bookingRef: true,
              totalPax: true,
              assignment: { select: { id: true, code: true, status: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.booking.count({ where }),
    ]);
    return { items, total, page, limit };
  }

  /**
   * The signed-in customer's own bookings. Used by the public "My bookings"
   * page so a customer can finish an unpaid PayPal booking inside the grace
   * window instead of creating a duplicate.
   */
  async findMine(actor: AuthenticatedUser) {
    if (!actor?.id) throw new ForbiddenException('Please sign in');
    const mode = await this.dispatchPolicy.getMode();
    const bookings = await this.prisma.booking.findMany({
      where: { customerUserId: actor.id, parentBookingId: null },
      include: {
        tour: {
          select: {
            id: true,
            name: true,
            slug: true,
            type: true,
            durationDays: true,
            thumbnailUrl: true,
          },
        },
        assignment: { select: { id: true, code: true, status: true } },
        payments: {
          where: { provider: 'PAYPAL' },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            status: true,
            providerOrderId: true,
            providerCaptureId: true,
            amount: true,
            currency: true,
            providerAmount: true,
            providerCurrency: true,
            createdAt: true,
            paidAt: true,
            note: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return bookings.map((booking) => {
      const unpaid = isUnpaidPayPalBooking(booking);
      const cutoffAt = booking.startingDate
        ? this.dispatchPolicy.cutoffFor(
            booking.startingDate,
            mode.cutoffTime,
          )
        : null;
      const autoCancelAt = unpaid
        ? unpaidCancelAt(booking.createdAt, cutoffAt)
        : null;
      return {
        ...booking,
        unpaid,
        autoCancelAt: autoCancelAt?.toISOString() ?? null,
        canRetryPayment: unpaid
          ? systemNowMs() < (autoCancelAt?.getTime() ?? 0)
          : false,
      };
    });
  }

  /**
   * Pay-later step 1: the assigned guide/driver (or Accounting) records that
   * cash was collected. The booking is NOT paid yet.
   */
  async collectBookingPayment(
    id: string,
    dto: CollectBookingPaymentDto,
    actor: AuthenticatedUser,
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: { assignment: { select: { guideId: true, driverId: true } } },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (!booking.payLater) {
      throw new BadRequestException('This booking is not a pay-later booking');
    }
    if (booking.payment === PaymentStatus.PAID) {
      throw new ConflictException('Booking payment is already confirmed');
    }
    const isCrew =
      !!actor?.id &&
      (actor.id === booking.assignment?.guideId ||
        actor.id === booking.assignment?.driverId);
    const canManage =
      actor.role === RoleType.ADMIN ||
      actor.role === RoleType.OFFICE ||
      actor.permissions?.includes('accounting.money.verify') ||
      actor.permissions?.includes('accounting.read');
    if (!isCrew && !canManage) {
      throw new ForbiddenException(
        'Only the assigned crew or Accounting can record this collection',
      );
    }
    if (
      dto.method === PaymentMethod.PAYPAL ||
      dto.method === PaymentMethod.OTA
    ) {
      throw new BadRequestException('Cash or bank transfer is required here');
    }
    const updated = await this.prisma.booking.update({
      where: { id },
      data: {
        paymentCollectedAt: systemNow(),
        paymentCollectedById: actor.id,
        paymentCollectedByName: actor.name ?? actor.email ?? null,
        paymentMethod:
          dto.method ?? booking.paymentMethod ?? PaymentMethod.CASH,
        ...(dto.note ? { paymentNote: dto.note } : {}),
      },
    });
    await this.auditService.log({
      entityType: 'Booking',
      entityId: id,
      action: 'COLLECT_PAYMENT',
      beforeData: booking,
      afterData: updated,
      changedBy: actor.id,
    });
    return updated;
  }

  /**
   * Pay-later step 2: Accounting confirms the money. Only this step marks the
   * booking PAID and writes the receipt row.
   */
  async confirmBookingPayment(
    id: string,
    dto: ConfirmBookingPaymentDto,
    actor: AuthenticatedUser,
  ) {
    const canConfirm =
      actor.role === RoleType.ADMIN ||
      actor.permissions?.includes('accounting.money.verify');
    if (!canConfirm) {
      throw new ForbiddenException('Accounting confirmation is required');
    }
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        assignment: { select: { guideId: true, driverId: true } },
        payments: { where: { status: PaymentRecordStatus.PAID }, take: 1 },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (!booking.payLater) {
      throw new BadRequestException('This booking is not a pay-later booking');
    }
    if (booking.payment === PaymentStatus.PAID) {
      return booking;
    }
    if (
      dto.method === PaymentMethod.PAYPAL ||
      dto.method === PaymentMethod.OTA
    ) {
      throw new BadRequestException('Cash or bank transfer is required here');
    }

    let amount = Number(booking.totalAmount ?? 0);
    if (!amount && booking.tourId && booking.tourType && booking.totalPax > 0) {
      const quote = await this.quoteWebsite(
        booking.tourId,
        booking.tourType,
        booking.totalPax,
      );
      amount = quote.totalAmount;
    }
    if (!amount || amount <= 0) {
      throw new BadRequestException('Booking total is missing');
    }

    const collectedById = booking.paymentCollectedById ?? actor.id;
    const payerType =
      collectedById === booking.assignment?.guideId
        ? PayerType.GUIDE
        : PayerType.STAFF;
    const method = dto.method ?? booking.paymentMethod ?? PaymentMethod.CASH;
    const now = systemNow();

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.booking.update({
        where: { id },
        data: {
          payment: PaymentStatus.PAID,
          paymentMethod: method,
          paymentCollectedAt: booking.paymentCollectedAt ?? now,
          paymentCollectedById: booking.paymentCollectedById ?? actor.id,
          paymentCollectedByName:
            booking.paymentCollectedByName ?? actor.name ?? actor.email ?? null,
          paymentConfirmedAt: now,
          paymentConfirmedById: actor.id,
          paymentConfirmedByName: actor.name ?? actor.email ?? null,
          ...(dto.note ? { paymentNote: dto.note } : {}),
        },
      });
      if (booking.payments.length === 0) {
        await tx.bookingPayment.create({
          data: {
            bookingId: booking.id,
            amount: new Prisma.Decimal(amount),
            currency: booking.currency,
            method,
            payerType,
            status: PaymentRecordStatus.PAID,
            paidAt: now,
            createdById: actor.id,
            confirmedById: actor.id,
            confirmedByName: actor.name ?? actor.email ?? null,
            note: dto.reference
              ? `${dto.note ?? 'Pay-later collected'}; ref ${dto.reference}`
              : (dto.note ?? 'Pay-later collected'),
          },
        });
      }
      return row;
    });

    await this.auditService.log({
      entityType: 'Booking',
      entityId: id,
      action: 'CONFIRM_PAYMENT',
      beforeData: booking,
      afterData: updated,
      changedBy: actor.id,
    });
    // Idempotent: normally already sent when the pay-later booking was created;
    // this retries if that send failed (or the mailbox was not configured yet).
    void this.mail.sendBookingConfirmation(id);
    return updated;
  }

  /** Confirm a late/waiting-list booking by email before it is placed on a bus. */
  async sendLateAcceptedMail(id: string, actor: AuthenticatedUser) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      select: {
        id: true,
        bookingRef: true,
        lateBooking: true,
        status: true,
        mail: true,
      },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (!booking.lateBooking) {
      throw new BadRequestException('Only late bookings can be accepted by mail');
    }
    if (booking.status === BookingStatus.CANCELED) {
      throw new BadRequestException('Canceled bookings cannot be accepted');
    }

    const result = await this.mail.sendBookingConfirmation(id, 'lateAccepted');
    await this.auditService.log({
      entityType: 'Booking',
      entityId: id,
      action: 'LATE_ACCEPTED_MAIL',
      afterData: {
        bookingRef: booking.bookingRef,
        to: booking.mail,
        result,
      },
      changedBy: actor.id,
    });
    return {
      bookingRef: booking.bookingRef,
      recipient: booking.mail,
      ...result,
    };
  }

  /** Re-send the tourist confirmation template after SMTP was fixed or a send failed. */
  async resendBookingConfirmation(id: string, actor: AuthenticatedUser) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      select: {
        id: true,
        bookingRef: true,
        mail: true,
        confirmationEmailSentAt: true,
        channel: true,
      },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    const result = await this.mail.sendBookingConfirmation(id);
    await this.auditService.log({
      entityType: 'Booking',
      entityId: id,
      action: 'RESEND_CONFIRMATION',
      afterData: {
        bookingRef: booking.bookingRef,
        to: booking.mail,
        result,
      },
      changedBy: actor.id,
    });
    return {
      bookingRef: booking.bookingRef,
      recipient: booking.mail,
      ...result,
    };
  }

  async findOne(id: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        tour: true,
        rawData: { select: { payload: true } },
        customerUser: { select: { id: true, name: true, email: true } },
        payments: { orderBy: { createdAt: 'desc' } },
        assignment: {
          select: {
            id: true,
            code: true,
            status: true,
            _count: { select: { bookings: true } },
          },
        },
        parentBooking: { select: { id: true, bookingRef: true } },
        childBookings: {
          select: {
            id: true,
            bookingRef: true,
            totalPax: true,
            assignment: {
              select: { id: true, code: true, status: true, groupRef: true },
            },
          },
          orderBy: { bookingRef: 'asc' },
        },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  /**
   * Server-side website price. The client may display this, but the amount
   * stored on the booking and sent to PayPal always comes from here.
   */
  private async quoteWebsite(
    tourId: string,
    tourType: TourType,
    totalPax: number,
    startingDate?: string | Date,
  ) {
    this.assertNotPastDeparture(startingDate);
    const tour = await this.prisma.tour.findUnique({
      where: { id: tourId },
      select: {
        id: true,
        name: true,
        currency: true,
        durationDays: true,
        adultPrice: true,
        childPrice: true,
        infantPrice: true,
        privateDiscountPercent: true,
        groupDiscountPercent: true,
        promotionStartsAt: true,
        promotionEndsAt: true,
        typePrices: {
          where: { type: tourType },
          select: { adultPrice: true, childPrice: true, infantPrice: true },
        },
        privatePaxPrices: {
          orderBy: { pax: 'asc' },
          select: { pax: true, pricePerPerson: true },
        },
      },
    });
    if (!tour) throw new NotFoundException('Tour not found');

    const typePrice = tour.typePrices[0];
    const source =
      typePrice ??
      (tour.typePrices.length === 0
        ? {
            adultPrice: tour.adultPrice,
            childPrice: tour.childPrice,
            infantPrice: tour.infantPrice,
          }
        : null);
    const privateTier =
      tourType === TourType.PRIVATE_TOUR && tour.privatePaxPrices.length > 0
        ? tour.privatePaxPrices.find((tier) => tier.pax === totalPax)
        : undefined;
    let unit =
      Number(source?.adultPrice ?? 0) ||
      Number(source?.childPrice ?? 0) ||
      Number(source?.infantPrice ?? 0);
    if (privateTier) {
      unit = Number(privateTier.pricePerPerson ?? 0);
    }
    const hasPrivateTiers =
      tourType === TourType.PRIVATE_TOUR && tour.privatePaxPrices.length > 0;
    if (hasPrivateTiers) {
      if (!privateTier || unit <= 0) {
        throw new BadRequestException(
          `Private price for ${totalPax} people is not configured`,
        );
      }
    } else if (!source || unit <= 0) {
      throw new BadRequestException('This tour type is not available');
    }

    const now = systemNowMs();
    const startsAt = tour.promotionStartsAt
      ? new Date(tour.promotionStartsAt).getTime()
      : null;
    const endsAt = tour.promotionEndsAt
      ? new Date(tour.promotionEndsAt).getTime()
      : null;
    const inWindow =
      (startsAt === null || now >= startsAt) &&
      (endsAt === null || now <= endsAt);
    const pct = inWindow
      ? Number(
          tourType === TourType.GROUP_TOUR
            ? (tour.groupDiscountPercent ?? 0)
            : (tour.privateDiscountPercent ?? 0),
        )
      : 0;
    const discountPercent = pct > 0 ? pct : 0;
    const unitPrice =
      Math.round(unit * (1 - discountPercent / 100) * 100) / 100;
    const totalAmount = Math.round(unitPrice * totalPax * 100) / 100;

    const seal = startingDate
      ? await this.dispatchPolicy.getSealInfo(startingDate)
      : null;
    return {
      tourId: tour.id,
      tourName: tour.name,
      tourType,
      totalPax,
      durationDays: Math.max(1, tour.durationDays ?? 1),
      unitPrice,
      discountPercent,
      totalAmount,
      currency: tour.currency || 'VND',
      priceTierPax: privateTier?.pax ?? null,
      privatePaxOptions: tour.privatePaxPrices
        .filter((tier) => Number(tier.pricePerPerson) > 0)
        .map((tier) => tier.pax),
      lateBooking: seal?.sealed ?? false,
      urgentBooking: seal?.urgent ?? false,
      dispatchCutoffAt: seal?.cutoffAt ?? null,
      dispatchCutoffTime: seal?.cutoffTime ?? null,
    };
  }

  websiteQuote(dto: WebsiteQuoteDto) {
    return this.quoteWebsite(
      dto.tourId,
      dto.tourType,
      dto.totalPax,
      dto.startingDate,
    );
  }

  /**
   * Website booking: signed-in users may pay later; anonymous guests may only
   * pay by PayPal before the seat is held. The server computes the total and
   * starts the booking as unpaid; PayPal capture (or Accounting for pay-later)
   * is the only path to PAID.
   */
  async createWebsite(dto: CreateWebsiteBookingDto, actor?: AuthenticatedUser) {
    const isGuest = !actor?.id;
    if (isGuest && dto.payLater) {
      throw new ForbiddenException(
        'Please sign in with your account to use pay later. Guest checkout requires PayPal payment.',
      );
    }
    const quote = await this.quoteWebsite(
      dto.tourId,
      dto.tourType,
      dto.totalPax,
      dto.startingDate,
    );
    const payLater = !!dto.payLater && !isGuest;
    const start = new Date(dto.startingDate);
    if (Number.isNaN(start.getTime())) {
      throw new BadRequestException('Invalid start date');
    }
    const seal = await this.dispatchPolicy.getSealInfo(start);
    if (seal.sealed && !dto.lateBooking) {
      throw new BadRequestException(
        `This departure is closed for normal bookings after ${seal.cutoffTime}. Tick the late-booking option to join the waiting list and get a reply once it is accepted or a seat is confirmed.`,
      );
    }
    const range = this.dispatchPolicy.dayRange(start);
    if (!isGuest) {
      const sameDay = await this.prisma.booking.count({
        where: {
          customerUserId: actor!.id,
          parentBookingId: null,
          status: { not: BookingStatus.CANCELED },
          startingDate: { gte: range.start, lte: range.end },
        },
      });
      if (sameDay >= 3) {
        throw new BadRequestException(
          'Each account can book at most 3 tours for the same date.',
        );
      }
    } else {
      const guestEmail = (dto.mail ?? '').trim().toLowerCase();
      const recentGuests = await this.prisma.booking.count({
        where: {
          customerUserId: null,
          channel: BookingProvider.WEBSITE,
          mail: { equals: guestEmail, mode: 'insensitive' },
          parentBookingId: null,
          status: { not: BookingStatus.CANCELED },
          createdAt: { gte: new Date(systemNowMs() - 24 * 60 * 60 * 1000) },
        },
      });
      if (recentGuests >= 3) {
        throw new BadRequestException(
          'Too many guest bookings were created for this email in the last 24 hours. Please sign in or try again later.',
        );
      }
    }
    const dueAt = new Date(
      start.getTime() + quote.durationDays * 24 * 60 * 60 * 1000,
    );
    const payload = {
      ...dto,
      channel: BookingProvider.WEBSITE,
      source: isGuest ? 'website-guest' : 'website',
      payment: PaymentStatus.PENDING,
      paymentMethod: payLater ? undefined : PaymentMethod.PAYPAL,
      payLater,
      paymentDueAt: payLater ? dueAt : undefined,
      paymentNote: payLater
        ? dto.paymentNote?.trim() ||
          'Collect the remaining payment at the end of the tour.'
        : undefined,
      totalAmount: quote.totalAmount,
      currency: quote.currency,
      customerUserId: actor?.id ?? undefined,
      lateBooking: seal.sealed,
    } as CreateBookingDto & {
      totalAmount: number;
      currency: string;
      customerUserId?: string;
      lateBooking: boolean;
    };
    const booking = await this.create(payload, actor);
    let guestAccessToken: string | undefined;
    if (isGuest) {
      guestAccessToken = await this.issueGuestAccessToken(booking.id);
    }
    // Pay-later bookings are confirmed at creation, so the tourist receives the
    // confirmation template immediately. PayPal bookings get it after capture
    // (see PaymentService.markCaptured), once the payment is actually paid.
    if (payLater && !seal.sealed) {
      void this.mail.sendBookingConfirmation(booking.id);
    }
    return { booking, quote, guestAccessToken };
  }

  private async issueGuestAccessToken(bookingId: string): Promise<string> {
    const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
    const expiresAt = new Date(systemNowMs() + 7 * 24 * 60 * 60 * 1000);
    await this.prisma.booking.update({
      where: { id: bookingId },
      data: { guestAccessToken: token, guestAccessTokenExpiresAt: expiresAt },
    });
    return token;
  }

  async findGuestBooking(token: string) {
    const normalized = (token ?? '').trim();
    if (!normalized) throw new BadRequestException('Missing guest access token');
    const booking = await this.prisma.booking.findUnique({
      where: { guestAccessToken: normalized },
      include: {
        tour: { select: { id: true, name: true, slug: true, type: true, durationDays: true, thumbnailUrl: true } },
        assignment: { select: { id: true, code: true, status: true } },
        payments: {
          where: { provider: 'PAYPAL' },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, status: true, providerOrderId: true, providerCaptureId: true, amount: true, currency: true, providerAmount: true, providerCurrency: true, createdAt: true, paidAt: true, note: true },
        },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (
      booking.guestAccessTokenExpiresAt &&
      booking.guestAccessTokenExpiresAt.getTime() < systemNowMs()
    ) {
      throw new ForbiddenException('This booking link has expired. Please contact support.');
    }
    const mode = await this.dispatchPolicy.getMode();
    const unpaid = isUnpaidPayPalBooking(booking);
    const cutoffAt = booking.startingDate
      ? this.dispatchPolicy.cutoffFor(booking.startingDate, mode.cutoffTime)
      : null;
    const autoCancelAt = unpaid ? unpaidCancelAt(booking.createdAt, cutoffAt) : null;
    return {
      ...booking,
      guestAccessToken: undefined,
      unpaid,
      autoCancelAt: autoCancelAt?.toISOString() ?? null,
      canRetryPayment:
        unpaid &&
        !!autoCancelAt &&
        systemNowMs() <= autoCancelAt.getTime(),
    };
  }

  async create(dto: CreateBookingDto, actor?: AuthenticatedUser) {
    this.assertNotPastDeparture(dto.startingDate);
    this.assertBookingContactFields(dto);
    await this.assertTourTypeOffered(dto.tourId, dto.tourType);
    await this.assertTotalPaxAllowed(dto.tourId, dto.tourType, dto.totalPax);
    // Guard invalid state: ASSIGNED requires a bus. The bookings-table
    // status dropdown used to allow ASSIGNED with assignmentId=null,
    // which hides the row from both Assignments (no bus) and the
    // PENDING unassigned pool. Force PENDING instead.
    if (dto.status === BookingStatus.ASSIGNED) {
      dto = { ...dto, status: BookingStatus.PENDING };
    }

    // The ref sent by the client is only a PREVIEW — two people may preview the
    // same ref and both click save. If that ref collides, issue a new one
    // instead of reporting an error. A hand-typed ref (not matching the
    // pattern) keeps the existing behaviour: report the duplicate.
    const submitted = dto.bookingRef?.trim();
    let bookingRef = submitted || this.randomBookingRef(dto.tourType);
    let booking: Booking | null = null;

    const seal = dto.startingDate
      ? await this.dispatchPolicy.getSealInfo(dto.startingDate)
      : null;
    const hotel = await this.resolveHotelForBooking(
      (dto as any).hotelId,
      dto.hotelName,
    );

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const data: any = {
          ...dto,
          bookingRef,
          lateBooking: !!(seal?.sealed || (dto as any).lateBooking),
          hotelId: hotel?.id ?? null,
          hotelCommissionPercent: hotel?.commissionPercent ?? null,
        };
        if (dto.startingDate) data.startingDate = new Date(dto.startingDate);
        if (!data.payment) {
          data.payment =
            data.channel === BookingProvider.WEBSITE
              ? PaymentStatus.PENDING
              : PaymentStatus.PAID;
        }
        if (data.payLater) data.payment = PaymentStatus.PENDING;
        if (
          !data.totalAmount &&
          data.tourId &&
          data.tourType &&
          Number(data.totalPax) > 0
        ) {
          const quote = await this.quoteWebsite(
            data.tourId,
            data.tourType,
            Number(data.totalPax),
          );
          data.totalAmount = quote.totalAmount;
          data.currency = quote.currency;
        }
        data.createdWho = actor?.name ?? actor?.email ?? 'System';
        booking = await this.prisma.booking.create({ data });
        break;
      } catch (e) {
        const isUniqueViolation = (e as { code?: string })?.code === 'P2002';
        if (
          !isUniqueViolation ||
          !this.looksGenerated(bookingRef) ||
          attempt === 2
        ) {
          throw e;
        }
        this.logger.warn(
          `Booking ref is duplicated, issuing a new ref (attempt ${attempt + 1})`,
        );
        bookingRef = this.randomBookingRef(dto.tourType);
      }
    }
    if (!booking)
      throw new ConflictException('Booking reference already exists');

    if (
      booking.channel === BookingProvider.MANUAL &&
      booking.payment === PaymentStatus.PAID
    ) {
      await this.prisma.bookingPayment.create({
        data: {
          bookingId: booking.id,
          amount: new Prisma.Decimal(Number(booking.totalAmount ?? 0)),
          currency: booking.currency,
          method: booking.paymentMethod ?? PaymentMethod.CASH,
          payerType: PayerType.CUSTOMER,
          status: PaymentRecordStatus.PAID,
          paidAt: systemNow(),
          createdById: actor?.id ?? null,
          note: 'Manual booking received at creation',
        },
      });
    }

    await this.auditService.log({
      entityType: 'Booking',
      entityId: booking.id,
      action: 'CREATE',
      afterData: booking,
    });
    await this.postWrite(booking);
    // Manual/dashboard bookings (not OTA/pub-sub, not group children) get the
    // same tourist confirmation template as website bookings. OTA emails are
    // handled by the OTA/booking source, and the pub-sub path uses upsert().
    if (
      booking.channel === BookingProvider.MANUAL &&
      !booking.parentBookingId
    ) {
      void this.mail.sendBookingConfirmation(booking.id);
    }
    return booking;
  }

  /**
   * Refs generated by the system: <PRV|GR|MB>-<uuid v4>.
   *
   * Matched STRICTLY per RFC 4122 (8-4-4-4-12 hex) so hand-typed refs do not
   * match by accident, and so a future format change does not swallow user
   * refs. The `i` flag allows upper/lower case.
   */
  private looksGenerated(bookingRef: string): boolean {
    return /^(PRV|GR|MB)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      bookingRef,
    );
  }

  /**
   * Email and pax detail are required for every booking created through the
   * API. Parsed-email bookings go through `upsert()` and are not affected.
   */
  private assertNotPastDeparture(value?: string | Date): void {
    if (value == null || value === '') return;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException('Invalid start date');
    }
    if (this.dispatchPolicy.dayKey(date) < this.dispatchPolicy.dayKey(systemNow())) {
      throw new BadRequestException(
        'Past departure dates cannot be booked. Please choose today or a future date.',
      );
    }
  }

  /**
   * A tour type is offered only when at least one of its adult/child/infant
   * prices is greater than zero. All three at zero means the operator does not
   * sell that type, so website/manual bookings must be rejected for it.
   * Tours without per-type rows keep the legacy behaviour.
   */
  private async assertTourTypeOffered(
    tourId: string,
    tourType: TourType,
  ): Promise<void> {
    const typePrices = await this.prisma.tourTypePrice.findMany({
      where: { tourId },
    });
    if (typePrices.length === 0) return;
    const match = typePrices.find((price) => price.type === tourType);
    const offered =
      match != null &&
      [match.adultPrice, match.childPrice, match.infantPrice].some(
        (value) => Number(value) > 0,
      );
    if (!offered) {
      const label =
        tourType === TourType.PRIVATE_TOUR ? 'Private tour' : 'Group tour';
      throw new BadRequestException(`${label} is not available for this tour`);
    }
  }

  private async assertTotalPaxAllowed(
    tourId: string | null | undefined,
    tourType: TourType | null | undefined,
    totalPax: number | null | undefined,
  ): Promise<void> {
    const pax = Number(totalPax ?? 0);
    if (!pax || !tourType) return;
    let max = 12;
    if (tourType === TourType.PRIVATE_TOUR && tourId) {
      const tour = await this.prisma.tour.findUnique({
        where: { id: tourId },
        select: {
          privatePaxPrices: {
            where: { pricePerPerson: { gt: 0 } },
            select: { pax: true },
          },
        },
      });
      const tiers = tour?.privatePaxPrices ?? [];
      if (tiers.length) max = Math.max(...tiers.map((t) => t.pax));
    }
    if (pax > max) {
      throw new BadRequestException(
        `This booking is limited to ${max} people for the selected tour`,
      );
    }
  }

  private assertBookingContactFields(dto: CreateBookingDto): void {
    if (!dto.mail?.trim()) {
      throw new BadRequestException('Email is required');
    }
    if (!dto.paxDetail?.trim()) {
      throw new BadRequestException('Pax detail is required');
    }
  }

  async createPrivateGroup(
    id: string,
    dto: CreatePrivateGroupDto,
    actor?: AuthenticatedUser,
  ) {
    const parent = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        tour: {
          select: {
            id: true,
            name: true,
            type: true,
            durationDays: true,
            requiresGuide: true,
          },
        },
        childBookings: { select: { id: true } },
        assignment: {
          select: {
            id: true,
            code: true,
            status: true,
            _count: { select: { bookings: true } },
          },
        },
      },
    });
    if (!parent) throw new NotFoundException('Booking not found');
    const type = parent.tourType ?? parent.tour?.type ?? null;
    if (type !== TourType.PRIVATE_TOUR) {
      throw new BadRequestException(
        'Only private tour bookings can be split into buses',
      );
    }
    if (parent.parentBookingId) {
      throw new BadRequestException('This booking is already a group child');
    }
    if (parent.childBookings.length > 0) {
      throw new ConflictException('This booking is already split into buses');
    }
    if (!parent.startingDate) {
      throw new BadRequestException('Start date is required before splitting');
    }
    const totalPax = Number(parent.totalPax ?? 0);
    if (totalPax <= 0) {
      throw new BadRequestException('Booking total pax must be greater than 0');
    }
    const buses = dto.buses ?? [];
    if (buses.length === 0) {
      throw new BadRequestException('Add at least one bus');
    }
    const busPaxTotal = buses.reduce(
      (sum, bus) => sum + Number(bus.pax ?? 0),
      0,
    );
    if (busPaxTotal !== totalPax) {
      throw new BadRequestException(
        `Bus pax total (${busPaxTotal}) must equal the booking total pax (${totalPax})`,
      );
    }

    let detachAssignmentId: string | null = null;
    if (parent.assignmentId) {
      const assignment = parent.assignment;
      const removableStatuses: AssignmentStatus[] = [
        AssignmentStatus.PENDING,
        AssignmentStatus.DRAFT_ASSIGNED,
        AssignmentStatus.TRANSFERRED,
      ];
      if (
        !assignment ||
        !removableStatuses.includes(assignment.status) ||
        (assignment._count?.bookings ?? 0) > 1
      ) {
        throw new BadRequestException(
          'This booking is already on a dispatched/shared bus — remove it from that bus first',
        );
      }
      detachAssignmentId = assignment.id;
    }

    const userIds = [
      ...new Set(
        buses
          .map((bus) => bus.guideId)
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    if (userIds.length > 0) {
      const users = await this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, role: true },
      });
      const roleById = new Map(users.map((user) => [user.id, user.role]));
      for (const bus of buses) {
        if (bus.guideId && roleById.get(bus.guideId) !== RoleType.TOUR_GUIDE) {
          throw new BadRequestException(
            'The selected guide is not a tour guide',
          );
        }
      }
    }

    const durationDays = parent.tour?.durationDays ?? 1;
    const startDate = new Date(parent.startingDate);
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + Math.max(0, durationDays - 1));

    const selectedGuides = new Set<string>();
    for (const bus of buses) {
      const guideId = bus.guideId ?? null;
      if (guideId && selectedGuides.has(guideId)) {
        throw new BadRequestException(
          'The same guide cannot take two buses on the same tour date',
        );
      }
      if (guideId) selectedGuides.add(guideId);
      await assertCrewAvailableForDates(
        this.prisma,
        guideId,
        null,
        startDate,
        endDate,
        detachAssignmentId ?? undefined,
      );
    }

    const executionMode =
      parent.tour?.requiresGuide === false
        ? AssignmentExecutionMode.COMPANY_DRIVER_ONLY
        : AssignmentExecutionMode.COMPANY_GUIDED;
    const existing = await this.prisma.assignment.findMany({
      where: { code: { startsWith: 'Priv Bus -' } },
      select: { code: true },
    });
    const numbers = existing
      .map((row) => parseInt((row.code ?? '').split('-')[1]?.trim() ?? '0', 10))
      .filter((value) => !Number.isNaN(value));
    let nextNumber = numbers.length ? Math.max(...numbers) + 1 : 1;
    const actorName = actor?.name ?? actor?.email ?? 'Operator';
    const tourName = parent.tourName ?? parent.tour?.name ?? null;

    const created = await this.prisma.$transaction(async (tx) => {
      if (detachAssignmentId) {
        await tx.booking.update({
          where: { id: parent.id },
          data: {
            assignmentId: null,
            paxSequence: 0,
            status: BookingStatus.PENDING,
          },
        });
        await tx.assignment.delete({ where: { id: detachAssignmentId } });
      }
      const rows: Array<{ assignmentId: string; bookingRef: string }> = [];
      for (let index = 0; index < buses.length; index += 1) {
        const bus = buses[index];
        const busPax = Number(bus.pax ?? 0);
        const code = `Priv Bus - ${nextNumber++}`;
        const bookingRef = `${parent.bookingRef}-B${index + 1}`;
        const assignment = await tx.assignment.create({
          data: {
            code,
            startDate,
            endDate,
            status: AssignmentStatus.PENDING,
            origin: AssignmentOrigin.MANUAL,
            executionMode,
            groupRef: parent.bookingRef,
            tourType: type,
            tourName,
            durationDays,
            totalPax: busPax,
            guideId:
              executionMode === AssignmentExecutionMode.COMPANY_DRIVER_ONLY
                ? null
                : (bus.guideId ?? null),
            createdWho: actorName,
            tripNotes:
              bus.note?.trim() || `Private group bus for ${parent.bookingRef}`,
          },
        });
        const child = await tx.booking.create({
          data: {
            bookingRef,
            channel: parent.channel,
            status: BookingStatus.ASSIGNED,
            tourId: parent.tourId,
            source: 'private-group',
            startingDate: parent.startingDate,
            departureTime: parent.departureTime,
            customerName: parent.customerName,
            hotelName: parent.hotelName,
            phone: parent.phone,
            mail: parent.mail,
            address: parent.address,
            latitude: parent.latitude,
            longitude: parent.longitude,
            totalPax: busPax,
            paxDetail: parent.paxDetail,
            tourType: type,
            tourName,
            payment: PaymentStatus.PAID,
            totalAmount: new Prisma.Decimal(0),
            currency: parent.currency,
            notes: `Group child of ${parent.bookingRef}${bus.note ? ` — ${bus.note}` : ''}`,
            createdWho: actorName,
            assignmentId: assignment.id,
            paxSequence: 1,
            parentBookingId: parent.id,
          },
        });
        rows.push({
          assignmentId: assignment.id,
          bookingRef: child.bookingRef,
        });
      }
      return rows;
    });

    await this.auditService.log({
      entityType: 'Booking',
      entityId: id,
      action: 'SPLIT_PRIVATE_GROUP',
      afterData: { parentRef: parent.bookingRef, buses: created },
      changedBy: actor?.id,
    });

    return this.findOne(id);
  }

  async update(id: string, dto: UpdateBookingDto, actor?: AuthenticatedUser) {
    const before = await this.findOne(id);
    if (dto.startingDate != null) {
      this.assertNotPastDeparture(dto.startingDate);
    }
    await this.assertTotalPaxAllowed(
      dto.tourId ?? before.tourId,
      dto.tourType ?? before.tourType,
      dto.totalPax ?? before.totalPax,
    );

    // Check if booking is locked due to tour report submission
    if (before.assignmentId) {
      const assignment = await this.prisma.assignment.findUnique({
        where: { id: before.assignmentId },
        include: { tourReport: true },
      });
      const locked =
        assignment?.tourReport?.status === 'SUBMITTED' ||
        assignment?.tourReport?.status === 'VERIFIED';
      if (locked && actor?.role !== RoleType.ADMIN) {
        throw new BadRequestException(
          'This booking is locked because the tour report has been submitted for verification. Only an administrator can change it; accounting can unlock it by rejecting the report.',
        );
      }
    }

    // The override flag is a command, not a booking field.
    const { overrideCancelWindow, ...dtoFields } = dto;

    // A booking can only be cancelled while the tour is still more than
    // CANCEL_WINDOW_HOURS away. Inside the window the operator is already
    // committed, so the cancellation needs an explicit admin override.
    if (
      dto.status === BookingStatus.CANCELED &&
      before.status !== BookingStatus.CANCELED
    ) {
      await this.assertCancelAllowed(before, overrideCancelWindow, actor);
    }

    const data: any = { ...dtoFields };

    if (dto.hotelId !== undefined) {
      const hotel = await this.resolveHotelForBooking(
        dto.hotelId,
        dto.hotelName ?? before.hotelName,
      );
      data.hotelId = hotel?.id ?? null;
      data.hotelCommissionPercent = hotel?.commissionPercent ?? null;
    } else if (dto.hotelName !== undefined) {
      const hotel = await this.resolveHotelForBooking(null, dto.hotelName);
      data.hotelId = hotel?.id ?? null;
      data.hotelCommissionPercent = hotel?.commissionPercent ?? null;
    }

    if (dto.startingDate) data.startingDate = new Date(dto.startingDate);
    // Never persist orphan ASSIGNED: a hand-flipped ASSIGNED without a bus
    // used to hide the row from both tables. Coerce to PENDING and let the
    // assign pipeline (or Reassign) set ASSIGNED together with assignmentId.
    // No throw here — the bookings-table dropdown fires this on every change,
    // throwing broke the manual flow.
    if (data.status === BookingStatus.ASSIGNED && !before.assignmentId) {
      data.status = BookingStatus.PENDING;
    }
    const booking = await this.prisma.booking.update({ where: { id }, data });
    await this.auditService.log({
      entityType: 'Booking',
      entityId: id,
      action: 'UPDATE',
      beforeData: before,
      afterData: booking,
    });
    await this.postWrite(booking);
    return booking;
  }

  /** Find the Hotel record for a booking — explicit id first, then name match. */
  private async resolveHotelForBooking(
    hotelId?: string | null,
    hotelName?: string | null,
  ) {
    const id = (hotelId ?? '').trim();
    if (id) {
      const hotel = await this.prisma.hotel.findFirst({
        where: { id, isActive: true },
      });
      if (!hotel) {
        throw new BadRequestException('Hotel not found or inactive');
      }
      return hotel;
    }
    const name = (hotelName ?? '').trim();
    if (!name) return null;
    return this.prisma.hotel.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        isActive: true,
      },
    });
  }

  /** Email/manual upsert path: link the hotel by name when no id was sent. */
  private async linkHotelIfMissing(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: { id: true, hotelId: true, hotelName: true },
    });
    if (!booking || booking.hotelId) return;
    const name = booking.hotelName?.trim();
    if (!name) return;
    const hotel = await this.prisma.hotel.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        isActive: true,
      },
    });
    if (!hotel) return;
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: {
        hotelId: hotel.id,
        hotelCommissionPercent: hotel.commissionPercent,
      },
    });
  }

  /**
   * Guard the cancellation window (dynamic SystemSetting).
   *
   * The tour may only be cancelled while it departs more than the configured
   * number of hours from now — inside the window the vehicle, the guide and
   * the tickets are already committed. An administrator may still cancel
   * (supplier cancellation, no-show, goodwill), but the override is recorded
   * in the audit trail.
   */
  private async assertCancelAllowed(
    booking: Booking,
    override: boolean | undefined,
    actor?: AuthenticatedUser,
  ) {
    const hours = await this.getCancellationWindowHours();
    const deadline = cancelDeadline(booking.startingDate, hours);
    // Unknown departure date → the window cannot be evaluated → allow.
    if (!deadline) return;
    // Still inside the window → nothing to override.
    if (systemNowMs() <= deadline.getTime()) return;

    // The window is closed.
    if (!override) {
      throw new BadRequestException(
        `Cancellation window closed — ${booking.bookingRef} departs on ${booking.startingDate!.toISOString()} and can only be cancelled more than ${hours}h before departure (deadline ${deadline.toISOString()}).`,
      );
    }
    if (actor?.role !== RoleType.ADMIN) {
      throw new ForbiddenException(
        'Only an administrator can cancel a booking inside the cancellation window',
      );
    }
  }

  /** Current cancellation window in hours (dynamic, default 24). */
  async getCancellationWindowHours(): Promise<number> {
    const row = await this.prisma.systemSetting.upsert({
      where: { key: BookingService.CANCELLATION_WINDOW_KEY },
      update: {},
      create: {
        key: BookingService.CANCELLATION_WINDOW_KEY,
        value: String(CANCEL_WINDOW_HOURS),
      },
    });
    const hours = Number(row.value);
    if (!Number.isFinite(hours) || hours < 0 || hours > 720) {
      return CANCEL_WINDOW_HOURS;
    }
    return Math.round(hours);
  }

  async updateCancellationWindow(
    hours: number,
    actorId?: string | null,
  ): Promise<{ hours: number }> {
    const before = { hours: await this.getCancellationWindowHours() };
    if (!Number.isFinite(hours) || hours < 0 || hours > 720) {
      throw new BadRequestException(
        'Cancellation window must be between 0 and 720 hours',
      );
    }
    const value = String(Math.round(hours));
    await this.prisma.systemSetting.upsert({
      where: { key: BookingService.CANCELLATION_WINDOW_KEY },
      update: { value },
      create: { key: BookingService.CANCELLATION_WINDOW_KEY, value },
    });
    const after = { hours: Number(value) };
    await this.auditService.log({
      entityType: 'SystemSetting',
      entityId: BookingService.CANCELLATION_WINDOW_KEY,
      action: 'UPDATE_CANCELLATION_WINDOW',
      beforeData: before,
      afterData: after,
      changedBy: actorId ?? null,
    });
    return after;
  }

  /**
   * A guide/driver may only edit the notes of bookings that belong to a trip
   * they are responsible for. Admin/Office have `booking.update` and skip this
   * check.
   */
  private async assertCanPatchBookings(
    bookingIds: string[],
    actor: AuthenticatedUser,
  ) {
    if (actor.permissions?.includes('booking.update')) return;

    const bookings = await this.prisma.booking.findMany({
      where: { id: { in: bookingIds } },
      select: { id: true, assignmentId: true },
    });
    if (bookings.length !== bookingIds.length) {
      throw new NotFoundException('Booking not found');
    }

    const assignmentIds = [
      ...new Set(
        bookings.map((b) => b.assignmentId).filter((v): v is string => !!v),
      ),
    ];
    if (assignmentIds.length === 0) {
      throw new ForbiddenException(
        'Booking is not assigned to a bus yet, so it cannot be edited',
      );
    }

    const owned = await this.prisma.assignment.findMany({
      where: {
        id: { in: assignmentIds },
        OR: [{ guideId: actor.id }, { driverId: actor.id }],
      },
      select: { id: true },
    });
    const ownedIds = new Set(owned.map((a) => a.id));
    const blocked = assignmentIds.filter((id) => !ownedIds.has(id));
    if (blocked.length > 0) {
      throw new ForbiddenException(
        'You can only edit the notes of bookings on trips you are responsible for',
      );
    }
  }

  /** Quickly update the notes of many bookings at once (Dispatch Board). */
  async updateBatch(items: BookingPatchDto[], actor: AuthenticatedUser) {
    if (items.length === 0) return [];
    await this.assertCanPatchBookings(
      items.map((i) => i.id),
      actor,
    );

    // Check for locked bookings (tour report submitted for verification)
    const bookings = await this.prisma.booking.findMany({
      where: { id: { in: items.map((i) => i.id) } },
      include: { assignment: { include: { tourReport: true } } },
    });
    for (const booking of bookings) {
      const locked =
        booking.assignment?.tourReport?.status === 'SUBMITTED' ||
        booking.assignment?.tourReport?.status === 'VERIFIED';
      if (locked && actor?.role !== RoleType.ADMIN) {
        throw new BadRequestException(
          `Booking ${booking.bookingRef} is locked because the tour report has been submitted for verification. Only an administrator can change it; accounting can unlock it by rejecting the report.`,
        );
      }
    }

    const updated = await this.prisma.$transaction(
      items.map((item) =>
        this.prisma.booking.update({
          where: { id: item.id },
          data: {
            ...(item.notes !== undefined ? { notes: item.notes } : {}),
          },
        }),
      ),
    );
    await this.auditService.log({
      entityType: 'Booking',
      entityId: items.map((i) => i.id).join(','),
      action: 'UPDATE_BATCH',
      afterData: { count: items.length },
      changedBy: actor.id,
    });
    for (const b of updated) await this.postWrite(b);
    return updated;
  }

  async remove(id: string, actor?: AuthenticatedUser) {
    const booking = await this.findOne(id);
    if (booking.assignmentId) {
      const assignment = await this.prisma.assignment.findUnique({
        where: { id: booking.assignmentId },
        select: { tourReport: { select: { status: true } } },
      });
      const locked =
        assignment?.tourReport?.status === 'SUBMITTED' ||
        assignment?.tourReport?.status === 'VERIFIED';
      if (locked && actor?.role !== RoleType.ADMIN) {
        throw new BadRequestException(
          'This booking is locked because the tour report has been submitted for verification. Only an administrator can delete it; accounting can unlock it by rejecting the report.',
        );
      }
    }
    const assignmentId = booking.assignmentId;
    await this.prisma.booking.delete({ where: { id } });
    if (assignmentId) {
      await this.board.cleanupAssignmentIfEmpty(assignmentId);
    }
    await this.auditService.log({
      entityType: 'Booking',
      entityId: id,
      action: 'DELETE',
      beforeData: {
        bookingRef: booking.bookingRef,
        payments: (booking.payments ?? []).map((payment) => ({
          id: payment.id,
          method: payment.method,
          payerType: payment.payerType,
          status: payment.status,
          provider: payment.provider,
          providerOrderId: payment.providerOrderId,
          providerCaptureId: payment.providerCaptureId,
          amount: payment.amount,
          currency: payment.currency,
          paidAt: payment.paidAt,
          note: payment.note,
        })),
      } as Prisma.InputJsonValue,
    });
    return { message: 'Booking deleted' };
  }
}
