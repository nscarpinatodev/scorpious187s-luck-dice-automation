// ── Scorpious187's Luck Dice Automation — Native dnd5e 6 ──────────────────────
// Who may ask the GM's client for what.
//
// Every client can send any socket message, with anything in it. What can't be faked is the
// sender's id: Foundry's server adds it, and scorpious187s-lib's router hands it to each handler.
// So each request a player's client makes of the GM is checked here first, against that id.
//
// Most requests properly change creatures the player doesn't own (damage to the monster they hit),
// so the test is on what the request comes from: the sender's own card, creature, item or area.
// What a player does with their own things is still theirs to decide — a client that lies about its
// own rolls isn't caught here.
//
// Each rule gets (payload, sender) and resolves with the payload to act on — rebuilt where the
// sender has no say in part of it — or null to ignore the request. GMs may ask for anything.

import { MODULE_ID, activePlayerOwner, resolveTarget } from "./shared.mjs";
import { sourceItem } from "./advantage.mjs";
import { bardicDie } from "./boosts.mjs";
import { concentrationButton } from "./concentration.mjs";
import { LINGERING_FLAG } from "./lingering.mjs";
import { MASTERY_FLAG, MARK_KINDS, MARK_CHANGES } from "./mastery.mjs";
import { WALL_SPELL_FLAG } from "./walls.mjs";

const RETALIATION_SPELLS = { agathys: "armor-of-agathys", fireShield: "fire-shield" };
const MARK_EXPIRIES = ["sourceStart", "sourceEnd", "turnEnd"];
const MAX_PUSH = 15; // feet: Brutal Strike's Forceful Blow, the longest the module makes

const owns = (sender, doc) => !!doc?.testUserPermission?.(sender, "OWNER");
const madeCard = (sender, message) => !!message && message.author?.id === sender.id;

async function resolve(uuid) {
  if (typeof uuid !== "string" || !uuid) return null;
  try { return await fromUuid(uuid); } catch { return null; }
}

/** The creature a uuid belongs to: an actor's or token's own, or its item's or activity's (even one since used up). */
async function creatureOf(uuid) {
  const doc = await resolve(typeof uuid === "string" ? uuid.split(".Item.")[0].split(".ActiveEffect.")[0] : null);
  return doc?.actor ?? doc;
}

/** The creature an effect is on (directly, or from one of its items). */
const bearerOf = (effect) => effect?.parent?.actor ?? effect?.parent ?? null;

/** Whether an area is the sender's: placed by one of their creatures (dnd5e notes which), or theirs outright. */
async function ownsArea(sender, region) {
  if (region?.documentName !== "Region") return false;
  if (owns(sender, region)) return true;
  for (const key of ["origin", "activity", "item"]) {
    const creature = await creatureOf(region.getFlag?.("dnd5e", key));
    if (creature) return owns(sender, creature);
  }
  return false;
}

/** Whether a usage card is for one of the sender's creatures. */
function ownsUsage(sender, usage) {
  const creature = usage?.getAssociatedActivity?.()?.actor;
  return creature ? owns(sender, creature) : madeCard(sender, usage);
}

/** Whether a card was rolled at this creature. */
async function aimedAt(message, creature) {
  for (const t of message?.system?.targets ?? []) {
    const { actor } = await resolveTarget(t);
    if (actor && actor.uuid === creature?.uuid) return true;
  }
  return false;
}

/** A mark's effect made again from the parts a request may choose; what it changes comes from its kind. */
function rebuiltMark(kind, effect, attacker) {
  const { target, disposition, helperName, skill, tool } = effect.flags[MODULE_ID][MASTERY_FLAG];
  const extras = Object.fromEntries(Object.entries({ disposition, helperName, skill, tool }).filter(([, v]) => v !== undefined));
  return {
    name: String(effect.name ?? kind), img: String(effect.img ?? "icons/svg/aura.svg"), type: "base",
    origin: attacker, transfer: false, disabled: false,
    duration: kind === "silvery-barbs" ? { value: 1, units: "minutes" }
      : { expiry: MARK_EXPIRIES.includes(effect.duration?.expiry) ? effect.duration.expiry : "sourceStart" },
    system: { changes: (MARK_CHANGES[kind] ?? []).map(c => ({ ...c })), ...(effect.system?.magical ? { magical: true } : {}) },
    flags: { [MODULE_ID]: { [MASTERY_FLAG]: { kind, attacker, target, ...extras } } }
  };
}

/** Whether a push stays within what the module's pushes do: from a creature on that scene, no further than the longest. */
function pushInRange(change, source, tokenDoc) {
  const scene = tokenDoc?.parent;
  if (![...(scene?.tokens ?? [])].some(t => t.actor?.uuid === source.uuid)) return false;
  const { size = 100, distance = 5 } = scene.grid ?? canvas?.grid ?? {};
  // A square more than the distance: where it lands is snapped to the grid.
  return Math.hypot(change.x - tokenDoc.x, change.y - tokenDoc.y) <= (MAX_PUSH / distance + 1) * size;
}

