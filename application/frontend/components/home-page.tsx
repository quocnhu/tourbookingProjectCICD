"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, Col, Empty, Flex, Row, Tag, Typography } from "antd";
import {
  CompassOutlined,
  ClockCircleOutlined,
  CalendarOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";
import PublicHeader from "@/components/public-header";
import { useApp } from "@/lib/app-context";
import { BRAND } from "@/lib/site";
import PromoCountdown from "@/components/promo-countdown";
import { discountedPrice, discountFor, isTypePromoActive } from "@/lib/promo";
import {
  formatDepartureTime,
  formatFreeCancellation,
  formatTourDuration,
  hasTypePrice,
  typeDisplayPrice,
} from "@/lib/tour-display";

interface HomepageTour {
  id: string;
  code: string;
  name: string;
  slug?: string | null;
  type: "PRIVATE_TOUR" | "GROUP_TOUR";
  thumbnailUrl?: string | null;
  adultPrice?: string | number | null;
  childPrice?: string | number | null;
  infantPrice?: string | number | null;
  currency?: string;
  durationDays?: number | null;
  durationValue?: number | null;
  durationUnit?: "HOUR" | "DAY" | null;
  freeCancellationHours?: number | null;
  departureTimes?: string[] | null;
  privateDiscountPercent?: number | null;
  groupDiscountPercent?: number | null;
  promotionStartsAt?: string | null;
  promotionEndsAt?: string | null;
  typePrices?: {
    type: "PRIVATE_TOUR" | "GROUP_TOUR";
    adultPrice?: string | number | null;
    childPrice?: string | number | null;
    infantPrice?: string | number | null;
  }[];
  categories?: {
    isPrimary?: boolean;
    category: {
      id: string;
      name: string;
      slug: string;
    };
  }[];
}

type HomepageCategory = {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
};

const TYPE_COLOR: Record<string, string> = {
  PRIVATE_TOUR: "purple",
  GROUP_TOUR: "cyan",
};

const TYPE_TEXT_COLOR: Record<string, string> = {
  PRIVATE_TOUR: "#722ed1",
  GROUP_TOUR: "#08979c",
};

const vnd = (value: string | number | null | undefined) =>
  `${Number(value ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 })} ₫`;

/**
 * The home page.
 *
 * The tours are fetched on the SERVER (app/page.tsx) and handed over as a
 * prop: the HTML that Googlebot receives already lists every tour. Fetching
 * them in an effect would render an empty page for the crawler.
 */
export default function HomePage({
  tours: initialTours,
  categories = [],
}: {
  tours: HomepageTour[];
  categories?: HomepageCategory[];
}) {
  const router = useRouter();
  const { user, company } = useApp();
  const tours = initialTours;
  const [activeCategory, setActiveCategory] = useState("all");
  const visibleTours =
    activeCategory === "all"
      ? tours
      : tours.filter((tour) =>
          (tour.categories ?? []).some(
            (link) => link.category?.slug === activeCategory,
          ),
        );

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <PublicHeader />

      <Flex
        vertical
        align="center"
        style={{ textAlign: "center", padding: "clamp(24px, 6vw, 56px) 16px 32px" }}
      >
        <Typography.Title
          level={1}
          style={{ fontSize: "clamp(24px, 6vw, 40px)", marginBottom: 8 }}
        >
          Explore Vietnam's Best Tours
        </Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: 16, maxWidth: 640 }}>
          From the misty karsts of Ha Long Bay to the lantern-lit streets of Hoi An — handpicked
          day trips and private experiences across Vietnam.
        </Typography.Text>
      </Flex>

      {categories.length > 0 && (
        <Flex
          wrap
          gap={8}
          justify="center"
          style={{
            padding: "0 24px 24px",
            width: "100%",
            maxWidth: 1280,
            margin: "0 auto",
          }}
        >
          <Button
            shape="round"
            type={activeCategory === "all" ? "primary" : "default"}
            onClick={() => setActiveCategory("all")}
          >
            All tours
          </Button>
          {categories.map((category) => (
            <Button
              key={category.id}
              shape="round"
              type={activeCategory === category.slug ? "primary" : "default"}
              onClick={() => setActiveCategory(category.slug)}
            >
              {category.name}
            </Button>
          ))}
        </Flex>
      )}

      <Flex
        flex="1"
        justify="center"
        style={{ padding: "0 24px 56px", width: "100%", maxWidth: 1280, margin: "0 auto" }}
      >
        {visibleTours.length === 0 ? (
          <Empty
            description={
              activeCategory === "all"
                ? "No tours available right now."
                : "No tours in this category yet."
            }
          />
        ) : (
          <Row
            gutter={[16, 16]}
            align="top"
            style={{ width: "100%" }}
          >
            {visibleTours.map((tour) => {
              const typePrices = tour.typePrices ?? [];
              const priceOf = (type: string) => {
                const match = typePrices.find((p) => p.type === type);
                if (match) {
                  return hasTypePrice(match) ? typeDisplayPrice(match) : 0;
                }
                return typePrices.length === 0 && type === tour.type
                  ? Number(tour.adultPrice ?? 0) || 0
                  : 0;
              };
              const privatePrice = priceOf("PRIVATE_TOUR");
              const groupPrice = priceOf("GROUP_TOUR");
              const fallbackType = tour.type ?? "PRIVATE_TOUR";
              const offers = [
                {
                  type: "PRIVATE_TOUR",
                  label: "Private",
                  price: privatePrice,
                  pct: discountFor(tour, "PRIVATE_TOUR"),
                },
                {
                  type: "GROUP_TOUR",
                  label: "Group",
                  price: groupPrice,
                  pct: discountFor(tour, "GROUP_TOUR"),
                },
              ]
                .filter((o) => o.price > 0)
                .map((o) => ({ ...o, promo: isTypePromoActive(tour, o.type) }));
              if (offers.length === 0) {
                offers.push({
                  type: fallbackType,
                  label: fallbackType === "GROUP_TOUR" ? "Group" : "Private",
                  price: Number(tour.adultPrice ?? 0) || 0,
                  pct: discountFor(tour, fallbackType),
                  promo: isTypePromoActive(tour, fallbackType),
                });
              }
              const promoOffers = offers.filter((o) => o.promo);
              const promo = promoOffers.length > 0;
              return (
                <Col
                  xs={24}
                  sm={12}
                  lg={8}
                  xl={6}
                  key={tour.id}
                  style={{ display: "flex" }}
                >
                  <Card
                    hoverable
                    variant="borderless"
                    style={{
                      width: "100%",
                      flex: 1,
                      display: "flex",
                      flexDirection: "column",
                      overflow: "hidden",
                      borderRadius: 16,
                      border: promo
                        ? "1px solid rgba(220,38,38,0.35)"
                        : "1px solid var(--ant-color-border-secondary)",
                      boxShadow: promo ? "0 8px 24px rgba(220,38,38,0.10)" : undefined,
                      transition: "all 0.25s ease",
                    }}
                    styles={{
                      body: {
                        flex: 1,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      },
                    }}
                    cover={
                      <div style={{ position: "relative" }}>
                        {tour.thumbnailUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={tour.thumbnailUrl}
                            alt={tour.name}
                            style={{ height: 180, width: "100%", objectFit: "cover", display: "block" }}
                          />
                        ) : (
                          <div
                            style={{
                              height: 180,
                              width: "100%",
                              background:
                                "linear-gradient(135deg, rgba(34,211,238,0.15), rgba(59,130,246,0.15))",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <CompassOutlined style={{ fontSize: 40, color: "#94a3b8" }} />
                          </div>
                        )}
                        {promo && (
                          <div
                            style={{
                              position: "absolute",
                              top: 10,
                              right: 10,
                              zIndex: 2,
                              display: "flex",
                              flexDirection: "column",
                              alignItems: "flex-end",
                              gap: 6,
                            }}
                          >
                            {promoOffers.map((offer) => (
                              <div
                                key={offer.type}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 4,
                                  padding: "3px 9px",
                                  borderRadius: 999,
                                  background:
                                    "linear-gradient(135deg, #ef4444, #dc2626)",
                                  color: "#fff",
                                  fontSize: 11,
                                  fontWeight: 700,
                                  lineHeight: 1.4,
                                  boxShadow: "0 4px 14px rgba(220,38,38,0.45)",
                                  border: "2px solid #fff",
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: 9,
                                    letterSpacing: 0.4,
                                    textTransform: "uppercase",
                                    opacity: 0.9,
                                  }}
                                >
                                  {offer.label}
                                </span>
                                <span>-{offer.pct}%</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            right: 0,
                            height: 70,
                            background: "linear-gradient(180deg, rgba(0,0,0,0.28), transparent)",
                          }}
                        />
                      </div>
                    }
                    onClick={() => router.push(`/tour/${tour.slug || tour.id}`)}
                  >
                    <Flex
                      justify="space-between"
                      align="center"
                      gap={8}
                      style={{ height: 24, overflow: "hidden" }}
                    >
                      <Flex gap={4} align="center" style={{ minWidth: 0 }}>
                        {offers.map((offer) => (
                          <Tag
                            key={offer.type}
                            color={TYPE_COLOR[offer.type] ?? "blue"}
                            style={{
                              margin: 0,
                              borderRadius: 999,
                              fontWeight: 600,
                            }}
                          >
                            {offer.label}
                          </Tag>
                        ))}
                      </Flex>
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: 12, whiteSpace: "nowrap" }}
                      >
                        {tour.code}
                      </Typography.Text>
                    </Flex>
                    <h2
                      title={tour.name}
                      style={{
                        margin: 0,
                        height: 44,
                        fontSize: 16,
                        fontWeight: 600,
                        lineHeight: 1.35,
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      <Link
                        href={`/tour/${tour.slug || tour.id}`}
                        style={{ color: "inherit" }}
                      >
                        {tour.name}
                      </Link>
                    </h2>

                    <div
                      style={
                        promo
                          ? {
                              marginTop: 2,
                              padding: "8px 10px",
                              borderRadius: 12,
                              border: "1px solid rgba(220,38,38,0.22)",
                              background:
                                "linear-gradient(120deg, rgba(220,38,38,0.06), rgba(234,179,8,0.08))",
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                            }
                          : {
                              height: 44,
                              paddingTop: 4,
                              display: "flex",
                              flexDirection: "column",
                              justifyContent: "space-between",
                              overflow: "hidden",
                            }
                      }
                    >
                      {offers.map((offer, index) => (
                        <div
                          key={offer.type}
                          style={
                            promo && index > 0
                              ? {
                                  paddingTop: 6,
                                  borderTop:
                                    "1px dashed rgba(220,38,38,0.22)",
                                }
                              : undefined
                          }
                        >
                          {promo ? (
                            <>
                              <Flex
                                justify="space-between"
                                align="center"
                                gap={6}
                                style={{ minWidth: 0 }}
                              >
                                <Flex align="center" gap={5}>
                                  <span
                                    style={{
                                      fontSize: 10,
                                      fontWeight: 800,
                                      letterSpacing: 0.4,
                                      textTransform: "uppercase",
                                      color:
                                        TYPE_TEXT_COLOR[offer.type] ??
                                        "var(--ant-color-text-secondary)",
                                    }}
                                  >
                                    {offer.label}
                                  </span>
                                  {offer.promo && (
                                    <span
                                      style={{
                                        padding: "0 5px",
                                        borderRadius: 999,
                                        background: "#dc2626",
                                        color: "#fff",
                                        fontSize: 9,
                                        fontWeight: 700,
                                        lineHeight: "14px",
                                      }}
                                    >
                                      -{offer.pct}%
                                    </span>
                                  )}
                                </Flex>
                                {offer.promo && (
                                  <PromoCountdown
                                    tour={tour}
                                    compact
                                    bare
                                    showLabel={false}
                                  />
                                )}
                              </Flex>
                              <Flex
                                align="baseline"
                                gap={5}
                                style={{ minWidth: 0, marginTop: 1 }}
                              >
                                {offer.promo && (
                                  <Typography.Text
                                    type="secondary"
                                    delete
                                    style={{
                                      fontSize: 10,
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {vnd(offer.price)}
                                  </Typography.Text>
                                )}
                                <Typography.Text
                                  strong
                                  style={{
                                    color: offer.promo
                                      ? "#dc2626"
                                      : "var(--ant-color-primary)",
                                    fontWeight: 800,
                                    fontSize: 14,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {vnd(
                                    offer.promo
                                      ? discountedPrice(offer.price, offer.pct)
                                      : offer.price,
                                  )}
                                </Typography.Text>
                                <Typography.Text
                                  type="secondary"
                                  style={{ fontSize: 10, whiteSpace: "nowrap" }}
                                >
                                  / person
                                </Typography.Text>
                              </Flex>
                            </>
                          ) : (
                            <Flex
                              justify="space-between"
                              align="baseline"
                              gap={8}
                              style={{ minWidth: 0 }}
                            >
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 800,
                                  letterSpacing: 0.4,
                                  textTransform: "uppercase",
                                  color:
                                    TYPE_TEXT_COLOR[offer.type] ??
                                    "var(--ant-color-text-secondary)",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {offer.label}
                              </span>
                              <span
                                style={{
                                  display: "flex",
                                  alignItems: "baseline",
                                  gap: 4,
                                  whiteSpace: "nowrap",
                                }}
                              >
                                <Typography.Text
                                  strong
                                  style={{
                                    color:
                                      TYPE_TEXT_COLOR[offer.type] ??
                                      "var(--ant-color-primary)",
                                    fontSize: 14,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {vnd(offer.price)}
                                </Typography.Text>
                                <Typography.Text
                                  type="secondary"
                                  style={{ fontSize: 10, whiteSpace: "nowrap" }}
                                >
                                  / person
                                </Typography.Text>
                              </span>
                            </Flex>
                          )}
                        </div>
                      ))}
                    </div>

                    <Flex gap={12} wrap align="center" style={{ marginTop: "auto", paddingTop: 8 }}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        <ClockCircleOutlined /> {formatTourDuration(tour)}
                      </Typography.Text>
                      {formatFreeCancellation(tour.freeCancellationHours) && (
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          <SafetyCertificateOutlined />{" "}
                          {formatFreeCancellation(tour.freeCancellationHours)}
                        </Typography.Text>
                      )}
                      {(tour.departureTimes ?? []).map((time) => (
                        <Tag
                          key={time}
                          color="geekblue"
                          style={{ margin: 0, fontSize: 11 }}
                        >
                          {formatDepartureTime(time)}
                        </Tag>
                      ))}
                    </Flex>
                    <Link
                      href={`/tour/${tour.slug || tour.id}`}
                      style={{ display: "block", marginTop: 4 }}
                    >
                      <Button
                        type="primary"
                        shape="round"
                        block
                        icon={<CalendarOutlined />}
                        style={{
                          fontWeight: 600,
                          background: promo
                            ? "linear-gradient(135deg, #ef4444, #dc2626)"
                            : undefined,
                          borderColor: promo ? "#dc2626" : undefined,
                        }}
                      >
                        Book now
                      </Button>
                    </Link>
                  </Card>
                </Col>
              );
            })}
          </Row>
        )}
      </Flex>

      <Flex
        justify="center"
        style={{ padding: 24, borderTop: "1px solid var(--ant-color-border-secondary)" }}
      >
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          © {new Date().getFullYear()}{" "}
          {company?.name?.trim() || company?.shortName?.trim() || BRAND}
        </Typography.Text>
      </Flex>
    </div>
  );
}
