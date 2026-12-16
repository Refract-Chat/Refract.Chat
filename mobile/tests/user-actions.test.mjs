import assert from "node:assert/strict";
import { test } from "node:test";
import { serverPermissions } from "@refract-chat/sdk";
import { relationshipWith, userActionPermissions } from "../src/lib/userActions.ts";

const actor = { id: 10, instanceRole: "MEMBER" };
const role = (id, position, permissions = [], systemKey = null) => ({
  id,
  position,
  systemKey,
  serverPermissionMask: permissions.reduce((mask, name) => mask | serverPermissions[name], 0n).toString(16),
});
const member = (userId, roles = [], isBot = false) => ({ userId, user: { id: userId, isBot }, roles });
const server = (...members) => ({ id: 1, createdBy: 1, members });
const moderator = role(2, 20, ["manage_members", "ban_members", "timeout_members", "manage_nicknames", "assign_roles"]);
const regular = role(3, 40);
const admin = role(4, 10, ["server_admin"]);

test("relationship actions use user identity, not a matching friendship row ID", () => {
  const relationships = {
    friends: [
      { id: 25, initiatorId: 10, recipientId: 11 },
      { id: 80, user: { id: 25 } },
    ],
    incoming: [{ id: 81, initiatorId: 25, recipientId: 10 }],
    outgoing: [{ id: 82, initiatorId: 10, recipientId: 26 }],
    blocked: [{ id: 83, initiatorId: 10, recipientId: 27 }],
  };
  assert.deepEqual(relationshipWith(relationships, 25), {
    friend: relationships.friends[1],
    incoming: relationships.incoming[0],
    outgoing: undefined,
    blocked: undefined,
  });
  assert.equal(relationshipWith(relationships, 27).blocked.id, 83);
});

test("self, nonmembers and server owners cannot be moderated", () => {
  for (const [space, user, target] of [
    [server(member(10, [moderator])), actor, 10],
    [server(member(20, [regular])), actor, 20],
    [server(member(10, [moderator])), actor, 20],
    [server(member(1, [admin]), member(10, [moderator])), actor, 1],
    [undefined, actor, 20],
    [server(member(20, [regular])), null, 20],
  ]) {
    const allowed = userActionPermissions(space, user, target);
    for (const permission of ["kick", "ban", "timeout", "disconnect"]) {
      assert.equal(allowed[permission], false, `${permission} on ${target}`);
    }
  }
});

test("moderation respects individual grants and protects admins from other members", () => {
  const kickOnly = role(5, 20, ["manage_members"]);
  const space = server(member(1, [admin]), member(10, [kickOnly]), member(20, [regular]), member(30, [admin]));
  const allowed = userActionPermissions(space, actor, 20);
  assert.equal(allowed.kick, true);
  assert.equal(allowed.ban, false);
  assert.equal(allowed.timeout, false);
  const protectedAdmin = userActionPermissions(space, actor, 30);
  assert.equal(protectedAdmin.kick, false);
  assert.equal(protectedAdmin.ban, false);
  assert.equal(protectedAdmin.timeout, false);
  const owner = userActionPermissions(space, { id: 1 }, 30);
  assert.equal(owner.ban, true);
  const ordinaryMember = userActionPermissions(space, { id: 20 }, 10);
  assert.equal(ordinaryMember.kick, false);
  assert.equal(ordinaryMember.ban, false);
});

test("role assignment stays below the actor's highest role and never changes the owner role", () => {
  const space = server(member(1, [admin]), member(10, [moderator]), member(20, [regular]), member(30, [regular], true));
  const allowed = userActionPermissions(space, actor, 20);
  assert.equal(allowed.roles, true);
  assert.equal(allowed.canManageRole(regular), true);
  assert.equal(allowed.canManageRole(moderator), false);
  assert.equal(allowed.canManageRole(admin), false);
  assert.equal(allowed.canManageRole(role(8, 50, [], "owner")), false);
  assert.equal(userActionPermissions(space, actor, 10).roles, false);
  assert.equal(userActionPermissions(space, actor, 30).roles, false);
  assert.equal(userActionPermissions(space, { id: 1 }, 20).canManageRole(admin), true);
});

test("nicknames are editable for self or lower ranked members with the explicit permission", () => {
  const space = server(member(10, [moderator]), member(20, [regular]), member(30, [moderator]));
  assert.equal(userActionPermissions(space, actor, 10).nickname, true);
  assert.equal(userActionPermissions(space, actor, 20).nickname, true);
  assert.equal(userActionPermissions(space, actor, 30).nickname, false);
  assert.equal(userActionPermissions(space, { id: 20 }, 10).nickname, false);
});
