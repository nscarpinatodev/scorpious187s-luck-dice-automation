import { env } from "./env.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { onEffectCreated, onTurnEndRepeatSaves, onDamageAppliedRepeat, repeatEffects, REPEAT_FLAG } from "../scripts/native/repeat-saves.mjs";
import { repeatRule, stageApplies, plainText } from "../scripts/native/repeat-rules.mjs";
import { permitted } from "../scripts/native/senders.mjs";
import { saveEffectApplies } from "../scripts/native/effects.mjs";

const { settings, uuids, scene, makeToken } = env;
const MODULE_ID = "scorpious187s-luck-dice-automation";

beforeEach(() => {
  env.reset();
  settings.repeatSaves = true;
  settings.saveAutomation = "full";
  game.users = [game.user];
  game.modules.set("scorpious187s-lib", { active: true, api: { utils: { primaryGM: () => game.user } } });
});

function holdPerson({ identifier = "hold-person", dc = 15 } = {}) {
  const activity = { uuid: `Actor.cleric.Item.${identifier}.Activity.save`, item: { name: "Hold Person", system: { identifier } },
    save: { ability: ["wis"], dc: { value: dc } } };
  uuids.set(activity.uuid, activity);
  return activity;
}
/** A creature with effects, whose saves pass or fail as told. */
function creature(id, { passes = [] } = {}) {
  const token = makeToken(id, id);
  const actor = token.document.actor;
  const effects = new Map();
  Object.assign(actor, {
    effects: Object.assign([...effects.values()], { get: (eid) => effects.get(eid) }),
    testUserPermission: () => false,
    saves: [],
    async rollSavingThrow(config) {
      const passed = passes.shift() ?? false;
      actor.saves.push(config);
      return [{ parent: { id: `save${actor.saves.length}`, rolls: [{ isSuccess: passed, total: passed ? 18 : 6 }] } }];
    }
  });
  actor.addEffect = (effect) => {
    effects.set(effect.id, effect);
    effect.parent = actor;
    effect.delete = async () => { effects.delete(effect.id); actor.effects = Object.assign([...effects.values()], { get: (eid) => effects.get(eid) }); };
    actor.effects = Object.assign([...effects.values()], { get: (eid) => effects.get(eid) });
    return effect;
  };
  return { token, actor };
}
function effect(id, originActivity, { flags = {}, concentration = false } = {}) {
  const e = { id, name: id, disabled: false, flags: structuredClone(flags), system: { origin: { activity: originActivity }, ...(concentration ? { type: "concentrating" } : {}) },
    getFlag: (m, k) => e.flags[m]?.[k], async setFlag(m, k, v) { (e.flags[m] ??= {})[k] = v; } };
  return e;
}
const fight = { id: "c", started: true, scene, round: 1, turn: 1 };
let round = 10;
/** The end of one of its turns, in a new round each time. */
const ended = (tokenId) => ({ round: round++, turn: 0, tokenId });

test("an effect from a repeat-save spell is tagged with its save", async () => {
  const hp = holdPerson();
  const { actor } = creature("goblin");
  const paralyzed = actor.addEffect(effect("paralyzed", hp.uuid));
  paralyzed.parent.documentName = "Actor";
  await onEffectCreated(paralyzed);
  assert.deepEqual(paralyzed.getFlag(MODULE_ID, REPEAT_FLAG), { ability: "wis", dc: 15, activity: hp.uuid, name: "Hold Person" });
});

test("not tagged: other spells, the concentration effect, the setting off", async () => {
  const fireball = holdPerson({ identifier: "fireball" });
  const hp = holdPerson();
  const { actor } = creature("goblin");
  actor.documentName = "Actor";
  const other = actor.addEffect(effect("burn", fireball.uuid));
  const conc = actor.addEffect(effect("conc", hp.uuid, { concentration: true }));
  await onEffectCreated(other); await onEffectCreated(conc);
  assert.equal(other.getFlag(MODULE_ID, REPEAT_FLAG), undefined);
  assert.equal(conc.getFlag(MODULE_ID, REPEAT_FLAG), undefined);
  settings.repeatSaves = false;
  const later = actor.addEffect(effect("p2", hp.uuid));
  await onEffectCreated(later);
  assert.equal(later.getFlag(MODULE_ID, REPEAT_FLAG), undefined);
});

