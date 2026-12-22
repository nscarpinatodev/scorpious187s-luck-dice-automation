// ── Scorpious187's Luck Dice Automation — Native dnd5e 6 ──────────────────────
// Which effects a creature can shake off with another save, and when (repeat-saves.mjs makes the saves).
//
// Spells are listed by identifier, since their wording varies and some differ between 2014 and 2024. Everything
// else — monster abilities, class features, items, and spells not listed — is read from its description: "the
// target repeats the save at the end of each of its turns, ending the effect on itself on a success".
//
// A rule (repeatRule) says, for one effect:
//   when      "damage" (each time it takes damage) or "both" (that, and the end of its turns); left out: the end of its turns
//   once      it's made at the end of the creature's next turn only: a success ends the effect, a failure turns it
//             into `becomes` (Petrifying Gaze: Restrained, then Petrified)
//   becomes   { status } — what the effect turns into
//   tally     that many successes end it, that many failures settle it (Flesh to Stone, Contagion)
//   unseen    only where the creature can't see the effect's source (Fear)
//   wary      with Disadvantage while it can (a hag's Horrific Appearance)
//   damageAdvantage  the save made on taking damage has Advantage (Hideous Laughter)
//   notFromSource    damage from the effect's own source doesn't count (Luring Song)
//   ability   the save's ability, for an activity without a save of its own

import { isLike } from "./shared.mjs";

const CONDITIONS = ["blinded", "charmed", "deafened", "frightened", "grappled", "incapacitated", "invisible", "paralyzed",
  "petrified", "poisoned", "prone", "restrained", "stunned", "unconscious"];

const rules2024 = (item) => {
  const rules = String(item?.system?.source?.rules ?? "");
  if (rules === "2014" || rules === "2024") return rules === "2024";
  try { return game.settings.get("dnd5e", "rulesVersion") !== "legacy"; } catch { return true; }
};
const has = (effect, status) => !!effect?.statuses?.has?.(status);

// ── Spells ────────────────────────────────────────────────────────────────────

const END_OF_TURN = () => ({});
const ON_DAMAGE = () => ({ when: "damage" });

/** By item identifier: (effect, item) → its rule, or null when the effect isn't one the save ends. */
export const REPEAT_SAVE_SPELLS = {
  "hold-person": END_OF_TURN, "hold-monster": END_OF_TURN, "blindness-deafness": END_OF_TURN, "crown-of-madness": END_OF_TURN,
  "slow": END_OF_TURN, "confusion": END_OF_TURN, "phantasmal-killer": END_OF_TURN, "weird": END_OF_TURN,
  "ray-of-enfeeblement": END_OF_TURN, "sunburst": END_OF_TURN,
  // 2024: "No Movement", for a creature with too many Hit Points, isn't one to save against.
  "power-word-stun": (effect) => has(effect, "stunned") ? { ability: "con" } : null,
  // 2014: a Wisdom check, as an action.
  "wrathful-smite": (_effect, item) => rules2024(item) ? {} : null,
  // 2014: only Sickened. 2024: no repeat.
  "eyebite": (effect, item) => !rules2024(item) && /sicken/i.test(effect?.name ?? "") ? {} : null,
  "tashas-hideous-laughter": () => ({ when: "both", damageAdvantage: true }),
  "hideous-laughter": () => ({ when: "both", damageAdvantage: true }),
  "dominate-person": ON_DAMAGE, "dominate-beast": ON_DAMAGE, "dominate-monster": ON_DAMAGE,
  "fear": () => ({ unseen: true }),
  // Three of a kind: Petrified, or free. 2024's other effect (Speed 0) is for a creature that saved.
  "flesh-to-stone": (effect) => has(effect, "restrained") ? { tally: 3, becomes: { status: "petrified" } } : null,
  // Three of a kind. 2014: the disease takes hold after the third failure.
  "contagion": (effect, item) => {
    if (rules2024(item)) return { tally: 3, ability: "con" };
    const disease = String(effect?.name ?? "").match(/^Incubating (.+)$/)?.[1];
    return disease ? { tally: 3, ability: "con", becomes: { name: disease } } : null;
  },
  // 2014 has no save at all.
  "sleep": (effect, item) => rules2024(item) && !has(effect, "unconscious") ? { once: true, becomes: { status: "unconscious" } } : null,
  // An action to try (Irresistible Dance), after moving (Compulsion), or which ray it was (the Prismatic spells): by hand.
  "irresistible-dance": () => null, "ottos-irresistible-dance": () => null, "otto-s-irresistible-dance": () => null,
  "compulsion": () => null, "prismatic-spray": () => null, "prismatic-wall": () => null
};

