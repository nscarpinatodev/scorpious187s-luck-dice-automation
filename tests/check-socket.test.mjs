// skill-check.js's own socket listener: requests only from a GM, results only from an owner of the character.
import { env } from "./env.mjs";
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ID = "scorpious187s-luck-dice-automation";
const users = ["gm", "alice", "bob"].map(id => ({ id, name: id, isGM: id === "gm", active: true }));
const as = (id) => { game.user = users.find(u => u.id === id); };
const pending = new Map();
const sent = [];
let receive, prompted;
const deliver = async (to, data, from) => { as(to); await receive(structuredClone(data), from); };
const hero = { id: "hero", name: "Hero", testUserPermission: (u) => u.isGM || u.id === "alice", get isOwner() { return hero.testUserPermission(game.user); } };

before(() => {
  Object.assign(LDA, { pendingMidiSaveResults: pending, workflowState: new Map(),
    runMidiSavePrompt: async (...args) => { prompted++; await args.at(-1)({ label: "Added 1d6", detail: "3", total: 14 }); return { passed: true, finalTotal: 14 }; } });
  Object.assign(game, { users: Object.assign(users, { get: (id) => users.find(u => u.id === id) }),
    socket: { on: (_c, fn) => { receive = fn; }, emit: (_c, data) => sent.push(data) } });
  console.log = () => {};
  (0, eval)(readFileSync(new URL("../scripts/skill-check.js", import.meta.url), "utf8"));
  as("gm");
  env.hooks.callAll("ready");
});
beforeEach(() => { env.reset(); pending.clear(); sent.length = 0; prompted = 0; game.actors.push(hero); });

test("checkRequest: a player can't start a check on another's client", async () => {
  const titles = [];
  env.prompts.choice = async (title) => { titles.push(title); return null; };
  const wait = foundry.applications.api.DialogV2.wait;
  foundry.applications.api.DialogV2.wait = async (config) => { titles.push(config.window?.title); return null; };
  try {
    const request = { type: "checkRequest", actorId: "hero", checkValue: "skill:acr", dc: 12 };
    await deliver("alice", request, "bob").catch(() => {});
    assert.equal(titles.length, 0);
    await deliver("alice", request, "gm").catch(() => {});
    assert.equal(titles.length, 1);
  } finally { foundry.applications.api.DialogV2.wait = wait; }
});

test("midiSaveFailed from a GM, or a player with their own card (midi-saves.test.mjs); the steps and result it sends back are taken from the owner only", async () => {
  const ask = { type: "midiSaveFailed", actorId: "hero", rollTotal: 8, dc: 12 };
  await deliver("alice", ask, "bob");
  assert.equal(prompted, 0);
  assert.deepEqual(sent.splice(0).map(m => [m.type, m.passed]), [["midiSaveResult", false]]); // refused, so nobody waits
  await deliver("alice", ask, "gm");
  assert.equal(prompted, 1);
  const [step, result] = sent.splice(0);

  const steps = [], results = [];
  pending.set("hero", { timeoutId: null, onStep: (e) => steps.push(e), resolve: (r) => results.push(r) });
  await deliver("gm", step, "bob"); await deliver("gm", result, "bob"); await deliver("gm", result, "nobody");
  assert.deepEqual([steps, results, pending.size], [[], [], 1]);
  await deliver("gm", step, "alice"); await deliver("gm", result, "alice");
  assert.deepEqual(steps, [{ label: "Added 1d6", detail: "3", total: 14 }]);
  assert.deepEqual([results[0].passed, results[0].finalTotal, pending.size], [true, 14, 0]);
});

test("checkResult: from the character's owner; only a card of the sender's own is hidden", async () => {
  const updates = {};
  const card = (id, author, flags = {}) => env.messages.set(id, { id, author: { id: author }, getFlag: (_s, k) => flags[k], update: async (u) => { updates[id] = u; } });
  card("summary", "gm", { checkCard: { label: "Acrobatics", dc: 12, statuses: { hero: { name: "Hero", status: "pending" } } } });
  card("roll", "alice"); card("gmRoll", "gm");
  env.settings.hideCheckCardsFromGM = true;
  try {
    const result = { type: "checkResult", gmCardId: "summary", actorId: "hero", finalTotal: 15, passed: true, rollMsgId: "roll" };
    await deliver("gm", result, "bob");
    assert.deepEqual(updates, {});
    await deliver("gm", { ...result, rollMsgId: "gmRoll", finalTotal: "<img>" }, "alice");
    assert.equal(updates.gmRoll, undefined);
    assert.ok(!updates.summary.content.includes("<img>"));
    await deliver("gm", result, "alice");
    assert.equal(updates.summary[`flags.${ID}.checkCard`].statuses.hero.total, 15);
    assert.deepEqual(updates.roll, { whisper: ["alice"] });
  } finally { delete env.settings.hideCheckCardsFromGM; }
});