test("end of its turn: a pass removes the spell's effects; a fail keeps them", async () => {
  const hp = holdPerson();
  const flag = { [MODULE_ID]: { [REPEAT_FLAG]: { ability: "wis", dc: 15, activity: hp.uuid, name: "Hold Person" } } };
  const failing = creature("orc", { passes: [false] });
  failing.actor.addEffect(effect("paralyzed", hp.uuid, { flags: flag }));
  await onTurnEndRepeatSaves(fight, ended("orc"));
  assert.equal(failing.actor.saves.length, 1);
  assert.deepEqual(failing.actor.saves[0], { ability: "wis", target: 15, "scorpious187s-luck-dice-automation": { noDialog: true } });
  assert.equal(repeatEffects(failing.actor).length, 1);

  const passing = creature("goblin", { passes: [true] });
  passing.actor.addEffect(effect("paralyzed", hp.uuid, { flags: flag }));
  passing.actor.addEffect(effect("companion", hp.uuid, { flags: flag }));          // same spell: one save
  await onTurnEndRepeatSaves(fight, ended("goblin"));
  assert.equal(passing.actor.saves.length, 1);
  assert.equal(repeatEffects(passing.actor).length, 0);
  assert.match(env.notes.at(-1), /goblin shook off Hold Person/);
});

test("only out of combat no; only for the creature whose turn ended; not on other clients", async () => {
  const hp = holdPerson();
  const flag = { [MODULE_ID]: { [REPEAT_FLAG]: { ability: "wis", dc: 15, activity: hp.uuid, name: "Hold Person" } } };
  const { actor } = creature("goblin", { passes: [true] });
  actor.addEffect(effect("paralyzed", hp.uuid, { flags: flag }));
  await onTurnEndRepeatSaves({ ...fight, started: false }, ended("goblin"));
  await onTurnEndRepeatSaves(fight, ended("someone-else"));
  game.modules.set("scorpious187s-lib", { active: true, api: { utils: { primaryGM: () => ({ id: "otherGM" }) } } });
  await onTurnEndRepeatSaves(fight, ended("goblin"));
  assert.equal(actor.saves.length, 0);
});

test("stepping combat back a turn or a round isn't the end of a turn: no save", async () => {
  const hp = holdPerson();
  const flag = { [MODULE_ID]: { [REPEAT_FLAG]: { ability: "wis", dc: 15, activity: hp.uuid, name: "Hold Person" } } };
  const { actor } = creature("goblin");
  actor.addEffect(effect("paralyzed", hp.uuid, { flags: flag }));
  const at = (round, turn) => ({ round, turn, tokenId: "goblin" });
  await onTurnEndRepeatSaves(fight, at(2, 1), { round: 2, turn: 0 });   // Previous Turn
  await onTurnEndRepeatSaves(fight, at(2, 0), { round: 1, turn: 3 });   // …into the round before
  assert.equal(actor.saves.length, 0);
  await onTurnEndRepeatSaves(fight, at(2, 1), { round: 2, turn: 2 });   // the next turn
  await onTurnEndRepeatSaves(fight, at(2, 3), { round: 3, turn: 0 });   // the next round
  assert.equal(actor.saves.length, 2);
});

