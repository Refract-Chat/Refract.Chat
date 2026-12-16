import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { api } from "@refract-chat/sdk";
import { AuthMethodsSettings } from "../../src/components/settings/AuthMethodsSettings";
import { SessionsSettings } from "../../src/components/settings/SessionsSettings";
import { Toaster } from "../../src/components/ui/sonner";
import { ThemeProvider } from "../../src/contexts/ThemeContext";

const params = new URLSearchParams(location.search);
const at = "2026-10-01T09:00:00.000Z";

// the account as the server holds it; the stubs below answer from and change this
const control = {
  methods: [
    {
      id: 1,
      method: "email",
      methodIdent: "owner@example.test",
      label: "owner@example.test",
      emailVerified: true,
      removable: true,
      createdAt: at,
      updatedAt: at,
    },
    ...(params.has("single")
      ? []
      : [
          {
            id: 2,
            method: "test-provider",
            methodIdent: "provider-2",
            label: "owner@provider.example.test",
            emailVerified: null,
            removable: true,
            createdAt: at,
            updatedAt: at,
          },
        ]),
  ] as any[],
  signIns: [
    {
      id: "current-guid",
      current: true,
      clientKind: "desktop",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0 Safari/537.36",
      ip: "203.0.113.7",
      persistent: false,
      createdAt: at,
      lastUsedAt: at,
      lastIp: "198.51.100.4",
      expiresAt: "2026-11-01T09:00:00.000Z",
    },
    {
      id: "other-guid",
      current: false,
      clientKind: "mobile",
      userAgent: null,
      ip: null,
      persistent: true,
      createdAt: at,
      lastUsedAt: at,
      lastIp: null,
      expiresAt: "2036-10-01T09:00:00.000Z",
    },
  ] as any[],
};
const calls: Array<{ name: string; args: unknown[] }> = [];

// removability follows the rule the server applies: the account keeps a method
const withRemovability = (list: any[]) => list.map((method) => ({ ...method, removable: list.length > 1 }));

(globalThis as any).__accountMethods = { list: withRemovability(control.methods) };

Object.assign(api.instance, {
  getLocalDetails: async () => ({
    instanceDetails: {
      authMethods: [
        { name: "email", enabled: true },
        { name: "test-provider", enabled: true },
        { name: "other-provider", enabled: true },
      ],
    },
  }),
});

const user = { id: 1, username: "owner", activeStatus: "online" };
Object.assign(api.auth, {
  getCurrentUser: async () => ({ success: true, user, methods: (globalThis as any).__accountMethods.list }),
  requestEmailChange: async (email: string, password: string) => {
    calls.push({ name: "requestEmailChange", args: [email, password] });
    return { success: true };
  },
  startOAuthLink: async (provider: string, options: unknown) => {
    calls.push({ name: "startOAuthLink", args: [provider, options] });
    return { success: true, authUrl: "/tests/regression/async-hooks.html" };
  },
  removeAuthMethod: async (id: number, password?: string) => {
    calls.push({ name: "removeAuthMethod", args: [id, password] });
    control.methods = withRemovability(control.methods.filter((method) => method.id !== id));
    (globalThis as any).__accountMethods.list = control.methods;
    return { success: true, methods: control.methods };
  },
  listSignIns: async () => ({ success: true, signIns: control.signIns }),
  revokeSignIn: async (id: string) => {
    calls.push({ name: "revokeSignIn", args: [id] });
    control.signIns = control.signIns.filter((signIn) => signIn.id !== id);
    return { success: true };
  },
  revokeOtherSignIns: async () => {
    const revoked = control.signIns.filter((signIn) => !signIn.current).length;
    calls.push({ name: "revokeOtherSignIns", args: [] });
    control.signIns = control.signIns.filter((signIn) => signIn.current);
    return { success: true, revoked };
  },
});

(window as any).accountMethodsHarness = {
  calls: () => calls,
  methods: () => control.methods,
  signIns: () => control.signIns.map((signIn) => signIn.id),
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <div className="mx-auto max-w-2xl space-y-10 p-6">
        <AuthMethodsSettings />
        <SessionsSettings />
      </div>
      <Toaster />
    </ThemeProvider>
  </StrictMode>,
);
(window as any).accountMethodsHarness.ready = true;
