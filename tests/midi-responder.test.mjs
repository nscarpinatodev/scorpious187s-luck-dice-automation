// Who is asked during a Midi use, with the real scripts. Midi calls its workflow hooks only on the client making the roll and
// puts no userId on the workflow, so that client asks: a player, a GM using a player's character, or a second owner of it.
import { env, settings } from "./env.mjs";
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Alice and Bob both own Hero, Carol owns Rogue. Everyone is online.
const users = ["gm", "alice", "bob", "carol"].map(id => ({ id, name: id, isGM: id === "gm", active: true }));
const as = (id) => { game.user = users.find(u => u.id === id); };
const asked = [];    // every prompt shown: [user, dialog]
const queue = [];    // socket messages on their way
const realSetTimeout = globalThis.setTimeout;
let receive, answer, hero, rogue, goblin;

/** Run one of Midi's hooks as Midi does, on `client` alone, delivering any socket messages it leads to. */
async function midi(client, hook, workflow) {
  as(client);
  const done = Promise.all(env.hooks.handlers(`midi-qol.${hook}`).map(fn => fn(workflow)));
  for (let idle = 0; idle < 3;) {
    await new Promise(r => setImmediate(r));
    const message = queue.shift();
    if (!message) { idle++; continue; }
    idle = 0;
    for (const to of message.to) { as(to); await receive(structuredClone(message.data), message.from); }
  }
  as(client);
  await done;
}

function character(id, owners) {
  const uses = { max: 6, spent: 0 };
  const actor = { id, uuid: `Actor.${id}`, name: id, type: "character", hasPlayerOwner: true, statuses: new Set(), system: {}, uses,
    items: [{ name: "Luck Dice", system: { uses }, update: async (u) => { uses.spent = u["system.uses.spent"]; } }],
    testUserPermission: (u) => u.isGM || owners.includes(u.id), get isOwner() { return actor.testUserPermission(game.user); } };
  game.actors.push(actor);
  const token = env.makeToken(`t-${id}`, id, { actor });
  token.actor = actor;
  return Object.assign(actor, { token });
}

let ids = 0;
/** A usage card made by `client`. */
function makeCard(client) {
  const flags = {}, id = `card${++ids}`;
  const card = { id, type: "usage", author: { id: client }, system: { targets: [{ token: rogue.token.document.uuid }] },
    getFlag: (_s, k) => flags[k], setFlag: async (_s, k, v) => { flags[k] = structuredClone(v); } };
  env.messages.set(id, card);
  return card;
}
/** Hero's attack on a goblin (AC 15), used by `client`, with the total and kept d20 given. */
function attack(client, total, d20) {
  const workflow = { id: `wf${++ids}`, actor: hero, activity: { uuid: "Activity.sword" }, chatCard: makeCard(client), targets: new Set([goblin]),
    attackRoll: { total, formula: "1d20 + 5", dice: [{ results: [{ result: d20, active: true }] }] },
    setAttackRoll: async (roll) => { workflow.attackRoll = roll; },
    checkHits: async () => { workflow.hitTargets = new Set(workflow.attackRoll.total >= 15 ? [goblin] : []); } };
  workflow.checkHits();
  return workflow;
}
/** Hero's save spell on Rogue, used by `client`: Rogue rolled 8 against DC 12. */
const saveSpell = (client) => ({
  id: `wf${++ids}`, actor: hero, chatCard: makeCard(client), targets: new Set([rogue.token]), saves: new Set(), failedSaves: new Set([rogue.token]),
  saveDisplayData: [], targetSaveDetails: { [rogue.token.document.uuid]: { rollDC: 12,
    saveRoll: { total: 8, formula: "1d20 + 2", dice: [{ results: [{ result: 6, active: true }] }] } } }
});

