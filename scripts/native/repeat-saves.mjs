// ── Scorpious187's Luck Dice Automation — Native dnd5e 6 ──────────────────────
// Repeat saves: effects a creature can shake off with another save (Hold Person, a
// dragon's Frightful Presence, Dominate Person…).
//
// The "repeatSaves" setting. When such an effect lands on a creature — through the
// effect automation or dnd5e's effects tray (anything that records the activity it
// came from as its origin) — the primary GM's client notes its save on the effect.
// Which effects, and when they're saved against, is repeat-rules.mjs's business: a
// list for spells, the description for monster abilities, features and items.
//   • At the end of the creature's turn in combat, or when it takes damage, the save
//     is requested — from its player when they're online (with their Luck Dice),
//     otherwise rolled by the GM — and on a success the effect is removed from that
//     creature (the caster keeps concentrating for anyone else).
//   • Two stages (Petrifying Gaze, Sleep): the save at the end of its next turn ends
//     the effect, or turns it into the second one.
//   • Three of a kind (Flesh to Stone, Contagion): counted on the effect.
// Effects tied to concentration still end with it, through dnd5e.

import { requestSaves, saveOf } from "./saves.mjs";
import { hasLineOfSight } from "./advantage.mjs";
import { repeatRule, repeatSaveActivity, becomesEffect } from "./repeat-rules.mjs";
import { MODULE_ID, debug, getSaveAutomation, isRepeatSavesEnabled, activePlayerOwner, inAntimagic, socket } from "./shared.mjs";
import { isTriggerClient, wentBack } from "./lingering.mjs";

export const REPEAT_FLAG = "repeatSave";

const doc = (token) => token?.document ?? token ?? null;
const dataOf = (effect) => effect.getFlag?.(MODULE_ID, REPEAT_FLAG);

/** The activity an applied effect came from (dnd5e's effects tray records it). */
async function originActivity(effect) {
  const uuid = effect?.system?.origin?.activity;
  if (!uuid) return null;
  try { return await fromUuid(uuid); } catch { return null; }
}

/** The save made again: the activity's own; else the item's save activity's; else the rule's ability against the spell save DC. */
function repeatedSave(activity, rule) {
  const own = saveOf(activity) ?? saveOf(repeatSaveActivity(activity?.item));
  if (own) return own;
  const dc = Number(activity?.actor?.system?.attributes?.spell?.dc);
  return rule.ability && Number.isFinite(dc) ? { ability: rule.ability, dc } : null;
}

/** The turn going on, when it's this creature's: a save at the end of its *next* turn isn't made at the end of this one. */
function ownTurnNow(actor) {
  const combat = game.combat;
  if (!combat?.started || !combat.combatant || combat.combatant.actor !== actor) return null;
  return `${combat.id}:${combat.round}:${combat.turn}`;
}

/** What's noted on an effect with a repeat save (its flag), or null when it has none. */
function repeatData(activity, effect) {
  const rule = repeatRule(activity, effect);
  const save = rule ? repeatedSave(activity, rule) : null;
  if (!save) return null;
  const { ability: _ability, instantBy: _instantBy, ...when } = rule;
  return { ...save, activity: activity.uuid, name: activity.item.name, ...when };
}

/**
 * createActiveEffect (primary GM): note the repeat save on an effect applied to a
 * creature. Not the caster's own concentration effect.
 */
export async function onEffectCreated(effect) {
  if (!isRepeatSavesEnabled() || !isTriggerClient()) return;
  if (effect?.parent?.documentName !== "Actor" || dataOf(effect)) return;
  if (effect.system?.type === "concentrating" || effect.statuses?.has?.("concentrating")) return;
  const since = ownTurnNow(effect.parent); // before anything is waited for
  const data = repeatData(await originActivity(effect), effect);
  if (!data) return;
  if (data.once && since) data.since = since;
  await effect.setFlag(MODULE_ID, REPEAT_FLAG, data);
  debug(`repeat saves: ${effect.parent.name}'s ${effect.name} — ${data.ability.toUpperCase()} DC ${data.dc} ${
    data.when === "damage" ? "on taking damage" : data.once ? "at the end of its next turn" : `at the end of each turn${data.when === "both" ? " and on taking damage" : ""}`}`);
}

/** The creature's effects with a repeat save, active ones only — of one kind, with `trigger`: "turn" or "damage". */
export function repeatEffects(actor, trigger = null) {
  return [...(actor?.effects ?? [])].filter(e => {
    const data = e.disabled ? null : dataOf(e);
    if (!data) return false;
    if (trigger === "damage") return data.when === "damage" || data.when === "both";
    return !trigger || data.when !== "damage";
  });
}

const isDead = (actor) => !!actor?.statuses?.has?.("dead")
  || (actor?.type === "npc" && Number(actor.system?.attributes?.hp?.value ?? 1) <= 0);

