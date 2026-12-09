"use client";

import { useEffect, useState, useCallback } from "react";
import { io, Socket } from "socket.io-client";
import { useApp } from "@/lib/app-context";

let socket: Socket | null = null;
let socketUserId: string | null = null;
const pendingSubscriptions: Array<{ event: string; handler: (...args: any[]) => void }> = [];

export function useSocket() {
  const { user } = useApp();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!user?.id) {
      if (socket) {
        socket.disconnect();
        socket = null;
        socketUserId = null;
      }
      setConnected(false);
      return;
    }

    // A reused SPA session must not keep the previous user's socket.
    if (socket && socketUserId !== user.id) {
      socket.disconnect();
      socket = null;
      socketUserId = null;
    }

    if (!socket) {
      const socketBase =
        process.env.NEXT_PUBLIC_SOCKET_URL?.replace(/\/+$/, "") ||
        (process.env.NODE_ENV === "development"
          ? "http://localhost:4000"
          : window.location.origin);
      const wsUrl = `${socketBase}/ws`;
      console.log("[useSocket] Connecting to:", wsUrl);
      const instance = io(wsUrl, {
        // Authenticate with the httpOnly access-token cookie; never send a
        // client-supplied userId as identity.
        withCredentials: true,
        transports: ["websocket", "polling"],
      });
      socket = instance;
      socketUserId = user.id;

      instance.on("connect", () => {
        console.log("[useSocket] Connected:", instance.id);
        setConnected(true);
      });
      instance.on("disconnect", (reason) => {
        console.log("[useSocket] Disconnected:", reason);
        setConnected(false);
      });
      instance.on("connect_error", (err) => {
        console.error("[useSocket] Connection error:", err);
      });
      instance.on("pong", () => {});

      for (const { event, handler } of pendingSubscriptions) {
        instance.on(event, handler);
      }
    }

    if (socket.connected) setConnected(true);

    return () => {};
  }, [user?.id]);

  const emit = useCallback((event: string, data?: any) => {
    socket?.emit(event, data);
  }, []);

  const on = useCallback((event: string, handler: (...args: any[]) => void) => {
    if (socket) {
      socket.on(event, handler);
    } else {
      pendingSubscriptions.push({ event, handler });
    }
    return () => {
      socket?.off(event, handler);
      const index = pendingSubscriptions.findIndex(
        (subscription) =>
          subscription.event === event && subscription.handler === handler,
      );
      if (index >= 0) pendingSubscriptions.splice(index, 1);
    };
  }, []);

  return { socket, connected, emit, on };
}
