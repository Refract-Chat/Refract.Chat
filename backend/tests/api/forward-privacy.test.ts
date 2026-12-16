import assert from "node:assert/strict";
import http from "node:http";
import { createTestServer, createTestUser, apiFetch, befriend } from "../helpers";

describe("forwarded message privacy", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => {
    httpServer.close();
  });

  it("does not reveal later private edits through a forwarded preview", async () => {
    const author = await createTestUser("forward-author@test.com");
    const sender = await createTestUser("forward-sender@test.com");
    const recipient = await createTestUser("forward-recipient@test.com");
    const channels: number[] = [];
    for (const peer of [author, recipient]) {
      await befriend(sender.id, peer.id);
      const { res, json } = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: sender.token,
        body: { userGuids: [peer.guid] },
      });
      assert.strictEqual(res.status, 200);
      channels.push(json.channel.id);
    }
    const [source, target] = channels;
    const { json: original } = await apiFetch(baseUrl, `/message/channel/${source}`, {
      method: "POST",
      token: author.token,
      body: { content: "shared snapshot" },
    });
    const { res: forwarded, json: copy } = await apiFetch(
      baseUrl,
      `/message/channel/${source}/${original.message.id}/forward`,
      {
        method: "POST",
        token: sender.token,
        body: { targetChannelId: target },
      },
    );
    assert.strictEqual(forwarded.status, 200, JSON.stringify(copy));
    const { res: edited } = await apiFetch(baseUrl, `/message/channel/${source}/${original.message.id}`, {
      method: "PATCH",
      token: author.token,
      body: { content: "private edit after forwarding" },
    });
    assert.strictEqual(edited.status, 200);
    const { res: denied } = await apiFetch(baseUrl, `/message/channel/${source}`, { token: recipient.token });
    assert.strictEqual(denied.status, 403);
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${target}`, { token: recipient.token });
    assert.strictEqual(res.status, 200);
    const message = json.items.find((item: any) => item.id === copy.message.id);
    assert.strictEqual(message.content, "shared snapshot");
    assert.strictEqual(message.forwardedFrom.content, "shared snapshot");
    assert.ok(!JSON.stringify(json).includes("private edit after forwarding"));
  });
});
