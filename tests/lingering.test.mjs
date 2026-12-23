import { env } from "./env.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  rulesOf, triggerActivity, recordLingeringArea, triggerArea, turnBegins, onTurnChange, onTokenMoved, onRegionChanged,
  lingeringRunner, LINGERING_FLAG
} from "../scripts/native/lingering.mjs";

const { settings, uuids, scene, makeToken } = env;
const MODULE_ID = "scorpious187s-luck-dice-automation";
const runs = [];
lingeringRunner.run = async (activity, tokenDoc, usage) => { runs.push({ activity: activity.id, token: tokenDoc.id, usage: usage?.id ?? null }); };

let seq = 0;
beforeEach(() => {
  env.reset();
  runs.length = 0;
  settings.lingeringAreas = true;
  game.modules.set("scorpious187s-lib", { active: true, api: { utils: { primaryGM: () => game.user } } });
  game.combat = null;
  scene.regions = [];
});

/** A lingering spell on the caster, its trigger activity, and the caster's token. */
function spell({ identifier = "spirit-guardians", rules = "2024", range = "self", choice = false, special = false } = {}) {
  const caster = makeToken(`caster${++seq}`, "Cleric", { disposition: 1 });
  const activities = new Map();
  const item = {
    uuid: `Actor.${caster.id}.Item.sg`, name: identifier, flags: {},
    system: { identifier, source: { rules }, activities, target: { affects: { choice } } },
    clone(update) { return { ...item, flags: { dnd5e: { scaling: update["flags.dnd5e.scaling"] } }, system: item.system }; }
  };
  const make = (id, type, activation) => {
    const a = { id, type, item, activation: { type: activation }, range: { units: range }, target: { affects: { type: "creature" } },
      getUsageToken: () => caster.document };
    activities.set(id, a);
    return a;
  };
  make("cast", special ? "utility" : "save", "action");
  if (special) make("trigger", "save", "special");
  uuids.set(item.uuid, item);
  return { item, caster, activities };
}
function region(inside = [], flags = {}) {
  const r = { id: `region${++seq}`, uuid: `Scene.s.Region.${seq}`, parent: scene, inside, flags: { ...flags }, documentName: "Region",
    getFlag: (m, k) => r.flags[m]?.[k], async setFlag(m, k, v) { (r.flags[m] ??= {})[k] = v; } };
  scene.regions.push(r);
  return r;
}
function tagged(s, inside, extra = {}) {
  const trigger = triggerActivity(s.item);
  return region(inside, { [MODULE_ID]: { [LINGERING_FLAG]: { item: s.item.uuid, spell: s.item.system.identifier, activity: trigger.id, rules: s.item.system.source.rules, scaling: 0, usage: null, concentration: null, ...extra } } });
}
const combat = (round, turn, tokenId) => ({ round, turn, tokenId });

test("rules from the item's source; the trigger activity is the 'special' save in 2014 data", () => {
  assert.equal(rulesOf({ system: { source: { rules: "2014" } } }), "2014");
  assert.equal(rulesOf({ system: { source: { rules: "2024" } } }), "2024");
  const legacy = spell({ special: true });
  assert.equal(triggerActivity(legacy.item).id, "trigger");
  assert.equal(triggerActivity(spell().item).id, "cast");
});

test("casting tags the placed area with the spell", async () => {
  const s = spell({ rules: "2014", special: true });
  const r = region();
  await recordLingeringArea(s.activities.get("cast"), { scaling: 2 }, { templates: [r], message: { id: "use1" }, effects: [{ uuid: "Actor.c.ActiveEffect.conc", system: { type: "concentrating" } }] });
  assert.deepEqual(r.getFlag(MODULE_ID, LINGERING_FLAG), {
    item: s.item.uuid, spell: "spirit-guardians", activity: "trigger", actor: null, scaling: 2, rules: "2014", usage: "use1", concentration: "Actor.c.ActiveEffect.conc"
  });
  const other = region();
  await recordLingeringArea({ item: { system: { identifier: "fireball" } } }, {}, { templates: [other] });
  assert.equal(other.getFlag(MODULE_ID, LINGERING_FLAG), undefined);
});

test("2014: start of turn and the first entry on a turn; not end of turn", async () => {
  const s = spell({ rules: "2014", special: true });
  const goblin = makeToken("g", "Goblin").document;
  const r = tagged(s, ["g"]);
  assert.equal(await triggerArea(r, goblin, "end", "c:1:0"), false);
  assert.equal(await triggerArea(r, goblin, "start", "c:1:0"), true);
  assert.equal(await triggerArea(r, goblin, "enter", "c:1:1"), true);
  assert.equal(await triggerArea(r, goblin, "enter", "c:1:1"), false);     // not twice on a turn
  assert.equal(await triggerArea(r, goblin, "enter", "c:1:2"), true);
  assert.deepEqual(runs.map(x => x.activity), ["trigger", "trigger", "trigger"]);
});