// A creature's saves are made one trigger at a time, so two hits don't both count the same effect.
const queues = new Map();
function inTurn(actor, run) {
  const key = actor.uuid;
  const next = (queues.get(key) ?? Promise.resolve()).then(run);
  const settled = next.catch(() => {}).then(() => { if (queues.get(key) === settled) queues.delete(key); });
  queues.set(key, settled);
  return next;
}

// The turn each effect was last saved against at the end of, so a turn the GM went back to and ended again brings no second save.
const savedAt = new Map();
const savedKey = (actor, effect) => `${actor.uuid}|${effect.id}`;

/**
 * combatTurnChange (primary GM): the creature whose turn just ended repeats each
 * such save; a success removes that effect. Effects from the same spell share one save.
 */
export async function onTurnEndRepeatSaves(combat, prior, current = null) {
  if (!isRepeatSavesEnabled() || !isTriggerClient() || !combat?.started || !prior?.tokenId || wentBack(prior, current)) return;
  const tokenDoc = (combat.scene ?? canvas.scene)?.tokens?.get?.(prior.tokenId);
  const actor = tokenDoc?.actor;
  if (!actor || isDead(actor)) return;
  const ended = `${combat.id}:${prior.round}:${prior.turn}`;
  // An effect that has run out needs no more saves — except a second stage's: its save is what comes of it.
  const due = () => repeatEffects(actor, "turn").filter(e => {
    if (savedAt.get(savedKey(actor, e)) === ended) return false;
    const data = dataOf(e);
    return data.once ? data.since !== ended : !e.duration?.expired;
  });
  await inTurn(actor, () => makeRepeatSaves(tokenDoc, actor, due(), { ended }));
}

/**
 * dnd5e.applyDamage (the client that applied it): a creature that took damage repeats the saves damage brings —
 * on the primary GM's client.
 */
export async function onDamageAppliedRepeat(actor, amount, options = {}) {
  if (!isRepeatSavesEnabled() || !(amount > 0) || !repeatEffects(actor, "damage").length) return;
  const message = options.originatingMessage ?? null;
  const source = message?.getAssociatedActivity?.()?.actor ?? message?.speakerActor ?? null;
  const payload = { actor: actor.uuid, source: source?.uuid ?? null };
  if (isTriggerClient()) return repeatOnDamageGM(payload);
  socket?.emit("repeatOnDamage", payload);
}

/** GM side of onDamageAppliedRepeat. */
export async function repeatOnDamageGM({ actor: actorUuid, source }) {
  if (!isRepeatSavesEnabled()) return;
  const found = await fromUuid(actorUuid);
  const actor = found?.documentName === "Token" ? found.actor : found;
  if (!actor || isDead(actor)) return;
  const tokenDoc = doc(actor.token ?? actor.getActiveTokens?.()?.[0]);
  const due = async () => {
    const list = [];
    for (const effect of repeatEffects(actor, "damage")) {
      if (effect.duration?.expired) continue;
      if (dataOf(effect).notFromSource && source && (await fromUuid(dataOf(effect).activity))?.actor?.uuid === source) continue;
      list.push(effect);
    }
    return list;
  };
  await inTurn(actor, async () => makeRepeatSaves(tokenDoc, actor, await due(), { damage: true }));
}

/** Whether the creature can see where an effect came from (false when its source isn't on the scene). */
async function seesSource(tokenDoc, data) {
  const activity = await fromUuid(data.activity);
  const source = doc(activity?.getUsageToken?.() ?? activity?.actor?.token ?? activity?.actor?.getActiveTokens?.()?.[0]);
  return !!source && !!tokenDoc && source.parent === tokenDoc.parent && hasLineOfSight(tokenDoc, source);
}