test("a turn ended again after going back: one save for each effect, but one put on it meanwhile still gets its own", async () => {
  const hp = holdPerson(), slow = holdPerson({ identifier: "slow" });
  const flag = (activity) => ({ [MODULE_ID]: { [REPEAT_FLAG]: { ability: "wis", dc: 15, activity: activity.uuid, name: "Spell" } } });
  const { actor } = creature("ogre");
  actor.addEffect(effect("held", hp.uuid, { flags: flag(hp) }));
  const turn = { round: 5, turn: 1, tokenId: "ogre" }, next = { round: 5, turn: 2 };
  await onTurnEndRepeatSaves(fight, turn, next);
  assert.equal(actor.saves.length, 1);
  await onTurnEndRepeatSaves(fight, next, turn);                         // Previous Turn
  await onTurnEndRepeatSaves(fight, turn, next);
  assert.equal(actor.saves.length, 1);
  actor.addEffect(effect("slowed", slow.uuid, { flags: flag(slow) }));   // back once more, and slowed there
  await onTurnEndRepeatSaves(fight, turn, next);
  assert.equal(actor.saves.length, 2);
  await onTurnEndRepeatSaves(fight, { ...turn, round: 6 }, { round: 6, turn: 2 });
  assert.equal(actor.saves.length, 4);                                   // the next round: both
});

// ── Rules: when each effect is saved against ──────────────────────────────────
let seq = 0;
/** An item with one save activity and its effects ({ name: [statuses] }), as dnd5e holds them. */
function makeItem({ name = "Feature", type = "feat", identifier = "", rules = "2024", text = "", effects = {}, dc = 15, ability = "wis" } = {}) {
  const id = `i${++seq}`;
  const item = { name, type, uuid: `Actor.mon.Item.${id}`, system: { identifier, source: { rules }, description: { value: text }, activities: new Map() } };
  item.effects = Object.entries(effects).map(([n, statuses], i) => ({ id: `${id}e${i}`, _id: `${id}e${i}`, name: n, type: "base", statuses: new Set(statuses),
    toObject: () => ({ name: n, img: "i.webp", statuses: [...statuses], duration: { value: 1, units: "minutes" }, system: { changes: [] } }) }));
  const activity = { id: "save", uuid: `${item.uuid}.Activity.save`, type: "save", item, actor: { uuid: "Actor.mon" }, save: { ability: [ability], dc: { value: dc } },
    effects: item.effects.map(e => ({ _id: e.id })) };
  item.system.activities.set("save", activity);
  uuids.set(activity.uuid, activity);
  return { item, activity, rule: (n) => repeatRule(activity, item.effects.find(e => e.name === n)) };
}
/** One of the item's effects on a creature, as created from its activity. */
async function applied(actor, { item, activity }, name) {
  const source = item.effects.find(e => e.name === name);
  const e = Object.assign(actor.addEffect(effect(name, activity.uuid)), { statuses: new Set(source.statuses), duration: {},
    async unsetFlag(m, k) { delete e.flags[m]?.[k]; },
    async setFlag(m, k, v) { e.flags[m] = { ...e.flags[m], [k]: { ...(e.flags[m]?.[k] ?? {}), ...structuredClone(v) } }; },   // Foundry merges
    async update(changes) { Object.assign(e, changes, changes.statuses ? { statuses: new Set(changes.statuses) } : {}); } });
  actor.documentName = "Actor";
  uuids.set(actor.uuid, actor);
  await onEffectCreated(e);
  return e;
}
const flagOf = (e) => e.getFlag(MODULE_ID, REPEAT_FLAG);
const spellRule = (identifier, rules, effects) => makeItem({ type: "spell", identifier, rules, effects }).rule(Object.keys(effects)[0]);

test("spells: when each is saved against", () => {
  for (const id of ["bane", "mind-spike", "irresistible-dance", "ottos-irresistible-dance", "prismatic-spray", "compulsion"]) {
    assert.equal(spellRule(id, "2024", { X: ["charmed"] }), null, id);
  }
  for (const id of ["dominate-person", "dominate-beast", "dominate-monster"]) assert.deepEqual(spellRule(id, "2014", { X: ["charmed"] }), { when: "damage" });
  for (const id of ["hold-person", "sunburst", "weird", "phantasmal-killer", "slow"]) assert.deepEqual(spellRule(id, "2024", { X: [] }), {}, id);
  assert.deepEqual(spellRule("fear", "2024", { Fear: ["frightened"] }), { unseen: true });
  assert.deepEqual(spellRule("hideous-laughter", "2024", { X: ["prone"] }), { when: "both", damageAdvantage: true });
  assert.deepEqual(spellRule("flesh-to-stone", "2014", { X: ["restrained"] }), { tally: 3, becomes: { status: "petrified" } });
  assert.deepEqual(spellRule("power-word-stun", "2024", { X: ["stunned"] }), { ability: "con" });
  assert.equal(spellRule("power-word-stun", "2024", { "No Movement": [] }), null);
  assert.deepEqual(spellRule("wrathful-smite", "2024", { X: ["frightened"] }), {});
  assert.equal(spellRule("wrathful-smite", "2014", { X: ["frightened"] }), null);
  assert.deepEqual(spellRule("eyebite", "2014", { "Eyebite: Sickened": [] }), {});
  assert.equal(spellRule("eyebite", "2024", { Sickened: ["poisoned"] }), null);
  assert.equal(spellRule("sleep", "2014", { X: ["unconscious"] }), null);
});