test("2024: entering or ending a turn there, once per turn; not start of turn", async () => {
  const s = spell({ rules: "2024" });
  const goblin = makeToken("g", "Goblin").document;
  const r = tagged(s, ["g"]);
  assert.equal(await triggerArea(r, goblin, "start", "c:1:0"), false);
  assert.equal(await triggerArea(r, goblin, "enter", "c:1:0"), true);
  assert.equal(await triggerArea(r, goblin, "end", "c:1:0"), false);       // already this turn
  assert.equal(await triggerArea(r, goblin, "end", "c:1:1"), true);
  assert.equal(await triggerArea(r, goblin, "enter"), true);               // out of combat: no limit
  assert.equal(await triggerArea(r, goblin, "enter"), true);
});

test("2024: the cast's own save counts as that turn's; creatures it didn't affect still trigger", async () => {
  const s = spell({ identifier: "moonbeam", rules: "2024", range: "ft" });
  const inside = makeToken("in", "In").document, later = makeToken("later", "Later").document;
  game.combat = { id: "c", started: true, round: 1, turn: 0 };
  const r = region(["in"]);
  await recordLingeringArea(s.activities.get("cast"), {}, { templates: [r] });
  assert.deepEqual(r.getFlag(MODULE_ID, LINGERING_FLAG).cast, { turn: "c:1:0", tokens: ["in"] });
  assert.equal(await triggerArea(r, inside, "enter"), false);              // left and came back, the same turn
  assert.equal(await triggerArea(r, inside, "end", "c:1:0"), false);       // cast on its own turn
  assert.equal(await triggerArea(r, later, "enter"), true);
  assert.equal(await triggerArea(r, inside, "end", "c:1:1"), true);        // the next turn is a new one
  assert.equal(await triggerArea(r, inside, "end", "c:2:0"), true);
});

test("the cast doesn't count where only entering is limited, where it's another activity, or out of combat", async () => {
  const goblin = makeToken("g", "Goblin").document;
  game.combat = { id: "c", started: true, round: 1, turn: 0 };
  const cast = async (s) => { const r = region(["g"]); await recordLingeringArea(s.activities.get("cast"), {}, { templates: [r] }); return r; };
  assert.equal(await triggerArea(await cast(spell({ identifier: "moonbeam", rules: "2014", range: "ft" })), goblin, "enter"), true);
  assert.equal(await triggerArea(await cast(spell({ identifier: "web", rules: "2024", range: "ft" })), goblin, "enter"), true);
  const other = await cast(spell({ identifier: "wall-of-thorns", rules: "2024", range: "ft", special: true }));
  assert.equal(other.getFlag(MODULE_ID, LINGERING_FLAG).cast, undefined);
  assert.equal(await triggerArea(other, goblin, "end", "c:1:0"), true);
  game.combat = null;
  const calm = await cast(spell({ identifier: "moonbeam", rules: "2024", range: "ft" }));
  assert.equal(calm.getFlag(MODULE_ID, LINGERING_FLAG).cast, undefined);
  assert.equal(await triggerArea(calm, goblin, "enter"), true);
});

test("the caster isn't hit by their own emanation; allies aren't where the caster chooses", async () => {
  const s = spell({ choice: true });
  makeToken("foe", "Foe", { disposition: -1 });
  makeToken("pal", "Pal", { disposition: 1 });
  const r = tagged(s, [s.caster.id, "foe", "pal"]);
  assert.equal(await triggerArea(r, s.caster.document, "enter"), false);
  assert.equal(await triggerArea(r, scene.tokens.find(t => t.id === "pal"), "enter"), false);
  assert.equal(await triggerArea(r, scene.tokens.find(t => t.id === "foe"), "enter"), true);
});

test("dnd5e 6.1 antimagic: a spell's area doesn't trigger on a creature in it", async () => {
  const s = spell();
  s.item.type = "spell";
  makeToken("warded", "Warded", { disposition: -1 });
  makeToken("open", "Open", { disposition: -1 });
  const warded = scene.tokens.find(t => t.id === "warded"), open = scene.tokens.find(t => t.id === "open");
  warded.actor.statuses = new Set(["antimagic"]);
  const r = tagged(s, ["warded", "open"]);
  assert.equal(await triggerArea(r, warded, "enter"), false);
  assert.equal(await triggerArea(r, open, "enter"), true);
});