// ── Reading a description ─────────────────────────────────────────────────────

/** A description as plain lower-case text: tags gone, dnd5e's references and rolls replaced by what they show. */
export function plainText(html) {
  return String(html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&(?:rsquo|lsquo|#39|apos);|[‘’]/g, "'")
    .replace(/(?:&Reference|@\w+)\[([^\]]*)\]\{([^}]*)\}/gi, "$2")
    .replace(/&Reference\[([^\]\s=]+)[^\]]*\]/gi, "$1")
    .replace(/\[\[[^\]]*\]\]\{([^}]*)\}/g, "$1")
    .replace(/\[\[\/save[^\]]*\]\]/gi, "save")
    .replace(/\[\[[^\]]*\]\]|@\w+\[[^\]]*\]/g, "")
    .replace(/\s+/g, " ").trim().toLowerCase();
}

const EACH_TURN = /\b(?:at the end of|on) each of (?:its|their|your|(?:the|an?) [^.,]{1,40}?'s) turns\b/;
const NEXT_TURN = /\bat the end of (?:its|their) next turn\b|\bend of (?:its|their) next turn,? (?:when|at which (?:point|time))\b/;
const ON_TAKING_DAMAGE = /\b(?:whenever|each time|every time) [^.]*\btakes? (?:any )?damage\b/;
const REPEATS = /\brepeats? (?:the|this|that|its) sav(?:e|ing throw)\b|\brepeats? it\b/;
const SAVES_AGAIN = /\b(?:makes?|attempts?|succeeds? on) (?:a|an|another)\b[^.]*\bsav(?:e|ing throw)\b/;
const ENDS = /\bend(?:s|ing)\b|\bno longer\b|\bis freed\b/;

/** What the sentence at `i` says of a save that ends the effect: whether it does. */
function endsIt(sentences, i) {
  if (ENDS.test(sentences[i])) return true;
  const next = sentences[i + 1] ?? "";
  // "On a successful save, the poison damage decreases…" (a Potion of Poison): it doesn't.
  if (/^on a success/.test(next)) return ENDS.test(next);
  return REPEATS.test(sentences[i]);
}

const conditionsIn = (text) => CONDITIONS.filter(c => new RegExp(`\\b${c}\\b`).test(text));

/** The condition a second failed save brings, from the sentence that asks for it on. */
function secondCondition(sentences, i) {
  const text = sentences.slice(i, i + 5).join(" ");
  for (const pattern of [/\bsecond failure:?\s*([^.]*)/, /\bbecom\w+ (\w+) on a failure\b/, /\bon a fail(?:ure|ed save),? ([^.]*)/]) {
    const found = conditionsIn(text.match(pattern)?.[1] ?? "")[0];
    if (found) return found;
  }
  return null;
}

const parsed = new Map(); // descriptions already read, by their text
/** The repeat saves a description asks for: [{ named, …rule }], `named` being the conditions its sentence is about. */
export function readRepeats(html, { spell = false } = {}) {
  const key = `${spell}|${html}`;
  if (parsed.has(key)) return parsed.get(key);
  const sentences = plainText(html).split(/(?<=[.!?])\s+/);
  const found = [];
  sentences.forEach((sentence, i) => {
    const repeats = REPEATS.test(sentence);
    if (!repeats && !SAVES_AGAIN.test(sentence)) return;
    // An area's save (Earthquake), a use of the creature's action, a count of three, or the caster's own turns.
    if (/\beach creature\b|\baction to\b|\bas an action\b/.test(sentence)) return;
    if (/\bthree (?:times|successes|of)\b/.test(sentences.slice(i, i + 3).join(" "))) return;
    if (spell && /\byour turns\b/.test(sentence)) return;
    const rule = {};
    if (NEXT_TURN.test(sentence) && repeats) {
      const status = secondCondition(sentences, i);
      if (!status) return;
      Object.assign(rule, { once: true, becomes: { status } });
      // "If the saving throw fails by 5 or more, the creature is instantly petrified."
      const instantly = sentences.join(" ").match(/\bfails by (\d+) or more, [^.]*\binstantly (\w+)/);
      if (instantly?.[2] === status) rule.instantBy = Number(instantly[1]);
    } else if (EACH_TURN.test(sentence) && endsIt(sentences, i)) {
      if (ON_TAKING_DAMAGE.test(sentence)) rule.when = "both";
      if (/\bdisadvantage\b[^.]*\bline of sight\b/.test(sentence)) rule.wary = true;
    } else if (ON_TAKING_DAMAGE.test(sentence) && endsIt(sentences, i)) {
      rule.when = "damage";
      if (/\bfrom a source other than\b/.test(sentence)) rule.notFromSource = true;
    } else return;
    let named = conditionsIn(sentence).filter(c => c !== rule.becomes?.status);
    // Not named there: the condition the sentences before it were last about ("…is paralyzed for 1 minute. The target can repeat…").
    for (let j = i - 1; !named.length && j >= 0; j--) named = conditionsIn(sentences[j]).filter(c => c !== rule.becomes?.status);
    found.push({ named, explicit: conditionsIn(sentence).some(c => c !== rule.becomes?.status), rule });
  });
  parsed.set(key, found);
  return found;
}

/** The effects an item's activities apply (not enchantments), by name and conditions. */
function appliedEffects(item) {
  const ids = new Set([...(item?.system?.activities?.values?.() ?? [])].flatMap(a => [...(a.effects ?? [])].map(e => e._id)));
  return [...(item?.effects ?? [])].filter(e => ids.has(e.id ?? e._id) && e.type !== "enchantment");
}

/** Whether a sentence is about this effect: by its conditions — or, for one without any, as the only effect it could be. */
function about({ named, explicit, rule }, effect, others) {
  if (rule.becomes && has(effect, rule.becomes.status)) return false;
  const statuses = [...(effect?.statuses ?? [])].filter(s => CONDITIONS.includes(s));
  if (!named.length) return true;
  if (statuses.length) return named.some(c => statuses.includes(c)) || (!explicit && !others.length);
  return !others.length || named.some(c => String(effect?.name ?? "").toLowerCase().includes(c));
}

/** The rule an item's description gives for one of its effects, or null. */
function describedRule(item, effect) {
  const out = [];
  for (const entry of readRepeats(item?.system?.description?.value, { spell: item?.type === "spell" })) {
    // The effects it might be about instead: the item's others, but for what a second failure brings.
    const others = appliedEffects(item).filter(e => e.name !== effect?.name && !(entry.rule.becomes && has(e, entry.rule.becomes.status)));
    if (about(entry, effect, others)) out.push(entry.rule);
  }
  if (!out.length) return null;
  const once = out.find(r => r.once);
  if (once) return { ...once };
  const merged = Object.assign({}, ...out);
  const whens = new Set(out.map(r => r.when ?? "turn"));
  if (whens.has("both") || (whens.has("turn") && whens.has("damage"))) merged.when = "both";
  return merged;
}

/** The repeat save for an effect applied by an activity (see the top of this file), or null when there's none. */
export function repeatRule(activity, effect) {
  const item = activity?.item;
  if (!item || !effect) return null;
  const listed = item.type === "spell" || !item.type ? REPEAT_SAVE_SPELLS[item.system?.identifier] : null;
  if (listed) return listed(effect, item);
  return describedRule(item, effect);
}

/**
 * For a failed first save whose activity lists both stages' effects (Paralyzing Breath; 2014 Petrifying Gaze):
 * whether this one goes on now. The second stage waits for the second failure — unless the first failed by enough
 * to bring it at once (a medusa's gaze, by 5), when the first stage is skipped. `margin`: how much it failed by.
 */
export function stageApplies(activity, effect, margin = null) {
  const item = activity?.item;
  if (!item || REPEAT_SAVE_SPELLS[item.system?.identifier]) return true;
  const ids = new Set([...(activity.effects ?? [])].map(e => e._id));
  const listed = appliedEffects(item).filter(e => ids.has(e.id ?? e._id));
  if (listed.length < 2) return true;
  for (const { rule } of readRepeats(item.system?.description?.value, { spell: item.type === "spell" })) {
    if (!rule.once || !listed.some(e => has(e, rule.becomes.status)) || listed.every(e => has(e, rule.becomes.status))) continue;
    const instant = !!rule.instantBy && Number.isFinite(margin) && margin >= rule.instantBy;
    return has(effect, rule.becomes.status) ? instant : !instant;
  }
  return true;
}

/** A save the item asks for, for an effect from an activity without one (2014 Ray of Enfeeblement's attack). */
export function repeatSaveActivity(item) {
  const saves = [...(item?.system?.activities?.values?.() ?? [])].filter(a => isLike(a, "save"));
  return saves.find(a => /repeat|end of turn|disease|petrif/i.test(a.name ?? "")) ?? saves[0] ?? null;
}

/** The item's effect a failure turns this one into, if it has one: by its condition, or its name. */
export function becomesEffect(item, becomes) {
  const effects = [...(item?.effects ?? [])].filter(e => e.type !== "enchantment");
  if (becomes?.name) return effects.find(e => e.name === becomes.name) ?? null;
  return effects.find(e => has(e, becomes?.status)) ?? null;
}
