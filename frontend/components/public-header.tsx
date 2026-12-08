"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Avatar, Button, Dropdown, Flex, Typography } from "antd";
import { CompassOutlined, LoginOutlined, LogoutOutlined, ScheduleOutlined, UserOutlined } from "@ant-design/icons";
import { useApp } from "@/lib/app-context";
import { BRAND } from "@/lib/site";
import { roleStatusLabel } from "@/lib/user-labels";

export default function PublicHeader() {
  const router = useRouter();
  const { user, company, loading: authLoading, logout } = useApp();
  const brandName = company?.shortName?.trim() || BRAND;
  const brandLogo = company?.logoUrl?.trim() || null;

  return (
    <Flex
      justify="space-between"
      align="center"
      style={{ padding: "16px 24px", borderBottom: "1px solid var(--ant-color-border-secondary)" }}
    >
      <Link
        href="/"
        aria-label={`${brandName} — home`}
        style={{ display: "flex", alignItems: "center", gap: 10 }}
      >
        {brandLogo ? (
          <img
            src={brandLogo}
            alt={brandName}
            style={{ width: 38, height: 38, objectFit: "contain", borderRadius: 10 }}
          />
        ) : (
          <span
            style={{
              display: "inline-flex",
              width: 38,
              height: 38,
              borderRadius: 12,
              alignItems: "center",
              justifyContent: "center",
              fontSize: 20,
              color: "#062A30",
              background: "linear-gradient(135deg, #22D3EE, #3B82F6)",
            }}
          >
            <CompassOutlined />
          </span>
        )}
        <Typography.Title
          level={4}
          style={{
            margin: 0,
            background: "linear-gradient(90deg, #22D3EE, #3B82F6)",
            WebkitBackgroundClip: "text",
            backgroundClip: "text",
            color: "transparent",
          }}
        >
          {brandName}
        </Typography.Title>
      </Link>
      <Flex gap={8} align="center">
        {user ? (
          <>
            <Button
              type="primary"
              icon={<ScheduleOutlined />}
              onClick={() => router.push("/my-bookings")}
            >
              My bookings
            </Button>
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
              <Flex align="center" gap={8} style={{ cursor: "pointer", padding: "4px 8px", borderRadius: 999 }}>
                <Avatar size="small" src={user.avatarUrl || undefined} icon={<UserOutlined />} />
                <Flex vertical gap={0} style={{ maxWidth: 180, minWidth: 0 }}>
                  <Typography.Text strong ellipsis style={{ lineHeight: 1.2 }}>
                    {user.name ?? user.email}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 11, lineHeight: 1.2 }}>
                    {roleStatusLabel(user)}
                  </Typography.Text>
                </Flex>
              </Flex>
            </Dropdown>
          </>
        ) : (
          <Button
            icon={<LoginOutlined />}
            loading={authLoading}
            onClick={() => router.push("/login")}
          >
            Sign in
          </Button>
        )}
      </Flex>
    </Flex>
  );
}
