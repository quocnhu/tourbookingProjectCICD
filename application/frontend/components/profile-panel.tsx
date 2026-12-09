"use client";

import { useEffect, useState } from "react";
import {
  Button,
  Card,
  Col,
  Divider,
  Flex,
  Form,
  Grid,
  Input,
  Row,
  Space,
  Statistic,
  Tag,
  Typography,
} from "antd";
import { message } from "@/lib/antd-message";
import {
  IdcardOutlined,
  KeyOutlined,
  LockOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { api, getErrorMessage } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { employmentLabel } from "@/lib/user-labels";
import AvatarEditor from "@/components/avatar-editor";

interface ProfilePanelProps {
  roleLabel: string;
  roleTag: string;
  roleColor: string;
}

export default function ProfilePanel({
  roleLabel,
  roleTag,
  roleColor,
}: ProfilePanelProps) {
  const { user, refreshProfile } = useApp();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [profileForm] = Form.useForm();
  const [passwordForm] = Form.useForm();

  useEffect(() => {
    if (user) profileForm.setFieldsValue({ name: user.name ?? "" });
  }, [user]);

  if (!user) return null;

  const saveProfile = async () => {
    const values = await profileForm.validateFields();
    setSavingProfile(true);
    try {
      await api.put("/auth/profile", values);
      message.success("Profile updated");
      refreshProfile();
    } catch (e) {
      message.error(getErrorMessage(e, "Update failed"));
    } finally {
      setSavingProfile(false);
    }
  };

  const savePassword = async () => {
    const values = await passwordForm.validateFields();
    setSavingPassword(true);
    try {
      await api.put("/auth/change-password", values);
      message.success("Password changed");
      passwordForm.resetFields();
    } catch (e) {
      message.error(getErrorMessage(e, "Change failed"));
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div>
      <Card variant="borderless" styles={{ body: { padding: isMobile ? 16 : 32 } }}>
        <Flex align="center" gap={isMobile ? 16 : 24} wrap>
          <AvatarEditor
            avatarUrl={user.avatarUrl}
            fallbackColor={roleColor}
            onUpdated={refreshProfile}
          />
          <Flex vertical gap={2} style={{ minWidth: 0 }}>
            <Typography.Title
              level={isMobile ? 4 : 2}
              ellipsis
              style={{ margin: 0, maxWidth: "100%" }}
            >
              {user.name ?? user.email}
            </Typography.Title>
            <Typography.Text type="secondary">
              <MailOutlined style={{ marginRight: 6 }} />
              {user.email}
            </Typography.Text>
            <Space style={{ marginTop: 10 }} wrap>
              <Tag color={roleTag} style={{ fontWeight: 700, textTransform: "uppercase" }}>
                {roleLabel}
              </Tag>
              <Tag color={user.authProvider === "GOOGLE" ? "blue" : "default"}>
                {user.authProvider === "GOOGLE" ? "Google account" : "Local account"}
              </Tag>
              {user.role === "TOUR_GUIDE" && (
                <Tag
                  color={
                    user.guideProfile?.type === "OFFICIAL"
                      ? "green"
                      : user.guideProfile?.type === "FREELANCE"
                        ? "lime"
                        : "default"
                  }
                >
                  {employmentLabel(user) ?? "Type not set"}
                </Tag>
              )}
              {user.role === "DRIVER" && (
                <Tag
                  color={
                    user.driverProfile?.type === "COMPANY"
                      ? "blue"
                      : user.driverProfile?.type === "PROVIDER" || user.provider?.isCompany === false
                        ? "purple"
                        : user.driverProfile?.type === "FREELANCE"
                          ? "cyan"
                          : "default"
                  }
                >
                  {employmentLabel(user) ?? "Type not set"}
                </Tag>
              )}
              {user.role === "TRANSPORT_PROVIDER" && (
                <Tag color={user.provider ? (user.provider.isCompany === false ? "purple" : "geekblue") : "default"}>
                  {employmentLabel(user) ?? "Provider not set"}
                </Tag>
              )}
            </Space>
          </Flex>
        </Flex>
        <Divider />
        <Row gutter={[32, 16]}>
          <Col xs={12} lg={6}>
            <Statistic
              title="Permissions"
              value={user.permissions?.length ?? 0}
              styles={{ content: { fontWeight: 700 } }}
            />
          </Col>
          <Col xs={12} lg={6}>
            <Statistic
              title="Member since"
              value={user.createdAt ? new Date(user.createdAt).toLocaleDateString() : "—"}
              styles={{ content: { fontSize: 18, fontWeight: 700 } }}
            />
          </Col>
          <Col xs={12} lg={6}>
            <Statistic
              title="Status"
              value={user.isActive === false ? "Inactive" : "Active"}
              styles={{
                content: {
                  fontSize: 18,
                  fontWeight: 700,
                  color: user.isActive === false ? "#cf1322" : "#389e0d",
                },
              }}
            />
          </Col>
        </Row>
      </Card>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24} lg={12}>
          <Card
            variant="borderless"
            title={
              <Space>
                <IdcardOutlined /> Update Profile
              </Space>
            }
            style={{ height: "100%" }}
          >
            <Form form={profileForm} layout="vertical">
              <Form.Item name="name" label="Full name" rules={[{ required: true }]}>
                <Input prefix={<UserOutlined />} placeholder="Your name" />
              </Form.Item>
              <Form.Item label="Email">
                <Input prefix={<MailOutlined />} value={user.email} disabled />
              </Form.Item>
              <Flex justify="center">
                <Button
                  type="primary"
                  loading={savingProfile}
                  onClick={saveProfile}
                  block={isMobile}
                  style={{ height: 32, minWidth: 140 }}
                >
                  Save changes
                </Button>
              </Flex>
            </Form>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card
            variant="borderless"
            title={
              <Space>
                <SafetyCertificateOutlined /> Change Password
              </Space>
            }
            style={{ height: "100%" }}
          >
            <Form form={passwordForm} layout="vertical">
              <Form.Item name="currentPassword" label="Current password" rules={[{ required: true }]}>
                <Input.Password prefix={<LockOutlined />} />
              </Form.Item>
              <Form.Item name="newPassword" label="New password" rules={[{ required: true, min: 6 }]}>
                <Input.Password prefix={<KeyOutlined />} />
              </Form.Item>
              <Form.Item
                name="confirmPassword"
                label="Confirm new password"
                dependencies={["newPassword"]}
                rules={[
                  { required: true },
                  ({ getFieldValue }) => ({
                    validator(_, value) {
                      if (!value || getFieldValue("newPassword") === value) return Promise.resolve();
                      return Promise.reject(new Error("Passwords do not match"));
                    },
                  }),
                ]}
              >
                <Input.Password prefix={<KeyOutlined />} />
              </Form.Item>
              <Flex justify="center">
                <Button
                  type="primary"
                  loading={savingPassword}
                  onClick={savePassword}
                  block={isMobile}
                  style={{ height: 32, minWidth: 140 }}
                >
                  Change password
                </Button>
              </Flex>
            </Form>
          </Card>
        </Col>
      </Row>
    </div>
  );
}