test("monster abilities: read from the description, as the SRD words them", () => {
  const one = (text, effects = { Scared: ["frightened"] }) => makeItem({ text, effects }).rule(Object.keys(effects)[0]);
  assert.deepEqual(one("<p>Failure: The target has the &amp;Reference[Frightened apply=false] condition and repeats the save at the end of each of its turns, ending the effect on itself on a success.</p>"), {});
  assert.deepEqual(one("<p>The target must succeed on a [[/save activity=x]] or become frightened for 1 minute. A creature can repeat the saving throw at the end of each of its turns, ending the effect on itself on a success.</p>"), {});
  assert.deepEqual(one("At the end of each of its turns, the Frightened target [[/save]]{repeats the save}, ending the effect on itself on a success."), {});
  assert.deepEqual(one("Whenever the frightened target takes damage, the target can repeat the saving throw. On a success, the effect ends."), { when: "damage" });
  assert.deepEqual(one("The frightened target can repeat the saving throw at the end of each of its turns, with disadvantage if the hag is within line of sight, ending the effect on itself on a success."), { wary: true });
  assert.equal(one("The frightened target can repeat the saving throw every 24 hours."), null);
  assert.equal(one("The target is frightened until the end of its next turn."), null);
  assert.equal(one("The frightened target can take an action to repeat the saving throw at the end of each of its turns."), null);
  assert.equal(one("The target is poisoned. At the start of each of its turns it must repeat the save.", { P: ["poisoned"] }), null);
  assert.equal(plainText("<p>A&nbsp;target&rsquo;s &amp;Reference[Prone]{down}</p>"), "a target's down");
});

test("an item with several effects: only the one its sentence is about", () => {
  const visage = makeItem({ text: "Each creature must save or be frightened for 1 minute. If it fails by 5 or more, it also ages. A frightened target can repeat the saving throw at the end of each of its turns, ending the frightened condition on itself on a success.",
    effects: { Horrified: ["frightened"], Aging: [], Floored: ["prone"] } });
  assert.deepEqual(visage.rule("Horrified"), {});
  assert.equal(visage.rule("Aging"), null);
  assert.equal(visage.rule("Floored"), null);
});

const BREATH = "First Failure: The target has the &amp;Reference[Incapacitated] condition until the end of its next turn, when it repeats the save. Second Failure: The target has the &amp;Reference[Paralyzed] condition, and it repeats the save at the end of each of its turns, ending the effect on itself on a success.";
const breath = () => makeItem({ name: "Paralyzing Breath", ability: "con", text: BREATH, effects: { Incapacitated: ["incapacitated"], Paralyzed: ["paralyzed"] } });

