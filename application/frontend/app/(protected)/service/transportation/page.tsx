"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Drawer,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Popover,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { message } from "@/lib/antd-message";
import {
  CalendarOutlined,
  CarOutlined,
  CheckOutlined,
  DollarOutlined,
  IdcardOutlined,
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import CrewAvailabilityDrawer from "@/components/dispatch-board/CrewAvailabilityDrawer";
import { api, getErrorMessage } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { indexColumn, centerColumns } from "@/lib/table";
import { useFillHeight } from "@/lib/use-fill-height";

const { Text } = Typography;

interface PersonOpt {
  id: string;
  name?: string | null;
  email: string;
  isActive: boolean;
  licenseNumber?: string | null;
}

interface DriverUser extends PersonOpt {
  providerId: string | null;
}

interface VehicleOpt {
  id: string;
  capacity: number;
  plateNumber?: string | null;
  brand?: string | null;
}

interface ProviderDto {
  id: string;
  name: string;
  contact: PersonOpt | null;
  vehicles: VehicleOpt[];
  drivers: PersonOpt[];
}

interface ProviderRow {
  id: string;
  name: string;
  contact: PersonOpt | null;
  vehicleCount: number;
  driverCount: number;
}

interface TourOpt {
  id: string;
  name: string;
}

interface RoutePriceRow {
  id: string;
  tour?: { name: string };
  provider?: { name: string };
  vehicle?: { capacity?: number; plateNumber?: string; brand?: string | null } | null;
  price: string | number;
  rowNo?: number;
  first?: boolean;
  providerIndex?: number;
}

interface FlatRow extends RoutePriceRow {
  rowNo: number;
  _providerIndex: number;
  _tourIndex: number;
  _first: boolean;
}

interface VehicleManageRow {
  providerId: string;
  providerName: string;
  _providerIndex: number;
  vehicle: VehicleOpt;
}

interface DriverRelationRow {
  providerId: string;
  providerName: string;
  _providerIndex: number;
  _first: boolean;
  driver: PersonOpt;
}

interface CrewAvailAssignment {
  id: string;
  code?: string | null;
  tourName?: string | null;
  status?: string;
  startDate: string;
  endDate: string;
}

interface CrewAvailLeave {
  id: string;
  startDate: string;
  endDate: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
}

interface VehicleFormState {
  mode: "create" | "edit";
  vehicleId?: string;
  providerId?: string;
  plateNumber: string;
  capacity?: number;
  brand?: string;
}

const PROVIDER_HUES = [210, 350, 145, 270, 15, 190, 35, 320, 210, 90, 0, 300];

const PROVIDER_TAGS = ["blue", "volcano", "green", "purple", "orange", "cyan", "gold", "magenta"];

const centerTitle = (text: string) => (
  <div style={{ textAlign: "center", width: "100%" }}>{text}</div>
);

const vnd = (n: string | number) =>
  `${Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })} ₫`;

export default function TransportationPage() {
  const { hasPermission, user } = useApp();
  const isProviderRole = user?.role === "TRANSPORT_PROVIDER";
  const myProviderId = isProviderRole ? (user?.providerId ?? undefined) : undefined;
  const canCreate = hasPermission("route-price.create");
  const canDelete = hasPermission("route-price.delete");
  const canVehicleCreate = hasPermission("vehicle.create");
  const canVehicleUpdate = hasPermission("vehicle.update");
  const canVehicleDelete = hasPermission("vehicle.delete");

  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [driversAll, setDriversAll] = useState<DriverUser[]>([]);
  const [optionData, setOptionData] = useState<{
    providers: { id: string; name: string; vehicles: VehicleOpt[] }[];
    tours: TourOpt[];
  }>({ providers: [], tours: [] });
  const [routePrices, setRoutePrices] = useState<RoutePriceRow[]>([]);
  const [pricePage, setPricePage] = useState(1);
  const [pricePageSize, setPricePageSize] = useState(20);
  const [priceTotal, setPriceTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [providersLoading, setProvidersLoading] = useState(false);

  const [selProvider, setSelProvider] = useState<string | undefined>();
  const [selTour, setSelTour] = useState<string | undefined>();
  const [selSeat, setSelSeat] = useState<string | undefined>();
  const [price, setPrice] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [priceDrawer, setPriceDrawer] = useState(false);

  const [modalProvider, setModalProvider] = useState<ProviderDto | null>(null);
  const [modalTab, setModalTab] = useState<"vehicles" | "drivers">("vehicles");

  const [vehicleForm, setVehicleForm] = useState<VehicleFormState | null>(null);
  const [vehicleSaving, setVehicleSaving] = useState(false);

  const [crewCalendarOpen, setCrewCalendarOpen] = useState(false);
  const [allDriversOpen, setAllDriversOpen] = useState(false);
  const [driverTours, setDriverTours] = useState<Record<string, CrewAvailAssignment[]>>({});
  const [todayLeaves, setTodayLeaves] = useState<Record<string, CrewAvailLeave>>({});
  const [driverLeaves, setDriverLeaves] = useState<Record<string, CrewAvailLeave[]>>({});

  const [activeTab, setActiveTab] = useState("prices");

  const tableHeight = useFillHeight({
    rootSelector: ".transport-page",
    activeTab,
    deps: [routePrices.length, providers.length, driversAll.length],
  });

  const load = () => {
    setLoading(true);
    api
      .get("/route-prices", { params: { page: 1, limit: 1000 } })
      .then((r) => {
        const items = (r.data?.items ?? []) as RoutePriceRow[];
        setRoutePrices(items);
        setPriceTotal(items.length);
      })
      .catch((e) => message.error(getErrorMessage(e, "Failed to load route prices")))
      .finally(() => setLoading(false));
  };

  const loadProviders = () => {
    setProvidersLoading(true);
    api
      .get("/transportation-providers")
      .then((r) => {
        const list = r.data ?? [];
        setProviders(list);
        if (modalProvider) {
          const updated = list.find((x: ProviderDto) => x.id === modalProvider.id);
          if (updated) setModalProvider(updated);
        }
      })
      .catch((e) => message.error(getErrorMessage(e, "Failed to load transportation providers")))
      .finally(() => setProvidersLoading(false));
  };

  const loadDrivers = () => {
    api
      .get("/transportation-providers/drivers")
      .then((r) => setDriversAll(r.data ?? []))
      .catch(() => {});
  };

  const loadCrewAvail = () => {
    const from = dayjs().startOf("day");
    const to = from.add(30, "day");
    api
      .get("/assignments/board/crew/availability", {
        params: {
          from: from.format("YYYY-MM-DD"),
          to: to.format("YYYY-MM-DD"),
        },
      })
      .then((r) => {
        const drivers = (r.data?.drivers ?? []) as Array<{
          id: string;
          assignments: CrewAvailAssignment[];
          leaves?: CrewAvailLeave[];
        }>;
        const toursMap: Record<string, CrewAvailAssignment[]> = {};
        const leavesMap: Record<string, CrewAvailLeave> = {};
        const allLeavesMap: Record<string, CrewAvailLeave[]> = {};
        const today = dayjs().startOf("day");
        drivers.forEach((d) => {
          toursMap[d.id] = (d.assignments ?? []).sort((a, b) =>
            a.startDate.localeCompare(b.startDate),
          );
          allLeavesMap[d.id] = (d.leaves ?? []).filter((l) => l.status !== "REJECTED");
          const off = (d.leaves ?? []).find(
            (l) =>
              l.status !== "REJECTED" &&
              today.isAfter(dayjs(l.startDate).startOf("day").subtract(1, "day")) &&
              today.isBefore(dayjs(l.endDate).startOf("day").add(1, "day")),
          );
          if (off) leavesMap[d.id] = off;
        });
        setDriverTours(toursMap);
        setTodayLeaves(leavesMap);
        setDriverLeaves(allLeavesMap);
      })
      .catch(() => {});
  };

  const refreshTransport = () => {
    loadProviders();
    loadDrivers();
    loadCrewAvail();
    api
      .get("/route-prices/dropdown")
      .then((r) =>
        setOptionData({
          providers: r.data?.providers ?? [],
          tours: r.data?.tours ?? [],
        }),
      )
      .catch((e) => message.error(getErrorMessage(e, "Failed to load dropdowns")));
  };

  useEffect(() => {
    refreshTransport();
    load();
  }, []);

  const pricedKeys = useMemo(() => {
    const s = new Set<string>();
    for (const r of routePrices as Array<Record<string, any>>) {
      const pid = r.providerId ?? r.provider?.id;
      const tid = r.tourId ?? r.tour?.id;
      const vid = r.vehicleId ?? r.vehicle?.id;
      if (pid && tid && vid) s.add(`${pid}|${tid}|${vid}`);
    }
    return s;
  }, [routePrices]);

  const seatOptions = useMemo(() => {
    const provider = optionData.providers.find((p) => p.id === selProvider);
    const all = provider?.vehicles ?? [];
    // Once a tour is picked, hide vehicles already priced for this provider+tour.
    if (!selProvider || !selTour) return all;
    return all.filter((v) => !pricedKeys.has(`${selProvider}|${selTour}|${v.id}`));
  }, [optionData.providers, selProvider, selTour, pricedKeys]);

  const tourOptions = useMemo(() => {
    if (!selProvider) return optionData.tours;
    const provider = optionData.providers.find((p) => p.id === selProvider);
    const vehicles = provider?.vehicles ?? [];
    if (vehicles.length === 0) return optionData.tours;
    // Hide tours where every vehicle of this provider already has a price.
    return optionData.tours.filter((t) =>
      vehicles.some((v) => !pricedKeys.has(`${selProvider}|${t.id}|${v.id}`)),
    );
  }, [optionData.tours, optionData.providers, selProvider, pricedKeys]);

  const unassignedDrivers = useMemo(
    () => driversAll.filter((d) => !d.providerId),
    [driversAll],
  );

  // If the current Tour/Seats pick becomes fully priced (hidden), clear it so a
  // stale value can't stay selected — e.g. delete nothing, all 5 seats priced
  // → tour vanishes; remove one price → tour + that seat reappear.
  useEffect(() => {
    if (selTour && !tourOptions.some((t) => t.id === selTour)) {
      setSelTour(undefined);
      setSelSeat(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourOptions]);
  useEffect(() => {
    if (selSeat && !seatOptions.some((v) => v.id === selSeat)) {
      setSelSeat(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seatOptions]);

  const create = async () => {
    if (!selProvider || !selTour || !selSeat || price == null) {
      message.warning("Please fill provider, tour, seats and price");
      return;
    }
    setSaving(true);
    try {
      await api.post("/route-prices", {
        tourId: selTour,
        providerId: selProvider,
        vehicleId: selSeat,
        price,
      });
      message.success("Tour price created");
      setSelProvider(undefined);
      setSelTour(undefined);
      setSelSeat(undefined);
      setPrice(null);
      setPriceDrawer(false);
      load();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to create tour price"));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await api.delete(`/route-prices/${id}`);
      message.success("Deleted");
      const maxPage = Math.max(1, Math.ceil((priceTotal - 1) / pricePageSize));
      if (pricePage > maxPage) setPricePage(maxPage);
      load();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to delete"));
    }
  };

  const saveVehicle = async () => {
    if (!vehicleForm?.providerId || !vehicleForm.plateNumber.trim()) {
      message.warning("Please fill provider and plate number");
      return;
    }
    setVehicleSaving(true);
    try {
      const payload = {
        providerId: vehicleForm.providerId,
        plateNumber: vehicleForm.plateNumber.trim(),
        capacity: vehicleForm.capacity ?? 12,
        brand: vehicleForm.brand?.trim() || undefined,
      };
      if (vehicleForm.mode === "create") {
        await api.post("/transportation-providers/vehicles", payload);
        message.success("Vehicle created");
      } else {
        await api.put(`/transportation-providers/vehicles/${vehicleForm.vehicleId}`, payload);
        message.success("Vehicle updated");
      }
      setVehicleForm(null);
      refreshTransport();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to save vehicle"));
    } finally {
      setVehicleSaving(false);
    }
  };

  const deleteVehicle = async (id: string) => {
    try {
      await api.delete(`/transportation-providers/vehicles/${id}`);
      message.success("Vehicle deleted");
      refreshTransport();
    } catch (e) {
      message.error(getErrorMessage(e, "Failed to delete vehicle"));
    }
  };

  const openVehicleCreate = (providerId?: string) => {
    setVehicleForm({
      mode: "create",
      providerId,
      plateNumber: "",
      capacity: undefined,
      brand: undefined,
    });
  };

  const openVehicleEdit = (vehicle: VehicleOpt, providerId: string) => {
    setVehicleForm({
      mode: "edit",
      vehicleId: vehicle.id,
      providerId,
      plateNumber: vehicle.plateNumber ?? "",
      capacity: vehicle.capacity,
      brand: vehicle.brand ?? undefined,
    });
  };

  const providerRows = useMemo<ProviderRow[]>(
    () =>
      providers.map((p) => ({
        id: p.id,
        name: p.name,
        contact: p.contact,
        vehicleCount: p.vehicles?.length ?? 0,
        driverCount: p.drivers?.length ?? 0,
      })),
    [providers],
  );

  const vehicleManageRows = useMemo<VehicleManageRow[]>(() => {
    const rows: VehicleManageRow[] = [];
    providers.forEach((p, pi) => {
      (p.vehicles ?? []).forEach((v) => {
        rows.push({ providerId: p.id, providerName: p.name, _providerIndex: pi, vehicle: v });
      });
    });
    return rows;
  }, [providers]);

  const driverRelationRows = useMemo<DriverRelationRow[]>(() => {
    const rows: DriverRelationRow[] = [];
    providers.forEach((p, pi) => {
      const list = p.drivers ?? [];
      list.forEach((d, di) => {
        rows.push({
          providerId: p.id,
          providerName: p.name,
          _providerIndex: pi,
          _first: di === 0,
          driver: d,
        });
      });
    });
    return rows;
  }, [providers]);

  const openModal = (provider: ProviderDto, tab: "vehicles" | "drivers") => {
    setModalProvider(provider);
    setModalTab(tab);
  };

  const assignStatusTag = (s?: string) => {
    const color =
      s === "COMPLETED" ? "green" : s === "IN_PROGRESS" || s === "DISPATCHED" ? "blue" : "orange";
    return <Tag color={color}>{s ?? "—"}</Tag>;
  };

  const assignDriverColumns = [
    indexColumn(1, 20),
    {
      title: centerTitle("Name"),
      dataIndex: "name",
      key: "name",
      render: (n: string | null) => n || "—",
    },
    {
      title: centerTitle("Email"),
      dataIndex: "email",
      key: "email",
      width: 220,
    },
    {
      title: centerTitle("License"),
      dataIndex: "licenseNumber",
      key: "license",
      width: 120,
      align: "center" as const,
      render: (l: string | null) => (l ? <Text code>{l}</Text> : <Text type="secondary">—</Text>),
    },
    {
      title: centerTitle("Days off"),
      key: "daysOff",
      width: 190,
      align: "center" as const,
      render: (_: any, r: DriverUser) => {
        if (!r.isActive) return <Tag color="volcano">Off duty</Tag>;
        const leaves = (driverLeaves[r.id] ?? [])
          .filter((l) => l.status !== "REJECTED")
          .sort((a, b) => a.startDate.localeCompare(b.startDate));
        const upcoming = leaves.find((l) =>
          dayjs(l.endDate).startOf("day").isAfter(dayjs().startOf("day").subtract(1, "day")),
        );
        if (!upcoming) return <Text type="secondary">—</Text>;
        return (
          <Tag color="orange">
            Off {dayjs(upcoming.startDate).format("DD MMM")}–{dayjs(upcoming.endDate).format("DD MMM")}
          </Tag>
        );
      },
    },
    {
      title: centerTitle("Status"),
      key: "status",
      width: 110,
      align: "center" as const,
      render: (_: any, r: DriverUser) =>
        r.isActive ? <Tag color="green">Active</Tag> : <Tag color="red">Inactive</Tag>,
    },
  ] as any[];

  // Stable color per provider id: first-seen order assigns 0..7, later providers
  // append without recoloring existing ones — new drivers always inherit it.
  const providerColorMap = useRef(new Map<string, number>());
  const providerColorNext = useRef(0);
  const stableProviderColor = (pid: string | null | undefined): number => {
    if (!pid) return -1;
    const m = providerColorMap.current;
    let idx = m.get(pid);
    if (idx === undefined) {
      idx = providerColorNext.current++;
      m.set(pid, idx);
    }
    return idx % 8;
  };
  for (const p of providers) stableProviderColor(p.id);

  const allDriversColumns = [
    indexColumn(1, 10),
    {
      title: centerTitle("Provider"),
      dataIndex: "providerId",
      key: "provider",
      width: 230,
      render: (pid: string | null) => {
        const pi = providers.findIndex((x) => x.id === pid);
        const ci = stableProviderColor(pid);
        if (pi < 0 || ci < 0) return <Text type="secondary">Unassigned</Text>;
        const tag = PROVIDER_TAGS[ci % PROVIDER_TAGS.length];
        return (
          <Space size={6}>
            <Tag color={tag} style={{ marginInlineEnd: 0 }}>
              P{pi + 1}
            </Tag>
            <Text strong>{providers[pi].name}</Text>
          </Space>
        );
      },
      filters: [
        ...providers.map((p) => ({ text: p.name, value: p.id })),
        { text: "Unassigned", value: "__none" },
      ],
      onFilter: (v: any, r: DriverUser) => (v === "__none" ? !r.providerId : r.providerId === v),
      sorter: (a: DriverUser, b: DriverUser) =>
        (providers.findIndex((x) => x.id === a.providerId) - providers.findIndex((x) => x.id === b.providerId)) ||
        (a.name ?? a.email).localeCompare(b.name ?? b.email),
    },
    ...assignDriverColumns.slice(1),
  ] as any[];

  const sortedAllDrivers = useMemo(() => {
    return [...driversAll].sort(
      (a, b) =>
        stableProviderColor(a.providerId ?? "") - stableProviderColor(b.providerId ?? "") ||
        (a.name ?? a.email).localeCompare(b.name ?? b.email),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driversAll, providers]);

  const providerColumns = [
    indexColumn(1, 20),
    {
      title: centerTitle("Provider"),
      dataIndex: "name",
      key: "name",
      render: (v: string, r: ProviderRow) => (
        <Space size={6}>
          <Tag color={PROVIDER_TAGS[r.driverCount % PROVIDER_TAGS.length]}>P{r.driverCount + 1}</Tag>
          <Text strong>{v}</Text>
        </Space>
      ),
    },
    {
      title: centerTitle("Contact"),
      dataIndex: "contact",
      key: "contact",
      render: (c: PersonOpt | null) => (c ? `${c.name ?? c.email} · ${c.email}` : "—"),
    },
    {
      title: centerTitle("Vehicles"),
      dataIndex: "vehicleCount",
      key: "vehicles",
      align: "center" as const,
      width: 100,
    },
    {
      title: centerTitle("Drivers"),
      dataIndex: "driverCount",
      key: "drivers",
      align: "center" as const,
      width: 100,
    },
  ] as any[];

  const vehicleManageColumns = [
    indexColumn(1, 20),
    {
      title: centerTitle("Provider"),
      dataIndex: "providerName",
      key: "provider",
      width: 220,
      render: (_: any, r: VehicleManageRow) => (
        <Tag color={PROVIDER_TAGS[r._providerIndex % PROVIDER_TAGS.length]}>{r.providerName}</Tag>
      ),
    },
    {
      title: centerTitle("Plate Number"),
      key: "plate",
      render: (_: any, r: VehicleManageRow) => r.vehicle.plateNumber || "—",
    },
    {
      title: centerTitle("Seats"),
      key: "seats",
      align: "center" as const,
      width: 100,
      render: (_: any, r: VehicleManageRow) => `${r.vehicle.capacity}-seat`,
    },
    {
      title: centerTitle("Brand"),
      key: "brand",
      render: (_: any, r: VehicleManageRow) => r.vehicle.brand || "—",
    },
    ...(canVehicleUpdate || canVehicleDelete
      ? [
          {
            title: centerTitle("Actions"),
            key: "actions",
            width: 110,
            align: "center" as const,
            render: (_: any, r: VehicleManageRow) => (
              <Space size={4}>
                {canVehicleUpdate && (
                  <Button
                    type="text"
                    size="small"
                    icon={<EditOutlined />}
                    title="Edit vehicle"
                    onClick={() => openVehicleEdit(r.vehicle, r.providerId)}
                  />
                )}
                {canVehicleDelete && (
                  <Popconfirm
                    title="Delete this vehicle?"
                    description="Its route prices will also be removed."
                    onConfirm={() => deleteVehicle(r.vehicle.id)}
                  >
                    <Button type="text" danger size="small" icon={<DeleteOutlined />} title="Delete vehicle" />
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]
      : []),
  ] as any[];

  const driverRelationColumns = [
    indexColumn(1, 50),
    {
      title: centerTitle("Transportation Provider"),
      dataIndex: "providerName",
      key: "provider",
      width: 260,
      render: (_: any, r: DriverRelationRow) => {
        if (!r._first) return null;
        const tag = PROVIDER_TAGS[r._providerIndex % PROVIDER_TAGS.length];
        return (
          <Space size={6}>
            <Tag color={tag} style={{ marginInlineEnd: 0 }}>
              P{r._providerIndex + 1}
            </Tag>
            <Text strong>{r.providerName}</Text>
          </Space>
        );
      },
      filters: Array.from(new Set(driverRelationRows.map((rd) => rd.providerName).filter(Boolean))).sort().map((n: any) => ({ text: n, value: n })),
      onFilter: (v: any, r: DriverRelationRow) => (r.providerName ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: centerTitle("Driver"),
      dataIndex: "driver",
      key: "driver",
      align: "center" as const,
      render: (_: any, r: DriverRelationRow) => r.driver.name ?? r.driver.email,
      filters: Array.from(new Set(driverRelationRows.map((rd) => rd.driver.name ?? rd.driver.email).filter(Boolean))).sort().map((n: any) => ({ text: n, value: n })),
      onFilter: (v: any, r: DriverRelationRow) => (r.driver.name ?? r.driver.email).toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: centerTitle("Email"),
      dataIndex: "driver",
      key: "email",
      align: "center" as const,
      render: (_: any, r: DriverRelationRow) => r.driver.email,
      filters: Array.from(new Set(driverRelationRows.map((rd) => rd.driver.email).filter(Boolean))).sort().map((e: any) => ({ text: e, value: e })),
      onFilter: (v: any, r: DriverRelationRow) => (r.driver.email ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: centerTitle("License"),
      dataIndex: "driver",
      key: "license",
      width: 160,
      align: "center" as const,
      render: (_: any, r: DriverRelationRow) =>
        r.driver.licenseNumber ? (
          <Text code>{r.driver.licenseNumber}</Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: centerTitle("Status"),
      dataIndex: "driver",
      key: "status",
      width: 120,
      align: "center" as const,
      render: (_: any, r: DriverRelationRow) =>
        r.driver.isActive ? <Tag color="green">Active</Tag> : <Tag color="red">Inactive</Tag>,
      filters: [
        { text: "Active", value: true },
        { text: "Inactive", value: false },
      ],
      onFilter: (v: any, r: DriverRelationRow) => r.driver.isActive === v,
    },
    {
      title: "Upcoming Tours",
      key: "tours",
      width: 200,
      align: "center" as const,
      render: (_: any, r: DriverRelationRow) => {
        const tours = driverTours[r.driver.id] ?? [];
        const leaves = driverLeaves[r.driver.id] ?? [];
        const today = dayjs().startOf("day");
        const overlaps = (ls: string, le: string, ts: string, te: string) =>
          dayjs(ls).startOf("day").valueOf() <= dayjs(te).startOf("day").valueOf() &&
          dayjs(le).startOf("day").valueOf() >= dayjs(ts).startOf("day").valueOf();
        // Red Off when the leave covers today OR clashes with an upcoming tour.
        const conflict = leaves.find(
          (l) =>
            today.valueOf() >= dayjs(l.startDate).startOf("day").valueOf() &&
            today.valueOf() <= dayjs(l.endDate).startOf("day").valueOf() ||
            tours.some((t) => overlaps(l.startDate, l.endDate, t.startDate, t.endDate)),
        );
        const upcomingCount = conflict ? 0 : leaves.length;
        return (
          <Space size={6} wrap>
            {conflict && (
              <Tooltip
                title={`Off (${conflict.status}): ${dayjs(conflict.startDate).format("DD MMM")} → ${dayjs(conflict.endDate).format("DD MMM")} — clashes with assigned tour/duty`}
              >
                <Tag color="red" style={{ marginInlineEnd: 0 }}>
                  Off
                </Tag>
              </Tooltip>
            )}
            {!conflict && upcomingCount > 0 && (
              <Tooltip
                title={leaves
                  .map(
                    (l) =>
                      `${dayjs(l.startDate).format("DD MMM")} → ${dayjs(l.endDate).format("DD MMM")} (${l.status})`,
                  )
                  .join("; ")}
              >
                <Tag style={{ marginInlineEnd: 0 }}>
                  Off ×{upcomingCount}
                </Tag>
              </Tooltip>
            )}
            {tours.length === 0 ? (
              <Text type="secondary">No tours</Text>
            ) : (
              <Popover
                placement="left"
                title={`Upcoming ${tours.length} tour${tours.length > 1 ? "s" : ""}`}
                content={
                  <div style={{ maxWidth: 360 }}>
                    {tours.map((t) => (
                      <div
                        key={t.id}
                        style={{
                          display: "flex",
                          gap: 8,
                          alignItems: "center",
                          padding: "2px 0",
                        }}
                      >
                        <Tag
                          color={t.status === "COMPLETED" ? "default" : "blue"}
                          style={{ marginInlineEnd: 0 }}
                        >
                          {dayjs(t.startDate).format("DD MMM")}
                        </Tag>
                        <Text
                          ellipsis
                          style={{ flex: 1, maxWidth: 220 }}
                          title={t.tourName ?? t.code ?? "Tour"}
                        >
                          {t.tourName ?? t.code ?? "Tour"}
                        </Text>
                      </div>
                    ))}
                  </div>
                }
              >
                <Tag color="blue" style={{ cursor: "pointer", marginInlineEnd: 0 }}>
                  {tours.length} tour{tours.length > 1 ? "s" : ""}
                </Tag>
              </Popover>
            )}
          </Space>
        );
      },
    },
  ] as any[];

  const modalVehicleColumns = [
    indexColumn(1, 20),
    {
      title: "Plate Number", dataIndex: "plateNumber", key: "plate",
      render: (v: string | null) => v || "—",
      filters: Array.from(new Set((modalProvider?.vehicles ?? []).map((vs) => vs.plateNumber).filter(Boolean))).sort().map((p: any) => ({ text: p, value: p })),
      onFilter: (v: any, r: VehicleOpt) => (r.plateNumber ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: "Seats", dataIndex: "capacity", key: "seats", align: "center" as const,
      render: (v: number) => `${v}-seat`,
      filters: Array.from(new Set((modalProvider?.vehicles ?? []).map((vs) => vs.capacity).filter(Boolean))).sort((a: any, b: any) => a - b).map((c: any) => ({ text: `${c}-seat`, value: c })),
      onFilter: (v: any, r: VehicleOpt) => r.capacity === v,
    },
    {
      title: "Brand", dataIndex: "brand", key: "brand",
      render: (v: string | null) => v || "—",
      filters: Array.from(new Set((modalProvider?.vehicles ?? []).map((vs) => vs.brand).filter(Boolean))).sort().map((b: any) => ({ text: b, value: b })),
      onFilter: (v: any, r: VehicleOpt) => (r.brand ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    ...(canVehicleUpdate || canVehicleDelete
      ? [
          {
            title: centerTitle("Actions"),
            key: "actions",
            width: 110,
            align: "center" as const,
            render: (_: any, v: VehicleOpt) => (
              <Space size={4}>
                {canVehicleUpdate && (
                  <Button
                    type="text"
                    size="small"
                    icon={<EditOutlined />}
                    title="Edit vehicle"
                    onClick={() => openVehicleEdit(v, modalProvider?.id ?? "")}
                  />
                )}
                {canVehicleDelete && (
                  <Popconfirm
                    title="Delete this vehicle?"
                    description="Its route prices will also be removed."
                    onConfirm={() => deleteVehicle(v.id)}
                  >
                    <Button type="text" danger size="small" icon={<DeleteOutlined />} title="Delete vehicle" />
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]
      : []),
  ] as any[];

  const modalDriverColumns = [
    indexColumn(1, 20),
    {
      title: "Name", dataIndex: "name", key: "name",
      render: (v: string | null, r: PersonOpt) => v ?? r.email,
      filters: Array.from(new Set((modalProvider?.drivers ?? []).map((d) => d.name ?? d.email).filter(Boolean))).sort().map((n: any) => ({ text: n, value: n })),
      onFilter: (v: any, r: PersonOpt) => (r.name ?? r.email).toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: "Email", dataIndex: "email", key: "email",
      filters: Array.from(new Set((modalProvider?.drivers ?? []).map((d) => d.email).filter(Boolean))).sort().map((e: any) => ({ text: e, value: e })),
      onFilter: (v: any, r: PersonOpt) => (r.email ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: "Status",
      dataIndex: "isActive",
      key: "status",
      align: "center" as const,
      render: (v: boolean) => (v ? <Tag color="green">Active</Tag> : <Tag color="red">Inactive</Tag>),
      filters: [
        { text: "Active", value: true },
        { text: "Inactive", value: false },
      ],
      onFilter: (v: any, r: PersonOpt) => r.isActive === v,
    },
  ] as any[];

  const renderPriceDrawer = () => {
    return (
      <Drawer
        title="Add Tour Price"
        placement="right"
        size={420}
        open={priceDrawer}
        onClose={() => setPriceDrawer(false)}
        extra={
          <Button type="primary" icon={<PlusOutlined />} loading={saving} onClick={create}>
            Save
          </Button>
        }
      >
        <Space direction="vertical" style={{ width: "100%" }} size={16}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Transportation Provider</Text>
            <Select
              style={{ width: "100%" }}
              placeholder="Provider"
              value={selProvider}
              onChange={(v) => {
                setSelProvider(v);
                setSelSeat(undefined);
              }}
              options={optionData.providers.map((p) => ({ value: p.id, label: p.name }))}
              showSearch
              optionFilterProp="label"
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Tour</Text>
            <Select
              style={{ width: "100%" }}
              placeholder={selProvider && tourOptions.length === 0 ? "All tours already priced for this provider" : "Tour"}
              value={selTour}
              onChange={(v) => {
                setSelTour(v);
                setSelSeat(undefined);
              }}
              options={tourOptions.map((t) => ({ value: t.id, label: t.name }))}
              showSearch
              optionFilterProp="label"
              disabled={!selProvider || (selProvider != null && tourOptions.length === 0)}
            />
            {selProvider && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                Tours already priced for every vehicle of this provider are hidden.
              </Text>
            )}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Seats / Vehicle</Text>
            <Select
              style={{ width: "100%" }}
              placeholder={selProvider && selTour && seatOptions.length === 0 ? "All seats already priced for this tour" : "Seats"}
              value={selSeat}
              onChange={setSelSeat}
              disabled={!selProvider || !selTour || seatOptions.length === 0}
              options={seatOptions.map((v) => ({
                value: v.id,
                label: `${v.capacity}-seat${v.brand ? ` (${v.brand})` : ""} — ${v.plateNumber ?? ""}`,
              }))}
            />
            {selProvider && selTour && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                Seats already priced for this provider + tour are hidden — pick from the remaining vehicles.
              </Text>
            )}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Price</Text>
            <InputNumber
              style={{ width: "100%" }}
              placeholder="Price"
              min={0}
              prefix="$"
              value={price}
              onChange={setPrice}
            />
          </div>
        </Space>
      </Drawer>
    );
  };

  const renderVehicleForm = () => {
    if (!vehicleForm) return null;
    return (
      <Modal
        open={!!vehicleForm}
        title={vehicleForm.mode === "create" ? "Add Vehicle" : "Edit Vehicle"}
        okText={vehicleForm.mode === "create" ? "Create" : "Save"}
        confirmLoading={vehicleSaving}
        onOk={saveVehicle}
        onCancel={() => setVehicleForm(null)}
      >
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Transportation Provider</Text>
            <Select
              style={{ width: "100%" }}
              placeholder="Provider"
              value={vehicleForm.providerId}
              onChange={(v) => setVehicleForm((f) => (f ? { ...f, providerId: v } : f))}
              options={providers.map((p) => ({ value: p.id, label: p.name }))}
              showSearch
              optionFilterProp="label"
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Plate Number</Text>
            <Input
              placeholder="e.g. 43A-123.45"
              value={vehicleForm.plateNumber}
              onChange={(e) =>
                setVehicleForm((f) => (f ? { ...f, plateNumber: e.target.value } : f))
              }
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Seats</Text>
            <InputNumber
              style={{ width: "100%" }}
              placeholder="Capacity"
              min={1}
              value={vehicleForm.capacity}
              onChange={(v) => setVehicleForm((f) => (f ? { ...f, capacity: v ?? undefined } : f))}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Text strong>Brand</Text>
            <Input
              placeholder="e.g. Thaco"
              value={vehicleForm.brand}
              onChange={(e) =>
                setVehicleForm((f) => (f ? { ...f, brand: e.target.value } : f))
              }
            />
          </div>
        </Space>
      </Modal>
    );
  };

  const renderProviderModal = () => {
    const p = modalProvider;
    if (!p) return null;
    const vehicles = p.vehicles ?? [];
    const drivers = p.drivers ?? [];
    return (
      <Modal
        open={!!modalProvider}
        title={`Transportation Provider: ${p.name}`}
        width={1000}
        footer={null}
        onCancel={() => setModalProvider(null)}
      >
        <Tabs
          size="small"
          activeKey={modalTab}
          onChange={(k) => setModalTab(k as "vehicles" | "drivers")}
          items={[
            {
              key: "vehicles",
              label: (
                <Space size={6}>
                  <CarOutlined />
                  Vehicles ({vehicles.length})
                </Space>
              ),
              children: (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  {canVehicleCreate && (
                    <FlexRow>
                      <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => openVehicleCreate(p.id)}>
                        Add Vehicle
                      </Button>
                    </FlexRow>
                  )}
                  <Table<VehicleOpt>
                    rowKey="id"
                    size="small"
                    columns={centerColumns(modalVehicleColumns)}
                    dataSource={vehicles}
                    pagination={false}
                  />
                </Space>
              ),
            },
            {
              key: "drivers",
              label: (
                <Space size={6}>
                  <IdcardOutlined />
                  Drivers ({drivers.length})
                </Space>
              ),
              children: (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Table<PersonOpt>
                    rowKey="id"
                    size="small"
                    columns={centerColumns(modalDriverColumns)}
                    dataSource={drivers}
                    pagination={false}
                  />
                </Space>
              ),
            },
          ]}
        />
      </Modal>
    );
  };

  const priceColumns = [
    indexColumn(pricePage, pricePageSize),
    {
      title: "Provider",
      dataIndex: "provider",
      key: "provider",
      width: 220,
      render: (_: any, r: FlatRow) => {
        if (!r._first) return null;
        const tag = PROVIDER_TAGS[r._providerIndex % PROVIDER_TAGS.length];
        return (
          <Space size={6}>
            <Tag color={tag} style={{ marginInlineEnd: 0 }}>
              P{r._providerIndex + 1}
            </Tag>
            <Text strong>{r.provider?.name ?? "—"}</Text>
          </Space>
        );
      },
      filters: Array.from(new Set(routePrices.map((rp) => rp.provider?.name).filter(Boolean))).sort().map((n: any) => ({ text: n, value: n })),
      onFilter: (v: any, r: FlatRow) => (r.provider?.name ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    { title: "Tour", dataIndex: "tour", key: "tour", ellipsis: true, render: (_: any, r: FlatRow) => <span>{r.tour?.name ?? "—"}</span>,
      filters: Array.from(new Set(routePrices.map((rp) => rp.tour?.name).filter(Boolean))).sort().map((n: any) => ({ text: n, value: n })),
      onFilter: (v: any, r: FlatRow) => (r.tour?.name ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: "Seats",
      key: "seats",
      width: 110,
      render: (_: any, r: FlatRow) => <span>{r.vehicle?.capacity ? `${r.vehicle.capacity}-seat` : "—"}</span>,
      filters: Array.from(new Set(routePrices.map((rp) => rp.vehicle?.capacity).filter(Boolean))).sort((a: any, b: any) => a - b).map((c: any) => ({ text: `${c}-seat`, value: c })),
      onFilter: (v: any, r: FlatRow) => r.vehicle?.capacity === v,
    },
    {
      title: "Brand of Bus",
      key: "brand",
      width: 140,
      render: (_: any, r: FlatRow) => <span>{r.vehicle?.brand ?? "—"}</span>,
      filters: Array.from(new Set(routePrices.map((rp) => rp.vehicle?.brand).filter(Boolean))).sort().map((b: any) => ({ text: b, value: b })),
      onFilter: (v: any, r: FlatRow) => (r.vehicle?.brand ?? "").toLowerCase().includes(String(v).toLowerCase()),
    },
    {
      title: "Price",
      dataIndex: "price",
      key: "price",
      width: 140,
      align: "center" as const,
      render: (v: string | number) => <Text strong>{vnd(v)}</Text>,
    },
    ...(canDelete
      ? [
          {
            title: centerTitle("Actions"),
            key: "del",
            width: 56,
            align: "center" as const,
            render: (_: any, r: FlatRow) => (
              <Button
                type="text"
                danger
                size="small"
                icon={<DeleteOutlined />}
                onClick={() => remove(r.id)}
              />
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="transport-page">
      <Tabs
        size="small"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: "prices",
            label: (
              <Space size={6}>
                <DollarOutlined />
                Tour Price
              </Space>
            ),
            children: (
              <Card size="small" variant="borderless">
                {canCreate && (
                  <FlexRow marginBottom={12}>
                    <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => setPriceDrawer(true)}>
                      Add Tour Price
                    </Button>
                  </FlexRow>
                )}
                <Table<FlatRow>
                  rowKey="id"
                  loading={loading}
                  size="small"
                  tableLayout="fixed"
                  pagination={{
                    current: pricePage,
                    pageSize: pricePageSize,
                    total: priceTotal,
                    showSizeChanger: true,
                    showQuickJumper: true,
                    pageSizeOptions: [10, 20, 50, 100],
                    showTotal: (t) => `${t} items`,
                    onChange: (p, s) => {
                      if (s !== pricePageSize) {
                        setPricePageSize(s);
                        setPricePage(1);
                      } else {
                        setPricePage(p);
                      }
                    },
                  }}
                  dataSource={routePrices.map((r, i) => ({
                    ...r,
                    rowNo: i + 1,
                    _providerIndex: r.providerIndex ?? 0,
                    _tourIndex: 0,
                    _first: r.first ?? false,
                  }))}
                  columns={centerColumns(priceColumns)}
                  rowClassName={(r) =>
                    (r._providerIndex % 2 === 1 ? "tour-stripe-odd" : "tour-stripe-even") +
                    (r._first ? " tour-price-first" : " tour-price-row")
                  }
                  scroll={{ x: 800, y: tableHeight }}
                />
              </Card>
            ),
          },
          {
            key: "providers",
            label: (
              <Space size={6}>
                <CarOutlined />
                Transportation Provider
              </Space>
            ),
            children: (
              <Card size="small" variant="borderless">
                <Table<ProviderRow>
                  rowKey="id"
                  size="small"
                  loading={providersLoading}
                  tableLayout="fixed"
                  dataSource={providerRows}
                  columns={centerColumns(providerColumns)}
                  onRow={(r) => ({
                    onClick: () => {
                      const p = providers.find((x) => x.id === r.id);
                      if (p) openModal(p, "vehicles");
                    },
                  })}
                  rowClassName={() => "provider-row-clickable"}
                  pagination={{ pageSize: 10, showSizeChanger: true }}
                  scroll={{ x: 800, y: tableHeight }}
                />
              </Card>
            ),
          },
          {
            key: "provider-vehicles",
            label: (
              <Space size={6}>
                <CarOutlined />
                Provider &amp; Vehicles
              </Space>
            ),
            children: (
              <Card size="small" variant="borderless">
                {canVehicleCreate && (
                  <FlexRow marginBottom={12}>
                    <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => openVehicleCreate()}>
                      Add Vehicle
                    </Button>
                  </FlexRow>
                )}
                <div style={{ marginTop: 8 }}>
                  <Table<VehicleManageRow>
                    rowKey={(r) => r.vehicle.id}
                    size="small"
                    loading={providersLoading}
                    tableLayout="fixed"
                    dataSource={vehicleManageRows}
                    columns={vehicleManageColumns}
                    locale={{ emptyText: "No vehicles found" }}
                    pagination={{ pageSize: 20, showSizeChanger: true }}
                    scroll={{ x: 800, y: tableHeight }}
                  />
                </div>
              </Card>
            ),
          },
          {
            key: "provider-drivers",
            label: (
              <Space size={6}>
                <IdcardOutlined />
                Provider &amp; Driver
              </Space>
            ),
            children: (
              <Card size="small" variant="borderless">
                <FlexRow marginBottom={12}>
                  <Button
                    icon={<CalendarOutlined />}
                    style={{ height: 32 }}
                    onClick={() => setCrewCalendarOpen(true)}
                  >
                    Crew availability calendar
                  </Button>
                </FlexRow>
                <Table<DriverRelationRow>
                  rowKey={(r) => r.providerId + r.driver.id}
                  size="small"
                  loading={providersLoading}
                  tableLayout="fixed"
                  dataSource={driverRelationRows}
                  columns={centerColumns(driverRelationColumns)}
                  locale={{ emptyText: "No drivers found" }}
                  pagination={{ pageSize: 20, showSizeChanger: true }}
                  scroll={{ x: 800, y: tableHeight }}
                />
              </Card>
            ),
          },
        ]}
      />
      {renderPriceDrawer()}
      {renderProviderModal()}
      {renderVehicleForm()}
      <Drawer
        title="All drivers"
        placement="right"
        width={1200}
        open={allDriversOpen}
        onClose={() => setAllDriversOpen(false)}
      >
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            Toggle a driver to mark them off duty (days off)
          </Typography.Text>
          <Table<DriverUser>
            rowKey="id"
            size="small"
            tableLayout="fixed"
            dataSource={sortedAllDrivers}
            columns={centerColumns(allDriversColumns)}
            locale={{ emptyText: "No drivers yet" }}
            pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (t) => `${t} drivers` }}
            scroll={{ x: 1140 }}
            rowClassName={(r) => {
              const ci = stableProviderColor((r as DriverUser).providerId);
              return ci >= 0 ? `prov-tint-${ci % 8}` : "";
            }}
          />
        </Space>
      </Drawer>
      <CrewAvailabilityDrawer
        open={crewCalendarOpen}
        onClose={() => setCrewCalendarOpen(false)}
      />
    </div>
  );
}

function FlexRow({
  children,
  marginBottom,
}: {
  children: React.ReactNode;
  marginBottom?: number;
}) {
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        flexWrap: "wrap",
        alignItems: "center",
        marginBottom: marginBottom ?? 0,
      }}
    >
      {children}
    </div>
  );
}