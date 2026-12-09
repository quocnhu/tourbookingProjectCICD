import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { systemNow, systemNowMs } from '@/common/utils/system-clock.util';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/audit/audit.service';
import {
  AssignBookingsDto,
  ConfirmPartnerHandoffDto,
  CreateAssignmentDto,
  FinalizeAssignmentDto,
  QueryAssignmentDto,
  ReturnPartnerHandoffDto,
  SubmitTourReportDto,
  UpdateAssignmentDto,
  UpdateAssignmentStatusDto,
  UpdateDispatchWindowDto,
  UpdatePickupReminderModeDto,
  UpdateRecallCutoffDto,
  VerifyTourReportDto,
} from './dto/assignment.dto';
import { PaginatedResult } from '@/common/dto/pagination.dto';
import {
  AssignmentExecutionMode,
  AssignmentOrigin,
  AssignmentStatus,
  BookingProvider,
  BookingStatus,
  DriverType,
  FeeFlowType,
  GuideHoldStatus,
  GuideType,
  LeaveStatus,
  MoneyPayeeType,
  NotificationType,
  PartnerHandoffStatus,
  PartnerMoneyFlow,
  PaymentMethod,
  PaymentStatus,
  PickupReminderMode,
  Prisma,
  RoleType,
  TourReportSource,
  TransportRequestStatus,
} from '@prisma/client';
import { AuthenticatedUser } from '@/common/interfaces/authenticated-user.interface';
import { AssignmentBoardService } from '@/queues/assignment-board.service';
import { NotificationService } from '@/notifications/notification.service';
import { NotificationsGateway } from '@/notifications/notifications.gateway';
import { STORAGE } from '@/storage';
import type { FileStorage } from '@/storage';
import { DriveService } from '@/drive/drive.service';
import { MailService } from '@/mail/mail.service';
import {
  MAIL_LOGIN_CONFIRM_NOTE,
  MAIL_LOGIN_DETAIL_NOTE,
} from '@/mail/transport-alert.template';
import type { TransportAlertDetail } from '@/mail/transport-alert.template';
import { formatMailDateTime, formatMailPickup } from '@/mail/mail-format.util';
import { GuideConfirmationService } from '@/guide-confirmation/guide-confirmation.service';
import { TransportRequestsService } from '@/transport-requests/transport-requests.service';
import {
  DEFAULT_DISPATCH_OPEN,
  DISPATCH_OPEN_KEY,
  DispatchPolicyService,
} from '@/dispatch-policy/dispatch-policy.service';
import {
  pendingEvidenceKey,
  userStorageDir,
} from '@/common/utils/storage-key.util';
import { isUnpaidPayPalBooking } from '@/common/utils/unpaid-booking.util';
import {
  assertCrewAvailableForDates as assertCrewAvailable,
  hcmEndOfDay,
  hcmStartOfDay,
} from '@/common/utils/crew-availability.util';

type DispatchMailAssignment = {
  id: string;
  code?: string | null;
  tourName?: string | null;
  startDate: Date | string;
  totalPax?: number | null;
  guideId?: string | null;
  driverId?: string | null;
  providerId?: string | null;
  pickupInfo?: unknown;
  bookings?: Array<{
    bookingRef?: unknown;
    customerName?: unknown;
    hotelName?: unknown;
    address?: unknown;
  }> | null;
  guide?: { name?: string | null } | null;
  driver?: { name?: string | null } | null;
  vehicle?: { plateNumber?: string | null } | null;
  provider?: { name?: string | null } | null;
};

/** Dispatch Board: allows looking back N days. Must match
 *  isOutsideLoadedWindow in frontend/components/dispatch-board/index.tsx. */
const BOARD_LOOKBACK_DAYS = 30;

/** Recall (DISPATCHED → PENDING) is locked after this time on the departure day. */
const RECALL_CUTOFF_KEY = 'recallCutoffTime';
const DEFAULT_RECALL_CUTOFF = '06:00';
const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

@Injectable()
export class AssignmentsService {
  private readonly logger = new Logger(AssignmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly board: AssignmentBoardService,
    private readonly notificationService: NotificationService,
    private readonly gateway: NotificationsGateway,
    @Inject(STORAGE) private readonly storage: FileStorage,
    private readonly drive: DriveService,
    private readonly mail: MailService,
    private readonly dispatchPolicy: DispatchPolicyService,
    private readonly guideConfirmation: GuideConfirmationService,
    private readonly transportRequests: TransportRequestsService,
  ) {}

  private include = {
    bookings: {
      orderBy: { paxSequence: 'asc' as const },
      include: {
        tour: { select: { adultPrice: true } },
        movedFromBus: {
          select: {
            code: true,
            vehicle: { select: { plateNumber: true } },
          },
        },
      },
    },
    vehicle: true,
    provider: true,
    driver: {
      select: {
        id: true,
        name: true,
        email: true,
        driverProfile: { select: { type: true } },
        provider: { select: { id: true, name: true, isCompany: true } },
      },
    },
    guide: {
      select: {
        id: true,
        name: true,
        email: true,
        guideProfile: { select: { type: true } },
      },
    },
    reportVerifier: { select: { id: true, name: true, email: true } },
    partner: {
      select: {
        id: true,
        name: true,
        contactName: true,
        phone: true,
        email: true,
        isActive: true,
      },
    },
    tourReport: true,
    // Accounting Watermark: the export periods that already contain this trip.
    // Only non-voided periods count as Paid — a voided period re-opens the
    // trip for export, so it must not keep the Paid tag.
    paymentLines: {
      where: { period: { voidedAt: null } },
      select: {
        id: true,
        tourDate: true,
        periodId: true,
        payableToId: true,
        payableTo: { select: { id: true, name: true } },
      },
    },
  };

  async findBoard(actor: AuthenticatedUser) {
    const startOfToday = systemNow();
    startOfToday.setHours(0, 0, 0, 0);

    // Cap at 90 days ahead to avoid loading months of future data
    const maxDate = new Date(startOfToday);
    maxDate.setDate(maxDate.getDate() + 90);

    // Look back 30 days so completed trips stay visible.
    const minDate = new Date(startOfToday);
    minDate.setDate(minDate.getDate() - BOARD_LOOKBACK_DAYS);

    const where: any = {
      // Do not filter COMPLETED/CANCELED: finished trips must stay visible so past
      // days can be looked up. The frontend filters by the selected date.
      //
      // The board shows trips running / not yet run as of today:
      // - started before today but still running through today (multi-day),
      // - starting today,
      // - or starting within the next 90 days.
      startDate: { lte: maxDate },
      endDate: { gte: minDate },
    };
    // Provider/crew roles only see their own data.
    if (actor.role !== RoleType.ADMIN && actor.role !== RoleType.OFFICE) {
      if (actor.role === RoleType.TRANSPORT_PROVIDER) {
        where.providerId = actor.providerId;
      } else {
        where.OR = [{ driverId: actor.id }, { guideId: actor.id }];
      }
    }

    const items = await this.prisma.assignment.findMany({
      where,
      include: this.include,
      // Stable order: startDate first, then immutable tie-breakers.
      // startDate-only ordering is non-deterministic for same-day buses —
      // Postgres returns equal-startDate rows in arbitrary (physical) order,
      // so any update (edit, submit to accounting) reshuffled top/under.
      orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });

    return items.map((a) => {
      const card = this.decorateBoardCard(a);
      delete card.pickupInfo;
      delete card.pickups;
      delete card.latitude;
      delete card.longitude;
      return card;
    });
  }