test("two stages: a first failure brings only the first, unless it fails by enough", () => {
  const { item, activity } = breath();
  const [first, second] = item.effects;
  assert.equal(saveEffectApplies(activity, first, false), true);
  assert.equal(saveEffectApplies(activity, second, false), false);
  const gaze = makeItem({ text: "If the saving throw fails by 5 or more, the creature is instantly petrified. Otherwise, a creature that fails the save begins to turn to stone and is restrained. The restrained creature must repeat the saving throw at the end of its next turn, becoming petrified on a failure or ending the effect on a success.",
    effects: { Petrifying: ["restrained"], Stone: ["petrified"] } });
  const [slow, stone] = gaze.item.effects;
  assert.deepEqual([4, 5].map(by => [stageApplies(gaze.activity, slow, by), stageApplies(gaze.activity, stone, by)]), [[true, false], [false, true]]);
  // Neither stage of anything else is held back.
  const roar = makeItem({ text: "The target is frightened and prone.", effects: { A: ["frightened"], B: ["prone"] } });
  assert.ok(roar.item.effects.every(e => stageApplies(roar.activity, e)));
});

test("two stages: the second failure turns the effect into the next, with that one's own repeat save", async () => {
  const { actor } = creature("fighter", { passes: [false, false, true] });
  const e = await applied(actor, breath(), "Incapacitated");
  assert.equal(flagOf(e).once, true);
  e.duration.expired = true;                                               // it has run out by the time it's saved against
  await onTurnEndRepeatSaves(fight, ended("fighter"));
  assert.deepEqual([e.name, [...e.statuses]], ["Paralyzed", ["paralyzed"]]);
  assert.equal(flagOf(e).once, undefined);
  await onTurnEndRepeatSaves(fight, ended("fighter"));
  assert.equal(actor.effects.length, 1);
  await onTurnEndRepeatSaves(fight, ended("fighter"));
  assert.equal(actor.effects.length, 0);
  assert.equal(actor.saves.length, 3);
});

test("two stages: applied on the creature's own turn, it waits for the end of the next one", async () => {
  const { actor } = creature("fighter", { passes: [true] });
  game.combat = { ...fight, turn: 0, combatant: { actor } };
  const e = await applied(actor, breath(), "Incapacitated");
  game.combat = null;
  await onTurnEndRepeatSaves(fight, { ...ended("fighter"), round: 1 });    // the turn it was applied on
  assert.equal(actor.saves.length, 0);
  await onTurnEndRepeatSaves(fight, { ...ended("fighter"), round: 2 });
  assert.equal(actor.saves.length, 1);
  assert.equal(actor.effects.includes(e), false);
});

test("2024 Sleep, with no effect of its own for the second stage: Unconscious, as dnd5e has it", async () => {
  CONFIG.DND5E = { ...CONFIG.DND5E, conditionTypes: { unconscious: { name: "Unconscious", statuses: ["incapacitated"], riders: ["prone"] } } };
  const { actor } = creature("guard", { passes: [false] });
  const e = await applied(actor, makeItem({ name: "Sleep", type: "spell", identifier: "sleep", effects: { Sleeping: ["incapacitated"] } }), "Sleeping");
  await onTurnEndRepeatSaves(fight, ended("guard"));
  assert.deepEqual([e.name, ...e.statuses], ["Unconscious", "unconscious", "incapacitated"]);
  assert.equal(flagOf(e), undefined);
  await onTurnEndRepeatSaves(fight, ended("guard"));
  assert.equal(actor.saves.length, 1);
});

test("Flesh to Stone: three failures petrify, three successes end it, counted on the effect", async () => {
  const stone = () => makeItem({ name: "Flesh to Stone", type: "spell", identifier: "flesh-to-stone", ability: "con", effects: { Turning: ["restrained"] } });
  const { actor } = creature("ogre", { passes: [false, true, false, true, false] });
  const e = await applied(actor, stone(), "Turning");
  for (let i = 0; i < 4; i++) await onTurnEndRepeatSaves(fight, ended("ogre"));
  assert.deepEqual(flagOf(e).counts, { passed: 2, failed: 2 });
  assert.deepEqual([...e.statuses], ["restrained"]);
  await onTurnEndRepeatSaves(fight, ended("ogre"));
  assert.deepEqual([...e.statuses], ["petrified"]);
  assert.equal(flagOf(e), undefined);
  const { actor: lucky } = creature("troll", { passes: [true, true, true] });
  await applied(lucky, stone(), "Turning");
  for (let i = 0; i < 3; i++) await onTurnEndRepeatSaves(fight, ended("troll"));
  assert.equal(lucky.effects.length, 0);
});

