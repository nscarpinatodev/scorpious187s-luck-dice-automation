// Who may send what (senders.mjs, and index.mjs's reply handlers), through scorpious187s-lib's real router.
// Genuine messages come from the module's own sending code where it has one; forged ones are the same
// messages from someone else, or changed.
import { env } from "./env.mjs";
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { makeSocketRouter } from "../../scorpious187s-lib/scripts/utils/socket-router.js";
import "../scripts/native/index.mjs";
import { requestApplyDamage } from "../scripts/native/apply.mjs";
import { requestApplyEffects } from "../scripts/native/effects.mjs";
import { applyMasteryChange, masteryEffect, MARK_CHANGES } from "../scripts/native/mastery.mjs";
import { rememberAreas } from "../scripts/native/areas.mjs";
import { recordLingeringArea } from "../scripts/native/lingering.mjs";
import { recordWallSpell } from "../scripts/native/walls.mjs";
import { removeMark } from "../scripts/native/advantage.mjs";
import { requestSaves } from "../scripts/native/saves.mjs";
import { onDamageAppliedRepeat, REPEAT_FLAG } from "../scripts/native/repeat-saves.mjs";
import { askReaction, noteBusy, pendingReactions } from "../scripts/native/reactions.mjs";

const ID = "scorpious187s-luck-dice-automation";
const { settings, uuids, messages, scene, makeToken, flush, damageRoll } = env;

// ── A table: a GM, and Alice (Hero) and Bob (Rogue) ───────────────────────────
const makeUser = (id, isGM = false) => ({ id, name: id, isGM, active: true, targets: new Set(), get isSelf() { return game.user === this; } });
const users = { gm: makeUser("gm", true), alice: makeUser("alice"), bob: makeUser("bob") };
let receive = null;               // the router's listener
const sent = [];                  // what this client emitted: { type, payload }
const as = (id) => { game.user = users[id]; };
/** Foundry's server passes a message on, with the sender's real id. */
const deliver = async (to, message, from) => { as(to); receive(structuredClone(message), from); await flush(2); };
const take = () => { assert.equal(sent.length, 1, "one message sent"); return sent.shift(); };

function makeActor(id, owners = []) {
  const actor = {
    id, uuid: `Actor.${id}`, documentName: "Actor", name: id, type: owners.length ? "character" : "npc", statuses: new Set(), log: [], effects: [], items: [],
    system: { scale: {}, attributes: {}, traits: {} },
    testUserPermission: (user) => user.isGM || owners.includes(user.id),
    get isOwner() { return actor.testUserPermission(game.user); },
    applyDamage: async () => actor.log.push("damaged"),
    toggleStatusEffect: async (status) => actor.log.push(status),
    createEmbeddedDocuments: async (_type, data) => { actor.log.push(...data); return data; },
    deleteEmbeddedDocuments: async () => {},
    endConcentration: async () => actor.log.push("ended")
  };
  uuids.set(actor.uuid, actor);
  return actor;
}
function makeItem(actor, id, identifier, activities = []) {
  const item = { id, uuid: `${actor.uuid}.Item.${id}`, documentName: "Item", name: identifier, img: "i.webp", actor, system: { identifier, activities: new Map() } };
  for (const a of activities) {
    Object.assign(a, { id: a.type, uuid: `${item.uuid}.Activity.${a.type}`, item, actor });
    item.system.activities.set(a.id, a);
    uuids.set(a.uuid, a);
  }
  actor.items.push(item);
  uuids.set(item.uuid, item);
  return item;
}
function makeCard(id, author, data = {}) {
  const card = { id, author: users[author], flags: {}, rolls: [], getFlag: (_s, k) => card.flags[k], setFlag: async (_s, k, v) => { card.flags[k] = v; },
    delete: async () => { card.deleted = true; }, ...data };
  messages.set(id, card);
  return card;
}
function makeEffect(actor, id, { origin = null, mark = null } = {}) {
  const effect = { id, uuid: `${actor.uuid}.ActiveEffect.${id}`, parent: actor, name: id, origin, get isOwner() { return actor.isOwner; },
    getFlag: (_s, k) => k === "mastery" ? mark : undefined, delete: async () => { effect.deleted = true; } };
  actor.effects.push(effect);
  uuids.set(effect.uuid, effect);
  return effect;
}
/** An area as dnd5e places it for an activity — one its player can't change, so the GM is asked. */
function makeRegion(id, activity, flags = {}) {
  const region = { id, uuid: `Scene.scene1.Region.${id}`, documentName: "Region", parent: scene, shapes: [{ type: "line", x: 0, y: 0, rotation: 0, length: 100 }],
    flags: { [ID]: flags, dnd5e: { item: activity.item.uuid, activity: activity.uuid } }, testUserPermission: (user) => user.isGM,
    get isOwner() { return game.user.isGM; }, getFlag: (s, k) => region.flags[s]?.[k],
    setFlag: async (s, k, v) => { region.flags[s][k] = v; }, delete: async () => { region.deleted = true; } };
  uuids.set(region.uuid, region);
  return region;
}

