"use client";

import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Drawer,
  Empty,
  Flex,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme as antdTheme,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  LockOutlined,
  SearchOutlined,
  UnlockOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import dayjs, { Dayjs } from "dayjs";
import { api } from "@/lib/api";
import { isUnpaidPayPalBooking } from "@/lib/unpaid";
import { hcmDateKey, hcmDayRangesOverlap } from "@/lib/hcm-date";
import type { BoardItem } from "./types";
import { STATUS_COLORS, TYPE_META, sortByDate } from "./types";
import {
  driverSourceLabel,
  guideSourceLabel,
  providerSourceLabel,
} from "./crew-source";

const { Text } = Typography;

type SealInfo = {
  sealed: boolean;
  urgent: boolean;
  autoMode: boolean;
  cutoffTime: string;
  cutoffAt: string;
  openTime: string;
  windowOpen: boolean;
  recallCutoffTime?: string;
  timezone: string;
};

type Leave = {
  id: string;
  startDate: string;
  endDate: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
};

type Hold = {
  id: string;
  startDate: string;
  endDate: string;
  note?: string | null;
};

type AvailabilityMember = {
  id: string;
  leaves?: Leave[];
  holds?: Hold[];
};

type FilterKey =
  | "all"
  | "issues"
  | "missing"
  | "provider"
  | "leave"
  | "crew"
  | "waiting";

const FILTER_OPTIONS: Array<{ label: string; value: FilterKey }> = [
  { label: "All", value: "all" },
  { label: "Needs attention", value: "issues" },
  { label: "Missing crew", value: "missing" },
  { label: "Provider", value: "provider" },
  { label: "Leave", value: "leave" },
  { label: "Crew clash", value: "crew" },
  { label: "Waiting list", value: "waiting" },
];

const EMPTY_LEAVES = new Map<string, Leave[]>();
const EMPTY_HOLDS = new Map<string, Hold[]>();

const PROVIDER_STATUS_META: Record<string, { label: string; color: string }> = {
  NOT_REQUIRED: { label: "No request", color: "default" },
  REQUESTED: { label: "Requested", color: "processing" },
  VIEWED: { label: "Viewed", color: "blue" },
  ASSIGNED: { label: "Assigned", color: "green" },
  DECLINED: { label: "Declined", color: "red" },
  EXPIRED: { label: "Expired", color: "red" },
  CANCELLED: { label: "Cancelled", color: "default" },
};

interface Readiness {
  red: string[];
  orange: string[];
  info: string[];
  missingCrew: boolean;
  providerIssue: boolean;
  leaveIssue: boolean;
  crewIssue: boolean;
  waiting: boolean;
  ready: boolean;
}

interface ReadinessRow {
  key: string;
  item: BoardItem;
  readiness: Readiness;
}

function overlaps(
  startA: string,
  endA: string,
  startB: string,
  endB: string,
) {
  return hcmDayRangesOverlap(startA, endA, startB, endB);
}

function formatRemaining(ms: number) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

function isOutsourced(item: BoardItem) {
  return (
    item.executionMode === "OUTSOURCED_PARTNER" ||
    item.partnerStatus === "HANDED_OFF" ||
    item.partnerStatus === "CLOSED"
  );
}

function findLeave(
  leaves: Map<string, Leave[]>,
  item: BoardItem,
  userId?: string | null,
) {
  if (!userId) return null;
  const match = (leaves.get(userId) ?? []).find((leave) =>
    overlaps(leave.startDate, leave.endDate, item.startDate, item.endDate),
  );
  return match ?? null;
}

function findHold(
  holds: Map<string, Hold[]>,
  item: BoardItem,
  userId?: string | null,
) {
  if (!userId) return null;
  const match = (holds.get(userId) ?? []).find((hold) =>
    overlaps(hold.startDate, hold.endDate, item.startDate, item.endDate),
  );
  return match ?? null;
}

function duplicateCrewMap(items: BoardItem[]) {
  const seen = new Map<string, Set<string>>();
  for (const item of items) {
    if (item.status === "CANCELED" || item.status === "WAITING_LIST") continue;
    for (const [kind, userId] of [
      ["guide", item.guide?.id],
      ["driver", item.driver?.id],
    ] as const) {
      if (!userId) continue;
      const key = `${kind}:${userId}`;
      const buses = seen.get(key) ?? new Set<string>();
      buses.add(item.code || item.id);
      seen.set(key, buses);
    }
  }
  const duplicates = new Map<string, string[]>();
  for (const [key, buses] of seen) {
    if (buses.size > 1) duplicates.set(key, [...buses]);
  }
  return duplicates;
}

