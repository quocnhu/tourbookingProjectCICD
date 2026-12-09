import { Injectable, Logger } from '@nestjs/common';
import { systemNow, systemNowMs } from '@/common/utils/system-clock.util';
import {
  AssignmentExecutionMode,
  AssignmentOrigin,
  AssignmentStatus,
  BookingStatus,
  TourType,
} from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/audit/audit.service';
import { rootFromProfile, sortByRootDistance } from '@/geo/distance';
import { DispatchPolicyService } from '@/dispatch-policy/dispatch-policy.service';
import { assertCrewAvailableForDates } from '@/common/utils/crew-availability.util';

/** A trip (bus) carrying at most 12 passengers — per bookingflow.md step 3. */
const BUS_MAX_PAX = 12;

/**
 * Manual operations on the Dispatch Board (NOT automatic):
 * - Drag and drop bookings between buses (reorder / move)
 * - Remove a booking from a trip when the order is cancelled (unassign)
 *
 * The auto-assign engine has been removed — each bus is currently assigned
 * manually (see AssignmentOrigin.MANUAL / AUTO_ASSIGN).
 */
@Injectable()
export class AssignmentBoardService {
  private readonly logger = new Logger(AssignmentBoardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly dispatchPolicy: DispatchPolicyService,
  ) {}