let hero, rogue, goblin, heroToken, goblinToken, bow;
const target = () => ({ actor: goblin.uuid, token: goblinToken.uuid, name: "Goblin" });

before(() => {
  Object.assign(game, {
    users: Object.assign(Object.values(users), { get(id) { return this.find(u => u.id === id); }, activeGM: users.gm }),
    socket: { on: (_channel, fn) => { receive = fn; }, emit: (_channel, message) => sent.push(message) }
  });
  game.modules.set("scorpious187s-lib", { api: { utils: { makeSocketRouter, primaryGM: () => users.gm } } });
  as("gm");
  env.hooks.callAll("ready");
  scene.grid = { size: 100, distance: 5 };
  scene.createEmbeddedDocuments = async (_type, data) => { scene.made.push(...data); return data.map((_, i) => ({ id: `w${i}` })); };
  console.log = () => {}; console.warn = () => {};
});
beforeEach(() => {
  env.reset(); sent.length = 0; scene.made = []; users.gm.targets = new Set();
  hero = makeActor("hero", ["alice"]); rogue = makeActor("rogue", ["bob"]); goblin = makeActor("goblin");
  heroToken = Object.assign(makeToken("h", "Hero", { actor: hero }).document, { x: 0, y: 0 });
  Object.assign(makeToken("r", "Rogue", { actor: rogue }).document, { x: 0, y: 200 });
  goblinToken = Object.assign(makeToken("g", "Goblin", { actor: goblin }).document, { x: 100, y: 0, moved: null, update: async (to) => { goblinToken.moved = to; } });
  Object.defineProperty(goblinToken, "isOwner", { get: () => goblin.isOwner });
  bow = makeItem(hero, "bow", "longbow", [{ type: "attack" }]);
  as("alice");
});

// ── Requests of the GM ────────────────────────────────────────────────────────

test("applyDamage: only from whoever rolled the damage card", async () => {
  const card = makeCard("dmg", "alice", { rolls: [damageRoll(5)] });
  await requestApplyDamage(card, [target()]);
  const message = take();
  await deliver("gm", message, "bob");
  assert.deepEqual(goblin.log, []);
  await deliver("gm", message, "alice");
  assert.deepEqual(goblin.log, ["damaged"]);
});

test("applyEffects: only for a use of the sender's own creature — whoever posted the card", async () => {
  const createElement = document.createElement;
  document.createElement = () => ({ _applyEffectToActor: async (effect, actor) => { actor.log.push(effect.name); return { uuid: "x" }; } });
  try {
    const usage = makeCard("use", "gm", { system: { getEffects: async () => [{ id: "e", name: "Hexed", uuid: "E" }] },
      getAssociatedActivity: () => bow.system.activities.get("attack") });
    await requestApplyEffects(usage, [{ ...target(), effectIds: ["e"] }]);
    const message = take();
    await deliver("gm", message, "bob");
    assert.deepEqual(goblin.log, []);
    await deliver("gm", message, "alice");
    assert.deepEqual(goblin.log, ["Hexed"]);
  } finally { document.createElement = createElement; }
});

