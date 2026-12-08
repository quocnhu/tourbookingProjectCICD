"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Drawer,
  Empty,
  Flex,
  Modal,
  Row,
  Select,
  Space,
  Statistic,
  Switch,
  Tag,
  TimePicker,
  Tooltip,
  Typography,
  theme as antdTheme,
} from "antd";
import { message } from "@/lib/antd-message";
import type { DatePickerProps } from "antd";
import {
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  LoadingOutlined,
  MailOutlined,
  SendOutlined,
  ThunderboltOutlined,
  ScheduleOutlined,
  SyncOutlined,
  TeamOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import dayjs, { Dayjs } from "dayjs";
import isSameOrBefore from "dayjs/plugin/isSameOrBefore";
import isSameOrAfter from "dayjs/plugin/isSameOrAfter";

dayjs.extend(isSameOrBefore);
dayjs.extend(isSameOrAfter);
import { api, getErrorMessage } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import type { BoardCrew, BoardItem } from "./types";
import { TYPE_META, sortByDate } from "./types";
import AssignmentListDrawer from "./AssignmentListDrawer";
import BoardColumn from "./BoardColumn";
import BookingAdditionsModal from "./BookingAdditionsModal";
import ConfirmFinishedModal from "./ConfirmFinishedModal";
import CrewAvailabilityDrawer from "./CrewAvailabilityDrawer";
import VerifyReportModal from "./VerifyReportModal";
import TourTemplateModal from "./TourTemplateModal";
import WaitingListDrawer from "./WaitingListDrawer";
import {
  PartnerHandoffModal,
  PartnerReturnModal,
} from "./PartnerHandoffModal";
import { useSocket } from "@/lib/use-socket";

const { Text } = Typography;

type AutoDispatchSettings = {
  enabled: boolean;
  cron: string;
  timezone: string;
  nextRun: string | null;
};

type PickupReminderSettings = {
  enabled: boolean;
  time: string;
  timezone: string;
};

const DAILY_CRON = /^\s*(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*\s*$/;

function cronToTime(cron: string): Dayjs | null {
  const match = DAILY_CRON.exec(cron);
  if (!match) return null;
  return dayjs().hour(Number(match[2])).minute(Number(match[1])).second(0);
}

function timeToCron(time: Dayjs): string {
  return `${time.minute()} ${time.hour()} * * *`;
}

function hhmmToTime(value: string): Dayjs {
  const [hours, minutes] = value.split(":").map(Number);
  return dayjs().hour(hours).minute(minutes).second(0);
}

function BoardLoadingOverlay({ text }: { text: string }) {
  const { token } = antdTheme.useToken();
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        background: "rgba(255, 255, 255, 0.55)",
        backdropFilter: "blur(2px)",
      }}
    >
      <LoadingOutlined
        spin
        style={{ fontSize: 42, color: token.colorPrimary }}
      />
      <Text type="secondary" style={{ fontSize: 14, letterSpacing: 0.3 }}>
        {text}
      </Text>
    </div>
  );
}

