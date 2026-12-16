import assert from "node:assert/strict";

import { describe, it } from "mocha";

import {
  combineServerPermissions,
  combineChannelPermissions,
  mergeAllowDenyPermissions,
  expandServerPermissions,
  normalizeServerPermissions,
  hasServerPermission,
  hasAnyServerPermission,
  hasChannelPermission,
  serializePermissions,
  deserializePermissions,
  parsePermissionMask,
  privateChannelPermissions,
} from "../src/permissions";

import {
  serverPermissions,
  channelPermissions,
  ALL_SERVER_PERMISSIONS,
  ServerPermission,
  ChannelPermission,
} from "../src/types/permissions";
import { PERMISSION_ACTIONS, PERMISSION_CELLS, PERMISSION_RESOURCES } from "../src/permissionCatalog";

// This test suite exercises purely the SDK helpers for permission packing
// and parsing. It was previously located inside the backend tests but
// doesn't rely on any backend logic, so it lives better alongside the
// implementation here in the sdk package.

describe("permissions library", () => {
  describe("combineServerPermissions", () => {
    it("should combine multiple permissions with OR logic", () => {
      const combined = combineServerPermissions("manage_server", "manage_channels", "manage_roles");

      const expected =
        serverPermissions.manage_server | serverPermissions.manage_channels | serverPermissions.manage_roles;

      assert.strictEqual(combined, expected);
    });

    it("should handle single permission", () => {
      const combined = combineServerPermissions("manage_server");
      assert.strictEqual(combined, serverPermissions.manage_server);
    });

    it("should return 0n for no permissions", () => {
      const combined = combineServerPermissions();
      assert.strictEqual(combined, 0n);
    });

    it("should work with channel permissions", () => {
      const combined = combineChannelPermissions("view_channel", "send_messages", "upload_files");

      const expected =
        channelPermissions.view_channel | channelPermissions.send_messages | channelPermissions.upload_files;

      assert.strictEqual(combined, expected);
    });

    it("should be idempotent with repeated permissions", () => {
      const combined1 = combineServerPermissions("manage_server", "manage_server", "manage_server");
      assert.strictEqual(combined1, serverPermissions.manage_server);
    });
  });

  describe("mergeAllowDenyPermissions", () => {
    it("should allow when no deny mask", () => {
      const allow = channelPermissions.view_channel | channelPermissions.send_messages;
      const deny = 0n;

      const result = mergeAllowDenyPermissions(allow, deny);
      assert.strictEqual(result, allow);
    });

    it("should deny when deny mask is set", () => {
      const allow = channelPermissions.view_channel | channelPermissions.send_messages;
      const deny = channelPermissions.send_messages;

      const result = mergeAllowDenyPermissions(allow, deny);
      const expected = channelPermissions.view_channel;

      assert.strictEqual(result, expected);
    });

    it("should remove multiple denied permissions", () => {
      const allow =
        channelPermissions.view_channel |
        channelPermissions.send_messages |
        channelPermissions.upload_files |
        channelPermissions.manage_messages;

      const deny = channelPermissions.send_messages | channelPermissions.manage_messages;

      const result = mergeAllowDenyPermissions(allow, deny);
      const expected = channelPermissions.view_channel | channelPermissions.upload_files;

      assert.strictEqual(result, expected);
    });

    it("should handle deny mask without allow bits set", () => {
      const allow = channelPermissions.view_channel;
      const deny = channelPermissions.send_messages | channelPermissions.upload_files;

      const result = mergeAllowDenyPermissions(allow, deny);
      // deny doesn't affect the allow bits not set
      assert.strictEqual(result, allow);
    });

    it("should return 0n if all allowed bits are denied", () => {
      const allow = channelPermissions.view_channel | channelPermissions.send_messages;
      const deny = allow;

      const result = mergeAllowDenyPermissions(allow, deny);
      assert.strictEqual(result, 0n);
    });
  });

  describe("hasPermission", () => {
    it("should return true for present permission", () => {
      const mask = serverPermissions.manage_server | serverPermissions.manage_channels;

      assert.ok(hasServerPermission(mask, "manage_server"));
      assert.ok(hasServerPermission(mask, "manage_channels"));
    });

    it("should return false for absent permission", () => {
      const mask = serverPermissions.manage_server;

      assert.ok(!hasServerPermission(mask, "manage_channels"));
      assert.ok(!hasServerPermission(mask, "manage_roles"));
    });

    it("should work with empty mask", () => {
      const mask = 0n;

      assert.ok(!hasServerPermission(mask, "manage_server"));
      assert.ok(!hasChannelPermission(mask, "view_channel"));
    });

    it("should handle all server permissions", () => {
      const adminMask = serverPermissions.server_admin;

      // server_admin bit should be present
      assert.ok(hasServerPermission(adminMask, "server_admin"));
    });

    it("should check individual channel permissions", () => {
      const mask = combineChannelPermissions("view_channel", "speak", "video");

      assert.ok(hasChannelPermission(mask, "view_channel"));
      assert.ok(hasChannelPermission(mask, "speak"));
      assert.ok(hasChannelPermission(mask, "video"));

      assert.ok(!hasChannelPermission(mask, "send_messages"));
      assert.ok(!hasChannelPermission(mask, "connect"));
    });
  });

  describe("serializePermissions", () => {
    it("should serialize bigint to hex string", () => {
      const mask = serverPermissions.manage_server | serverPermissions.manage_channels;
      const serialized = serializePermissions(mask);

      assert.strictEqual(typeof serialized, "string");
      // hex string should not start with 0x
      assert.ok(!/^0x/.test(serialized));
    });

    it("should handle zero permission", () => {
      const serialized = serializePermissions(0n);
      assert.strictEqual(serialized, "0");
    });

    it("should be reversible with deserialize", () => {
      const original = combineServerPermissions("manage_server", "manage_channels", "manage_roles");

      const serialized = serializePermissions(original);
      const deserialized = deserializePermissions(serialized);

      assert.strictEqual(deserialized, original);
    });
  });

  describe("deserializePermissions", () => {
    it("should deserialize hex string to bigint", () => {
      const mask = serverPermissions.manage_server | serverPermissions.manage_channels;
      const hex = mask.toString(16);

      const deserialized = deserializePermissions(hex);
      assert.strictEqual(deserialized, mask);
    });

    it("should handle zero hex", () => {
      const deserialized = deserializePermissions("0");
      assert.strictEqual(deserialized, 0n);
    });

    it("should work with uppercase hex", () => {
      const mask = combineChannelPermissions("view_channel", "send_messages");
      const hex = mask.toString(16).toUpperCase();

      const deserialized = deserializePermissions(hex);
      assert.strictEqual(deserialized, mask);
    });
  });

  describe("permission combinations", () => {
    it("should track server permission hierarchy", () => {
      const adminPerms = serverPermissions.server_admin;
      const modPerms = combineServerPermissions("manage_channels", "manage_members", "manage_invites");
      const memberPerms = 0n;

      // admin has special bit
      assert.ok(hasServerPermission(adminPerms, "server_admin"));
      // mod doesn't have admin
      assert.ok(!hasServerPermission(modPerms, "server_admin"));
      // member has no perms
      assert.ok(!hasServerPermission(memberPerms, "manage_channels"));
    });

    it("should handle mixed server and channel permissions separately", () => {
      const serverPerms = combineServerPermissions("manage_server", "manage_channels");

      const channelPerms = combineChannelPermissions("view_channel", "send_messages");

      // verify server permissions work correctly
      assert.ok(hasServerPermission(serverPerms, "manage_server"));
      assert.ok(hasServerPermission(serverPerms, "manage_channels"));
      assert.ok(!hasServerPermission(serverPerms, "manage_roles"));

      // verify channel permissions work correctly
      assert.ok(hasChannelPermission(channelPerms, "view_channel"));
      assert.ok(hasChannelPermission(channelPerms, "send_messages"));
      assert.ok(!hasChannelPermission(channelPerms, "upload_files"));
    });

    it("should respect bitwise OR for role combinations", () => {
      const role1 = combineChannelPermissions("view_channel", "send_messages");

      const role2 = combineChannelPermissions("view_channel", "manage_messages");

      // combining roles should add permissions - need to use bitmask directly
      const combined = role1 | role2;

      assert.ok(hasChannelPermission(combined, "view_channel"));
      assert.ok(hasChannelPermission(combined, "send_messages"));
      assert.ok(hasChannelPermission(combined, "manage_messages"));
    });

    it("should handle complex allow/deny scenarios", () => {
      // user has base permissions
      const baseAllow = combineChannelPermissions("view_channel", "send_messages", "upload_files", "manage_messages");

      // but channel denies file uploads
      const channelDeny = channelPermissions.upload_files;

      const effective = mergeAllowDenyPermissions(baseAllow, channelDeny);

      assert.ok(hasChannelPermission(effective, "view_channel"));
      assert.ok(hasChannelPermission(effective, "send_messages"));
      assert.ok(!hasChannelPermission(effective, "upload_files"));
      assert.ok(hasChannelPermission(effective, "manage_messages"));
    });
  });

  describe("permission type safety", () => {
    it("should correctly instantiate all server permissions", () => {
      // verify all values are unique powers of 2
      const perms = Object.values(serverPermissions);
      const seen = new Set<bigint>();

      for (const perm of perms) {
        assert.ok(!seen.has(perm), `Duplicate permission: ${perm}`);
        seen.add(perm);

        // verify it's a power of 2 (only one bit set)
        assert.ok((perm & (perm - 1n)) === 0n, `Not a power of 2: ${perm}`);
      }
    });

    it("should correctly instantiate all channel permissions", () => {
      // verify all values are unique powers of 2
      const perms = Object.values(channelPermissions);
      const seen = new Set<bigint>();

      for (const perm of perms) {
        assert.ok(!seen.has(perm), `Duplicate permission: ${perm}`);
        seen.add(perm);

        // verify it's a power of 2 (only one bit set)
        assert.ok((perm & (perm - 1n)) === 0n, `Not a power of 2: ${perm}`);
      }
    });

    it("should have consistent server permission count", () => {
      const count = Object.keys(serverPermissions).length;
      assert.strictEqual(count, 25, "Should have exactly 25 server permissions");
      assert.strictEqual(serverPermissions.manage_emojis, 128n, "Persisted emoji permission bit must remain stable");
      assert.strictEqual(
        serverPermissions.timeout_members,
        256n,
        "Persisted timeout permission bit must remain stable",
      );
      assert.strictEqual(serverPermissions.ban_members, 512n, "Persisted ban permission bit must remain stable");
      assert.strictEqual(serverPermissions.create_channels, 1n << 10n);
      assert.strictEqual(serverPermissions.assign_roles, 1n << 16n);
      assert.strictEqual(serverPermissions.manage_nicknames, 1n << 17n);
      assert.strictEqual(serverPermissions.view_audit_log, 1n << 18n);
      assert.strictEqual(serverPermissions.manage_badges, 1n << 19n);
      assert.strictEqual(serverPermissions.manage_soundboard, 1n << 20n);
      assert.strictEqual(serverPermissions.create_bots, 1n << 21n);
    });

    it("should have consistent channel permission count", () => {
      const count = Object.keys(channelPermissions).length;
      assert.strictEqual(count, 18, "Should have exactly 18 channel permissions");
      assert.strictEqual(
        channelPermissions.add_reactions,
        4096n,
        "Persisted reaction permission bit must remain stable",
      );
      assert.strictEqual(channelPermissions.mention_everyone, 1n << 13n);
      assert.strictEqual(channelPermissions.use_slash_commands, 1n << 15n);
      assert.strictEqual(channelPermissions.use_soundboard, 1n << 16n);
      assert.strictEqual(channelPermissions.create_polls, 1n << 17n);
    });
  });

  describe("permission edge cases", () => {
    it("should grant all permissions when mask is maximum", () => {
      const maxMask = (1n << 64n) - 1n; // all bits set

      assert.ok(hasServerPermission(maxMask, "server_admin"));
      assert.ok(hasChannelPermission(maxMask, "move_members"));
    });

    it("should revoke all permissions when mask is zero", () => {
      const zeroMask = 0n;

      // no server permissions
      assert.ok(!hasServerPermission(zeroMask, "server_admin"));
      assert.ok(!hasServerPermission(zeroMask, "manage_server"));

      // no channel permissions
      assert.ok(!hasChannelPermission(zeroMask, "view_channel"));
      assert.ok(!hasChannelPermission(zeroMask, "send_messages"));
    });

    it("should handle deny mask larger than allow mask", () => {
      const allow = channelPermissions.view_channel;
      const deny = channelPermissions.view_channel | channelPermissions.send_messages | channelPermissions.upload_files;

      const result = mergeAllowDenyPermissions(allow, deny);
      // all allowed bits are denied
      assert.strictEqual(result, 0n);
    });

    it("should handle bitwise NOT patterns", () => {
      const mask = combineServerPermissions("manage_server", "manage_channels", "manage_roles");

      // mask should have those permissions
      assert.ok(hasServerPermission(mask, "manage_server"));
      assert.ok(hasServerPermission(mask, "manage_channels"));
      assert.ok(hasServerPermission(mask, "manage_roles"));

      // but not this one
      assert.ok(!hasServerPermission(mask, "manage_members"));
    });
  });

  describe("role-based permission scenarios", () => {
    it("should combine permissions from multiple roles", () => {
      // Admin role has all permissions
      const adminRole = combineServerPermissions("server_admin", "manage_server", "manage_channels");

      // Moderator role has limited permissions
      const modRole = combineServerPermissions("manage_channels", "manage_members");

      // Member role has no server permissions
      const memberRole = 0n;

      // User with multiple roles - combine using bitwise OR
      const userRoles = modRole | memberRole;

      assert.ok(hasServerPermission(userRoles, "manage_channels"));
      assert.ok(hasServerPermission(userRoles, "manage_members"));
      assert.ok(!hasServerPermission(userRoles, "server_admin"));
    });

    it("should handle channel role overrides correctly", () => {
      // Moderator in general has manage_messages
      const channelAllowOverride = combineChannelPermissions("manage_messages");

      // But specific channel denies it
      const channelDenyOverride = channelPermissions.manage_messages;

      // User loses the permission in that channel
      const effective = mergeAllowDenyPermissions(channelAllowOverride, channelDenyOverride);

      assert.ok(!hasChannelPermission(effective, "manage_messages"));
    });

    it("should build guest channel permissions", () => {
      // Guest can view and read, but not write
      const guestPerms = combineChannelPermissions("view_channel", "connect", "speak");

      assert.ok(hasChannelPermission(guestPerms, "view_channel"));
      assert.ok(hasChannelPermission(guestPerms, "connect"));
      assert.ok(hasChannelPermission(guestPerms, "speak"));

      assert.ok(!hasChannelPermission(guestPerms, "send_messages"));
      assert.ok(!hasChannelPermission(guestPerms, "upload_files"));
      assert.ok(!hasChannelPermission(guestPerms, "manage_messages"));
    });

    it("should build admin channel permissions", () => {
      // Admin has everything
      const adminPerms = combineChannelPermissions(
        "view_channel",
        "send_messages",
        "upload_files",
        "manage_messages",
        "manage_pins",
        "connect",
        "speak",
        "video",
        "stream",
        "mute_members",
        "deafen_members",
        "move_members",
      );

      // verify all channel permissions are set
      assert.ok(hasChannelPermission(adminPerms, "view_channel"));
      assert.ok(hasChannelPermission(adminPerms, "send_messages"));
      assert.ok(hasChannelPermission(adminPerms, "manage_messages"));
      assert.ok(hasChannelPermission(adminPerms, "mute_members"));
    });
  });
});

