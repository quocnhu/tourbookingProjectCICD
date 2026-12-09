"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Card,
  DatePicker,
  Flex,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { CarOutlined, ClockCircleOutlined } from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import { message } from "@/lib/antd-message";
import { api, getErrorMessage } from "@/lib/api";
import { currentMonthRange } from "@/lib/date-range";
import { useSocket } from "@/lib/use-socket";

const { Text } = Typography;

type RequestStatus =
  | "NOT_REQUIRED"
  | "REQUESTED"
  | "VIEWED"
  | "ASSIGNED"
  | "DECLINED"
  | "EXPIRED"
  | "CANCELLED";

interface TransportRequest {
  id: string;
  code?: string | null;
  tourName?: string | null;
  tourCode?: string | null;
  totalPax?: number | null;
  startDate: string;
  endDate: string;
  status: string;
  provider?: { id: string; name: string; isCompany?: boolean } | null;
  driver?: { id: string; name?: string | null } | null;
  vehicle?: { id: string; plateNumber?: string | null; capacity?: number | null } | null;
  pickups?: Array<{ pickup?: string | null; customerName?: string | null }>;
  providerRequestStatus: RequestStatus;
  providerRequestedAt?: string | null;
  providerDeadline?: string | null;
  providerRequestNote?: string | null;
  providerResponseNote?: string | null;
  providerDeclineReason?: string | null;
}

const STATUS_COLOR: Record<RequestStatus, string> = {
  NOT_REQUIRED: "default",
  REQUESTED: "orange",
  VIEWED: "gold",
  ASSIGNED: "green",
  DECLINED: "red",
  EXPIRED: "volcano",
  CANCELLED: "default",
};

const STATUS_LABEL: Record<RequestStatus, string> = {
  NOT_REQUIRED: "Not requested",
  REQUESTED: "Requested",
  VIEWED: "Viewed",
  ASSIGNED: "Assigned",
  DECLINED: "Declined",
  EXPIRED: "Expired",
  CANCELLED: "Cancelled",
};

export default function AdminTransportRequests() {
  const { on } = useSocket();
  const [rows, setRows] = useState<TransportRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<RequestStatus | undefined>();
  const [search, setSearch] = useState("");
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(() =>
    currentMonthRange(),
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      if (statusFilter) params.status = statusFilter;
      if (search.trim()) params.search = search.trim();
      if (range?.[0]) params.from = range[0].format("YYYY-MM-DD");
      if (range?.[1]) params.to = range[1].format("YYYY-MM-DD");
      const { data } = await api.get("/transport-requests", { params });
      setRows(data ?? []);
    } catch (error) {
      message.error(getErrorMessage(error, "Could not load transport requests"));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, range]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useEffect(() => {
    const off = on("transport:refresh", () => load());
    return () => off();
  }, [on, load]);

  const columns: ColumnsType<TransportRequest> = [
    {
      title: "Tour",
      key: "tour",
      render: (_, row) => (
        <Flex vertical>
          <Text strong>{row.tourName ?? row.code ?? "—"}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {row.tourCode ? `${row.tourCode} · ` : ""}
            {dayjs(row.startDate).format("DD MMM YYYY")} · {row.totalPax ?? 0} pax
          </Text>
        </Flex>
      ),
    },
    {
      title: "Provider",
      key: "provider",
      render: (_, row) =>
        row.provider ? (
          <Flex vertical>
            <Text>{row.provider.name}</Text>
            {row.provider.isCompany === false && (
              <Tag color="purple" style={{ alignSelf: "flex-start", marginTop: 2 }}>
                Third-party
              </Tag>
            )}
          </Flex>
        ) : (
          <Text type="secondary">Not selected</Text>
        ),
    },
    {
      title: "Status",
      dataIndex: "providerRequestStatus",
      width: 130,
      render: (status: RequestStatus) => (
        <Tag color={STATUS_COLOR[status]}>{STATUS_LABEL[status]}</Tag>
      ),
    },
    {
      title: "Driver & vehicle",
      key: "crew",
      render: (_, row) => (
        <Flex vertical>
          <Text>{row.driver?.name ?? "—"}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {row.vehicle
              ? `${row.vehicle.plateNumber ?? row.vehicle.id} · ${row.vehicle.capacity ?? 0} seats`
              : "No vehicle"}
          </Text>
        </Flex>
      ),
    },
    {
      title: "Deadline",
      dataIndex: "providerDeadline",
      width: 170,
      render: (value?: string | null) =>
        value ? (
          <Flex vertical>
            <Text>{dayjs(value).format("DD MMM YYYY HH:mm")}</Text>
            {dayjs(value).isBefore(dayjs()) && (
              <Text type="danger" style={{ fontSize: 12 }}>
                Passed
              </Text>
            )}
          </Flex>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      <Card
        title={
          <Space>
            <CarOutlined />
            <span>Transport requests</span>
          </Space>
        }
        extra={null}
      >
        <Flex wrap gap={8} style={{ marginBottom: 12 }}>
          <Input.Search
            allowClear
            placeholder="Search tour, bus, provider or driver"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onSearch={() => load()}
            style={{ width: 280 }}
          />
          <Select
            allowClear
            placeholder="All statuses"
            value={statusFilter}
            onChange={(value) => setStatusFilter(value)}
            style={{ width: 180 }}
            options={Object.entries(STATUS_LABEL).map(([value, label]) => ({
              value,
              label,
            }))}
          />
          <DatePicker.RangePicker
            value={range}
            onChange={(value) => setRange(value as [Dayjs | null, Dayjs | null] | null)}
          />
          <Button type="primary" icon={<ClockCircleOutlined />} onClick={load}>
            Apply
          </Button>
        </Flex>
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1000 }}
          pagination={{ pageSize: 12, showSizeChanger: true }}
        />
      </Card>

    </Flex>
  );
}
