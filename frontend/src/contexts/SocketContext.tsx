import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import { socketManager, SocketManager, SocketEventType, ISessionRevokedEvent } from "@refract-chat/sdk";

import { useAuth } from "./AuthContext";
import { electronAPI } from "../lib/electron";
import { resolveSocketUrl } from "../lib/storage";

interface SocketContextValue {
  // the singleton socketManager instance — use for .emit() calls
  socket: SocketManager;
  isConnected: boolean;
}

const SocketContext = createContext<SocketContextValue | undefined>(undefined);

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const auth = useAuth();
  const { token } = auth;
  const authRef = useRef(auth);
  authRef.current = auth;
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    const updateConnection = () => setIsConnected(socketManager.isConnected);
    const unsubscribe = [
      socketManager.on("connect", updateConnection),
      socketManager.on("disconnect", updateConnection),
      socketManager.on("connect_error", (error: Error) => {
        updateConnection();
        if (error.message === "unauthorized") authRef.current.renewRefusedSession();
      }),
      socketManager.on(SocketEventType.SESSION_REVOKED, (event: ISessionRevokedEvent) =>
        authRef.current.handleSessionRevoked(event),
      ),
    ];

    if (!token) {
      socketManager.disconnect();
    } else {
      const url = electronAPI.isElectron() ? resolveSocketUrl() : window.location.origin;
      socketManager.ensureConnected(url, token);
    }
    updateConnection();

    return () => {
      unsubscribe.forEach((off) => off());
      socketManager.disconnect();
    };
  }, [token]);

  const value = useMemo(() => ({ socket: socketManager, isConnected }), [isConnected]);
  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket(): SocketContextValue {
  const ctx = useContext(SocketContext);
  if (!ctx) throw new Error("useSocket must be used within SocketProvider");
  return ctx;
}