  /** Cancel an order → remove the booking from the trip and re-sequence that trip. */
  async unassign(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking || !booking.assignmentId) return { skipped: true };
    const assignmentId = booking.assignmentId;
    await this.prisma.booking.update({
      where: { id: bookingId },
      data: { assignmentId: null, paxSequence: 0 },
    });
    await this.resequence(assignmentId);
    await this.refreshSummary(assignmentId);
    await this.geoSort(assignmentId);
    return { unassigned: true, assignmentId };
  }

  /**
   * Remove an auto-created/manual empty bus. A bus with no passengers must not
   * stay on the Dispatch Board or keep a crew/vehicle reserved.
   */
  async cleanupAssignmentIfEmpty(assignmentId: string) {
    const [assignment, bookings] = await Promise.all([
      this.prisma.assignment.findUnique({
        where: { id: assignmentId },
        select: { id: true, status: true, code: true },
      }),
      this.prisma.booking.count({ where: { assignmentId } }),
    ]);
    if (!assignment || bookings > 0) return false;
    if (
      assignment.status !== AssignmentStatus.WAITING_LIST &&
      assignment.status !== AssignmentStatus.DRAFT_ASSIGNED &&
      assignment.status !== AssignmentStatus.PENDING &&
      assignment.status !== AssignmentStatus.TRANSFERRED
    ) {
      return false;
    }
    await this.prisma.assignment.delete({ where: { id: assignmentId } });
    await this.auditService.log({
      entityType: 'Assignment',
      entityId: assignmentId,
      action: 'DELETE_EMPTY_ASSIGNMENT',
      afterData: { code: assignment.code },
    });
    return true;
  }

  /** Re-sequence the passengers on a bus (per the order the admin dragged them into). */
  async reorder(assignmentId: string, bookingIds: string[]) {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      include: { bookings: { select: { id: true } } },
    });
    if (!assignment) return { error: 'ASSIGNMENT_NOT_FOUND' };
    const owned = new Set(assignment.bookings.map((b) => b.id));
    if (bookingIds.some((id) => !owned.has(id))) {
      return { error: 'BOOKING_NOT_IN_ASSIGNMENT' };
    }
    await this.prisma.$transaction(
      bookingIds.map((id, i) =>
        this.prisma.booking.update({
          where: { id },
          data: { paxSequence: i + 1 },
        }),
      ),
    );
    await this.refreshSummary(assignmentId);
    await this.auditService.log({
      entityType: 'Assignment',
      entityId: assignmentId,
      action: 'REORDER_BOOKINGS',
      afterData: { bookingIds },
    });
    return { reordered: true };
  }

  /** Move a booking from this bus to another bus (drag and drop). */
  async move(fromAssignmentId: string, bookingId: string, toAssignmentId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking || booking.assignmentId !== fromAssignmentId) {
      return { error: 'BOOKING_NOT_IN_SOURCE' };
    }
    const target = await this.prisma.assignment.findUnique({
      where: { id: toAssignmentId },
      include: { bookings: true, vehicle: true },
    });
    if (!target) return { error: 'TARGET_NOT_FOUND' };
    if (
      target.status !== AssignmentStatus.PENDING &&
      target.status !== AssignmentStatus.DISPATCHED
    ) {
      return { error: 'TARGET_NOT_OPEN' };
    }
    if (
      target.tourType &&
      booking.tourType &&
      target.tourType !== booking.tourType
    ) {
      return { error: 'TOUR_TYPE_MISMATCH' };
    }
    if (!this.canFit(target, booking.totalPax ?? 0)) {
      return { error: 'TARGET_FULL' };
    }

    await this.prisma.booking.update({
      where: { id: bookingId },
      data: { assignmentId: null, paxSequence: 0 },
    });
    await this.resequence(fromAssignmentId);
    await this.attachBooking(toAssignmentId, bookingId);
    await this.refreshSummary(fromAssignmentId);
    await this.refreshSummary(toAssignmentId);
    await this.geoSort(fromAssignmentId);
    await this.geoSort(toAssignmentId);

    await this.auditService.log({
      entityType: 'Assignment',
      entityId: toAssignmentId,
      action: 'MOVE_BOOKING',
      afterData: { bookingId, fromAssignmentId },
    });
    return { moved: true, toAssignmentId };
  }

  /**
   * Late booking after the dispatch seal: hold it on a WAITING_LIST bus for the
   * same tour/date/type/slot, using the same 12-pax cap and split behavior as
   * in-time bookings. The booking stays PENDING until an operator places it on
   * a real bus with free seats, even after the day was sealed at 21:00.
   */
  async attachToWaitingList(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { tour: { select: { name: true, durationDays: true, requiresGuide: true } } },
    });
    if (!booking) return { error: 'BOOKING_NOT_FOUND' as const };
    if (booking.assignmentId) {
      return {
        error: 'ALREADY_ASSIGNED' as const,
        assignmentId: booking.assignmentId,
      };
    }
    if (!booking.startingDate) return { error: 'NO_START_DATE' as const };

    const range = this.dispatchPolicy.dayRange(booking.startingDate);
    const tourName =
      booking.tour?.name ?? booking.tourName ?? 'Late booking';
    const durationDays = Math.max(1, booking.tour?.durationDays ?? 1);
    const endDate = new Date(range.start);
    endDate.setDate(endDate.getDate() + Math.max(1, durationDays - 1));
    endDate.setHours(23, 59, 59, 999);

    const candidates = await this.prisma.assignment.findMany({
      where: {
        status: AssignmentStatus.WAITING_LIST,
        tourName,
        tourType: booking.tourType ?? null,
        startDate: { gte: range.start, lte: range.end },
      },
      include: {
        bookings: { select: { id: true, totalPax: true, departureTime: true } },
        vehicle: { select: { capacity: true } },
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    const requestedSlot = (booking.departureTime ?? '').trim() || null;
    const sameSlot = (a: (typeof candidates)[number]) => {
      if (!requestedSlot) return true;
      const slots = (a.bookings ?? [])
        .map((b) => (b.departureTime ?? '').trim())
        .filter(Boolean);
      return slots.length === 0 || slots.includes(requestedSlot);
    };

    let waiting = candidates.find((a) => sameSlot(a) && this.canFit(a, booking.totalPax ?? 0)) ?? null;
    let created = false;
    if (!waiting) {
      const existing = await this.prisma.assignment.findMany({
        where: { code: { startsWith: 'Waiting List Bus' } },
        select: { code: true },
      });
      const numbers = existing
        .map((row) => {
          const match = /Waiting List Bus\s*(\d+)/i.exec(row.code ?? '');
          return match ? Number(match[1]) : 0;
        })
        .filter((value) => Number.isFinite(value));
      const nextNumber = numbers.length ? Math.max(...numbers) + 1 : 1;
      const createdWaiting = await this.prisma.assignment.create({
        data: {
          code: `Waiting List Bus ${nextNumber} — ${tourName}`,
          startDate: range.start,
          endDate,
          status: AssignmentStatus.WAITING_LIST,
          origin: AssignmentOrigin.AUTO_ASSIGN,
          executionMode:
            booking.tour?.requiresGuide === false
              ? AssignmentExecutionMode.COMPANY_DRIVER_ONLY
              : AssignmentExecutionMode.COMPANY_GUIDED,
          tourType: booking.tourType ?? null,
          tourName,
          durationDays,
          totalPax: 0,
          createdWho: 'Automatic System (late booking)',
        },
        include: {
          bookings: { select: { id: true, totalPax: true, departureTime: true } },
          vehicle: { select: { capacity: true } },
        },
      });
      waiting = createdWaiting;
      created = true;
    }

    await this.attachBooking(
      waiting.id,
      bookingId,
      BookingStatus.PENDING,
    );
    await this.refreshSummary(waiting.id);
    await this.prisma.booking.update({
      where: { id: bookingId },
      data: { lateBooking: true },
    });
    await this.auditService.log({
      entityType: 'Assignment',
      entityId: waiting.id,
      action: 'WAITING_LIST_ATTACH',
      afterData: {
        bookingId,
        bookingRef: booking.bookingRef,
        created,
      },
    });
    return {
      waitingList: true as const,
      assignmentId: waiting.id,
      created,
    };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────
  /**
   * Attach a booking to a trip (used by auto-assign queue Stage 3).
   * Guard: the booking already has another assignment → do not attach it again.
   */
  async attach(
    assignmentId: string,
    bookingId: string,
  ): Promise<{ assigned: boolean; assignmentId?: string }> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking || booking.assignmentId) return { assigned: false };
    await this.attachBooking(assignmentId, bookingId);
    await this.refreshSummary(assignmentId);
    await this.geoSort(assignmentId);
    return { assigned: true, assignmentId };
  }

  private async attachBooking(
    assignmentId: string,
    bookingId: string,
    status: BookingStatus = BookingStatus.ASSIGNED,
  ) {
    const maxSeq = await this.prisma.booking.aggregate({
      where: { assignmentId },
      _max: { paxSequence: true },
    });
    await this.prisma.booking.update({
      where: { id: bookingId },
      data: {
        assignmentId,
        paxSequence: (maxSeq._max.paxSequence ?? 0) + 1,
        status,
      },
    });
  }

  private canFit(assignment: any, pax: number): boolean {
    const used = assignment.bookings.reduce(
      (sum: number, b: any) => sum + (b.totalPax ?? 0),
      0,
    );
    const cap = Math.min(
      assignment.vehicle?.capacity ?? BUS_MAX_PAX,
      BUS_MAX_PAX,
    );
    return used + pax <= cap;
  }

  /**
   * Public wrapper used after a booking write (e.g. an amendment changed its
   * pax count) so the persisted assignment summary never goes stale.
   */
  async refreshSummaryForAssignment(assignmentId: string) {
    await this.refreshSummary(assignmentId);
  }

  /**
   * Recalculate the trip summary (tourName/tourType/durationDays/totalPax)
   * from its bookings. Bookings missing lat/lng are looked up in the Coordinate
   * table by hotelName/address and written back.
   */
  private async refreshSummary(assignmentId: string) {
    const bookings = await this.prisma.booking.findMany({
      where: { assignmentId },
      include: { tour: { select: { durationDays: true, type: true, name: true } } },
      orderBy: { paxSequence: 'asc' },
    });
    if (bookings.length === 0) {
      await this.cleanupAssignmentIfEmpty(assignmentId);
      return;
    }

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

    await this.prisma.assignment.update({
      where: { id: assignmentId },
      data: { tourName, tourType, durationDays, totalPax },
    });
  }

  /**
   * Move the trip to the date its passengers actually travel on.
   *
   * The trip date follows the MAJORITY of its bookings: one amended
   * passenger must not drag the whole bus to another day, but a bus whose
   * passengers all moved must follow them.
   *
   * Used after an amendment email changed a passenger's departure date.
   */
  async syncDatesFromBookings(assignmentId: string) {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      select: { durationDays: true, guideId: true, driverId: true },
    });
    if (!assignment) return { skipped: true };

    const bookings = await this.prisma.booking.findMany({
      where: { assignmentId },
      select: { startingDate: true, tour: { select: { durationDays: true } } },
    });
    const dates = bookings
      .map((b) => b.startingDate?.toISOString().split('T')[0])
      .filter((d): d is string => !!d);
    if (dates.length === 0) return { skipped: true };

    const counts = dates.reduce((acc, d) => {
      acc[d] = (acc[d] ?? 0) + 1;
      return acc;
    }, {} as Record<string, number>);
    const maxCount = Math.max(...Object.values(counts));
    const mostCommon = Object.entries(counts)
      .filter(([, c]) => c === maxCount)
      .map(([d]) => d)
      .sort()[0];

    const startDate = new Date(mostCommon);
    const durationDays =
      assignment.durationDays ?? bookings[0]?.tour?.durationDays ?? 1;
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + durationDays - 1);
    await assertCrewAvailableForDates(
      this.prisma,
      assignment.guideId,
      assignment.driverId,
      startDate,
      endDate,
      assignmentId,
    );

    await this.prisma.assignment.update({
      where: { id: assignmentId },
      data: { startDate, endDate, durationDays },
    });
    await this.refreshSummary(assignmentId);
    return { synced: true, startDate, endDate };
  }

  /** Renumber paxSequence 1..n following the trip's current order. */
  private async resequence(assignmentId: string) {
    const bookings = await this.prisma.booking.findMany({
      where: { assignmentId },
      orderBy: { paxSequence: 'asc' },
      select: { id: true },
    });
    await this.prisma.$transaction(
      bookings.map((b, i) =>
        this.prisma.booking.update({
          where: { id: b.id },
          data: { paxSequence: i + 1 },
        }),
      ),
    );
  }

  /**
   * Sort the bookings on a bus by increasing distance to the root coordinate
   * (nearest first — the passenger pickup order). Writes paxSequence 1..n back.
   * Bookings without coordinates are pushed to the end of the list.
   */
  async geoSort(assignmentId: string) {
    const bookings = await this.prisma.booking.findMany({
      where: { assignmentId },
      select: { id: true, latitude: true, longitude: true },
    });
    if (bookings.length <= 1) return;

    const profile = await this.prisma.companyProfile.findFirst();
    const root = rootFromProfile(profile);
    const ordered = sortByRootDistance(bookings, root);

    await this.prisma.$transaction(
      ordered.map((b, i) =>
        this.prisma.booking.update({
          where: { id: b.id },
          data: { paxSequence: i + 1 },
        }),
      ),
    );
  }
}