async function makeRepeatSaves(tokenDoc, actor, effects, { damage = false, ended = null } = {}) {
  // Antimagic (dnd5e 6.1+): a magical effect is suppressed on it, not ended — nothing to save against.
  if (!effects.length || inAntimagic(actor)) return;
  const mode = getSaveAutomation();

  // One save per spell (Hold Person's Paralyzed and any companion effects end together).
  const bySpell = new Map();
  for (const effect of effects) {
    const data = dataOf(effect);
    const key = [data.activity, data.ability, data.dc, !!data.once, data.tally ?? 0].join("|");
    if (!bySpell.has(key)) bySpell.set(key, { data, effects: [] });
    bySpell.get(key).effects.push(effect);
  }

  const name = tokenDoc?.name ?? actor.name;
  const target = { actor: actor.uuid, token: tokenDoc?.uuid ?? null, name };
  const rollerId = activePlayerOwner(actor)?.id ?? null;
  for (const { data, effects: group } of bySpell.values()) {
    const sees = data.unseen || data.wary ? await seesSource(tokenDoc, data) : false;
    if (data.unseen && sees) { debug(`repeat saves: ${name} can still see the source of ${data.name} — no save`); continue; }
    const request = {
      activityUuid: data.activity, activityName: `${data.name} (repeat save)`, casterName: null, usageId: null,
      ability: data.ability, dc: data.dc, targets: [target], prompt: rollerId === null && mode === "request",
      ...(damage && data.damageAdvantage ? { advantage: true } : {}), ...(data.wary && sees ? { disadvantage: true } : {})
    };
    const [result] = (await requestSaves(rollerId, request)) ?? [];
    const outcome = result?.result;
    if (!outcome) { debug(`repeat saves: no save from ${name} for ${data.name}`); continue; }
    const left = group.filter(e => actor.effects.get(e.id));
    if (ended) for (const effect of left) savedAt.set(savedKey(actor, effect), ended);
    const detail = `${outcome.total} vs DC ${data.dc}`;

    let settled = true, count = "";
    if (data.tally) {
      const tally = { passed: 0, failed: 0, ...(data.counts ?? {}) };
      tally[outcome.passed ? "passed" : "failed"]++;
      settled = tally[outcome.passed ? "passed" : "failed"] >= data.tally;
      count = `${tally.passed} of ${data.tally} successes, ${tally.failed} of ${data.tally} failures`;
      if (!settled) {
        for (const effect of left) await effect.setFlag(MODULE_ID, REPEAT_FLAG, { ...dataOf(effect), counts: tally });
        ui.notifications?.info(`Luck Dice Automation: ${name}, ${data.name} — ${count}.`);
        continue;
      }
    }
    if (outcome.passed) {
      for (const effect of left) await effect.delete();
      console.log(`[${MODULE_ID}] repeat saves: ${name} passed (${detail}) — ${data.name} ends on it`);
      ui.notifications?.info(`Luck Dice Automation: ${name} shook off ${data.name}.`);
    } else if (data.once || data.tally) {
      for (const effect of left) await settleFailure(actor, effect);
      console.log(`[${MODULE_ID}] repeat saves: ${name} failed (${detail}) — ${data.name} takes hold${count ? ` (${count})` : ""}`);
      ui.notifications?.info(`Luck Dice Automation: ${data.name} takes hold of ${name}.`);
    }
  }
}

/**
 * The last failure of a two-stage or three-of-a-kind save: the effect turns into what it leads to, in place, so it
 * keeps its origin and its tie to concentration. The item's own effect for it when there is one, otherwise just the
 * condition. It then has that effect's repeat save, if any (Paralyzing Breath's Paralyzed), or none.
 */
async function settleFailure(actor, effect) {
  const { becomes } = dataOf(effect);
  if (!becomes) return effect.unsetFlag(MODULE_ID, REPEAT_FLAG);
  const activity = await originActivity(effect);
  const next = becomesEffect(activity?.item, becomes);
  const before = new Set(effect.statuses ?? []);
  let changes;
  if (next) {
    const { name, img, tint, description, statuses, duration, system } = next.toObject();
    changes = { name, img, tint, description, statuses, system: { changes: system?.changes ?? [] },
      duration: { ...duration, expired: false } };
  } else {
    // The condition as dnd5e has it, with what it includes (Unconscious: Incapacitated).
    const status = CONFIG.DND5E?.conditionTypes?.[becomes.status];
    const label = status?.name ?? status?.label;
    changes = { name: label ? game.i18n.localize(label) : becomes.status[0].toUpperCase() + becomes.status.slice(1),
      ...(status?.img ? { img: status.img } : {}), statuses: [becomes.status, ...(status?.statuses ?? [])], system: { changes: [] } };
    // "Until the end of its next turn" was the first stage's; a longer duration is the spell's.
    changes.duration = effect.duration?.units === "turns" ? { value: null, expiry: null, expired: false } : { expired: false };
  }
  // A new duration counts from now.
  if (next || effect.duration?.units === "turns") changes.start = effect.constructor?.getEffectStart?.();
  if (!changes.start) delete changes.start;
  await effect.update(changes);
  // Setting a flag merges it into the one there, so the first stage's goes first.
  await effect.unsetFlag(MODULE_ID, REPEAT_FLAG);
  const data = activity ? repeatData(activity, effect) : null;
  if (data) await effect.setFlag(MODULE_ID, REPEAT_FLAG, data);
  // dnd5e adds a condition's riders (Unconscious: Prone) when an effect is created, not when it changes.
  for (const status of effect.statuses ?? []) {
    if (before.has(status)) continue;
    for (const rider of CONFIG.DND5E?.conditionTypes?.[status]?.riders ?? []) {
      if (!actor.statuses?.has?.(rider)) await actor.toggleStatusEffect?.(rider, { active: true });
    }
  }
}
