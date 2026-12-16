import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  getEmailAddHtml,
  getEmailAddText,
  getEmailChangeHtml,
  getEmailChangeText,
  getEmailChangedNoticeHtml,
  getEmailChangedNoticeText,
  getEmailVerificationHtml,
  getEmailVerificationText,
  getPasswordResetHtml,
  getPasswordResetText,
  maskEmail,
} from "../../src/lib/emailTemplates";

const link = "https://instance.example.test/confirm?token=test-token&details=true";
const detailsLink = "https://instance.example.test/reset/block?resetToken=test-token&details=true";
const name = '<img src=x onerror="alert(1)">';
const site = "Friends & Family's Server";

describe("account email templates", () => {
  const actions = [
    {
      name: "password reset",
      html: () => getPasswordResetHtml(link, detailsLink, name, site),
      text: () => getPasswordResetText(link, detailsLink, name, site),
      minutes: 5,
    },
    {
      name: "email verification",
      html: () => getEmailVerificationHtml(link, name, site),
      text: () => getEmailVerificationText(link, name, site),
      minutes: 5,
    },
    {
      name: "email change",
      html: () => getEmailChangeHtml(link, name, site),
      text: () => getEmailChangeText(link, name, site),
      minutes: 30,
    },
    {
      name: "email sign-in",
      html: () => getEmailAddHtml(link, name, site),
      text: () => getEmailAddText(link, name, site),
      minutes: 30,
    },
  ];

  for (const template of actions) {
    it(`preserves the ${template.name} action, expiry and safe personalization in the branded HTML`, () => {
      const html = template.html();
      const text = template.text();
      assert.ok(html.startsWith("<!DOCTYPE html>"));
      assert.match(html, /name="viewport"/);
      assert.ok(!html.includes(name));
      assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
      assert.ok(html.includes("Friends &amp; Family&#39;s Server"));
      assert.equal((html.match(/<img\b/g) ?? []).length, 1, "only the brand image is rendered");
      assert.equal(
        html.split(`href="${link.replaceAll("&", "&amp;")}"`).length - 1,
        2,
        "the button and fallback both carry the complete action URL",
      );
      assert.ok(html.includes(`>${link.replaceAll("&", "&amp;")}</a>`));
      assert.ok(html.includes(`valid for ${template.minutes} minutes`));
      assert.ok(text.includes(`valid for ${template.minutes} minutes`));
      assert.ok(text.includes(link));
      assert.ok(text.includes(name));
      assert.ok(text.includes(site));
    });
  }

  it("retains the separate reset-blocking action", () => {
    const html = getPasswordResetHtml(link, detailsLink, "Alice", site);
    assert.ok(html.includes(`href="${detailsLink.replaceAll("&", "&amp;")}"`));
    assert.ok(getPasswordResetText(link, detailsLink, "Alice", site).includes(detailsLink));
  });

  it("escapes URL attribute values without allowing a new attribute", () => {
    const unsafe = 'https://instance.example.test/?token=" onmouseover="test';
    for (const html of [
      getPasswordResetHtml(unsafe, unsafe, "Alice", site),
      getEmailVerificationHtml(unsafe, "Alice", site),
      getEmailChangeHtml(unsafe, "Alice", site),
      getEmailAddHtml(unsafe, "Alice", site),
    ]) {
      assert.ok(!html.includes('" onmouseover="'));
      assert.ok(html.includes("token=&quot; onmouseover=&quot;test"));
    }
  });

  it("keeps the change notice informational and the new address masked", () => {
    const newEmail = "alice@example.test";
    const masked = maskEmail(newEmail);
    const changedAt = "Tue, 10 Nov 2026 05:00:00 GMT";
    const html = getEmailChangedNoticeHtml(masked, name, site, changedAt);
    const text = getEmailChangedNoticeText(masked, name, site, changedAt);
    for (const message of [html, text]) {
      assert.ok(message.includes(masked));
      assert.ok(!message.includes(newEmail));
      assert.ok(message.includes(changedAt));
      assert.ok(message.includes("Every sign-in on the account has been ended."));
      assert.ok(message.includes("contact your instance administrator as soon as possible"));
    }
    assert.ok(!html.includes(name));
    assert.ok(html.includes("&lt;img"));
    assert.deepEqual(
      [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]),
      ["https://refract.chat", "https://refract.chat"],
      "only static brand links appear in the notice",
    );
    const injected = getEmailChangedNoticeHtml(name, name, name, name);
    assert.ok(!injected.includes(name), "all notice fields are escaped");
  });
});