function evaluate(
  item: BoardItem,
  leaves: Map<string, Leave[]>,
  holds: Map<string, Hold[]>,
  duplicates: Map<string, string[]>,
): Readiness {
  const red: string[] = [];
  const orange: string[] = [];
  const info: string[] = [];
  let missingCrew = false;
  let providerIssue = false;
  let leaveIssue = false;
  let crewIssue = false;

  const waiting = item.status === "WAITING_LIST";
  const outsourced = isOutsourced(item);
  const driverOnly = item.executionMode === "COMPANY_DRIVER_ONLY";
  const externalProvider =
    !!item.providerId && item.provider?.isCompany === false;
  const providerStatus = item.providerRequestStatus ?? "NOT_REQUIRED";
  const providerAwaiting =
    externalProvider &&
    (providerStatus === "REQUESTED" || providerStatus === "VIEWED");
  const providerDead =
    externalProvider &&
    (providerStatus === "DECLINED" ||
      providerStatus === "EXPIRED" ||
      providerStatus === "CANCELLED" ||
      providerStatus === "NOT_REQUIRED");

  if (waiting) orange.push("Waiting list — place on an in-time bus");

  const unpaidBookings = (item.bookings ?? []).filter((booking) =>
    isUnpaidPayPalBooking(booking),
  );
  if (unpaidBookings.length > 0) {
    const refs = unpaidBookings
      .map((booking) => booking.bookingRef)
      .filter(Boolean)
      .join(", ");
    red.push(
      `Unpaid PayPal booking${unpaidBookings.length > 1 ? "s" : ""}${refs ? ` (${refs})` : ""} — cannot dispatch`,
    );
  }

  if (outsourced) {
    info.push("Outsourced partner");
  } else if (!waiting) {
    if (!driverOnly) {
      if (!item.guide?.id) {
        red.push("No guide assigned");
        missingCrew = true;
      } else {
        const leave = findLeave(leaves, item, item.guide.id);
        if (leave) {
          leaveIssue = true;
          const label = `Guide on ${leave.status === "APPROVED" ? "approved" : "pending"} leave`;
          (leave.status === "APPROVED" ? red : orange).push(label);
        }
        const hold = findHold(holds, item, item.guide.id);
        if (hold) {
          red.push(
            `Guide on hold ${dayjs(hold.startDate).format("DD MMM")} → ${dayjs(
              hold.endDate,
            ).format("DD MMM")}${hold.note ? ` (${hold.note})` : ""}`,
          );
        }
        const guideClash = duplicates.get(`guide:${item.guide.id}`);
        if (guideClash) {
          crewIssue = true;
          red.push(
            `Guide assigned to ${guideClash.join(" and ")} on the same date`,
          );
        }
        const freelanceGuide =
          (item.guide?.guideProfile?.type ?? "FREELANCE") !== "OFFICIAL";
        if (item.guideDeclinedAt) {
          red.push("Guide declined the assignment");
        } else if (freelanceGuide && !item.guideConfirmedAt) {
          orange.push("Freelance guide has not confirmed yet");
        }
      }
    }

    if (externalProvider) {
      if (providerStatus === "DECLINED") {
        red.push("Provider declined the request");
        providerIssue = true;
      } else if (providerStatus === "EXPIRED") {
        red.push("Provider request expired");
        providerIssue = true;
      } else if (providerStatus === "CANCELLED") {
        red.push("Provider request cancelled");
        providerIssue = true;
      } else if (providerStatus === "NOT_REQUIRED") {
        red.push("Provider not chosen at Dispatch");
        providerIssue = true;
      } else if (providerAwaiting) {
        const deadline = item.providerDeadline
          ? dayjs(item.providerDeadline)
          : null;
        if (deadline && deadline.isBefore(dayjs())) {
          red.push("Provider deadline passed");
          providerIssue = true;
        } else if (deadline && deadline.diff(dayjs(), "hour", true) <= 3) {
          orange.push(`Provider deadline ${deadline.format("HH:mm")}`);
          providerIssue = true;
        } else {
          info.push("Provider not confirmed");
        }
      }
    }

    if (!item.driver?.id) {
      if (providerAwaiting) {
        if (!providerIssue) {
          orange.push("Driver pending from provider");
          providerIssue = true;
        }
      } else if (externalProvider && providerStatus === "ASSIGNED") {
        red.push("Provider assigned — no driver");
        missingCrew = true;
        providerIssue = true;
      } else if (!providerDead) {
        red.push("No driver assigned");
        missingCrew = true;
      }
    } else {
      const leave = findLeave(leaves, item, item.driver.id);
      if (leave) {
        leaveIssue = true;
        const label = `Driver on ${leave.status === "APPROVED" ? "approved" : "pending"} leave`;
        (leave.status === "APPROVED" ? red : orange).push(label);
      }
      const driverClash = duplicates.get(`driver:${item.driver.id}`);
      if (driverClash) {
        crewIssue = true;
        red.push(
          `Driver assigned to ${driverClash.join(" and ")} on the same date`,
        );
      }
      if (
        externalProvider &&
        providerStatus === "ASSIGNED" &&
        !item.vehicle?.plateNumber
      ) {
        red.push("Provider assigned — no vehicle");
        providerIssue = true;
      }
    }
  }

  if ((item.lateBookings ?? 0) > 0) {
    info.push(
      `${item.lateBookings} late booking${item.lateBookings === 1 ? "" : "s"}`,
    );
  }

  return {
    red,
    orange,
    info,
    missingCrew,
    providerIssue,
    leaveIssue,
    crewIssue,
    waiting,
    ready: !waiting && red.length === 0 && orange.length === 0,
  };
}