describe("fine-grained permissions", () => {
  it("server_admin grants every server permission", () => {
    const admin = serverPermissions.server_admin;
    assert.strictEqual(expandServerPermissions(admin), ALL_SERVER_PERMISSIONS);
    assert.ok(hasServerPermission(admin, "ban_members"));
    assert.ok(hasServerPermission(admin, "delete_channels"));
  });

  it("superseded coarse bits still grant what they were split into", () => {
    const legacyChannels = serverPermissions.manage_channels;
    assert.ok(hasServerPermission(legacyChannels, "create_channels"));
    assert.ok(hasServerPermission(legacyChannels, "update_channels"));
    assert.ok(hasServerPermission(legacyChannels, "delete_channels"));
    assert.ok(!hasServerPermission(legacyChannels, "create_roles"));

    const legacyRoles = serverPermissions.manage_roles;
    assert.ok(hasServerPermission(legacyRoles, "assign_roles"));
    assert.ok(hasServerPermission(legacyRoles, "delete_roles"));
    assert.ok(!hasServerPermission(legacyRoles, "ban_members"));
  });

  it("a fine-grained bit does not grant the coarse one or its siblings", () => {
    const createOnly = serverPermissions.create_channels;
    assert.ok(hasServerPermission(createOnly, "create_channels"));
    assert.ok(!hasServerPermission(createOnly, "manage_channels"));
    assert.ok(!hasServerPermission(createOnly, "delete_channels"));
  });

  it("all of the fine-grained bits together count as the coarse one", () => {
    const allChannelBits = combineServerPermissions("create_channels", "update_channels", "delete_channels");
    assert.ok(hasServerPermission(allChannelBits, "manage_channels"));
    assert.ok(!hasServerPermission(allChannelBits, "manage_roles"));
  });

  it("normalizing replaces coarse bits with fine-grained ones", () => {
    const normalized = normalizeServerPermissions(serverPermissions.manage_roles | serverPermissions.ban_members);
    assert.strictEqual(normalized & serverPermissions.manage_roles, 0n);
    assert.strictEqual(
      normalized,
      combineServerPermissions("create_roles", "update_roles", "delete_roles", "assign_roles", "ban_members"),
    );
    // already-normal masks are left alone
    assert.strictEqual(
      normalizeServerPermissions(serverPermissions.create_channels),
      serverPermissions.create_channels,
    );
  });

  it("hasAnyServerPermission is true when one of several is granted", () => {
    const mask = serverPermissions.delete_roles;
    assert.ok(hasAnyServerPermission(mask, "create_roles", "delete_roles"));
    assert.ok(!hasAnyServerPermission(mask, "create_channels", "ban_members"));
  });

  it("parsePermissionMask reads every stored form", () => {
    assert.strictEqual(parsePermissionMask("ff"), 255n);
    assert.strictEqual(parsePermissionMask("0x10"), 16n);
    assert.strictEqual(parsePermissionMask(5n), 5n);
    assert.strictEqual(parsePermissionMask(7), 7n);
    assert.strictEqual(parsePermissionMask(""), 0n);
    assert.strictEqual(parsePermissionMask(null), 0n);
    assert.strictEqual(parsePermissionMask("not hex"), 0n);
  });
});

