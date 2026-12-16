import assert from "node:assert/strict";

import { describe, it } from "mocha";

import { LiveEndpoint } from "../src/endpoints/live";
import { MediaEndpoint } from "../src/endpoints/media";
import { MessageEndpoint } from "../src/endpoints/message";
import { ReadEndpoint } from "../src/endpoints/read";
import { CLIENT_KIND_HEADER, ClientKind, MediaType, parseClientKind } from "../src/types/index";
import { RESTClient } from "../src/client";
import { isPollOpen, normalizePollInput } from "../src/polls";

describe("sdk endpoints", () => {
  it("sends file bytes separately from metadata without base64 or a JSON body", async () => {
    const file = new Blob([new Uint8Array([0, 128, 255])], { type: "application/octet-stream" });
    const calls: any[] = [];
    const endpoint = new MediaEndpoint({
      post: async (...args: any[]) => {
        calls.push(args);
        return { success: true, media: { id: 1 } };
      },
    } as any);
    const response = await endpoint.uploadMediaFile({
      mediaType: MediaType.MESSAGE_ATTACHMENT,
      file,
      filename: "notes & details.txt",
    });
    assert.equal(response.media.id, 1);
    assert.equal(calls[0][0], "/media/pending");
    assert.equal(calls[0][1], file);
    const { transformRequest, ...config } = calls[0][2];
    assert.deepEqual(config, {
      headers: { "Content-Type": "application/octet-stream" },
      params: { mediaType: MediaType.MESSAGE_ATTACHMENT, filename: "notes & details.txt", mimeType: file.type },
    });
    // the body goes to the request layer as it is, never through axios's JSON encoding
    assert.equal(transformRequest.length, 1);
    assert.equal(transformRequest[0](file), file);
  });
  it("downloads private attachments only through the configured API with cancellation", async () => {
    const signal = new AbortController().signal;
    const calls: any[] = [];
    const blob = new Blob(["private"]);
    const endpoint = new MediaEndpoint({
      get: async (...args: any[]) => {
        calls.push(args);
        return blob;
      },
    } as any);
    const guids = [
      "media:dev.refract.chat:73868a7a-9818-4b29-a731-118054bd5248",
      "media:dev.refract.chat:8778:73868a7a-9818-4b29-a731-118054bd5248",
      "media:localhost:8878:73868a7a-9818-4b29-a731-118054bd5248",
    ];
    for (const guid of guids) {
      assert.strictEqual(await endpoint.downloadAttachment(`/api/v1/media/message_attachment/${guid}`, signal), blob);
    }
    assert.deepStrictEqual(
      calls,
      guids.map((guid) => [`/media/message_attachment/${guid}`, { responseType: "blob", signal }]),
    );
  });
  it("rejects invalid attachment URLs without making a REST call", async () => {
    const calls: any[] = [];
    const endpoint = new MediaEndpoint({
      get: async (...args: any[]) => {
        calls.push(args);
        return new Blob(["private"]);
      },
    } as any);
    const guid = "media:dev.refract.chat:73868a7a-9818-4b29-a731-118054bd5248";
    const url = `/api/v1/media/message_attachment/${guid}`;
    for (const invalidUrl of [
      "",
      "https://external.example/file",
      "//external.example/file",
      `https://external.example${url}`,
      `https://dev.refract.chat${url}`,
      `//external.example${url}`,
      url.slice(1),
      url.replace("/api/v1", ""),
      url.replace("/api/v1", "/api/v2"),
      url.replace("message_attachment", "user_icon"),
      url.replace("/media/message_attachment", "/user/message_attachment"),
      url.replace("media:dev", "user:dev"),
      url.replace(guid, "media:test"),
      url.replace(guid, "media:73868a7a-9818-4b29-a731-118054bd5248"),
      url.replace(guid, "media:dev.refract.chat:not-a-uuid"),
      url.replace(guid, ""),
      url.replace("dev.refract.chat", "dev.refract.chat:invalid"),
      url.replace("dev.refract.chat", "dev.refract.chat:123456"),
      "/api/v1/media/message_attachment/../user",
      `/api/v1/media/message_attachment/../message_attachment/${guid}`,
      `/api/v1/media/message_attachment/%2e%2e%2f${guid}`,
      `/api/v1/media/message_attachment/${encodeURIComponent(guid)}`,
      `${url}/../user`,
      `${url}\\..\\user`,
      `${url}/`,
      `${url}.png`,
      `${url}?token=x`,
      `${url}#fragment`,
      `${url}?`,
      `${url}#`,
      `${url}\n`,
      `${url}\r\n`,
      ` ${url}`,
      `${url} `,
    ]) {
      await assert.rejects(endpoint.downloadAttachment(invalidUrl), /Invalid attachment URL/, invalidUrl);
      assert.strictEqual(calls.length, 0, invalidUrl);
    }
  });
  it("reads the calls in every server the user is in from one endpoint", async () => {
    const calls: any[] = [];
    const endpoint = new LiveEndpoint({
      get: async (...args: any[]) => {
        calls.push(args);
        return { success: true, channels: [] };
      },
    } as any);
    await endpoint.getServersLiveData();
    assert.deepStrictEqual(calls, [["/live/servers", { timeout: 15_000 }]]);
  });
  it("names the mobile app on every request once it says so, and nothing else", () => {
    const client = new RESTClient();
    const headers = () => (client as any).client.defaults.headers.common;
    assert.equal(headers()[CLIENT_KIND_HEADER], undefined);
    client.setClientKind(ClientKind.MOBILE);
    assert.equal(headers()[CLIENT_KIND_HEADER], "mobile");
    client.setClientKind(ClientKind.DESKTOP);
    assert.equal(headers()[CLIENT_KIND_HEADER], undefined);

    assert.equal(parseClientKind("mobile"), "mobile");
    for (const value of ["desktop", "Mobile", "", undefined, null, ["mobile"], 1]) {
      assert.equal(parseClientKind(value), "desktop", String(value));
    }
  });
  describe("MessageEndpoint.getMessagesAround", () => {
    it("builds url for a specific message", async () => {
      let requestedUrl = "";

      const endpoint = new MessageEndpoint({
        get: async (url: string) => {
          requestedUrl = url;
          return {
            success: true,
            items: [],
            newestTimestamp: 0,
            oldestTimestamp: 0,
          };
        },
      } as any);

      await endpoint.getMessagesAround(12, 345);

      assert.strictEqual(requestedUrl, "/message/channel/12/around/345");
    });
  });

  describe("polls", () => {
    const recorder = () => {
      const calls: any[] = [];
      const record =
        (method: string) =>
        async (...args: any[]) => {
          calls.push([method, ...args]);
          return { success: true };
        };
      return { calls, client: { post: record("post"), put: record("put") } as any };
    };

    it("posts, votes on and ends polls under the message they belong to", async () => {
      const { calls, client } = recorder();
      const endpoint = new MessageEndpoint(client);
      const poll = {
        question: "Lunch?",
        options: ["Tacos", "Ramen"],
        allowMultiple: false,
        chartType: "pie" as const,
        durationSeconds: 3600,
      };

      await endpoint.createPoll(4, poll);
      await endpoint.votePoll(4, 56, [2]);
      await endpoint.votePoll(4, 56, []);
      await endpoint.endPoll(4, 56);

      assert.deepStrictEqual(calls, [
        ["post", "/message/channel/4/poll", poll],
        ["put", "/message/channel/4/56/poll/votes", { optionIds: [2] }],
        ["put", "/message/channel/4/56/poll/votes", { optionIds: [] }],
        ["post", "/message/channel/4/56/poll/end"],
      ]);
    });

    it("fills in what a poll leaves out, and says what is wrong with one", () => {
      const tidy = normalizePollInput({ question: " Lunch? ", options: ["Tacos", " ", "Ramen  bowl"] });
      assert.deepStrictEqual(tidy, {
        ok: true,
        poll: {
          question: "Lunch?",
          options: ["Tacos", "Ramen bowl"],
          allowMultiple: false,
          chartType: "bar",
          durationSeconds: 24 * 60 * 60,
        },
      });

      const refused = normalizePollInput({ question: "Lunch?", options: ["Tacos", "TACOS"] });
      assert.deepStrictEqual(refused, { ok: false, message: "Each answer must be different." });
      assert.strictEqual(normalizePollInput(null).ok, false);
    });

    it("is open until the moment it ends", () => {
      const endsAt = "2026-10-01T12:00:00.000Z";
      assert.strictEqual(isPollOpen({ endsAt }, Date.parse(endsAt) - 1), true);
      assert.strictEqual(isPollOpen({ endsAt }, Date.parse(endsAt)), false);
      assert.strictEqual(isPollOpen({ endsAt: "not a date" }), false);
    });
  });

  describe("ReadEndpoint error propagation", () => {
    it("rethrows the original error from updateReadPosition", async () => {
      const expected = new Error("upstream update error");
      const endpoint = new ReadEndpoint({
        post: async () => {
          throw expected;
        },
      } as any);

      await assert.rejects(
        () => endpoint.updateReadPosition(1, 2),
        (error: unknown) => error === expected,
      );
    });

    it("rethrows the original error from getReadState", async () => {
      const expected = new Error("upstream get error");
      const endpoint = new ReadEndpoint({
        get: async () => {
          throw expected;
        },
      } as any);

      await assert.rejects(
        () => endpoint.getReadState(1),
        (error: unknown) => error === expected,
      );
    });
  });

  describe("MediaEndpoint.uploadMedia", () => {
    it("posts the unified media upload payload", async () => {
      let requestedUrl = "";
      let requestedBody: any = null;

      const endpoint = new MediaEndpoint({
        post: async (url: string, body: any) => {
          requestedUrl = url;
          requestedBody = body;
          return {
            success: true,
            media: {
              id: 42,
              guid: "media:test",
              url: "http://example.test/uploads/user_icon/media:test.png",
            },
          };
        },
      } as any);

      const response = await endpoint.uploadMedia({
        mediaType: MediaType.USER_ICON,
        fileBase64: "data:image/png;base64,AAAA",
        filename: "icon.png",
      });

      assert.strictEqual(requestedUrl, "/media/pending");
      assert.deepStrictEqual(requestedBody, {
        mediaType: "user_icon",
        file: "data:image/png;base64,AAAA",
        filename: "icon.png",
      });
      assert.strictEqual(response.media.id, 42);
    });
  });
});
