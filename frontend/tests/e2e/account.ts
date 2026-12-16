import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test as base } from "./helpers";

// Each test owns its account, servers and preferences. Parallel browsers must
// not receive each other's server-created events or overwrite the same settings.
export const test = base.extend({
  storageState: async ({ request, baseURL }, use) => {
    const response = await request.post("http://127.0.0.1:18778/api/v1/auth/email/register", {
      data: { email: `e2e-${randomUUID()}@example.test`, password: "e2e-only-password" },
    });
    expect(response.ok()).toBe(true);
    const { token, refreshToken } = await response.json();
    expect(token).toEqual(expect.any(String));
    await use({
      cookies: [],
      origins: [
        {
          origin: new URL(baseURL!).origin,
          localStorage: [
            { name: "auth_token", value: token },
            ...(refreshToken ? [{ name: "refresh_token", value: refreshToken }] : []),
          ],
        },
      ],
    });
  },
});