describe("permission catalog", () => {
  const refs = [...PERMISSION_CELLS, ...PERMISSION_ACTIONS].map((entry) => entry.permission);

  it("lists every permission at most once", () => {
    const keys = refs.map((ref) => `${ref.scope}:${ref.key}`);
    assert.strictEqual(new Set(keys).size, keys.length);
  });

  it("only refers to permissions and resources that exist", () => {
    for (const ref of refs) {
      const table = ref.scope === "server" ? serverPermissions : channelPermissions;
      assert.ok(ref.key in table, `${ref.scope}:${ref.key} is not a permission`);
    }
    const resources = new Set(PERMISSION_RESOURCES.map((resource) => resource.id));
    for (const cell of PERMISSION_CELLS) assert.ok(resources.has(cell.resource), cell.resource);
  });

  it("offers every enforced permission and none of the superseded ones", () => {
    const offered = new Set(refs.map((ref) => `${ref.scope}:${ref.key}`));
    const notOffered: string[] = ["server:manage_channels", "server:manage_roles", "server:manage_emojis"];

    for (const key of Object.keys(serverPermissions) as ServerPermission[]) {
      const id = `server:${key}`;
      assert.strictEqual(offered.has(id), !notOffered.includes(id), id);
    }
    for (const key of Object.keys(channelPermissions) as ChannelPermission[]) {
      assert.ok(offered.has(`channel:${key}`), `channel:${key} is missing from the catalog`);
    }
  });
});

