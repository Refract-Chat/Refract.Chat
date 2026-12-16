import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { groupMembersByRole, roleNameColor, seniorRole } from "../src/memberGroups";

describe("server member lists", () => {
  const owner = { id: 1, name: "Owner", position: 0, color: "#f1c40f" };
  const admin = { id: 2, name: "Admin", position: 1, color: "#e74c3c" };
  const moderator = { id: 3, name: "Moderator", position: 2, color: "#3498db" };
  const member = { id: 4, name: "Member", position: 3, color: null };
  const person = (id: number, activeStatus: string) => ({ id, activeStatus, name: `person${id}` }) as any;
  const byName = (a: any, b: any) => a.name.localeCompare(b.name);

  it("takes the most senior role, and the most senior coloured one for the name", () => {
    assert.equal(seniorRole([member, moderator, admin]), admin);
    assert.equal(seniorRole([]), null);
    assert.equal(roleNameColor([member, moderator, admin]), "#e74c3c");
    assert.equal(roleNameColor([member]), null);
  });

  it("lists each online member once, under their most senior role, with roleless and offline members after", () => {
    const people = [
      person(15, "online"),
      person(12, "idle"),
      person(11, "dnd"),
      person(13, "online"),
      person(14, "offline"),
      person(16, "online"),
    ];
    const roles = new Map<number, any[]>([
      [11, [member, owner]],
      [12, [member, moderator, admin]],
      [13, [member]],
      [14, [member, admin]],
      [15, [member]],
    ]);
    const groups = groupMembersByRole(people, roles, byName);
    assert.deepEqual(
      groups.map((group) => [group.title, group.members.map((each) => each.id)]),
      [
        ["Owner", [11]],
        ["Admin", [12]],
        ["Member", [13, 15]],
        ["Online", [16]],
        ["Offline", [14]],
      ],
    );
    const everyone = groups.flatMap((group) => group.members.map((each) => each.id));
    assert.equal(new Set(everyone).size, people.length);
  });

  it("splits a direct message into online and offline", () => {
    const groups = groupMembersByRole([person(2, "offline"), person(1, "online")], new Map(), byName);
    assert.deepEqual(
      groups.map((group) => [group.key, group.members.map((each) => each.id)]),
      [
        ["online", [1]],
        ["offline", [2]],
      ],
    );
  });
});