test("applyMastery: Prone and pushes only from an owner of the attacker, pushes only as far as the module's go", async () => {
  await applyMasteryChange({ kind: "prone", ...target(), source: hero.uuid });
  const prone = take();
  await deliver("gm", prone, "bob");
  await deliver("gm", { ...prone, payload: { ...prone.payload, source: undefined } }, "alice");
  assert.deepEqual(goblin.log, []);
  await deliver("gm", prone, "alice");
  assert.deepEqual(goblin.log, ["prone"]);

  as("alice");
  await applyMasteryChange({ kind: "push", ...target(), source: hero.uuid, x: 400, y: 0 }); // 15 ft
  const push = take();
  await deliver("gm", push, "bob");
  await deliver("gm", { ...push, payload: { ...push.payload, x: 5000 } }, "alice");
  assert.equal(goblinToken.moved, null);
  await deliver("gm", push, "alice");
  assert.deepEqual(goblinToken.moved, { x: 400, y: 0 });
});

test("applyMastery: marks only from an owner of the attacker, and never with the sender's own changes", async () => {
  const effect = masteryEffect("slow", hero, goblinToken.uuid, { name: "Slowed", img: "s.svg", expiry: "sourceStart", changes: MARK_CHANGES.slow });
  await applyMasteryChange({ kind: "slow", ...target(), effect });
  const message = take();
  await deliver("gm", message, "bob");
  assert.deepEqual(goblin.log, []);
  await deliver("gm", message, "alice");
  assert.deepEqual(goblin.log, [effect]);                         // exactly what was sent

  goblin.log.length = 0;
  const forged = structuredClone(message);
  Object.assign(forged.payload.effect, { statuses: ["dead"], disabled: true, system: { changes: [{ key: "system.attributes.hp.max", type: "override", value: 0 }] } });
  forged.payload.effect.flags.other = { x: 1 };
  await deliver("gm", forged, "alice");
  assert.deepEqual(goblin.log, [effect]);                         // the mark itself, nothing added
});

test("every kind of mark arrives as it was made", async () => {
  const kinds = { sap: "sourceStart", "studied-attacks": "sourceEnd", lethargy: "sourceEnd", "sentinel-halt": "turnEnd", crusher: "sourceStart",
    slasher: "sourceStart", "slasher-slow": "sourceStart", "stunning-strike": "sourceStart", help: "sourceStart", "help-check": "sourceStart", "silvery-barbs": null };
  for (const [kind, expiry] of Object.entries(kinds)) {
    const effect = masteryEffect(kind, hero, goblinToken.uuid, { name: kind, img: "s.svg", expiry, changes: MARK_CHANGES[kind], magical: kind === "lethargy" });
    if (kind === "silvery-barbs") effect.duration = { value: 1, units: "minutes" };
    if (kind === "help") Object.assign(effect.flags[ID].mastery, { disposition: 1, helperName: "Hero" });
    if (kind === "help-check") Object.assign(effect.flags[ID].mastery, { skill: "ath", tool: null, helperName: "Hero" });
    as("alice"); goblin.log.length = 0;
    await applyMasteryChange({ kind, ...target(), effect });
    await deliver("gm", take(), "alice");
    assert.deepEqual(goblin.log, [effect], kind);
  }
});

test("areas: tagged and cleared only for the creature that placed them; lasting ones never cleared", async () => {
  const fireball = makeItem(hero, "fb", "fireball", [{ type: "save" }]).system.activities.get("save");
  const region = makeRegion("a", fireball);
  rememberAreas(fireball, { templates: [region], message: { id: "u" }, effects: [{ uuid: "C", statuses: new Set(["concentrating"]) }] });
  const tag = take();
  await deliver("gm", tag, "bob");
  assert.equal(region.flags[ID].concentrationOf, undefined);
  await deliver("gm", tag, "alice");
  assert.equal(region.flags[ID].concentrationOf, "C");

  const clear = (r) => ({ type: "clearArea", payload: { uuid: r.uuid } });
  const lasting = [makeRegion("b", fireball, { lingering: { item: "x" } }), makeRegion("c", fireball, { wallSpell: {} })];
  for (const r of lasting) { await deliver("gm", clear(r), "alice"); assert.equal(r.deleted, undefined); }
  await deliver("gm", clear(region), "bob");
  assert.equal(region.deleted, undefined);
  uuids.delete(fireball.item.uuid); uuids.delete(fireball.uuid);   // cast from a scroll, used up since
  await deliver("gm", clear(region), "alice");
  assert.equal(region.deleted, true);
});