const RULES = {
  /** Damage: from a damage card the sender rolled. */
  applyDamage: (payload, sender) => madeCard(sender, game.messages.get(payload.messageId)) ? payload : null,

  /** Effects: from a use of one of the sender's creatures' activities. */
  applyEffects: (payload, sender) => ownsUsage(sender, game.messages.get(payload.usageId)) ? payload : null,

  /** A concentration prompt: for one of the sender's creatures. */
  deleteConcentrationPrompt(payload, sender) {
    const message = game.messages.get(payload.messageId);
    return concentrationButton(message) && owns(sender, message.speakerActor) ? payload : null;
  },

  /** A lingering area: the sender's area, for a spell of one of their creatures. */
  async tagLingeringArea(payload, sender) {
    const { regionUuid, data } = payload;
    if (!await ownsArea(sender, await resolve(regionUuid)) || !owns(sender, await creatureOf(data?.item))) return null;
    return !data.usage || ownsUsage(sender, game.messages.get(data.usage)) ? payload : null;
  },

  /** An area tied to its concentration: the sender's area. */
  tagArea: async (payload, sender) => await ownsArea(sender, await resolve(payload.uuid)) ? payload : null,

  /** An area cleared: the sender's, and not one that lasts (a lingering area, a wall spell's). */
  async clearArea(payload, sender) {
    const region = await resolve(payload.uuid);
    if (region?.getFlag?.(MODULE_ID, LINGERING_FLAG) || region?.getFlag?.(MODULE_ID, WALL_SPELL_FLAG)) return null;
    return await ownsArea(sender, region) ? payload : null;
  },

  /** Walls: along the sender's own areas of that wall spell, once each, for one of their creatures. */
  async buildWalls(payload, sender) {
    if (!owns(sender, await creatureOf(payload.caster))) return null;
    const regions = [];
    for (const uuid of payload.regions ?? []) {
      const region = await resolve(uuid);
      if (!await ownsArea(sender, region) || region.getFlag?.(MODULE_ID, WALL_SPELL_FLAG)) continue;
      const item = await resolve(region.getFlag?.("dnd5e", "item")); // gone when it was used up (a scroll)
      if (!item || item.system?.identifier === payload.identifier) regions.push(uuid);
    }
    return regions.length ? { ...payload, regions } : null;
  },

  /** Retaliation: the damage falls on one of the sender's own creatures, from one of the spells that hit back. */
  async retaliate(payload, sender) {
    const list = [];
    for (const entry of payload.list ?? []) {
      if (!RETALIATION_SPELLS[entry?.kind] || !owns(sender, (await resolve(entry.attacker))?.actor)) continue;
      const item = await resolve(entry.item);
      list.push(item?.system?.identifier === RETALIATION_SPELLS[entry.kind] ? entry : { ...entry, item: null });
    }
    return list.length ? { list } : null;
  },

  /** A push, Prone, or a mark: made by one of the sender's creatures. Marks are rebuilt, pushes kept to their range. */
  async applyMastery(payload, sender) {
    const { kind, token, actor, effect } = payload;
    if (kind === "prone" || kind === "push") {
      const source = await creatureOf(payload.source);
      if (!owns(sender, source)) return null;
      if (kind === "prone") return { kind, token, actor };
      return pushInRange(payload, source, await resolve(token)) ? { kind, token, actor, x: payload.x, y: payload.y } : null;
    }
    const mark = effect?.flags?.[MODULE_ID]?.[MASTERY_FLAG];
    if (!MARK_KINDS.includes(kind) || mark?.kind !== kind) return null;
    if (!owns(sender, await creatureOf(mark.attacker))) return null;
    return { kind, token, actor, effect: rebuiltMark(kind, effect, mark.attacker) };
  },

  /** A mark a roll used up: on a creature the sender's attack was made at, or on one of their own. */
  async consumeAttackMark(payload, sender) {
    const bearer = bearerOf(await resolve(payload.uuid));
    if (!bearer) return null;
    if (owns(sender, bearer)) return payload;
    const message = game.messages.get(payload.messageId);
    return madeCard(sender, message) && await aimedAt(message, bearer) ? payload : null;
  },

  /** Bardic Inspiration: given by one of the sender's bards, with the die that bard has. */
  async markBardic(payload, sender) {
    const item = await resolve(payload.item);
    if (item?.system?.identifier !== "bardic-inspiration" || !owns(sender, item.actor)) return null;
    return { actor: payload.actor, die: bardicDie(item.actor), from: item.actor.name, item: item.uuid, img: item.img };
  },

  /** A used die or spell mark: on one of the sender's creatures. */
  consumeBoost: async (payload, sender) => owns(sender, bearerOf(await resolve(payload.uuid))) ? payload : null,

  /** A used Guidance / Resistance: the spell that marked one of the sender's creatures. */
  async endBoostSpell(payload, sender) {
    const mark = await resolve(payload.mark);
    return owns(sender, bearerOf(mark)) && sourceItem(mark)?.uuid === payload.item ? payload : null;
  },

  /** Saves repeated on taking damage: for one of the sender's creatures (the damage they applied themselves). */
  repeatOnDamage: async (payload, sender) => owns(sender, await creatureOf(payload.actor)) ? { actor: payload.actor, source: payload.source ?? null } : null,

  /** A reaction asked of the GM: only for a creature with no player there to ask (askReaction's own choice). */
  async offerReactionGM(payload) {
    const { actor } = await resolveTarget(payload);
    return actor && !activePlayerOwner(actor) ? payload : null;
  },

  /** Saves the GM rolls: against one of the sender's creatures' activities, or (with none) by their own creatures. */
  async rollGMSaves(payload, sender) {
    if (!Array.isArray(payload.targets)) return null;
    if (payload.activityUuid) return owns(sender, await creatureOf(payload.activityUuid)) ? payload : null;
    for (const target of payload.targets) if (!owns(sender, (await resolveTarget(target)).actor)) return null;
    return payload.targets.length ? payload : null;
  }
};

/** The request as the GM's client should carry it out, or null when this sender may not ask for it. */
export async function permitted(type, payload, senderId) {
  const sender = game.users.get(senderId);
  if (!sender || !payload || !RULES[type]) return null;
  const allowed = sender.isGM ? payload : await RULES[type](payload, sender);
  if (!allowed) console.warn(`[${MODULE_ID}] ignored "${type}" from ${sender.name}: not theirs to ask for`);
  return allowed;
}
