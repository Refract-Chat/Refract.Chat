import React from "react";
import { createRoot } from "react-dom/client";
import { api, type IInstancePushRelayResponse } from "@refract-chat/sdk";
import { InstancePushRelaySettings } from "../../src/components/InstancePushRelaySettings";
import { setAuthInstanceRole } from "./contexts";
import "./styles.css";

const state: IInstancePushRelayResponse = {
  success: true,
  relayUrl: "https://relay.refract.chat",
  instance: "chat.example.test",
  keyFingerprint: "a".repeat(64),
  credentialConfigured: false,
  credentialExpiresAt: null,
  registration: null,
};
const probe = {
  calls: [] as string[],
  approved: false,
  denied: false,
  failNext: false,
  hold: false,
  release: () => {},
};
(window as any).pushRelayProbe = probe;
const action = async (name: string) => {
  probe.calls.push(name);
  if (probe.hold) {
    probe.hold = false;
    await new Promise<void>((resolve) => {
      probe.release = resolve;
    });
  }
  if (probe.failNext) {
    probe.failNext = false;
    throw { code: "invalid_parameters", message: "The push relay is unavailable. Try again shortly." };
  }
  return structuredClone(state);
};
Object.assign(api.admin, {
  getPushRelay: () => action("read"),
  registerPushRelay: async () => {
    await action("register");
    state.registration = {
      id: "11111111-1111-4111-8111-111111111111",
      instance: state.instance,
      keyFingerprint: state.keyFingerprint,
      status: "pending",
      createdAt: new Date().toISOString(),
      decidedAt: null,
      reason: null,
      tokenId: null,
      expiresAt: null,
      requestsPerMinute: null,
      devicesPerMinute: null,
    };
    return structuredClone(state);
  },
  checkPushRelay: async () => {
    await action("check");
    if (state.registration && probe.approved) {
      Object.assign(state.registration, {
        status: "active",
        tokenId: "22222222-2222-4222-8222-222222222222",
        expiresAt: new Date(Date.now() + 180 * 86400000).toISOString(),
        requestsPerMinute: 30,
        devicesPerMinute: 100,
      });
      state.credentialConfigured = true;
      state.credentialExpiresAt = state.registration.expiresAt;
    } else if (state.registration && probe.denied) {
      state.registration.status = "denied";
      state.registration.reason = "Contact the relay operator.";
    }
    return structuredClone(state);
  },
});
setAuthInstanceRole(new URLSearchParams(location.search).has("mod") ? "MOD" : "ADMIN");
createRoot(document.getElementById("root")!).render(
  <main style={{ padding: 24, maxWidth: 760 }}>
    <InstancePushRelaySettings />
  </main>,
);
