"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

const HCM_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function toHcmDateKey(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = HCM_PARTS.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return year && month && day ? `${year}-${month}-${day}` : "";
}

export function currentHcmDateKey() {
  return toHcmDateKey(new Date().toISOString());
}

export function useSystemToday() {
  const [todayKey, setTodayKey] = useState(currentHcmDateKey);

  useEffect(() => {
    let mounted = true;

    const sync = async () => {
      try {
        const { data } = await api.get<{ now?: string }>("/system/time");
        if (!mounted) return;
        const key = data?.now ? toHcmDateKey(data.now) : "";
        if (key) setTodayKey(key);
      } catch {
        if (!mounted) return;
        setTodayKey(currentHcmDateKey());
      }
    };

    void sync();
    const timer = window.setInterval(() => void sync(), 30000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, []);

  return todayKey;
}
