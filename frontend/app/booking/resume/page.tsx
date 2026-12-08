"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Spin,
  Tag,
  Typography,
  theme as antdTheme,
} from "antd";
import {
  CalendarOutlined,
  CheckCircleOutlined,
  CreditCardOutlined,
  EnvironmentOutlined,
} from "@ant-design/icons";
import PublicHeader from "@/components/public-header";
import PayPalCheckout from "@/components/paypal-checkout";
import { api, getErrorMessage } from "@/lib/api";
import { message } from "@/lib/antd-message";
import { formatVnd } from "@/lib/unpaid";
import { formatUnpaidDeadline, isUnpaidPayPalBooking } from "@/lib/unpaid";

type GuestBooking = {
  id: string;
  bookingRef: string;
  status?: string | null;
  payment?: string | null;
  paymentMethod?: string | null;
  payLater?: boolean | null;
  channel?: string | null;
  startingDate?: string | null;
  departureTime?: string | null;
  totalPax?: number | null;
  totalAmount?: number | string | null;
  currency?: string | null;
  hotelName?: string | null;
  address?: string | null;
  customerName?: string | null;
  notes?: string | null;
  paymentNote?: string | null;
  unpaid?: boolean;
  canRetryPayment?: boolean;
  autoCancelAt?: string | null;
  tour?: { id?: string | null; name?: string | null; slug?: string | null } | null;
};

const fmtDate = (value?: string | null) =>
  value ? new Date(value).toLocaleDateString("en-GB") : "—";

function ResumeContent() {
  const { token } = antdTheme.useToken();
  const searchParams = useSearchParams();
  const resumeToken = (searchParams.get("token") ?? "").trim();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState<GuestBooking | null>(null);

  const load = async () => {
    if (!resumeToken) {
      setError("Missing booking resume token.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.post("/bookings/guest/access", { token: resumeToken });
      setBooking(res.data);
    } catch (e) {
      setError(getErrorMessage(e, "Could not load this booking."));
      setBooking(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [resumeToken]);

  const unpaid = !!booking && (isUnpaidPayPalBooking(booking) || booking.unpaid === true);
  const paid = booking?.payment === "PAID";
  const canceled = booking?.status === "CANCELED";
  const canPay = unpaid && booking?.canRetryPayment !== false && !canceled;
  const deadline = formatUnpaidDeadline(booking?.autoCancelAt);

  return (
    <div style={{ minHeight: "100vh", background: token.colorBgLayout }}>
      <PublicHeader />
      <div style={{ maxWidth: 900, margin: "0 auto", padding: "32px 20px 48px" }}>
        <Typography.Title level={2} style={{ marginBottom: 8 }}>
          Resume your booking
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 24 }}>
          Guest PayPal bookings must be paid before the payment window closes.
          After PayPal confirms payment, your confirmation email will be sent.
        </Typography.Paragraph>

        {loading ? (
          <Card variant="borderless">
            <Flex justify="center" style={{ padding: 48 }}>
              <Spin size="large" />
            </Flex>
          </Card>
        ) : error ? (
          <Alert type="error" showIcon message={error} />
        ) : !booking ? (
          <Card variant="borderless">
            <Empty description="Booking not found" />
          </Card>
        ) : (
          <Card variant="borderless">
            <Flex justify="space-between" align="flex-start" wrap gap={16}>
              <div style={{ minWidth: 260, flex: 1 }}>
                <Flex align="center" gap={8} wrap>
                  <Typography.Title level={4} style={{ margin: 0 }}>
                    {booking.tour?.name ?? "Tour"}
                  </Typography.Title>
                  <Tag style={{ margin: 0 }}>{booking.bookingRef}</Tag>
                  {canceled ? (
                    <Tag color="red" style={{ margin: 0 }}>CANCELED</Tag>
                  ) : paid ? (
                    <Tag color="green" style={{ margin: 0 }}>PAID</Tag>
                  ) : unpaid ? (
                    <Tag color="orange" style={{ margin: 0 }}>UNPAID</Tag>
                  ) : (
                    <Tag style={{ margin: 0 }}>{booking.payment ?? "—"}</Tag>
                  )}
                </Flex>
                <Typography.Text style={{ display: "block", marginTop: 10 }}>
                  <CalendarOutlined /> {fmtDate(booking.startingDate)}
                  {booking.departureTime ? ` · ${booking.departureTime}` : ""}
                  {" · "}
                  {booking.totalPax ?? 0} pax
                </Typography.Text>
                {(booking.hotelName || booking.address) && (
                  <Typography.Text type="secondary" style={{ display: "block", marginTop: 4 }}>
                    <EnvironmentOutlined /> {[booking.hotelName, booking.address].filter(Boolean).join(", ")}
                  </Typography.Text>
                )}
                {unpaid && !canceled ? (
                  <Typography.Text type="warning" style={{ display: "block", marginTop: 8, fontWeight: 500 }}>
                    {canPay
                      ? `Complete the payment${deadline ? ` before ${deadline}` : ""}. Otherwise the booking is automatically cancelled.`
                      : "The payment window has closed. This booking will be cancelled automatically — please book again."}
                  </Typography.Text>
                ) : null}
                {paid ? (
                  <Alert
                    type="success"
                    showIcon
                    icon={<CheckCircleOutlined />}
                    style={{ marginTop: 16 }}
                    message="Payment received"
                    description="Your booking is confirmed. A confirmation email is sent after payment capture."
                  />
                ) : null}
              </div>
              <Flex vertical align="flex-end" gap={10} style={{ minWidth: 200 }}>
                <div style={{ textAlign: "right" }}>
                  <Typography.Text type="secondary" style={{ display: "block", fontSize: 12 }}>
                    Total
                  </Typography.Text>
                  <Typography.Title level={4} style={{ margin: 0 }}>
                    {formatVnd(booking.totalAmount)}
                  </Typography.Title>
                </div>
                <Link href={`/tour/${booking.tour?.id ?? ""}`}>
                  <Button>View tour</Button>
                </Link>
              </Flex>
            </Flex>

            {canPay ? (
              <div style={{ marginTop: 24, maxWidth: 460 }}>
                <Typography.Title level={5} style={{ marginBottom: 8 }}>
                  <CreditCardOutlined /> Complete PayPal payment
                </Typography.Title>
                <PayPalCheckout
                  bookingId={booking.id}
                  guestToken={resumeToken}
                  onPaid={() => {
                    message.success("Payment received. Your booking is confirmed.");
                    void load();
                  }}
                  onError={(text) => message.error(text)}
                />
              </div>
            ) : null}
          </Card>
        )}
      </div>
    </div>
  );
}

export default function BookingResumePage() {
  return (
    <Suspense
      fallback={
        <Flex justify="center" style={{ padding: 80 }}>
          <Spin size="large" />
        </Flex>
      }
    >
      <ResumeContent />
    </Suspense>
  );
}
