import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import type { IAuthResponse, IUpdateUserResponse } from "@refract-chat/sdk";

export interface FederationInstance {
  web: string;
  domain: string;
  api: string;
}

export function federationInstances(): [FederationInstance, FederationInstance] {
  const help =
    "FEDERATION_INSTANCES must contain at least two real instances with web, domain and api; use the parent --test --web harness.";
  let value: unknown;
  try {
    value = JSON.parse(process.env.FEDERATION_INSTANCES || "null");
  } catch {
    throw new Error(help);
  }
  if (!Array.isArray(value) || value.length < 2) throw new Error(help);
  const instances = value.slice(0, 2).map((entry: unknown): FederationInstance => {
    if (!entry || typeof entry !== "object") throw new Error(help);
    const { web, domain, api } = entry as Partial<FederationInstance>;
    if (typeof web !== "string" || typeof domain !== "string" || typeof api !== "string" || !domain) {
      throw new Error(help);
    }
    const webUrl = new URL(web);
    const apiUrl = new URL(api);
    if (
      !["http:", "https:"].includes(webUrl.protocol) ||
      !["http:", "https:"].includes(apiUrl.protocol) ||
      webUrl.pathname !== "/" ||
      webUrl.search ||
      webUrl.hash ||
      apiUrl.pathname.replace(/\/$/, "") !== "/api/v1"
    ) {
      throw new Error(help);
    }
    return { web: webUrl.origin, domain, api: api.replace(/\/$/, "") };
  });
  const [a, b] = instances;
  if (a.web === b.web || a.domain === b.domain || a.api === b.api) {
    throw new Error("Federation browser tests require two distinct frontend origins, domains and APIs.");
  }
  return [a, b];
}

export async function register(request: APIRequestContext, instance: FederationInstance, label: string) {
  const response = await request.post(`${instance.api}/auth/email/register`, {
    data: {
      email: `browser-${label}-${randomUUID().slice(0, 8)}@example.test`,
      password: "federation-browser-only-password",
    },
  });
  expect(response.status(), `registration on ${instance.domain}`).toBe(200);
  const session = (await response.json()) as IAuthResponse;
  if (!session.success || session.interstitial || !session.token || !session.refreshToken || !session.user) {
    throw new Error(
      `Registration on ${instance.domain} must issue a session without an approval/verification interstitial.`,
    );
  }
  expect(session.user.guid).toMatch(new RegExp(`^user:${escapeRegExp(instance.domain)}:`));
  // These users have no shared server, so explicitly allow the friend-search scenario.
  const profileResponse = await request.patch(`${instance.api}/user`, {
    headers: { Authorization: `Bearer ${session.token}` },
    data: { searchVisibility: "everyone" },
  });
  expect(profileResponse.status(), `search visibility setup on ${instance.domain}`).toBe(200);
  const profile = (await profileResponse.json()) as IUpdateUserResponse;
  expect(profile.success, `search visibility setup on ${instance.domain}`).toBe(true);
  expect(profile.user.searchVisibility).toBe("everyone");
  return {
    user: profile.user,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: instance.web,
          // browser api and sockets use the web origin; `server_url` is for desktop setup.
          localStorage: [
            { name: "auth_token", value: session.token },
            { name: "refresh_token", value: session.refreshToken },
          ],
        },
      ],
    },
  };
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface SocketEvent {
  name: string;
  payload: unknown;
}

export async function openApp(context: BrowserContext, instance: FederationInstance) {
  const page = await context.newPage();
  const events: SocketEvent[] = [];
  // observe actual socket.io frames without replacing transport or injecting application state.
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/api/socket.io/") return;
    socket.on("framereceived", ({ payload }) => {
      const frame = payload.toString();
      if (!frame.startsWith("42[")) return;
      const [name, data] = JSON.parse(frame.slice(2)) as [string, unknown];
      events.push({ name, payload: data });
    });
  });
  await page.goto(instance.web);
  await expect(page.getByRole("navigation", { name: "Main navigation", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "User profile", exact: true })).toBeVisible();
  // `user:status` is sent after the backend binds this authenticated socket to the user.
  await expect.poll(() => events.map((event) => event.name)).toContain("user:status");
  return { page, events };
}

export async function openFriendsHome(page: Page) {
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: /^Friends/ })
    .click();
  await expect(page.getByRole("button", { name: "Add friend", exact: true })).toBeVisible();
}

export const conversationRow = (page: Page, name: string) =>
  page.locator(".shell-friend-list .shell-conversation-row").filter({ has: page.getByText(name, { exact: true }) });

export const composer = (page: Page) => page.locator('[role="textbox"][contenteditable="true"]');

export async function sendAndReceive(sender: Page, receiver: Page, events: SocketEvent[], content: string) {
  const input = composer(sender);
  await expect(input).toBeEditable();
  await input.fill(content);
  await input.press("Enter");
  // both conversations were opened before sending: history loading cannot stand in for live delivery.
  await expect
    .poll(() => events)
    .toContainEqual({
      name: "channel:message:added",
      payload: expect.objectContaining({ message: expect.objectContaining({ content }) }),
    });
  for (const [role, page] of [
    ["sender", sender],
    ["receiver", receiver],
  ] as const) {
    await expect(
      page.locator("[data-message-id]").getByText(content, { exact: true }),
      `${role} shows "${content}"`,
    ).toBeVisible();
  }
}
