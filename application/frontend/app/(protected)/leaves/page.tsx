"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Card,
  Checkbox,
  DatePicker,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import { message } from "@/lib/antd-message";
import {
  BarChartOutlined,
  CheckOutlined,
  CloseOutlined,
  LockOutlined,
  PlusOutlined,
  TableOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { api, getErrorMessage } from "@/lib/api";
import { currentAndNextMonthRange, currentMonthRange } from "@/lib/date-range";
import { useApp } from "@/lib/app-context";
import { indexColumn, PAGE_SIZE_OPTIONS } from "@/lib/table";
import LeaveSummaryCards from "@/components/leave-summary";
import EmployeeTimesheetDrawer from "@/components/employee-timesheet-drawer";
import GuideHoldsDrawer from "@/components/guide-holds-drawer";
import {
  formatLeaveDayCount,
  isLeaveDateDisabled,
  leaveDayCount,
  leaveTimingHint,
} from "@/lib/leave";
import { useDispatchPolicy } from "@/lib/use-dispatch-policy";
import { useSocket } from "@/lib/use-socket";
import dayjs, { Dayjs } from "dayjs";

const { RangePicker } = DatePicker;

const ROLE_LABEL: Record<string, string> = {
  ADMIN: "Admin",
  OFFICE: "Office",
  TOUR_GUIDE: "Tour Guide",
  DRIVER: "Driver",
  TRANSPORT_PROVIDER: "Transport Provider",
  TOURIST: "Tourist",
};

const ROLE_COLOR: Record<string, string> = {
  ADMIN: "red",
  OFFICE: "geekblue",
  TOUR_GUIDE: "green",
  DRIVER: "cyan",
  TRANSPORT_PROVIDER: "purple",
  TOURIST: "default",
};

const STATUS_TEXT: Record<string, string> = {
  PENDING: "Pending",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};
const STATUS_COLOR: Record<string, string> = {
  PENDING: "orange",
  APPROVED: "green",
  REJECTED: "red",
};

type DateRange = [Dayjs, Dayjs] | undefined;

function TextFilter({
  value,
  onOk,
  onReset,
}: {
  value?: string;
  onOk: (v: string | undefined) => void;
  onReset: () => void;
}) {
  const [v, setV] = useState(value ?? "");
  return (
    <div style={{ padding: 8 }}>
      <Input
        size="small"
        allowClear
        placeholder="Filter…"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onPressEnter={() => onOk(v || undefined)}
      />
      <Flex gap={6} style={{ marginTop: 8 }}>
        <Button size="small" onClick={onReset}>
          Reset
        </Button>
        <Button size="small" type="primary" onClick={() => onOk(v || undefined)}>
          OK
        </Button>
      </Flex>
    </div>
  );
}

function DateFilter({
  value,
  onOk,
  onReset,
}: {
  value?: DateRange;
  onOk: (v: DateRange) => void;
  onReset: () => void;
}) {
  const [v, setV] = useState<DateRange>(value);
  return (
    <div style={{ padding: 8 }}>
      <RangePicker
        size="small"
        value={v}
        onChange={(range) =>
          setV(
            range && range[0] && range[1] ? [range[0], range[1]] : undefined,
          )
        }
      />
      <Flex gap={6} style={{ marginTop: 8 }}>
        <Button size="small" onClick={onReset}>
          Reset
        </Button>
        <Button size="small" type="primary" onClick={() => onOk(v)}>
          OK
        </Button>
      </Flex>
    </div>
  );
}

const textColumn = (
  value: string | undefined,
  setValue: (v: string | undefined) => void,
) => ({
  filteredValue: value ? [value] : null,
  filterDropdown: ({ clearFilters, close }: any) => (
    <TextFilter
      value={value}
      onOk={(v) => {
        setValue(v);
        close();
      }}
      onReset={() => {
        clearFilters();
        setValue(undefined);
        close();
      }}
    />
  ),
});

const dateColumn = (
  value: DateRange,
  setValue: (v: DateRange) => void,
) => ({
  filteredValue: value ? ["1"] : null,
  filterDropdown: ({ clearFilters, close }: any) => (
    <DateFilter
      value={value}
      onOk={(v) => {
        setValue(v);
        close();
      }}
      onReset={() => {
        clearFilters();
        setValue(undefined);
        close();
      }}
    />
  ),
});

interface LeaveRow {
  id: string;
  requesterName?: string;
  requesterRole?: string | null;
  startDate: string;
  endDate: string;
  reason?: string | null;
  isEmergency?: boolean;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewedByName?: string | null;
  reviewedByRole?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

export default function LeavesAdminPage() {
  const { user: me } = useApp();
  const isStaff = me?.role === "ADMIN" || me?.role === "OFFICE";

  const [items, setItems] = useState<LeaveRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [summaryKey, setSummaryKey] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0]);
  const [total, setTotal] = useState(0);

  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [staffFilter, setStaffFilter] = useState<string | undefined>();
  const [reasonFilter, setReasonFilter] = useState<string | undefined>();
  const [reviewedByFilter, setReviewedByFilter] = useState<string | undefined>();
  const [datesFilter, setDatesFilter] = useState<DateRange>(() =>
    currentAndNextMonthRange(),
  );
  const [requestedFilter, setRequestedFilter] = useState<DateRange>(() =>
    currentMonthRange(),
  );

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [timesheetOpen, setTimesheetOpen] = useState(false);
  const [guideHoldsOpen, setGuideHoldsOpen] = useState(false);
  const [createForm] = Form.useForm();
  const createEmergency = Form.useWatch("isEmergency", createForm) === true;
  const { autoDispatchCutoffTime } = useDispatchPolicy();
  const { on } = useSocket();
  const [savingCreate, setSavingCreate] = useState(false);
  const [staffOptions, setStaffOptions] = useState<
    { value: string; label: string; group?: string; role?: string }[]
  >([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, any> = {
        page,
        limit: pageSize,
      };
      if (statusFilter) params.status = statusFilter;
      if (staffFilter) params.search = staffFilter;
      if (reasonFilter) params.reason = reasonFilter;
      if (reviewedByFilter) params.reviewedBy = reviewedByFilter;
      if (datesFilter) {
        params.from = datesFilter[0].format("YYYY-MM-DD");
        params.to = datesFilter[1].format("YYYY-MM-DD");
      }
      if (requestedFilter) {
        params.createdFrom = requestedFilter[0].format("YYYY-MM-DD");
        params.createdTo = requestedFilter[1].format("YYYY-MM-DD");
      }

      const r = await api.get("/leaves", { params });
      setItems(r.data?.items ?? r.data ?? []);
      setTotal(r.data?.total ?? r.data?.items?.length ?? r.data?.length ?? 0);
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to load day-off requests"));
    } finally {
      setLoading(false);
    }
  }, [
    page,
    pageSize,
    statusFilter,
    staffFilter,
    reasonFilter,
    reviewedByFilter,
    datesFilter,
    requestedFilter,
  ]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const leaveNotificationTypes = new Set([
      "LEAVE_REQUESTED",
      "LEAVE_APPROVED",
      "LEAVE_REJECTED",
    ]);
    const off = on("notification", (notif?: { type?: string }) => {
      if (!notif?.type || !leaveNotificationTypes.has(notif.type)) return;
      void load();
      setSummaryKey((key) => key + 1);
    });
    return off;
  }, [on, load]);

  const setStatus = useCallback(
    async (id: string, status: "APPROVED" | "REJECTED") => {
      try {
        await api.put(`/leaves/${id}/status`, { status });
        message.success(status === "APPROVED" ? "Day off approved" : "Day off rejected");
        setPage(1);
        setSummaryKey((k) => k + 1);
        load();
      } catch (e) {
        message.error(getErrorMessage(e, "Failed to update day-off request"));
      }
    },
    [load],
  );

  const openCreateModal = () => {
    setCreateModalOpen(true);
    if (!isStaff) return;
    api
      .get("/leaves/employees")
      .then((r) => {
        const list: any[] = r.data ?? [];
        setStaffOptions(
          list
            .filter((u) => u.isActive !== false)
            .map((u) => ({
              value: u.id,
              label: u.name ?? u.email,
              group: ROLE_LABEL[u.role] ?? u.role,
              role: u.role,
            })),
        );
      })
      .catch((e) => message.error(getErrorMessage(e, "Failed to load employees")));
  };

  const submitCreate = async (values: any) => {
    const [start, end] = values.range;
    setSavingCreate(true);
    try {
      const payload: any = {
        startDate: start.startOf("day").format("YYYY-MM-DD"),
        endDate: end.startOf("day").format("YYYY-MM-DD"),
        reason: values.reason,
        isEmergency: values.isEmergency === true,
      };
      if (isStaff && values.userId) {
        payload.userId = values.userId;
      }
      await api.post("/leaves", payload);
      message.success("Day-off request submitted");
      setCreateModalOpen(false);
      createForm.resetFields();
      setPage(1);
      setSummaryKey((k) => k + 1);
      load();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to create day-off request"));
    } finally {
      setSavingCreate(false);
    }
  };

  const columns = [
    indexColumn(page, pageSize),
    ...(isStaff
      ? [
          {
            title: "Staff",
            key: "requester",
            ...textColumn(staffFilter, (v) => {
              setStaffFilter(v);
              setPage(1);
            }),
            render: (_: any, r: LeaveRow) => (
              <Flex vertical>
                <Typography.Text strong>{r.requesterName ?? "—"}</Typography.Text>
                {r.requesterRole ? (
                  <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                    {ROLE_LABEL[r.requesterRole] ?? r.requesterRole}
                  </Typography.Text>
                ) : null}
              </Flex>
            ),
          },
        ]
      : []),
    {
      title: "Dates",
      key: "dates",
      ...dateColumn(datesFilter, (v) => {
        setDatesFilter(v);
        setPage(1);
      }),
      render: (_: any, r: LeaveRow) => (
        <Flex align="center" gap={8} wrap>
          <Typography.Text>
            {dayjs(r.startDate).format("DD MMM YYYY")} →{" "}
            {dayjs(r.endDate).format("DD MMM YYYY")}
          </Typography.Text>
          <Tag color="blue" style={{ margin: 0 }}>
            {formatLeaveDayCount(leaveDayCount(r.startDate, r.endDate))}
          </Tag>
          {r.isEmergency && (
            <Tag
              color="red"
              icon={<ThunderboltOutlined />}
              style={{ margin: 0, fontWeight: 600 }}
            >
              Emergency
            </Tag>
          )}
        </Flex>
      ),
    },
    {
      title: "Reason",
      dataIndex: "reason",
      key: "reason",
      ...textColumn(reasonFilter, (v) => {
        setReasonFilter(v);
        setPage(1);
      }),
      render: (v: string | null) =>
        v ? (
          <Typography.Text ellipsis={{ tooltip: v }} style={{ fontSize: 12 }}>
            {v}
          </Typography.Text>
        ) : (
          "—"
        ),
    },
    {
      title: "Status",
      dataIndex: "status",
      key: "status",
      filters: [
        { text: "Pending", value: "PENDING" },
        { text: "Approved", value: "APPROVED" },
        { text: "Rejected", value: "REJECTED" },
      ],
      filteredValue: statusFilter ? [statusFilter] : null,
      onFilter: (v: any, r: LeaveRow) => r.status === v,
      render: (v: string) => <Tag color={STATUS_COLOR[v]}>{STATUS_TEXT[v]}</Tag>,
    },
    {
      title: "Reviewed by",
      key: "reviewedBy",
      ...textColumn(reviewedByFilter, (v) => {
        setReviewedByFilter(v);
        setPage(1);
      }),
      render: (_: any, r: LeaveRow) => {
        if (r.status === "PENDING" || !r.reviewedByName) {
          return (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              —{""}
            </Typography.Text>
          );
        }
        return (
          <Flex vertical>
            <Typography.Text style={{ fontSize: 13 }}>
              {r.reviewedByName}
            </Typography.Text>
            {r.reviewedAt ? (
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                {dayjs(r.reviewedAt).format("DD MMM YYYY HH:mm")}
              </Typography.Text>
            ) : null}
          </Flex>
        );
      },
    },
    {
      title: "Requested",
      dataIndex: "createdAt",
      key: "createdAt",
      ...dateColumn(requestedFilter, (v) => {
        setRequestedFilter(v);
        setPage(1);
      }),
      render: (v: string) => (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {dayjs(v).format("DD MMM YYYY HH:mm")}
        </Typography.Text>
      ),
    },
    {
      title: "Actions",
      key: "actions",
      render: (_: any, r: LeaveRow) => {
        const actionable = isStaff && r.status === "PENDING";
        if (!isStaff) {
          return (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              —{""}
            </Typography.Text>
          );
        }
        return (
          <Space>
            <Popconfirm
              title="Approve this day off?"
              okText="Approve"
              disabled={!actionable}
              onConfirm={() => setStatus(r.id, "APPROVED")}
            >
              <Button
                size="small"
                type="primary"
                icon={<CheckOutlined />}
                disabled={!actionable}
                title={actionable ? undefined : "Already handled"}
              >
                Approve
              </Button>
            </Popconfirm>
            <Popconfirm
              title="Reject this day off?"
              okText="Reject"
              okButtonProps={{ danger: true }}
              disabled={!actionable}
              onConfirm={() => setStatus(r.id, "REJECTED")}
            >
              <Button
                size="small"
                danger
                icon={<CloseOutlined />}
                disabled={!actionable}
                title={actionable ? undefined : "Already handled"}
              >
                Reject
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  return (
    <div style={{ padding: 4 }}>
      <Drawer
        title={
          <Flex align="center" gap={8}>
            <BarChartOutlined />
            <Typography.Text strong style={{ fontSize: 15 }}>
              My leave totals
            </Typography.Text>
          </Flex>
        }
        placement="right"
        width={360}
        open={summaryOpen}
        onClose={() => setSummaryOpen(false)}
      >
        <LeaveSummaryCards refreshKey={summaryKey} embedded />
      </Drawer>
      <EmployeeTimesheetDrawer
        open={timesheetOpen}
        onClose={() => setTimesheetOpen(false)}
      />
      <GuideHoldsDrawer
        open={guideHoldsOpen}
        onClose={() => setGuideHoldsOpen(false)}
      />
      <Card
        title={
          <Flex align="center" justify="space-between" wrap gap={8}>
            <Typography.Title level={5} style={{ margin: 0 }}>
              {isStaff ? "Day Off Requests" : "My Day-Off Requests"}
            </Typography.Title>
            <Flex align="center" gap={8} wrap>
              {isStaff && (
                <>
                  <Button
                    icon={<TableOutlined />}
                    onClick={() => setTimesheetOpen(true)}
                  >
                    Employee Timesheet
                  </Button>
                  <Button
                    icon={<LockOutlined />}
                    onClick={() => setGuideHoldsOpen(true)}
                  >
                    Guide holds
                  </Button>
                </>
              )}
              <Button
                icon={<BarChartOutlined />}
                onClick={() => setSummaryOpen(true)}
              >
                Leave totals
              </Button>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={openCreateModal}
              >
                Request day off
              </Button>
            </Flex>
          </Flex>
        }
        styles={{ body: { padding: 16 } }}
        style={{ borderRadius: 14 }}
      >
        <Table
          rowKey="id"
          columns={columns}
          dataSource={items}
          loading={loading}
          scroll={{ x: "max-content" }}
          onChange={(_pagination, filters) => {
            const s = filters?.status?.[0] as string | undefined;
            if (s !== statusFilter) {
              setStatusFilter(s);
              setPage(1);
            }
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZE_OPTIONS,
            showQuickJumper: true,
            showTotal: (t) => `Total: ${t}`,
            onChange: (p, size) => {
              if (size !== pageSize) {
                setPageSize(size);
                setPage(1);
              } else {
                setPage(p);
              }
            },
          }}
          locale={{ emptyText: "No day-off requests found" }}
        />
      </Card>

      <Modal
        title="Request day off"
        open={createModalOpen}
        onCancel={() => setCreateModalOpen(false)}
        onOk={() => createForm.submit()}
        confirmLoading={savingCreate}
        okText="Submit request"
        destroyOnClose
      >
        <Form
          form={createForm}
          layout="vertical"
          onFinish={submitCreate}
          style={{ marginTop: 16 }}
          onValuesChange={(changed) => {
            if ("isEmergency" in changed) {
              createForm.setFieldValue("range", undefined);
            }
          }}
        >
          {isStaff && (
            <Form.Item
              name="userId"
              label="Staff member"
              rules={[{ required: true, message: "Please choose a staff member" }]}
            >
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="Select an employee"
                options={staffOptions}
                optionRender={(option) => (
                  <Flex justify="space-between" align="center">
                    <span>{option.label}</span>
                    <Tag
                      color={ROLE_COLOR[option.data.role as string] ?? "default"}
                      style={{ margin: 0 }}
                    >
                      {option.data.group}
                    </Tag>
                  </Flex>
                )}
              />
            </Form.Item>
          )}
          <Form.Item
            name="isEmergency"
            valuePropName="checked"
            style={{ marginBottom: 8 }}
          >
            <Checkbox>
              <ThunderboltOutlined style={{ color: "#cf1322", marginRight: 4 }} />
              <Typography.Text strong style={{ color: "#cf1322" }}>
                Emergency
              </Typography.Text>{" "}
              — last-minute leave
            </Checkbox>
          </Form.Item>
          <Typography.Text
            type="secondary"
            style={{ display: "block", fontSize: 11, marginBottom: 12 }}
          >
            {leaveTimingHint(createEmergency, autoDispatchCutoffTime)}
          </Typography.Text>
          <Form.Item
            name="range"
            label="Dates off"
            rules={[{ required: true, message: "Please pick the days off" }]}
          >
            <RangePicker
              style={{ width: "100%" }}
              format="DD MMM YYYY"
              disabledDate={(d: Dayjs) =>
                isLeaveDateDisabled(d, createEmergency, dayjs(), autoDispatchCutoffTime)
              }
            />
          </Form.Item>
          <Form.Item name="reason" label="Reason (optional)">
            <Input.TextArea
              rows={2}
              maxLength={300}
              placeholder="e.g. personal matters, sick leave…"
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}