describe("private channel permissions", () => {
  it("lets everyone in a conversation use their camera and share their screen", () => {
    for (const role of ["ADMIN", "MEMBER"]) {
      const mask = privateChannelPermissions(role);
      for (const permission of ["connect", "speak", "video", "stream"] as ChannelPermission[]) {
        assert.ok(hasChannelPermission(mask, permission), `${role} lacks ${permission}`);
      }
    }
  });

  it("lets every conversation member pin and unpin messages", () => {
    for (const role of ["ADMIN", "MEMBER"]) {
      assert.ok(hasChannelPermission(privateChannelPermissions(role), "manage_pins"), role);
    }
  });

  it("keeps managing other people's messages to whoever started it", () => {
    const member = privateChannelPermissions("MEMBER");
    const admin = privateChannelPermissions("ADMIN");
    assert.ok(!hasChannelPermission(member, "manage_messages"));
    assert.ok(hasChannelPermission(admin, "manage_messages"));
    assert.ok(hasChannelPermission(admin, "manage_pins"));
    assert.strictEqual(admin & member, member);
  });

  it("grants nothing without a membership", () => {
    assert.strictEqual(privateChannelPermissions(undefined), 0n);
    assert.strictEqual(privateChannelPermissions("OWNER"), 0n);
  });
});
