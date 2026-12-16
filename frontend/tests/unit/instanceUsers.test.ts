import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assignableRoles,
  DEFAULT_USER_QUERY,
  isFiltered,
  queryInstanceUsers,
  remoteInstancesOf,
  type InstanceUserQuery,
} from "../../src/lib/instanceRoles.ts";

const users = [
  {
    id: 1,
    username: "alice",
    instanceRole: "USER" as const,
    createdAt: "2026-01-01T00:00:00Z",
    serverCount: 3,
    banCount: 0,
    blockedByCount: 0,
    lastSeenAt: 3000,
  },
  {
    id: 2,
    username: "bob@remote.example",
    instance: "remote.example",
    instanceRole: "USER" as const,
    createdAt: "2026-03-01T00:00:00Z",
    serverCount: 1,
    banCount: 0,
    blockedByCount: 1,
    lastSeenAt: null,
  },
  {
    id: 3,
    username: "carol",
    displayName: "Zed",
    instanceRole: "MOD" as const,
    createdAt: "2026-02-01T00:00:00Z",
    serverCount: 5,
    banCount: 2,
    blockedByCount: 4,
    lastSeenAt: 1000,
  },
  { id: 4, username: "dave", instanceRole: "DENIED" as const },
];
const ids = (list: { id: number }[]) => list.map((user) => user.id);
const query = (patch: Partial<InstanceUserQuery>) => queryInstanceUsers(users, { ...DEFAULT_USER_QUERY, ...patch });

describe("instance user list", () => {
  it("filters by where an account is from", () => {
    assert.deepEqual(ids(query({ origin: "local", sort: "name", direction: "asc" })), [1, 4, 3]);
    assert.deepEqual(ids(query({ origin: "remote" })), [2]);
    assert.deepEqual(ids(query({ origin: "instance:remote.example" })), [2]);
    assert.deepEqual(ids(query({ origin: "instance:elsewhere.example" })), []);
  });

  it("filters by server bans or blocks, and by role, and finds an instance or display name by search", () => {
    assert.deepEqual(ids(query({ flag: "bans" })), [3]);
    assert.deepEqual(ids(query({ flag: "blocked", sort: "name", direction: "asc" })), [2, 3]);
    assert.deepEqual(ids(query({ role: "DENIED" })), [4]);
    assert.deepEqual(ids(query({ search: " Remote.Example " })), [2]);
    assert.deepEqual(ids(query({ search: "zed" })), [3]);
    // every filter has to hold
    assert.deepEqual(ids(query({ flag: "blocked", origin: "local" })), [3]);
  });

  it("orders by name (display name first), either way round", () => {
    assert.deepEqual(ids(query({ sort: "name", direction: "asc" })), [1, 2, 4, 3]);
    assert.deepEqual(ids(query({ sort: "name", direction: "desc" })), [3, 4, 2, 1]);
  });

  it("orders by when they joined, with the undated last in both directions", () => {
    assert.deepEqual(ids(query({ sort: "joined", direction: "desc" })), [2, 3, 1, 4]);
    assert.deepEqual(ids(query({ sort: "joined", direction: "asc" })), [1, 3, 2, 4]);
  });

  it("orders by a count, treating a missing one as none", () => {
    assert.deepEqual(ids(query({ sort: "servers", direction: "desc" })), [3, 1, 2, 4]);
    assert.deepEqual(ids(query({ sort: "bans", direction: "desc" }))[0], 3);
    assert.deepEqual(ids(query({ sort: "blockedBy", direction: "desc" })), [3, 2, 1, 4]);
  });

  it("orders by when they were last seen, with never-seen accounts last in both directions", () => {
    assert.deepEqual(ids(query({ sort: "lastSeen", direction: "desc" })), [1, 3, 2, 4]);
    assert.deepEqual(ids(query({ sort: "lastSeen", direction: "asc" })), [3, 1, 2, 4]);
  });

  it("leaves the list it was given as it was", () => {
    query({ sort: "name", direction: "desc" });
    assert.deepEqual(ids(users), [1, 2, 3, 4]);
  });

  it("says when a filter narrows the list, but not the order", () => {
    assert.equal(isFiltered(DEFAULT_USER_QUERY), false);
    assert.equal(isFiltered({ ...DEFAULT_USER_QUERY, search: "  ", sort: "name", direction: "asc" }), false);
    assert.equal(isFiltered({ ...DEFAULT_USER_QUERY, flag: "bans" }), true);
    assert.equal(isFiltered({ ...DEFAULT_USER_QUERY, origin: "local" }), true);
  });

  it("lists the other instances once each, in order", () => {
    assert.deepEqual(
      remoteInstancesOf([{ instance: "b.example" }, {}, { instance: "a.example" }, { instance: "b.example" }]),
      ["a.example", "b.example"],
    );
  });
});

describe("roles that can be given", () => {
  it("offers every role but admin unless asked", () => {
    assert.deepEqual(assignableRoles([], false), ["MOD", "USER", "NEW", "DENIED"]);
    assert.deepEqual(assignableRoles([{}], true), ["ADMIN", "MOD", "USER", "NEW", "DENIED"]);
  });

  it("only allows or denies someone from another instance, alone or in a group", () => {
    assert.deepEqual(assignableRoles([{ instance: "remote.example" }], true), ["USER", "DENIED"]);
    assert.deepEqual(assignableRoles([{}, { instance: "remote.example" }], false), ["USER", "DENIED"]);
  });
});
