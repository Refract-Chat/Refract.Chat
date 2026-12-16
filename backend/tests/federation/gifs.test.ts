import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { gifMediaUrl, parseGifs } from "@refract-chat/sdk";

import database from "../../models";
import { buildContentSecurityPolicy } from "../../src/lib/contentSecurityPolicy";
import FederationMessages from "../../src/federation/messages";
import { createTestServer } from "../helpers";
import { enableFederation, FakeInstance, LOCAL, resetFederationStubs } from "./fixtures";

describe("federation: gifgooder GIFs", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let remote: FakeInstance;
  const token = "<gif:gifgooder@gifs.library.example/reactions/face.webp:20x10>";

  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("gif-source.example").register();
  });
  afterEach(resetFederationStubs);

  it("relays the token unchanged, and it loads from the gifgooder host it names", async () => {
    const author = await database.User.create({
      guid: remote.userGuid(),
      username: "gif-author@gif-source.example",
      instanceId: remote.row.id,
    });
    const channel = await database.Channel.create({ guid: `channel:${LOCAL}:${randomUUID()}`, type: "DM" });
    const message = await database.Message.create({
      guid: `message:${LOCAL}:${randomUUID()}`,
      channelId: channel.id,
      createdBy: author.id,
      content: `look ${token}`,
    });
    const [wire] = await FederationMessages.toWire([message]);
    assert.equal(wire.content, `look ${token}`);
    const received = await FederationMessages.contentFromWire(wire.content, "channel-owner.example");
    assert.equal(received, `look ${token}`);
    assert.equal(gifMediaUrl(parseGifs(received)[0]), "https://gifs.library.example/media-files/reactions/face.webp");
  });

  it("lets the page load images from any https host, without opening connect-src to them", () => {
    const directive = (name: string) =>
      buildContentSecurityPolicy(null)
        .split(";")
        .find((part) => part.trim().startsWith(name))!
        .trim()
        .split(" ");
    assert.ok(directive("img-src").includes("https:"));
    assert.ok(!directive("connect-src").includes("https:"));
  });
});
