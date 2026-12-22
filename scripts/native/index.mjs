// ── Scorpious187's Luck Dice Automation — Native dnd5e 6 ──────────────────────
// Luck Dice without Midi-QoL, on dnd5e 6's own rolls. Active only when Midi-QoL
// is not (Midi mode lives in attack.js).
//
// dnd5e 6 has no hook between evaluating a roll and posting its card, so luck is
// spent after the card posts: a post-roll hook (dnd5e.roll…V2) reaches the card
// through roll.parent (set by BasicRoll.buildPost), prompts the roller, and
// writes the corrected roll back into the card's rolls. dnd5e then redraws the
// card from those rolls itself — attack hit/miss (system.evaluatedTargets),
// success or failure against the DC, and the damage tray's total. What was spent
// is kept in this module's flag on the same card and shown under the roll.
//
// The roller authored the card, so their client can update it directly.
// Native mode is split across the modules in this folder; this one registers the hooks.
// Depends on: core.js, attack.js, skill-check.js, saving-throw.js (classic scripts, loaded first).

import { applyCardDamage } from "./apply.mjs";
import { onAttackRolled, onDamageRolled, skipAttackDialog, finalRollDialog } from "./attacks.mjs";
import { autoRolledEnabled, targetAutoRolledArea, applyAutoRolledCard, confirmAndRoll, skipAutoRolledDamageDialog } from "./autoroll.mjs";
import { injectNativeHistory } from "./cards.mjs";
import { D20_TESTS, onD20TestRolled, onConcentrationRolled, onSaveRolled } from "./checks.mjs";
import { applyMasteryGM, onPreRollDamageCleave } from "./mastery.mjs";
import { onDisengageUsed, onTurnEndDisengage, onPreMoveTokenOA } from "./opportunity.mjs";
import { recordAgathys, onActorUpdatedAgathys, retaliateGM } from "./retaliation.mjs";
import { onTurnStartDeathSave, onPreApplyDamage, onDamageAppliedDeath, onPostRollDeathSave } from "./deathsaves.mjs";
import { onPreApplyDamageRelentless, onDamageAppliedRelentless, onRestRelentless } from "./barbarian.mjs";
import { onPreRollDamageRedirect } from "./monk.mjs";
import { rememberAreas, clearAreaGM, tagAreaGM, onPreDeleteRegion, onConcentrationEnded } from "./areas.mjs";
import { onTurnStartSummary } from "./turn-summary.mjs";
import { recordWallSpell, buildWallsGM, onRegionDeletedWalls, onPreUseActivityWalls, onPreRollAttackWalls } from "./walls.mjs";
import { onConcentrationPrompt, deleteConcentrationPrompt } from "./concentration.mjs";
import { applyActivityEffects, applyUseEffects } from "./effects.mjs";
import { isPrivateGMCard, shareWithTargets } from "./outcome.mjs";
import { rayCount, fireRays } from "./projectiles.mjs";
import { claimRiderUse } from "./riders.mjs";
import { recordLingeringArea, tagLingeringArea, onTurnChange, onTokenMoved, onRegionChanged, isTriggerClient, turnBegins } from "./lingering.mjs";
import { onEffectCreated, onTurnEndRepeatSaves, onDamageAppliedRepeat, repeatOnDamageGM } from "./repeat-saves.mjs";
import { answerReaction, pendingReactions, extendReaction, onTurnStartReaction, onCombatEndedReactions } from "./reactions.mjs";
import { onPreRollAttack, onPreRollDamage, onPreRollDamageFeats, onRenderAttackDialog, consumeAttackMarks, consumeRollMarks, consumeAttackMarkGM } from "./advantage.mjs";
import { onPreRollSave, onPreRollCheck, onRenderSaveDialog, installAutoFail } from "./save-rules.mjs";
import { installCounterspell } from "./counterspell.mjs";
import { installSanctuary, onPreApplyDamageSanctuary } from "./sanctuary.mjs";
import { onRenderSceneConfig } from "./sunlight.mjs";
import { onCountercharmUsed } from "./bard.mjs";
import { onTurnStartSearing } from "./smites.mjs";
import { onPreApplyDamageMonsters, onDamageAppliedMonsters, onTurnStartRegeneration } from "./monsters.mjs";
import { onPreRollDamageFeatures, onFeatureUsed, onPreApplyDamageWard } from "./features.mjs";
import { onPersistentCreated, onTurnStartPersistent, persistentDamage } from "./persistent.mjs";
import { onPreTeleport, onTeleport, onPostTeleport, onPreMoveTokenTeleport, onTeleportUsed, redrawTeleportRanges } from "./teleport.mjs";
import { onPreRollDamagePiercer, onPreApplyDamageMageSlayer, onHelpUsed, help } from "./feats.mjs";
import { mageSlayerOnCast } from "./opportunity.mjs";
import { rollExtras, markBoostTargets, markBardicGM, consumeBoostGM, endBoostSpellGM } from "./boosts.mjs";
import { onPreRollAttackInvocations, onPreRollDamageInvocations, onDamageAppliedGift, onTurnStartCloak, onMaddeningHexUsed } from "./invocations.mjs";
import { onPreUseMetamagic, onRenderUsageDialog, onMetamagicUsed, onPreRollDamageMetamagic, onPreRollConcentrationMetamagic } from "./metamagic.mjs";
import { rollGMSaves, rollPlayerSave, onActivityUsed } from "./saves.mjs";
import { LDA, MODULE_ID, getPrivateRollOutcome, pendingLuckDamage, pendingAttacks, socket, pendingLuckChecks, pendingSaveRequests, trackPending, setSocket, isLike, answeredBy } from "./shared.mjs";
import { permitted } from "./senders.mjs";
import { needsConfirmation, needsAttackConfirmation, confirmUseTargets } from "./targeting.mjs";

