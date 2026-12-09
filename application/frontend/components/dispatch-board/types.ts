import dayjs from "dayjs";

export interface BookingItem {
  id: string;
  bookingRef?: string;
  customerName?: string;
  totalPax?: number;
  hotelName?: string;
  address?: string;
  phone?: string;
  mail?: string | null;
  channel?: string | null;
  departureTime?: string | null;
  pickupReminderSentAt?: string | null;
  confirmationEmailSentAt?: string | null;
  payment?: string | null;
  paymentMethod?: string | null;
  payLater?: boolean | null;
  latitude?: number | null;
  longitude?: number | null;
  notes?: string | null;
  status?: string; // Booking status: PENDING, ASSIGNED, CANCELED
  lateBooking?: boolean;
  tourType?: string | null; // PRIVATE_TOUR | GROUP_TOUR
  // Provenance: the bus it was moved out of (keeps the red colour on the board).
  // The code is kept as text because an emptied waiting-list bus is deleted.
  movedFromBus?: { code?: string; vehicle?: { plateNumber?: string } } | null;
  movedFromBusCode?: string | null;
}

export interface PickupInfoItem {
  bookingRef?: string;
  customerName?: string;
  pickup?: string;
  totalPax?: number;
  latitude?: number | null;
  longitude?: number | null;
}

export type AssignmentExecutionMode =
  | "COMPANY_GUIDED"
  | "COMPANY_DRIVER_ONLY"
  | "OUTSOURCED_PARTNER";

export type PartnerHandoffStatus =
  | "DRAFT"
  | "HANDED_OFF"
  | "RETURNED"
  | "CLOSED";

export type PartnerMoneyFlow =
  | "PARTNER_COLLECTS_AND_REMITS"
  | "COMPANY_PAYS_PARTNER";

export interface PartnerAgency {
  id: string;
  name: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  isActive?: boolean;
  _count?: { assignments: number };
}

export interface BoardItem {
  id: string;
  code: string;
  tourName: string;
  tourType: string | null;
  startDate: string;
  endDate: string;
  durationDays: number;
  status: string;
  departureTime?: string | null;
  departureBucket?: "MORNING" | "AFTERNOON" | "EVENING" | "UNSCHEDULED";
  lateBookings?: number;
  groupRef?: string | null;
  executionMode?: AssignmentExecutionMode;
  partnerStatus?: PartnerHandoffStatus | null;
  partnerId?: string | null;
  partner?: PartnerAgency | null;
  partnerContractRef?: string | null;
  partnerAmount?: number | string | null;
  partnerCurrency?: string | null;
  partnerMoneyFlow?: PartnerMoneyFlow | null;
  partnerConfirmedByName?: string | null;
  partnerConfirmedAt?: string | null;
  partnerReturnedAt?: string | null;
  partnerReturnNote?: string | null;
  origin?: "MANUAL" | "AUTO_ASSIGN";
  totalPax: number;
  latitude?: number | null;
  longitude?: number | null;
  pickupInfo?: PickupInfoItem[] | null;
  vehicle?: { plateNumber?: string; capacity?: number } | null;
  providerId?: string | null;
  provider?: { id?: string; name?: string; isCompany?: boolean } | null;
  providerRequestStatus?: string | null;
  providerDeadline?: string | null;
  driver?: {
    id?: string;
    name?: string;
    email?: string;
    driverProfile?: { type?: "COMPANY" | "FREELANCE" } | null;
    provider?: { id?: string; name?: string; isCompany?: boolean } | null;
  } | null;
  guide?: {
    id?: string;
    name?: string;
    email?: string;
    guideProfile?: { type?: "OFFICIAL" | "FREELANCE" } | null;
  } | null;
  guideConfirmationRequestedAt?: string | null;
  guideConfirmationEmailSentAt?: string | null;
  guideConfirmedAt?: string | null;
  guideDeclinedAt?: string | null;
  guideDeclineReason?: string | null;
  reportVerifier?: { name?: string } | null;
  bookings?: BookingItem[];
  // Tour report (submitted by the guide after the trip ends)
  tourReport?: {
    status?: string;
    verifiedByName?: string | null;
    verifiedAt?: string | null;
    submittedByName?: string | null;
    submittedAt?: string | null;
    verificationNotes?: string | null;
    actualPax?: number | null;
    distanceKm?: number | null;
    fuelCost?: number | null;
    tollParking?: number | null;
    pickupNotes?: string | null;
    notes?: string | null;
    // Locked when submitted for verification, unlocked when rejected
    locked?: boolean;
    // Accounting Room: money locked & already exported in a period
    netAmount?: number | null;
    settlementFlow?: "COLLECT_MONEY" | "PAY_MONEY" | null;
    moneyVerifiedByName?: string | null;
    moneyVerifiedAt?: string | null;
    evidenceImages?: Array<{
      name?: string;
      url: string;
      ext?: string;
      mimeType?: string;
      size?: number;
      uploadedAt?: string;
      uploadedByName?: string;
    }>;
  } | null;
  paymentLines?: Array<{
    id: string;
    tourDate: string;
    periodId: string;
    payableTo?: { id?: string; name?: string } | null;
  }>;
  createdWho?: string;
  pickupReminderMode?: "AUTO" | "MANUAL";
  pickupReminderLastSentAt?: string | null;
}

export interface TourMeta {
  label: string;
  color: "blue" | "purple";
  accent: string;
}

export interface LeaveRange {
  id: string;
  startDate: string;
  endDate: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
}

export interface CrewTripRange {
  id: string;
  code?: string | null;
  status?: string | null;
  startDate: string;
  endDate: string;
}

export interface CrewHoldRange {
  id: string;
  startDate: string;
  endDate: string;
  note?: string | null;
}

export interface CrewMember {
  id: string;
  name?: string | null;
  email?: string;
  type?: "OFFICIAL" | "FREELANCE";
  languages?: string[];
  rating?: number | null;
  provider?: { id?: string; name?: string; isCompany?: boolean } | null;
  driverType?: "COMPANY" | "FREELANCE";
  isBusy?: boolean;
  assignments?: CrewTripRange[];
  leaves?: LeaveRange[];
  holds?: CrewHoldRange[];
}

export interface BoardCrew {
  guides: CrewMember[];
  drivers: CrewMember[];
}

// Separate colour for crew on leave - easier for admins to spot on the board.
export const LEAVE_COLOR = "#fa541c";

export const STATUS_COLORS: Record<string, string> = {
  WAITING_LIST: "orange",
  DRAFT_ASSIGNED: "gold",
  PENDING: "orange",
  TRANSFERRED: "volcano",
  DISPATCHED: "blue",
  VERIFYING: "purple",
  COMPLETED: "green",
  CANCELED: "red",
};

export const TYPE_META: Record<string, TourMeta> = {
  GROUP_TOUR: { label: "Group", color: "blue", accent: "#1677ff" },
  PRIVATE_TOUR: { label: "Private", color: "purple", accent: "#722ed1" },
  OTHER: { label: "Other", color: "purple", accent: "#8c8c8c" },
};

export const sortByDate = (a: BoardItem, b: BoardItem) => {
  const d = dayjs(a.startDate).valueOf() - dayjs(b.startDate).valueOf();
  if (d !== 0) return d;
  // Tie-breakers for same-day buses: keep position stable across edits.
  // startDate-only sort reshuffled top/under on every update/submit.
  const code = (a.code ?? '').localeCompare(b.code ?? '');
  if (code !== 0) return code;
  return (a.id ?? '').localeCompare(b.id ?? '');
};
