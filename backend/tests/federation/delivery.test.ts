import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { SocketEventType, type IFederationActivity } from "@refract-chat/sdk";

import FederationAvailability from "../../src/federation/availability";
import FederationClient, { FederationRequestError } from "../../src/federation/client";
import FederationDelivery from "../../src/federation/delivery";
import Outbox, { createActivity } from "../../src/federation/outbox";
import FederationShadows from "../../src/federation/shadows";
import { setTransportForTests } from "../../src/federation/transport";
import redisStorage from "../../src/redis/redis";
import ChannelService from "../../src/services/channel";
import MessageService from "../../src/services/message";
import SocketService from "../../src/services/socket";
import UserService from "../../src/services/user";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  captureFederation,
  enableFederation,
  resetFederationStubs,
  stubWellKnownFetches,
  wellKnown,
} from "./fixtures";

describe("federation: delivery tracking", () => {
  const emitToUser = SocketService.emitToUser;
  let httpServer: http.Server;
  let baseUrl: string;
  let remote: FakeInstance;
  let alice: { id: number; guid: string; token: string };
  let carol: { id: number; guid: string; token: string };
  let dm: any;
  let message: any;
  let told: any[];

  /** A delivery of alice's message to the other instance, as the outbox queues it. */
  const job = (activity?: IFederationActivity) => ({
    domain: remote.domain,
    activity: activity ?? createActivity("message.deleted", { messageGuid: message.guid, channelGuid: dm.guid }),
    subject: { kind: "message" as const, id: message.id, channelId: dm.id, userId: alice.id },
  });
  /** The other instance answers each delivery this way. */
  const answer = (respond: (activity: IFederationActivity) => any) =>
    setTransportForTests({ deliver: async (_domain, [activity]) => respond(activity) });
  const down = () =>
    answer(() => {
      throw new FederationRequestError(remote.domain, 502, "federation_instance_unreachable", "down", true);
    });
  /** What admins see as having a problem at the other instance. */
  const issues = () => redisStorage.federation.listIssues(remote.domain);
  /** Where alice's message stands for her, by instance. */
  const viewing = async () => (await redisStorage.federation.getDeliveries("message", [message.id])).get(message.id);
  /** alice's message as someone in the conversation loads it. */
  const loaded = async (token: string) => {
    const { json } = await apiFetch(baseUrl, `/message/channel/${dm.id}`, { token });
    return json.items.find((item: any) => item.id === message.id);
  };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("deliveries.example").register();
    await remote.row.update({ lastSeenAt: new Date() });
    alice = await createTestUser(`delivery-${Date.now()}@test.com`);
    carol = await createTestUser(`delivery-carol-${Date.now()}@test.com`);
    const bob = await FederationShadows.upsertUser(remote.row, remote.user("bob"));
    captureFederation();
    dm = await ChannelService.createPrivateChannel([alice.id, carol.id, bob!]);
    message = await MessageService.create({ channelId: dm.id, createdBy: alice.id, content: "hello" });
    told = [];
    SocketService.emitToUser = async (userId: number, event: string, data: any) => {
      if (event === SocketEventType.FEDERATION_DELIVERY_UPDATED) told.push({ userId, ...data });
    };
  });

  afterEach(() => {
    SocketService.emitToUser = emitToUser;
    resetFederationStubs();
  });

  after(() => httpServer.close());

  it("shows the sender a delivery that works on its way and then delivered, keeping nothing for admins", async () => {
    answer((activity) => [{ id: activity.id, status: "queued" }]);
    const { activity, subject } = job();
    await Outbox.publish(activity, [remote.domain], subject);
    assert.deepEqual(
      told.map((update) => update.state),
      ["pending", "delivered"],
    );
    assert.deepEqual(await issues(), []);
    // the same after a reload
    const shown = await loaded(alice.token);
    assert.equal(shown.delivery.length, 1);
    assert.equal(shown.delivery[0].state, "delivered");
    assert.equal(shown.delivery[0].domain, remote.domain);
  });

  it("shows where a message stands to whoever sent it and instance admins, not to others", async () => {
    // its delivery still on its way
    await FederationDelivery.pending({
      domain: remote.domain,
      key: "k",
      activityType: "message.created",
      subject: job().subject,
      job: {},
    });
    assert.equal((await loaded(alice.token)).delivery[0].state, "pending");
    assert.equal((await loaded(carol.token)).delivery, undefined);
    await UserService.setInstanceRole(carol.id, "ADMIN");
    assert.equal((await loaded(carol.token)).delivery[0].state, "pending");
  });

  it("tells the sender at once that it is being retried, and when it arrives after all", async () => {
    const activity = createActivity("message.deleted", { messageGuid: message.guid, channelGuid: dm.guid });
    down();
    await assert.rejects(Outbox.process(job(activity)));
    assert.equal((await viewing())?.[remote.domain].state, "retrying");
    assert.equal(told[0].state, "retrying");
    // admins see when it is tried next
    const [issue] = await issues();
    assert.equal(issue.state, "retrying");
    assert.ok(issue.nextAt && issue.nextAt > Date.now());

    answer((activity) => [{ id: activity.id, status: "queued" }]);
    // the queue's next try of the same job
    await Outbox.process({ ...job(activity), attempt: 1 });
    assert.equal((await viewing())?.[remote.domain].state, "delivered");
    assert.deepEqual(await issues(), []);
    assert.equal(told.at(-1).state, "delivered");
  });

  it("keeps a refusal for the sender, on the message they load", async () => {
    answer((activity) => [{ id: activity.id, status: "rejected", reason: "no" }]);
    await Outbox.process(job());
    const [issue] = await issues();
    assert.equal(issue.state, "failed");
    assert.equal(issue.code, "federation_remote_rejected");
    assert.equal(issue.subject?.userId, alice.id);

    const shown = await loaded(alice.token);
    assert.equal(shown.delivery[0].state, "failed");
    assert.equal(shown.delivery[0].domain, remote.domain);
  });

  it("records a delivery that failed every retry", async () => {
    await Outbox.giveUp(job(), new Error("down"));
    const [issue] = await issues();
    assert.equal(issue.state, "failed");
    assert.equal(issue.code, "federation_instance_unreachable");
    assert.equal(told[0].state, "failed");
  });

  it("doesn't mark an instance unreachable for one failure after a quiet spell", async () => {
    await remote.row.update({ lastSeenAt: new Date(Date.now() - 60 * 60 * 1000) });
    down();
    await assert.rejects(Outbox.process(job()));
    await remote.row.reload();
    assert.equal(remote.row.status, "available");
    assert.equal((await issues())[0].state, "retrying");
  });

  it("marks an instance unreachable, holds what is sent to it, and sends it once it is back", async () => {
    // nothing has got through to it for an hour
    await redisStorage.client.set(`federation:failing-since:${remote.row.id}`, String(Date.now() - 60 * 60 * 1000));
    down();
    await Outbox.process(job());
    await remote.row.reload();
    assert.equal(remote.row.status, "unavailable");
    assert.equal((await issues())[0].state, "unavailable");
    assert.equal(await redisStorage.federation.parkedCount(remote.domain), 1);

    const delivered: string[] = [];
    answer((activity) => {
      delivered.push(activity.id);
      return [{ id: activity.id, status: "queued" }];
    });
    // its file reads, and it answers when asked whether it is there
    FederationClient.setRequesterForTests(async () => ({ success: true }));
    const { restore } = stubWellKnownFetches({ [remote.domain]: wellKnown(remote.domain, remote.publicKeyB64) });
    try {
      assert.equal(await FederationAvailability.probe(remote.row), true);
    } finally {
      restore();
    }
    await remote.row.reload();
    assert.equal(remote.row.status, "available");
    assert.equal(delivered.length, 1);
    assert.deepEqual(await issues(), []);
    assert.equal(told.at(-1).state, "delivered");
  });

  describe("when an instance stops and starts answering", () => {
    /** It gave no answer at all: no connection, or its proxy answering for it. */
    const noAnswer = () =>
      new FederationRequestError(remote.domain, 502, "federation_instance_unreachable", "no answer", true, true);
    const delivers = () => answer((activity) => [{ id: activity.id, status: "queued" }]);
    /** How it answers when asked whether it is there; anything else asked of it fails the test. */
    const asked = (respond: (domain: string) => unknown) => {
      const calls: string[] = [];
      FederationClient.setRequesterForTests(async (domain, method, path) => {
        assert.deepEqual([method, path], ["GET", "/ping"]);
        calls.push(domain);
        return respond(domain);
      });
      return calls;
    };
    /** Something waits for it, as when a delivery was parked. */
    const park = () => redisStorage.federation.park(remote.domain, job());
    const parked = () => redisStorage.federation.parkedCount(remote.domain);
    const nextCheck = () => redisStorage.federation.nextProbeAt(remote.domain);

    it("asks one that gave no answer again soon, and leaves one that answered with an error to the retries", async () => {
      answer(() => {
        throw noAnswer();
      });
      await assert.rejects(Outbox.process(job()));
      const due = await nextCheck();
      assert.ok(due && due > Date.now() && due <= Date.now() + 2000);

      // an error of its own says it is there: asking whether it is would tell us nothing
      await redisStorage.federation.clearProbe(remote.domain);
      down();
      await assert.rejects(Outbox.process(job()));
      assert.equal(await nextCheck(), null);
    });

    it("sends what was parked the moment it answers anything, and has it available again", async () => {
      await remote.row.update({ status: "unavailable", unavailableSince: new Date() });
      await Outbox.process(job());
      assert.equal(await parked(), 1);

      delivers();
      await FederationAvailability.reached(remote.row);
      await remote.row.reload();
      assert.equal(remote.row.status, "available");
      assert.equal(await parked(), 0);
      assert.equal(told.at(-1).state, "delivered");
    });

    it("sends what waits when a check gets through, but only a delivery getting through ends the run of failures", async () => {
      const failing = `federation:failing-since:${remote.row.id}`;
      // nothing has got through to it for an hour
      await redisStorage.client.set(failing, String(Date.now() - 60 * 60 * 1000));
      answer(() => {
        throw noAnswer();
      });
      await Outbox.process(job());
      assert.equal((await remote.row.reload()).status, "unavailable");

      // it answers when asked whether it is there, yet still drops what is sent
      asked(() => ({ success: true }));
      assert.equal(await FederationAvailability.ping(remote.domain), true);
      // what waited was tried and waits again, rather than using up its retries against it
      assert.equal(await parked(), 1);
      assert.equal((await remote.row.reload()).status, "unavailable");
      assert.ok(await redisStorage.client.get(failing));

      delivers();
      assert.equal(await FederationAvailability.ping(remote.domain), true);
      assert.equal(await parked(), 0);
      assert.equal((await remote.row.reload()).status, "available");
      // the delivery itself went through the transport here; an answer to a request of ours ends the run
      await FederationAvailability.reached(remote.row);
      assert.equal(await redisStorage.client.get(failing), null);
    });

    it("checks one that something waits for, less often each time, until it answers; then stops", async () => {
      await park();
      await redisStorage.federation.armProbe(remote.domain);
      const first = (await nextCheck())!;

      const calls = asked(() => {
        throw noAnswer();
      });
      // not before it is due
      await FederationAvailability.probeWaiting(first - 1);
      assert.equal(calls.length, 0);
      await FederationAvailability.probeWaiting(first);
      assert.equal(calls.length, 1);
      const second = (await nextCheck())!;
      assert.ok(second - Date.now() > first - Date.now());
      assert.equal(await parked(), 1);

      // it answers: what waited goes
      delivers();
      const answers = asked(() => ({ success: true }));
      await FederationAvailability.probeWaiting(second);
      assert.equal(answers.length, 1);
      assert.equal(await parked(), 0);
      assert.equal(told.at(-1).state, "delivered");

      // looked at once more in case it didn't go; nothing waits, so it isn't asked and the checks end
      const third = (await nextCheck())!;
      assert.ok(third);
      await FederationAvailability.probeWaiting(third);
      assert.equal(answers.length, 1);
      assert.equal(await nextCheck(), null);
    });

    it("leaves one marked unreachable to the slower checks", async () => {
      await remote.row.update({ status: "unavailable", unavailableSince: new Date() });
      await park();
      await redisStorage.federation.armProbe(remote.domain);
      const calls = asked(() => ({ success: true }));
      await FederationAvailability.probeWaiting((await nextCheck())!);
      assert.equal(calls.length, 0);
      assert.equal(await nextCheck(), null);
      assert.equal(await parked(), 1);
    });

    it("checks one that has been in touch, and sends nothing on its word alone", async () => {
      await park();
      // it reached us, but we still can't reach it
      const unanswered = asked(() => {
        throw noAnswer();
      });
      await FederationAvailability.heardFrom(remote.row);
      assert.equal(unanswered.length, 1);
      assert.equal(await parked(), 1);

      // however often it is in touch, it is asked only every few seconds
      await FederationAvailability.heardFrom(remote.row);
      assert.equal(unanswered.length, 1);

      delivers();
      await redisStorage.federation.releaseThrottle(`check-soon:${remote.domain}`);
      const answered = asked(() => ({ success: true }));
      await FederationAvailability.heardFrom(remote.row);
      assert.equal(await parked(), 0);

      // with nothing waiting for it, it isn't asked at all
      await redisStorage.federation.releaseThrottle(`check-soon:${remote.domain}`);
      await FederationAvailability.heardFrom(remote.row);
      assert.equal(answered.length, 1);
    });

    it("has a request from it checked, through the federation API", async () => {
      await park();
      delivers();
      const calls = asked(() => ({ success: true }));
      const origin = baseUrl.replace(/\/api\/v1$/, "");
      const { res } = await remote.send(origin, "GET", "/ping");
      assert.equal(res.status, 200);
      assert.deepEqual(calls, [remote.domain]);
      assert.equal(await parked(), 0);
    });

    it("tells the instances it talks to that it is up, and sends what waited for those that answer", async () => {
      const silent = await new FakeInstance("silent.example").register();
      const waiting = await new FakeInstance("waiting.example").register();
      await waiting.row.update({ trust: "pending" });
      await park();
      delivers();
      const calls = asked((domain) => {
        if (domain === silent.domain) throw noAnswer();
        return { success: true };
      });
      assert.equal(await FederationAvailability.announce(), 1);
      // not the one still waiting for an admin here
      assert.deepEqual([...calls].sort(), [remote.domain, silent.domain].sort());
      assert.equal(await parked(), 0);
    });
  });

  it("finds what an instance held for its admin arrived once it answers us", async () => {
    answer((activity) => [{ id: activity.id, status: "held" }]);
    await Outbox.process(job());
    assert.equal((await issues())[0].state, "held");

    // still waiting: it refuses our signed lookup
    captureFederation(() => {
      throw new FederationRequestError(remote.domain, 403, "federation_remote_pending", "waiting", false);
    });
    await FederationAvailability.probeHeld();
    assert.equal((await issues()).length, 1);

    // approved: a lookup of nobody is "not found"
    captureFederation(() => {
      throw new FederationRequestError(remote.domain, 404, "user_not_found", "no", false);
    });
    await FederationAvailability.probeHeld();
    assert.deepEqual(await issues(), []);
    assert.equal(told.at(-1).state, "delivered");
  });

  it("lets an admin list, retry and dismiss what failed", async () => {
    const admin = await createTestUser(`delivery-admin-${Date.now()}@test.com`);
    await UserService.setInstanceRole(admin.id, "ADMIN");
    answer((activity) => [{ id: activity.id, status: "rejected", reason: "no" }]);
    await Outbox.process(job());
    await Outbox.process({ domain: remote.domain, snapshot: { kind: "channel", id: dm.id } });

    const path = `/admin/federation/instances/${remote.row.id}`;
    const overview = await apiFetch(baseUrl, "/admin/federation", { token: admin.token });
    const listed = overview.json.instances.find((instance: any) => instance.domain === remote.domain);
    assert.equal(listed.issues, 2);

    const page = await apiFetch(baseUrl, `${path}/issues`, { token: admin.token });
    assert.equal(page.json.total, 2);
    assert.equal(page.json.issues.length, 2);
    assert.equal(page.json.issues[0].job, undefined);
    const ofMessage = page.json.issues.find((issue: any) => issue.kind === "message");
    assert.equal(ofMessage.subjectId, message.id);

    // sent again, it arrives, and its problem goes
    answer((activity) => [{ id: activity.id, status: "queued" }]);
    const retried = await apiFetch(baseUrl, `${path}/issues/retry`, {
      method: "POST",
      token: admin.token,
      body: { keys: [ofMessage.key] },
    });
    assert.equal(retried.json.count, 1);
    assert.deepEqual(
      (await issues()).map((issue) => issue.subject),
      [undefined],
    );

    const dismissed = await apiFetch(baseUrl, `${path}/issues/dismiss`, { method: "POST", token: admin.token });
    assert.equal(dismissed.json.count, 1);
    assert.deepEqual(await issues(), []);
  });

  it("drops month-old problems with nobody to tell, and keeps a sender's", async () => {
    answer((activity) => [{ id: activity.id, status: "rejected", reason: "no" }]);
    await Outbox.process(job());
    await Outbox.process({ domain: remote.domain, snapshot: { kind: "channel", id: dm.id } });
    for (const issue of await issues()) {
      await redisStorage.federation.setIssue(remote.domain, {
        ...issue,
        lastAt: Date.now() - 31 * 24 * 60 * 60 * 1000,
      });
    }
    assert.equal(await FederationDelivery.prune(), 1);
    assert.equal((await issues())[0].subject?.kind, "message");
  });
});