test("tagLingeringArea: the sender's own area and spell", async () => {
  settings.lingeringAreas = true;
  const moonbeam = makeItem(hero, "mb", "moonbeam", [{ type: "save" }]).system.activities.get("save");
  const region = makeRegion("m", moonbeam);
  const usage = makeCard("mbUse", "alice", { getAssociatedActivity: () => moonbeam });
  await recordLingeringArea(moonbeam, {}, { templates: [region], message: usage });
  const message = take();
  await deliver("gm", message, "bob");
  const theirs = makeRegion("t", makeItem(goblin, "x", "fog", [{ type: "utility" }]).system.activities.get("utility"));
  await deliver("gm", { ...message, payload: { ...message.payload, regionUuid: theirs.uuid } }, "alice");
  assert.equal(region.flags[ID].lingering ?? theirs.flags[ID].lingering, undefined);
  await deliver("gm", message, "alice");
  assert.equal(region.flags[ID].lingering.item, moonbeam.item.uuid);
});

test("buildWalls: along the sender's own wall spell, once", async () => {
  settings.wallSpells = true;
  const wall = makeItem(hero, "wf", "prismatic-wall", [{ type: "utility" }]).system.activities.get("utility");
  const region = makeRegion("w", wall), other = makeRegion("o", bow.system.activities.get("attack"));
  await recordWallSpell(wall, {}, { templates: [region] });
  const message = take();
  await deliver("gm", message, "bob");
  await deliver("gm", { ...message, payload: { ...message.payload, regions: [other.uuid] } }, "alice"); // not a wall spell's area
  assert.equal(scene.made.length, 0);
  await deliver("gm", message, "alice");
  await deliver("gm", message, "alice");
  assert.equal(scene.made.length, 1);
});

test("retaliate: only onto the sender's own creature", async () => {
  const cards = [];
  CONFIG.Dice.DamageRoll.toMessage = async (rolls, data) => { const card = makeCard(`r${cards.length}`, "gm", { ...data, rolls }); cards.push(card); return card; };
  const entry = { kind: "agathys", target: goblinToken.uuid, item: null, scaling: 0 };
  const from = (attacker) => ({ type: "retaliate", payload: { list: [{ ...entry, attacker }] } });
  await deliver("gm", from(heroToken.uuid), "bob");
  await deliver("gm", from("Scene.scene1.Token.r"), "alice");
  assert.deepEqual([hero.log, rogue.log, cards.length], [[], [], 0]);
  await deliver("gm", from(heroToken.uuid), "alice");
  assert.deepEqual([hero.log, cards.length], [["damaged"], 1]);
});

test("consumeAttackMark: with the sender's own attack card, aimed at the marked creature", async () => {
  const mark = makeEffect(goblin, "helped", { mark: { kind: "help" } });
  const attack = makeCard("atk", "alice", { system: { targets: [target()] } });
  makeCard("elsewhere", "alice", { system: { targets: [{ actor: rogue.uuid }] } });
  makeCard("bobs", "bob", { system: { targets: [{ actor: rogue.uuid }] } });
  await removeMark(mark.uuid, attack);
  const message = take();
  await deliver("gm", message, "bob");
  for (const messageId of [null, "elsewhere", "bobs"]) await deliver("gm", { ...message, payload: { ...message.payload, messageId } }, "alice");
  assert.equal(mark.deleted, undefined);
  await deliver("gm", message, "alice");
  assert.equal(mark.deleted, true);
});

test("markBardic: from the bard's owner, with the bard's own die", async () => {
  const item = makeItem(hero, "bi", "bardic-inspiration");
  hero.system.scale = { bard: { inspiration: { die: "d8" } } };
  const message = { type: "markBardic", payload: { die: "d100", from: "x", item: item.uuid, actor: goblin.uuid } };
  await deliver("gm", message, "bob");
  assert.deepEqual(goblin.log, []);
  await deliver("gm", message, "alice");
  assert.equal(goblin.log[0].flags[ID].boost.die, "d8");
});

