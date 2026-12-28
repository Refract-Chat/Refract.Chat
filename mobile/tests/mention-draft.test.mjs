import assert from "node:assert/strict";
import { test } from "node:test";
import { findMentionQuery } from "@refract-chat/sdk";

import {
  contentToDraft,
  draftToContent,
  insertMention,
  mentionCandidates,
  mentionSuggestions,
} from "../src/lib/mentionDraft.ts";

const person = (id, username, extra = {}) => ({ id, guid: `g${id}`, username, icon: null, banner: null, ...extra });
const alice = person(5, "alice");
const alex = person(6, "alex");
const otherAlex = person(7, "alex@elsewhere.example", { instance: "elsewhere.example" });

const candidates = mentionCandidates({
  everyone: true,
  roles: [{ id: 3, name: "Moderators" }],
  users: [
    { user: alice, name: "Alice Smith" },
    { user: alex, name: "Alex" },
    { user: otherAlex, name: "Alex" },
  ],
});
const byToken = (token) => candidates.find((candidate) => candidate.token === token);

test("offers everyone and the channel only with permission, then roles, then people", () => {
  assert.deepEqual(
    candidates.map((candidate) => candidate.token),
    ["@everyone", "@channel", "<@role:3>", "<@user:5>", "<@user:6>", "<@user:7>"],
  );
  assert.deepEqual(
    mentionCandidates({ everyone: false, roles: [], users: [{ user: alice, name: "Alice" }] }).map((c) => c.token),
    ["<@user:5>"],
  );
});

test("people who would read the same in the draft are told apart by username", () => {
  assert.equal(byToken("<@user:5>").text, "@Alice Smith");
  assert.equal(byToken("<@user:6>").text, "@Alex (@alex)");
  assert.equal(byToken("<@user:7>").text, "@Alex (@alex@elsewhere.example)");
  assert.equal(byToken("@everyone").text, "@everyone");
  // a name that reads like @everyone never stands for it
  const [named] = mentionCandidates({ everyone: false, roles: [], users: [{ user: alice, name: "everyone" }] });
  assert.equal(named.text, "@everyone (@alice)");
});

test("suggestions match names and usernames, those starting with the term first", () => {
  assert.deepEqual(
    mentionSuggestions(candidates, "al").map((c) => c.token),
    ["<@user:5>", "<@user:6>", "<@user:7>"],
  );
  assert.deepEqual(
    mentionSuggestions(candidates, "smith").map((c) => c.token),
    ["<@user:5>"],
  );
  assert.deepEqual(
    mentionSuggestions(candidates, "e").map((c) => c.token),
    ["@everyone", "@channel", "<@role:3>", "<@user:5>", "<@user:6>", "<@user:7>"],
  );
  assert.equal(mentionSuggestions(candidates, "").length, 6);
  assert.deepEqual(mentionSuggestions(candidates, " al"), []);
  assert.equal(mentionSuggestions(candidates, "", 2).length, 2);
});

test("a pick replaces what was typed and leaves the caret after one space", () => {
  const typed = "hey @ali";
  assert.deepEqual(insertMention(typed, findMentionQuery(typed, typed.length), byToken("<@user:5>")), {
    text: "hey @Alice Smith ",
    caret: 17,
  });
  const middle = "hey @al how are you";
  assert.deepEqual(insertMention(middle, findMentionQuery(middle, 7), byToken("<@user:6>")), {
    text: "hey @Alex (@alex) how are you",
    caret: 18,
  });
});

test("names picked into the draft are sent as tokens, and only where they stand alone", () => {
  const mentions = new Map([
    ["@Alice Smith", "<@user:5>"],
    ["@Al", "<@user:9>"],
    ["@everyone", "@everyone"],
  ]);
  assert.equal(
    draftToContent("@Alice Smith, ask @Al and @everyone", mentions),
    "<@user:5>, ask <@user:9> and @everyone",
  );
  assert.equal(draftToContent("@Alice Smithson me@Al", mentions), "@Alice Smithson me@Al");
  assert.equal(draftToContent("`@Al` \\@Al ```\n@Al\n```", mentions), "`@Al` \\@Al ```\n@Al\n```");
  assert.equal(draftToContent("(@Al)", mentions), "(<@user:9>)");
  assert.equal(draftToContent("no picks", new Map()), "no picks");
});

test("names with characters regular expressions treat specially are matched literally", () => {
  const mentions = new Map([["@a.b (role 4)", "<@role:4>"]]);
  assert.equal(draftToContent("@a.b (role 4) @axb (role 4)", mentions), "<@role:4> @axb (role 4)");
});

test("editing reads tokens as names, and sending the edit unchanged gives the same message", () => {
  const nameFor = (token) => byToken(token)?.text;
  const content = "hi <@user:5> and <@role:3>, not <@user:99> `<@user:5>`";
  const draft = contentToDraft(content, nameFor);
  assert.equal(draft.text, "hi @Alice Smith and @Moderators, not <@user:99> `<@user:5>`");
  assert.equal(draftToContent(draft.text, draft.mentions), content);
});

test("editing leaves tokens alone where the name would not come back as the same mention", () => {
  const nameFor = (token) => byToken(token)?.text;
  // touching a word
  assert.equal(contentToDraft("hi<@user:5>", nameFor).text, "hi<@user:5>");
  // the name is already in the message as plain text
  const plain = "@Alice Smith said <@user:5>";
  assert.deepEqual(contentToDraft(plain, nameFor), { text: plain, mentions: new Map() });
  // tokens differing only in case come back in the usual case
  const upper = contentToDraft("<@USER:5>", nameFor);
  assert.equal(upper.text, "@Alice Smith");
  assert.equal(draftToContent(upper.text, upper.mentions), "<@user:5>");
});
