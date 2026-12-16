import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard } from "react-native";

import type { IUserFull, IUserSimple } from "@refract-chat/sdk";

import { UserProfileSheet } from "../components/UserProfileSheet";
import { useSession } from "./SessionContext";

export interface UserProfileTarget {
  userId: number;
  serverId?: number | null;
  /** The call where this person was selected; enables voice-specific actions. */
  channelId?: number | null;
  /** their record, which names them to the API by GUID */
  user: IUserSimple | IUserFull;
}

interface UserProfileValue {
  openProfile: (target: UserProfileTarget) => void;
  openActions: (target: UserProfileTarget) => void;
}

const UserProfileContext = createContext<UserProfileValue | null>(null);

/** One profile host, so virtualized rows and navigation never own a modal's lifetime. */
export function UserProfileProvider({ children }: { children: React.ReactNode }) {
  const { user, instanceUrl } = useSession();
  return <ProfileHost key={`${instanceUrl}:${user?.id ?? "signed-out"}`}>{children}</ProfileHost>;
}

function ProfileHost({ children }: { children: React.ReactNode }) {
  type Request = { target: UserProfileTarget; mode: "profile" | "actions" };
  type Presentation = Request & { serial: number; visible: boolean };
  const [opened, setOpened] = useState<Presentation | null>(null);
  const current = useRef<Presentation | null>(null);
  const queued = useRef<Request | null>(null);
  const afterDismiss = useRef<(() => void) | null>(null);
  const serial = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queued.current = null;
      afterDismiss.current = null;
    };
  }, []);
  const present = useCallback((request: Request) => {
    const next = { ...request, serial: ++serial.current, visible: true };
    current.current = next;
    setOpened(next);
  }, []);
  const open = useCallback(
    (target: UserProfileTarget, mode: "profile" | "actions") => {
      if (!mounted.current || !Number.isSafeInteger(target.userId) || target.userId <= 0) return;
      afterDismiss.current = null;
      Keyboard.dismiss();
      if (current.current) {
        // A second profile waits until the current native modal has gone.
        queued.current = { target, mode };
        const next = { ...current.current, visible: false };
        current.current = next;
        setOpened(next);
      } else {
        present({ target, mode });
      }
    },
    [present],
  );
  const value = useMemo<UserProfileValue>(
    () => ({
      openProfile: (target) => open(target, "profile"),
      openActions: (target) => open(target, "actions"),
    }),
    [open],
  );
  return (
    <UserProfileContext.Provider value={value}>
      {children}
      {opened ? (
        <UserProfileSheet
          key={opened.serial}
          target={opened.target}
          initialMode={opened.mode}
          visible={opened.visible}
          onClose={(afterClose) => {
            const active = current.current;
            if (!mounted.current || active?.serial !== opened.serial || !active.visible) return;
            afterDismiss.current = afterClose ?? null;
            const next = { ...active, visible: false };
            current.current = next;
            setOpened(next);
          }}
          onDismiss={() => {
            const active = current.current;
            if (!mounted.current || active?.serial !== opened.serial || active.visible) return;
            const next = queued.current;
            const afterClose = afterDismiss.current;
            queued.current = null;
            afterDismiss.current = null;
            current.current = null;
            if (next) {
              present(next);
            } else {
              setOpened(null);
              // Navigation and call confirmation can now present safely.
              afterClose?.();
            }
          }}
        />
      ) : null}
    </UserProfileContext.Provider>
  );
}

export function useUserProfile(): UserProfileValue {
  const context = useContext(UserProfileContext);
  if (!context) throw new Error("useUserProfile must be used within UserProfileProvider");
  return context;
}