test("consumeBoost, endBoostSpell: only by an owner of the creature that was marked", async () => {
  const guidance = makeItem(goblin, "gd", "guidance");
  const mark = makeEffect(hero, "guided", { origin: guidance.uuid });
  const end = { type: "endBoostSpell", payload: { caster: goblin.uuid, item: guidance.uuid, mark: mark.uuid } };
  const consume = { type: "consumeBoost", payload: { uuid: mark.uuid } };
  await deliver("gm", end, "bob"); await deliver("gm", consume, "bob");
  await deliver("gm", { ...end, payload: { ...end.payload, mark: undefined } }, "alice");
  assert.deepEqual([goblin.log, mark.deleted], [[], undefined]);
  await deliver("gm", end, "alice"); await deliver("gm", consume, "alice");
  assert.deepEqual([goblin.log, mark.deleted], [["ended"], true]);
});

test("repeatOnDamage: only by an owner of the creature that took the damage", async () => {
  settings.repeatSaves = true;
  const effect = makeEffect(hero, "dominated");
  const note = { activity: bow.system.activities.get("attack").uuid, name: "Dominate Person", ability: "wis", dc: 15, when: "damage" };
  effect.getFlag = (_s, k) => k === REPEAT_FLAG ? note : undefined;
  await onDamageAppliedRepeat(hero, 5);
  const message = take();
  assert.equal(message.type, "repeatOnDamage");
  await deliver("gm", message, "bob");
  assert.deepEqual(sent, []);
  await deliver("gm", message, "alice");
  const asked = take();                                            // the GM's client asks Hero's player for the save
  assert.deepEqual([asked.type, asked.payload.to, asked.payload.ability], ["rollPlayerSave", "alice", "wis"]);
  await deliver("gm", { type: "saveResults", payload: { to: "gm", requestId: asked.payload.requestId, results: [] } }, "alice");
});

test("deleteConcentrationPrompt: only by an owner of the concentrating creature", async () => {
  const card = makeCard("con", "gm", { type: "prompt", system: { buttons: [{ type: "concentration", dc: 10 }] }, speakerActor: hero });
  const message = { type: "deleteConcentrationPrompt", payload: { messageId: "con" } };
  await deliver("gm", message, "bob");
  assert.equal(card.deleted, undefined);
  await deliver("gm", message, "alice");
  assert.equal(card.deleted, true);
});

test("a GM may ask for anything; an unknown sender for nothing", async () => {
  const card = makeCard("dmg", "alice", { rolls: [damageRoll(5)] });
  const message = { type: "applyDamage", payload: { messageId: card.id, targets: [target()] } };
  await deliver("gm", message, "nobody");
  assert.deepEqual(goblin.log, []);
  await deliver("gm", message, "gm");
  assert.deepEqual(goblin.log, ["damaged"]);
});

// ── Questions and their answers ───────────────────────────────────────────────

const settled = async (promise) => { let value = "waiting"; promise.then(v => { value = v; }); await flush(2); return value; };
const save = (extra = {}) => ({ activityUuid: bow.system.activities.get("attack").uuid, activityName: "Topple", ability: "con", dc: 12, targets: [target()], prompt: false, ...extra });

test("rollGMSaves: rolled for the activity's owner only, and answered to whoever sent it", async () => {
  let rolled = 0;
  goblin.rollSavingThrow = async () => { rolled++; return []; };
  as("alice");
  const waiting = requestSaves(null, save());
  const message = take();
  message.payload.from = "gm";                                     // a name in the message counts for nothing
  await deliver("gm", message, "bob");
  assert.equal(rolled, 0);
  assert.equal(take().payload.to, "bob");
  await deliver("gm", message, "alice");
  assert.equal(rolled, 1);
  const answer = take();
  assert.equal(answer.payload.to, "alice");
  await deliver("alice", answer, "gm");
  assert.deepEqual(await waiting, [{ token: goblinToken.uuid, result: null }]);
});