test("on damage: Dominate Person only then; Hideous Laughter then too, with Advantage", async () => {
  const { actor } = creature("guard", { passes: [false, true] });
  await applied(actor, makeItem({ name: "Dominate Person", type: "spell", identifier: "dominate-person", effects: { Dominated: ["charmed"] } }), "Dominated");
  await onTurnEndRepeatSaves(fight, ended("guard"));
  assert.equal(actor.saves.length, 0);
  await onDamageAppliedRepeat(actor, -5);                                  // healing
  assert.equal(actor.saves.length, 0);
  await Promise.all([onDamageAppliedRepeat(actor, 5), onDamageAppliedRepeat(actor, 5), onDamageAppliedRepeat(actor, 5)]);
  assert.equal(actor.saves.length, 2);                                     // the second ended it: nothing left for the third
  assert.equal(actor.effects.length, 0);
  assert.equal(actor.saves[0].advantage, undefined);

  const { actor: laughing } = creature("orc", { passes: [false, false] });
  await applied(laughing, makeItem({ name: "Hideous Laughter", type: "spell", identifier: "hideous-laughter", effects: { Laughter: ["prone"] } }), "Laughter");
  await onDamageAppliedRepeat(laughing, 3);
  await onTurnEndRepeatSaves(fight, ended("orc"));
  assert.deepEqual(laughing.saves.map(s => s.advantage), [true, undefined]);
});

test("damage a player's client applied is passed to the GM's", async () => {
  const { actor } = creature("hero");
  await applied(actor, makeItem({ type: "spell", identifier: "dominate-person", effects: { Dominated: ["charmed"] } }), "Dominated");
  game.modules.set("scorpious187s-lib", { active: true, api: { utils: { primaryGM: () => ({ id: "otherGM" }) } } });
  await onDamageAppliedRepeat(actor, 5);
  assert.equal(actor.saves.length, 0);
});

test("Fear: no save while the caster is in sight", async () => {
  const { actor } = creature("guard", { passes: [true] });
  const fear = makeItem({ name: "Fear", type: "spell", identifier: "fear", effects: { Fear: ["frightened"] } });
  const caster = makeToken("wiz", "Wizard");
  fear.activity.getUsageToken = () => caster.document;
  await applied(actor, fear, "Fear");
  await onTurnEndRepeatSaves(fight, ended("guard"));
  assert.equal(actor.saves.length, 0);
  fear.activity.getUsageToken = () => null;                                // gone from the scene
  await onTurnEndRepeatSaves(fight, ended("guard"));
  assert.equal(actor.saves.length, 1);
});

test("an effect that has run out, or a creature that's dead, isn't saved for", async () => {
  const hold = () => makeItem({ type: "spell", identifier: "hold-person", effects: { P: ["paralyzed"] } });
  const { actor } = creature("guard");
  (await applied(actor, hold(), "P")).duration.expired = true;
  await onTurnEndRepeatSaves(fight, ended("guard"));
  const { actor: dead } = creature("orc");
  await applied(dead, hold(), "P");
  dead.statuses = new Set(["dead"]);
  await onTurnEndRepeatSaves(fight, ended("orc"));
  assert.equal(actor.saves.length + dead.saves.length, 0);
});

test("the GM's client takes a damage request only for the sender's own creature", async () => {
  const { actor } = creature("hero");
  uuids.set(actor.uuid, actor);
  const owner = { id: "owner", name: "Owner", isGM: false }, other = { id: "other", name: "Other", isGM: false };
  game.users = Object.assign([game.user, owner, other], { get: (id) => [game.user, owner, other].find(u => u.id === id) });
  actor.testUserPermission = (user) => user === owner;
  const ask = (id) => permitted("repeatOnDamage", { actor: actor.uuid, source: "Actor.mon", extra: 1 }, id);
  assert.deepEqual(await ask("owner"), { actor: actor.uuid, source: "Actor.mon" });
  assert.equal(await ask("other"), null);
});
