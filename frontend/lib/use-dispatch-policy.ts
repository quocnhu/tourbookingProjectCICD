"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export interface DispatchPolicyTimes {
  dispatchOpenTime: string;
  recallCutoffTime: string;
  autoDispatchCutoffTime: string;
}

const DEFAULTS: DispatchPolicyTimes = {
  dispatchOpenTime: "12:00",
  recallCutoffTime: "06:00",
  autoDispatchCutoffTime: "21:00",
};

function cronToCutoff(cron?: string | null) {
  const parts = (cron ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return DEFAULTS.autoDispatchCutoffTime;
  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  if (!Number.isInteger(minute) || !Number.isInteger(hour)) {
    return DEFAULTS.autoDispatchCutoffTime;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return DEFAULTS.autoDispatchCutoffTime;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

let cached: DispatchPolicyTimes | null = null;
let inflight: Promise<DispatchPolicyTimes> | null = null;

async function loadDispatchPolicy(): Promise<DispatchPolicyTimes> {
  if (cached) return cached;
  if (inflight) return inflight;
  inflight = Promise.all([
    api.get("/assignments/board/dispatch-window").catch(() => null),
    api.get("/assignments/board/recall-cutoff").catch(() => null),
    api.get("/assignments/board/auto-dispatch").catch(() => null),
  ])
    .then(([dispatchWindow, recall, autoDispatch]) => {
      const next: DispatchPolicyTimes = {
        dispatchOpenTime:
          dispatchWindow?.data?.time ?? DEFAULTS.dispatchOpenTime,
        recallCutoffTime: recall?.data?.time ?? DEFAULTS.recallCutoffTime,
        autoDispatchCutoffTime: cronToCutoff(autoDispatch?.data?.cron),
      };
      cached = next;
      return next;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function invalidateDispatchPolicyCache() {
  cached = null;
}

export function useDispatchPolicy() {
  const [times, setTimes] = useState<DispatchPolicyTimes>(cached ?? DEFAULTS);

  useEffect(() => {
    let alive = true;
    void loadDispatchPolicy().then((next) => {
      if (alive) setTimes(next);
    });
    return () => {
      alive = false;
    };
  }, []);

  return times;
}