export default function AssignmentListDrawer({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: BoardItem[];
}) {
  const { token } = antdTheme.useToken();
  const [date, setDate] = useState<Dayjs>(() =>
    dayjs().add(1, "day").startOf("day"),
  );
  const [filter, setFilter] = useState<FilterKey>("all");
  const [query, setQuery] = useState("");
  const [sealState, setSealState] = useState<{
    key: string;
    info: SealInfo | null;
  } | null>(null);
  const [leavesState, setLeavesState] = useState<{
    key: string;
    map: Map<string, Leave[]>;
  }>({ key: "", map: EMPTY_LEAVES });
  const [holdsState, setHoldsState] = useState<{
    key: string;
    map: Map<string, Hold[]>;
  }>({ key: "", map: EMPTY_HOLDS });
  const [now, setNow] = useState(() => Date.now());

  const dayKey = date.format("YYYY-MM-DD");
  const seal = sealState?.key === dayKey ? sealState.info : null;
  const leaves = leavesState.key === dayKey ? leavesState.map : EMPTY_LEAVES;
  const holds = holdsState.key === dayKey ? holdsState.map : EMPTY_HOLDS;

  const resetView = () => {
    setDate(dayjs().add(1, "day").startOf("day"));
    setFilter("all");
    setQuery("");
    setNow(Date.now());
  };

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;

    api
      .get("/assignments/board/seal", { params: { date: dayKey } })
      .then((r) => {
        if (alive) setSealState({ key: dayKey, info: r.data ?? null });
      })
      .catch(() => {
        if (alive) setSealState({ key: dayKey, info: null });
      });

    api
      .get("/assignments/board/crew/availability", {
        params: { from: dayKey, to: dayKey },
      })
      .then((r) => {
        if (!alive) return;
        const leaveMap = new Map<string, Leave[]>();
        const holdMap = new Map<string, Hold[]>();
        const members = [
          ...(r.data?.guides ?? []),
          ...(r.data?.drivers ?? []),
        ] as AvailabilityMember[];
        for (const member of members) {
          if (!member?.id) continue;
          leaveMap.set(member.id, member.leaves ?? []);
          if (member.holds?.length) holdMap.set(member.id, member.holds);
        }
        setLeavesState({ key: dayKey, map: leaveMap });
        setHoldsState({ key: dayKey, map: holdMap });
      })
      .catch(() => {
        if (!alive) return;
        setLeavesState({ key: dayKey, map: EMPTY_LEAVES });
        setHoldsState({ key: dayKey, map: EMPTY_HOLDS });
      });

    return () => {
      alive = false;
    };
  }, [open, dayKey]);

  const dayItems = useMemo(
    () =>
      items
        .filter((item) => hcmDateKey(item.startDate) === dayKey)
        .sort(sortByDate),
    [items, dayKey],
  );

  const duplicates = useMemo(() => duplicateCrewMap(dayItems), [dayItems]);
  const rows = useMemo<ReadinessRow[]>(
    () =>
      dayItems.map((item) => ({
        key: item.id,
        item,
        readiness: evaluate(item, leaves, holds, duplicates),
      })),
    [dayItems, leaves, holds, duplicates],
  );

  const counts = useMemo(
    () => ({
      total: rows.length,
      ready: rows.filter((row) => row.readiness.ready).length,
      issues: rows.filter(
        (row) => row.readiness.red.length + row.readiness.orange.length > 0,
      ).length,
      missing: rows.filter((row) => row.readiness.missingCrew).length,
      provider: rows.filter((row) => row.readiness.providerIssue).length,
      leave: rows.filter((row) => row.readiness.leaveIssue).length,
      crew: rows.filter((row) => row.readiness.crewIssue).length,
      waiting: rows.filter((row) => row.readiness.waiting).length,
    }),
    [rows],
  );

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => {
      const { readiness, item } = row;
      if (
        filter === "issues" &&
        readiness.red.length + readiness.orange.length === 0
      ) {
        return false;
      }
      if (filter === "missing" && !readiness.missingCrew) return false;
      if (filter === "provider" && !readiness.providerIssue) return false;
      if (filter === "leave" && !readiness.leaveIssue) return false;
      if (filter === "crew" && !readiness.crewIssue) return false;
      if (filter === "waiting" && !readiness.waiting) return false;
      if (!needle) return true;
      return [
        item.code,
        item.tourName,
        item.guide?.name,
        item.driver?.name,
        item.provider?.name,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
  }, [rows, filter, query]);

  const cutoffAt = seal?.cutoffAt ? dayjs(seal.cutoffAt) : null;
  const remainingMs = cutoffAt ? cutoffAt.valueOf() - now : 0;

  const today = dayjs().startOf("day");
  const minDate = today.subtract(30, "day");
  const maxDate = today.add(90, "day");

  const sealTag = useMemo(() => {
    if (!seal) return null;
    if (seal.sealed) {
      return (
        <Tooltip title={`Both Manual and Auto mode seal the departure date at ${seal.cutoffTime} HCM on the day before. Crew/vehicle changes and recall stay open until the ${seal.recallCutoffTime ?? "06:00"} cutoff on the departure day.`}>
          <Tag color="red" icon={<LockOutlined />} style={{ margin: 0 }}>
            Sealed at {seal.cutoffTime}
          </Tag>
        </Tooltip>
      );
    }
    if (!seal.windowOpen && remainingMs > 0) {
      return (
        <Tooltip title={`Dispatch opens ${seal.openTime} HCM on the day before departure. No ADMIN override before the window opens.`}>
          <Tag icon={<UnlockOutlined />} style={{ margin: 0 }}>
            Opens {seal.openTime} · cutoff {seal.cutoffTime}
          </Tag>
        </Tooltip>
      );
    }
    if (remainingMs > 0) {
      return (
        <Tooltip title={`Dispatch window is open until ${seal.cutoffTime} HCM in both Manual and Auto mode.`}>
          <Tag
            color={seal.urgent ? "orange" : "blue"}
            icon={<ClockCircleOutlined />}
            style={{ margin: 0 }}
          >
            Dispatch cutoff in {formatRemaining(remainingMs)} · {seal.cutoffTime}
          </Tag>
        </Tooltip>
      );
    }
    return <Tag color="orange" style={{ margin: 0 }}>Cutoff passed</Tag>;
  }, [seal, remainingMs]);

  const columns: ColumnsType<ReadinessRow> = [
    {
      title: "Bus / tour",
      key: "bus",
      width: 205,
      render: (_, row) => {
        const item = row.item;
        const meta = TYPE_META[item.tourType ?? "OTHER"] ?? TYPE_META.OTHER;
        return (
          <Space direction="vertical" size={0}>
            <Space size={6} wrap>
              <Text strong style={{ fontSize: 13 }}>
                {item.code}
              </Text>
              <Tag color={meta.color} style={{ margin: 0, fontSize: 11 }}>
                {meta.label}
              </Tag>
              {item.groupRef && (
                <Tag style={{ margin: 0, fontSize: 11 }}>Group</Tag>
              )}
              {row.readiness.waiting && (
                <Tag color="orange" style={{ margin: 0, fontSize: 11 }}>
                  Waiting
                </Tag>
              )}
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {item.tourName}
            </Text>
          </Space>
        );
      },
    },
    {
      title: "Departure",
      key: "departure",
      width: 85,
      render: (_, row) => (
        <Text style={{ fontSize: 12 }}>
          {row.item.departureTime ?? "—"}
        </Text>
      ),
    },
    {
      title: "Pax",
      key: "pax",
      width: 50,
      align: "center",
      render: (_, row) => <Text>{row.item.totalPax ?? 0}</Text>,
    },
    {
      title: "Guide",
      key: "guide",
      width: 135,
      render: (_, row) => {
        const item = row.item;
        if (isOutsourced(item)) {
          return <Text type="secondary" style={{ fontSize: 12 }}>Partner</Text>;
        }
        if (item.executionMode === "COMPANY_DRIVER_ONLY") {
          return (
            <Text type="secondary" style={{ fontSize: 12 }}>
              Not required
            </Text>
          );
        }
        if (!item.guide?.name) {
          return <Tag color="red">Missing</Tag>;
        }
        const leave = findLeave(leaves, item, item.guide.id);
        const source = guideSourceLabel(item.guide);
        return (
          <Space size={4} wrap>
            <Text style={{ fontSize: 12 }}>{item.guide.name}</Text>
            {source && (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {source}
              </Text>
            )}
            {leave && (
              <Tooltip
                title={`${dayjs(leave.startDate).format("DD MMM")} → ${dayjs(leave.endDate).format("DD MMM")} · ${leave.status}`}
              >
                <Tag
                  color={leave.status === "APPROVED" ? "red" : "orange"}
                  style={{ margin: 0, fontSize: 11 }}
                >
                  {leave.status === "APPROVED" ? "On leave" : "Leave pending"}
                </Tag>
              </Tooltip>
            )}
            {item.guideDeclinedAt ? (
              <Tooltip title={item.guideDeclineReason || undefined}>
                <Tag color="red" style={{ margin: 0, fontSize: 11 }}>
                  Declined
                </Tag>
              </Tooltip>
            ) : item.guideConfirmedAt ? (
              <Tag color="green" style={{ margin: 0, fontSize: 11 }}>
                Confirmed
              </Tag>
            ) : item.guideConfirmationRequestedAt ? (
              <Tag color="orange" style={{ margin: 0, fontSize: 11 }}>
                Awaiting
              </Tag>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: "Provider",
      key: "provider",
      width: 150,
      render: (_, row) => {
        const item = row.item;
        const external =
          !!item.providerId && item.provider?.isCompany === false;
        const status = item.providerRequestStatus ?? "NOT_REQUIRED";
        const meta = PROVIDER_STATUS_META[status];
        return (
          <Space direction="vertical" size={1}>
            <Text style={{ fontSize: 12 }}>
              {providerSourceLabel(item.provider)}
            </Text>
            {external ? (
              meta && (
                <Tag color={meta.color} style={{ margin: 0, fontSize: 11 }}>
                  {status === "NOT_REQUIRED"
                    ? "Provider not chosen at Dispatch"
                    : status === "ASSIGNED"
                      ? "Confirmed by provider"
                      : "Provider not confirmed"}
                </Tag>
              )
            ) : (
              <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                Company fleet
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: "Driver",
      key: "driver",
      width: 155,
      render: (_, row) => {
        const item = row.item;
        if (isOutsourced(item)) {
          return <Text type="secondary" style={{ fontSize: 12 }}>Partner</Text>;
        }
        if (!item.driver?.name) {
          const external =
            !!item.providerId && item.provider?.isCompany === false;
          const status = item.providerRequestStatus ?? "NOT_REQUIRED";
          if (external && (status === "REQUESTED" || status === "VIEWED")) {
            return <Tag color="orange">Provider not confirmed</Tag>;
          }
          if (external && status === "NOT_REQUIRED") {
            return <Tag color="gold">Provider not chosen at Dispatch</Tag>;
          }
          return <Tag color="red">Missing</Tag>;
        }
        const leave = findLeave(leaves, item, item.driver.id);
        const source = driverSourceLabel(item.driver, item.provider);
        const externalDriver =
          !!item.providerId && item.provider?.isCompany === false;
        return (
          <Space size={4} wrap>
            <Text style={{ fontSize: 12 }}>{item.driver.name}</Text>
            {source && (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {source}
              </Text>
            )}
            {externalDriver && (
              <Tag
                color={item.providerRequestStatus === "ASSIGNED" ? "green" : "orange"}
                style={{ margin: 0, fontSize: 11 }}
              >
                {item.providerRequestStatus === "ASSIGNED"
                  ? "Confirmed by provider"
                  : "Provider not confirmed"}
              </Tag>
            )}
            {leave && (
              <Tooltip
                title={`${dayjs(leave.startDate).format("DD MMM")} → ${dayjs(leave.endDate).format("DD MMM")} · ${leave.status}`}
              >
                <Tag
                  color={leave.status === "APPROVED" ? "red" : "orange"}
                  style={{ margin: 0, fontSize: 11 }}
                >
                  {leave.status === "APPROVED" ? "On leave" : "Leave pending"}
                </Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: "Vehicle",
      key: "vehicle",
      width: 85,
      render: (_, row) =>
        row.item.vehicle?.plateNumber ? (
          <Space direction="vertical" size={0}>
            <Text style={{ fontSize: 12 }}>{row.item.vehicle.plateNumber}</Text>
            {row.item.vehicle.capacity ? (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {row.item.vehicle.capacity} seats
              </Text>
            ) : null}
          </Space>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            —
          </Text>
        ),
    },
    {
      title: "Status",
      key: "status",
      width: 100,
      render: (_, row) => (
        <Tag color={STATUS_COLORS[row.item.status] ?? "default"}>
          {row.item.status.replace(/_/g, " ")}
        </Tag>
      ),
    },
    {
      title: "Issues",
      key: "issues",
      width: 225,
      render: (_, row) => {
        const { red, orange, info, ready } = row.readiness;
        const tags = [
          ...red.map((label) => (
            <Tag key={`red-${label}`} color="red" style={{ margin: 0 }}>
              {label}
            </Tag>
          )),
          ...orange.map((label) => (
            <Tag key={`orange-${label}`} color="orange" style={{ margin: 0 }}>
              {label}
            </Tag>
          )),
          ...info.map((label) => (
            <Tag key={`info-${label}`} color="blue" style={{ margin: 0 }}>
              {label}
            </Tag>
          )),
        ];
        if (ready) {
          tags.unshift(
            <Tag
              key="ready"
              color="green"
              icon={<CheckCircleOutlined />}
              style={{ margin: 0 }}
            >
              Ready
            </Tag>,
          );
        }
        return tags.length ? (
          <Flex wrap gap={4}>
            {tags}
          </Flex>
        ) : (
          <Text type="secondary">—</Text>
        );
      },
    },
  ];

  return (
    <Drawer
      className="assignment-readiness-drawer"
      title={
        <Space wrap>
          <UnorderedListOutlined style={{ color: token.colorPrimary }} />
          <Text strong>Assignment readiness</Text>
          <Tag color={token.colorPrimary} style={{ margin: 0 }}>
            {date.format("DD MMM YYYY")}
          </Tag>
        </Space>
      }
      open={open}
      onClose={onClose}
      width="min(1240px, 96vw)"
      destroyOnClose
      afterOpenChange={(isOpen) => {
        if (isOpen) resetView();
      }}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12, borderRadius: 12 }}
        message="Day-before readiness check"
        description="Review every bus before the dispatch cutoff. Red rows block dispatch; fix crew, provider requests and leave conflicts on the board cards."
      />

      {seal?.sealed && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12, borderRadius: 12 }}
          message={`Board sealed at ${seal.cutoffTime}`}
          description={`New bookings go to the waiting list. Place late bookings on a sealed in-time bus with free seats; crew and vehicle changes stay open until the ${seal?.recallCutoffTime ?? "06:00"} cutoff.`}
        />
      )}

      <Card
        className="assignment-readiness-card"
        size="small"
        style={{ borderRadius: 14, marginBottom: 12 }}
        styles={{ body: { padding: "12px 16px" } }}
      >
        <Flex wrap gap={10} justify="space-between" align="center">
          <Space wrap size={8}>
            <CalendarOutlined style={{ color: token.colorPrimary }} />
            <DatePicker
              value={date}
              onChange={(value) => {
                if (value) setDate(value);
              }}
              allowClear={false}
              format="YYYY-MM-DD"
              disabledDate={(value) =>
                value.startOf("day").isBefore(minDate) ||
                value.startOf("day").isAfter(maxDate)
              }
              style={{ width: 170 }}
            />
            <Button
              size="small"
              onClick={() => setDate(dayjs().add(1, "day").startOf("day"))}
            >
              Tomorrow
            </Button>
            <Button
              size="small"
              onClick={() => setDate(dayjs().startOf("day"))}
            >
              Today
            </Button>
          </Space>
          <Space wrap size={8}>
            {sealTag}
            {seal && (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {seal.timezone}
              </Text>
            )}
          </Space>
        </Flex>
        <Space wrap size={6} style={{ marginTop: 10 }}>
          <Tag style={{ margin: 0 }}>{counts.total} buses</Tag>
          <Tag color="green" style={{ margin: 0 }}>
            {counts.ready} ready
          </Tag>
          <Tag
            color={counts.issues ? "red" : "default"}
            style={{ margin: 0 }}
          >
            {counts.issues} need attention
          </Tag>
          <Tag color="orange" style={{ margin: 0 }}>
            {counts.missing} missing crew
          </Tag>
          <Tag color="volcano" style={{ margin: 0 }}>
            {counts.provider} provider
          </Tag>
          <Tag color="magenta" style={{ margin: 0 }}>
            {counts.leave} leave
          </Tag>
          <Tag color={counts.crew ? "red" : "default"} style={{ margin: 0 }}>
            {counts.crew} crew clash
          </Tag>
          <Tag color="gold" style={{ margin: 0 }}>
            {counts.waiting} waiting
          </Tag>
        </Space>
      </Card>

      <Flex
        className="assignment-readiness-filters"
        wrap
        gap={8}
        justify="space-between"
        align="center"
        style={{ marginBottom: 10 }}
      >
        <Segmented
          size="small"
          value={filter}
          onChange={(value) => setFilter(value as FilterKey)}
          options={FILTER_OPTIONS}
        />
        <Select
          className="assignment-readiness-filter-select"
          size="small"
          value={filter}
          onChange={(value) => setFilter(value as FilterKey)}
          options={FILTER_OPTIONS}
        />
        <Input
          allowClear
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          prefix={<SearchOutlined />}
          placeholder="Search bus, tour, guide, driver, provider"
          style={{ width: 300 }}
        />
      </Flex>

      <div className="assignment-readiness-mobile">
        {shown.length === 0 ? (
          <Empty
            description={
              counts.total === 0
                ? `No buses start on ${date.format("DD MMM YYYY")}`
                : "No bus matches this filter"
            }
          />
        ) : (
          shown.map((row) => {
            const item = row.item;
            const meta = TYPE_META[item.tourType ?? "OTHER"] ?? TYPE_META.OTHER;
            const outsourced = isOutsourced(item);
            const driverOnly = item.executionMode === "COMPANY_DRIVER_ONLY";
            const externalProvider =
              !!item.providerId && item.provider?.isCompany === false;
            const providerStatus = item.providerRequestStatus ?? "NOT_REQUIRED";
            const providerMeta = PROVIDER_STATUS_META[providerStatus];
            const issues = [
              ...row.readiness.red.map((label) => (
                <Tag key={`red-${label}`} color="red" style={{ margin: 0 }}>
                  {label}
                </Tag>
              )),
              ...row.readiness.orange.map((label) => (
                <Tag key={`orange-${label}`} color="orange" style={{ margin: 0 }}>
                  {label}
                </Tag>
              )),
              ...row.readiness.info.map((label) => (
                <Tag key={`info-${label}`} color="blue" style={{ margin: 0 }}>
                  {label}
                </Tag>
              )),
            ];
            if (row.readiness.ready) {
              issues.unshift(
                <Tag key="ready" color="green" icon={<CheckCircleOutlined />} style={{ margin: 0 }}>
                  Ready
                </Tag>,
              );
            }
            const field = (label: string, value: ReactNode) => (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "72px minmax(0, 1fr)",
                  gap: 6,
                  alignItems: "start",
                  padding: "3px 0",
                }}
              >
                <Text type="secondary" style={{ fontSize: 11, lineHeight: "18px" }}>
                  {label}
                </Text>
                <div style={{ minWidth: 0 }}>{value}</div>
              </div>
            );
            return (
              <Card
                className="assignment-readiness-card"
                key={row.key}
                size="small"
                style={{
                  borderRadius: 10,
                  background:
                    row.readiness.red.length > 0
                      ? token.colorErrorBg
                      : row.readiness.orange.length > 0
                        ? token.colorWarningBg
                        : undefined,
                }}
                title={
                  <Space size={6} wrap>
                    <Text strong style={{ fontSize: 13 }}>
                      {item.code}
                    </Text>
                    <Tag color={meta.color} style={{ margin: 0, fontSize: 11 }}>
                      {meta.label}
                    </Tag>
                    <Tag color={STATUS_COLORS[item.status] ?? "default"} style={{ margin: 0, fontSize: 11 }}>
                      {item.status.replace(/_/g, " ")}
                    </Tag>
                  </Space>
                }
              >
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {item.tourName}
                </Text>
                {field(
                  "Departure",
                  <Text style={{ fontSize: 12 }}>{item.departureTime ?? "—"}</Text>,
                )}
                {field(
                  "Pax",
                  <Text style={{ fontSize: 12 }}>{item.totalPax ?? 0}</Text>,
                )}
                {field(
                  "Guide",
                  outsourced ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>Partner</Text>
                  ) : driverOnly ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>Not required</Text>
                  ) : !item.guide?.name ? (
                    <Tag color="red" style={{ margin: 0 }}>Missing</Tag>
                  ) : (
                    <Space size={4} wrap>
                      <Text style={{ fontSize: 12 }}>{item.guide.name}</Text>
                      {guideSourceLabel(item.guide) && (
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {guideSourceLabel(item.guide)}
                        </Text>
                      )}
                      {item.guideDeclinedAt ? (
                        <Tag color="red" style={{ margin: 0, fontSize: 11 }}>Declined</Tag>
                      ) : item.guideConfirmedAt ? (
                        <Tag color="green" style={{ margin: 0, fontSize: 11 }}>Confirmed</Tag>
                      ) : item.guideConfirmationRequestedAt ? (
                        <Tag color="orange" style={{ margin: 0, fontSize: 11 }}>Awaiting</Tag>
                      ) : null}
                    </Space>
                  ),
                )}
                {field(
                  "Provider",
                  <Space size={4} wrap>
                    <Text style={{ fontSize: 12 }}>
                      {providerSourceLabel(item.provider)}
                    </Text>
                    {externalProvider ? (
                      providerMeta && (
                        <Tag color={providerMeta.color} style={{ margin: 0, fontSize: 11 }}>
                          {providerStatus === "NOT_REQUIRED"
                            ? "Provider not chosen at Dispatch"
                            : providerStatus === "ASSIGNED"
                              ? "Confirmed by provider"
                              : "Provider not confirmed"}
                        </Tag>
                      )
                    ) : (
                      <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>Company fleet</Tag>
                    )}
                  </Space>,
                )}
                {field(
                  "Driver",
                  outsourced ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>Partner</Text>
                  ) : !item.driver?.name ? (
                    externalProvider &&
                    (providerStatus === "REQUESTED" || providerStatus === "VIEWED") ? (
                      <Tag color="orange" style={{ margin: 0 }}>Provider not confirmed</Tag>
                    ) : externalProvider && providerStatus === "NOT_REQUIRED" ? (
                      <Tag color="gold" style={{ margin: 0 }}>Provider not chosen at Dispatch</Tag>
                    ) : (
                      <Tag color="red" style={{ margin: 0 }}>Missing</Tag>
                    )
                  ) : (
                    <Space size={4} wrap>
                      <Text style={{ fontSize: 12 }}>{item.driver.name}</Text>
                      {driverSourceLabel(item.driver, item.provider) && (
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {driverSourceLabel(item.driver, item.provider)}
                        </Text>
                      )}
                      {externalProvider && (
                        <Tag color={providerStatus === "ASSIGNED" ? "green" : "orange"} style={{ margin: 0, fontSize: 11 }}>
                          {providerStatus === "ASSIGNED" ? "Confirmed by provider" : "Provider not confirmed"}
                        </Tag>
                      )}
                    </Space>
                  ),
                )}
                {field(
                  "Vehicle",
                  <Text style={{ fontSize: 12 }}>
                    {item.vehicle?.plateNumber ?? "—"}
                    {item.vehicle?.capacity ? ` · ${item.vehicle.capacity} seats` : ""}
                  </Text>,
                )}
                <div style={{ marginTop: 6 }}>
                  <Flex wrap gap={4}>
                    {issues.length ? issues : <Text type="secondary">—</Text>}
                  </Flex>
                </div>
              </Card>
            );
          })
        )}
      </div>

      <Table<ReadinessRow>
        className="assignment-readiness-table"
        size="small"
        rowKey="key"
        columns={columns}
        dataSource={shown}
        pagination={false}
        scroll={{ x: 1160 }}
        locale={{
          emptyText: (
            <Empty
              description={
                counts.total === 0
                  ? `No buses start on ${date.format("DD MMM YYYY")}`
                  : "No bus matches this filter"
              }
            />
          ),
        }}
        onRow={(row) => ({
          style:
            row.readiness.red.length > 0
              ? { background: token.colorErrorBg }
              : row.readiness.orange.length > 0
                ? { background: token.colorWarningBg }
                : undefined,
        })}
      />
    </Drawer>
  );
}
