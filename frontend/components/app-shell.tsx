"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import {
  Layout,
  Menu,
  Avatar,
  Dropdown,
  Button,
  Spin,
  Tag,
  Flex,
  Drawer,
  Grid,
  Typography,
  theme as antdTheme,
} from "antd";
import {
  DashboardOutlined,
  CarOutlined,
  TeamOutlined,
  FileTextOutlined,
  HistoryOutlined,
  LoginOutlined,
  CloudOutlined,
  UserOutlined,
  CompassOutlined,
  LogoutOutlined,
  MoonOutlined,
  SunOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  BankOutlined,
  AccountBookOutlined,
  EnvironmentOutlined,
  CalendarOutlined,
  BellOutlined,
  SafetyCertificateOutlined,
  DownloadOutlined,
  LockOutlined,
  CreditCardOutlined,
  SendOutlined,
  HomeOutlined,
} from "@ant-design/icons";
import { useApp } from "@/lib/app-context";
import { BRAND } from "@/lib/site";
import { roleStatusLabel } from "@/lib/user-labels";
import NotificationCenter from "@/components/notification-center";
import MarqueeText from "@/components/MarqueeText";
import HeaderClock from "@/components/header-clock";

const { Header, Sider, Content } = Layout;

const menuItems = [
  { key: "/dashboard", icon: <DashboardOutlined />, label: <MenuLabel text="Dashboard" /> },
  { key: "/manage/tours", icon: <CarOutlined />, label: <MenuLabel text="Tours" /> },
  { key: "/bookings", icon: <FileTextOutlined />, label: <MenuLabel text="Bookings" /> },
  { key: "/drive", icon: <CloudOutlined />, label: <MenuLabel text="Drive" /> },
  { key: "/leaves", icon: <CalendarOutlined />, label: <MenuLabel text="Day Off Requests" /> },
  { key: "/users", icon: <TeamOutlined />, label: <MenuLabel text="Users" /> },
  { key: "/notifications", icon: <BellOutlined />, label: <MenuLabel text="Notifications" /> },
  {
    key: "/accounting",
    icon: <SafetyCertificateOutlined />,
    label: <MenuLabel text="Accounting Room" />,
    children: [
      { key: "/accounting/payments", icon: <CreditCardOutlined />, label: <MenuLabel text="Customer payments" /> },
      { key: "/accounting/period", icon: <DownloadOutlined />, label: <MenuLabel text="Period check & export" /> },
      { key: "/accounting/queue", icon: <LockOutlined />, label: <MenuLabel text="Verification queue" /> },
      { key: "/accounting/hotel-commissions", icon: <HomeOutlined />, label: <MenuLabel text="Hotel commissions" /> },
      { key: "/accounting/history", icon: <HistoryOutlined />, label: <MenuLabel text="Payment history" /> },
    ],
  },
  {
    key: "/service",
    icon: <AccountBookOutlined />,
    label: <MenuLabel text="Service" />,
    children: [
      { key: "/service/transportation", icon: <CarOutlined />, label: <MenuLabel text="Transportation" /> },
      { key: "/service/transport-requests", icon: <SendOutlined />, label: <MenuLabel text="Transport requests" /> },
      { key: "/service/coordinate", icon: <EnvironmentOutlined />, label: <MenuLabel text="Coordinate & Hotel" /> },
      { key: "/service/hotels", icon: <HomeOutlined />, label: <MenuLabel text="Hotels" /> },
    ],
  },
  { key: "/audit", icon: <HistoryOutlined />, label: <MenuLabel text="Audit" /> },
  { key: "/auth-activities", icon: <LoginOutlined />, label: <MenuLabel text="Auth Activity" /> },
  { key: "/profile", icon: <UserOutlined />, label: <MenuLabel text="Profile" /> },
  { key: "/company-profile", icon: <BankOutlined />, label: <MenuLabel text="Company Profile" /> },
];

/** Sidebar labels scroll on hover when truncated (e.g. "Period check & ex…").
 *  display:block + flex:1 + minWidth:0 fills exactly the space after the icon
 *  and clips hard — sliding text can never paint over the icons. */
function MenuLabel({ text }: { text: string }) {
  return (
    <MarqueeText
      hoverOnly
      tip={text}
      style={{ display: "block", flex: 1, minWidth: 0 }}
    >
      {text}
    </MarqueeText>
  );
}

