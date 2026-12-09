"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  DatePicker,
  Divider,
  Flex,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  theme as antdTheme,
} from "antd";
import { message } from "@/lib/antd-message";
import {
  BellOutlined,
  CheckOutlined,
  SearchOutlined,
  SendOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import { useRouter } from "next/navigation";
import { api, getErrorMessage } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { currentMonthRange, type DateRange } from "@/lib/date-range";
import { useSocket } from "@/lib/use-socket";

interface RoleGroup {
  key: string;
  label: string;
  count: number;
}

interface TargetUser {
  id: string;
  name: string | null;
  email: string;
  role: string;
}

interface NotificationLogRecipient {
  id: string;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  read: boolean;
}

interface NotificationLogRow {
  id: string;
  createdAt: string;
  type: string;
  title: string;
  body: string;
  sender?: { id: string; name?: string | null; email?: string | null; role?: string | null } | null;
  recipients: NotificationLogRecipient[];
  recipientCount: number;
  toRoleTypes: string[];
}

interface MyNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
  data?: Record<string, unknown> | null;
  sender?: { id: string; name?: string | null; email?: string | null } | null;
}

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Admin",
  OFFICE: "Office",
  TOUR_GUIDE: "Tour Guide",
  DRIVER: "Driver",
  TRANSPORT_PROVIDER: "Transport Provider",
  TOURIST: "Tourist",
  HOTEL: "Hotel",
  ACCOUNTING: "Accounting",
};

const TYPE_COLORS: Record<string, string> = {
  ASSIGNED: "blue",
  TRANSFERRED: "orange",
  CANCELED: "red",
  REPORT_VERIFIED: "green",
  REPORT_REJECTED: "red",
  LEAVE_REQUESTED: "volcano",
  LEAVE_APPROVED: "green",
  LEAVE_REJECTED: "red",
  GENERAL: "default",
};

function internalUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  return value;
}