export default function DispatchBoard({
  open,
  onClose,
  onChanged,
  canUpdateAssignment,
}: {
  open: boolean;
  onClose: () => void;
  onChanged?: () => void;
  canUpdateAssignment: boolean;
}) {
  const { token } = antdTheme.useToken();
  const { on } = useSocket();
  const { user } = useApp();
  const isAdmin = user?.role === "ADMIN";

  const [boardData, setBoardData] = useState<BoardItem[]>([]);
  const [boardLoading, setBoardLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [sealInfo, setSealInfo] = useState<{
    sealed: boolean;
    urgent: boolean;
    autoMode: boolean;
    cutoffTime: string;
    cutoffAt: string;
    openTime: string;
    windowOpen: boolean;
    windowOpensAt: string;
  } | null>(null);
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [assigningWaitingKey, setAssigningWaitingKey] = useState<string | null>(
    null,
  );
  const [sendingAcceptedKey, setSendingAcceptedKey] = useState<string | null>(
    null,
  );
  const [templateTarget, setTemplateTarget] = useState<BoardItem | null>(null);
  const [crew, setCrew] = useState<BoardCrew>({ guides: [], drivers: [] });
  const [confirmingId] = useState<string | null>(null);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [finishing, setFinishing] = useState<BoardItem | null>(null);
  const [verifyTarget, setVerifyTarget] = useState<BoardItem | null>(null);
  const [filterDate, setFilterDate] = useState<Dayjs>(() => dayjs().add(7, "hour").startOf("day"));
  const [additionsTarget, setAdditionsTarget] = useState<BoardItem | null>(null);
  const [partnerTarget, setPartnerTarget] = useState<BoardItem | null>(null);
  const [partnerReturnTarget, setPartnerReturnTarget] =
    useState<BoardItem | null>(null);
  const [crewAvailOpen, setCrewAvailOpen] = useState(false);
  const [assignmentListOpen, setAssignmentListOpen] = useState(false);
  const [autoAssign, setAutoAssign] = useState(false);
  const [autoDispatch, setAutoDispatch] =
    useState<AutoDispatchSettings | null>(null);
  const [autoDispatchSaving, setAutoDispatchSaving] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState("12:00");
  const [dispatchOpenSaving, setDispatchOpenSaving] = useState(false);
  const [recallCutoff, setRecallCutoff] = useState("06:00");
  const [recallCutoffSaving, setRecallCutoffSaving] = useState(false);
  const [pickupReminder, setPickupReminder] =
    useState<PickupReminderSettings | null>(null);
  const [pickupReminderSaving, setPickupReminderSaving] = useState(false);
  const [reminderModeSavingId, setReminderModeSavingId] = useState<
    string | null
  >(null);
  const [reminderSendingId, setReminderSendingId] = useState<string | null>(
    null,
  );

  const loadBoard = useCallback((background = false) => {
    if (background) setRefreshing(true);
    else setBoardLoading(true);
    api
      .get("/assignments/board")
      .then((r) => {
        const data: BoardItem[] = r.data ?? [];
        console.log('[DispatchBoard] API returned:', data.map(a => ({
          id: a.id,
          code: a.code,
          tourName: a.tourName,
          startDate: a.startDate,
          endDate: a.endDate,
          status: a.status,
          tourType: a.tourType,
          totalPax: a.totalPax,
          guide: a.guide?.name,
          driver: a.driver?.name,
          bookings: a.bookings?.length
        })));
        console.log('[DispatchBoard] Filter date:', dayjs().format('YYYY-MM-DD'));
        setBoardData(data);
      })
      .catch((e) => message.error(getErrorMessage(e, "Failed to load board")))
      .finally(() => {
        setBoardLoading(false);
        setRefreshing(false);
      });
  }, []);

  // Real-time board updates via WebSocket
  useEffect(() => {
    const cleanup = on('board:refresh', () => {
      console.log('[DispatchBoard] Real-time refresh triggered');
      loadBoard(true);
    });
    return cleanup;
  }, [on, loadBoard]);

  useEffect(() => {
    if (open) {
      setFilterDate(dayjs().startOf("day"));
      loadBoard();
      api
        .get("/assignments/board/mode")
        .then((r) => setAutoAssign(r.data?.mode === "AUTO_ASSIGN"))
        .catch(() => {});
      api
        .get("/assignments/board/crew")
        .then((r) => setCrew(r.data ?? { guides: [], drivers: [] }))
        .catch(() => setCrew({ guides: [], drivers: [] }));
      api
        .get("/assignments/board/auto-dispatch")
        .then((r) => setAutoDispatch(r.data ?? null))
        .catch(() => setAutoDispatch(null));
      api
        .get("/assignments/board/dispatch-window")
        .then((r) => setDispatchOpen(r.data?.time ?? "12:00"))
        .catch(() => setDispatchOpen("12:00"));
      api
        .get("/assignments/board/recall-cutoff")
        .then((r) => setRecallCutoff(r.data?.time ?? "06:00"))
        .catch(() => setRecallCutoff("06:00"));
      api
        .get("/assignments/board/pickup-reminder")
        .then((r) => setPickupReminder(r.data ?? null))
        .catch(() => setPickupReminder(null));
    }
  }, [open, loadBoard]);

  const refreshSeal = useCallback(async () => {
    try {
      const { data } = await api.get("/assignments/board/seal", {
        params: { date: filterDate.format("YYYY-MM-DD") },
      });
      setSealInfo(data ?? null);
    } catch {
      setSealInfo(null);
    }
  }, [filterDate]);

  useEffect(() => {
    void refreshSeal();
  }, [refreshSeal]);

  const saveAutoDispatch = async (patch: {
    enabled?: boolean;
    cron?: string;
  }) => {
    if (!canUpdateAssignment) return;
    setAutoDispatchSaving(true);
    try {
      const r = await api.put("/assignments/board/auto-dispatch", patch);
      setAutoDispatch(r.data ?? null);
      message.success("Scheduled auto-dispatch updated");
      void refreshSeal();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to update auto-dispatch"));
    } finally {
      setAutoDispatchSaving(false);
    }
  };

  const saveDispatchOpen = async (time: Dayjs) => {
    if (!canUpdateAssignment) return;
    const value = time.format("HH:mm");
    setDispatchOpenSaving(true);
    try {
      const r = await api.put("/assignments/board/dispatch-window", {
        time: value,
      });
      setDispatchOpen(r.data?.time ?? value);
      message.success("Dispatch window opening time updated");
      void refreshSeal();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to update dispatch opening time"));
    } finally {
      setDispatchOpenSaving(false);
    }
  };

  const saveRecallCutoff = async (time: Dayjs) => {
    if (!canUpdateAssignment) return;
    const value = time.format("HH:mm");
    setRecallCutoffSaving(true);
    try {
      const r = await api.put("/assignments/board/recall-cutoff", {
        time: value,
      });
      setRecallCutoff(r.data?.time ?? value);
      message.success("Recall cutoff updated");
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to update recall cutoff"));
    } finally {
      setRecallCutoffSaving(false);
    }
  };

  const savePickupReminder = async (patch: {
    enabled?: boolean;
    time?: string;
  }) => {
    if (!canUpdateAssignment) return;
    setPickupReminderSaving(true);
    try {
      const r = await api.put("/assignments/board/pickup-reminder", patch);
      setPickupReminder(r.data ?? null);
      message.success("Pickup reminder schedule updated");
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to update pickup reminders"));
    } finally {
      setPickupReminderSaving(false);
    }
  };

  const changeReminderMode = async (
    assignment: BoardItem,
    mode: "AUTO" | "MANUAL",
  ) => {
    if (!canUpdateAssignment) return;
    setReminderModeSavingId(assignment.id);
    try {
      await api.put(`/assignments/${assignment.id}/pickup-reminder-mode`, {
        mode,
      });
      setBoardData((prev) =>
        prev.map((a) =>
          a.id === assignment.id ? { ...a, pickupReminderMode: mode } : a,
        ),
      );
      message.success(
        mode === "AUTO"
          ? "Reminder set to Auto — it will send before pickup."
          : "Reminder set to Manual — use Send reminder when ready.",
      );
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to update reminder mode"));
    } finally {
      setReminderModeSavingId(null);
    }
  };

  const sendPickupReminder = async (assignment: BoardItem) => {
    if (!canUpdateAssignment) return;
    setReminderSendingId(assignment.id);
    try {
      const r = await api.post(`/assignments/${assignment.id}/pickup-reminder`);
      const sent = Number(r.data?.sent ?? 0);
      const failed = Number(r.data?.failed ?? 0);
      const eligible = Number(r.data?.eligible ?? 0);
      if (sent === 0 && eligible === 0) {
        message.warning("No guest on this trip has a reminder email.");
      } else if (failed > 0) {
        message.warning(
          `Reminder sent to ${sent} guest(s); ${failed} failed and will retry automatically.`,
        );
      } else {
        message.success(`Reminder sent to ${sent} guest(s).`);
      }
      loadBoard(true);
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to send pickup reminder"));
    } finally {
      setReminderSendingId(null);
    }
  };

  const changeCrew = async (
    assignment: BoardItem,
    field: "guideId",
    userId: string | null,
  ) => {
    if (!canUpdateAssignment) return;
    try {
      await api.put(`/assignments/${assignment.id}`, { [field]: userId });
      message.success(
        userId
          ? `Reassigned guide for bus "${assignment.code}"`
          : `Removed guide from bus "${assignment.code}"`,
      );
      loadBoard(true);
      onChanged?.();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to update guide"));
    }
  };

  const confirmTour = (assignment: BoardItem) => {
    setFinishing(assignment);
  };

  const openVerify = (assignment: BoardItem) => {
    setVerifyTarget(assignment);
  };

  const openReject = (assignment: BoardItem) => {
    // We'll use the same modal but with a different action
    // For now, we'll just use a simple confirm with message
    // In a more complete implementation, this would open a modal with a message input
    // For now, we'll use the browser's prompt for simplicity
    const message = prompt("Enter rejection reason (required):");
    if (!message?.trim()) {
      message?.trim() ? null : message === null || alert("Rejection reason is required");
      return;
    }
    rejectTourReport(assignment.id, message.trim());
  };

  const rejectTourReport = async (id: string, reason: string) => {
    try {
      await api.put(`/assignments/${id}/tour-report/verify`, {
        status: "REJECTED",
        verificationNotes: reason,
      });
      message.success("Report rejected — guide can resubmit");
      loadBoard(true);
      onChanged?.();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to reject report"));
    }
  };

  const [dispatchProviderTarget, setDispatchProviderTarget] =
    useState<BoardItem | null>(null);
  const [dispatchProviderId, setDispatchProviderId] = useState<string>();
  const [providerOptions, setProviderOptions] = useState<
    { id: string; name: string }[]
  >([]);
  const [providerOptionsLoading, setProviderOptionsLoading] = useState(false);

  const loadProviderOptions = async () => {
    if (providerOptions.length > 0 || providerOptionsLoading) return;
    setProviderOptionsLoading(true);
    try {
      const r = await api.get("/transportation-providers");
      const list = Array.isArray(r.data) ? r.data : r.data?.data ?? [];
      setProviderOptions(
        list.map((p: any) => ({ id: String(p.id), name: p.name ?? "Provider" })),
      );
    } catch {
      setProviderOptions([]);
    } finally {
      setProviderOptionsLoading(false);
    }
  };

  const needsDispatchProvider = useCallback((assignment: BoardItem) => {
    if (assignment.providerId) return false;
    const driverCompany = assignment.driver?.provider?.isCompany === true;
    return !driverCompany;
  }, []);

  const dispatchAssignment = async (
    assignment: BoardItem,
    providerId?: string,
  ) => {
    if (!providerId && needsDispatchProvider(assignment)) {
      setDispatchProviderTarget(assignment);
      setDispatchProviderId(undefined);
      void loadProviderOptions();
      return;
    }
    setDispatchingId(assignment.id);
    try {
      await api.put(`/assignments/${assignment.id}/status`, {
        status: "DISPATCHED",
        ...(providerId ? { providerId } : {}),
      });
      message.success(
        `Bus "${assignment.code}" dispatched — bookings set to ASSIGNED`,
      );
      setDispatchProviderTarget(null);
      setDispatchProviderId(undefined);
      loadBoard(true);
      onChanged?.();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to dispatch bus"));
    } finally {
      setDispatchingId(null);
    }
  };

  const [recallingId, setRecallingId] = useState<string | null>(null);

  const recallAssignment = async (assignment: BoardItem) => {
    setRecallingId(assignment.id);
    try {
      await api.put(`/assignments/${assignment.id}/status`, {
        status: "PENDING",
      });
      message.success(
        `Bus "${assignment.code}" recall dispatched — bookings back to PENDING`,
      );
      loadBoard(true);
      onChanged?.();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to recall dispatch"));
    } finally {
      setRecallingId(null);
    }
  };

  const onRecall = (assignment: BoardItem) => {
    // Server-enforced: recall is blocked after the configured cutoff on the
    // departure day. Before that we recall immediately.
    recallAssignment(assignment);
  };

  const [dispatchingAll, setDispatchingAll] = useState(false);

  const [bulkProviderTargetOpen, setBulkProviderTargetOpen] = useState(false);
  const [bulkProviderId, setBulkProviderId] = useState<string>();

  const dispatchAllBuses = async (providerIds?: Record<string, string>) => {
    if (!providerIds) {
      const driverless = filtered.filter(
        (a) =>
          (a.status === "PENDING" ||
            a.status === "DRAFT_ASSIGNED" ||
            a.status === "TRANSFERRED") &&
          needsDispatchProvider(a),
      );
      if (driverless.length > 0) {
        setBulkProviderTargetOpen(true);
        setBulkProviderId(undefined);
        void loadProviderOptions();
        return;
      }
    }
    setDispatchingAll(true);
    try {
      const r = await api.post(`/assignments/board/dispatch-all`, {
        date: filterDate.format("YYYY-MM-DD"),
        ...(providerIds ? { providerIds } : {}),
      });
      const dispatched = r.data?.dispatched ?? 0;
      const skipped = r.data?.skipped ?? 0;
      const skippedOnLeave = r.data?.skippedOnLeave ?? 0;
      const skippedUnpaid = r.data?.skippedUnpaid ?? 0;
      const skippedUnconfirmed = r.data?.skippedUnconfirmed ?? 0;
      const skippedProvider = r.data?.skippedProvider ?? 0;
      const providerRequested = r.data?.providerRequested ?? 0;
      const skipNotes = [
        skipped > 0 ? `${skipped} no guide/driver` : "",
        skippedOnLeave > 0 ? `${skippedOnLeave} crew unavailable (leave/hold/overlap)` : "",
        skippedUnpaid > 0 ? `${skippedUnpaid} unpaid PayPal` : "",
        skippedUnconfirmed > 0
          ? `${skippedUnconfirmed} freelance guide unconfirmed`
          : "",
        skippedProvider > 0 ? `${skippedProvider} provider incomplete` : "",
      ]
        .filter(Boolean)
        .join(", ");
      if (dispatched > 0) {
        message.success(
          `Dispatched ${dispatched} bus(es)` +
            (providerRequested > 0 ? `, ${providerRequested} provider request(s) sent` : "") +
            (skipNotes ? ` — skipped: ${skipNotes}` : ""),
        );
        setBulkProviderTargetOpen(false);
        setBulkProviderId(undefined);
        loadBoard(true);
        onChanged?.();
      } else if (skipNotes) {
        message.warning(`No bus dispatched — skipped: ${skipNotes}`);
      } else {
        message.info("No buses available to dispatch");
      }
      if (skippedUnconfirmed > 0 || skippedProvider > 0) {
        message.warning(
          `${skippedUnconfirmed} freelance guide(s) unconfirmed and ${skippedProvider} provider/vehicle issue(s). Confirm guides and ensure providers assign driver and vehicle before dispatching those buses.`,
        );
      }
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to dispatch all buses"));
    } finally {
      setDispatchingAll(false);
    }
  };

  const prepareTomorrow = async () => {
    if (!canUpdateAssignment) return;
    setPreparing(true);
    try {
      const r = await api.post("/transport-requests/prepare", {});
      const d = r.data ?? {};
      const summary = [
        `${d.buses ?? 0} bus(es)`,
        `${d.crewAssigned ?? 0} crew assigned`,
        `${d.guideRequestsSent ?? 0} guide request(s)`,
        `${d.companyGuidesAutoConfirmed ?? 0} company guide(s) auto-confirmed`,
        `${d.providersReserved ?? 0} provider(s) reserved`,
        `${d.providerRequestsSent ?? 0} provider request(s)`,
      ].join(" · ");
      const missing = Array.isArray(d.missing) ? d.missing : [];
      if (missing.length > 0) {
        Modal.info({
          title: `Prepared ${d.date ?? "tomorrow"} — review needed`,
          width: 620,
          content: (
            <div>
              <div style={{ marginBottom: 8 }}>{summary}</div>
              <div
                style={{
                  maxHeight: 320,
                  overflowY: "auto",
                  paddingRight: 4,
                }}
              >
                {missing.map((item: any) => (
                  <div key={item.assignmentId} style={{ marginBottom: 8 }}>
                    <strong>{item.code ?? item.assignmentId}</strong>
                    {item.tourName ? ` · ${item.tourName}` : ""}
                    <div style={{ fontSize: 12, color: "#fa8c16" }}>
                      {(item.issues ?? []).join(" · ")}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ),
        });
      } else {
        message.success(`Prepared ${d.date ?? "tomorrow"}: ${summary}`);
      }
      setFilterDate(dayjs().add(1, "day").startOf("day"));
      loadBoard(true);
      onChanged?.();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to prepare tomorrow"));
    } finally {
      setPreparing(false);
    }
  };

  const assignWaitingBooking = async (
    bookingId: string,
    toAssignmentId: string,
  ) => {
    const source = waitingItems.find((bus) =>
      (bus.bookings ?? []).some((booking) => booking.id === bookingId),
    );
    if (!source) return;
    const key = `${source.id}:${bookingId}`;
    setAssigningWaitingKey(key);
    try {
      await api.put(`/assignments/${source.id}/bookings/${bookingId}/move`, {
        toAssignmentId,
      });
      message.success("Late booking placed on the bus.");
      await loadBoard(true);
    } catch (error) {
      message.error(
        getErrorMessage(error, "Could not place the waiting-list booking"),
      );
    } finally {
      setAssigningWaitingKey(null);
    }
  };

  const sendLateAcceptedMail = async (bookingId: string) => {
    const source = waitingItems.find((bus) =>
      (bus.bookings ?? []).some((booking) => booking.id === bookingId),
    );
    if (!source) return;
    const key = `${source.id}:${bookingId}`;
    setSendingAcceptedKey(key);
    try {
      const { data } = await api.post(
        `/bookings/${bookingId}/late-accepted-mail`,
      );
      if (data?.sent) {
        message.success("Late booking acceptance email sent.");
      } else if (data?.reason === "ALREADY_SENT") {
        message.info("Acceptance email was already sent for this booking.");
      } else {
        message.warning(
          `Email not sent: ${String(data?.reason ?? "unknown").replace(/_/g, " ")}`,
        );
      }
      await loadBoard(true);
    } catch (error) {
      message.error(
        getErrorMessage(error, "Could not send the acceptance email"),
      );
    } finally {
      setSendingAcceptedKey(null);
    }
  };

  const setAllOrigin = async (origin: "MANUAL" | "AUTO_ASSIGN") => {
    try {
      const { data } = await api.put(`/assignments/board/origin`, { origin });
      // Sync the switch with what the server actually persisted.
      setAutoAssign((data?.mode ?? origin) === "AUTO_ASSIGN");
      message.success(
        `Switched to ${origin === "AUTO_ASSIGN" ? "Auto-assign" : "Manual"}`,
      );
      loadBoard(true);
      void refreshSeal();
      onChanged?.();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to update assignment origins"));
      // Revert the switch to the persisted mode on failure.
      api
        .get("/assignments/board/mode")
        .then((r) => setAutoAssign(r.data?.mode === "AUTO_ASSIGN"))
        .catch(() => {});
    }
  };

  const moveBooking = async (
    bookingId: string,
    toAssignmentId: string,
    beforeBookingId?: string | null,
    position: "before" | "after" = "before",
  ) => {
    const source = boardData.find((a) =>
      a.bookings?.some((b) => b.id === bookingId),
    );
    const target = boardData.find((a) => a.id === toAssignmentId);
    const booking = source?.bookings?.find((b) => b.id === bookingId);
    // These used to return silently, so a stale/unknown id looked exactly like
    // drag-and-drop being broken. Say what went wrong instead.
    if (!bookingId || !source || !target) {
      message.error(
        !bookingId
          ? "Could not read the dragged assignment - try again"
          : !source
            ? "That assignment is no longer on the board - refresh and retry"
            : "That bus is no longer on the board - refresh and retry",
      );
      loadBoard(true);
      return;
    }

    // Check if booking's tour matches target assignment's tour
    if (booking?.tourType && target.tourType && booking.tourType !== target.tourType) {
      message.error(
        `Cannot move booking to a bus with a different tour. Booking tour: ${booking.tourType}, Target bus tour: ${target.tourType}`,
      );
      loadBoard(true);
      return;
    }

    const sameBus = source.id === toAssignmentId;
    const key = `dd-${bookingId}`;
    message.loading({ content: "Updating bus…", key });

    const insertAt = (order: string[]) => {
      const without = order.filter((id) => id !== bookingId);
      if (beforeBookingId) {
        const at = without.indexOf(beforeBookingId);
        // "after" = insert directly below the anchor; "before" = directly above it.
        if (at === -1) without.push(bookingId);
        else without.splice(position === "after" ? at + 1 : at, 0, bookingId);
      } else {
        without.push(bookingId);
      }
      return without;
    };

    try {
      if (sameBus) {
        const order = insertAt(target.bookings?.map((b) => b.id) ?? []);
        await api.post(`/assignments/${target.id}/bookings/reorder`, {
          bookingIds: order,
        });
        message.success({ content: "Booking reordered in bus", key });
      } else {
        await api.put(
          `/assignments/${source.id}/bookings/${bookingId}/move`,
          { toAssignmentId },
        );
        const updated = await api
          .get(`/assignments/${toAssignmentId}`)
          .then((r) => r.data);
        // The move already appended the booking on the server. Reordering is a
        // separate call and the backend rejects it on a sealed date or a
        // dispatched bus — which is exactly where a waiting-list booking is
        // allowed to land. Keep the placement, skip only the cosmetic order.
        const orderLocked =
          Boolean(sealInfo?.sealed) || target.status === "DISPATCHED";
        const order = insertAt(updated.bookings?.map((b: any) => b.id) ?? []);
        if (order.length > 1 && !orderLocked) {
          await api.post(`/assignments/${toAssignmentId}/bookings/reorder`, {
            bookingIds: order,
          });
        }
        message.success({ content: "Booking moved between buses", key });
      }
      loadBoard(true);
      onChanged?.();
    } catch (e) {
      message.error({
        content: getErrorMessage(e, "Failed to update booking"),
        key,
      });
      // A move can succeed before the follow-up reorder fails; reload so the
      // board reflects what is actually stored instead of looking unchanged.
      loadBoard(true);
      onChanged?.();
    }
  };

  const filtered = useMemo(
    () => {
      const result = boardData.filter((a) => {
        // Only show tours whose DEPARTURE (start) date matches the selected
        // date. Multi-day tours are shown only on the day they start, so the
        // board for today never lists buses from previous days.
        const start = dayjs(a.startDate).add(7, "hour").startOf("day");
        return start.isSame(filterDate.startOf("day"));
      });
      return result;
    },
    [boardData, filterDate],
  );

  const dispatchableDriverlessBuses = useMemo(
    () =>
      filtered.filter(
        (a) =>
          (a.status === "PENDING" ||
            a.status === "DRAFT_ASSIGNED" ||
            a.status === "TRANSFERRED") &&
          needsDispatchProvider(a),
      ),
    [filtered, providerOptions.length],
  );

  const waitingItems = useMemo(
    () => filtered.filter((a) => a.status === "WAITING_LIST").sort(sortByDate),
    [filtered],
  );
  const realItems = useMemo(
    () => filtered.filter((a) => a.status !== "WAITING_LIST").sort(sortByDate),
    [filtered],
  );
  const groupItems = useMemo(
    () => realItems.filter((a) => a.tourType === "GROUP_TOUR"),
    [realItems],
  );
  const privateItems = useMemo(
    () => realItems.filter((a) => a.tourType === "PRIVATE_TOUR"),
    [realItems],
  );
  const otherItems = useMemo(
    () =>
      realItems.filter(
        (a) => a.tourType !== "GROUP_TOUR" && a.tourType !== "PRIVATE_TOUR",
      ),
    [realItems],
  );
  const lateGroupItems = useMemo(
    () => waitingItems.filter((a) => a.tourType === "GROUP_TOUR"),
    [waitingItems],
  );
  const latePrivateItems = useMemo(
    () => waitingItems.filter((a) => a.tourType === "PRIVATE_TOUR"),
    [waitingItems],
  );
  const lateOtherItems = useMemo(
    () =>
      waitingItems.filter(
        (a) => a.tourType !== "GROUP_TOUR" && a.tourType !== "PRIVATE_TOUR",
      ),
    [waitingItems],
  );

  const bookingDates = useMemo(() => {
    const dates = new Set<string>();
    for (const a of boardData) {
      const start = dayjs(a.startDate).add(7, "hour");
      dates.add(start.format("YYYY-MM-DD"));
    }
    return dates;
  }, [boardData]);
  const today = dayjs().add(7, "hour").startOf("day");
  const isFilterToday = filterDate.startOf("day").isSame(today);
  // The backend preloads trips from 30 days back to 90 days ahead
  // (BOARD_LOOKBACK_DAYS in assignments.service.ts). Picking a date outside that
  // window would show "No tours on this date" even when trips exist → block it.
  const minLoadedDate = today.subtract(30, "day");
  const maxLoadedDate = today.add(90, "day");
  const isOutsideLoadedWindow = (d: Dayjs) =>
    d.startOf("day").isBefore(minLoadedDate) ||
    d.startOf("day").isAfter(maxLoadedDate);

  const stats = useMemo(
    () => ({
      pending: realItems.filter((a) => a.status === "PENDING").length,
      dispatched: realItems.filter((a) => a.status === "DISPATCHED").length,
      verifying: realItems.filter((a) => a.status === "VERIFYING").length,
      group: groupItems.length,
      private: privateItems.length,
      other: otherItems.length,
      waiting: waitingItems.length,
      total: realItems.length,
      lateGroup: lateGroupItems.length,
      latePrivate: latePrivateItems.length,
    }),
    [
      realItems,
      groupItems,
      privateItems,
      otherItems,
      waitingItems,
      lateGroupItems,
      latePrivateItems,
    ],
  );

  const renderDateCell: NonNullable<DatePickerProps["cellRender"]> = (
    current,
    info,
  ) => {
    if (info.type !== "date") return info.originNode;
    const dateStr = (current as Dayjs).format("YYYY-MM-DD");
    const hasBookings = bookingDates.has(dateStr);
    const isToday = dateStr === today.format("YYYY-MM-DD");
    const isSelected = dateStr === filterDate.format("YYYY-MM-DD");
    return (
      <div style={{ position: "relative" }}>
        {info.originNode}
        {hasBookings && !isSelected && (
          <div
            style={{
              position: "absolute",
              bottom: 1,
              left: "50%",
              transform: "translateX(-50%)",
              width: 5,
              height: 5,
              borderRadius: "50%",
              background: isToday ? "#52c41a" : "#1677ff",
            }}
          />
        )}
      </div>
    );
  };

  const dispatchProviderModal = (
    <Modal
      open={!!dispatchProviderTarget}
      title="Choose provider for dispatch"
      okText="Dispatch bus"
      okButtonProps={{
        disabled: !dispatchProviderId,
        loading: !!dispatchingId,
      }}
      onCancel={() => {
        if (dispatchingId) return;
        setDispatchProviderTarget(null);
        setDispatchProviderId(undefined);
      }}
      onOk={() => {
        if (dispatchProviderTarget && dispatchProviderId) {
          void dispatchAssignment(dispatchProviderTarget, dispatchProviderId);
        }
      }}
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <Text type="secondary">
          {dispatchProviderTarget
            ? `Bus "${dispatchProviderTarget.code}" has no company driver. Choose an external provider before dispatch.`
            : "Choose an external provider before dispatch."}
        </Text>
        <Select
          showSearch
          optionFilterProp="label"
          placeholder="Select provider"
          loading={providerOptionsLoading}
          value={dispatchProviderId}
          onChange={setDispatchProviderId}
          options={providerOptions.map((p) => ({ value: p.id, label: p.name }))}
          style={{ width: "100%" }}
        />
      </Space>
    </Modal>
  );

  const bulkDispatchProviderModal = (
    <Modal
      open={bulkProviderTargetOpen}
      title="Choose provider for driverless buses"
      okText="Dispatch all"
      okButtonProps={{ disabled: !bulkProviderId, loading: dispatchingAll }}
      onCancel={() => {
        if (dispatchingAll) return;
        setBulkProviderTargetOpen(false);
        setBulkProviderId(undefined);
      }}
      onOk={() => {
        if (!bulkProviderId) return;
        const providerIds = Object.fromEntries(
          dispatchableDriverlessBuses.map((a) => [a.id, bulkProviderId]),
        );
        void dispatchAllBuses(providerIds);
      }}
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <Text type="secondary">
          {dispatchableDriverlessBuses.length} bus(es) have no company driver.
          Select one external provider to dispatch them to.
        </Text>
        <Select
          showSearch
          optionFilterProp="label"
          placeholder="Select provider"
          loading={providerOptionsLoading}
          value={bulkProviderId}
          onChange={setBulkProviderId}
          options={providerOptions.map((p) => ({ value: p.id, label: p.name }))}
          style={{ width: "100%" }}
        />
      </Space>
    </Modal>
  );

  const scheduleSettings = (
    <>
            <Flex
              className="dispatch-board-schedule"
              wrap
              gap={10}
              align="center"
              justify="space-between"
              style={{ marginTop: 12 }}
            >
              <Space wrap size={8} align="center">
                <Tooltip title="Every bus must be dispatched between this opening time and the cutoff on the day before departure — in both Manual and Auto mode. ADMIN cannot override this time window. Changing it here applies immediately.">
                  <ClockCircleOutlined style={{ color: token.colorPrimary }} />
                </Tooltip>
                <Text strong style={{ fontSize: 12 }}>
                  Dispatch window
                </Text>
                <TimePicker
                  size="small"
                  value={hhmmToTime(dispatchOpen ?? sealInfo?.openTime ?? "12:00")}
                  format="HH:mm"
                  minuteStep={5}
                  allowClear={false}
                  disabled={!canUpdateAssignment || dispatchOpenSaving}
                  onChange={(time) => {
                    if (time) void saveDispatchOpen(time);
                  }}
                  style={{ width: 78 }}
                />
                <Text style={{ fontSize: 12 }}>
                  – {sealInfo?.cutoffTime ?? "21:00"} HCM · day before
                </Text>
              </Space>
              {sealInfo?.sealed ? (
                <Tag color="red" style={{ margin: 0, fontSize: 11 }}>
                  Date sealed
                </Tag>
              ) : sealInfo?.windowOpen ? (
                <Tag color="green" style={{ margin: 0, fontSize: 11 }}>
                  Open now
                </Tag>
              ) : (
                <Tag color="orange" style={{ margin: 0, fontSize: 11 }}>
                  Opens {sealInfo?.openTime ?? "12:00"} HCM
                </Tag>
              )}
            </Flex>

            {autoDispatch && (
              <Flex
                className="dispatch-board-schedule"
                wrap
                gap={10}
                align="center"
                justify="space-between"
                style={{
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: `1px solid ${token.colorSplit}`,
                }}
              >
                <Space wrap size={8} align="center">
                  <Tooltip title="Automatic dispatch — at this time it fills missing crew, then dispatches all ready trips that start the next day. The date seals at this time (default 21:00 HCM) in both Manual and Auto mode; new bookings then go to the waiting list.">
                    <ScheduleOutlined style={{ color: token.colorPrimary }} />
                  </Tooltip>
                  <Text strong style={{ fontSize: 12 }}>
                    Auto-dispatch
                  </Text>
                  <Switch
                    size="small"
                    checked={autoDispatch.enabled}
                    loading={autoDispatchSaving}
                    disabled={!canUpdateAssignment}
                    onChange={(enabled) => saveAutoDispatch({ enabled })}
                  />
                  <TimePicker
                    size="small"
                    value={cronToTime(autoDispatch.cron)}
                    format="HH:mm"
                    minuteStep={5}
                    allowClear={false}
                    disabled={!canUpdateAssignment}
                    onChange={(time) => {
                      if (time) saveAutoDispatch({ cron: timeToCron(time) });
                    }}
                    style={{ width: 78 }}
                  />
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {autoDispatch.timezone}
                  </Text>
                  {autoDispatch.enabled ? (
                    autoDispatch.nextRun ? (
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        · Next{" "}
                        {dayjs(autoDispatch.nextRun).format("DD MMM, HH:mm")}
                      </Text>
                    ) : null
                  ) : (
                    <Tooltip title="Automatic dispatch is off — the scheduled crew fill + dispatch job is paused, but the 21:00 dispatch window and date seal still apply. Dispatch the buses by hand.">
                      <Tag style={{ margin: 0, fontSize: 11 }}>Off</Tag>
                    </Tooltip>
                  )}
                </Space>

                <Space wrap size={8} align="center">
                  <Tooltip title="Recall cutoff — after this time on the departure day, a dispatched trip can no longer be recalled to PENDING.">
                    <ClockCircleOutlined
                      style={{ color: token.colorPrimary }}
                    />
                  </Tooltip>
                  <Text strong style={{ fontSize: 12 }}>
                    Recall cutoff
                  </Text>
                  <TimePicker
                    size="small"
                    value={hhmmToTime(recallCutoff)}
                    format="HH:mm"
                    minuteStep={5}
                    allowClear={false}
                    disabled={!canUpdateAssignment || recallCutoffSaving}
                    onChange={(time) => {
                      if (time) saveRecallCutoff(time);
                    }}
                    style={{ width: 78 }}
                  />
                </Space>
              </Flex>
            )}

            {pickupReminder && (
              <Flex
                className="dispatch-board-schedule"
                wrap
                gap={10}
                align="center"
                justify="space-between"
                style={{
                  marginTop: autoDispatch ? 8 : 12,
                  paddingTop: 10,
                  borderTop: `1px solid ${token.colorSplit}`,
                }}
              >
                <Space wrap size={8} align="center">
                  <Tooltip title="Customer pickup reminder — sent to every guest on the tour before pickup. Auto uses the time below; Manual waits for the button on each trip card.">
                    <MailOutlined style={{ color: token.colorPrimary }} />
                  </Tooltip>
                  <Text strong style={{ fontSize: 12 }}>
                    Pickup reminder
                  </Text>
                  <Switch
                    size="small"
                    checked={pickupReminder.enabled}
                    loading={pickupReminderSaving}
                    disabled={!canUpdateAssignment}
                    onChange={(enabled) => savePickupReminder({ enabled })}
                  />
                  <TimePicker
                    size="small"
                    value={hhmmToTime(pickupReminder.time)}
                    format="HH:mm"
                    minuteStep={5}
                    allowClear={false}
                    disabled={!canUpdateAssignment || pickupReminderSaving}
                    onChange={(time) => {
                      if (time) savePickupReminder({ time: time.format("HH:mm") });
                    }}
                    style={{ width: 78 }}
                  />
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {pickupReminder.timezone}
                  </Text>
                  {!pickupReminder.enabled && (
                    <Tag style={{ margin: 0, fontSize: 11 }}>Off</Tag>
                  )}
                </Space>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  Never later than 60 min before the earliest pickup.
                </Text>
              </Flex>
            )}
    </>
  );

  const columnProps = {
    today,
    confirmingId,
    dispatchingId,
    recallingId,
    canConfirm: canUpdateAssignment,
    recallCutoff,
    dispatchOpenTime: sealInfo?.openTime ?? "12:00",
    dispatchCutoffTime: sealInfo?.cutoffTime ?? "21:00",
    sealed: sealInfo?.sealed,
    groupByDeparture: true,
    onConfirm: confirmTour,
    onDispatch: dispatchAssignment,
    onRecall,
    onMoveBooking: moveBooking,
    onVerify: openVerify,
    onReject: openReject,
    onAdditions: setAdditionsTarget,
    onTemplate: setTemplateTarget,
    onPartnerHandoff: setPartnerTarget,
    onPartnerReturn: setPartnerReturnTarget,
    crew,
    onCrewChange: canUpdateAssignment ? changeCrew : undefined,
    reminderModeSavingId,
    reminderSendingId,
    onReminderModeChange: changeReminderMode,
    onSendReminder: sendPickupReminder,
  };

  return (
    <Drawer
      className="dispatch-board-drawer"
      title={
        <Space>
          <ScheduleOutlined style={{ color: token.colorPrimary }} />
          <Text strong>Tour Operations &amp; Dispatch Board</Text>
        </Space>
      }
      open={open}
      onClose={onClose}
      size="100%"
      destroyOnClose
    >
      {(boardLoading || refreshing) && (
        <BoardLoadingOverlay
          text={boardLoading ? "Loading schedule…" : "Refreshing…"}
        />
      )}
      <>
        <div style={{ padding: "0 4px", position: "relative", minHeight: 120 }}>
          {filtered.length === 0 ? (
            <>
            <Card
              className="dispatch-board-filter-card"
              size="small"
              style={{ marginBottom: 16, borderRadius: 14 }}
              styles={{ body: { padding: "14px 18px" } }}
            >
              <Row gutter={[16, 16]} align="middle">
                <Col xs={24} md={14}>
                  <Space direction="vertical" size={6}>
                    <Space wrap>
                      {isFilterToday && (
                        <Tag color="green" style={{ fontSize: 12 }}>
                          Today
                        </Tag>
                      )}
                      <Text strong style={{ fontSize: 17 }}>
                        {filterDate.format("dddd, MMMM D, YYYY")}
                      </Text>
                    </Space>
                    <Space wrap>
                      <CalendarOutlined style={{ color: token.colorPrimary }} />
                      <Text type="secondary">Filter by date:</Text>
                      <DatePicker
                        value={filterDate}
                        onChange={(d) => {
                          if (d) setFilterDate(d);
                        }}
                        allowClear={false}
                        disabledDate={isOutsideLoadedWindow}
                        placeholder="Select a date"
                        style={{ width: 200 }}
                        cellRender={renderDateCell}
                        picker="date"
                        format="YYYY-MM-DD"
                      />
                      <Button
                        size="small"
                        onClick={() =>
                          setFilterDate((d) => d.subtract(1, "day"))
                        }
                        disabled={isOutsideLoadedWindow(
                          filterDate.subtract(1, "day"),
                        )}
                      >
                        ← Prev
                      </Button>
                      <Button size="small" onClick={() => setFilterDate(today)}>
                        Today
                      </Button>
                      <Button
                        size="small"
                        onClick={() => setFilterDate((d) => d.add(1, "day"))}
                        disabled={isOutsideLoadedWindow(
                          filterDate.add(1, "day"),
                        )}
                      >
                        Next →
                      </Button>
                    </Space>
                  </Space>
                </Col>
              </Row>
            </Card>
            {scheduleSettings}
            <Card size="small" style={{ borderRadius: 14 }}>
              <Empty
                description={`No tours on ${filterDate.format("DD MMM YYYY")} — check past or future buses via the calendar above`}
                style={{ padding: 32 }}
              >
                <Space wrap style={{ marginTop: 8 }}>
                  <Button
                    onClick={() =>
                      setFilterDate((d) => d.subtract(1, "day"))
                    }
                    disabled={isOutsideLoadedWindow(
                      filterDate.subtract(1, "day"),
                    )}
                  >
                    ← Previous day
                  </Button>
                  <Button onClick={() => setFilterDate(today)}>Today</Button>
                  <Button
                    onClick={() => setFilterDate((d) => d.add(1, "day"))}
                    disabled={isOutsideLoadedWindow(
                      filterDate.add(1, "day"),
                    )}
                  >
                    Next day →
                  </Button>
                  <Button
                    icon={<UnorderedListOutlined />}
                    onClick={() => setAssignmentListOpen(true)}
                  >
                    Assignment list
                  </Button>
                </Space>
              </Empty>
              <Flex justify="center" style={{ paddingBottom: 12 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Tip: dots on the calendar mark dates with buses (past 30
                  days to next 90 days).
                </Text>
              </Flex>
            </Card>
            </>
          ) : (
            <div
              style={{ padding: "0 4px", position: "relative", minHeight: 120 }}
            >
          <Card
            className="dispatch-board-filter-card"
            size="small"
            style={{ marginBottom: 16, borderRadius: 14 }}
            styles={{ body: { padding: "14px 18px" } }}
          >
            <Row gutter={[16, 16]} align="middle">
              <Col xs={24} md={14}>
                <Space direction="vertical" size={6}>
                  <Space wrap>
                    {isFilterToday && (
                      <Tag color="green" style={{ fontSize: 12 }}>
                        Today
                      </Tag>
                    )}
                    <Text strong style={{ fontSize: 17 }}>
                      {filterDate.format("dddd, MMMM D, YYYY")}
                    </Text>
                  </Space>
                  <Space wrap>
                    <CalendarOutlined style={{ color: token.colorPrimary }} />
                    <Text type="secondary">Filter by date:</Text>
                    <DatePicker
                      value={filterDate}
                      onChange={(d) => {
                        if (d) setFilterDate(d);
                      }}
                      allowClear={false}
                      disabledDate={isOutsideLoadedWindow}
                      placeholder="Select a date"
                      style={{ width: 200 }}
                      cellRender={renderDateCell}
                      picker="date"
                      format="YYYY-MM-DD"
                    />
                    <Button
                      size="small"
                      onClick={() => setFilterDate((d) => d.subtract(1, "day"))}
                      disabled={isOutsideLoadedWindow(
                        filterDate.subtract(1, "day"),
                      )}
                    >
                      ← Prev
                    </Button>
                    <Button size="small" onClick={() => setFilterDate(today)}>
                      Today
                    </Button>
                    <Button
                      size="small"
                      onClick={() => setFilterDate((d) => d.add(1, "day"))}
                      disabled={isOutsideLoadedWindow(
                        filterDate.add(1, "day"),
                      )}
                    >
                      Next →
                    </Button>
                  </Space>
                </Space>
              </Col>
              <Col xs={24} md={10}>
                <Flex className="dispatch-board-actions" wrap gap={8} align="center" justify="flex-end">
                  <Space className="dispatch-board-mode" size={6}>
                    <Switch
                      checkedChildren="Auto"
                      unCheckedChildren="Manual"
                      checked={autoAssign}
                      onChange={(auto) => {
                        setAllOrigin(auto ? "AUTO_ASSIGN" : "MANUAL");
                      }}
                      title={
                        autoAssign
                          ? "Auto-assign is ON — new bookings are grouped onto buses automatically"
                          : "Manual mode — new bookings stay pending for hand assignment"
                      }
                    />
                    <Text className="dispatch-board-mode-label" strong>
                      {autoAssign ? "Auto" : "Manual"}
                    </Text>
                  </Space>
                  <Tag
                    style={{
                      borderRadius: 999,
                      padding: "0 14px",
                      height: 32,
                      lineHeight: "30px",
                      margin: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      background: `${token.colorPrimary}1a`,
                      color: token.colorPrimary,
                      border: "none",
                    }}
                  >
                    {filtered.length} assignment
                    {filtered.length > 1 ? "s" : ""}
                  </Tag>
                  <Button
                    icon={<UnorderedListOutlined />}
                    onClick={() => setAssignmentListOpen(true)}
                    style={{ borderRadius: 10 }}
                  >
                    Assignment list
                  </Button>
                  <Button
                    icon={<ClockCircleOutlined />}
                    onClick={() => setWaitingOpen(true)}
                    style={{ borderRadius: 10 }}
                  >
                    Waiting list ({waitingItems.length})
                  </Button>
                  <Button
                    icon={<TeamOutlined />}
                    onClick={() => setCrewAvailOpen(true)}
                    style={{ borderRadius: 10 }}
                  >
                    Crew availability
                  </Button>
                  {canUpdateAssignment && (
                    <Tooltip title="Fill missing crew and send guide/provider confirmations for tomorrow's departures within the 12:00–cutoff dispatch window. Does not dispatch buses.">
                      <Button
                        icon={<ThunderboltOutlined />}
                        loading={preparing}
                        onClick={prepareTomorrow}
                        style={{ borderRadius: 10 }}
                      >
                        Prepare tomorrow
                      </Button>
                    </Tooltip>
                  )}
                  {canUpdateAssignment && filtered.some((a) => a.status === "PENDING" || a.status === "DRAFT_ASSIGNED" || a.status === "TRANSFERRED") && (
                    <Button
                      type="primary"
                      icon={<SendOutlined />}
                      loading={dispatchingAll}
                      onClick={() => void dispatchAllBuses()}
                      style={{ borderRadius: 10 }}
                    >
                      Dispatch all
                    </Button>
                  )}
                </Flex>
              </Col>
            </Row>

            {scheduleSettings}

            {sealInfo?.sealed && (
              <Alert
                className="dispatch-board-seal-alert"
                type="warning"
                showIcon
                style={{ marginTop: 12, borderRadius: 12 }}
                message={`Board sealed at ${sealInfo.cutoffTime}`}
                description={`New bookings for this date are on the waiting list. You can still change crew/vehicle and recall until the 06:00 cutoff; place late bookings on an in-time bus with free seats, even after the seal.`}
                action={
                  <Button
                    size="small"
                    onClick={() => setWaitingOpen(true)}
                  >
                    Waiting list ({waitingItems.length})
                  </Button>
                }
              />
            )}
          </Card>

          <Card
            size="small"
            style={{ borderRadius: 14 }}
            styles={{ body: { padding: 18 } }}
          >
            <Row gutter={[20, 20]}>
              <BoardColumn
                meta={TYPE_META.GROUP_TOUR}
                items={groupItems}
                {...columnProps}
              />
              <BoardColumn
                meta={TYPE_META.PRIVATE_TOUR}
                items={privateItems}
                {...columnProps}
              />
              {otherItems.length > 0 && (
                <BoardColumn
                  meta={TYPE_META.OTHER}
                  items={otherItems}
                  {...columnProps}
                />
              )}
            </Row>
          </Card>

          <Card
            className="dispatch-board-late-section"
            size="small"
            style={{
              borderRadius: 14,
              marginTop: 16,
              borderColor: token.colorWarning,
            }}
            title={
              <Flex wrap gap={8} align="center" justify="space-between">
                <Space wrap size={8} align="center">
                  <Tag color="orange" style={{ margin: 0 }}>
                    Late bookings
                  </Tag>
                  <Text strong>Waiting list — same grouping as in-time buses</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    Tour / date / type / slot, 12 pax cap. Place on a sealed
                    in-time bus with free seats.
                  </Text>
                </Space>
                <Tag style={{ margin: 0 }}>{waitingItems.length} waiting</Tag>
              </Flex>
            }
            styles={{ body: { padding: 18 } }}
          >
            <Row gutter={[20, 20]}>
              <BoardColumn
                meta={TYPE_META.GROUP_TOUR}
                items={lateGroupItems}
                {...columnProps}
              />
              <BoardColumn
                meta={TYPE_META.PRIVATE_TOUR}
                items={latePrivateItems}
                {...columnProps}
              />
              {lateOtherItems.length > 0 && (
                <BoardColumn
                  meta={TYPE_META.OTHER}
                  items={lateOtherItems}
                  {...columnProps}
                />
              )}
            </Row>
          </Card>

          <Alert
            className="dispatch-board-summary"
            type="info"
            showIcon
            icon={<CheckCircleOutlined />}
            message={<Text strong>Summary</Text>}
            description={
              <Row gutter={[8, 8]} style={{ marginTop: 6 }}>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Pending"
                    value={stats.pending}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: "#faad14" } }}
                  />
                </Col>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Dispatched"
                    value={stats.dispatched}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: "#1677ff" } }}
                  />
                </Col>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Verifying"
                    value={stats.verifying}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: "#722ed1" } }}
                  />
                </Col>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Group Tours"
                    value={stats.group}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: "#1677ff" } }}
                  />
                </Col>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Private Tours"
                    value={stats.private}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: "#722ed1" } }}
                  />
                </Col>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Other"
                    value={stats.other}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: "#8c8c8c" } }}
                  />
                </Col>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Waiting"
                    value={stats.waiting}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: "#fa8c16" } }}
                  />
                </Col>
                <Col flex="1 1 0" style={{ minWidth: 86, textAlign: "center" }}>
                  <Statistic
                    title="Total"
                    value={stats.total}
                    styles={{ title: { fontSize: 12 }, content: { fontSize: 16, color: token.colorPrimary } }}
                  />
                </Col>
              </Row>
            }
            style={{ borderRadius: 12, marginTop: 16 }}
          />
            </div>
          )}
        </div>
      </>

      <ConfirmFinishedModal
        assignment={finishing}
        open={!!finishing}
        onClose={() => setFinishing(null)}
        onDone={() => {
          loadBoard(true);
          onChanged?.();
        }}
      />
      <VerifyReportModal
        assignment={verifyTarget}
        open={!!verifyTarget}
        onClose={() => setVerifyTarget(null)}
        onDone={() => {
          loadBoard(true);
          onChanged?.();
        }}
      />
      <BookingAdditionsModal
        assignment={additionsTarget}
        open={!!additionsTarget}
        onClose={() => setAdditionsTarget(null)}
        onDone={() => {
          loadBoard(true);
          onChanged?.();
        }}
      />
      {partnerTarget && (
        <PartnerHandoffModal
          assignment={partnerTarget}
          open
          onClose={() => setPartnerTarget(null)}
          onDone={() => {
            setPartnerTarget(null);
            loadBoard(true);
            onChanged?.();
          }}
        />
      )}
      {partnerReturnTarget && (
        <PartnerReturnModal
          assignment={partnerReturnTarget}
          open
          onClose={() => setPartnerReturnTarget(null)}
          onDone={() => {
            setPartnerReturnTarget(null);
            loadBoard(true);
            onChanged?.();
          }}
        />
      )}
      <CrewAvailabilityDrawer
        open={crewAvailOpen}
        onClose={() => setCrewAvailOpen(false)}
      />
      <AssignmentListDrawer
        open={assignmentListOpen}
        onClose={() => setAssignmentListOpen(false)}
        items={boardData}
      />
      <TourTemplateModal
        assignment={templateTarget}
        open={!!templateTarget}
        onClose={() => setTemplateTarget(null)}
      />
      <WaitingListDrawer
        open={waitingOpen}
        onClose={() => setWaitingOpen(false)}
        items={waitingItems}
        boardItems={realItems}
        onAssign={assignWaitingBooking}
        assigningKey={assigningWaitingKey}
        onSendAccepted={sendLateAcceptedMail}
        sendingKey={sendingAcceptedKey}
        sealed={sealInfo?.sealed}
      />
      {dispatchProviderModal}
      {bulkDispatchProviderModal}
    </Drawer>
  );
}
