// ── Scorpious187's Luck Dice Automation — Native dnd5e 6 ──────────────────────
// Lingering areas: spells whose area keeps working after the cast (Spirit
// Guardians, Moonbeam, Cloud of Daggers…).
//
// The "lingeringAreas" setting. When one of these spells places its area, the
// caster's client tags the region with the spell (item, the activity that runs
// on a trigger, cast level, caster, its concentration effect, rules version).
// The primary GM's client then watches for triggers, following each spell's own
// rules (its source: 2014 or 2024):
//   2014 — a creature starts its turn there, or enters it for the first time on a turn;
//   2024 — a creature enters it (or the area moves onto it) or ends its turn
//          there, at most once per turn (the cast's own save or damage counts);
//   and the spells that differ from these (AREA_TIMING): 2024 Web and both Stinking Clouds act at the start of a
//          turn, 2014 Insect Plague, Incendiary Cloud and Wall of Thorns at the end.
// A trigger runs the spell's save through the save automation setting (request
// the save; in full mode also roll and apply the damage and effects), or rolls
// and applies a damage-only area's damage in full mode. The caster is left out of
// their own emanation, and for areas where the caster chooses who's affected,
// their allies. Once the spell's concentration ends, its area stops triggering.
// Wall of Fire isn't included: its damage depends on which side of the wall.

import { requestApplyDamage } from "./apply.mjs";
import { automateSaves } from "./saves.mjs";
import { MODULE_ID, debug, getSaveAutomation, getPrimaryGM, isLingeringAreasEnabled, pendingLuckDamage, socket, NO_DIALOG, antimagicStops, isLike } from "./shared.mjs";
import { regionsOf, tokensInActivityArea } from "./targeting.mjs";

export const LINGERING_FLAG = "lingering";

/** By item identifier. */
export const LINGERING_SPELLS = new Set([
  "spirit-guardians", "moonbeam", "cloud-of-daggers", "insect-plague", "cloudkill", "sickening-radiance",
  "incendiary-cloud", "evards-black-tentacles", "black-tentacles", "stinking-cloud", "web", "blade-barrier", "wall-of-thorns"
]);

// When an area acts: at which end of a turn (turn), on entering it (enter), on the area moving onto a creature
// (moves); and whether all of it counts toward once per turn (once), or only entering does.
const DEFAULT_TIMING = {
  "2014": { turn: "start", enter: true, moves: false, once: false },
  "2024": { turn: "end", enter: true, moves: true, once: true }
};
const END_2014 = { "2014": { ...DEFAULT_TIMING["2014"], turn: "end" } };
/** Spells whose own text differs from their rules' usual timing, by identifier and rules. */
const AREA_TIMING = {
  "insect-plague": END_2014, "incendiary-cloud": END_2014, "wall-of-thorns": END_2014,
  "web": { "2024": DEFAULT_TIMING["2014"] },
  "stinking-cloud": {
    "2014": { ...DEFAULT_TIMING["2014"], enter: false },
    "2024": { ...DEFAULT_TIMING["2014"], enter: false }
  }
};

/** When a tagged area acts, from its tag. */
const timingOf = (data) => AREA_TIMING[data?.spell]?.[data?.rules] ?? DEFAULT_TIMING[data?.rules === "2014" ? "2014" : "2024"];

/** "2014" or "2024", from the item's source, else the world's rules version. */
export function rulesOf(item) {
  const rules = String(item?.system?.source?.rules ?? "");
  if (rules === "2014" || rules === "2024") return rules;
  try { return game.settings.get("dnd5e", "rulesVersion") === "legacy" ? "2014" : "2024"; } catch { return "2024"; }
}

/**
 * The activity a trigger runs: the save / damage activity marked "special" (2014 data); else, when there are
 * several, the one with no activation of its own (2024 data, e.g. Wall of Thorns' Traversal Save); else the first.
 */
export function triggerActivity(item) {
  const activities = [...(item?.system?.activities?.values?.() ?? [])].filter(a => isLike(a, "save") || isLike(a, "damage"));
  return activities.find(a => a.activation?.type === "special")
    ?? (activities.length > 1 ? activities.find(a => !a.activation?.type) : null)
    ?? activities[0] ?? null;
}