const roleColors: Record<string, { tag: string; avatar: string }> = {
  ADMIN: { tag: "gold", avatar: "#F59E0B" },
  OFFICE: { tag: "geekblue", avatar: "#6366F1" },
  TOUR_GUIDE: { tag: "green", avatar: "#10B981" },
  DRIVER: { tag: "cyan", avatar: "#06B6D4" },
  TRANSPORT_PROVIDER: { tag: "purple", avatar: "#8B5CF6" },
  HOTEL: { tag: "gold", avatar: "#D97706" },
  TOURIST: { tag: "pink", avatar: "#EC4899" },
};

const ADMIN_ONLY_KEYS = new Set(["/users", "/audit", "/auth-activities", "/company-profile"]);

export default function AppShell({ children }: { children: React.ReactNode }) {
  const { user, company, loading, theme, toggleTheme, logout } = useApp();
  const { token } = antdTheme.useToken();
  const brandName = company?.shortName?.trim() || BRAND;
  const brandLogo = company?.logoUrl?.trim() || null;
  const screens = Grid.useBreakpoint();
  const router = useRouter();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const isMobile = !screens.lg;
  const isNarrow = !screens.sm;
  const isDark = theme === "dark";

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, user, router]);

  useEffect(() => {
    if (!isMobile) setMobileNavOpen(false);
  }, [isMobile]);

  if (loading || !user) {
    return (
      <Flex justify="center" align="center" style={{ minHeight: "100vh" }}>
        <Spin size="large" />
      </Flex>
    );
  }

  const selectedKey = (() => {
    // Match the deepest menu key (including Accounting Room sub-items like
    // /accounting/period) so the active sub-item highlights; fall back to
    // the top-level segment for dynamic routes (e.g. /tours/[id] → /tours).
    const clean = pathname.replace(/\/+$/, "") || "/";
    const allKeys = menuItems.flatMap((i) => [
      i.key,
      ...((i.children ?? []).map((c) => c.key) as string[]),
    ]);
    if (allKeys.includes(clean)) return clean;
    return "/" + (clean.split("/")[1] ?? "");
  })();
  const roleColor = roleColors[user.role] ?? { tag: "blue", avatar: "#6366F1" };

  const touristMenuItems = [
    { key: "/dashboard", icon: <DashboardOutlined />, label: <MenuLabel text="Dashboard" /> },
    { key: "/my-bookings", icon: <FileTextOutlined />, label: <MenuLabel text="Bookings" /> },
    { key: "/profile", icon: <UserOutlined />, label: <MenuLabel text="Profile" /> },
  ];
  const finalMenuItems =
    user.role === "TOURIST"
      ? touristMenuItems
      : menuItems.filter((item) => {
          if (item.key === "/accounting") {
            return user.role === "ADMIN" || user.permissions?.includes("accounting.read");
          }
          if (user.role === "ADMIN" || user.role === "OFFICE") return true;
          if (item.children && item.children.length > 0) return false;
          return !ADMIN_ONLY_KEYS.has(item.key);
        });

  const navigate = (key: string) => {
    router.push(key);
    setMobileNavOpen(false);
  };

  const menu = (
    <Menu
      mode="inline"
      selectedKeys={[selectedKey]}
      items={finalMenuItems}
      onClick={({ key }) => navigate(key)}
      style={{ borderInlineEnd: "none", paddingBlock: 8 }}
    />
  );

  return (
    <Layout className="app-shell" style={{ minHeight: "100vh" }}>
      {!isMobile && (
        <Sider
          breakpoint="lg"
          width={224}
          collapsedWidth={64}
          collapsed={collapsed}
          trigger={null}
          theme={isDark ? "dark" : "light"}
          style={{ position: "sticky", top: 0, height: "100vh", zIndex: 20, display: "flex", flexDirection: "column" }}
        >
          <Flex vertical style={{ height: "100%" }}>
            <Flex
              align="center"
              justify="center"
              gap={8}
              style={{ height: 56, borderBottom: `1px solid ${token.colorSplit}` }}
            >
              {brandLogo ? (
                <img
                  src={brandLogo}
                  alt={brandName}
                  style={{
                    height: 30,
                    maxWidth: collapsed ? 40 : 120,
                    objectFit: "contain",
                    borderRadius: 6,
                  }}
                />
              ) : (
                <CompassOutlined style={{ color: token.colorPrimary, fontSize: 20 }} />
              )}
              {!collapsed && (
                <Typography.Text strong style={{ fontSize: 17, color: token.colorText }}>
                  {brandName}
                </Typography.Text>
              )}
            </Flex>
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>{menu}</div>
            <div
              style={{
                borderTop: `1px solid ${token.colorSplit}`,
                padding: "10px 8px",
                textAlign: "center",
              }}
            >
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {collapsed ? "QN-HN" : "Designed by QN-HN"}
              </Typography.Text>
            </div>
          </Flex>
        </Sider>
      )}
      <Drawer
        title={
          <Flex align="center" gap={8}>
            {brandLogo ? (
              <img
                src={brandLogo}
                alt={brandName}
                style={{ height: 26, maxWidth: 120, objectFit: "contain", borderRadius: 6 }}
              />
            ) : (
              <CompassOutlined style={{ color: token.colorPrimary, fontSize: 20 }} />
            )}
            <Typography.Text strong style={{ fontSize: 16 }}>
              {brandName}
            </Typography.Text>
          </Flex>
        }
        open={isMobile && mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        placement="left"
        size={260}
        styles={{ body: { padding: 0 } }}
      >
        <Flex vertical style={{ height: "100%" }}>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>{menu}</div>
          <div
            style={{
              borderTop: `1px solid ${token.colorSplit}`,
              padding: "10px 16px",
              textAlign: "center",
            }}
          >
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Designed by QN-HN
            </Typography.Text>
          </div>
        </Flex>
      </Drawer>
      <Layout>
        <Header className="app-shell-header">
          <Flex
            align="center"
            justify="space-between"
            gap={isNarrow ? 4 : 12}
            className="app-shell-header-row"
            style={{ height: "100%" }}
          >
            <Flex align="center" gap={8} className="app-shell-header-user" style={{ minWidth: 0 }}>
              <Button
                type="text"
                icon={
                  !isMobile ? (collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />) : <MenuUnfoldOutlined />
                }
                onClick={() => (isMobile ? setMobileNavOpen((o) => !o) : setCollapsed((c) => !c))}
                aria-label={isMobile ? "Open navigation" : collapsed ? "Expand sidebar" : "Collapse sidebar"}
              />
              {!isNarrow && (
                <Typography.Text strong ellipsis style={{ maxWidth: "100%" }}>
                  Welcome, {user.name ?? user.email}
                </Typography.Text>
              )}
            </Flex>
            <Flex align="center" gap={isNarrow ? 2 : 8} className="app-shell-header-actions">
              {!isNarrow && <HeaderClock compact={isNarrow} />}
              <Button
                type="text"
                icon={isDark ? <SunOutlined /> : <MoonOutlined />}
                onClick={toggleTheme}
                aria-label="Toggle theme"
              />
              <NotificationCenter />
              <Dropdown
                trigger={["click"]}
                menu={{
                  items: [
                    {
                      key: "profile",
                      icon: <UserOutlined />,
                      label: "Profile",
                      onClick: () => router.push("/profile"),
                    },
                    { type: "divider" },
                    {
                      key: "logout",
                      icon: <LogoutOutlined />,
                      label: "Logout",
                      danger: true,
                      onClick: logout,
                    },
                  ],
                }}
              >
                <Flex
                  align="center"
                  gap={8}
                  style={{
                    cursor: "pointer",
                    padding: "6px 8px",
                    borderRadius: 999,
                    background: token.colorFillQuaternary,
                  }}
                >
                  <Avatar
                    size="small"
                    src={user.avatarUrl || undefined}
                    icon={<UserOutlined />}
                    style={{ backgroundColor: roleColor.avatar }}
                  />
                  {!isMobile && (
                    <>
                      <Typography.Text strong>{user.name ?? user.email}</Typography.Text>
                      <Tag color={roleColor.tag} style={{ marginInlineEnd: 0 }}>
                        {roleStatusLabel(user)}
                      </Tag>
                    </>
                  )}
                </Flex>
              </Dropdown>
            </Flex>
          </Flex>
        </Header>
        <Content>{children}</Content>
      </Layout>
    </Layout>
  );
}