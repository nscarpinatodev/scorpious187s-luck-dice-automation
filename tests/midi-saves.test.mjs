// A failed Midi save, from the client that runs the workflow to the target's player and back, with the real scripts.
// Each message is delivered only to the users it was sent to, with the sender's real id, as Foundry's server does.
import { env, settings } from "./env.mjs";
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const users = ["gm", "alice", "bob"].map(id => ({ id, name: id, isGM: id === "gm", active: true }));
const as = (id) => { game.user = users.find(u => u.id === id); };
const queue = [];    // messages on their way: { data, from, to }
const log = [];      // every message sent
const prompts = [];  // who was shown a prompt
const timers = new Set();
const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
let receive, answer, hero, card, token;

const deliver = async (to, data, from) => { as(to); await receive(structuredClone(data), from); };
/** Deliver messages until none are on their way. */
async function settle() {
  for (let idle = 0; idle < 3;) {
    await new Promise(r => setImmediate(r));
    const message = queue.shift();
    if (!message) { idle++; continue; }
    idle = 0;
    for (const to of message.to) await deliver(to, message.data, message.from);
  }
}
/** A workflow run by `caster`'s client, in which Hero rolled 8 against DC 12. */
const workflow = () => ({
  id: "wf", actor: { id: "caster", type: "character", testUserPermission: (u) => u.isGM || u.id === "bob" },
  chatCard: card, targets: new Set([token]), saves: new Set(), failedSaves: new Set([token]),
  saveDisplayData: [{ id: "t1", rollTotal: "8", saveSymbol: "fa-xmark" }],
  targetSaveDetails: { [token.document.uuid]: { rollDC: 12, saveRoll: { total: 8, formula: "1d20 + 2", dice: [{ results: [{ result: 6, active: true }] }] } } }
});
async function cast(caster, wf = workflow()) {
  as(caster);
  const done = env.hooks.handlers("midi-qol.postCheckSaves")[0](wf);
  await settle();
  as(caster);
  await done; // hangs the test if anything still waits
  return wf;
}

before(() => {
  console.log = console.warn = () => {};
  ChatMessage.create = async (d) => d;
  Object.assign(game, {
    users: Object.assign(users, { get: (id) => users.find(u => u.id === id) }),
    modules: new Map([["midi-qol", { active: true }], ["scorpious187s-lib", { api: { utils: { dialogs: {
      promptChoice: async () => { prompts.push(game.user.id); return answer(); }, promptSlider: async () => 1
    } } } }]]),
    socket: { on: (_c, fn) => { receive = fn; }, emit: (_c, data, { recipients } = {}) => {
      const from = game.user.id, to = recipients ?? users.map(u => u.id).filter(id => id !== from);
      queue.push({ data: structuredClone(data), from, to }); log.push({ type: data.type, from, to });
    } }
  });
  as("gm");
  for (const file of ["core", "attack", "saving-throw", "skill-check"]) {
    (0, eval)(readFileSync(new URL(`../scripts/${file}.js`, import.meta.url), "utf8"));
  }
  env.hooks.callAll("ready");
});

beforeEach(() => {
  env.reset();
  Object.assign(settings, { enableLuckDice: true, enableInspiration: false, mirrorToGM: false });
  queue.length = log.length = prompts.length = 0;
  answer = () => "add";
  env.rollResults.push(5);
  const uses = { max: 3, spent: 0 };
  hero = { id: "hero", uuid: "Actor.hero", name: "Hero", type: "character", hasPlayerOwner: true, statuses: new Set(), system: {}, uses,
    items: [{ name: "Luck Dice", system: { uses }, update: async (u) => { uses.spent = u["system.uses.spent"]; } }],
    testUserPermission: (u) => u.isGM || u.id === "alice", get isOwner() { return hero.testUserPermission(game.user); } };
  game.actors.push(hero);
  token = env.makeToken("t1", "Hero", { actor: hero });
  token.actor = hero;
  const flags = {};
  card = { id: "card", type: "usage", author: { id: "bob" }, system: { targets: [], midi: { records: { scene1: { t1: { uuid: token.document.uuid, hit: true } } } } },
    getFlag: (_s, k) => flags[k], setFlag: async (_s, k, v) => { flags[k] = structuredClone(v); } };
  env.messages.set("card", card);
  // The 60 s timeouts are only noted: a save that needs one to go on hangs its test.
  globalThis.setTimeout = (fn, ms, ...a) => { if (ms < 60_000) return realSetTimeout(fn, ms, ...a); const t = { fn }; timers.add(t); return t; };
  globalThis.clearTimeout = (t) => { if (!timers.delete(t)) realClearTimeout(t); };
});
afterEach(() => {
  Object.assign(globalThis, { setTimeout: realSetTimeout, clearTimeout: realClearTimeout });
  const waiting = timers.size;
  timers.clear();
  assert.equal(waiting, 0, "a 60 s timeout was left running");
  assert.equal(LDA.pendingMidiSaveResults.size, 0);
});

