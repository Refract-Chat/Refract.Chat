import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { socketManager, SocketEventType, type ISessionRevokedEvent, type SocketManager } from "@refract-chat/sdk";

import { useSession } from "./SessionContext";

interface SocketValue {
  // the SDK singleton; subscribe with socket.on() and return its cleanup from effects
  socket: SocketManager;
  isConnected: boolean;
}

const SocketContext = createContext<SocketValue | null>(null);

/** How often the server hears the app is open: well inside the shortest idle time before a push, a minute. */
const ACTIVE_REPORT_MS = 30_000;

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const { token, instanceUrl, logout, renewSession, refreshInstance, refreshUser } = useSession();
  const [isConnected, setIsConnected] = useState(false);

  const sessionRef = useRef({ logout, renewSession, refreshUser });
  sessionRef.current = { logout, renewSession, refreshUser };

  useEffect(() => {
    socketManager.setMobilePlatform(Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : null);
    const reportActivity = (foreground = AppState.currentState === "active") => {
      if (socketManager.isConnected) socketManager.emit(SocketEventType.CLIENT_ACTIVE, { idleMs: 0, foreground });
    };
    const update = () => setIsConnected(socketManager.isConnected);
    const unsubscribe = [
      socketManager.on("connect", update),
      socketManager.on("connect", () => reportActivity()),
      socketManager.on("connect", () => void refreshInstance()),
      // what changed about your account while this was disconnected, or since a start that was offline
      socketManager.on("connect", () => void sessionRef.current.refreshUser()),
      socketManager.on(SocketEventType.INSTANCE_SETTINGS_CHANGED, () => void refreshInstance()),
      socketManager.on("disconnect", update),
      socketManager.on("connect_error", (error?: Error) => {
        update();
        // the handshake turned this session token down: a renewed one reconnects (the token changes)
        if (error?.message === "unauthorized") void sessionRef.current.renewSession(token);
      }),
      // A session that only ran out is renewed from the sign-in, which lasts until it is signed
      // out; that signs out by itself if the sign-in has gone too. Any other reason ended it.
      socketManager.on(SocketEventType.SESSION_REVOKED, (event?: ISessionRevokedEvent) => {
        if (event?.reason === "session_expired_or_revoked") void sessionRef.current.renewSession(token);
        else void sessionRef.current.logout();
      }),
    ];

    if (token && instanceUrl) {
      socketManager.ensureConnected(instanceUrl, token);
    } else {
      socketManager.disconnect();
    }
    update();

    // a phone drops sockets while the app sleeps; ask again on the way back
    // (a no-op while the socket is connected or already retrying)
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active" && token && instanceUrl) socketManager.ensureConnected(instanceUrl, token);
      reportActivity(state === "active");
    });

    // the app on screen with its socket up is someone at it: their phone isn't
    // pushed to meanwhile. Asleep, the socket is closed and the reports stop
    const active = setInterval(() => {
      if (AppState.currentState === "active") reportActivity(true);
    }, ACTIVE_REPORT_MS);

    return () => {
      unsubscribe.forEach((off) => off());
      appState.remove();
      clearInterval(active);
      socketManager.disconnect();
    };
  }, [token, instanceUrl, refreshInstance]);

  const value = useMemo(() => ({ socket: socketManager, isConnected }), [isConnected]);
  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket(): SocketValue {
  const context = useContext(SocketContext);
  if (!context) throw new Error("useSocket must be used within SocketProvider");
  return context;
}
