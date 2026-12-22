// ── Scorpious187's Luck Dice Automation — Skill Check Flow ────────────────────
// GM launcher UI, socket-based roll dispatch, and luck dice prompts for
// failed skill / ability checks.
// Depends on: core.js (must be loaded first).

(() => {
const LDA = window.LDA;
const {
  MODULE_ID, LUCK_DICE_ITEM_NAME, IMPACT_DICE_ITEM_NAME,
  workflowState, pendingMidiSaveResults, requestRollActors, clamp, debug,
  getDiceUses, updateLuckUses, actorHasLuckDice,
  promptChoice, promptSlider, getKeptD20Result, spendDiceFromPools,
  evaluateReroll, buildDiceAvailableHTML, whisperLuckRegain,
  isLuckDiceEnabled, isInspirationEnabled, actorHasInspiration, consumeInspiration,
  evaluateInspirationReroll, finishCardHistory, cardReporter,
  runMidiSavePrompt,  // exported by attack.js, which loads before us
} = LDA;

// ── Label helpers ─────────────────────────────────────────────────────────────

/**
 * Parse a check value string ("skill:acr" or "ability:str") and return a
 * human-readable label like "Acrobatics (DEX)" or "Strength Check".
 */
function getCheckLabel(checkValue) {
  const [type, key] = (checkValue ?? "").split(":");
  if (type === "skill") {
    const cfg = CONFIG.DND5E?.skills?.[key];
    if (cfg) {
      const abilityKey = cfg.ability;
      const abbrKey    = CONFIG.DND5E?.abilities?.[abilityKey]?.abbreviation ?? abilityKey;
      const abbr       = game.i18n.localize(abbrKey).toUpperCase().slice(0, 3);
      return `${game.i18n.localize(cfg.label)} (${abbr})`;
    }
  }
  if (type === "ability") {
    const cfg = CONFIG.DND5E?.abilities?.[key];
    if (cfg) return `${game.i18n.localize(cfg.label)} Check`;
  }
  if (type === "save") {
    const cfg = CONFIG.DND5E?.abilities?.[key];
    if (cfg) return `${game.i18n.localize(cfg.label)} Save`;
  }
  return checkValue ?? "";
}

/** Build <optgroup> blocks for the check selector in the launcher dialog. */
function buildCheckOptions() {
  const skills    = CONFIG.DND5E?.skills    ?? {};
  const abilities = CONFIG.DND5E?.abilities ?? {};

  const skillOpts = Object.entries(skills)
    .sort(([, a], [, b]) => game.i18n.localize(a.label).localeCompare(game.i18n.localize(b.label)))
    .map(([id, cfg]) => {
      const abilityKey = cfg.ability;
      const abbrKey    = abilities[abilityKey]?.abbreviation ?? abilityKey;
      const abbr       = game.i18n.localize(abbrKey).toUpperCase().slice(0, 3);
      return `<option value="skill:${id}">${game.i18n.localize(cfg.label)} (${abbr})</option>`;
    }).join("");

  const abilityOpts = Object.entries(abilities)
    .sort(([, a], [, b]) => game.i18n.localize(a.label).localeCompare(game.i18n.localize(b.label)))
    .map(([id, cfg]) => `<option value="ability:${id}">${game.i18n.localize(cfg.label)} Check</option>`)
    .join("");

  const saveOpts = Object.entries(abilities)
    .sort(([, a], [, b]) => game.i18n.localize(a.label).localeCompare(game.i18n.localize(b.label)))
    .map(([id, cfg]) => `<option value="save:${id}">${game.i18n.localize(cfg.label)} Save</option>`)
    .join("");

  return `<optgroup label="Skill Checks">${skillOpts}</optgroup>
          <optgroup label="Ability Checks">${abilityOpts}</optgroup>
          <optgroup label="Saving Throws">${saveOpts}</optgroup>`;
}

/** Build checkbox rows for every player character currently in the world. */
function buildCharacterCheckboxes() {
  return game.actors
    .filter(a => a.type === "character")
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(a =>
      `<label style="display:flex;align-items:center;gap:7px;padding:4px 6px;cursor:pointer;border-radius:3px">` +
      `<input type="checkbox" name="sck-actor" value="${a.id}" style="margin:0;flex-shrink:0">` +
      `<span>${a.name}</span></label>`
    )
    .join("");
}

// ── GM Launcher Dialog ────────────────────────────────────────────────────────

async function showSkillCheckLauncher() {
  const characterCheckboxes = buildCharacterCheckboxes();
  if (!characterCheckboxes) {
    ui.notifications.warn("No player characters found in this world.");
    return;
  }

  const content = `
    <div style="display:flex;flex-direction:column;gap:12px;padding:4px 0">
      <div class="form-group">
        <label style="font-weight:bold;margin-bottom:4px;display:block">Characters</label>
        <div id="sck-actors" style="border:1px solid #555;border-radius:3px;padding:2px;max-height:220px;overflow-y:auto">
          ${characterCheckboxes}
        </div>
      </div>
      <div class="form-group">
        <label style="font-weight:bold;margin-bottom:4px;display:block">Check</label>
        <select id="sck-check" style="width:100%">${buildCheckOptions()}</select>
      </div>
      <div class="form-group">
        <label style="font-weight:bold;margin-bottom:4px;display:block">DC</label>
        <input id="sck-dc" type="number" value="15" min="1" max="60" style="width:100%">
      </div>
      <div class="form-group">
        <label style="font-weight:bold;margin-bottom:4px;display:block">Roll Modifier</label>
        <div style="display:flex;gap:20px;align-items:center">
          <label style="margin:0;cursor:pointer"><input type="radio" name="sck-adv" value="normal" checked style="margin-right:4px">Normal</label>
          <label style="margin:0;cursor:pointer"><input type="radio" name="sck-adv" value="advantage" style="margin-right:4px">Advantage</label>
          <label style="margin:0;cursor:pointer"><input type="radio" name="sck-adv" value="disadvantage" style="margin-right:4px">Disadvantage</label>
        </div>
      </div>
      <div class="form-group" style="display:flex;align-items:center;gap:8px">
        <input id="sck-show-dc" type="checkbox" style="margin:0">
        <label for="sck-show-dc" style="margin:0;cursor:pointer">Show DC to players</label>
      </div>
    </div>`;

  function readFormValues(root) {
    // DialogV2 passes the Application instance, not a DOM element: use its element.
    const el = (root instanceof Element) ? root
             : (root?.element instanceof Element) ? root.element
             : root;
    const q = (id) => el.querySelector?.(id);
    const checkEl  = q("#sck-check");
    const dcEl     = q("#sck-dc");
    const showDcEl = q("#sck-show-dc");
    const actorIds    = [...(el.querySelectorAll?.('input[name="sck-actor"]:checked') ?? [])].map(cb => cb.value);
    const check       = checkEl?.value ?? "";
    const dc          = Number(dcEl?.value ?? 15);
    const showDC      = showDcEl?.checked ?? false;
    const advRadio    = el.querySelector?.('input[name="sck-adv"]:checked');
    const advantageMode = advRadio?.value ?? "normal";
    return { actorIds, check, dc, showDC, advantageMode };
  }

  await foundry.applications.api.DialogV2.prompt({
    window: { title: "Request Check or Save", width: 420 },
    content,
    ok: {
      label: "Send Request",
      callback: (_event, _button, html) => {
        const { actorIds, check, dc, showDC, advantageMode } = readFormValues(html);
        if (!actorIds.length) { ui.notifications.warn("Select at least one character."); return; }
        dispatchCheckRequests(actorIds, check, dc, showDC, advantageMode);
      }
    },
    rejectClose: false
  });
}

// ── GM summary card ───────────────────────────────────────────────────────────

/** Build the whispered GM summary card HTML from the current actor status map. */
function buildGMCheckCard(label, dc, statuses) {
  const rows = Object.values(statuses).map(({ name, status, total }) => {
    let indicator;
    if (status === "passed")
      indicator = `<span style="color:#719f50">&#10003; Passed &mdash; ${total}</span>`;
    else if (status === "failed")
      indicator = `<span style="color:#c0392b">&#10007; Failed &mdash; ${total}</span>`;
    else
      indicator = `<span style="opacity:0.5">&#x23F3; Pending</span>`;
    return `<li style="display:flex;justify-content:space-between;align-items:center;
                        padding:2px 0;margin:0;list-style:none">
              <span>${name}</span>${indicator}
            </li>`;
  }).join("");
  return `
    <div>
      <p style="margin:0 0 2px;font-size:0.85em;opacity:0.7">Skill Check Request</p>
      <p style="margin:0 0 6px"><strong>${label}</strong> &mdash; DC ${dc}</p>
      <ul style="margin:0;padding:0">${rows}</ul>
    </div>`;
}

/**
 * Update one actor's row in the GM summary card and rebuild the card HTML.
 * Called by the GM directly (for offline players / mirrorToGM) or via socket
 * when a player finishes their roll sequence.
 */
async function updateGMCheckCard(gmCardId, actorId, finalTotal, passed) {
  if (!gmCardId) return;
  const message = game.messages.get(gmCardId);
  if (!message) return;
  const data = message.getFlag?.(MODULE_ID, "checkCard");
  if (!data?.statuses?.[actorId]) return; // only the characters asked

  data.statuses[actorId] = {
    ...data.statuses[actorId],
    status: passed ? "passed" : "failed",
    total:  finalTotal
  };

  await message.update({
    content: buildGMCheckCard(data.label, data.dc, data.statuses),
    [`flags.${MODULE_ID}.checkCard`]: data
  });
}

/**
 * Called once a player's full roll sequence is resolved.
 * On a player client: emits a socket so the GM can update their summary card,
 *   and applies the hide-from-GM setting to the roll card.
 * On the GM client: updates the card directly.
 */
async function reportCheckResult(actor, finalTotal, passed, gmCardId, rollMsgId) {
  // Apply hide-from-GM: whisper the player's combined roll card to the player only.
  let hideCards = false;
  try { hideCards = game.settings.get(MODULE_ID, "hideCheckCardsFromGM"); } catch {}
  if (hideCards && rollMsgId) {
    const rollMsg  = game.messages.get(rollMsgId);
    const ownerIds = game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER")).map(u => u.id);
    if (rollMsg && ownerIds.length > 0) {
      await rollMsg.update({ whisper: ownerIds }).catch(() => {});
    }
  }

  if (game.user.isGM) {
    await updateGMCheckCard(gmCardId, actor.id, finalTotal, passed);
  } else {
    game.socket.emit(`module.${MODULE_ID}`, {
      type: "checkResult", gmCardId, actorId: actor.id, finalTotal, passed, rollMsgId
    });
  }
}

// ── Request dispatch ──────────────────────────────────────────────────────────

/**
 * For each selected actor:
 *  - Creates a GM-whispered summary card tracking every actor's status.
 *  - If an active player owns the actor: send a socket message to their client.
 *  - If mirrorToGM is on: also handle it on the GM's client simultaneously.
 *  - If no active player (offline / NPC-only): GM handles the roll directly.
 */
async function dispatchCheckRequests(actorIds, checkValue, dc, showDC = false, advantageMode = "normal") {
  const label = getCheckLabel(checkValue);
  console.log(`[${MODULE_ID}] dispatchCheckRequests: check=${label} DC=${dc} showDC=${showDC} adv=${advantageMode} actors=[${actorIds.join(",")}]`);

  // Build initial status map (all pending) and create the GM summary card.
  const statuses = {};
  for (const id of actorIds) {
    const a = game.actors.get(id);
    if (a) statuses[id] = { name: a.name, status: "pending", total: null };
  }
  const gmCardMsg = await ChatMessage.create({
    content: buildGMCheckCard(label, dc, statuses),
    whisper: game.users.filter(u => u.isGM).map(u => u.id),
    speaker: { alias: "Scorpious187's Luck Dice Automation" },
    flags:   { [MODULE_ID]: { checkCard: { label, dc, statuses } } }
  });
  const gmCardId = gmCardMsg?.id ?? null;

  let mirrorToGM = false;
  try { mirrorToGM = game.settings.get(MODULE_ID, "mirrorToGM"); } catch {}

  for (const actorId of actorIds) {
    const actor = game.actors.get(actorId);
    if (!actor) continue;

    const activeOwner = game.users.find(u => !u.isGM && u.active && actor.testUserPermission(u, "OWNER"));

    if (activeOwner) {
      // Ask the player's client to prompt-then-roll.
      game.socket.emit(`module.${MODULE_ID}`, {
        type: "checkRequest", actorId, checkValue, dc, showDC, gmCardId, advantageMode
      });
      // Also handle on GM's client when mirroring is enabled.
      if (mirrorToGM) rollSkillForCheck(actor, checkValue, dc, showDC, gmCardId, advantageMode);
    } else {
      // No active player — GM handles the roll.
      rollSkillForCheck(actor, checkValue, dc, showDC, gmCardId, advantageMode);
    }
  }
}

// ── Roll execution ────────────────────────────────────────────────────────────

/**
 * Open the dnd5e roll dialog for the given actor and check type, then process
 * the result: if it fails the DC, trigger the luck dice prompt.
 */
async function rollSkillForCheck(actor, checkValue, dc, showDC = false, gmCardId = null, advantageMode = "normal") {
  if (!actor) return;
  const [type, key] = (checkValue ?? "").split(":");
  const label = getCheckLabel(checkValue);

  debug(`rollSkillForCheck: ${actor.name} — ${label} DC ${dc} showDC=${showDC} adv=${advantageMode}`);

  // Prompt the user to confirm they're ready before the roll dialog opens.
  const dcText  = showDC ? ` — DC <strong>${dc}</strong>` : "";
  const advText = advantageMode === "advantage"    ? " <em>(with Advantage)</em>"
                : advantageMode === "disadvantage" ? " <em>(with Disadvantage)</em>"
                : "";
  const proceed = await promptChoice(
    "Check Request",
    `<p>The GM has requested a <strong>${label}</strong>${advText} for <strong>${actor.name}</strong>${dcText}.</p>
     <p>Click <strong>Roll</strong> when you're ready.</p>`,
    [
      { action: "roll",    label: "Roll" },
      { action: "dismiss", label: "Dismiss" }
    ]
  );
  if (!proceed || proceed === "dismiss") return;

  // Snapshot existing message IDs so we can identify the card the roll creates.
  const knownMsgIds = new Set(game.messages.map(m => m.id));

  // dnd5e's roll process config from the launcher's advantage selection: a
  // config object first ({skill}/{ability}); the roll configuration dialog is
  // the second (`dialog`) argument. `configure: true` makes it appear.
  const rollConfig = type === "skill" ? { skill: key } : { ability: key };
  if (advantageMode === "advantage")    rollConfig.advantage = true;
  if (advantageMode === "disadvantage") rollConfig.disadvantage = true;
  const dialogConfig = { configure: true };

  // Force the requested roll onto a PUBLIC roll mode. When the GM's client is
  // the one that makes the roll — rolling on behalf of a player who isn't an
  // active OWNER, or with mirror-to-GM enabled — the roll card would otherwise
  // inherit the GM's ambient chat roll-mode ("Private GM Roll" / "Blind"),
  // so the card never reaches the players. Passing rollMode explicitly makes
  // the card public regardless of the GM's dropdown; hideCheckCardsFromGM
  // still re-whispers the card to the owning player(s) afterward.
  // dnd5e hands it to Foundry as a message mode: Foundry 14 names them
  // (CONFIG.ChatMessage.modes: "public", "gm"…), and the older "publicroll"
  // there leaves the card whispered.
  const PUBLIC_ROLL_MODE = CONFIG.ChatMessage?.modes?.public ? "public" : (CONST?.DICE_ROLL_MODES?.PUBLIC ?? "publicroll");
  const messageConfig = { rollMode: PUBLIC_ROLL_MODE };

  // This flow runs its own luck prompt below, so mark the actor while it rolls
  // to keep native mode's post-roll hooks from prompting a second time.
  let rollResult = null;
  requestRollActors.add(actor.id);
  try {
    if (type === "skill")        rollResult = await actor.rollSkill(rollConfig, dialogConfig, messageConfig);
    else if (type === "ability") rollResult = await actor.rollAbilityCheck(rollConfig, dialogConfig, messageConfig);
    else if (type === "save")    rollResult = await actor.rollSavingThrow(rollConfig, dialogConfig, messageConfig);
  } catch (e) {
    console.error(`[${MODULE_ID}] rollSkillForCheck: roll error for ${actor.name}:`, e);
    return;
  } finally {
    requestRollActors.delete(actor.id);
  }

  // dnd5e's roll methods return an array of rolls (D20Roll[]).
  const roll = rollResult?.[0];
  if (!roll) {
    debug(`rollSkillForCheck: roll cancelled for ${actor.name}`);
    return;
  }

  // The roll's chat card: dnd5e links each roll to its card (roll.parent); fall
  // back to the newest message the roll created.
  const rollMsg        = roll.parent ?? game.messages.contents.filter(m => !knownMsgIds.has(m.id)).at(-1);
  const rollMsgId      = rollMsg?.id      ?? null;
  const rollMsgContent = rollMsg?.content ?? "";

  const total  = Number(roll.total ?? 0);
  const passed = total >= dc;
  console.log(`[${MODULE_ID}] rollSkillForCheck: ${actor.name} rolled ${total} vs DC ${dc} → ${passed ? "PASS" : "FAIL"}`);

  // The roll carries no DC (so the DC stays hidden unless the GM showed it), so
  // dnd5e can't mark the card a success or failure. Instead each Luck Dice step
  // rewrites the card's roll and the card states the verdict itself, so the
  // player sees their rolls and the result on their own card.
  if (passed) {
    if (rollMsg) await finishCardHistory(rollMsg, "passed", { always: true });
    await reportCheckResult(actor, total, true, gmCardId, rollMsgId);
  } else {
    const reporter  = rollMsg ? cardReporter(rollMsg, roll) : null;
    const isSave    = type === "save";
    const d20Result = isSave ? getKeptD20Result(roll) : null;
    const isNatOne  = d20Result === 1;
    // Native mode's other ways to change the roll (Bardic Inspiration, Lucky…), when it set them up.
    const extras    = reporter ? (LDA.rollExtras?.(actor, isSave ? "save" : "check") ?? null) : null;

    let result;
    if (isSave && isNatOne) {
      // Saves get a restricted nat-1 dialog (reroll or gain luck die — no add-dice).
      // promptNatOneSave is in saving-throw.js which loads after us — use LDA for late binding.
      result = await LDA.promptNatOneSave(actor, total, dc, roll, rollMsgId, rollMsgContent, showDC, reporter, extras);
    } else {
      result = await promptLuckOnCheckFail(
        actor, total, dc, rollMsgId, rollMsgContent, roll,
        isSave ? "Failed Saving Throw" : "Failed Skill Check",
        isSave ? "saving throw"         : "skill check",
        showDC, reporter, extras
      );
    }
    if (rollMsg) await finishCardHistory(rollMsg, result?.passed ? "passed" : "failed", { always: true });
    if (result) await reportCheckResult(actor, result.finalTotal, result.passed, gmCardId, rollMsgId);
  }
}

// ── Luck dice prompt for failed checks ───────────────────────────────────────

/**
 * reporter: optional async (entry, rolls) => void. When given (Midi saves, native
 * dnd5e rolls), each reroll or add-dice step is reported to it — for display on
 * that mode's card — instead of being written to a roll card here.
 * entry: { label, total, detail }; rolls: { roll } for a reroll (the new roll) or
 * { bonusRoll } for added dice, for a caller that rewrites the card's roll.
 *
 * extras: optional other ways to change the roll (native mode's Bardic Inspiration,
 * Lucky…): { options({ added }) → [{ action, label }], handles(action), run(action, roll)
 * → { roll } (replaces the roll) or { bonusRoll } (adds to it), with { label, detail } }.
 * They're offered beside the Luck Dice and don't count as spending them.
 */
async function promptLuckOnCheckFail(actor, rollTotal, dc, rollMsgId = null, rollMsgContent = "", originalRoll = null, dialogTitle = "Failed Skill Check", rollType = "skill check", showDC = true, reporter = null, extras = null) {
  // Permission guard: only the actor's owner (or GM) may see the dialog.
  if (!game.user.isGM && actor.hasPlayerOwner && !actor.isOwner) return;

  const luckEnabled = isLuckDiceEnabled();
  // Luck Dice for this actor: the feature is on and the actor carries the dice items.
  const hasLuck     = luckEnabled && actorHasLuckDice(actor);
  const extraOptions = (added) => extras?.options({ added }) ?? [];

  if (luckEnabled && !actorHasLuckDice(actor) && !isInspirationEnabled() && !extraOptions(false).length) return;

  const luckAvail   = luckEnabled ? getDiceUses(actor, LUCK_DICE_ITEM_NAME)   : 0;
  const impactAvail = luckEnabled ? getDiceUses(actor, IMPACT_DICE_ITEM_NAME) : 0;
  const totalAvail  = luckAvail + impactAvail;
  const hasInspNow  = isInspirationEnabled() && actorHasInspiration(actor);

  if (totalAvail <= 0 && !hasInspNow && !extraOptions(false).length) {
    // No resources at all — auto-regain one luck die if applicable.
    if (luckEnabled && actorHasLuckDice(actor)) {
      debug(`promptLuckOnCheckFail: no dice available for ${actor.name} — auto-regaining`);
      await updateLuckUses(actor, 1);
      await whisperLuckRegain(actor, `failed ${rollType} with no dice available`);
    }
    return { finalTotal: rollTotal, passed: false };
  }

  let currentTotal          = rollTotal;
  let baseTotal             = rollTotal;    // reset on each reroll; used as origin for the summary line
  let currentRoll           = originalRoll; // updated on reroll so formula stays current
  let allBonusRolls         = [];           // reset on each reroll
  let bonusMsgId            = rollMsgId;    // start from the initial roll card
  let currentBaseMsgContent = rollMsgContent;
  let hasRerolled           = false;        // true once a luck dice reroll has been made
  let inspirationUsed       = false;        // true once inspiration has been consumed
  let extraAdded            = false;        // true once an extra (Bardic Inspiration…) added to the roll

  // Show a reroll: report it when a reporter is given, otherwise append it to
  // the roll card (or a new card) immediately so the player sees the new total.
  async function showReroll(newRoll, cardLabel, reportLabel) {
    if (reporter) {
      await reporter({ label: reportLabel, total: Number(newRoll.total ?? 0), detail: `d20: ${getKeptD20Result(newRoll) ?? "?"}` }, { roll: newRoll });
      return;
    }
    const rerollHtml = await newRoll.render();
    currentBaseMsgContent += `
        <div style="border-top:1px solid #aaa;margin-top:4px;padding-top:4px">
          <p style="margin:0 0 4px;font-size:0.85em;opacity:0.7">${cardLabel}:</p>
          ${rerollHtml}
        </div>`;
    const existingMsg = bonusMsgId ? game.messages.get(bonusMsgId) : null;
    if (existingMsg) {
      await existingMsg.update({ content: currentBaseMsgContent });
    } else {
      const msg = await ChatMessage.create({ content: currentBaseMsgContent, speaker: { alias: actor.name } });
      bonusMsgId = msg?.id ?? null;
    }
  }

  while (currentTotal < dc) {
    const curLuck   = luckEnabled ? getDiceUses(actor, LUCK_DICE_ITEM_NAME)   : 0;
    const curImpact = luckEnabled ? getDiceUses(actor, IMPACT_DICE_ITEM_NAME) : 0;
    const curTotal  = curLuck + curImpact;
    const hasInsp   = isInspirationEnabled() && actorHasInspiration(actor);
    // Extras that replace the roll are offered only before anything was added to it.
    const extraOpts = extraOptions(allBonusRolls.length > 0 || extraAdded);

    // Once dice have been committed (reroll or add), running dry ends the attempt silently.
    if (curTotal <= 0 && !hasInsp && !extraOpts.length) {
      if (!hasRerolled && allBonusRolls.length === 0 && !inspirationUsed) {
        if (luckEnabled && actorHasLuckDice(actor)) {
          await updateLuckUses(actor, 1);
          await whisperLuckRegain(actor, `failed ${rollType}, ran out of dice`);
        }
      }
      return { finalTotal: currentTotal, passed: currentTotal >= dc };
    }

    const diceCommitted = hasRerolled || allBonusRolls.length > 0 || inspirationUsed;

    // Build option list based on what's available and what's already been spent.
    const options = [];
    // Inspiration reroll — only before any other resource has been committed.
    if (hasInsp && allBonusRolls.length === 0 && !extraAdded && !inspirationUsed)
      options.push({ action: "inspiration", label: "Use Inspiration (Reroll)" });
    // Luck dice options are blocked once inspiration has been used on this roll.
    if (!inspirationUsed) {
      // Reroll — only before bonus dice have been added this attempt.
      if (luckEnabled && currentRoll && curTotal >= 2 && allBonusRolls.length === 0 && !extraAdded)
        options.push({ action: "reroll", label: "Spend 2 Dice to Reroll" });
      if (luckEnabled && curTotal > 0)
        options.push({ action: "add", label: `Add Dice (1–${curTotal}d6)` });
    }
    options.push(...extraOpts);
    // Keep failure — always show as an escape; luck die gain only if nothing was committed.
    // After inspiration, diceCommitted is true so no die is gained, but we still show the button.
    if (!diceCommitted)
      options.push({ action: "keep", label: hasLuck ? "Keep Failure (Gain 1 Luck Die)" : "Keep Failure" });
    else if (inspirationUsed)
      options.push({ action: "keep", label: "Keep Failure" });

    const action = await promptChoice(
      dialogTitle,
      `<p><strong>${actor.name}</strong> rolled <strong>${currentTotal}</strong>${showDC ? ` vs DC <strong>${dc}</strong>` : ""}.</p>
       <p>${hasLuck ? "Spend dice to improve the roll, or keep the failure?" : "Improve the roll, or keep the failure?"}</p>
       ${hasLuck ? buildDiceAvailableHTML(actor) : ""}`,
      options
    );

    console.log(`[${MODULE_ID}] promptLuckOnCheckFail: ${actor.name} chose "${action}"`);

    if (!action || action === "keep") {
      // Only grant a luck die if no resources were already committed this attempt.
      if (hasLuck && !diceCommitted) {
        await updateLuckUses(actor, 1);
        await whisperLuckRegain(actor, `kept failed ${rollType}`);
      }
      return { finalTotal: currentTotal, passed: false };
    }

    if (extras?.handles(action)) {
      const out = await extras.run(action, currentRoll);
      if (!out) continue; // couldn't be used after all: ask again
      if (out.roll) {
        baseTotal    = Number(out.roll.total ?? 0);
        currentTotal = baseTotal;
        currentRoll  = out.roll;
        allBonusRolls = [];
        if (reporter) await reporter({ label: out.label, total: currentTotal, detail: out.detail }, { roll: out.roll });
        else await showReroll(out.roll, out.label, out.label);
      } else if (out.bonusRoll) {
        extraAdded = true;
        currentTotal += Number(out.bonusRoll.total ?? 0);
        if (reporter) await reporter({ label: out.label, total: currentTotal, detail: out.detail }, { bonusRoll: out.bonusRoll });
        else {
          allBonusRolls.push(out.bonusRoll);
          bonusMsgId = await postCheckBonus(actor, baseTotal, allBonusRolls, currentTotal, dc, bonusMsgId, currentBaseMsgContent, rollType, showDC);
        }
      }
      if (currentTotal >= dc) return { finalTotal: currentTotal, passed: true };
      continue;
    }

    if (action === "inspiration") {
      await consumeInspiration(actor);
      inspirationUsed = true;

      const newRoll = await evaluateInspirationReroll(currentRoll);
      baseTotal    = Number(newRoll.total ?? 0);
      currentTotal = baseTotal;
      currentRoll  = newRoll;
      allBonusRolls = [];
      await showReroll(newRoll, "Rerolled with Inspiration", "Rerolled with Inspiration");

      if (currentTotal >= dc) return { finalTotal: currentTotal, passed: true }; // passed on the inspiration reroll
    }

    else if (action === "reroll") {
      const spent = await spendDiceFromPools(actor, 2);
      if (spent < 2) return null;

      const newRoll = await evaluateReroll(currentRoll);
      baseTotal    = Number(newRoll.total ?? 0);
      currentTotal = baseTotal;
      currentRoll  = newRoll;
      allBonusRolls = [];
      hasRerolled   = true;
      await showReroll(newRoll, "Rerolled with Luck Dice", "Rerolled with 2 Luck Dice");

      if (currentTotal >= dc) return { finalTotal: currentTotal, passed: true }; // passed on the reroll
    }

    else if (action === "add") {
      const raw = await promptSlider(
        "Add Dice to Check",
        buildDiceAvailableHTML(actor),
        "luckCheckCount",
        1, curTotal, 1
      );
      const diceCount = clamp(Number(raw ?? 0), 1, curTotal);
      if (!Number.isFinite(diceCount) || diceCount < 1) return null;

      const spent = await spendDiceFromPools(actor, diceCount);
      if (spent < 1) return null;

      const bonusRoll = await new Roll(`${diceCount}d6`).evaluate();
      if (game.dice3d) await game.dice3d.showForRoll(bonusRoll, game.user, true, null, false);

      allBonusRolls.push(bonusRoll);
      currentTotal += bonusRoll.total;

      if (reporter) {
        const faces = (bonusRoll.dice ?? []).flatMap(d => (d.results ?? []).filter(r => r.active !== false).map(r => r.result));
        await reporter({ label: `Added ${diceCount}d6 Luck Dice`, total: currentTotal, detail: `${faces.join(", ")} = +${bonusRoll.total}` }, { bonusRoll });
      } else {
        bonusMsgId = await postCheckBonus(actor, baseTotal, allBonusRolls, currentTotal, dc, bonusMsgId, currentBaseMsgContent, rollType, showDC);
      }

      if (currentTotal >= dc) return { finalTotal: currentTotal, passed: true }; // passed — loop exits
      // Still failing — loop back to offer more dice.
    }
  }
  // While loop exited because currentTotal >= dc.
  return { finalTotal: currentTotal, passed: true };
}

/**
 * Update the initial roll card in place (or create a standalone card if none exists)
 * to append all luck-dice bonus rolls. baseMsgContent is the original roll card HTML
 * and is prepended unchanged so the d20 result stays visible at the top.
 * Returns the chat message ID for the next iteration.
 */
async function postCheckBonus(actor, originalTotal, allBonusRolls, newTotal, dc, existingMsgId = null, baseMsgContent = "", rollType = "skill check", showDC = true) {
  const passed = newTotal >= dc;

  // Render each bonus roll and stack them vertically.
  const rollsHtml = (await Promise.all(allBonusRolls.map(r => r.render()))).join("");

  // Summary line: originalTotal + bonus1 + bonus2 + … = newTotal [vs DC X] — PASSED/FAILED.
  // The "vs DC X" portion is omitted unless the GM ticked "Show DC to players",
  // so players still see their dice and the verdict without learning the DC.
  const bonusParts  = allBonusRolls.map(r => `<strong>${r.total}</strong>`).join(" + ");
  const dcText      = showDC ? ` vs DC ${dc}` : "";
  const summaryLine = `<strong style="font-size:1.15em">${originalTotal}</strong> + ${bonusParts} = <strong>${newTotal}</strong>${dcText} —
    <strong style="color:${passed ? "#719f50" : "#c0392b"}">${passed ? "PASSED" : "FAILED"}</strong>`;

  const luckSection = `
    <div style="border-top:1px solid #aaa;margin-top:6px;padding-top:6px">
      <p style="margin:0 0 6px"><strong>${actor.name}</strong> spent luck dice on a ${rollType}.</p>
      ${rollsHtml}
      <p style="margin:6px 0 0">${summaryLine}</p>
    </div>`;

  const content = baseMsgContent + luckSection;

  // Update the existing card (initial roll card or prior iteration), or create a new one.
  const existingMsg = existingMsgId ? game.messages.get(existingMsgId) : null;
  if (existingMsg) {
    await existingMsg.update({ content });
    return existingMsgId;
  }

  const msg = await ChatMessage.create({ content, speaker: { alias: actor.name } });
  return msg?.id ?? null;
}

// ── Keybinding registration ───────────────────────────────────────────────────

Hooks.once("init", () => {
  game.keybindings.register(MODULE_ID, "openSkillCheckLauncher", {
    name:       "Open Check / Save Launcher",
    hint:       "Opens the GM dialog for requesting a skill check, ability check, or saving throw from players.",
    editable:   [],   // no default — GM assigns their preferred key in Configure Controls
    restricted: true, // GM-only
    onDown: () => {
      showSkillCheckLauncher();
      return true;
    }
  });
  console.log(`[${MODULE_ID}] Keybinding registered: openSkillCheckLauncher`);
});

// ── Socket handler (registered in ready hook) ─────────────────────────────────

/**
 * Whether a card is `sender`'s own use of something, aimed at this actor. Foundry's server lets a player
 * create cards only in their own name, so the author is proof of who made it. The targets are the card's
 * own (dnd5e's) or those Midi hit: Midi records an area's before the saves are rolled, dnd5e's list later.
 */
function isOwnUseOn(sender, card, actor) {
  if (card?.type !== "usage" || card.author?.id !== sender.id) return false;
  const hit = Object.values(card.system?.midi?.records ?? {})
    .flatMap(scene => Object.values(scene ?? {}))
    .filter(record => record?.hit || record?.hitEC)
    .map(record => record.uuid);
  const tokens = [...(card.system?.targets ?? []).map(t => t.token), ...hit].filter(Boolean);
  return tokens.some(uuid => {
    try { return fromUuidSync(uuid)?.actor?.id === actor.id; } catch { return false; }
  });
}

Hooks.once("ready", () => {
  console.log(`[${MODULE_ID}] skill-check.js ready — registering socket listener.`);

  // `senderId` is who really sent the message: Foundry's server adds it. Nothing in `data` is proof of that,
  // so requests are taken only from a GM (a Midi save's also from the player whose spell it is), and a
  // character's results only from someone who owns it.
  game.socket.on(`module.${MODULE_ID}`, async (data, senderId) => {
    const sender = game.users.get(senderId);
    if (!sender) return;
    const fromOwner = () => !!game.actors.get(data.actorId)?.testUserPermission(sender, "OWNER");

    if (data?.type === "checkRequest") {
      if (!sender.isGM) return;
      const actor = game.actors.get(data.actorId);
      // Only the non-GM owner of the actor handles this; the GM handles via dispatchCheckRequests.
      if (!actor || game.user.isGM || !actor.isOwner) return;
      debug(`skill-check socket: received checkRequest for ${actor.name}`);
      await rollSkillForCheck(actor, data.checkValue, data.dc, data.showDC ?? false, data.gmCardId ?? null, data.advantageMode ?? "normal");

    } else if (data?.type === "midiSaveFailed") {
      // Player client: show the luck dice prompt, sending each step back so the asker
      // can show it on Midi's card (which this client can't write to), then report the
      // result. Midi runs a use on the client of whoever made it, so the asker is a GM,
      // or the player whose spell it is. Replies go to the asker alone.
      const actor = game.actors.get(data.actorId);
      if (!actor || game.user.isGM || !actor.isOwner) return;
      const reply = (message) => game.socket.emit(`module.${MODULE_ID}`, { ...message, actorId: actor.id }, { recipients: [senderId] });
      const rollTotal = Number(data.rollTotal) || 0;
      const dc        = Number(data.dc) || 0;
      let result = null;
      if (sender.isGM || isOwnUseOn(sender, game.messages.get(data.cardId), actor)) {
        debug(`skill-check socket: received midiSaveFailed for ${actor.name}`);
        try {
          result = await runMidiSavePrompt(
            actor, rollTotal, dc,
            String(data.formula ?? "1d20"), Number(data.d20Result) || null,
            null, "", null, (entry) => reply({ type: "midiSaveStep", entry })
          );
        } catch (err) {
          console.error(`[${MODULE_ID}] midiSaveFailed error:`, err);
        }
      } else {
        console.warn(`[${MODULE_ID}] ignored "midiSaveFailed" from ${sender.name}: not from their own use on ${actor.name}`);
      }
      // Answered even when refused or failed, so the asker's workflow goes on at once.
      reply({ type: "midiSaveResult", passed: result?.passed ?? false, finalTotal: result?.finalTotal ?? rollTotal });

    } else if (data?.type === "midiSaveStep") {
      // The asker's client: a player spent luck on a Midi save — show the step on Midi's card.
      if (!fromOwner()) return;
      const { label, detail, total } = data.entry ?? {};
      pendingMidiSaveResults.get(data.actorId)?.onStep?.({ label: String(label ?? ""), detail: String(detail ?? ""), total: Number(total) || 0 });

    } else if (data?.type === "midiSaveResult") {
      // The asker's client: resolve the pending Promise so postCheckSaves can apply the pass.
      const pending = fromOwner() ? pendingMidiSaveResults.get(data.actorId) : null;
      if (pending) {
        clearTimeout(pending.timeoutId);
        pendingMidiSaveResults.delete(data.actorId);
        pending.resolve(data);
      }

    } else if (data?.type === "checkResult" && game.user.isGM) {
      if (!fromOwner()) return;
      debug(`skill-check socket: received checkResult for actorId=${data.actorId} total=${data.finalTotal} passed=${data.passed}`);
      await updateGMCheckCard(data.gmCardId, data.actorId, Number(data.finalTotal) || 0, !!data.passed);

      // Apply hide-from-GM: whisper the player's roll card to the player only.
      let hideCards = false;
      try { hideCards = game.settings.get(MODULE_ID, "hideCheckCardsFromGM"); } catch {}
      if (hideCards && data.rollMsgId) {
        const actor   = game.actors.get(data.actorId);
        const rollMsg = game.messages.get(data.rollMsgId);
        if (rollMsg && actor && rollMsg.author?.id === senderId) { // the player's own roll card
          const ownerIds = game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER")).map(u => u.id);
          if (ownerIds.length > 0) await rollMsg.update({ whisper: ownerIds }).catch(() => {});
        }
      }
    }
  });
});

Object.assign(LDA, { promptLuckOnCheckFail });
})();