/** dnd5e.postUseActivity, on the caster's client: tag a lingering spell's placed area. */
export async function recordLingeringArea(activity, usageConfig, results) {
  if (!isLingeringAreasEnabled()) return;
  const item = activity?.item;
  if (!LINGERING_SPELLS.has(item?.system?.identifier)) return;
  const regions = regionsOf(results);
  const trigger = triggerActivity(item);
  if (!regions.length || !trigger) return;
  const concentration = (results?.effects ?? []).find(e => e?.system?.type === "concentrating" || e?.statuses?.has?.("concentrating"));
  const data = {
    item: item.uuid, spell: item.system.identifier, activity: trigger.id, actor: activity.actor?.uuid ?? null,
    scaling: Number(usageConfig?.scaling ?? item.flags?.dnd5e?.scaling ?? 0) || 0,
    rules: rulesOf(item), usage: results?.message?.id ?? null, concentration: concentration?.uuid ?? null
  };
  // Who the cast itself affects, and on which turn: where the spell acts once per turn, that was it. Only when the cast
  // runs the same activity as a trigger does (2024 Wall of Thorns' first save is another one).
  const turn = currentTurn();
  if (turn && trigger.id === activity.id) data.cast = { turn, tokens: tokensInActivityArea(activity, regions).map(t => t.id) };
  for (const region of regions) {
    // The caster placed it, so usually owns it; otherwise the primary GM tags it.
    if (region.isOwner !== false) await region.setFlag(MODULE_ID, LINGERING_FLAG, data);
    else socket?.emit("tagLingeringArea", { regionUuid: region.uuid, data });
  }
  debug(`lingering: ${item.name} (${data.rules}) tagged ${regions.length} area(s)`);
}

/** GM side: tag an area for a caster who can't update it. Only lingering spells' data. */
export async function tagLingeringArea({ regionUuid, data }) {
  const region = await fromUuid(regionUuid);
  if (!region || region.documentName !== "Region" || !data?.item) return;
  const item = await fromUuid(data.item);
  if (!LINGERING_SPELLS.has(item?.system?.identifier)) return;
  await region.setFlag(MODULE_ID, LINGERING_FLAG, data);
}

// ── The primary GM's watch ────────────────────────────────────────────────────

/** Whether this client runs the triggers: the primary GM (or the active GM without the lib). */
export function isTriggerClient() {
  const gm = getPrimaryGM();
  return gm ? gm.id === game.user.id : !!game.user.isActiveGM;
}

const lingeringRegions = (scene) => [...(scene?.regions ?? [])].filter(r => r.getFlag?.(MODULE_ID, LINGERING_FLAG));
const membersOf = (region) => new Set([...(region.parent?.tokens ?? [])]
  .filter(t => t.actor && safeInside(t, region)).map(t => t.id));
function safeInside(token, region) {
  try { return token.testInsideRegion(region); } catch { return false; }
}
const turnKeyOf = (combat, state) => combat?.started && state ? `${combat.id}:${state.round}:${state.turn}` : null;
const currentTurn = () => turnKeyOf(game.combat, game.combat);
/** Whether combat went back (Previous Turn / Round): Foundry announces that as a turn change too, but no turn ended or started. */
export const wentBack = (prior, current) => !!prior && !!current
  && (current.round < prior.round || (current.round === prior.round && (current.turn ?? prior.turn) < prior.turn));

// The latest round each combatant's turn has begun in, by combat.
const begun = new WeakMap();
/**
 * combatTurnChange, once per change, before anything is waited for: whether `current`'s turn begins now — not when combat
 * goes back, nor when it comes to a turn that had already begun, nor when only the turn order changed around it.
 */
export function turnBegins(combat, prior, current) {
  if (!begun.has(combat)) begun.set(combat, new Map());
  const rounds = begun.get(combat);
  const who = (state) => state?.combatantId ?? state?.tokenId ?? null;
  const note = (state) => { if (who(state)) rounds.set(who(state), Math.max(state.round, rounds.get(who(state)) ?? 0)); };
  note(prior); // it was their turn: that one began, even if this client wasn't here for it
  const already = (rounds.get(who(current)) ?? -1) >= current?.round;
  note(current);
  return !!who(current) && !already && !wentBack(prior, current);
}

