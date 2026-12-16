import { test as base, expect, type Page, type Request } from "@playwright/test";

const authenticatedSocket = new WeakMap<Page, boolean>();

export const test = base.extend<{ browserErrors: void }>({
  // Playwright pools API sockets in one keep-alive agent per worker with no idle timeout,
  // so a later test can reuse a connection the API has just closed (Node's 5s keep-alive)
  // and fail with ECONNRESET. A connection per request has nothing stale to reuse.
  request: async ({ playwright }, use) => {
    const request = await playwright.request.newContext({ extraHTTPHeaders: { Connection: "close" } });
    await use(request);
    await request.dispose();
  },
  browserErrors: [
    async ({ page }, use, testInfo) => {
      const errors: string[] = [];
      let documentGeneration = 0;
      const pollingRequests = new WeakMap<Request, number>();
      authenticatedSocket.set(page, false);
      page.on("request", (request) => {
        // A same-document route change keeps its authenticated connection.
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          documentGeneration++;
          authenticatedSocket.set(page, false);
        }
        const url = new URL(request.url());
        if (url.pathname === "/api/socket.io/" && url.searchParams.get("transport") === "polling") {
          pollingRequests.set(request, documentGeneration);
        }
      });
      page.on("websocket", (socket) => {
        if (new URL(socket.url()).pathname !== "/api/socket.io/") return;
        const generation = documentGeneration;
        socket.on("framereceived", ({ payload }) => {
          const frame = payload.toString();
          if (generation === documentGeneration && frame.startsWith('42["user:status",')) {
            authenticatedSocket.set(page, true);
          }
        });
      });
      page.on("response", (response) => {
        const generation = pollingRequests.get(response.request());
        if (generation === undefined) return;
        // Socket.IO can fall back to HTTP polling on either supported browser.
        void response
          .text()
          .then((body) => {
            if (
              generation === documentGeneration &&
              body.split("\x1e").some((frame) => frame.startsWith('42["user:status",'))
            ) {
              authenticatedSocket.set(page, true);
            }
          })
          .catch(() => {}); // Navigation can cancel the previous document's poll.
      });
      page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await use();
      if (testInfo.status !== testInfo.expectedStatus && errors.length) {
        await testInfo.attach("browser-errors", { body: errors.join("\n\n"), contentType: "text/plain" });
      }
    },
    { auto: true },
  ],
});

export async function waitForAuthenticatedApp(page: Page) {
  await expect(page.getByRole("navigation", { name: "Main navigation", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "User profile", exact: true })).toBeVisible();
  // Navigation can render before the socket has joined the user's rooms.
  // Observe the real server's initial presence event before testing live updates.
  await expect
    .poll(() => authenticatedSocket.get(page), { message: "authenticated socket receives initial user:status" })
    .toBe(true);
}

export async function openLogin(page: Page) {
  await page.goto("/");
  await expect(page).toHaveTitle("Login | Refract.Chat");
  await expect(page.getByLabel("email", { exact: true })).toBeVisible();
  await expect(page.getByLabel("password", { exact: true })).toBeVisible();
}

export async function loginAs(page: Page, email: string, password: string) {
  await openLogin(page);
  await page.getByLabel("email", { exact: true }).fill(email);
  await page.getByLabel("password", { exact: true }).fill(password);
  const response = page.waitForResponse(
    (response) => response.url().endsWith("/api/v1/auth/email/login") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "login", exact: true }).click();
  expect((await response).status()).toBe(200);
  await waitForAuthenticatedApp(page);
}

export async function loginAsAdmin(page: Page) {
  await loginAs(page, "admin@localhost", "e2e-only-password");
}

export async function openCreateServer(page: Page) {
  await page.getByRole("button", { name: "Refract home", exact: true }).click();
  await page.getByRole("button", { name: "Create server", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create Server", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}