export default function NotificationsPage() {
  const { token } = antdTheme.useToken();
  const router = useRouter();
  const { on } = useSocket();
  const { hasPermission } = useApp();
  const canSend = hasPermission("notification.send");

  const [myNotifications, setMyNotifications] = useState<MyNotification[]>([]);
  const [myLoading, setMyLoading] = useState(false);
  const [mySearch, setMySearch] = useState("");
  const [myReadFilter, setMyReadFilter] = useState<"all" | "unread" | "read">("all");
  const [myTypeFilter, setMyTypeFilter] = useState<string | undefined>(undefined);
  const [myDateRange, setMyDateRange] = useState<DateRange | null>(currentMonthRange());
  const [myPage, setMyPage] = useState(1);
  const [myPageSize, setMyPageSize] = useState(10);

  const [roles, setRoles] = useState<RoleGroup[]>([]);
  const [users, setUsers] = useState<TargetUser[]>([]);
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [searching, setSearching] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [log, setLog] = useState<NotificationLogRow[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [logPage, setLogPage] = useState(1);
  const [logPageSize, setLogPageSize] = useState(15);
  const [logTotal, setLogTotal] = useState(0);
  const [senderRole, setSenderRole] = useState<string | undefined>();
  const [recipientRole, setRecipientRole] = useState<string | undefined>();
  const [logSearch, setLogSearch] = useState("");

  const loadMine = useCallback(async () => {
    setMyLoading(true);
    try {
      const r = await api.get("/notifications");
      setMyNotifications(r.data ?? []);
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to load notifications"));
    } finally {
      setMyLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      setMyLoading(true);
      try {
        const r = await api.get("/notifications");
        if (alive) setMyNotifications(r.data ?? []);
      } catch (e) {
        if (alive) message.error(getErrorMessage(e, "Failed to load notifications"));
      } finally {
        if (alive) setMyLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const off = on("notification", () => {
      loadMine();
    });
    return off;
  }, [on, loadMine]);

  const markRead = async (id: string) => {
    try {
      await api.put(`/notifications/${id}/read`);
      setMyNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    } catch {}
  };

  const markAllRead = async () => {
    try {
      await api.put("/notifications/read-all");
      setMyNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    } catch {}
  };

  const openNotification = (n: MyNotification) => {
    if (!n.read) void markRead(n.id);
    const url = internalUrl(n.data?.url);
    if (url) router.push(url);
  };

  const loadTargets = useCallback(async () => {
    try {
      const r = await api.get("/notifications/targets");
      setRoles(r.data?.roleGroups ?? []);
      setUsers(r.data?.users ?? []);
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to load recipients"));
    }
  }, []);

  const loadLog = useCallback(async (page = 1, pageSize = logPageSize) => {
    try {
      setLogLoading(true);
      const r = await api.get("/notifications/log", {
        params: {
          page,
          limit: pageSize,
          ...(senderRole ? { senderRole } : {}),
          ...(recipientRole ? { recipientRole } : {}),
          ...(logSearch.trim() ? { search: logSearch.trim() } : {}),
        },
      });
      setLog(r.data?.items ?? []);
      setLogTotal(r.data?.total ?? 0);
      setLogPage(r.data?.page ?? page);
      setLogPageSize(r.data?.limit ?? pageSize);
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to load notification log"));
    } finally {
      setLogLoading(false);
    }
  }, [logPageSize, logSearch, recipientRole, senderRole]);

  useEffect(() => {
    if (!canSend) return;
    let alive = true;
    (async () => {
      try {
        const r = await api.get("/notifications/targets");
        if (alive) {
          setRoles(r.data?.roleGroups ?? []);
          setUsers(r.data?.users ?? []);
        }
      } catch (e) {
        if (alive) message.error(getErrorMessage(e, "Failed to load recipients"));
      }
    })();
    return () => { alive = false; };
  }, [canSend]);

  useEffect(() => {
    if (!canSend) return;
    let alive = true;
    (async () => {
      try {
        setLogLoading(true);
        const r = await api.get("/notifications/log", {
          params: {
            page: 1,
            limit: logPageSize,
            ...(senderRole ? { senderRole } : {}),
            ...(recipientRole ? { recipientRole } : {}),
            ...(logSearch.trim() ? { search: logSearch.trim() } : {}),
          },
        });
        if (alive) {
          setLog(r.data?.items ?? []);
          setLogTotal(r.data?.total ?? 0);
          setLogPage(r.data?.page ?? 1);
          setLogPageSize(r.data?.limit ?? logPageSize);
        }
      } catch (e) {
        if (alive) message.error(getErrorMessage(e, "Failed to load notification log"));
      } finally {
        if (alive) setLogLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [canSend, logPageSize, logSearch, recipientRole, senderRole]);

  const searchUsers = async (q?: string) => {
    try {
      setSearching(true);
      const r = await api.get("/notifications/targets", {
        params: q ? { search: q } : undefined,
      });
      setUsers(r.data?.users ?? []);
    } catch (e) {
      message.error(getErrorMessage(e));
    } finally {
      setSearching(false);
    }
  };

  const selectedRolePicks = roles.filter((r) => selectedRoles.includes(r.key));
  const selectedUserPicks = users.filter((u) => selectedUsers.includes(u.id));

  const recipientCount = useMemo(() => {
    const rolesCount = selectedRolePicks.reduce((s, r) => s + r.count, 0);
    return rolesCount + selectedUsers.length;
  }, [selectedRolePicks, selectedUsers.length]);

  const ready = title.trim().length > 0 && body.trim().length > 0 && recipientCount > 0;

  const send = async () => {
    if (!ready) {
      message.warning("Fill in title, message and pick at least one recipient");
      return;
    }
    try {
      setSending(true);
      const r = await api.post("/notifications/send", {
        title: title.trim(),
        body: body.trim(),
        roleTypes: selectedRoles,
        userIds: selectedUsers,
      });
      message.success(`Sent to ${r.data.sent} recipient(s)`);
      setTitle("");
      setBody("");
      setSelectedRoles([]);
      setSelectedUsers([]);
      setSendOpen(false);
      loadLog(1);
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to send"));
    } finally {
      setSending(false);
    }
  };

  const roleOptions = Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }));
  const unreadCount = myNotifications.filter((n) => !n.read).length;
  const notificationTypes = useMemo(
    () => Array.from(new Set(myNotifications.map((n) => n.type))).sort(),
    [myNotifications],
  );
  const filteredMyNotifications = useMemo(() => {
    const q = mySearch.trim().toLowerCase();
    const [from, to] = myDateRange ?? [null, null];
    return myNotifications.filter((n) => {
      if (from && dayjs(n.createdAt).isBefore(from.startOf("day"))) return false;
      if (to && dayjs(n.createdAt).isAfter(to.endOf("day"))) return false;
      if (myReadFilter === "unread" && n.read) return false;
      if (myReadFilter === "read" && !n.read) return false;
      if (myTypeFilter && n.type !== myTypeFilter) return false;
      if (!q) return true;
      const haystack = [n.title, n.body, n.type, n.sender?.name, n.sender?.email, n.data?.url]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [myNotifications, myReadFilter, mySearch, myTypeFilter, myDateRange]);

  const myColumns = [
    {
      title: "#",
      key: "index",
      width: 64,
      align: "center" as const,
      render: (_: unknown, __: MyNotification, index: number) => (myPage - 1) * myPageSize + index + 1,
    },
    {
      title: "Notification",
      key: "notification",
      render: (_: unknown, n: MyNotification) => (
        <Flex vertical gap={2}>
          <Flex gap={8} align="center" wrap>
            {!n.read && <Badge status="processing" />}
            <Typography.Text strong={!n.read} style={{ fontSize: 13 }}>{n.title}</Typography.Text>
            <Tag color={TYPE_COLORS[n.type] ?? "default"} style={{ fontSize: 10, margin: 0 }}>{n.type}</Tag>
            {n.data?.url ? <Tag color="blue" style={{ fontSize: 10, margin: 0 }}>Link</Tag> : null}
          </Flex>
          <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "pre-wrap" }}>{n.body}</Typography.Text>
        </Flex>
      ),
    },
    {
      title: "Sender",
      key: "sender",
      width: 200,
      render: (_: unknown, n: MyNotification) => n.sender?.name || n.sender?.email || "System",
    },
    {
      title: "Date",
      dataIndex: "createdAt",
      key: "createdAt",
      width: 170,
      render: (v: string) => dayjs(v).format("YYYY-MM-DD HH:mm"),
    },
    {
      title: "Status",
      key: "status",
      width: 100,
      render: (_: unknown, n: MyNotification) => <Tag color={n.read ? "default" : "gold"}>{n.read ? "Read" : "Unread"}</Tag>,
    },
    {
      title: "Action",
      key: "action",
      width: 160,
      render: (_: unknown, n: MyNotification) => (
        <Space size={0}>
          {n.data?.url ? <Button size="small" type="link" onClick={(e) => { e.stopPropagation(); openNotification(n); }}>Open</Button> : null}
          {!n.read ? <Button size="small" type="link" onClick={(e) => { e.stopPropagation(); markRead(n.id); }}>Mark read</Button> : null}
        </Space>
      ),
    },
  ];

  const logColumns = [
    {
      title: "#",
      key: "index",
      width: 64,
      align: "center" as const,
      render: (_: unknown, __: NotificationLogRow, i: number) => (logPage - 1) * logPageSize + i + 1,
    },
    {
      title: "Sent at",
      dataIndex: "createdAt",
      width: 170,
      render: (v: string) => new Date(v).toLocaleString(),
    },
    {
      title: "From",
      key: "sender",
      width: 190,
      render: (_: unknown, row: NotificationLogRow) => {
        const s = row.sender;
        return (
          <Flex vertical gap={0}>
            <Typography.Text strong style={{ fontSize: 12 }}>{s?.name || s?.email || "System"}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>{ROLE_LABELS[s?.role ?? ""] ?? s?.role ?? "—"}</Typography.Text>
          </Flex>
        );
      },
    },
    {
      title: "To",
      key: "recipients",
      width: 260,
      render: (_: unknown, row: NotificationLogRow) => (
        <Space size={[4, 4]} wrap>
          {row.toRoleTypes.map((r) => <Tag key={r} color="blue">{ROLE_LABELS[r] ?? r}</Tag>)}
          {row.recipients.slice(0, 3).map((r) => (
            <Tag key={r.id}>{r.name || r.email} · {ROLE_LABELS[r.role ?? ""] ?? r.role}</Tag>
          ))}
          {row.recipients.length > 3 && <Tag>+{row.recipients.length - 3} more</Tag>}
        </Space>
      ),
    },
    {
      title: "Title / Message",
      key: "content",
      render: (_: unknown, row: NotificationLogRow) => (
        <Flex vertical gap={2}>
          <Typography.Text strong>{row.title}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "pre-wrap" }}>{row.body}</Typography.Text>
        </Flex>
      ),
    },
    {
      title: "Recipients",
      dataIndex: "recipientCount",
      width: 100,
      align: "center" as const,
    },
  ];

  return (
    <div style={{ padding: 4 }}>
      {canSend && (
        <Modal
          title="Send Notification"
          open={sendOpen}
          onCancel={() => setSendOpen(false)}
          onOk={send}
          okText={`Send${recipientCount > 0 ? ` to ${recipientCount}` : ""}`}
          confirmLoading={sending}
          okButtonProps={{ disabled: !ready }}
          width={760}
          destroyOnHidden
        >
          <Alert
            type="info"
            showIcon
            title="Send a message to a whole role group (all active users of that role) and/or to individual users. Recipients get it immediately in their Notification bell and a live popup."
            style={{ marginBottom: 16, fontSize: 12 }}
          />
          <Flex vertical gap={16}>
            <Flex vertical gap={6}>
              <Typography.Text strong>Title</Typography.Text>
              <Input placeholder="e.g. New route schedule announced" maxLength={120} showCount value={title} onChange={(e) => setTitle(e.target.value)} />
            </Flex>
            <Flex vertical gap={6}>
              <Typography.Text strong>Message</Typography.Text>
              <Input.TextArea placeholder="Write the message content…" rows={4} maxLength={2000} showCount value={body} onChange={(e) => setBody(e.target.value)} />
            </Flex>
            <Flex gap={16} wrap>
              <Flex vertical gap={6} style={{ flex: 1, minWidth: 260 }}>
                <Typography.Text strong><TeamOutlined /> Group (by role)</Typography.Text>
                <Select
                  mode="multiple"
                  allowClear
                  placeholder="Select one or more roles"
                  value={selectedRoles}
                  onChange={setSelectedRoles}
                  optionFilterProp="label"
                  options={roles.map((r) => ({ value: r.key, label: `${r.label} (${r.count})` }))}
                />
              </Flex>
              <Flex vertical gap={6} style={{ flex: 1, minWidth: 260 }}>
                <Typography.Text strong><UserOutlined /> Individual users (searchable)</Typography.Text>
                <Select
                  mode="multiple"
                  allowClear
                  showSearch
                  placeholder="Search by name or email"
                  filterOption={false}
                  loading={searching}
                  value={selectedUsers}
                  onChange={setSelectedUsers}
                  onSearch={(q) => searchUsers(q || undefined)}
                  onFocus={() => searchUsers()}
                  options={users.map((u) => ({ value: u.id, label: `${u.name ?? u.email} · ${u.email}` }))}
                />
              </Flex>
            </Flex>
            {selectedRolePicks.length + selectedUserPicks.length > 0 && (
              <>
                <Divider style={{ margin: "4px 0" }} />
                <Flex vertical gap={8}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    Recipient preview — will be sent to <Typography.Text strong>{recipientCount}</Typography.Text> recipient(s):
                  </Typography.Text>
                  <Space size={[8, 8]} wrap>
                    {selectedRolePicks.map((r) => (
                      <Tag key={r.key} color="blue">Group · {r.label} ({r.count})</Tag>
                    ))}
                    {selectedUserPicks.map((u) => (
                      <Tag key={u.id} color="cyan" closable onClose={() => setSelectedUsers((prev) => prev.filter((id) => id !== u.id))}>
                        {u.name ?? u.email}
                      </Tag>
                    ))}
                  </Space>
                </Flex>
              </>
            )}
          </Flex>
        </Modal>
      )}

      <Card
        style={{ borderRadius: 14, marginBottom: 16 }}
        styles={{ body: { padding: "16px 20px" } }}
        title={
          <Flex align="center" gap={8}>
            <BellOutlined />
            <span>My Notifications</span>
            {unreadCount > 0 && <Badge count={unreadCount} size="small" />}
          </Flex>
        }
        extra={
          <Space wrap>
            {unreadCount > 0 && (
              <Button size="small" type="link" icon={<CheckOutlined />} onClick={markAllRead}>
                Mark all read
              </Button>
            )}
          </Space>
        }
      >
        <Flex gap={8} wrap style={{ marginBottom: 12 }}>
          <Input
            allowClear
            placeholder="Search title, body, sender"
            prefix={<SearchOutlined />}
            value={mySearch}
            onChange={(e) => { setMySearch(e.target.value); setMyPage(1); }}
            style={{ width: 260 }}
          />
          <DatePicker.RangePicker
            value={myDateRange}
            onChange={(v) => { setMyDateRange(v as DateRange | null); setMyPage(1); }}
            style={{ width: 260 }}
          />
          <Select
            value={myReadFilter}
            onChange={(v) => { setMyReadFilter(v); setMyPage(1); }}
            style={{ width: 150 }}
            options={[
              { value: "all", label: "All statuses" },
              { value: "unread", label: "Unread" },
              { value: "read", label: "Read" },
            ]}
          />
          <Select
            allowClear
            placeholder="Type"
            value={myTypeFilter}
            onChange={(v) => { setMyTypeFilter(v); setMyPage(1); }}
            style={{ width: 180 }}
            options={notificationTypes.map((t) => ({ value: t, label: t }))}
          />
        </Flex>
        <Table<MyNotification>
          rowKey="id"
          size="small"
          loading={myLoading}
          columns={myColumns}
          dataSource={filteredMyNotifications}
          scroll={{ x: 980 }}
          locale={{ emptyText: "No notifications" }}
          pagination={{
            current: myPage,
            pageSize: myPageSize,
            total: filteredMyNotifications.length,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50, 100],
            showTotal: (total, range) => `${range[0]}-${range[1]} of ${total}`,
            onChange: (p, ps) => { setMyPage(p); setMyPageSize(ps); },
          }}
          onRow={(n) => ({
            onClick: () => openNotification(n),
            style: { cursor: "pointer", background: n.read ? undefined : token.colorPrimaryBg },
          })}
        />
      </Card>

      {canSend && (
        <Card
          style={{ borderRadius: 14 }}
          styles={{ body: { padding: "16px 20px" } }}
          title="Notification Log"
          extra={
            <Button type="primary" icon={<SendOutlined />} onClick={() => setSendOpen(true)}>
              Send notification
            </Button>
          }
        >
          <Flex gap={8} wrap style={{ marginBottom: 12 }}>
            <Select allowClear placeholder="Sender role" value={senderRole} onChange={(v) => { setSenderRole(v); setLogPage(1); }} options={roleOptions} style={{ width: 180 }} />
            <Select allowClear placeholder="Recipient role" value={recipientRole} onChange={(v) => { setRecipientRole(v); setLogPage(1); }} options={roleOptions} style={{ width: 180 }} />
            <Input
              allowClear
              placeholder="Search title/body"
              prefix={<SearchOutlined />}
              value={logSearch}
              onChange={(e) => setLogSearch(e.target.value)}
              onPressEnter={() => loadLog(1)}
              style={{ width: 240 }}
            />
            <Button onClick={() => loadLog(1)}>Filter</Button>
          </Flex>
          <Table
            rowKey="id"
            size="small"
            loading={logLoading}
            columns={logColumns}
            dataSource={log}
            scroll={{ x: 900 }}
            pagination={{
              current: logPage,
              pageSize: logPageSize,
              total: logTotal,
              showSizeChanger: true,
              onChange: (p, ps) => loadLog(p, ps),
            }}
          />
        </Card>
      )}
    </div>
  );
}