// Who's inside each lingering area, by region id, so entering can be told from staying.
const members = new Map();
// The turn each (area, creature) last triggered, for the once-per-turn limits.
const lastTriggered = new Map();
// Triggers run one at a time.
let queue = Promise.resolve();

/** The spell's activity for a trigger, scaled to the cast level. */
async function areaActivity(data) {
  const item = await fromUuid(data.item);
  if (!item) return null;
  const scaled = data.scaling ? item.clone({ "flags.dnd5e.scaling": data.scaling }, { keepId: true }) : item;
  return scaled.system?.activities?.get?.(data.activity) ?? null;
}

/** Whether the spell is still going: its concentration effect, if it had one, still exists. */
function stillActive(data) {
  if (!data.concentration) return true;
  try { return !!fromUuidSync(data.concentration, { strict: false }); } catch { return false; }
}

/**
 * Whether the area affects this creature — the targeting rules of placed areas
 * (see tokensInActivityArea), minus the caster's allies where the caster chooses
 * who's affected. Being in the area is the caller's test: a creature passing
 * through counts though it ends its move outside.
 */
function affects(activity, tokenDoc) {
  const caster = activity.getUsageToken?.() ?? null;
  const type = activity.target?.affects?.type;
  if (type === "self") return !!caster && caster.id === tokenDoc.id;
  if (tokenDoc.actor?.statuses?.has?.("dead")) return false;
  // Antimagic (dnd5e 6.1+): a spell's area doesn't reach a creature in it.
  if (antimagicStops(tokenDoc.actor, activity)) return false;
  if (!caster) return true;
  if (tokenDoc.id === caster.id && activity.range?.units === "self") return false;
  if (type === "enemy" && tokenDoc.disposition === caster.disposition) return false;
  if ((type === "ally" || type === "willing") && tokenDoc.disposition !== caster.disposition) return false;
  const choice = activity.target?.affects?.choice || activity.item?.system?.target?.affects?.choice;
  return !(choice && tokenDoc.disposition === caster.disposition);
}

/** What a trigger does; replaceable in tests. */
export const lingeringRunner = { run: runAreaTrigger };

/**
 * A creature triggered an area: `kind` is "start" / "end" (of its turn) or
 * "enter". `turn` is the turn it belongs to (for the limits), when in combat.
 */
export async function triggerArea(region, tokenDoc, kind, turn = currentTurn()) {
  const data = region?.getFlag?.(MODULE_ID, LINGERING_FLAG);
  if (!data || !tokenDoc?.actor || !stillActive(data)) return false;
  const timing = timingOf(data);
  if (kind === "enter" ? !timing.enter : kind !== timing.turn) return false;
  // Usually, 2024: once per turn for anything. 2014: entering only counts the first time on a turn, and its start or
  // end once too, for a turn the GM went back from and comes to again.
  const limit = `${region.id}:${tokenDoc.id}${timing.once ? "" : `:${kind}`}`;
  if (turn && lastTriggered.get(limit) === turn) return false;
  if (turn && timing.once && data.cast?.turn === turn && data.cast.tokens?.includes?.(tokenDoc.id)) return false;

  const activity = await areaActivity(data);
  if (!activity || !affects(activity, tokenDoc)) return false;
  if (turn) lastTriggered.set(limit, turn);

  const usage = data.usage ? game.messages.get(data.usage) ?? null : null;
  // The cast's card carries the effects to apply, when the trigger is the same activity (2024 data).
  const sameUse = usage?.system?.activity?.id === activity.id || usage?.getAssociatedActivity?.()?.id === activity.id;
  const name = activity.item?.name ?? "area";
  console.log(`[${MODULE_ID}] lingering: ${tokenDoc.name} — ${kind === "enter" ? "entered" : `${kind === "start" ? "started" : "ended"} its turn in`} ${name}`);
  queue = queue.then(() => lingeringRunner.run(activity, tokenDoc, sameUse ? usage : null))
    .catch(err => console.error(`[${MODULE_ID}] lingering ${name}:`, err));
  await queue;
  return true;
}