// ── Hooks ─────────────────────────────────────────────────────────────────────

Hooks.once("ready", () => {
  // Luck history and results on dnd5e roll cards. Registered in both modes: the
  // roll-request window uses dnd5e's cards with or without Midi-QoL. (Midi's own
  // usage cards are handled by attack.js.)
  Hooks.on("renderChatMessageHTML", injectNativeHistory);
  Hooks.on("dnd5e.renderChatMessage", injectNativeHistory);

  if (game.modules.get("midi-qol")?.active) {
    console.log(`[${MODULE_ID}] native: Midi-QoL is active — using Midi mode (attack.js)`);
    return;
  }
  console.log(`[${MODULE_ID}] native: Midi-QoL not active — using native dnd5e mode`);

  // Automatic save failures travel with the roll; every client judges them the same way.
  installAutoFail();
  // Counterspell: a spell's use waits for it (each activity type's consume, wrapped).
  installCounterspell();
  // Sanctuary: attack rolls and damaging spells at a warded creature wait for the attacker's Wisdom save.
  installSanctuary();
  // Bardic Inspiration, Lucky… in the shared prompts — also the roll-request window's (skill-check.js).
  LDA.rollExtras = rollExtras;
  // The Help action, for a macro: LDA.help() helps from the selected token.
  // Persistent damage, for a macro: LDA.persistentDamage() asks once and puts it on the selected tokens.
  LDA.persistentDamage = (tokens = null) => persistentDamage(tokens).catch(err => console.error(`[${MODULE_ID}] persistent damage:`, err));
  LDA.help = (token = canvas.tokens?.controlled?.[0]) => help(token).catch(err => console.error(`[${MODULE_ID}] help:`, err));

  // Socket work between clients, via scorpious187s-lib's router. "gm" handlers run
  // on the primary active GM only, so nothing is rolled or applied twice; "any"
  // handlers run everywhere and act only on messages addressed to this user.
  // `senderId` is who really sent the message (the server says); nothing in the payload is proof of that.
  const failed = (type) => (err) => { console.error(`[${MODULE_ID}] ${type} error:`, err); return null; };
  // A request made of the GM: carried out only as far as the sender may ask for it (senders.mjs).
  const request = (type, run) => (payload, senderId) => permitted(type, payload, senderId)
    .then(allowed => allowed ? run(allowed) : null).catch(failed(type));
  // The answer to a question, back to whoever really asked it.
  const sendSaves = (to, payload, results) => socket?.emit("saveResults", { to, requestId: payload?.requestId, results: results ?? [] });
  const sendReaction = (to, payload, result) => socket?.emit("reactionResult", { to, requestId: payload?.requestId, result: result ?? null });
  const answer = (payload, senderId) => answerReaction({ ...payload, from: senderId }); // `from`: who to tell it's on its way
  // An answer to a question this client asked: only from who was asked.
  const pendingFor = (map, payload, senderId) => {
    if (payload?.to !== game.user.id) return null;
    const pending = map.get(payload.requestId);
    return pending && answeredBy(pending.asked, senderId) ? pending : null;
  };
  setSocket(game.modules.get("scorpious187s-lib")?.api?.utils?.makeSocketRouter?.(MODULE_ID, {
    gm: {
      applyDamage: request("applyDamage", applyCardDamage),
      applyEffects: request("applyEffects", applyActivityEffects),
      deleteConcentrationPrompt: request("deleteConcentrationPrompt", deleteConcentrationPrompt),
      tagLingeringArea: request("tagLingeringArea", tagLingeringArea),
      buildWalls: request("buildWalls", buildWallsGM),
      retaliate: request("retaliate", retaliateGM),
      tagArea: request("tagArea", tagAreaGM),
      clearArea: request("clearArea", clearAreaGM),
      applyMastery: request("applyMastery", applyMasteryGM),
      consumeAttackMark: request("consumeAttackMark", consumeAttackMarkGM),
      markBardic: request("markBardic", markBardicGM),
      consumeBoost: request("consumeBoost", consumeBoostGM),
      endBoostSpell: request("endBoostSpell", endBoostSpellGM),
      repeatOnDamage: request("repeatOnDamage", repeatOnDamageGM),
      // These two are waited on, so a request turned down is answered too: nothing chosen, nothing rolled.
      offerReactionGM: (payload, senderId) => request("offerReactionGM", (allowed) => answer(allowed, senderId))(payload, senderId)
        .then(result => sendReaction(senderId, payload, result)),
      rollGMSaves: (payload, senderId) => request("rollGMSaves", rollGMSaves)(payload, senderId)
        .then(results => sendSaves(senderId, payload, results))
    },
    any: {
      rollPlayerSave: (payload, senderId) => {
        if (payload?.to !== game.user.id) return;
        rollPlayerSave(payload).catch(failed("rollPlayerSave")).then(results => sendSaves(senderId, payload, results));
      },
      saveResults: (payload, senderId) => pendingFor(pendingSaveRequests, payload, senderId)?.finish(payload.results),
      offerReaction: (payload, senderId) => {
        if (payload?.to !== game.user.id) return;
        answer(payload, senderId).catch(failed("offerReaction")).then(result => sendReaction(senderId, payload, result));
      },
      reactionResult: (payload, senderId) => pendingFor(pendingReactions, payload, senderId)?.finish(payload.result ?? null),
      // The creature asked has chosen and is still working on it (a spell's window, a Counterspell): wait longer.
      reactionBusy: (payload, senderId) => {
        if (pendingFor(pendingReactions, payload, senderId)) extendReaction(payload.requestId);
      }
    }
  }) ?? null);
  if (!socket) console.warn(`[${MODULE_ID}] native: scorpious187s-lib socket router unavailable — GM-side damage and remote saves are disabled`);

  // Solid barriers (Wall of Force…): no targeting through them. Each returns false only to cancel.
  Hooks.on("dnd5e.preUseActivity", onPreUseActivityWalls);
  // Metamagic: a sorcerer's spell opens the casting window, with its Metamagic section. Never cancels.
  Hooks.on("dnd5e.preUseActivity", onPreUseMetamagic);
  Hooks.on("renderActivityUsageDialog", onRenderUsageDialog);
  // Invocations and Metamagic on the rolls (Agonizing Blast, Improved Pact Weapon, Transmuted Spell). Never cancel.
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamageInvocations);
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamageMetamagic);
  Hooks.on("dnd5e.preRollConcentrationV2", onPreRollConcentrationMetamagic);
  Hooks.on("dnd5e.preRollAttackV2", onPreRollAttackWalls);
  // Advantage / disadvantage reasons first: returns false only to cancel an attack out of range.
  Hooks.on("dnd5e.preRollAttackV2", onPreRollAttack);
  Hooks.on("dnd5e.preRollAttackV2", skipAttackDialog); // never returns false: that would cancel the roll
  Hooks.on("dnd5e.preRollAttackV2", onPreRollAttackInvocations); // Improved Pact Weapon's +1; never cancels
  Hooks.on("renderAttackRollConfigurationDialog", onRenderAttackDialog);
  // Saving throw rules (concentration saves too): advantage, Aura of Protection, automatic failures. Never cancels.
  Hooks.on("dnd5e.preRollSavingThrowV2", onPreRollSave);
  Hooks.on("dnd5e.preRollAbilityCheckV2", onPreRollCheck); // Silvery Barbs' advantage, Sunlight Sensitivity on checks, skills and tools
  Hooks.on("renderSceneConfig", onRenderSceneConfig);      // the scene's "In Sunlight" checkbox
  Hooks.on("renderD20RollConfigurationDialog", onRenderSaveDialog);
  // The last word on whether a roll shows its window (after every type-specific preRoll hook). Never cancels.
  Hooks.on("dnd5e.preRollV2", finalRollDialog);
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamage); // automatic critical hits; never cancels
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamageFeats); // 2024 Crossbow Expert's off-hand damage; never cancels
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamageCleave); // a Cleave attack's damage: no ability modifier; never cancels
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamageFeatures); // Empowered Evocation, Toll the Dead; never cancels
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamagePiercer);  // Piercer's extra critical die; never cancels
  Hooks.on("dnd5e.preRollDamageV2", onPreRollDamageRedirect); // Deflect Attacks' redirect: the attack's damage type; never cancels
  Hooks.on("dnd5e.preRollDamageV2", skipAutoRolledDamageDialog); // never cancels
  Hooks.on("dnd5e.rollAttackV2", (rolls) =>
    consumeAttackMarks(rolls?.[0]?.parent).catch(err => console.error(`[${MODULE_ID}] attack marks:`, err)));
  // Tracked like the others, so rays can wait for each attack's Luck Dice and damage.
  Hooks.on("dnd5e.rollAttackV2", (rolls, data) => trackPending(pendingAttacks, rolls?.[0]?.parent?.id, onAttackRolled(rolls, data)));
  // Each card's Luck Dice prompt is tracked, so automation can wait for it.
  Hooks.on("dnd5e.rollDamageV2", (rolls, data) => {
    const message = rolls?.[0]?.parent;
    trackPending(pendingLuckDamage, message?.id, onDamageRolled(rolls, data));
    if (isLike(data?.subject, "heal") || isLike(data?.subject, "damage")) {
      applyAutoRolledCard(message, data.subject).catch(err => console.error(`[${MODULE_ID}] ${data.subject.type} automation:`, err));
    }
    if (message && isPrivateGMCard(message) && getPrivateRollOutcome() === "share") {
      shareWithTargets(message, message.system?.targets).catch(err => console.error(`[${MODULE_ID}] share damage card:`, err));
    }
  });
  // Lingering areas: turns, movement, and areas moving (watched by the primary GM).
  // Turn changes: lingering areas, then repeat saves for the creature whose turn ended.
  Hooks.on("combatTurnChange", (combat, prior, current) =>
    onTurnStartReaction(combat, current).catch(err => console.error(`[${MODULE_ID}] reaction back:`, err)));
  Hooks.on("deleteCombat", (combat) =>
    onCombatEndedReactions(combat).catch(err => console.error(`[${MODULE_ID}] reactions back:`, err)));
  // The turn that ended: Disengaged ends. The turn that starts: its summary, then a dying character's death save, and
  // what else happens at its start — once, though the GM goes back a turn or comes to it again.
  Hooks.on("combatTurnChange", (combat, prior, current) => {
    const begins = turnBegins(combat, prior, current);
    onTurnEndDisengage(combat, prior).catch(err => console.error(`[${MODULE_ID}] disengage:`, err));
    onTurnStartSummary(combat, current)
      .catch(err => console.error(`[${MODULE_ID}] turn summary:`, err))
      .then(() => begins ? onTurnStartDeathSave(combat, current) : null)
      .catch(err => console.error(`[${MODULE_ID}] death save:`, err));
    if (!begins) return;
    onTurnStartCloak(combat, current).catch(err => console.error(`[${MODULE_ID}] cloak of flies:`, err));
    onTurnStartSearing(combat, current, { isTrigger: isTriggerClient }).catch(err => console.error(`[${MODULE_ID}] searing smite:`, err))
      .then(() => onTurnStartRegeneration(combat, current, { isTrigger: isTriggerClient }))
      .catch(err => console.error(`[${MODULE_ID}] regeneration:`, err))
      .then(() => onTurnStartPersistent(combat, current, { isTrigger: isTriggerClient }))
      .catch(err => console.error(`[${MODULE_ID}] persistent damage:`, err));
  });
  Hooks.on("updateActor", (actor, changes) =>
    onActorUpdatedAgathys(actor, changes).catch(err => console.error(`[${MODULE_ID}] armor of agathys:`, err)));
  Hooks.on("dnd5e.preApplyDamage", onPreApplyDamageWard); // Arcane Ward first: what's left of the damage is what the rest see
  Hooks.on("dnd5e.preApplyDamage", onPreApplyDamage); // synchronous; never cancels
  Hooks.on("dnd5e.preApplyDamage", onPreApplyDamageRelentless); // after the death saves' (massive damage); never cancels
  Hooks.on("dnd5e.preApplyDamage", onPreApplyDamageMonsters);   // Undead Fortitude, Regeneration's blocking damage; never cancels
  Hooks.on("dnd5e.preApplyDamage", onPreApplyDamageSanctuary);  // a warded creature dealing damage ends its ward; never cancels
  Hooks.on("dnd5e.preApplyDamage", onPreApplyDamageMageSlayer); // Mage Slayer: the concentration save to come has Disadvantage; never cancels
  Hooks.on("dnd5e.applyDamage", (actor) => onDamageAppliedMonsters(actor).catch(err => console.error(`[${MODULE_ID}] undead fortitude:`, err)));
  Hooks.on("dnd5e.applyDamage", (actor) => onDamageAppliedDeath(actor).catch(err => console.error(`[${MODULE_ID}] death:`, err)));
  Hooks.on("dnd5e.applyDamage", (actor, amount, options) =>
    onDamageAppliedRepeat(actor, amount, options).catch(err => console.error(`[${MODULE_ID}] repeat saves:`, err))); // Dominate Person, Hideous Laughter
  // Relentless Rage first: a barbarian back on its feet doesn't need Gift of the Protectors.
  Hooks.on("dnd5e.applyDamage", (actor) => onDamageAppliedRelentless(actor)
    .catch(err => console.error(`[${MODULE_ID}] relentless rage:`, err))
    .then(() => onDamageAppliedGift(actor))
    .catch(err => console.error(`[${MODULE_ID}] gift of the protectors:`, err)));
  Hooks.on("dnd5e.restCompleted", (actor) => onRestRelentless(actor).catch(err => console.error(`[${MODULE_ID}] relentless rage:`, err)));
  Hooks.on("dnd5e.postRollDeathSave", onPostRollDeathSave);
  Hooks.on("preDeleteRegion", onPreDeleteRegion); // returns false only to keep a lingering area or a wall spell's
  Hooks.on("deleteRegion", (region) => onRegionDeletedWalls(region).catch(err => console.error(`[${MODULE_ID}] wall spells:`, err)));
  // dnd5e doesn't remove a concentration spell's area when concentration ends; the module does.
  Hooks.on("deleteActiveEffect", (effect) => onConcentrationEnded(effect).catch(err => console.error(`[${MODULE_ID}] concentration areas:`, err)));
  Hooks.on("combatTurnChange", (combat, prior, current) => {
    const ended = { ...prior }; // Foundry reuses the object for the next turn change, which may come before the areas' saves are in
    onTurnChange(combat, prior, current)
      .catch(err => console.error(`[${MODULE_ID}] lingering turn:`, err))
      .then(() => onTurnEndRepeatSaves(combat, ended, current))
      .catch(err => console.error(`[${MODULE_ID}] repeat saves:`, err));
  });
  Hooks.on("createActiveEffect", (effect) =>
    onEffectCreated(effect).catch(err => console.error(`[${MODULE_ID}] repeat saves:`, err)));
  // The Persistent Damage status turned on from the token HUD: ask what it deals.
  Hooks.on("createActiveEffect", (effect, options, userId) =>
    onPersistentCreated(effect, options, userId).catch(err => console.error(`[${MODULE_ID}] persistent damage:`, err)));
  Hooks.on("moveToken", (tokenDoc, movement) => {
    onTokenMoved(tokenDoc, movement).catch(err => console.error(`[${MODULE_ID}] lingering move:`, err));
  });
  Hooks.on("preMoveToken", onPreMoveTokenOA); // returns false only to remake the movement in legs
  // Teleport range: dnd5e's Teleport button lands where a click says; out of range, taken or out of sight is turned down.
  Hooks.on("dnd5e.preTeleport", onPreTeleport); // never cancels
  Hooks.on("dnd5e.teleport", onTeleport);       // returns false only to turn the destination down
  Hooks.on("dnd5e.postTeleport", onPostTeleport);
  Hooks.on("canvasReady", redrawTeleportRanges); // where a waiting teleport can go, shown again on the new canvas
  Hooks.on("preMoveToken", onPreMoveTokenTeleport); // a teleport's move itself (Automated Animations moves it too); false only to stop it
  Hooks.on("updateRegion", (region, changes) =>
    onRegionChanged(region, changes).catch(err => console.error(`[${MODULE_ID}] lingering region:`, err)));
  // dnd5e's concentration prompt when a concentrating creature takes damage.
  Hooks.on("createChatMessage", (message) =>
    onConcentrationPrompt(message).catch(err => console.error(`[${MODULE_ID}] concentration auto-roll:`, err)));
  for (const [hook, test] of Object.entries(D20_TESTS)) {
    const handler = hook === "dnd5e.rollConcentrationV2" ? onConcentrationRolled
      : hook === "dnd5e.rollSavingThrow" ? onSaveRolled : onD20TestRolled;
    Hooks.on(hook, (rolls, data) => {
      consumeRollMarks(rolls?.[0]?.parent).catch(err => console.error(`[${MODULE_ID}] roll marks:`, err)); // Silvery Barbs' advantage
      trackPending(pendingLuckChecks, rolls?.[0]?.parent?.id, handler(rolls, data, test));
    });
  }
  // Save automation. Hooks.call: never return false here, that would cancel dnd5e's follow-ups.
  // Synchronous up to the point dnd5e reads usageConfig.subsequentActions, right after.
  Hooks.on("dnd5e.postUseActivity", (activity, usageConfig, results) => {
    if (claimRiderUse(activity, usageConfig)) return; // an on-hit rider spending its slot / uses: its dice go on the hit
    // Metamagic and Eldritch Spear first: the range, and what the save automation and rolls below read.
    try { onMetamagicUsed(activity, usageConfig, results); } catch (err) { console.error(`[${MODULE_ID}] metamagic:`, err); }
    try { onMaddeningHexUsed(activity, usageConfig, results); } catch (err) { console.error(`[${MODULE_ID}] maddening hex:`, err); }
    recordLingeringArea(activity, usageConfig, results).catch(err => console.error(`[${MODULE_ID}] lingering area:`, err));
    rememberAreas(activity, results);
    recordWallSpell(activity, usageConfig, results).catch(err => console.error(`[${MODULE_ID}] wall spells:`, err));
    onDisengageUsed(activity).catch(err => console.error(`[${MODULE_ID}] disengage:`, err));
    onCountercharmUsed(activity).catch(err => console.error(`[${MODULE_ID}] countercharm:`, err)); // 2014: the performance
    onFeatureUsed(activity, usageConfig, results).catch(err => console.error(`[${MODULE_ID}] class features:`, err)); // Empowered Evocation, Brutal Strike, Arcane Ward
    onHelpUsed(activity).catch(err => console.error(`[${MODULE_ID}] help:`, err));
    try { onTeleportUsed(activity); } catch (err) { console.error(`[${MODULE_ID}] teleport:`, err); } // its range, for whoever moves the token
    mageSlayerOnCast(activity).catch(err => console.error(`[${MODULE_ID}] mage slayer:`, err)); // 2014: a reaction attack at the caster
    recordAgathys(activity, usageConfig).catch(err => console.error(`[${MODULE_ID}] armor of agathys:`, err));
    markBoostTargets(activity, results).catch(err => console.error(`[${MODULE_ID}] roll boosts:`, err));
    let confirmed = null; // the target confirmation asked for this use's roll, shared with its effect
    const followUp = usageConfig?.subsequentActions !== false;
    if (isLike(activity, "heal") || isLike(activity, "damage")) {
      if (followUp && autoRolledEnabled(activity) && needsConfirmation(activity, results)) {
        usageConfig.subsequentActions = false; // rolled once the targets are confirmed
        confirmed = confirmUseTargets(activity, results);
        confirmAndRoll(activity, usageConfig, results, confirmed).catch(err => console.error(`[${MODULE_ID}] target confirmation:`, err));
      } else targetAutoRolledArea(activity, results); // dnd5e rolls next
    } else if (isLike(activity, "attack")) {
      const rays = followUp ? rayCount(activity, results?.message) : null;
      if (rays) {
        usageConfig.subsequentActions = false; // one attack per ray instead
        fireRays(activity, usageConfig, results, rays).catch(err => console.error(`[${MODULE_ID}] rays:`, err));
      } else if (followUp && needsAttackConfirmation(activity, results)) {
        usageConfig.subsequentActions = false; // rolled once the targets are confirmed
        confirmAndRoll(activity, usageConfig, results).catch(err => console.error(`[${MODULE_ID}] target confirmation:`, err));
      }
    } else onActivityUsed(activity, usageConfig, results);
    applyUseEffects(activity, results, confirmed).catch(err => console.error(`[${MODULE_ID}] effects on use:`, err)); // Mage Armor, Bless, Rage: no roll to hang them on
  });
});