  /** List of guides + drivers (User table) so the admin can swap crew on the Dispatch Board.
   *  `assignments` includes every non-canceled trip (COMPLETED included) so the
   *  card can apply the same one-person-per-HCM-day rule as the backend.
   *  `isBusy` is the same rule for today only; the crew on the current card is
   *  still selectable because the frontend ignores that card's own trip.
   *  leaves/holds are returned so the UI can show and block them. */
  async getBoardCrew() {
    const startOfToday = hcmStartOfDay(systemNow());
    const endOfToday = hcmEndOfDay(systemNow());

    const active = await this.prisma.assignment.findMany({
      where: {
        status: { not: AssignmentStatus.CANCELED },
        endDate: { gte: startOfToday },
      },
      select: {
        id: true,
        code: true,
        status: true,
        startDate: true,
        endDate: true,
        guideId: true,
        driverId: true,
      },
    });
    const onToday = active.filter(
      (a) => a.startDate <= endOfToday && a.endDate >= startOfToday,
    );
    const busyGuides = new Set(
      onToday.map((a) => a.guideId).filter((x): x is string => !!x),
    );
    const busyDrivers = new Set(
      onToday.map((a) => a.driverId).filter((x): x is string => !!x),
    );
    const guideTrips = new Map<string, typeof active>();
    const driverTrips = new Map<string, typeof active>();
    for (const trip of active) {
      if (trip.guideId) {
        const rows = guideTrips.get(trip.guideId) ?? [];
        rows.push(trip);
        guideTrips.set(trip.guideId, rows);
      }
      if (trip.driverId) {
        const rows = driverTrips.get(trip.driverId) ?? [];
        rows.push(trip);
        driverTrips.set(trip.driverId, rows);
      }
    }

    const leaveMap = await this.fetchLeaveMap();
    const holds = await this.prisma.guideHold.findMany({
      where: {
        status: GuideHoldStatus.ACTIVE,
        endDate: { gte: startOfToday },
      },
      select: {
        id: true,
        guideId: true,
        startDate: true,
        endDate: true,
        note: true,
      },
      orderBy: { startDate: 'asc' },
    });
    const holdMap = new Map<string, typeof holds>();
    for (const hold of holds) {
      const rows = holdMap.get(hold.guideId) ?? [];
      rows.push(hold);
      holdMap.set(hold.guideId, rows);
    }

    const users = await this.prisma.user.findMany({
      where: {
        isActive: true,
        role: { in: [RoleType.TOUR_GUIDE, RoleType.DRIVER] },
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        guideProfile: { select: { type: true, languages: true, rating: true } },
        driverProfile: { select: { type: true, rating: true } },
        provider: { select: { id: true, name: true, isCompany: true } },
      },
      orderBy: { name: 'asc' },
    });

    const guides = users
      .filter((u) => u.role === RoleType.TOUR_GUIDE)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        type: u.guideProfile?.type ?? GuideType.FREELANCE,
        languages: u.guideProfile?.languages ?? [],
        rating: u.guideProfile?.rating ?? null,
        isBusy: busyGuides.has(u.id),
        assignments: guideTrips.get(u.id) ?? [],
        leaves: leaveMap.get(u.id) ?? [],
        holds: holdMap.get(u.id) ?? [],
      }));
    const drivers = users
      .filter((u) => u.role === RoleType.DRIVER)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        driverType: u.driverProfile?.type ?? DriverType.COMPANY,
        rating: u.driverProfile?.rating ?? null,
        provider: u.provider
          ? {
              id: u.provider.id,
              name: u.provider.name,
              isCompany: u.provider.isCompany,
            }
          : null,
        isBusy: busyDrivers.has(u.id),
        assignments: driverTrips.get(u.id) ?? [],
        leaves: leaveMap.get(u.id) ?? [],
      }));

    return { guides, drivers };
  }

  /** Map userId → list of leaves (PENDING/APPROVED), shared by the crew helpers. */
  private async fetchLeaveMap() {
    const leaves = await this.prisma.userLeave.findMany({
      where: { status: { in: [LeaveStatus.PENDING, LeaveStatus.APPROVED] } },
      select: {
        id: true,
        userId: true,
        startDate: true,
        endDate: true,
        status: true,
      },
      orderBy: { startDate: 'asc' },
    });
    const map = new Map<string, typeof leaves>();
    for (const l of leaves) {
      const arr = map.get(l.userId) ?? [];
      arr.push(l);
      map.set(l.userId, arr);
    }
    return map;
  }

  /** Availability schedule of a guide/driver in the range [from, to] (both ends inclusive). */
  async getCrewAvailability(from: Date, to: Date) {
    // Cap date range to 90 days max
    const maxSpan = new Date(from);
    maxSpan.setDate(maxSpan.getDate() + 90);
    const effectiveTo = to > maxSpan ? maxSpan : to;

    const assignments = await this.prisma.assignment.findMany({
      where: {
        status: { not: AssignmentStatus.CANCELED },
        startDate: { lte: effectiveTo },
        endDate: { gte: from },
        OR: [{ guideId: { not: null } }, { driverId: { not: null } }],
      },
      select: {
        id: true,
        code: true,
        tourName: true,
        status: true,
        startDate: true,
        endDate: true,
        guideId: true,
        driverId: true,
        vehicle: { select: { plateNumber: true } },
        // Paid mark: any non-voided export period containing this trip.
        // moneyVerifiedAt = locked by Accounting but not yet exported → Unpaid.
        tourReport: {
          select: { moneyVerifiedAt: true, moneyPayableToId: true },
        },
        paymentLines: {
          where: { period: { voidedAt: null } },
          select: {
            id: true,
            payableToId: true,
            payableTo: { select: { id: true, name: true } },
            period: { select: { id: true, fromDate: true, toDate: true } },
          },
        },
      },
      orderBy: { startDate: 'asc' },
    });

    const byGuide = new Map<string, typeof assignments>();
    const byDriver = new Map<string, typeof assignments>();
    for (const a of assignments) {
      if (a.guideId) {
        const arr = byGuide.get(a.guideId) ?? [];
        arr.push(a);
        byGuide.set(a.guideId, arr);
      }
      if (a.driverId) {
        const arr = byDriver.get(a.driverId) ?? [];
        arr.push(a);
        byDriver.set(a.driverId, arr);
      }
    }

    const users = await this.prisma.user.findMany({
      where: {
        isActive: true,
        role: { in: [RoleType.TOUR_GUIDE, RoleType.DRIVER] },
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        guideProfile: { select: { type: true, rating: true } },
        driverProfile: { select: { type: true, rating: true } },
        provider: { select: { id: true, name: true, isCompany: true } },
      },
      orderBy: { name: 'asc' },
    });

    const toMember = (a: (typeof assignments)[number]) => ({
      id: a.id,
      code: a.code,
      tourName: a.tourName,
      status: a.status,
      startDate: a.startDate,
      endDate: a.endDate,
      plateNumber: a.vehicle?.plateNumber ?? null,
      // Paid = exported in a non-voided payment period (Accounting clicked
      // Accept/Export). Verified-but-not-exported stays Unpaid.
      paid: (a.paymentLines?.length ?? 0) > 0,
      moneyVerifiedAt: a.tourReport?.moneyVerifiedAt ?? null,
      paidToName: a.paymentLines?.[0]?.payableTo?.name ?? null,
    });

    const leaveMap = await this.fetchLeaveMap();
    const holds = await this.prisma.guideHold.findMany({
      where: {
        status: GuideHoldStatus.ACTIVE,
        startDate: { lte: effectiveTo },
        endDate: { gte: from },
      },
      select: {
        id: true,
        guideId: true,
        startDate: true,
        endDate: true,
        note: true,
      },
      orderBy: { startDate: 'asc' },
    });
    const holdMap = new Map<string, typeof holds>();
    for (const hold of holds) {
      const rows = holdMap.get(hold.guideId) ?? [];
      rows.push(hold);
      holdMap.set(hold.guideId, rows);
    }

    const guides = users
      .filter((u) => u.role === RoleType.TOUR_GUIDE)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        type: u.guideProfile?.type ?? GuideType.FREELANCE,
        rating: u.guideProfile?.rating ?? null,
        assignments: (byGuide.get(u.id) ?? []).map(toMember),
        leaves: leaveMap.get(u.id) ?? [],
        holds: holdMap.get(u.id) ?? [],
      }));

    const drivers = users
      .filter((u) => u.role === RoleType.DRIVER)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        driverType: u.driverProfile?.type ?? DriverType.COMPANY,
        rating: u.driverProfile?.rating ?? null,
        provider: u.provider
          ? {
              id: u.provider.id,
              name: u.provider.name,
              isCompany: u.provider.isCompany,
            }
          : null,
        assignments: (byDriver.get(u.id) ?? []).map(toMember),
        leaves: leaveMap.get(u.id) ?? [],
      }));

    return { from, to, guides, drivers };
  }

  /**
   * Dispatch the ready buses for the day-before window (12:00 → cutoff HCM).
   * A bus with no company driver needs a provider chosen by the operator (or
   * picked automatically by the scheduled job); Dispatch opens the provider
   * request and keeps that bus PENDING until the provider confirms crew.
   */
  async dispatchAllBoard(
    targetDate?: Date | string,
    options?: {
      actor?: AuthenticatedUser;
      ignoreWindow?: boolean;
      autoPickProvider?: boolean;
      providerIds?: Record<string, string>;
    },
  ): Promise<{
    dispatched: number;
    skipped: number;
    skippedOnLeave: number;
    skippedUnpaid: number;
    skippedUnconfirmed: number;
    skippedProvider: number;
    providerRequested: number;
  }> {
    const range = this.dispatchPolicy.dayRange(targetDate ?? systemNow());
    if (!options?.ignoreWindow) {
      const window = await this.dispatchPolicy.windowFor(range.start);
      if (!window.open) {
        const label = new Intl.DateTimeFormat('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          timeZone: 'Asia/Ho_Chi_Minh',
        }).format(range.start);
        throw new BadRequestException(
          `Cannot dispatch ${label} — dispatch is open ${window.openTime}–${window.cutoffTime} HCM on the day before departure.`,
        );
      }
    }

    const items = await this.prisma.assignment.findMany({
      where: {
        status: {
          in: [
            AssignmentStatus.PENDING,
            AssignmentStatus.DRAFT_ASSIGNED,
            AssignmentStatus.TRANSFERRED,
          ],
        },
        startDate: { gte: range.start, lte: range.end },
        endDate: { gte: range.start },
      },
      select: {
        id: true,
        code: true,
        guideId: true,
        driverId: true,
        vehicleId: true,
        providerId: true,
        provider: { select: { isCompany: true } },
        providerRequestStatus: true,
        guideDeclinedAt: true,
        guideConfirmedAt: true,
        guideConfirmationRequestedAt: true,
        guide: {
          select: { guideProfile: { select: { type: true } } },
        },
        executionMode: true,
        partnerStatus: true,
        startDate: true,
        endDate: true,
        bookings: {
          where: { status: { not: BookingStatus.CANCELED } },
          select: {
            id: true,
            channel: true,
            status: true,
            payment: true,
            paymentMethod: true,
            payLater: true,
          },
        },
      },
    });
    if (items.length === 0)
      return {
        dispatched: 0,
        skipped: 0,
        skippedOnLeave: 0,
        skippedUnpaid: 0,
        skippedUnconfirmed: 0,
        skippedProvider: 0,
        providerRequested: 0,
      };

    let providerRequested = 0;
    const providerPendingIds = new Set<string>();
    for (const item of items) {
      if (this.isOutsourced(item) || item.driverId) continue;
      const external =
        !!item.providerId && item.provider?.isCompany === false;
      const chosenProviderId = options?.providerIds?.[item.id] ?? null;
      if (!external && !chosenProviderId && !options?.autoPickProvider) {
        continue;
      }
      const guideType =
        item.guide?.guideProfile?.type ?? GuideType.FREELANCE;
      if (
        item.executionMode !== AssignmentExecutionMode.COMPANY_DRIVER_ONLY &&
        (!item.guideId || item.guideDeclinedAt)
      ) {
        continue;
      }
      if (
        item.guideId &&
        guideType === GuideType.FREELANCE &&
        !item.guideConfirmedAt
      ) {
        continue;
      }
      if (item.bookings.some((booking) => isUnpaidPayPalBooking(booking))) {
        continue;
      }
      try {
        await this.assertCrewAvailableForDates(
          item.guideId,
          null,
          item.startDate,
          item.endDate,
          item.id,
        );
      } catch {
        continue;
      }
      try {
        const result = await this.transportRequests.requestForDispatch(
          item.id,
          {
            autoPickProvider: !!options?.autoPickProvider,
            providerId: chosenProviderId,
            actorId: options?.actor?.id ?? null,
          },
        );
        if (!result.requested) continue;
        providerRequested += 1;
        const requestedAssignment = await this.findOne(item.id);
        if (requestedAssignment.status === AssignmentStatus.PENDING) {
          providerPendingIds.add(item.id);
          await this.notifyGuideProviderRequested(requestedAssignment);
          await this.sendDispatchMails(requestedAssignment, {
            providerRequestSent: true,
            providerPending: true,
          });
        } else {
          await this.sendStatusNotifications(
            requestedAssignment,
            AssignmentStatus.PENDING,
            AssignmentStatus.DISPATCHED,
            { skipAdminNotifications: true },
          );
          await this.sendDispatchMails(requestedAssignment, {
            providerRequestSent: true,
          });
        }
      } catch (error) {
        this.logger.warn(
          `Provider request for ${item.code ?? item.id} failed: ${(error as Error).message}`,
        );
      }
    }

    const currentItems = await this.prisma.assignment.findMany({
      where: {
        id: { in: items.map((a) => a.id) },
        status: {
          in: [
            AssignmentStatus.PENDING,
            AssignmentStatus.DRAFT_ASSIGNED,
            AssignmentStatus.TRANSFERRED,
          ],
        },
      },
      select: {
        id: true,
        status: true,
        guideId: true,
        driverId: true,
        vehicleId: true,
        providerId: true,
        provider: { select: { isCompany: true } },
        providerRequestStatus: true,
        guideDeclinedAt: true,
        guideConfirmedAt: true,
        guideConfirmationRequestedAt: true,
        guide: { select: { guideProfile: { select: { type: true } } } },
        executionMode: true,
        partnerStatus: true,
        startDate: true,
        endDate: true,
        bookings: {
          where: { status: { not: BookingStatus.CANCELED } },
          select: {
            id: true,
            channel: true,
            status: true,
            payment: true,
            paymentMethod: true,
            payLater: true,
          },
        },
      },
    });
    const externalProvider = (a: (typeof currentItems)[number]) =>
      !!a.providerId && a.provider?.isCompany === false;
    const providerBlocked = (a: (typeof currentItems)[number]) =>
      externalProvider(a) &&
      (!a.driverId ||
        !a.vehicleId ||
        a.providerRequestStatus !== TransportRequestStatus.ASSIGNED);
    const providerBlockedCount = currentItems.filter(
      (a) => !providerPendingIds.has(a.id) && providerBlocked(a),
    ).length;

    // Outsourced trips run by the partner and never depart through our board.
    // Driver-only trips need a driver, company-guided trips need guide + driver.
    const withCrew = currentItems.filter((a) => {
      if (providerBlocked(a)) return false;
      if (this.isOutsourced(a)) return false;
      if (a.executionMode === AssignmentExecutionMode.COMPANY_DRIVER_ONLY) {
        return !!a.driverId;
      }
      return !!a.guideId && !!a.driverId && !a.guideDeclinedAt;
    });
    const skipped =
      currentItems.length -
      withCrew.length -
      providerBlockedCount -
      providerPendingIds.size;

    // Never dispatch a bus that still carries an unpaid PayPal booking — the
    // customer has not paid and the auto-cleanup has not run yet.
    const collectable = withCrew.filter(
      (a) => !a.bookings.some((booking) => isUnpaidPayPalBooking(booking)),
    );
    const skippedUnpaid = withCrew.length - collectable.length;

    // Freelance guides must have confirmed. Company/OFFICIAL guides are
    // auto-confirmed when assigned.
    const guideNeedsConfirmation = (a: (typeof currentItems)[number]) =>
      !!a.guideId &&
      (a.guide?.guideProfile?.type ?? GuideType.FREELANCE) ===
        GuideType.FREELANCE &&
      !a.guideConfirmedAt &&
      !a.guideDeclinedAt;
    const confirmable = collectable.filter((a) => !guideNeedsConfirmation(a));
    const skippedUnconfirmed = collectable.length - confirmable.length;

    // Crew on leave on the trip dates cannot depart either.
    const ready: typeof confirmable = [];
    let skippedOnLeave = 0;
    for (const a of confirmable) {
      try {
        await this.assertCrewAvailableForDates(
          a.guideId,
          a.driverId,
          a.startDate,
          a.endDate,
          a.id,
        );
        ready.push(a);
      } catch {
        skippedOnLeave += 1;
      }
    }
    if (ready.length === 0) {
      const skipNotes = [
        skipped > 0 ? `${skipped} missing crew/outsourced` : '',
        skippedOnLeave > 0 ? `${skippedOnLeave} crew on leave/held` : '',
        skippedUnpaid > 0 ? `${skippedUnpaid} unpaid PayPal` : '',
        skippedUnconfirmed > 0 ? `${skippedUnconfirmed} freelance unconfirmed` : '',
        providerBlockedCount > 0 ? `${providerBlockedCount} provider incomplete` : '',
      ]
        .filter(Boolean)
        .join(', ');
      await this.notifyAdminsOfDispatch(
        'No buses dispatched',
        `No bus for ${new Intl.DateTimeFormat('en-GB', {
          day: '2-digit',
          month: 'short',
          timeZone: 'Asia/Ho_Chi_Minh',
        }).format(range.start)} was ready.${skipNotes ? ` Check: ${skipNotes}.` : ''}`,
        {
          dispatched: 0,
          skipped,
          skippedOnLeave,
          skippedUnpaid,
          skippedUnconfirmed,
          skippedProvider: providerBlockedCount,
          providerRequested,
        },
      );
      this.gateway.notifyAll('transport:refresh', { action: 'DISPATCH_ALL' });
      return {
        dispatched: 0,
        skipped,
        skippedOnLeave,
        skippedUnpaid,
        skippedUnconfirmed,
        skippedProvider: providerBlockedCount,
        providerRequested,
      };
    }

    const ids = ready.map((a) => a.id);
    await this.prisma.$transaction([
      this.prisma.assignment.updateMany({
        where: { id: { in: ids } },
        data: { status: AssignmentStatus.DISPATCHED },
      }),
      this.prisma.booking.updateMany({
        where: { assignmentId: { in: ids }, status: BookingStatus.PENDING },
        data: { status: BookingStatus.ASSIGNED },
      }),
    ]);

    const dispatchedAssignments = await this.prisma.assignment.findMany({
      where: { id: { in: ids } },
      include: this.include,
    });
    for (const assignment of dispatchedAssignments) {
      await this.sendStatusNotifications(
        assignment,
        AssignmentStatus.PENDING,
        AssignmentStatus.DISPATCHED,
        { skipAdminNotifications: true },
      );
      await this.sendDispatchMails(assignment, {
        includeAdmin: false,
        providerRequestSent: false,
      });
    }
    const skipNotes = [
      skipped > 0 ? `${skipped} missing crew/outsourced` : '',
      skippedOnLeave > 0 ? `${skippedOnLeave} crew on leave/held` : '',
      skippedUnpaid > 0 ? `${skippedUnpaid} unpaid PayPal` : '',
      skippedUnconfirmed > 0 ? `${skippedUnconfirmed} freelance unconfirmed` : '',
      providerBlockedCount > 0 ? `${providerBlockedCount} provider incomplete` : '',
    ]
      .filter(Boolean)
      .join(', ');
    await this.notifyAdminsOfDispatch(
      `Dispatched ${ids.length} bus(es)`,
      `${ids.length} bus(es) for ${new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(range.start)} have been confirmed.${
        skipNotes ? ` Skipped: ${skipNotes}.` : ''
      }`,
      { kind: 'DISPATCH_SUMMARY', dispatched: ids.length, skipped, skippedOnLeave, skippedUnpaid, skippedUnconfirmed, skippedProvider: providerBlockedCount, providerRequested },
    );
    await this.mailAdminOffice(
      `Dispatch summary: ${new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(range.start)}`,
      `${ids.length} bus(es) were confirmed. ${providerRequested} provider request(s) were sent.${
        skipNotes ? ` Skipped: ${skipNotes}.` : ''
      }`,
      'DISPATCH_SUMMARY',
      [
        { label: 'Dispatched', value: `${ids.length}` },
        { label: 'Provider requests', value: `${providerRequested}` },
        ...(skipNotes ? [{ label: 'Skipped', value: skipNotes }] : []),
      ],
    );
    this.gateway.notifyAll('transport:refresh', { action: 'DISPATCH_ALL' });

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: ids.join(','),
      action: 'DISPATCH_ALL',
      afterData: {
        count: ids.length,
        skipped,
        skippedOnLeave,
        skippedUnpaid,
        skippedUnconfirmed,
        skippedProvider: providerBlockedCount,
        providerRequested,
      },
    });
    return {
      dispatched: ids.length,
      skipped,
      skippedOnLeave,
      skippedUnpaid,
      skippedUnconfirmed,
      skippedProvider: providerBlockedCount,
      providerRequested,
    };
  }

  /** Global auto-assign switch for the Dispatch Board (persisted in SystemSetting). */
  async getBoardMode(): Promise<{ mode: AssignmentOrigin }> {
    const row = await this.prisma.systemSetting.upsert({
      where: { key: 'assignMode' },
      update: {},
      create: { key: 'assignMode', value: AssignmentOrigin.AUTO_ASSIGN },
    });
    return {
      mode:
        row.value === AssignmentOrigin.MANUAL
          ? AssignmentOrigin.MANUAL
          : AssignmentOrigin.AUTO_ASSIGN,
    };
  }

  /** Recall cutoff time (HH:mm) persisted in SystemSetting. */
  async getRecallCutoff(): Promise<{ time: string }> {
    const row = await this.prisma.systemSetting.upsert({
      where: { key: RECALL_CUTOFF_KEY },
      update: {},
      create: { key: RECALL_CUTOFF_KEY, value: DEFAULT_RECALL_CUTOFF },
    });
    return {
      time: HHMM_PATTERN.test(row.value) ? row.value : DEFAULT_RECALL_CUTOFF,
    };
  }

  async updateRecallCutoff(
    dto: UpdateRecallCutoffDto,
    actorId?: string | null,
  ): Promise<{ time: string }> {
    const time = (dto.time ?? '').trim();
    if (!HHMM_PATTERN.test(time)) {
      throw new BadRequestException(
        `Invalid recall cutoff "${dto.time}". Use HH:mm (e.g. "06:00").`,
      );
    }
    const before = await this.getRecallCutoff();
    const row = await this.prisma.systemSetting.upsert({
      where: { key: RECALL_CUTOFF_KEY },
      update: { value: time },
      create: { key: RECALL_CUTOFF_KEY, value: time },
    });
    const after = {
      time: HHMM_PATTERN.test(row.value) ? row.value : DEFAULT_RECALL_CUTOFF,
    };
    await this.auditService.log({
      entityType: 'SystemSetting',
      entityId: RECALL_CUTOFF_KEY,
      action: 'UPDATE_RECALL_CUTOFF',
      beforeData: before,
      afterData: after,
      changedBy: actorId ?? null,
    });
    return after;
  }

  /** Dispatch window opening time (HH:mm) persisted in SystemSetting. */
  async getDispatchOpenTime(): Promise<{ time: string }> {
    const row = await this.prisma.systemSetting.upsert({
      where: { key: DISPATCH_OPEN_KEY },
      update: {},
      create: { key: DISPATCH_OPEN_KEY, value: DEFAULT_DISPATCH_OPEN },
    });
    return {
      time: HHMM_PATTERN.test(row.value) ? row.value : DEFAULT_DISPATCH_OPEN,
    };
  }

  async updateDispatchOpenTime(
    dto: UpdateDispatchWindowDto,
    actorId?: string | null,
  ): Promise<{ time: string }> {
    const time = (dto.time ?? '').trim();
    if (!HHMM_PATTERN.test(time)) {
      throw new BadRequestException(
        `Invalid dispatch opening time "${dto.time}". Use HH:mm (e.g. "12:00").`,
      );
    }
    const { cutoffTime } = await this.dispatchPolicy.getMode();
    if (!this.dispatchPolicy.windowOrderIsValid(time, cutoffTime)) {
      throw new BadRequestException(
        `Dispatch must open before the ${cutoffTime} cutoff.`,
      );
    }
    const before = await this.getDispatchOpenTime();
    await this.prisma.systemSetting.upsert({
      where: { key: DISPATCH_OPEN_KEY },
      update: { value: time },
      create: { key: DISPATCH_OPEN_KEY, value: time },
    });
    const after = { time };
    await this.auditService.log({
      entityType: 'SystemSetting',
      entityId: DISPATCH_OPEN_KEY,
      action: 'UPDATE_DISPATCH_OPEN_TIME',
      beforeData: before,
      afterData: after,
      changedBy: actorId ?? null,
    });
    return after;
  }

  /** Changes the creation source (Manual/Auto) for all trips currently on the
   *  Dispatch Board AND persists it as the global mode, so the switch and the
   *  trip statuses stay in sync — and new bookings follow the chosen mode.
   *  EXTENSION POINT (auto/manual): add finer modes here as needed, e.g.
   *  per-date or per-tour modes (`assignMode:<tourId>`), without touching callers. */
  async setBoardOrigin(origin: AssignmentOrigin) {
    const before = await this.dispatchPolicy.getMode();
    const startOfToday = systemNow();
    startOfToday.setHours(0, 0, 0, 0);
    const writes: any[] = [
      this.prisma.assignment.updateMany({
        where: {
          status: { notIn: [AssignmentStatus.CANCELED, AssignmentStatus.WAITING_LIST] },
          startDate: { gte: startOfToday },
        },
        data: { origin },
      }),
      this.prisma.systemSetting.upsert({
        where: { key: 'assignMode' },
        update: { value: origin },
        create: { key: 'assignMode', value: origin },
      }),
    ];
    if (origin === AssignmentOrigin.AUTO_ASSIGN && !before.autoMode) {
      writes.push(
        this.prisma.systemSetting.upsert({
          where: { key: 'autoModeActivatedAt' },
          update: { value: systemNow().toISOString() },
          create: {
            key: 'autoModeActivatedAt',
            value: systemNow().toISOString(),
          },
        }),
      );
    }
    const [result] = await this.prisma.$transaction(writes);
    this.gateway.notifyAll('board:refresh', { action: 'origin_changed' });
    return { updated: result.count, mode: origin };
  }

  /**
   * One guide/driver per overlapping HCM tour date, plus leave and guide-hold
   * checks. All assignment write paths call this same helper.
   */
  private async assertCrewAvailableForDates(
    guideId: string | null | undefined,
    driverId: string | null | undefined,
    startDate: Date,
    endDate: Date,
    excludeAssignmentId?: string,
  ) {
    await assertCrewAvailable(
      this.prisma,
      guideId,
      driverId,
      startDate,
      endDate,
      excludeAssignmentId,
    );
  }

  /** "Company vehicle = 0 VND" rule: a Company Fleet vehicle has no fee. */
  private async resolvePriceOverride(dto: {
    vehicleId?: string | null;
    priceOverride?: number | null;
  }): Promise<number | null> {
    if (dto.vehicleId) {
      const vehicle = await this.prisma.vehicle.findUnique({
        where: { id: dto.vehicleId },
        select: { provider: { select: { isCompany: true } } },
      });
      if (vehicle?.provider?.isCompany) return 0;
    }
    return dto.priceOverride ?? null;
  }

  /** Computes the information displayed on the Dispatch Board for one assignment. */
  private decorateBoardCard(a: any) {
    // Always derive the passenger count from the live booking rows. The cached
    // assignment.totalPax column can go stale after an amendment changes a
    // booking's pax, which made a bus look full (12/12) when it still had seats.
    const totalPax = a.bookings.reduce(
      (sum: number, b: any) => sum + (b.totalPax ?? 0),
      0,
    );
    const type =
      a.tourType ?? a.bookings.find((b) => b.tourType)?.tourType ?? null;
    const tourName =
      a.tourName ??
      a.bookings.find((b) => b.tourName)?.tourName ??
      a.code ??
      'Tour';
    const durationDays =
      a.durationDays ??
      (a.endDate && a.startDate
        ? Math.max(
            1,
            Math.round(
              (a.endDate.getTime() - a.startDate.getTime()) / 86400000,
            ) + 1,
          )
        : 1);
    const pickups = Array.isArray(a.pickupInfo)
      ? (a.pickupInfo as Array<Record<string, unknown>>)
      : a.bookings
          .filter((b) => b.hotelName || b.address)
          .map((b) => ({
            bookingRef: b.bookingRef,
            customerName: b.customerName,
            pickup: b.hotelName || b.address,
            totalPax: b.totalPax ?? 0,
          }));

    // Lock booking details when tour report is submitted for verification
    // Unlock when rejected by accounting
    const tourReportLocked = a.tourReport
      ? a.tourReport.status === 'SUBMITTED' ||
        a.tourReport.status === 'VERIFIED'
      : false;

    const departureTimes = (a.bookings ?? [])
      .map((b: any) => String(b.departureTime ?? '').trim())
      .filter((value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value))
      .sort();
    const departureTime = departureTimes[0] ?? null;
    const hour = departureTime ? Number(departureTime.slice(0, 2)) : null;
    const departureBucket =
      hour === null
        ? 'UNSCHEDULED'
        : hour < 12
          ? 'MORNING'
          : hour < 17
            ? 'AFTERNOON'
            : 'EVENING';
    const lateBookings = (a.bookings ?? []).filter(
      (b: any) => b.lateBooking,
    ).length;

    return {
      ...a,
      totalPax,
      tourType: type,
      tourName,
      durationDays,
      departureTime,
      departureBucket,
      lateBookings,
      pickups,
      tourReport: a.tourReport
        ? { ...a.tourReport, locked: tourReportLocked }
        : null,
    };
  }

  async findAll(
    query: QueryAssignmentDto,
    actor: AuthenticatedUser,
  ): Promise<PaginatedResult<any>> {
    const { page, limit, status, vehicleId, driverId, guideId, sortOrder } =
      query;
    const where: any = {};
    if (status) where.status = status;
    if (vehicleId) where.vehicleId = vehicleId;
    if (driverId) where.driverId = driverId;
    if (guideId) where.guideId = guideId;
    if (actor.role !== RoleType.ADMIN && actor.role !== RoleType.OFFICE) {
      if (actor.role === RoleType.TRANSPORT_PROVIDER) {
        where.providerId = actor.providerId;
      } else {
        where.OR = [{ driverId: actor.id }, { guideId: actor.id }];
      }
    }

    const [items, total] = await Promise.all([
      this.prisma.assignment.findMany({
        where,
        include: this.include,
        orderBy: [
          { startDate: sortOrder ?? 'asc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.assignment.count({ where }),
    ]);
    return { items, total, page, limit };
  }

  async findOne(id: string, actor?: AuthenticatedUser) {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id },
      include: this.include,
    });
    if (!assignment) throw new NotFoundException('Assignment not found');
    if (
      actor &&
      actor.role !== RoleType.ADMIN &&
      actor.role !== RoleType.OFFICE
    ) {
      if (actor.role === RoleType.TRANSPORT_PROVIDER) {
        if (!actor.providerId || assignment.providerId !== actor.providerId) {
          throw new ForbiddenException(
            'You can only view trips assigned to your fleet',
          );
        }
      } else if (
        actor.id !== assignment.guideId &&
        actor.id !== assignment.driverId
      ) {
        throw new ForbiddenException('You can only view your own trips');
      }
    }
    return assignment;
  }

  /**
   * Switch a trip's customer pickup reminder between AUTO (cron) and MANUAL
   * (only the Dispatch Board button sends it).
   */
  async updatePickupReminderMode(
    id: string,
    dto: UpdatePickupReminderModeDto,
    actor: AuthenticatedUser,
  ) {
    const before = await this.prisma.assignment.findUnique({
      where: { id },
      select: { id: true, pickupReminderMode: true },
    });
    if (!before) throw new NotFoundException('Assignment not found');
    const updated = await this.prisma.assignment.update({
      where: { id },
      data: { pickupReminderMode: dto.mode },
      select: { id: true, pickupReminderMode: true },
    });
    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'UPDATE_PICKUP_REMINDER_MODE',
      beforeData: before,
      afterData: updated,
      changedBy: actor.id,
    });
    return updated;
  }

  /** Send the pickup reminder now (admin/office explicit action). */
  async sendPickupReminder(id: string, actor: AuthenticatedUser) {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id },
      select: { id: true, code: true, tourName: true },
    });
    if (!assignment) throw new NotFoundException('Assignment not found');

    const result = await this.mail.sendPickupReminders(id, { force: true });
    if (result.reason === 'DISABLED' || result.reason === 'NOT_CONFIGURED') {
      throw new ServiceUnavailableException(
        result.reason === 'DISABLED'
          ? 'The template mailbox is disabled. Set TEMPLATE_MAIL_ENABLED=true and restart the backend.'
          : 'The template mailbox is not configured. Fill the TEMPLATE_MAIL_* keys first.',
      );
    }
    if (result.reason === 'ASSIGNMENT_NOT_FOUND') {
      throw new NotFoundException('Assignment not found');
    }
    if (result.reason === 'ASSIGNMENT_CLOSED') {
      throw new BadRequestException(
        'This trip is completed or cancelled — no reminder can be sent.',
      );
    }

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'SEND_PICKUP_REMINDER',
      afterData: {
        tourName: assignment.tourName,
        code: assignment.code,
        ...result,
      } as Prisma.InputJsonValue,
      changedBy: actor.id,
    });
    return result;
  }

  /**
   * Once the guide submits the tour report, the trip's bookings/crew/dates are
   * frozen so the report cannot disagree with the manifest. An administrator
   * may still override; accounting unlocks it by rejecting the report.
   */
  private assertDetailsUnlocked(assignment: any, actor?: AuthenticatedUser) {
    if (actor?.role === RoleType.ADMIN) return;
    const status = assignment?.tourReport?.status;
    if (status !== 'SUBMITTED' && status !== 'VERIFIED') return;
    throw new ConflictException(
      `"${assignment.code ?? 'Trip'}" is locked because the tour report has been submitted. Only an administrator can change it; accounting can unlock it by rejecting the report.`,
    );
  }

  private isOutsourced(assignment: any) {
    return (
      assignment?.executionMode ===
        AssignmentExecutionMode.OUTSOURCED_PARTNER ||
      assignment?.partnerStatus === PartnerHandoffStatus.HANDED_OFF
    );
  }

  /** Locking money is an Accounting action. OFFICE may verify report content with
   *  `assignment.update`, but only users with `accounting.money.verify` (or ADMIN)
   *  may lock the money through the board verify action. */
  private canVerifyMoney(actor?: AuthenticatedUser) {
    if (!actor) return false;
    if (actor.role === RoleType.ADMIN) return true;
    return (actor.permissions ?? []).includes('accounting.money.verify');
  }

  private resolveReportPayee(assignment: any): {
    payeeType: MoneyPayeeType;
    userId: string | null;
    partnerId: string | null;
  } {
    if (this.isOutsourced(assignment)) {
      return {
        payeeType: MoneyPayeeType.PARTNER,
        userId: null,
        partnerId: assignment.partnerId ?? null,
      };
    }
    if (
      assignment.executionMode === AssignmentExecutionMode.COMPANY_DRIVER_ONLY
    ) {
      return {
        payeeType: MoneyPayeeType.DRIVER,
        userId: assignment.driverId ?? null,
        partnerId: null,
      };
    }
    return {
      payeeType: MoneyPayeeType.GUIDE,
      userId: assignment.guideId ?? null,
      partnerId: null,
    };
  }

  private assertPartnerLocked(assignment: any) {
    if (assignment.partnerStatus === PartnerHandoffStatus.HANDED_OFF) {
      throw new ConflictException(
        `"${assignment.code ?? 'Trip'}" is already handed off to a partner. Return it before changing crew or dates.`,
      );
    }
  }

  async create(dto: CreateAssignmentDto, actor?: AuthenticatedUser) {
    if (dto.executionMode === AssignmentExecutionMode.OUTSOURCED_PARTNER) {
      throw new BadRequestException(
        'Use the partner handoff action to send a trip to a partner agency.',
      );
    }
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (dto.guideId) {
      await this.assertCrewWriteWindow(startDate, 'assign the guide');
    }
    await this.assertCrewAvailableForDates(
      dto.guideId,
      null,
      startDate,
      endDate,
    );
    if (
      dto.status !== undefined &&
      dto.status !== AssignmentStatus.PENDING &&
      dto.status !== AssignmentStatus.DRAFT_ASSIGNED
    ) {
      throw new BadRequestException(
        'New assignments can only start as PENDING or DRAFT_ASSIGNED. Use PUT /assignments/:id/status to dispatch or complete.',
      );
    }
    await this.assertNotSealed(
      startDate,
      'create a new bus',
    );

    const assignment = await this.prisma.assignment.create({
      data: {
        code: dto.code,
        tourName: dto.tourName,
        startDate,
        endDate,
        guideId: dto.guideId,
        executionMode:
          dto.executionMode ?? AssignmentExecutionMode.COMPANY_GUIDED,
        status: dto.status ?? AssignmentStatus.PENDING,
        sequenceIndex: dto.sequenceIndex,
        priceOverride: await this.resolvePriceOverride(dto),
        tripNotes: dto.tripNotes,
        createdWho: actor?.name ?? actor?.email ?? 'System',
      },
    });
    await this.auditService.log({
      entityType: 'Assignment',
      entityId: assignment.id,
      action: 'CREATE',
      afterData: assignment,
    });
    if (assignment.guideId) {
      void this.guideConfirmation
        .request(assignment.id)
        .catch((error) =>
          this.logger.warn(
            `Guide confirmation request failed: ${(error as Error).message}`,
          ),
        );
    }
    return this.findOne(assignment.id);
  }

  async update(
    id: string,
    dto: UpdateAssignmentDto,
    actor?: AuthenticatedUser,
  ) {
    const before = await this.findOne(id);
    this.assertDetailsUnlocked(before, actor);
    this.assertPartnerLocked(before);
    if (
      dto.guideId !== undefined ||
      dto.startDate !== undefined ||
      dto.endDate !== undefined
    ) {
      await this.assertDispatchedUpdateAllowed(before, actor);
    }
    if (dto.executionMode === AssignmentExecutionMode.OUTSOURCED_PARTNER) {
      throw new BadRequestException(
        'Use the partner handoff action to send a trip to a partner agency.',
      );
    }
    if (dto.startDate !== undefined || dto.endDate !== undefined) {
      await this.assertNotSealed(
        before.startDate,
        'change the trip dates',
        before.status,
      );
    }
    if (dto.guideId !== undefined) {
      const writeDate = dto.startDate ? new Date(dto.startDate) : before.startDate;
      await this.assertCrewWriteWindow(writeDate, 'change the guide');
    }

    const startDate = dto.startDate
      ? new Date(dto.startDate)
      : before.startDate;
    const endDate = dto.endDate ? new Date(dto.endDate) : before.endDate;
    if (
      dto.guideId !== undefined ||
      dto.startDate !== undefined ||
      dto.endDate !== undefined
    ) {
      await this.assertCrewAvailableForDates(
        dto.guideId !== undefined ? dto.guideId : before.guideId,
        before.driverId,
        startDate,
        endDate,
        id,
      );
    }

    if (dto.status !== undefined && dto.status !== before.status) {
      throw new BadRequestException(
        'Change assignment status through PUT /assignments/:id/status so dispatch, recall and completion rules are enforced.',
      );
    }

    const assignment = await this.prisma.assignment.update({
      where: { id },
      data: {
        code: dto.code,
        tourName: dto.tourName,
        startDate: dto.startDate ? startDate : undefined,
        endDate: dto.endDate ? endDate : undefined,
        guideId: dto.guideId,
        executionMode: dto.executionMode,
        sequenceIndex: dto.sequenceIndex,
        priceOverride: await this.resolvePriceOverride({
          vehicleId: before.vehicleId,
          priceOverride: dto.priceOverride,
        }),
        tripNotes: dto.tripNotes,
      },
    });
    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'UPDATE',
      beforeData: before,
      afterData: assignment,
    });
    if (before.guideId !== assignment.guideId) {
      if (assignment.guideId) {
        void this.guideConfirmation
          .request(id, { actorId: actor?.id ?? null })
          .catch((error) =>
            this.logger.warn(
              `Guide confirmation request failed: ${(error as Error).message}`,
            ),
          );
      } else {
        await this.guideConfirmation.reset(id);
      }
    }
    this.gateway.notifyAll('board:refresh', {
      assignmentId: id,
      action: 'update',
    });
    const updated = await this.findOne(id);
    await this.notifyAssignmentUpdated(before, updated, actor);
    return updated;
  }

  /** Both Manual and Auto dispatch share one window: configured open time →
   *  cutoff on the day before departure. There is no admin exemption for the
   *  time window. */
  private async assertDispatchableWindow(assignment: any) {
    const window = await this.dispatchPolicy.windowFor(assignment.startDate);
    if (!window.open) {
      const label = new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(new Date(assignment.startDate));
      throw new BadRequestException(
        `Cannot dispatch "${assignment.code ?? 'Bus'}" (${label}) — dispatch is open ${window.openTime}–${window.cutoffTime} HCM on the day before departure.`,
      );
    }
  }

  /** Manual guide assignment opens with the dispatch window on the day before. */
  private async assertCrewWriteWindow(startDate: Date, action: string) {
    const window = await this.dispatchPolicy.windowFor(startDate);
    if (!window.open) {
      const label = new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(new Date(startDate));
      throw new BadRequestException(
        `Cannot ${action} for ${label} — crew assignment is open ${window.openTime}–${window.cutoffTime} HCM on the day before departure.`,
      );
    }
  }

  /** The Dispatch Board for a sealed date only accepts Waiting List moves.
   *  A dispatched bus is sealed immediately, even before the date cutoff. */
  private async assertNotSealed(
    startDate: Date | string,
    action: string,
    status?: AssignmentStatus,
  ) {
    const lockedStatuses: AssignmentStatus[] = [
      AssignmentStatus.DISPATCHED,
      AssignmentStatus.VERIFYING,
      AssignmentStatus.COMPLETED,
    ];
    if (status && lockedStatuses.includes(status)) {
      throw new ConflictException(
        `This bus is dispatched and sealed. You cannot ${action} — recall it to PENDING first if you need to change it.`,
      );
    }
    const info = await this.dispatchPolicy.getSealInfo(startDate);
    if (info.sealed) {
      throw new ConflictException(
        `This day was sealed at ${info.cutoffTime}. You cannot ${action} after the seal — use the Waiting List and place late bookings on an open bus instead.`,
      );
    }
  }

  async getSealInfo(date: string) {
    return this.dispatchPolicy.getSealInfo(date);
  }

  /** A bus cannot depart without crew — the guide is the money payee and the
   *  driver drives. Without them the trip gets stuck at Accounting verification. */
  private assertCrewAssigned(assignment: any, providerRequestPending = false) {
    if (this.isOutsourced(assignment)) {
      throw new BadRequestException(
        `Cannot dispatch "${assignment.code ?? 'Bus'}" — it is handled by the partner agency.`,
      );
    }
    const missing: string[] = [];
    if (
      assignment.executionMode !==
        AssignmentExecutionMode.COMPANY_DRIVER_ONLY &&
      !assignment.guideId
    ) {
      missing.push('tour guide');
    }
    if (
      assignment.executionMode !==
        AssignmentExecutionMode.COMPANY_DRIVER_ONLY &&
      assignment.guideId &&
      assignment.guideDeclinedAt
    ) {
      throw new BadRequestException(
        `Cannot dispatch "${assignment.code ?? 'Bus'}" — the tour guide declined this assignment. Reassign a guide or confirm on their behalf first.`,
      );
    }
    // A provider request opened by Dispatch is allowed to have no driver or
    // vehicle yet; those are confirmed by the provider. Re-check them when the
    // provider responds and Dispatch is called again.
    if (providerRequestPending) return;
    if (!assignment.driverId) missing.push('driver');
    const externalProvider =
      !!assignment.providerId && assignment.provider?.isCompany === false;
    if (externalProvider && !assignment.vehicleId) missing.push('vehicle');
    if (missing.length > 0) {
      throw new BadRequestException(
        `Cannot dispatch "${assignment.code ?? 'Bus'}" — assign a ${missing.join(' and ')} first.`,
      );
    }
    if (
      externalProvider &&
      assignment.providerRequestStatus !== TransportRequestStatus.ASSIGNED
    ) {
      throw new BadRequestException(
        `Cannot dispatch "${assignment.code ?? 'Bus'}" — the transport provider has not assigned a driver and vehicle yet.`,
      );
    }
  }

  /**
   * A guide cannot close a trip they never accepted. Dispatch already checks
   * this, but legacy/demo rows can still reach the report stage while awaiting
   * confirmation, so enforce the same rule when finishing.
   */
  private assertGuideConfirmedForReport(assignment: any) {
    if (
      this.isOutsourced(assignment) ||
      assignment.executionMode === AssignmentExecutionMode.COMPANY_DRIVER_ONLY ||
      !assignment.guideId
    ) {
      return;
    }
    if (assignment.guideDeclinedAt) {
      throw new BadRequestException(
        `Cannot finish "${assignment.code ?? 'Bus'}" — the tour guide is not available. Reassign the guide or confirm on their behalf first.`,
      );
    }
    const type =
      assignment.guide?.guideProfile?.type ?? GuideType.FREELANCE;
    if (type === GuideType.FREELANCE && !assignment.guideConfirmedAt) {
      throw new BadRequestException(
        `Cannot finish "${assignment.code ?? 'Bus'}" — the freelance tour guide has not confirmed this assignment. Confirm it in Guide confirmations (or reassign) first.`,
      );
    }
  }

  /** Company/OFFICIAL guides are auto-confirmed; only freelance guides need a reply. */
  private assertFreelanceGuideConfirmed(assignment: any) {
    if (!assignment.guideId || assignment.guideDeclinedAt) {
      return;
    }
    const type =
      assignment.guide?.guideProfile?.type ?? GuideType.FREELANCE;
    if (type !== GuideType.FREELANCE) return;
    if (!assignment.guideConfirmedAt) {
      throw new BadRequestException(
        `Cannot dispatch "${assignment.code ?? 'Bus'}" — the freelance tour guide has not confirmed yet. Wait for confirmation or reassign the guide.`,
      );
    }
  }

  /** Recall (DISPATCHED → PENDING) is locked after the configured cutoff time
   *  on the departure day — by then the guide may already have seen the
   *  assignment. Before that the operator can pull the trip back to reassign. */
  private async assertRecallAllowed(assignment: any) {
    const { time } = await this.getRecallCutoff();
    const [hours, minutes] = time.split(':').map(Number);
    const cutoff = new Date(assignment.startDate);
    cutoff.setHours(hours, minutes, 0, 0);
    if (systemNowMs() > cutoff.getTime()) {
      throw new BadRequestException(
        `Recall locked — the ${time} cutoff has passed for "${assignment.code ?? 'Bus'}". The tour is considered departed; cancel it instead if needed.`,
      );
    }
  }

  private async assertDispatchedUpdateAllowed(
    assignment: any,
    actor?: AuthenticatedUser,
  ) {
    if (assignment.status !== AssignmentStatus.DISPATCHED) return;
    if (actor?.role === RoleType.ADMIN) return;
    const { time } = await this.getRecallCutoff();
    const [hours, minutes] = time.split(':').map(Number);
    const cutoff = new Date(assignment.startDate);
    cutoff.setHours(hours, minutes, 0, 0);
    if (systemNowMs() > cutoff.getTime()) {
      throw new ConflictException(
        `"${assignment.code ?? 'Bus'}" has departed and the ${time} cutoff has passed. Only an administrator can change crew, vehicle, provider or dates now.`,
      );
    }
  }

  private async notifyAssignmentUpdated(
    before: any,
    after: any,
    actor?: AuthenticatedUser,
  ) {
    const changes: string[] = [];
    if (before.guideId !== after.guideId) changes.push('guide');
    if (before.driverId !== after.driverId) changes.push('driver');
    if (before.vehicleId !== after.vehicleId) changes.push('vehicle');
    if (before.providerId !== after.providerId) changes.push('provider');
    if (
      before.startDate?.getTime?.() !== after.startDate?.getTime?.() ||
      before.endDate?.getTime?.() !== after.endDate?.getTime?.()
    ) {
      changes.push('dates');
    }
    if (before.status !== after.status) changes.push('status');
    if (changes.length === 0) return;

    const summary = this.buildAssignmentSummary(after);
    const current = new Set<string>(
      [after.guideId, after.driverId].filter(Boolean) as string[],
    );
    const removed = new Set<string>();

    if (before.guideId && before.guideId !== after.guideId) {
      removed.add(before.guideId);
    }
    if (before.driverId && before.driverId !== after.driverId) {
      removed.add(before.driverId);
    }

    const providerIds = [before.providerId, after.providerId].filter(
      (id): id is string => Boolean(id),
    );
    if (providerIds.length > 0) {
      const providerUsers = await this.prisma.user.findMany({
        where: {
          role: RoleType.TRANSPORT_PROVIDER,
          providerId: { in: providerIds },
          isActive: true,
        },
        select: { id: true, providerId: true },
      });
      for (const user of providerUsers) {
        if (user.providerId === after.providerId) current.add(user.id);
        if (
          before.providerId !== after.providerId &&
          user.providerId === before.providerId
        ) {
          removed.add(user.id);
        }
      }
    }

    await this.notifyUserIds(
      [...current],
      'Tour updated',
      `${summary}. Changed: ${changes.join(', ')}.`,
      {
        kind: 'ASSIGNMENT_UPDATED',
        assignmentId: after.id,
        changed: changes,
        url: '/bookings?tab=assignments',
      },
    );

    if (removed.size > 0) {
      await this.notifyUserIds(
        [...removed],
        'Removed from tour',
        `${summary}. You are no longer assigned to this trip.`,
        {
          kind: 'ASSIGNMENT_UPDATED',
          assignmentId: after.id,
          changed: changes,
          url: '/bookings?tab=assignments',
        },
      );
    }
  }

  private async notifyUserIds(
    userIds: string[],
    title: string,
    body: string,
    data: Record<string, any>,
  ) {
    for (const userId of [...new Set(userIds)]) {
      const notification = await this.notificationService.create(
        userId,
        NotificationType.GENERAL,
        title,
        body,
        data,
      );
      this.gateway.notifyUser(userId, 'notification', notification);
    }
  }

  private buildAssignmentSummary(assignment: any) {
    const crew = [
      assignment.guide?.name ? `Guide: ${assignment.guide.name}` : null,
      assignment.driver?.name ? `Driver: ${assignment.driver.name}` : null,
      assignment.vehicle?.plateNumber
        ? `Vehicle: ${assignment.vehicle.plateNumber}`
        : null,
      assignment.provider?.name
        ? `Provider: ${assignment.provider.name}`
        : null,
    ]
      .filter(Boolean)
      .join(' · ');

    const when = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(assignment.startDate));

    return `${assignment.tourName ?? assignment.code ?? 'Tour'} · ${when}${crew ? ` · ${crew}` : ''}`;
  }

  async updateStatus(
    id: string,
    dto: UpdateAssignmentStatusDto,
    actor?: AuthenticatedUser,
  ) {
    const before = await this.findOne(id);
    if (dto.status === before.status) return before;

    if (before.status === AssignmentStatus.WAITING_LIST) {
      throw new BadRequestException(
        'Waiting-list buses are placed onto a real bus by moving their bookings on the Dispatch Board. They cannot change status directly.',
      );
    }
    if (dto.status === AssignmentStatus.WAITING_LIST) {
      throw new BadRequestException(
        'WAITING_LIST is reserved for late bookings created after the dispatch seal.',
      );
    }

    // ── Guard: Dispatch is only allowed in the 12:00–cutoff window on the
    // day before departure, in both Manual and Auto mode (no ADMIN exemption).
    if (dto.status === AssignmentStatus.DISPATCHED) {
      await this.assertDispatchableWindow(before);
      if (!before.driverId && !dto.providerId) {
        throw new BadRequestException(
          `Cannot dispatch "${before.code ?? 'Bus'}" — choose a transport provider first. The provider will confirm the driver and vehicle.`,
        );
      }
      this.assertCrewAssigned(before, !before.driverId);
      this.assertFreelanceGuideConfirmed(before);
      if (!before.driverId) {
        await this.transportRequests.requestForDispatch(id, {
          actorId: actor?.id ?? null,
          providerId: dto.providerId ?? null,
        });
      }
      // The assigned crew must actually be available on the trip dates
      // (no approved leave) — assignment-time checks can be stale if leave
      // was approved after the crew was picked.
      await this.assertCrewAvailableForDates(
        before.guideId,
        before.driverId,
        before.startDate,
        before.endDate,
        id,
      );
      const unpaid = await this.prisma.booking.count({
        where: {
          assignmentId: id,
          status: { not: BookingStatus.CANCELED },
          channel: BookingProvider.WEBSITE,
          payment: PaymentStatus.PENDING,
          paymentMethod: PaymentMethod.PAYPAL,
          payLater: false,
        },
      });
      if (unpaid > 0) {
        throw new BadRequestException(
          'This bus has an unpaid PayPal booking. Complete the payment or cancel the booking before dispatch.',
        );
      }
    }
    // ── Guard: Recall (DISPATCHED → PENDING) is locked after the configured
    // recall cutoff on the departure day — the bus is considered en route. ──
    if (
      before.status === AssignmentStatus.DISPATCHED &&
      dto.status === AssignmentStatus.PENDING
    ) {
      await this.assertRecallAllowed(before);
    }

    // ── Guard: COMPLETED requires a verified TourReport AND locked money.
    // (Without the money check, a trip could read COMPLETED while Accounting
    // still has it in the verification queue — an inconsistent state.)
    if (dto.status === AssignmentStatus.COMPLETED) {
      const report = await this.prisma.tourReport.findUnique({
        where: { assignmentId: id },
      });
      if (!report || report.status !== 'VERIFIED') {
        throw new BadRequestException(
          'Cannot mark COMPLETED without a verified tour report. Guide must submit → Admin verifies → Then mark COMPLETED.',
        );
      }
      if (!report.moneyVerifiedAt) {
        throw new BadRequestException(
          'Cannot mark COMPLETED before Accounting locks the money. Verify the money sheet in the Accounting Room first.',
        );
      }
    }

    const dispatchResult = await this.prisma.assignment.findUnique({
      where: { id },
      select: {
        status: true,
        driverId: true,
        providerId: true,
        provider: { select: { isCompany: true } },
      },
    });
    const providerRequestSent =
      dto.status === AssignmentStatus.DISPATCHED &&
      !!dispatchResult?.providerId &&
      dispatchResult.provider?.isCompany === false &&
      !dispatchResult.driverId;

    // External-provider trips stay PENDING until the provider confirms the
    // driver and vehicle; only company-crewed trips flip to DISPATCHED here.
    const nextStatus =
      dto.status === AssignmentStatus.DISPATCHED && providerRequestSent
        ? AssignmentStatus.PENDING
        : dto.status;
    if (nextStatus !== dto.status) {
      const requestedAssignment = await this.findOne(id);
      await this.notifyGuideProviderRequested(requestedAssignment);
      await this.notifyAdminOffice(
        'Provider requested',
        `"${requestedAssignment.code ?? 'Bus'}" is waiting for the provider to confirm a driver and vehicle.`,
        {
          kind: 'PROVIDER_REQUESTED',
          assignmentId: id,
          url: '/bookings?tab=assignments',
        },
      );
      await this.sendDispatchMails(requestedAssignment, {
        includeAdmin: true,
        providerRequestSent: true,
        providerPending: true,
      });
      this.gateway.broadcastAssignmentChange(
        id,
        nextStatus,
        [requestedAssignment.guideId].filter(Boolean) as string[],
      );
      await this.auditService.log({
        entityType: 'Assignment',
        entityId: id,
        action: 'DISPATCH_PROVIDER_REQUEST',
        beforeData: { status: before.status },
        afterData: {
          status: nextStatus,
          providerId: requestedAssignment.providerId,
        },
      });
      return requestedAssignment;
    }

    // Switch the corresponding booking statuses.
    if (nextStatus === AssignmentStatus.DISPATCHED) {
      await this.prisma.booking.updateMany({
        where: { assignmentId: id, status: BookingStatus.PENDING },
        data: { status: BookingStatus.ASSIGNED },
      });
    } else if (nextStatus === AssignmentStatus.CANCELED) {
      await this.prisma.booking.updateMany({
        where: { assignmentId: id, status: BookingStatus.ASSIGNED },
        data: { status: BookingStatus.PENDING, assignmentId: null },
      });
    }

    const assignment = await this.prisma.assignment.update({
      where: { id },
      data: { status: nextStatus },
      include: this.include,
    });

    // ── Fire notifications + WebSocket ──
    const affectedUserIds = [assignment.driverId, assignment.guideId].filter(
      Boolean,
    ) as string[];
    const notifResult = await this.sendStatusNotifications(
      assignment,
      before.status,
      nextStatus,
    );
    if (dto.status === AssignmentStatus.DISPATCHED) {
      await this.sendDispatchMails(assignment, {
        includeAdmin: true,
        providerRequestSent,
      });
    }

    this.gateway.broadcastAssignmentChange(id, nextStatus, affectedUserIds);

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: `UPDATE_STATUS:${nextStatus}`,
      beforeData: { status: before.status },
      afterData: { status: nextStatus, providerRequestSent },
    });
    return this.findOne(id);
  }

  private async sendStatusNotifications(
    assignment: any,
    fromStatus: string,
    toStatus: string,
    options?: { skipAdminNotifications?: boolean },
  ) {
    const code = assignment.code ?? 'Bus';
    const tour = assignment.tourName ?? '';
    const startLabel = new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Ho_Chi_Minh',
    }).format(new Date(assignment.startDate));
    const affectedUserIds = [assignment.driverId, assignment.guideId].filter(
      Boolean,
    ) as string[];
    const result: any[] = [];

    for (const userId of affectedUserIds) {
      let type: NotificationType;
      let title: string;
      let body: string;
      let url = '/bookings?tab=assignments';

      switch (toStatus) {
        case AssignmentStatus.DISPATCHED:
          type = NotificationType.ASSIGNED;
          title = `✅ ${code} — confirmed`;
          body = `Trip ${tour} on ${startLabel} is confirmed. Check your schedule and pickup details before departure.`;
          url = userId === assignment.guideId ? '/tour-guide/my-trips' : '/driver/my-trips';
          break;
        case AssignmentStatus.TRANSFERRED:
          type = NotificationType.TRANSFERRED;
          title = `🔄 ${code} — Changed`;
          body = `Trip ${tour} has a new bus/seat. Check the new pickup schedule.`;
          url = userId === assignment.guideId ? '/tour-guide/my-trips' : '/driver/my-trips';
          break;
        case AssignmentStatus.VERIFYING:
          type = NotificationType.GENERAL;
          title = `⏳ ${code} — Awaiting verification`;
          body = `Trip report for ${tour} has been submitted. Waiting for Admin verification.`;
          break;
        case AssignmentStatus.CANCELED:
          type = NotificationType.CANCELED;
          title = `❌ ${code} — Canceled`;
          body = `Trip ${tour} has been canceled. Passengers were removed from the schedule.`;
          break;
        case AssignmentStatus.COMPLETED:
          type = NotificationType.GENERAL;
          title = `✅ ${code} — Completed`;
          body = `Trip ${tour} has ended.`;
          break;
        case AssignmentStatus.DRAFT_ASSIGNED:
          type = NotificationType.ASSIGNED;
          title = `📋 ${code} — Draft assigned`;
          body = `Trip ${tour} has been assigned a bus. Waiting for confirmation.`;
          url = userId === assignment.guideId ? '/tour-guide/my-trips' : '/driver/my-trips';
          break;
        default:
          type = NotificationType.GENERAL;
          title = `${code} — Status updated`;
          body = `Status changed: ${fromStatus} → ${toStatus}`;
      }

      const notif = await this.notificationService.create(
        userId,
        type,
        title,
        body,
        {
          assignmentId: assignment.id,
          fromStatus,
          toStatus,
          kind: 'DISPATCH_STATUS',
          url,
        },
      );
      result.push(notif);
      this.gateway.notifyUser(userId, 'notification', notif);
    }

    if (toStatus === AssignmentStatus.DISPATCHED) {
      if (assignment.providerId) {
        const providerUsers = await this.prisma.user.findMany({
          where: {
            providerId: assignment.providerId,
            role: RoleType.TRANSPORT_PROVIDER,
            isActive: true,
          },
          select: { id: true },
        });
        for (const user of providerUsers) {
          const notif = await this.notificationService.create(
            user.id,
            NotificationType.ASSIGNED,
            `✅ ${code} — transport confirmed`,
            `${tour} on ${startLabel} has been dispatched. The driver and vehicle on this route are confirmed.`,
            {
              assignmentId: assignment.id,
              kind: 'DISPATCH_STATUS',
              url: '/transport-provider/requests',
            },
          );
          result.push(notif);
          this.gateway.notifyUser(user.id, 'notification', notif);
        }
      }
      if (!options?.skipAdminNotifications) {
        await this.notifyAdminsOfDispatch(
          `✅ ${code} — dispatched`,
          `${tour || code} on ${startLabel} has been confirmed.`,
          { assignmentId: assignment.id },
        );
      }
      this.gateway.notifyAll('transport:refresh', {
        assignmentId: assignment.id,
        action: 'DISPATCHED',
      });
    }
    return result;
  }

  /** One in-app notification per Admin/Office for every dispatch (single,
   *  bulk or scheduled). Data URLs are safe internal app routes. */
  private async notifyAdminsOfDispatch(
    title: string,
    body: string,
    data: Record<string, any>,
  ) {
    const admins = await this.prisma.user.findMany({
      where: {
        role: { in: [RoleType.ADMIN, RoleType.OFFICE] },
        isActive: true,
      },
      select: { id: true },
    });
    for (const admin of admins) {
      const notif = await this.notificationService.create(
        admin.id,
        NotificationType.GENERAL,
        title,
        body,
        {
          ...data,
          kind: 'DISPATCH_SUMMARY',
          url: '/bookings?tab=assignments',
        },
      );
      this.gateway.notifyUser(admin.id, 'notification', notif);
    }
  }

  private async notifyAdminOffice(
    title: string,
    message: string,
    data: Record<string, unknown>,
  ) {
    const admins = await this.prisma.user.findMany({
      where: {
        role: { in: [RoleType.ADMIN, RoleType.OFFICE] },
        isActive: true,
      },
      select: { id: true },
    });
    for (const admin of admins) {
      const notif = await this.notificationService.create(
        admin.id,
        NotificationType.GENERAL,
        title,
        message,
        data,
      );
      this.gateway.notifyUser(admin.id, 'notification', notif);
    }
  }

  private async notifyGuideProviderRequested(assignment: any) {
    if (!assignment.guideId) return;
    const code = assignment.code ?? assignment.id;
    const tour = assignment.tourName ?? 'Tour';
    const notif = await this.notificationService.create(
      assignment.guideId,
      NotificationType.ASSIGNED,
      `✅ ${code} — dispatched to provider`,
      `${tour} has been dispatched to the transport provider. The driver and vehicle will be confirmed before departure.`,
      {
        kind: 'DISPATCH_STATUS',
        assignmentId: assignment.id,
        toStatus: AssignmentStatus.DISPATCHED,
        url: '/tour-guide/my-trips',
      },
    );
    this.gateway.notifyUser(assignment.guideId, 'notification', notif);
  }

  private async mailUsersByIds(
    userIds: string[],
    title: string,
    message: string,
    note: string,
    reference: string,
    details: TransportAlertDetail[] = [],
  ) {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (ids.length === 0) return;
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, isActive: true },
      select: { email: true },
    });
    const to = users
      .map((user) => user.email)
      .filter((email): email is string => !!email);
    if (to.length === 0) return;
    try {
      await this.mail.sendTransportAlert({
        to,
        title,
        message,
        note,
        reference,
        details,
      });
    } catch (error) {
      this.logger.warn(
        `Dispatch e-mail to ${to.join(', ')} failed: ${(error as Error).message}`,
      );
    }
  }

  private async mailAdminOffice(
    title: string,
    message: string,
    reference: string,
    details: TransportAlertDetail[] = [],
  ) {
    const users = await this.prisma.user.findMany({
      where: {
        role: { in: [RoleType.ADMIN, RoleType.OFFICE] },
        isActive: true,
      },
      select: { email: true },
    });
    const to = users
      .map((user) => user.email)
      .filter((email): email is string => !!email);
    if (to.length === 0) return;
    try {
      await this.mail.sendTransportAlert({
        to,
        title,
        message,
        note: MAIL_LOGIN_DETAIL_NOTE,
        reference,
        details,
      });
    } catch (error) {
      this.logger.warn(
        `Dispatch summary e-mail failed: ${(error as Error).message}`,
      );
    }
  }

  private async mailProviderUsers(
    providerId: string,
    title: string,
    message: string,
    note: string,
    reference: string,
    details: TransportAlertDetail[] = [],
  ) {
    const users = await this.prisma.user.findMany({
      where: {
        providerId,
        role: RoleType.TRANSPORT_PROVIDER,
        isActive: true,
      },
      select: { id: true },
    });
    await this.mailUsersByIds(
      users.map((user) => user.id),
      title,
      message,
      note,
      reference,
      details,
    );
  }

  private dispatchMailDetails(
    assignment: DispatchMailAssignment,
  ): TransportAlertDetail[] {
    const pickup = formatMailPickup(assignment.pickupInfo, assignment.bookings);
    return [
      {
        label: 'Bus',
        value: assignment.code ?? assignment.id,
        highlight: true,
      },
      { label: 'Tour', value: assignment.tourName ?? 'Tour' },
      {
        label: 'Departure',
        value: formatMailDateTime(assignment.startDate),
      },
      { label: 'Guests', value: `${assignment.totalPax ?? 0} pax` },
      { label: 'Guide', value: assignment.guide?.name ?? '-' },
      { label: 'Driver', value: assignment.driver?.name ?? '-' },
      { label: 'Vehicle', value: assignment.vehicle?.plateNumber ?? '-' },
      { label: 'Provider', value: assignment.provider?.name ?? '-' },
      ...(pickup ? [{ label: 'Pickup', value: pickup }] : []),
    ];
  }

  /** Called for both manual and scheduled dispatch (not for crew assignment). */
  private async sendDispatchMails(
    assignment: DispatchMailAssignment,
    options?: {
      includeAdmin?: boolean;
      providerRequestSent?: boolean;
      providerPending?: boolean;
    },
  ) {
    const ref = assignment.code ?? assignment.id;
    const details = this.dispatchMailDetails(assignment);
    const providerPending = !!options?.providerPending;

    if (assignment.guideId) {
      await this.mailUsersByIds(
        [assignment.guideId],
        `Trip confirmed: ${ref}`,
        providerPending
          ? 'Your trip has been dispatched to the transport provider. The driver and vehicle will be confirmed before departure.'
          : 'Your trip has been confirmed. Review the trip details below.',
        MAIL_LOGIN_DETAIL_NOTE,
        ref,
        details,
      );
    }
    if (assignment.driverId) {
      await this.mailUsersByIds(
        [assignment.driverId],
        `Trip confirmed: ${ref}`,
        'Your trip has been confirmed. Review the trip details below.',
        MAIL_LOGIN_DETAIL_NOTE,
        ref,
        details,
      );
    }
    if (assignment.providerId && !options?.providerRequestSent) {
      await this.mailProviderUsers(
        assignment.providerId,
        `Transport confirmed: ${ref}`,
        'This transport route has been confirmed. Review the trip details below.',
        MAIL_LOGIN_CONFIRM_NOTE,
        ref,
        details,
      );
    }
    if (options?.includeAdmin) {
      await this.mailAdminOffice(
        providerPending ? `Provider requested: ${ref}` : `Dispatched: ${ref}`,
        providerPending
          ? 'The trip below has been handed to a transport provider. It will be confirmed once the provider assigns a driver and vehicle.'
          : 'The trip below has been dispatched.',
        ref,
        details,
      );
    }
  }

  async assignBookings(
    id: string,
    dto: AssignBookingsDto,
    actor?: AuthenticatedUser,
  ) {
    const assignment = await this.findOne(id);
    this.assertDetailsUnlocked(assignment, actor);
    if (assignment.status !== AssignmentStatus.WAITING_LIST) {
      await this.assertNotSealed(
        assignment.startDate,
        'add bookings to a bus',
        assignment.status,
      );
    }
    const bookingsToAssign = await this.prisma.booking.findMany({
      where: { id: { in: dto.bookingIds } },
      select: {
        id: true,
        assignmentId: true,
        startingDate: true,
        tour: { select: { durationDays: true, name: true } },
      },
    });
    const busy = bookingsToAssign.find(
      (b) => b.assignmentId && b.assignmentId !== id,
    );
    if (busy) {
      throw new BadRequestException(
        `Booking ${busy.id} is already assigned to another assignment`,
      );
    }

    // Validate that all bookings have the same tour
    const tourNames = [
      ...new Set(
        bookingsToAssign
          .map((b) => b.tour?.name)
          .filter((n): n is string => !!n),
      ),
    ];
    if (tourNames.length > 1) {
      throw new BadRequestException(
        `Cannot assign bookings with different tours to the same assignment. Tours: ${tourNames.join(', ')}`,
      );
    }

    // Validate that all bookings have the same startingDate
    const uniqueStartDates = [
      ...new Set(
        bookingsToAssign
          .map((b) => b.startingDate?.toISOString().split('T')[0])
          .filter((d): d is string => !!d),
      ),
    ];
    if (uniqueStartDates.length > 1) {
      throw new BadRequestException(
        `Cannot assign bookings with different dates to the same assignment. Dates: ${uniqueStartDates.join(', ')}`,
      );
    }

    const maxSeq = await this.prisma.booking.aggregate({
      where: { assignmentId: id },
      _max: { paxSequence: true },
    });

    await this.prisma.$transaction(
      bookingsToAssign.map((booking, i) =>
        this.prisma.booking.update({
          where: { id: booking.id },
          data: {
            assignmentId: id,
            paxSequence: (maxSeq._max.paxSequence ?? 0) + i + 1,
            status: BookingStatus.ASSIGNED,
          },
        }),
      ),
    );

    // Sync assignment dates and tour name from bookings
    if (uniqueStartDates.length === 1) {
      const startDate = new Date(uniqueStartDates[0]);
      const durationDays = bookingsToAssign[0]?.tour?.durationDays ?? 1;
      const endDate = new Date(startDate);
      endDate.setDate(endDate.getDate() + durationDays - 1);
      await this.assertCrewAvailableForDates(
        assignment.guideId,
        assignment.driverId,
        startDate,
        endDate,
        id,
      );
      await this.prisma.assignment.update({
        where: { id },
        data: {
          startDate,
          endDate,
          durationDays,
          tourName: tourNames[0] ?? assignment.tourName,
        },
      });
    }

    await this.refreshSummary(id);

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'ASSIGN_BOOKINGS',
      afterData: { bookingIds: dto.bookingIds },
    });
    this.gateway.notifyAll('board:refresh', {
      assignmentId: id,
      action: 'assign_bookings',
    });
    await this.confirmLateBookings(dto.bookingIds);
    return this.findOne(id);
  }

  async removeBooking(
    id: string,
    bookingId: string,
    actor?: AuthenticatedUser,
  ) {
    const assignment = await this.findOne(id);
    this.assertDetailsUnlocked(assignment, actor);
    if (assignment.status !== AssignmentStatus.WAITING_LIST) {
      await this.assertNotSealed(
        assignment.startDate,
        'remove bookings from a bus',
        assignment.status,
      );
    }
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking || booking.assignmentId !== id) {
      throw new NotFoundException('Booking not in this assignment');
    }
    await this.prisma.booking.update({
      where: { id: bookingId },
      data: {
        assignmentId: null,
        paxSequence: 0,
        status: BookingStatus.PENDING,
      },
    });
    await this.refreshSummary(id);
    this.gateway.notifyAll('board:refresh', {
      assignmentId: id,
      action: 'remove_booking',
    });
    return this.findOne(id);
  }

  // ─── Drag & drop on the Dispatch Board ──────────────────────────────────
  /** Reorders the passengers in a bus following the admin's drag order. */
  async reorderBookings(
    id: string,
    bookingIds: string[],
    actor?: AuthenticatedUser,
  ) {
    const assignment = await this.findOne(id);
    this.assertDetailsUnlocked(assignment, actor);
    await this.assertNotSealed(
      assignment.startDate,
      'reorder passengers',
      assignment.status,
    );
    const result = await this.board.reorder(id, bookingIds);
    if (result.error) throw new BadRequestException(result.error);
    this.gateway.notifyAll('board:refresh', {
      assignmentId: id,
      action: 'reorder',
    });
    return this.findOne(id);
  }

  /** Drag-and-drop a booking from this bus to another bus. */
  async moveBooking(
    fromAssignmentId: string,
    bookingId: string,
    toAssignmentId: string,
    actor?: AuthenticatedUser,
  ) {
    const [fromAssignment, toAssignment] = await Promise.all([
      this.findOne(fromAssignmentId),
      this.findOne(toAssignmentId),
    ]);
    this.assertDetailsUnlocked(fromAssignment, actor);
    this.assertDetailsUnlocked(toAssignment, actor);
    // After the seal, the ONLY allowed passenger change is placing a late
    // booking from the waiting list onto a real bus. That can happen as soon as
    // the day is sealed at 21:00 the night before — an in-time bus that still
    // has a free seat stays open for this one case.
    if (fromAssignment.status !== AssignmentStatus.WAITING_LIST) {
      await this.assertNotSealed(
        fromAssignment.startDate,
        'move bookings',
        fromAssignment.status,
      );
      await this.assertNotSealed(
        toAssignment.startDate,
        'move bookings',
        toAssignment.status,
      );
    }

    // Validate that the booking's tour matches the target assignment's tour
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: { tour: { select: { name: true } } },
    });

    if (
      booking?.tour?.name &&
      toAssignment?.tourName &&
      booking.tour.name !== toAssignment.tourName
    ) {
      throw new BadRequestException(
        `Cannot move booking to a bus with a different tour. Booking tour: ${booking.tour.name}, Target bus tour: ${toAssignment.tourName}`,
      );
    }

    const result = await this.board.move(
      fromAssignmentId,
      bookingId,
      toAssignmentId,
    );
    if (result.error) throw new BadRequestException(result.error);
    // Record the origin as evidence: the bus this passenger was moved out of →
    // keep it coloured/tagged on the board. The source bus may be auto-deleted
    // when its last passenger leaves, so always keep its code as text as well.
    const sourceStillExists = await this.prisma.assignment.findUnique({
      where: { id: fromAssignmentId },
      select: { id: true },
    });
    await this.prisma.booking.update({
      where: { id: bookingId },
      data: {
        movedFromBusId: sourceStillExists ? fromAssignmentId : null,
        movedFromBusCode: fromAssignment?.code ?? null,
      },
    });
    await this.confirmLateBookings([bookingId]);
    await this.notifyMoveBooking(fromAssignment, toAssignment, bookingId);
    this.gateway.notifyAll('board:refresh', {
      assignmentId: fromAssignmentId,
      action: 'move_out',
    });
    this.gateway.notifyAll('board:refresh', {
      assignmentId: toAssignmentId,
      action: 'move_in',
    });
    return this.findOne(toAssignmentId);
  }

  /**
   * A late booking's confirmation mail is held while it sits on the Waiting
   * List. Once an operator places it on a real bus, send the template mail.
   */
  private async confirmLateBookings(bookingIds: string[]) {
    if (bookingIds.length === 0) return;
    try {
      const bookings = await this.prisma.booking.findMany({
        where: {
          id: { in: bookingIds },
          lateBooking: true,
          confirmationEmailSentAt: null,
          OR: [
            { payment: PaymentStatus.PAID },
            { payLater: true },
          ],
        },
        select: { id: true },
      });
      for (const booking of bookings) {
        void this.mail.sendBookingConfirmation(booking.id);
      }
    } catch (error) {
      this.logger.warn(
        `Could not release late-booking confirmation: ${(error as Error).message}`,
      );
    }
  }

  /** Notifies both ends of a passenger move with the full A → B context.
   *  A waiting-list source has no crew, so Admin/Office receive the source-side
   *  notice instead. */
  private async notifyMoveBooking(from: any, to: any, bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: { bookingRef: true, customerName: true },
    });
    const fromCode = from?.code ?? 'Bus A';
    const toCode = to?.code ?? 'Bus B';
    const guest = `${booking?.customerName ?? 'Passenger'}${booking?.bookingRef ? ` (${booking.bookingRef})` : ''}`;
    const title = `🔄 ${fromCode} → ${toCode} — Passenger moved`;
    const commonData = {
      kind: 'MOVE_BOOKING',
      bookingId,
      fromAssignmentId: from?.id ?? null,
      toAssignmentId: to?.id ?? null,
      fromCode,
      toCode,
    };
    const recipients: {
      id: string;
      side: 'from' | 'to';
      role: 'guide' | 'driver' | 'provider';
    }[] = [];
    const addUsers = (
      ids: (string | null | undefined)[],
      side: 'from' | 'to',
      role: 'guide' | 'driver' | 'provider',
    ) => {
      for (const id of ids) {
        if (!id) continue;
        if (!recipients.some((r) => r.id === id)) {
          recipients.push({ id, side, role });
        }
      }
    };
    addUsers([from?.guideId], 'from', 'guide');
    addUsers([from?.driverId], 'from', 'driver');
    addUsers([to?.guideId], 'to', 'guide');
    addUsers([to?.driverId], 'to', 'driver');

    const providerIds = new Set(
      [from?.providerId, to?.providerId].filter(Boolean) as string[],
    );
    if (providerIds.size > 0) {
      const providerUsers = await this.prisma.user.findMany({
        where: {
          role: RoleType.TRANSPORT_PROVIDER,
          providerId: { in: [...providerIds] },
          isActive: true,
        },
        select: { id: true, providerId: true },
      });
      for (const user of providerUsers) {
        addUsers(
          [user.id],
          user.providerId === from?.providerId ? 'from' : 'to',
          'provider',
        );
      }
    }

    if (from?.status === AssignmentStatus.WAITING_LIST) {
      await this.notifyAdminOffice(
        `🔄 Late booking placed — ${fromCode} → ${toCode}`,
        `Booking ${guest} was placed from ${fromCode} into ${toCode}. Check the passenger list before departure.`,
        { ...commonData, kind: 'LATE_BOOKING_PLACED', url: '/bookings?tab=assignments' },
      );
    }

    for (const r of recipients) {
      const url =
        r.role === 'guide'
          ? '/tour-guide/my-trips'
          : r.role === 'driver'
            ? '/driver/my-trips'
            : '/transport-provider/requests';
      const body =
        r.side === 'from'
          ? `Booking ${guest} was moved out of bus ${fromCode} into bus ${toCode}.`
          : `Booking ${guest} was placed into your bus ${toCode} from ${fromCode}. Check the passenger list before departure.`;
      try {
        const notif = await this.notificationService.create(
          r.id,
          NotificationType.TRANSFERRED,
          title,
          body,
          { ...commonData, url },
        );
        this.gateway.notifyUser(r.id, 'notification', notif);
      } catch (error) {
        this.logger.warn(
          `Could not notify passenger move for user ${r.id}: ${(error as Error).message}`,
        );
      }
    }
  }

  /**
   * Re-aggregates the important assignment information (tourName/tourType/durationDays/
   * pickupInfo) from the current bookings — called after adding/removing a booking.
   */
  private async refreshSummary(assignmentId: string) {
    const bookings = await this.prisma.booking.findMany({
      where: { assignmentId },
      include: {
        tour: { select: { durationDays: true, type: true, name: true } },
      },
    });

    // Resolve any missing coordinates from the Coordinate table (by hotelName or address).
    for (const b of bookings) {
      if (b.latitude != null && b.longitude != null) continue;
      const key = b.hotelName ?? b.address;
      if (!key) continue;
      const match = await this.prisma.coordinate.findFirst({
        where: {
          OR: [
            { hotelName: { equals: key, mode: 'insensitive' } },
            { address: { equals: key, mode: 'insensitive' } },
          ],
        },
      });
      if (!match) continue;
      await this.prisma.booking.update({
        where: { id: b.id },
        data: {
          latitude: match.latitude,
          longitude: match.longitude,
          address: b.address ?? match.address,
        },
      });
      b.latitude = match.latitude;
      b.longitude = match.longitude;
    }

    const first = bookings[0];
    const tourName =
      bookings.find((b) => b.tour?.name)?.tour?.name ??
      bookings.find((b) => b.tourName)?.tourName ??
      first?.tour?.name ??
      undefined;
    const tourType =
      bookings.find((b) => b.tourType)?.tourType ??
      first?.tour?.type ??
      undefined;
    const durationDays = first?.tour?.durationDays ?? 1;
    const totalPax = bookings.reduce((sum, b) => sum + (b.totalPax ?? 0), 0);

    if (bookings.length === 0) {
      await this.board.cleanupAssignmentIfEmpty(assignmentId);
      return;
    }

    // Auto-cancel assignment if no active bookings remain
    const activeBookings = bookings.filter(
      (b) => b.status !== BookingStatus.CANCELED,
    );
    if (activeBookings.length === 0 && bookings.length > 0) {
      await this.prisma.assignment.update({
        where: { id: assignmentId },
        data: { status: AssignmentStatus.CANCELED },
      });
      this.gateway.notifyAll('board:refresh', {
        assignmentId,
        action: 'auto_cancel',
      });
      return;
    }

    // Centroid of the pickup points that have coordinates → map centre for the whole trip.
    const geo = bookings.filter(
      (b) => b.latitude != null && b.longitude != null,
    );
    const latitude =
      geo.length > 0
        ? geo.reduce((s, b) => s + b.latitude!, 0) / geo.length
        : null;
    const longitude =
      geo.length > 0
        ? geo.reduce((s, b) => s + b.longitude!, 0) / geo.length
        : null;

    await this.prisma.assignment.update({
      where: { id: assignmentId },
      data: { tourName, tourType, durationDays, totalPax, latitude, longitude },
    });
  }

  /**
   * Sync assignment dates from its bookings.
   * Uses the most common startingDate among bookings, or the earliest if tied.
   * Recalculates endDate = startDate + durationDays - 1.
   */
  /**
   * Move the trip to the date its passengers actually travel on.
   *
   * The date logic lives in the board service (one place, so the pipeline and
   * this endpoint can never drift apart) — this method only keeps the
   * endpoint's "there is nothing to sync" errors.
   */
  async syncDatesFromBookings(assignmentId: string, actor?: AuthenticatedUser) {
    const assignment = await this.findOne(assignmentId);
    this.assertDetailsUnlocked(assignment, actor);
    if (assignment.status !== AssignmentStatus.WAITING_LIST) {
      await this.assertNotSealed(
        assignment.startDate,
        'change the trip dates',
        assignment.status,
      );
    }
    const bookings = await this.prisma.booking.findMany({
      where: { assignmentId },
      select: { startingDate: true },
    });
    if (bookings.length === 0) {
      throw new BadRequestException(
        'Assignment has no bookings to sync dates from',
      );
    }
    const hasDate = bookings.some((b) => b.startingDate);
    if (!hasDate) {
      throw new BadRequestException('No bookings with valid startingDate');
    }
    await this.board.syncDatesFromBookings(assignmentId);
    return this.findOne(assignmentId);
  }

  async confirmPartnerHandoff(
    id: string,
    dto: ConfirmPartnerHandoffDto,
    actor: AuthenticatedUser,
  ) {
    if (actor.role !== RoleType.ADMIN && actor.role !== RoleType.OFFICE) {
      throw new ForbiddenException(
        'Only management (ADMIN/OFFICE) can hand a trip to a partner agency',
      );
    }
    const assignment = await this.findOne(id);
    if (assignment.status === AssignmentStatus.COMPLETED) {
      throw new BadRequestException('Tour already completed');
    }
    if (assignment.status === AssignmentStatus.CANCELED) {
      throw new BadRequestException('Canceled assignment cannot be outsourced');
    }
    if (
      assignment.status === AssignmentStatus.DISPATCHED ||
      assignment.status === AssignmentStatus.VERIFYING
    ) {
      throw new ConflictException(
        'A dispatched or submitted trip cannot be handed to a partner. Return/reopen it first.',
      );
    }
    if (assignment.tourReport?.moneyVerifiedAt) {
      throw new ConflictException('Money is already locked for this trip');
    }
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Partner amount must be greater than 0');
    }
    const partner = await this.prisma.partnerAgency.findUnique({
      where: { id: dto.partnerId },
    });
    if (!partner) throw new NotFoundException('Partner agency not found');
    if (!partner.isActive) {
      throw new BadRequestException('Partner agency is inactive');
    }

    const now = systemNow();
    const currency = (dto.currency ?? 'VND').trim().toUpperCase() || 'VND';
    await this.prisma.$transaction(async (tx) => {
      await tx.assignment.update({
        where: { id },
        data: {
          executionMode: AssignmentExecutionMode.OUTSOURCED_PARTNER,
          partnerId: partner.id,
          partnerStatus: PartnerHandoffStatus.HANDED_OFF,
          partnerContractRef: dto.contractRef?.trim() || null,
          partnerAmount: new Prisma.Decimal(amount),
          partnerCurrency: currency,
          partnerMoneyFlow: dto.moneyFlow,
          partnerConfirmedById: actor.id,
          partnerConfirmedByName: actor.name ?? actor.email ?? null,
          partnerConfirmedAt: now,
          partnerReturnedAt: null,
          partnerReturnNote: null,
          guideId: null,
          driverId: null,
          vehicleId: null,
          providerId: null,
          reportVerifierId: null,
          status: AssignmentStatus.VERIFYING,
        },
      });
      await tx.tourReport.upsert({
        where: { assignmentId: id },
        update: {
          submittedById: actor.id,
          submittedByName: actor.name ?? actor.email ?? null,
          submittedAt: now,
          notes: dto.note?.trim() || null,
          status: 'SUBMITTED',
          sourceType: TourReportSource.OUTSOURCED_PARTNER,
          verifiedById: null,
          verifiedByName: null,
          verifiedAt: null,
          verificationNotes: null,
          settlementFlow: null,
          netAmount: null,
          moneyVerifiedById: null,
          moneyVerifiedByName: null,
          moneyVerifiedAt: null,
          moneyVerificationNote: null,
          moneyPayableToId: null,
          moneyPayeeType: MoneyPayeeType.PARTNER,
          moneyPartnerId: partner.id,
          moneyRejectedAt: null,
          moneyRejectedById: null,
          moneyRejectedByName: null,
          moneyRejectionReason: null,
          finalizedById: null,
          finalizedByName: null,
          finalizedAt: null,
        },
        create: {
          assignmentId: id,
          submittedById: actor.id,
          submittedByName: actor.name ?? actor.email ?? null,
          submittedAt: now,
          notes: dto.note?.trim() || null,
          status: 'SUBMITTED',
          sourceType: TourReportSource.OUTSOURCED_PARTNER,
          moneyPayeeType: MoneyPayeeType.PARTNER,
          moneyPartnerId: partner.id,
        },
      });
    });

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'PARTNER_HANDOFF',
      afterData: {
        partnerId: partner.id,
        partnerName: partner.name,
        amount,
        currency,
        moneyFlow: dto.moneyFlow,
        contractRef: dto.contractRef ?? null,
      } as Prisma.InputJsonValue,
      changedBy: actor.id,
    });
    this.gateway.notifyAll('board:refresh', {
      assignmentId: id,
      action: 'partner_handoff',
    });
    return this.findOne(id);
  }

  async returnPartnerHandoff(
    id: string,
    dto: ReturnPartnerHandoffDto,
    actor: AuthenticatedUser,
  ) {
    if (actor.role !== RoleType.ADMIN && actor.role !== RoleType.OFFICE) {
      throw new ForbiddenException(
        'Only management (ADMIN/OFFICE) can return a partner trip',
      );
    }
    const reason = dto.reason?.trim();
    if (!reason || reason.length < 5) {
      throw new BadRequestException('A return reason is required');
    }
    const assignment = await this.findOne(id);
    if (assignment.partnerStatus !== PartnerHandoffStatus.HANDED_OFF) {
      throw new BadRequestException('This trip is not handed off to a partner');
    }
    if (assignment.tourReport?.moneyVerifiedAt) {
      throw new ConflictException(
        'Money is already locked — the partner trip cannot be returned',
      );
    }

    const booking = await this.prisma.booking.findFirst({
      where: { assignmentId: id },
      select: { tour: { select: { requiresGuide: true } } },
    });
    const nextMode =
      booking?.tour?.requiresGuide === false
        ? AssignmentExecutionMode.COMPANY_DRIVER_ONLY
        : AssignmentExecutionMode.COMPANY_GUIDED;

    await this.prisma.$transaction(async (tx) => {
      await tx.tourReport.deleteMany({ where: { assignmentId: id } });
      await tx.assignment.update({
        where: { id },
        data: {
          executionMode: nextMode,
          partnerStatus: PartnerHandoffStatus.RETURNED,
          partnerReturnedAt: systemNow(),
          partnerReturnNote: reason,
          status: AssignmentStatus.PENDING,
          guideId: null,
          driverId: null,
        },
      });
    });

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'PARTNER_RETURN',
      afterData: {
        reason,
        partnerId: assignment.partnerId,
        partnerName: assignment.partner?.name ?? null,
      } as Prisma.InputJsonValue,
      changedBy: actor.id,
    });
    this.gateway.notifyAll('board:refresh', {
      assignmentId: id,
      action: 'partner_return',
    });
    return this.findOne(id);
  }

  // ─── Tour Report: guide submits the report → accounting verifies → Tour COMPLETED ──

  /**
   * The guide (or OFFICE on their behalf) submits the tour report after the trip ends.
   * The assignment stays DISPATCHED until accounting verifies it.
   */
  async submitTourReport(
    id: string,
    dto: SubmitTourReportDto,
    actor: AuthenticatedUser,
  ) {
    const assignment = await this.findOne(id);
    if (this.isOutsourced(assignment)) {
      throw new BadRequestException(
        'This trip is handled by a partner agency — use the partner handoff accounting flow.',
      );
    }
    if (assignment.status === AssignmentStatus.COMPLETED) {
      throw new BadRequestException('Tour already completed');
    }
    if (assignment.status === AssignmentStatus.CANCELED) {
      throw new BadRequestException(
        'Canceled assignment cannot submit a report',
      );
    }
    this.assertGuideConfirmedForReport(assignment);
    if (
      actor.role !== RoleType.ADMIN &&
      actor.role !== RoleType.OFFICE &&
      assignment.guideId !== actor.id
    ) {
      throw new BadRequestException(
        'Only the assigned tour guide or office staff can submit the tour report',
      );
    }
    if (actor.role !== RoleType.ADMIN && actor.role !== RoleType.OFFICE) {
      const tourStart = this.dispatchPolicy.dayRange(
        assignment.startDate,
      ).start;
      if (systemNowMs() < tourStart.getTime()) {
        throw new BadRequestException(
          'This tour has not started yet. Submit the report after the tour begins.',
        );
      }
    }

    const latest = await this.prisma.tourReport.findUnique({
      where: { assignmentId: id },
    });

    // A report needs at least one money entry — tell the user to add
    // Collect/Expense lines first instead of submitting an empty sheet.
    const entryCount = await this.prisma.settlement.count({
      where: { assignmentId: id },
    });
    if (entryCount === 0 && !assignment.groupRef) {
      throw new BadRequestException(
        'Add at least one Collect/Expense entry before submitting the report to Accounting.',
      );
    }

    const report = await this.prisma.tourReport.upsert({
      where: { assignmentId: id },
      update: {
        submittedById: actor.id,
        submittedByName: actor.name,
        submittedAt: systemNow(),
        actualPax: dto.actualPax,
        pickupNotes: dto.pickupNotes,
        distanceKm: dto.distanceKm,
        fuelCost: dto.fuelCost,
        tollParking: dto.tollParking,
        notes: dto.notes,
        status: 'SUBMITTED',
        sourceType:
          assignment.executionMode ===
          AssignmentExecutionMode.COMPANY_DRIVER_ONLY
            ? TourReportSource.DRIVER_ONLY_DIRECT
            : TourReportSource.GUIDE_REPORT,
        evidenceImages: (dto.evidenceImages ??
          (Array.isArray(latest?.evidenceImages)
            ? latest.evidenceImages
            : [])) as any,
        verifiedById: null,
        verifiedByName: null,
        verifiedAt: null,
        verificationNotes: null,
        // The submitter edits and resubmits -> the trip returns to the Accounting queue.
        moneyRejectedAt: null,
        moneyRejectedById: null,
        moneyRejectedByName: null,
        moneyRejectionReason: null,
      },
      create: {
        assignmentId: id,
        submittedById: actor.id,
        submittedByName: actor.name,
        actualPax: dto.actualPax,
        pickupNotes: dto.pickupNotes,
        distanceKm: dto.distanceKm,
        fuelCost: dto.fuelCost,
        tollParking: dto.tollParking,
        notes: dto.notes,
        status: 'SUBMITTED',
        sourceType:
          assignment.executionMode ===
          AssignmentExecutionMode.COMPANY_DRIVER_ONLY
            ? TourReportSource.DRIVER_ONLY_DIRECT
            : TourReportSource.GUIDE_REPORT,
        evidenceImages: (dto.evidenceImages ?? []) as any,
      },
    });

    // After the guide submits → move the trip to VERIFYING to show "awaiting Admin/Accounting verification".
    // (Fake progress: the UI displays the awaiting-verification status.)
    if (
      assignment.status === AssignmentStatus.DISPATCHED ||
      (assignment.executionMode ===
        AssignmentExecutionMode.COMPANY_DRIVER_ONLY &&
        (assignment.status === AssignmentStatus.PENDING ||
          assignment.status === AssignmentStatus.DRAFT_ASSIGNED ||
          assignment.status === AssignmentStatus.TRANSFERRED))
    ) {
      await this.prisma.assignment.update({
        where: { id },
        data: { status: AssignmentStatus.VERIFYING },
      });
    }

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'SUBMIT_TOUR_REPORT',
      afterData: { reportId: report.id, submittedByName: actor.name },
      changedBy: actor.id,
    });

    return report;
  }

  /**
   * The guide (or OFFICE on their behalf) uploads receipt images for the trip.
   * Images are stored in the guide's folder by tour date: evidence/{guide}_{guideId}/{YYYY-MM-DD}/…
   * Only writes files — the URLs are sent along when submitting the report (evidenceImages).
   */
  async uploadReportImage(
    id: string,
    file: Express.Multer.File,
    actor: AuthenticatedUser,
  ) {
    if (!file?.buffer) {
      throw new BadRequestException('No file uploaded');
    }
    const assignment = await this.findOne(id);
    if (assignment.status === AssignmentStatus.COMPLETED) {
      throw new BadRequestException('Tour already completed');
    }
    if (assignment.status === AssignmentStatus.CANCELED) {
      throw new BadRequestException(
        'Canceled assignment cannot upload evidence',
      );
    }
    if (
      actor.role !== RoleType.ADMIN &&
      actor.role !== RoleType.OFFICE &&
      assignment.guideId !== actor.id
    ) {
      throw new BadRequestException(
        'Only the assigned tour guide or office staff can upload evidence',
      );
    }

    const owner = assignment.guide ??
      assignment.driver ?? { id: actor.id, email: null, name: null };
    const ownerDir = userStorageDir(owner.id, owner.email, owner.name);
    const ext = (file.originalname.split('.').pop() || '').toLowerCase();
    const safeName = (file.originalname.split('/').pop() || 'file').replace(
      /[^\w.\- ]/g,
      '_',
    );
    const storageKey = pendingEvidenceKey(
      ownerDir,
      assignment.id,
      file.originalname,
    );

    const { url } = await this.storage.save(storageKey, file.buffer, {
      contentType: file.mimetype || undefined,
    });
    const entry = {
      name: safeName,
      url,
      ext,
      mimeType: file.mimetype || null,
      size: file.size ?? file.buffer.length,
      storageKey,
      uploadedAt: systemNow().toISOString(),
      uploadedByName: actor.name ?? actor.email ?? null,
    };

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'UPLOAD_TOUR_REPORT_IMAGE',
      afterData: { url },
      changedBy: actor.id,
    });

    return entry;
  }

  /**
   * Admin/Office verifies the tour report content (not the money).
   * This verifies the report data (actualPax, pickupNotes, distanceKm, etc.) is correct.
   * Money verification is separate via Accounting Room.
   * VERIFIED → report status = VERIFIED (content verified).
   * REJECTED → report status = REJECTED (guide needs to resubmit).
   */
  async verifyTourReport(
    id: string,
    dto: VerifyTourReportDto,
    actor: AuthenticatedUser,
  ) {
    if (actor.role !== RoleType.ADMIN && actor.role !== RoleType.OFFICE) {
      throw new BadRequestException(
        'Only management (ADMIN/OFFICE) can verify tour reports',
      );
    }

    const assignment = await this.findOne(id);
    const report = await this.prisma.tourReport.findUnique({
      where: { assignmentId: id },
    });
    if (!report) {
      throw new NotFoundException(
        'No tour report submitted for this assignment',
      );
    }
    if (report.status === 'VERIFIED') {
      throw new BadRequestException('Tour report already verified');
    }

    const updated = await this.prisma.tourReport.update({
      where: { id: report.id },
      data: {
        status: dto.status,
        verifiedById: actor.id,
        verifiedByName: actor.name,
        verifiedAt: systemNow(),
        verificationNotes: dto.verificationNotes,
      },
    });

    // Verify on the bus does BOTH steps when possible, so it stays in sync
    // with the verification queue (same trip verified from either place):
    // 1. content verified (above) — always.
    // 2. money locked + trip completed — when the sheet is lockable
    //    (entries exist, guide assigned, not previously returned).
    // Otherwise the trip stays VERIFYING and Accounting finishes the money
    // in the queue.
    if (dto.status === 'VERIFIED' && report.moneyVerifiedAt) {
      // Money was already locked earlier (e.g. from the queue) — just close out.
      await this.prisma.$transaction([
        this.prisma.assignment.update({
          where: { id },
          data: { status: AssignmentStatus.COMPLETED },
        }),
        this.prisma.tourReport.update({
          where: { id: report.id },
          data: {
            finalizedById: actor.id,
            finalizedByName: actor.name,
            finalizedAt: systemNow(),
          },
        }),
      ]);
    } else if (
      dto.status === 'VERIFIED' &&
      !report.moneyVerifiedAt &&
      !report.moneyRejectedAt &&
      !this.isOutsourced(assignment) &&
      this.canVerifyMoney(actor)
    ) {
      // Money still open — try to lock it right here so one Verify finishes
      // everything (same rules as the Accounting queue: needs entries + payee).
      const lines = await this.prisma.settlement.findMany({
        where: { assignmentId: id },
        include: { category: { select: { flowType: true } } },
      });
      let collected = 0;
      let paid = 0;
      for (const r of lines) {
        const amount = Number(r.amount);
        if (r.category?.flowType === FeeFlowType.COLLECT_MONEY)
          collected += amount;
        else paid += amount;
      }
      const round2 = (v: number) => Math.round(v * 100) / 100;
      const payee = this.resolveReportPayee(assignment);
      if (lines.length > 0 && payee.userId) {
        const net = round2(collected - paid);
        const flow =
          collected >= paid ? FeeFlowType.COLLECT_MONEY : FeeFlowType.PAY_MONEY;
        const now = systemNow();
        await this.prisma.$transaction([
          this.prisma.tourReport.update({
            where: { id: report.id },
            data: {
              settlementFlow: flow,
              netAmount: new Prisma.Decimal(net),
              moneyPayableToId: payee.userId,
              moneyPayeeType: payee.payeeType,
              moneyPartnerId: null,
              moneyVerifiedById: actor.id,
              moneyVerifiedByName: actor.name ?? null,
              moneyVerifiedAt: now,
              moneyVerificationNote: dto.verificationNotes ?? null,
              moneyRejectedAt: null,
              moneyRejectedById: null,
              moneyRejectedByName: null,
              moneyRejectionReason: null,
              finalizedById: actor.id,
              finalizedByName: actor.name,
              finalizedAt: now,
            },
          }),
          this.prisma.assignment.update({
            where: { id },
            data: {
              status: AssignmentStatus.COMPLETED,
              reportVerifierId: actor.id,
            },
          }),
        ]);
        await this.auditService.log({
          entityType: 'TourReport',
          entityId: report.id,
          action: 'VERIFY_MONEY',
          afterData: {
            netAmount: net,
            flow,
            payableToId: payee.userId,
            payeeType: payee.payeeType,
            fromBoardVerify: true,
          },
          changedBy: actor.id,
        });
        const payeeName =
          assignment.guide?.name ?? assignment.driver?.name ?? payee.userId;
        if (report.submittedById) {
          const notif = await this.notificationService.create(
            report.submittedById,
            NotificationType.MONEY_VERIFIED,
            `✅ Money sheet "${assignment.code}" has been confirmed`,
            `Accounting has checked the money for trip ${assignment.tourName ?? ''} and locked the money for ${payeeName}.`,
            { assignmentId: id },
          );
          this.gateway.notifyUser(report.submittedById, 'notification', notif);
        }
      }
      // else: no entries or no payee yet — stays VERIFYING; add entries /
      // assign crew first, then verify (Accounting can finish in the queue).
    }

    if (dto.status === 'REJECTED') {
      // Rejected → reset the verifier so the guide can resubmit; the bus shows the "Need to verify again" tag.
      await this.prisma.assignment.update({
        where: { id },
        data: { reportVerifierId: null },
      });
    }

    if (dto.status === 'VERIFIED') {
      await this.drive.publishTourReportEvidence(id).catch((error) => {
        this.logger.warn(
          `Could not publish evidence for assignment ${id}: ${(error as Error).message}`,
        );
      });
    }

    // ── Notify guide/driver/provider about report verification ──
    {
      const isVerified = dto.status === 'VERIFIED';
      const notifType = isVerified
        ? NotificationType.REPORT_VERIFIED
        : NotificationType.REPORT_REJECTED;
      const title = isVerified
        ? `✅ Report "${assignment.code}" has been confirmed`
        : `❌ Report "${assignment.code}" was rejected`;
      const body = isVerified
        ? `Tour report ${assignment.tourName ?? ''} has been confirmed.`
        : `Tour report ${assignment.tourName ?? ''} was rejected. ${dto.verificationNotes ?? ''}`;
      const ids = new Set<string>();
      if (assignment.guideId) ids.add(assignment.guideId);
      if (assignment.driverId) ids.add(assignment.driverId);
      if (assignment.providerId) {
        const providerUsers = await this.prisma.user.findMany({
          where: { role: RoleType.TRANSPORT_PROVIDER, providerId: assignment.providerId, isActive: true },
          select: { id: true },
        });
        for (const u of providerUsers) ids.add(u.id);
      }
      for (const userId of ids) {
        try {
          const notif = await this.notificationService.create(userId, notifType, title, body, {
            assignmentId: id,
            reportStatus: dto.status,
          });
          this.gateway.notifyUser(userId, 'notification', notif);
        } catch {
          // Notifications must never break report verification.
        }
      }
    }

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: `VERIFY_TOUR_REPORT:${dto.status}`,
      beforeData: { reportStatus: report.status },
      afterData: { reportId: updated.id, verifiedByName: actor.name },
      changedBy: actor.id,
    });

    this.gateway.notifyAll('board:refresh', {
      assignmentId: id,
      action: `verify_report_${dto.status}`,
    });
    return this.findOne(id);
  }

  /**
   * Close a trip — "Confirm finished" (legacy endpoint).
   * Now requires tour report to be submitted and money verified.
   * The guide should use PUT /assignments/:id/tour-report instead.
   */
  async finalize(
    id: string,
    dto: FinalizeAssignmentDto,
    actor: AuthenticatedUser,
  ) {
    const assignment = await this.findOne(id);
    if (assignment.status === AssignmentStatus.COMPLETED) {
      throw new BadRequestException('Tour already completed');
    }
    if (assignment.status === AssignmentStatus.CANCELED) {
      throw new BadRequestException('Canceled assignment cannot be closed');
    }
    this.assertGuideConfirmedForReport(assignment);

    const report = await this.prisma.tourReport.findUnique({
      where: { assignmentId: id },
    });

    if (!report) {
      throw new BadRequestException(
        'No tour report submitted for this assignment',
      );
    }
    if (report.status !== 'VERIFIED') {
      throw new BadRequestException(
        'Tour report must be verified by accounting before completing',
      );
    }
    if (!report.moneyVerifiedAt) {
      throw new BadRequestException(
        'Tour money must be verified and locked by accounting before completing',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.assignment.update({
        where: { id },
        data: { status: AssignmentStatus.COMPLETED },
      });
      const existingReport = await tx.tourReport.findUnique({
        where: { assignmentId: id },
        select: { evidenceImages: true },
      });
      const prevEvidence = Array.isArray(existingReport?.evidenceImages)
        ? (existingReport.evidenceImages as unknown as any[])
        : [];
      const mergedEvidence = [...prevEvidence, ...(dto.evidenceImages ?? [])];
      const data = {
        evidenceImages: mergedEvidence as any,
        finalizedById: actor.id,
        finalizedByName: actor.name,
        finalizedAt: systemNow(),
      };
      await tx.tourReport.update({
        where: { assignmentId: id },
        data,
      });
    });

    await this.drive.publishTourReportEvidence(id).catch((error) => {
      this.logger.warn(
        `Could not publish evidence for assignment ${id}: ${(error as Error).message}`,
      );
    });

    if (assignment.guideId) {
      const notif = await this.notificationService.create(
        assignment.guideId,
        NotificationType.REPORT_VERIFIED,
        `✅ Trip "${assignment.code ?? 'Bus'}" is completed`,
        `${assignment.tourName ?? 'Tour'} — closed by: ${actor.name ?? '—'}`,
        { assignmentId: id },
      );
      this.gateway.notifyUser(assignment.guideId, 'notification', notif);
    }

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'FINALIZE',
      afterData: {
        evidenceCount: dto.evidenceImages?.length ?? 0,
        finalizedByName: actor.name,
      },
      changedBy: actor.id,
    });

    return this.findOne(id);
  }

  // ─── Driver / Guide: my assignments + calendar ─────────────────────────

  /**
   * Return all non-canceled assignments where the current user is driver or guide.
   * Includes bookings, vehicle, provider, tour itinerary for the frontend role views.
   */
  async findMyAssignments(actor: AuthenticatedUser) {
    // Only load 3 months back + upcoming — avoids loading full history
    const cutoff = systemNow();
    cutoff.setMonth(cutoff.getMonth() - 3);
    cutoff.setHours(0, 0, 0, 0);

    const where: any = {
      status: {
        notIn: [AssignmentStatus.CANCELED, AssignmentStatus.WAITING_LIST],
      },
      endDate: { gte: cutoff },
    };
    if (actor.role === RoleType.TRANSPORT_PROVIDER) {
      where.providerId = actor.providerId;
    } else {
      where.OR = [{ driverId: actor.id }, { guideId: actor.id }];
    }

    const items = await this.prisma.assignment.findMany({
      where,
      include: {
        bookings: { orderBy: { paxSequence: 'asc' as const } },
        vehicle: true,
        provider: true,
        driver: { select: { id: true, name: true, email: true } },
        guide: {
          select: {
            id: true,
            name: true,
            email: true,
            guideProfile: { select: { type: true } },
          },
        },
        tourReport: true,
      },
      orderBy: [{ startDate: 'asc' }],
      take: 100,
    });

    // Batch-fetch all unique tours to avoid N+1 queries
    const tourIds = [
      ...new Set(
        items
          .map((a) => a.bookings?.[0]?.tourId)
          .filter((id): id is string => !!id),
      ),
    ];
    const tours =
      tourIds.length > 0
        ? await this.prisma.tour.findMany({
            where: { id: { in: tourIds } },
            select: {
              id: true,
              itineraries: {
                orderBy: [
                  { dayNumber: 'asc' as const },
                  { orderIndex: 'asc' as const },
                ],
              },
            },
          })
        : [];
    const tourMap = new Map(tours.map((t) => [t.id, t.itineraries]));

    const enriched = items.map((a) => {
      const firstBooking = a.bookings?.[0];
      const itinerary = firstBooking?.tourId
        ? (tourMap.get(firstBooking.tourId) ?? [])
        : [];
      return this.decorateBoardCard({ ...a, itinerary });
    });

    return enriched;
  }

  /**
   * Calendar view: return a flat list of { date, tourName, assignmentId, status }
   * for the given month so the frontend can render a simple month grid.
   */
  async findMyCalendar(
    actor: AuthenticatedUser,
    year?: number,
    month?: number,
  ) {
    const now = systemNow();
    const y = year ?? now.getFullYear();
    const m = month ?? now.getMonth() + 1;
    const start = new Date(y, m - 1, 1);
    const end = new Date(y, m, 0, 23, 59, 59, 999);

    const where: any = {
      status: { not: AssignmentStatus.CANCELED },
      startDate: { lte: end },
      endDate: { gte: start },
    };
    if (actor.role === RoleType.TRANSPORT_PROVIDER) {
      where.providerId = actor.providerId;
    } else {
      where.OR = [{ driverId: actor.id }, { guideId: actor.id }];
    }
    const items = await this.prisma.assignment.findMany({
      where,
      include: {
        vehicle: { select: { plateNumber: true } },
        driver: { select: { id: true, name: true } },
        guide: { select: { id: true, name: true } },
      },
      orderBy: { startDate: 'asc' },
    });

    const leaves = await this.prisma.userLeave.findMany({
      where: {
        userId: actor.id,
        status: { in: [LeaveStatus.PENDING, LeaveStatus.APPROVED] },
        startDate: { lte: end },
        endDate: { gte: start },
      },
      select: {
        id: true,
        startDate: true,
        endDate: true,
        status: true,
        reason: true,
      },
      orderBy: { startDate: 'asc' },
    });

    return {
      assignments: items.map((a) => {
        const tourName = a.tourName ?? a.code ?? 'Tour';
        return {
          id: a.id,
          code: a.code,
          tourName,
          status: a.status,
          startDate: a.startDate,
          endDate: a.endDate,
          tourType: a.tourType,
          durationDays: a.durationDays,
          vehiclePlate: a.vehicle?.plateNumber ?? null,
          isDriver: a.driverId === actor.id,
          isGuide: a.guideId === actor.id,
        };
      }),
      leaves: leaves.map((l) => ({
        id: l.id,
        startDate: l.startDate,
        endDate: l.endDate,
        status: l.status,
        reason: l.reason,
      })),
    };
  }

  async findMyFleet(
    actor: AuthenticatedUser,
    startDate?: string,
    endDate?: string,
  ) {
    if (!actor.providerId) {
      return { providerId: null, items: [] };
    }
    const where: any = {
      providerId: actor.providerId,
      status: { not: AssignmentStatus.CANCELED },
    };
    if (startDate) where.startDate = { gte: new Date(startDate) };
    if (endDate) where.endDate = { lte: new Date(endDate + 'T23:59:59.999') };

    const items = await this.prisma.assignment.findMany({
      where,
      include: {
        vehicle: {
          select: { id: true, plateNumber: true, capacity: true, brand: true },
        },
        driver: { select: { id: true, name: true, email: true } },
        provider: { select: { id: true, name: true } },
        tourReport: { select: { id: true, status: true } },
      },
      orderBy: { startDate: 'asc' },
    });

    return {
      providerId: actor.providerId,
      items: items.map((a) => ({
        id: a.id,
        code: a.code,
        tourName: a.tourName,
        status: a.status,
        startDate: a.startDate,
        endDate: a.endDate,
        totalPax: a.totalPax,
        tourType: a.tourType,
        vehicle: a.vehicle,
        driver: a.driver,
        tourReport: a.tourReport,
      })),
    };
  }

  async remove(id: string) {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id },
      select: {
        id: true,
        code: true,
        status: true,
        startDate: true,
        tourReport: { select: { moneyVerifiedAt: true } },
      },
    });
    if (!assignment) throw new NotFoundException('Assignment not found');
    if (assignment.status !== AssignmentStatus.WAITING_LIST) {
      await this.assertNotSealed(
        assignment.startDate,
        'delete a bus',
        assignment.status,
      );
    }

    const [paymentLines, partnerPayment] = await Promise.all([
      this.prisma.paymentPeriodLine.count({ where: { assignmentId: id } }),
      this.prisma.partnerPayment.findUnique({
        where: { assignmentId: id },
        select: { id: true },
      }),
    ]);
    const hasMoneyHistory =
      !!assignment.tourReport?.moneyVerifiedAt ||
      paymentLines > 0 ||
      !!partnerPayment;
    const lockedStatus =
      assignment.status === AssignmentStatus.DISPATCHED ||
      assignment.status === AssignmentStatus.VERIFYING ||
      assignment.status === AssignmentStatus.COMPLETED;
    if (hasMoneyHistory || lockedStatus) {
      throw new ConflictException(
        `"${assignment.code ?? 'Trip'}" cannot be deleted because it has a trip report, locked/exported money or settlement history. Cancel it instead so the audit trail is kept.`,
      );
    }

    await this.prisma.booking.updateMany({
      where: { assignmentId: id },
      data: {
        assignmentId: null,
        paxSequence: 0,
        status: BookingStatus.PENDING,
      },
    });
    await this.prisma.assignment.delete({ where: { id } });
    await this.auditService.log({
      entityType: 'Assignment',
      entityId: id,
      action: 'DELETE',
    });
    return { message: 'Assignment deleted' };
  }
}