test("an area whose concentration ended doesn't trigger", async () => {
  const s = spell();
  const goblin = makeToken("g", "Goblin").document;
  const r = tagged(s, ["g"], { concentration: "Actor.c.ActiveEffect.gone" });
  assert.equal(await triggerArea(r, goblin, "enter"), false);
  uuids.set("Actor.c.ActiveEffect.gone", {});
  assert.equal(await triggerArea(r, goblin, "enter"), true);
});

test("turn changes: the prior creature's end of turn, the next one's start", async () => {
  const modern = spell({ rules: "2024" }), legacy = spell({ rules: "2014", special: true });
  makeToken("a", "A"); makeToken("b", "B");
  tagged(modern, ["a", "b"]); tagged(legacy, ["a", "b"]);
  const fight = { id: "c", started: true, scene, round: 1, turn: 1 };
  await onTurnChange(fight, combat(1, 0, "a"), combat(1, 1, "b"));
  assert.deepEqual(runs.map(x => [x.activity, x.token]), [["cast", "a"], ["trigger", "b"]]);
  // Not the trigger client: nothing.
  runs.length = 0;
  game.modules.set("scorpious187s-lib", { active: true, api: { utils: { primaryGM: () => ({ id: "otherGM" }) } } });
  await onTurnChange(fight, combat(1, 1, "b"), combat(2, 0, "a"));
  assert.equal(runs.length, 0);
});

test("stepping combat back triggers nothing, and coming to the same turn again doesn't trigger it twice", async () => {
  const modern = spell({ rules: "2024" }), legacy = spell({ rules: "2014", special: true });
  makeToken("a", "A"); makeToken("b", "B");
  tagged(modern, ["a", "b"]); tagged(legacy, ["a", "b"]);
  const fight = { id: "back", started: true, scene, round: 2, turn: 1 };
  const done = () => runs.splice(0).map(x => [x.activity, x.token]);
  await onTurnChange(fight, combat(2, 0, "a"), combat(2, 1, "b"));
  assert.deepEqual(done(), [["cast", "a"], ["trigger", "b"]]);
  await onTurnChange(fight, combat(2, 1, "b"), combat(2, 0, "a"));       // Previous Turn
  await onTurnChange(fight, combat(2, 0, "a"), combat(1, 1, "b"));       // …into the round before
  assert.deepEqual(done(), []);
  await onTurnChange(fight, combat(2, 0, "a"), combat(2, 1, "b"));       // forward again: already done
  assert.deepEqual(done(), []);
  await onTurnChange(fight, combat(2, 1, "b"), combat(3, 0, "a"));       // on to the next round
  assert.deepEqual(done(), [["cast", "b"], ["trigger", "a"]]);
});

test("turn changes: every area goes by the turn that ended, though Foundry reuses its object meanwhile", async () => {
  makeToken("a", "A"); makeToken("b", "B");
  tagged(spell({ rules: "2024" }), ["a"]);
  const second = tagged(spell({ rules: "2024" }), ["a"]);
  const fight = { id: "reuse", started: true, scene, round: 1, turn: 1 };
  const prior = combat(1, 0, "a");
  const change = onTurnChange(fight, prior, combat(1, 1, "b"));
  Object.assign(prior, combat(1, 1, "b"));
  await change;
  assert.equal(runs.length, 2);
  assert.equal(await triggerArea(second, scene.tokens.find(t => t.id === "a"), "end", "reuse:1:0"), false);   // noted as that turn's
});

test("whether a turn begins: not on going back or coming to it again, nor when only the order changes", () => {
  const at = (round, turn, combatantId) => ({ round, turn, combatantId, tokenId: `t${combatantId}` });
  const fight = {};
  assert.equal(turnBegins(fight, at(0, null, null), at(1, 0, "a")), true);
  assert.equal(turnBegins(fight, at(1, 0, "a"), at(1, 1, "b")), true);
  assert.equal(turnBegins(fight, at(1, 1, "b"), at(1, 2, "b")), false);   // someone joined ahead of b
  assert.equal(turnBegins(fight, at(1, 2, "b"), at(1, 1, "b")), false);   // …and left
  assert.equal(turnBegins(fight, at(1, 1, "b"), at(1, 1, "c")), true);    // b was removed: c is next, in its place
  assert.equal(turnBegins(fight, at(1, 1, "c"), at(2, 0, "a")), true);
  assert.equal(turnBegins(fight, at(2, 0, "a"), at(1, 1, "c")), false);   // Previous Turn
  assert.equal(turnBegins(fight, at(1, 1, "c"), at(2, 0, "a")), false);
  assert.equal(turnBegins(fight, at(2, 0, "a"), at(3, 0, "a")), true);    // alone in it
  const reloaded = {};                                                    // a client that joined during a's turn
  assert.equal(turnBegins(reloaded, at(2, 0, "a"), at(1, 1, "c")), false);
  assert.equal(turnBegins(reloaded, at(1, 1, "c"), at(2, 0, "a")), false);
});