before(() => {
  console.log = console.warn = () => {};
  ChatMessage.create = async (d) => d;
  const show = (value) => async (title) => { asked.push([game.user.id, title]); return value(title); };
  Object.assign(game, {
    users: Object.assign(users, { get: (id) => users.find(u => u.id === id) }),
    modules: new Map([["midi-qol", { active: true }], ["scorpious187s-lib", { api: { utils: { dialogs: {
      promptChoice: show((title) => answer(title)), promptSlider: show(() => 1) } } } }]]),
    socket: { on: (_c, fn) => { receive = fn; }, emit: (_c, data, { recipients } = {}) => {
      const from = game.user.id;
      queue.push({ data: structuredClone(data), from, to: recipients ?? users.map(u => u.id).filter(id => id !== from) });
    } }
  });
  // The long timeouts (an unused damage listener, a player who never answers) would only keep the process alive.
  globalThis.setTimeout = (fn, ms, ...a) => ms < 60_000 ? realSetTimeout(fn, ms, ...a) : realSetTimeout(fn, ms, ...a).unref();
  as("gm");
  for (const file of ["core", "attack", "saving-throw", "skill-check"]) {
    (0, eval)(readFileSync(new URL(`../scripts/${file}.js`, import.meta.url), "utf8"));
  }
  env.hooks.callAll("ready");
});
after(() => { globalThis.setTimeout = realSetTimeout; });

beforeEach(() => {
  env.reset();
  Object.assign(settings, { enableLuckDice: true, enableInspiration: false, mirrorToGM: false });
  asked.length = queue.length = 0;
  answer = () => "decline";
  hero = character("hero", ["alice", "bob"]);
  rogue = character("rogue", ["carol"]);
  goblin = env.makeToken("goblin", "Goblin");
});

for (const mirror of [false, true]) {
  for (const [who, client] of [["a player with their own character", "alice"], ["a GM with an online player's character", "gm"],
    ["the second of two online owners", "bob"]]) {
    const name = `${who}, mirror ${mirror ? "on" : "off"}`;

    test(`${name}: a use asks whoever made it once per roll, and nobody else`, async () => {
      settings.mirrorToGM = mirror;
      answer = () => "reroll";
      env.rollResults.push(18);
      const workflow = attack(client, 10, 5);
      await midi(client, "hitsChecked", workflow);
      assert.deepEqual(asked, [[client, "Missed Attack"]]);
      assert.equal(workflow.hitTargets.size, 1);
      await midi(client, "preDamageRoll", workflow);
      await midi(client, "preDamageRoll", workflow); // the use's other activity rolls its damage too
      const config = { subject: workflow.activity, rolls: [{ parts: ["1d8"] }] };
      env.hooks.callAll("dnd5e.preRollDamageV2", config);
      await midi(client, "RollComplete", workflow);
      assert.deepEqual(asked, [[client, "Missed Attack"], [client, "Add Dice to Damage"]]);
      assert.deepEqual(config.rolls[0].parts, ["1d8", "1d6"]);
      assert.equal(hero.uses.spent, 3); // two for the reroll, one for the damage
    });

    test(`${name}: a natural 1 asks them once`, async () => {
      settings.mirrorToGM = mirror;
      answer = () => "keep";
      await midi(client, "hitsChecked", attack(client, 6, 1));
      assert.deepEqual(asked, [[client, "Natural 1!"]]);
    });

    test(`${name}: a failed save against their spell asks the target's player once`, async () => {
      settings.mirrorToGM = mirror;
      answer = () => "add";
      env.rollResults.push(5);
      const workflow = saveSpell(client);
      await midi(client, "postCheckSaves", workflow);
      assert.deepEqual(asked.map(([user]) => user), ["carol", "carol"]); // the prompt, then how many dice
      assert.deepEqual(asked[0], ["carol", "Failed Saving Throw"]);
      assert.deepEqual([workflow.saves.has(rogue.token), workflow.failedSaves.size, rogue.uses.spent], [true, 0, 1]);
    });
  }
}

test("a GM who rolls the damage of a player's attack (Midi 14.6.0 to 14.6.8 run it on the GM's client) is the one asked", async () => {
  const workflow = attack("alice", 18, 13);
  await midi("alice", "hitsChecked", workflow);
  await midi("gm", "preDamageRoll", workflow);
  assert.deepEqual(asked, [["gm", "Add Dice to Damage"]]);
});

test("a player isn't asked to spend the dice of a character they don't own", async () => {
  await midi("carol", "hitsChecked", attack("carol", 10, 5));
  await midi("carol", "preDamageRoll", attack("carol", 18, 13));
  assert.deepEqual([asked, hero.uses.spent], [[], 0]);
});