test("rollGMSaves with no activity (Undead Fortitude): the sender's own creatures", async () => {
  let rolled = 0;
  for (const a of [goblin, hero]) a.rollSavingThrow = async () => { rolled++; return []; };
  const ask = (t) => ({ type: "rollGMSaves", payload: save({ activityUuid: null, targets: [t], requestId: "q" }) });
  await deliver("gm", ask(target()), "alice");
  assert.equal(rolled, 0);
  await deliver("gm", ask({ actor: hero.uuid, token: null, name: "Hero" }), "alice");
  assert.equal(rolled, 1);
});

test("saveResults: only from who was asked, and only for the creatures asked about", async () => {
  const mine = { token: goblinToken.uuid, result: { passed: true, total: 15 } };
  for (const [roller, right, wrong] of [["bob", "bob", "gm"], [null, "gm", "bob"]]) {
    as("alice");
    const waiting = requestSaves(roller, save());
    const { requestId } = take().payload;
    const answer = { type: "saveResults", payload: { to: "alice", requestId, results: [mine, { token: "other", result: { passed: false } }] } };
    await deliver("alice", answer, wrong);
    assert.equal(await settled(waiting), "waiting");
    await deliver("alice", answer, right);
    assert.deepEqual(await waiting, [mine]);
  }
});

test("reactionResult, reactionBusy: only from who was asked", async () => {
  for (const [actor, right, wrong] of [[() => rogue, "bob", "gm"], [() => goblin, "gm", "bob"]]) {
    as("alice");
    const waiting = askReaction(actor(), { actor: actor().uuid, options: [] }, { timeout: 40 });
    const { requestId } = take().payload;
    const reply = (type, extra = {}) => ({ type, payload: { to: "alice", requestId, ...extra } });
    await deliver("alice", reply("reactionResult", { result: { identifier: "forged" } }), wrong);
    assert.equal(await settled(waiting), "waiting");
    await deliver("alice", reply("reactionBusy"), right);
    await flush(60);                                               // past the first wait: it was extended
    assert.ok(pendingReactions.has(requestId));
    await deliver("alice", reply("reactionResult", { result: { identifier: "shield" } }), right);
    assert.deepEqual(await waiting, { identifier: "shield" });
  }
  as("alice");
  const waiting = askReaction(rogue, { actor: rogue.uuid }, { timeout: 40 });
  const { requestId } = take().payload;
  await deliver("alice", { type: "reactionBusy", payload: { to: "alice", requestId } }, "gm");
  await flush(60);
  assert.equal(await settled(waiting), null);                      // a forged "busy" doesn't extend it
});

test("a reaction is asked of the GM only for a creature with no player there, and answered to the sender", async () => {
  let asked = 0;
  env.prompts.choice = async () => { asked++; return "none"; };
  settings.reactionPrompts = "all";
  for (const a of [goblin, rogue]) makeItem(a, "ud", "uncanny-dodge", [{ type: "utility" }]);
  const ask = (actor) => ({ type: "offerReactionGM", payload: { actor: actor.uuid, options: ["uncanny-dodge"], requestId: "q", from: "bob" } });
  await deliver("gm", ask(rogue), "alice");
  assert.equal(asked, 0);
  assert.equal(take().payload.to, "alice");
  await deliver("gm", ask(goblin), "alice");
  assert.equal(asked, 1);
  assert.equal(take().payload.to, "alice");
});

test("a player's answers go to the real sender, whatever the message says", async () => {
  await deliver("bob", { type: "offerReaction", payload: { to: "bob", from: "gm", requestId: "q", actor: rogue.uuid, options: [] } }, "alice");
  assert.equal(take().payload.to, "alice");
  await deliver("bob", { type: "rollPlayerSave", payload: { ...save(), to: "bob", from: "gm", requestId: "q" } }, "alice");
  assert.equal(take().payload.to, "alice");
  as("bob");
  noteBusy({ requestId: "q", from: "alice" });
  assert.deepEqual(take(), { type: "reactionBusy", payload: { to: "alice", requestId: "q" } });
});