test("movement: entering along the path; 2024 areas moving onto others; tagging isn't entering", async () => {
  const modern = spell({ rules: "2024" }), legacy = spell({ rules: "2014", special: true });
  const mover = makeToken("m", "Mover").document;
  makeToken("o", "Other");
  const r24 = tagged(modern, []), r14 = tagged(legacy, []);
  await onRegionChanged(r24, { flags: { [MODULE_ID]: {} } });              // tagged: note who's inside
  await onRegionChanged(r14, { flags: { [MODULE_ID]: {} } });

  // The mover passes through both areas (ends outside).
  mover.segmentizeRegionMovementPath = () => [{ type: 1 }, { type: -1 }];
  await onTokenMoved(mover, { origin: { x: 0, y: 0 }, passed: { waypoints: [{ x: 1, y: 1 }] } });
  assert.deepEqual(runs.map(x => x.token).sort(), ["m", "m"]);

  // The 2024 area now covers "o" (moved with its caster); the 2014 one too, which doesn't count.
  runs.length = 0;
  r24.inside.push("o"); r14.inside.push("o");
  mover.segmentizeRegionMovementPath = () => [];
  await onTokenMoved(mover, { origin: { x: 1, y: 1 }, passed: { waypoints: [] } });
  assert.deepEqual(runs.map(x => [x.activity, x.token]), [["cast", "o"]]);
});

test("the setting off: nothing is tagged or triggered", async () => {
  settings.lingeringAreas = false;
  const s = spell();
  const r = region();
  await recordLingeringArea(s.activities.get("cast"), {}, { templates: [r] });
  assert.equal(r.getFlag(MODULE_ID, LINGERING_FLAG), undefined);
  makeToken("a", "A");
  tagged(s, ["a"]);
  await onTurnChange({ id: "c", started: true, scene }, combat(1, 0, "a"), combat(1, 1, "a"));
  assert.equal(runs.length, 0);
});

test("spells whose own text differs: when each acts", async () => {
  const goblin = makeToken("g", "Goblin").document;
  const acts = async (identifier, rules) => {
    const out = [];
    for (const kind of ["start", "end", "enter"]) {
      if (await triggerArea(tagged(spell({ identifier, rules }), ["g"]), goblin, kind, "c:1:0")) out.push(kind);
    }
    return out.join("+");
  };
  assert.equal(await acts("web", "2024"), "start+enter");
  assert.equal(await acts("web", "2014"), "start+enter");
  assert.equal(await acts("stinking-cloud", "2024"), "start");
  assert.equal(await acts("stinking-cloud", "2014"), "start");
  for (const id of ["insect-plague", "incendiary-cloud", "wall-of-thorns"]) assert.equal(await acts(id, "2014"), "end+enter", id);
  for (const id of ["insect-plague", "incendiary-cloud", "wall-of-thorns", "black-tentacles", "moonbeam"]) assert.equal(await acts(id, "2024"), "end+enter", id);
  assert.equal(await acts("moonbeam", "2014"), "start+enter");
  // An area tagged by an earlier version, without its spell: the usual timing.
  const old = tagged(spell({ identifier: "web", rules: "2024" }), ["g"], { spell: undefined });
  assert.equal(await triggerArea(old, goblin, "end", "c:1:0"), true);
});

test("2024 Web: entering, then the start of a later turn, each act; it moving onto a creature doesn't", async () => {
  const web = spell({ identifier: "web", rules: "2024" });
  const mover = makeToken("m", "Mover").document;
  makeToken("o", "Other");
  const r = tagged(web, []);
  await onRegionChanged(r, { flags: { [MODULE_ID]: {} } });
  r.inside.push("o");
  mover.segmentizeRegionMovementPath = () => [];
  await onTokenMoved(mover, { origin: { x: 1, y: 1 }, passed: { waypoints: [] } });
  assert.equal(runs.length, 0);
  assert.equal(await triggerArea(r, mover, "enter", "c:1:0"), true);
  assert.equal(await triggerArea(r, mover, "enter", "c:1:0"), false);
  assert.equal(await triggerArea(r, mover, "start", "c:1:0"), true);
});

test("the SRD's Black Tentacles is tagged like Evard's", async () => {
  const s = spell({ identifier: "black-tentacles" });
  const r = region();
  await recordLingeringArea(s.activities.get("cast"), {}, { templates: [r] });
  assert.equal(r.getFlag(MODULE_ID, LINGERING_FLAG).spell, "black-tentacles");
});