for (const caster of ["bob", "gm"]) {
  test(`a save cast by ${caster}: the target's player is asked, and the answer changes the workflow`, async () => {
    const wf = workflow();
    if (caster === "gm") { wf.actor = { id: "npc", type: "npc", testUserPermission: (u) => u.isGM }; card.author.id = "gm"; }
    await cast(caster, wf);
    assert.deepEqual(prompts, ["alice"]);
    assert.deepEqual(log, [{ type: "midiSaveFailed", from: caster, to: ["alice"] },
      { type: "midiSaveStep", from: "alice", to: [caster] }, { type: "midiSaveResult", from: "alice", to: [caster] }]);
    assert.deepEqual([wf.saves.has(token), wf.failedSaves.size, wf.saveDisplayData[0].rollTotal], [true, 0, "13"]);
    assert.equal(hero.uses.spent, 1);
    const [record] = card.getFlag("", "luckSaves");
    assert.deepEqual([record.start, record.entries.map(e => e.total), record.verdict], [8, [13], "passed"]);
  });
}

test("keeping the failure, or a prompt that breaks, answers at once and leaves the save failed", async () => {
  for (const reply of [() => "keep", () => { throw new Error("closed"); }]) {
    answer = reply;
    const error = console.error; console.error = () => {};
    const wf = await cast("bob").finally(() => { console.error = error; });
    assert.deepEqual([wf.saves.size, wf.failedSaves.has(token)], [0, true]);
  }
  assert.equal(prompts.length, 2);
});

test("the card's own target list will do (Midi before 14.6.9 records no hits)", async () => {
  card.system = { targets: [{ actor: hero.uuid, token: token.document.uuid }] };
  assert.ok((await cast("bob")).saves.has(token));
});

test("a player's request without their own use on that character prompts nobody, spends nothing, and is refused at once", async () => {
  const ask = { type: "midiSaveFailed", actorId: "hero", cardId: "card", rollTotal: 8, dc: 12 };
  const refused = async (data, change = () => {}) => {
    const before = { type: card.type, author: card.author, system: card.system };
    change();
    await deliver("alice", data, "bob");
    Object.assign(card, before);
    assert.deepEqual(queue.splice(0).map(m => [m.data.type, m.data.passed, m.to]), [["midiSaveResult", false, ["bob"]]]);
  };
  await refused({ ...ask, cardId: undefined });
  await refused({ ...ask, cardId: "none" });
  await refused({ ...ask, senderId: "gm", userId: "gm" }, () => { card.author = { id: "gm" }; });
  await refused(ask, () => { card.type = "base"; });
  await refused(ask, () => { card.system = { targets: [], midi: { records: { scene1: { t1: { uuid: token.document.uuid } } } } }; });
  await refused(ask, () => { card.system = { targets: [{ token: env.makeToken("t2", "Goblin").document.uuid }] }; });
  await deliver("alice", ask, "nobody");
  assert.deepEqual([prompts, hero.uses.spent, queue.length], [[], 0, 0]);
});

test("while a player's workflow waits, only the target's owner can answer it", async () => {
  as("bob");
  const wf = workflow();
  wf.actor.testUserPermission = (u) => u.id === "bob";
  users.push({ id: "carol", name: "carol", isGM: false, active: true });
  try {
    const done = env.hooks.handlers("midi-qol.postCheckSaves")[0](wf);
    await new Promise(r => setImmediate(r));
    const [request] = queue.splice(0);
    await deliver("bob", { type: "midiSaveStep", actorId: "hero", entry: { label: "x", total: 99 } }, "carol");
    await deliver("bob", { type: "midiSaveResult", actorId: "hero", passed: true, finalTotal: 99, senderId: "alice" }, "carol");
    assert.equal(LDA.pendingMidiSaveResults.size, 1);
    assert.equal(card.getFlag("", "luckSaves"), undefined);
    queue.push(request);
    await settle();
    as("bob");
    await done;
    assert.equal(wf.saveDisplayData[0].rollTotal, "13");
  } finally { users.pop(); }
});

test("a player's request can put no markup in the prompt", async () => {
  let shown = "";
  const dialogs = game.modules.get("scorpious187s-lib").api.utils.dialogs, original = dialogs.promptChoice;
  dialogs.promptChoice = async (_t, content) => { shown += content; return "keep"; };
  try { await deliver("alice", { type: "midiSaveFailed", actorId: "hero", cardId: "card", rollTotal: "<img>", dc: 12 }, "bob"); }
  finally { dialogs.promptChoice = original; queue.length = 0; }
  assert.ok(shown && !shown.includes("<img>"));
});
