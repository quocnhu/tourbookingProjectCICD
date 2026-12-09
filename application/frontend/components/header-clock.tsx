"use client";

import { useEffect, useState } from "react";
import { Typography, theme as antdTheme } from "antd";
import { ClockCircleOutlined } from "@ant-design/icons";
import { api } from "@/lib/api";

type TimePayload = { now: string; fake?: boolean };

function formatIso(iso: string) {
  return new Date(iso).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "Asia/Ho_Chi_Minh",
  });
}

export default function HeaderClock({ compact = false }: { compact?: boolean }) {
  const { token } = antdTheme.useToken();
  const [now, setNow] = useState("");
  const [fake, setFake] = useState(false);

  useEffect(() => {
    let mounted = true;
    let baseServerMs = 0;
    let baseClientMs = 0;

    const tick = () => {
      if (!mounted || !baseServerMs) return;
      const iso = new Date(baseServerMs + (Date.now() - baseClientMs)).toISOString();
      setNow(formatIso(iso));
    };

    const sync = async () => {
      try {
        const { data } = await api.get<TimePayload>("/system/time");
        if (!mounted || !data?.now) return;
        baseServerMs = new Date(data.now).getTime();
        baseClientMs = Date.now();
        setFake(!!data.fake);
        tick();
      } catch {
        if (!mounted) return;
        baseServerMs = Date.now();
        baseClientMs = Date.now();
        setFake(false);
        tick();
      }
    };

    void sync();
    const tickId = window.setInterval(tick, 1000);
    const syncId = window.setInterval(() => void sync(), 30000);
    return () => {
      mounted = false;
      window.clearInterval(tickId);
      window.clearInterval(syncId);
    };
  }, []);

  if (!now) return null;

  return (
    <Typography.Text
      style={{
        fontSize: compact ? 12 : 13,
        fontVariantNumeric: "tabular-nums",
        color: fake ? token.colorWarning : token.colorTextSecondary,
        whiteSpace: "nowrap",
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
      }}
      aria-label={`Current system time ${now} Asia/Ho_Chi_Minh`}
      title={fake ? "System fake clock (Asia/Ho_Chi_Minh)" : "Asia/Ho_Chi_Minh"}
    >
      <ClockCircleOutlined style={{ fontSize: compact ? 12 : 13 }} />
      {now}
      {fake ? " TEST" : ""}
    </Typography.Text>
  );
}