/** Run a triggered area for one creature, per the save automation setting. */
async function runAreaTrigger(activity, tokenDoc, usage) {
  const mode = getSaveAutomation();
  if (mode === "off") return;
  const target = { actor: tokenDoc.actor.uuid, token: tokenDoc.uuid, name: tokenDoc.name };
  if (isLike(activity, "save")) return automateSaves(activity, [target], usage, mode);
  // A damage-only area: roll it at the creature; apply it in full mode.
  const rolls = await activity.rollDamage({ ...NO_DIALOG }, { configure: false }, {
    data: { system: { targets: [{ ...target, ac: tokenDoc.actor.system?.attributes?.ac?.value ?? null, img: tokenDoc.texture?.src }] } }
  });
  const message = rolls?.[0]?.parent;
  if (!message) return;
  await pendingLuckDamage.get(message.id);
  if (mode === "full") await requestApplyDamage(message, [target]);
}

/** combatTurnChange: the creature whose turn ended, and the one whose turn starts. Nothing when combat goes back. */
export async function onTurnChange(combat, prior, current) {
  if (!isLingeringAreasEnabled() || !isTriggerClient() || !combat?.started || wentBack(prior, current)) return;
  // Noted before anything is waited for: Foundry reuses `prior` for the next turn change.
  const endedTurn = turnKeyOf(combat, prior), startedTurn = turnKeyOf(combat, current);
  const scene = combat.scene ?? canvas.scene;
  const token = (id) => id ? scene?.tokens?.get?.(id) : null;
  const regions = lingeringRegions(scene);
  if (!regions.length) return;
  const ended = token(prior?.tokenId), starting = token(current?.tokenId);
  for (const region of regions) {
    if (ended && safeInside(ended, region)) await triggerArea(region, ended, "end", endedTurn);
    if (starting && safeInside(starting, region)) await triggerArea(region, starting, "start", startedTurn);
  }
}

/**
 * moveToken: the mover entering an area along its path (passing through counts);
 * and, for most 2024 spells, areas that moved onto other creatures (an emanation
 * moving with its caster).
 */
export async function onTokenMoved(tokenDoc, movement) {
  if (!isLingeringAreasEnabled() || !isTriggerClient()) return;
  const ENTER = globalThis.CONST?.REGION_MOVEMENT_SEGMENTS?.ENTER ?? 1;
  for (const region of lingeringRegions(tokenDoc.parent)) {
    const before = members.get(region.id) ?? membersOf(region);
    const now = membersOf(region);
    members.set(region.id, now);
    let entered = false;
    try {
      const waypoints = [movement?.origin, ...(movement?.passed?.waypoints ?? [])].filter(Boolean);
      entered = tokenDoc.segmentizeRegionMovementPath(region, waypoints).some(s => s.type === ENTER);
    } catch { entered = !before.has(tokenDoc.id) && now.has(tokenDoc.id); }
    if (entered) await triggerArea(region, tokenDoc, "enter");
    if (timingOf(region.getFlag(MODULE_ID, LINGERING_FLAG)).moves) {
      for (const id of now) {
        if (id !== tokenDoc.id && !before.has(id)) await triggerArea(region, region.parent.tokens.get(id), "enter");
      }
    }
  }
}

/**
 * updateRegion: when an area is first tagged, note who's already inside (they
 * haven't entered it); when a 2024 area moves, creatures it now covers entered it.
 */
export async function onRegionChanged(region, changes) {
  if (!isLingeringAreasEnabled() || !isTriggerClient()) return;
  const data = region.getFlag?.(MODULE_ID, LINGERING_FLAG);
  if (!data) return;
  const before = members.get(region.id);
  const now = membersOf(region);
  members.set(region.id, now);
  if (!before || changes?.flags?.[MODULE_ID]) return;
  if (!timingOf(data).moves) return;
  for (const id of now) if (!before.has(id)) await triggerArea(region, region.parent.tokens.get(id), "enter");
}
