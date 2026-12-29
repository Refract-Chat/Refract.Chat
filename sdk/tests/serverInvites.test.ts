import assert from "node:assert/strict";
import { RESTClient } from "../src/client.js";
import { ServerEndpoint } from "../src/endpoints/server.js";
import { inviteLinkUrl, parseInviteLink, parseInviteUrl, parseMessageInvites } from "../src/serverInvites.js";

const own = "https://chat.example/";

describe("invite links", () => {
  it("builds the address a link opens at", () => {
    assert.equal(inviteLinkUrl("Ab3dE5gH7j", own), "https://chat.example/invite/Ab3dE5gH7j");
    assert.equal(inviteLinkUrl("a/b?c", "https://x.test//"), "https://x.test/invite/a%2Fb%3Fc");
  });

  it("reads an entered link, path or code, and names another instance's", () => {
    const here = { code: "Ab3dE5gH7j", instance: null };
    for (const input of ["Ab3dE5gH7j", "/invite/Ab3dE5gH7j", " https://CHAT.example/invite/Ab3dE5gH7j "])
      assert.deepEqual(parseInviteLink(input, own), here);
    assert.deepEqual(parseInviteLink("https://other.example:9443/invite/Ab3dE5gH7j", own), {
      code: "Ab3dE5gH7j",
      instance: "other.example:9443",
    });
    assert.equal(parseInviteLink("not a link", own), null);
  });

  it("takes only a whole invite address in a message for an invite", () => {
    assert.deepEqual(parseInviteUrl("https://chat.example/invite/Ab3dE5gH7j", own), {
      code: "Ab3dE5gH7j",
      instance: null,
    });
    for (const href of [
      "Ab3dE5gH7j",
      "https://chat.example/invite/short",
      "https://chat.example/docs/invite/Ab3dE5gH7j",
      "https://chat.example/invite/Ab3dE5gH7j/settings",
      "https://chat.example/?next=/invite/Ab3dE5gH7j",
    ])
      assert.equal(parseInviteUrl(href, own), null, href);
  });

  it("finds the invites in a message, leaving code, spoilers and labelled links alone", () => {
    const url = "https://chat.example/invite/Ab3dE5gH7j";
    const found = parseMessageInvites(`come to ${url}!`, own);
    assert.deepEqual(
      found.map(({ code, instance, start, end }) => [code, instance, start, end]),
      [["Ab3dE5gH7j", null, 8, 8 + url.length]],
    );
    assert.deepEqual(parseMessageInvites(`\`${url}\` ||${url}|| [here](${url})`, own), []);
  });

  it("invites a friend with a new single-use link in a direct message, every time", async () => {
    const posts: [string, unknown][] = [];
    const client = {
      post: async (path: string, body: unknown) => {
        posts.push([path, body]);
        return { channel: { id: 9 }, link: { code: `Ab3dE5gH7${posts.length}` }, message: { id: 1 } };
      },
    } as unknown as RESTClient;
    const servers = new ServerEndpoint(client);
    await servers.sendInvite(4, "user:chat.example:friend", "https://other.example");
    await servers.sendInvite(4, "user:chat.example:friend", "https://other.example");
    assert.deepEqual(posts.slice(0, 3), [
      ["/channel/private", { userGuids: ["user:chat.example:friend"] }],
      ["/server/4/invite-links", { expiresInSeconds: 604800, maxUses: 1 }],
      ["/message/channel/9", { content: "https://other.example/invite/Ab3dE5gH72" }],
    ]);
    assert.deepEqual(posts[5], ["/message/channel/9", { content: "https://other.example/invite/Ab3dE5gH75" }]);
  });
});
