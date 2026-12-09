"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Avatar, Card, Col, DatePicker, Flex, Row, Segmented, Statistic, Table, Tag, Typography, theme as antdTheme } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";
import {
  CalendarOutlined,
  CarOutlined,
  ClockCircleOutlined,
  DollarOutlined,
  FileTextOutlined,
  LockOutlined,
  LoginOutlined,
  RollbackOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { api } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { currentMonthRange } from "@/lib/date-range";
import { centerColumns, indexColumn } from "@/lib/table";

export default function DashboardPage() {
  const { hasPermission } = useApp();
  const { token } = antdTheme.useToken();
  const [stats, setStats] = useState<any>(null);
  const [widgets, setWidgets] = useState<any>(null);
  const [charts, setCharts] = useState<any>(null);
  const [range, setRange] = useState<"day" | "week" | "month">("week");
  const [revenueRange, setRevenueRange] = useState<
    [Dayjs | null, Dayjs | null] | null
  >(() => currentMonthRange());

  const COLORS = [token.colorPrimary, token.colorInfo, token.colorError, token.colorWarning, token.colorSuccess];

  const tooltipStyle = {
    background: token.colorBgElevated,
    border: `1px solid ${token.colorBorder}`,
    borderRadius: 10,
    boxShadow: token.boxShadowSecondary,
  };

  const revenueTooltip = ({
    active,
    payload,
    label,
  }: {
    active?: boolean;
    payload?: ReadonlyArray<{ value?: unknown }>;
    label?: string | number;
  }) => {
    if (!active || !payload?.length) return null;
    const amount = Number(payload[0]?.value ?? 0);
    return (
      <div style={{ ...tooltipStyle, padding: "8px 12px", minWidth: 140 }}>
        <div style={{ color: token.colorTextSecondary, fontSize: 12 }}>{label}</div>
        <div style={{ color: token.colorSuccess, fontSize: 14, fontWeight: 700 }}>
          {amount.toLocaleString("en-US", { maximumFractionDigits: 0 })} ₫
        </div>
      </div>
    );
  };

  const loadStats = useCallback(
    (value?: [Dayjs | null, Dayjs | null] | null) => {
      const from = value?.[0];
      const to = value?.[1];
      const qs =
        from && to
          ? `?fromDate=${from.format("YYYY-MM-DD")}&toDate=${to.format("YYYY-MM-DD")}`
          : "";
      api.get(`/dashboard/stats${qs}`).then((r) => setStats(r.data));
    },
    [],
  );

  const changeRevenueRange = (
    value: [Dayjs | null, Dayjs | null] | null,
  ) => {
    setRevenueRange(value);
    loadStats(value);
  };

  useEffect(() => {
    if (!hasPermission("dashboard.read")) return;
    loadStats(currentMonthRange());
    api.get("/dashboard/widgets").then((r) => setWidgets(r.data));
  }, [loadStats]);

  useEffect(() => {
    if (!hasPermission("dashboard.read")) return;
    api.get(`/dashboard/charts?range=${range}`).then((r) => setCharts(r.data));
  }, [range]);

  const statusColor: Record<string, string> = {
    PAID: "green",
    PENDING: "orange",
    REFUNDED: "red",
    ASSIGNED: "blue",
    CANCELED: "red",
  };

  const authColumns = centerColumns([
    indexColumn(1, 999),
    {
      title: "Event",
      dataIndex: "eventType",
      key: "eventType",
      render: (v: string) => (
        <Tag color={v.includes("FAILED") ? "red" : v === "LOGIN" ? "green" : "blue"}>{v}</Tag>
      ),
    },
    {
      title: "User",
      key: "user",
      render: (_: any, r: any) => r.user?.email ?? r.user?.name ?? r.userId ?? "—",
    },
    { title: "Time", dataIndex: "createdAt", key: "createdAt", render: (v: string) => new Date(v).toLocaleString() },
  ]);

  const authActivity = useMemo(() => {
    if (!widgets?.recentAuthActivity) return [];
    return widgets.recentAuthActivity.map((l: any) => ({ ...l, key: l.id }));
  }, [widgets]);

  const canRead = hasPermission("dashboard.read");
  const canViewFinance =
    hasPermission("dashboard.finance.read") && stats?.canViewFinance !== false;

  const revenueRangePicker = (
    <DatePicker.RangePicker
      size="small"
      value={revenueRange}
      onChange={changeRevenueRange}
      allowClear
      placeholder={["From", "To"]}
      presets={[
        { label: "Today", value: [dayjs().startOf("day"), dayjs().endOf("day")] },
        {
          label: "Last 7 days",
          value: [dayjs().subtract(6, "day").startOf("day"), dayjs().endOf("day")],
        },
        {
          label: "Last 30 days",
          value: [dayjs().subtract(29, "day").startOf("day"), dayjs().endOf("day")],
        },
        {
          label: "This month",
          value: [dayjs().startOf("month"), dayjs().endOf("month")],
        },
      ]}
    />
  );

  const statGroups: {
    title: string;
    color: string;
    icon: ReactNode;
    extra?: ReactNode;
    items: {
      title: string;
      value: number;
      icon: ReactNode;
      suffix?: string;
      color?: string;
      parts?: { label: string; value: number; color: string }[];
    }[];
  }[] = [
    {
      title: "Booking",
      color: token.colorPrimary,
      icon: <FileTextOutlined />,
      items: [
        { title: "Total Bookings", value: stats?.totalBookings ?? 0, icon: <FileTextOutlined /> },
        { title: "Today", value: stats?.todayBookings ?? 0, icon: <CalendarOutlined /> },
        { title: "Pending Bookings", value: stats?.pendingBookings ?? 0, icon: <FileTextOutlined /> },
        { title: "Dispatched Today", value: stats?.todayDispatched ?? 0, icon: <CarOutlined /> },
        { title: "Assignments", value: stats?.totalAssignments ?? 0, icon: <CarOutlined /> },
      ],
    },
    {
      title: "Users",
      color: token.colorInfo,
      icon: <TeamOutlined />,
      items: [
        {
          title: "Users",
          value: (stats?.localUsers ?? 0) + (stats?.googleUsers ?? 0),
          icon: <UserOutlined />,
          parts: [
            {
              label: "Local account",
              value: stats?.localUsers ?? 0,
              color: token.colorPrimary,
            },
            {
              label: "Google account",
              value: stats?.googleUsers ?? 0,
              color: "#DB4437",
            },
          ],
        },
        {
          title: "Tourists",
          value: stats?.googleTourists ?? 0,
          icon: <TeamOutlined />,
        },
        { title: "Roles", value: stats?.totalRoles ?? 0, icon: <TeamOutlined /> },
        { title: "Permissions", value: stats?.totalPermissions ?? 0, icon: <LockOutlined /> },
      ],
    },
    {
      title: "Tours",
      color: token.colorSuccess,
      icon: <CarOutlined />,
      items: [
        { title: "Tours", value: stats?.totalTours ?? 0, icon: <FileTextOutlined /> },
      ],
    },
    {
      title: "Revenue",
      color: token.colorWarning,
      icon: <DollarOutlined />,
      extra: revenueRangePicker,
      items: [
        {
          title: "Collected (paid)",
          value: stats?.totalRevenue ?? 0,
          icon: <DollarOutlined />,
          suffix: "₫",
        },
        {
          title: "Today",
          value: stats?.revenueToday ?? 0,
          icon: <CalendarOutlined />,
          suffix: "₫",
        },
        {
          title: "Pending collection",
          value: stats?.pendingRevenue ?? 0,
          icon: <ClockCircleOutlined />,
          suffix: "₫",
        },
      ],
    },
    {
      title: "Settlement",
      color: token.colorInfo,
      icon: <RollbackOutlined />,
      extra: revenueRangePicker,
      items: [
        {
          title: "Returned to company",
          value: stats?.settledToCompany ?? 0,
          icon: <RollbackOutlined />,
          suffix: "₫",
          color: token.colorSuccess,
        },
        {
          title: "Returned to guide/driver",
          value: stats?.settledToGuide ?? 0,
          icon: <DollarOutlined />,
          suffix: "₫",
          color: token.colorWarning,
        },
      ],
    },
    {
      title: "Auth / In-Out",
      color: token.colorError,
      icon: <LoginOutlined />,
      items: [
        { title: "Logins Today", value: stats?.todayLogins ?? 0, icon: <UserOutlined /> },
        { title: "Locked Accounts", value: stats?.lockedAccounts ?? 0, icon: <LockOutlined /> },
      ],
    },
  ];

  const visibleStatGroups = canViewFinance
    ? statGroups
    : statGroups.filter(
        (group) => group.title !== "Revenue" && group.title !== "Settlement",
      );

  const bookingsData = charts?.bookingsByBucket ?? [];
  const loginsData = charts?.loginsByBucket ?? [];

  return (
    <div>
      {!canRead && (
        <Typography.Text type="secondary">You have no access to the dashboard.</Typography.Text>
      )}

      {canRead && (
        <>
      <div className="dashboard-stats-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 480px), 1fr))", gap: 16, marginBottom: 16 }}>
        {visibleStatGroups.map((group) => (
          <Card
            key={group.title}
            variant="borderless"
            style={{ height: "100%" }}
            extra={group.extra}
            styles={{ body: { padding: 16 } }}
          >
            <Flex align="center" gap={8} style={{ marginBottom: 12 }}>
              <Avatar
                shape="square"
                size={24}
                icon={group.icon}
                style={{ background: group.color, color: "#fff", borderRadius: 7 }}
              />
              <Typography.Title level={5} style={{ margin: 0 }}>
                {group.title}
              </Typography.Title>
            </Flex>
            <Flex wrap gap={12}>
              {group.items.map((s) => (
                <Flex
                  key={s.title}
                  align="center"
                  gap={10}
                  style={{
                    flex: "1 1 170px",
                    border: `1px solid ${token.colorSplit}`,
                    borderRadius: 12,
                    padding: "14px 16px",
                    background: token.colorFillQuaternary,
                  }}
                >
                  <Avatar
                    shape="square"
                    size={44}
                    icon={s.icon}
                    style={{
                      background: s.color ?? group.color,
                      color: "#fff",
                      borderRadius: 12,
                    }}
                  />
                  <div>
                    <Statistic
                      value={s.value}
                      suffix={s.suffix}
                      styles={{ content: { fontWeight: 700, fontSize: 22 } }}
                    />
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {s.title}
                    </Typography.Text>
                    {s.parts && (
                      <Flex vertical gap={2} style={{ marginTop: 4 }}>
                        {s.parts.map((part) => (
                          <Flex
                            key={part.label}
                            align="center"
                            justify="space-between"
                            gap={8}
                            style={{ minWidth: 130 }}
                          >
                            <Typography.Text
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                color: part.color,
                              }}
                            >
                              <span
                                style={{
                                  display: "inline-block",
                                  width: 8,
                                  height: 8,
                                  borderRadius: 4,
                                  background: part.color,
                                  marginRight: 5,
                                }}
                              />
                              {part.label}
                            </Typography.Text>
                            <Typography.Text
                              style={{
                                fontSize: 12,
                                fontWeight: 700,
                                color: part.color,
                              }}
                            >
                              {part.value}
                            </Typography.Text>
                          </Flex>
                        ))}
                      </Flex>
                    )}
                  </div>
                </Flex>
              ))}
            </Flex>
          </Card>
        ))}
      </div>

      <Card title="Activity" variant="borderless" style={{ marginTop: 16 }}>
        <Flex align="flex-end" justify="flex-end" wrap gap={16} style={{ marginBottom: 16 }}>
          <Segmented
            value={range}
            onChange={(v) => setRange(v as any)}
            options={[
              { label: "Day", value: "day" },
              { label: "Week", value: "week" },
              { label: "Month", value: "month" },
            ]}
          />
        </Flex>
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={10}>
            <Row gutter={[16, 16]}>
              <Col xs={24} sm={12} lg={12}>
                <Typography.Text strong>Payment Status</Typography.Text>
                <ResponsiveContainer width="100%" height={220}>
                  <PieChart>
                    <Pie data={charts?.paymentStatusDistribution ?? []} dataKey="value" nameKey="status" innerRadius={40} outerRadius={80} paddingAngle={3}>
                      {(charts?.paymentStatusDistribution ?? []).map((_: any, i: number) => (
                        <Cell key={i} fill={COLORS[i % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: token.colorText }} itemStyle={{ color: token.colorText }} />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </Col>
              <Col xs={24} sm={12} lg={12}>
                <Typography.Text strong>Booking Status</Typography.Text>
                <ResponsiveContainer width="100%" height={220}>
                  <PieChart>
                    <Pie data={charts?.bookingStatusDistribution ?? []} dataKey="value" nameKey="status" innerRadius={40} outerRadius={80} paddingAngle={3}>
                      {(charts?.bookingStatusDistribution ?? []).map((_: any, i: number) => (
                        <Cell key={i} fill={COLORS[(i + 1) % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: token.colorText }} itemStyle={{ color: token.colorText }} />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </Col>
            </Row>
          </Col>
        </Row>
        <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
          <Col xs={24} lg={12}>
            <Typography.Text strong>Bookings</Typography.Text>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={bookingsData}>
                <XAxis dataKey="label" stroke={token.colorTextSecondary} tick={{ fill: token.colorTextSecondary }} />
                <YAxis stroke={token.colorTextSecondary} tick={{ fill: token.colorTextSecondary }} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: token.colorText }} itemStyle={{ color: token.colorText }} />
                <Line type="monotone" dataKey="count" name="Bookings" stroke={token.colorPrimary} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </Col>
          <Col xs={24} lg={12}>
            <Typography.Text strong>Logins</Typography.Text>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={loginsData}>
                <XAxis dataKey="label" stroke={token.colorTextSecondary} tick={{ fill: token.colorTextSecondary }} />
                <YAxis stroke={token.colorTextSecondary} tick={{ fill: token.colorTextSecondary }} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: token.colorText }} itemStyle={{ color: token.colorText }} />
                <Line type="monotone" dataKey="count" name="Logins" stroke={token.colorError} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </Col>
        </Row>
        {canViewFinance && (
          <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
            <Col xs={24}>
              <Typography.Text strong>Revenue collected</Typography.Text>
              <Typography.Text type="secondary" style={{ display: "block", marginBottom: 4, fontSize: 12 }}>
                Hover the chart for exact revenue by date.
              </Typography.Text>
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={charts?.revenueByBucket ?? []} margin={{ top: 8, right: 24, bottom: 8, left: 16 }}>
                  <XAxis
                    dataKey="label"
                    stroke={token.colorTextSecondary}
                    tick={{ fill: token.colorTextSecondary, fontSize: 11 }}
                    tickMargin={8}
                    interval={0}
                    height={40}
                    padding={{ left: 16, right: 16 }}
                  />
                  <YAxis stroke={token.colorTextSecondary} tick={{ fill: token.colorTextSecondary }} axisLine={false} />
                  <Tooltip
                    content={revenueTooltip}
                    cursor={{ stroke: token.colorTextSecondary, strokeDasharray: "3 3" }}
                  />
                  <Line
                    type="monotone"
                    dataKey="amount"
                    name="Revenue"
                    stroke={token.colorSuccess}
                    strokeWidth={2}
                    dot={{ r: 2 }}
                    activeDot={{ r: 5 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </Col>
          </Row>
        )}
      </Card>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24} lg={12}>
          <Card title="Auth History" variant="borderless">
            <Table
              rowKey="key"
              columns={authColumns}
              dataSource={authActivity}
              pagination={false}
              size="small"
              sticky
              scroll={{ x: "max-content" }}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title="Recent Actions" variant="borderless">
            <Table
              rowKey="id"
              dataSource={(widgets?.recentActions ?? []).map((l: any) => ({ ...l, key: l.id }))}
              pagination={false}
              size="small"
              sticky
              scroll={{ x: "max-content" }}
              columns={centerColumns([
                indexColumn(1, 999),
                {
                  title: "Action",
                  dataIndex: "action",
                  key: "action",
                  render: (v: string) => <Tag>{v}</Tag>,
                },
                {
                  title: "User",
                  key: "user",
                  render: (_: any, r: any) => r.user?.email ?? r.changedBy ?? "—",
                },
                { title: "Time", dataIndex: "createdAt", key: "createdAt", render: (v: string) => new Date(v).toLocaleString() },
              ])}
            />
          </Card>
        </Col>
      </Row>

      <Card title="Activity by Action (7 days)" variant="borderless" style={{ marginTop: 16 }}>
        <Row>
          <Col xs={24} lg={14}>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={charts?.activityByAction ?? []}>
                <XAxis dataKey="action" stroke={token.colorTextSecondary} tick={{ fill: token.colorTextSecondary }} />
                <YAxis stroke={token.colorTextSecondary} tick={{ fill: token.colorTextSecondary }} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: token.colorText }} itemStyle={{ color: token.colorText }} />
                <Bar dataKey="count" name="Count" fill={token.colorInfo} radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Col>
        </Row>
      </Card>

      <Card title="Recent Bookings" variant="borderless" style={{ marginTop: 16 }}>
        <Table
          rowKey="id"
          dataSource={widgets?.recentBookings ?? []}
          pagination={false}
          size="small"
          sticky
          scroll={{ x: "max-content" }}
          columns={centerColumns([
            indexColumn(1, 999),
            { title: "Booking Ref", dataIndex: "bookingRef", key: "bookingRef" },
            { title: "Customer", dataIndex: "customerName", key: "customerName" },
            { title: "Tour", dataIndex: ["tour", "name"], key: "tour", render: (v: any) => v ?? "—" },
            {
              title: "Status",
              dataIndex: "status",
              key: "status",
              render: (v: string) => <Tag color={statusColor[v] ?? "default"}>{v}</Tag>,
            },
            { title: "Total Pax", dataIndex: "totalPax", key: "totalPax" },
          ])}
        />
      </Card>
      </>
      )}
    </div>
  );
}
