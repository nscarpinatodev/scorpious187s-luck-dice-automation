# Scorpious187's Luck Dice Automation

A Foundry VTT module for D&D 5e with two parts:

- **Luck Dice.** When an attack misses or a check or save fails, the player is offered their Luck Dice: add d6s to the roll, or spend two to reroll it. They can also be added to damage. Works with or without Midi-QoL.
- **Automation.** Attacks, saves, damage, conditions, reactions, areas and more, on dnd5e's own rolls. It's for tables that don't use Midi-QoL: while Midi-QoL is active it does this work, and these settings are ignored.

Nearly everything is a separate setting. All of the automation is off until you turn it on.

## Requirements

| | |
| --- | --- |
| Foundry VTT | 14.368 or later (verified on 14.371) |
| dnd5e system | 6.0.0 or later (verified on 6.1.2) |
| [Scorpious187's Module Library](https://github.com/nscarpinatodev/scorpious187s-lib) | 0.4.1 or later, required. Foundry offers to install it with this module. |
| Midi-QoL | 14.6.0 or later, optional |

## Installing

In Foundry's setup screen, choose **Add-on Modules → Install Module** and paste this into **Manifest URL**:

```
https://github.com/nscarpinatodev/scorpious187s-luck-dice-automation/releases/latest/download/module.json
```

Then turn on both the module and the library in your world.

## Setting up Luck Dice

1. From the **Luck Dice Items** compendium, put the *Luck Dice* feature on each character. *Impact Dice*, a second pool that's used once the Luck Dice run out, is optional.
2. Open the **Luck Dice Tracker** from the token controls (GM only). It shows every player character's dice, with buttons to adjust them, start a session (tops everyone up to 3 Luck Dice, keeping any above that), or give everyone one.

The item names matter: the module looks for *Luck Dice* and *Impact Dice* by name.

**Asking for checks and saves.** The GM's Check / Save Launcher asks players for a roll, with their Luck Dice. Give it a key in **Configure Controls**, or use the [request-skill-check](macros/request-skill-check.js) macro. The tracker can be given a key there too.

## Automation settings

They're in the module's settings, grouped as below. Each has a full description there.

| Group | Settings |
| --- | --- |
| **Attacks** | Roll Attacks Without the Roll Window, Attack Automation, Attack Rules (advantage and disadvantage), Automatic Critical Hits, Weapon Mastery, On-Hit Riders (Sneak Attack, Divine Smite, Hex…), Roll Each Ray or Beam |
| **Saving Throws** | Save Automation, Saving Throw Rules, Legendary Resistance, Repeat Saves, Death Saves |
| **Concentration** | Auto-Roll Concentration Checks, Break Concentration on a Failed Save |
| **Healing, Damage & Effects** | Apply Healing, Apply Damage-Only Activities, Apply Activity Effects, Retaliation Damage, Persistent Damage |
| **Reactions & Roll Bonuses** | Reaction Prompts When Hit (Shield, Uncanny Dodge…), Bardic Inspiration, Guidance, Lucky & Indomitable, Opportunity Attacks |
| **Targets, Areas & Walls** | Confirm Targets, Lingering Areas, Clear Spell Areas, Wall Spells Block, Teleport Range |
| **Chat & Turns** | Players See the GM's Private Rolls, Start-of-Turn Summary |
| **Class Features** | Eldritch Invocations, Metamagic |

Some of them work together. **Apply Activity Effects** and **Repeat Saves** cover a spell like Hold Person from start to finish, but effects are only applied after a save when **Save Automation** is set to Full.

2014 and 2024 rules are both supported. Where they differ, the module goes by the rules version on the item's source, or the world's when the item has none.

### Repeat saves

With **Repeat Saves** on, a creature saves again when the effect on it says so, and a success removes it:

- **At the end of its turn:** Hold Person, Slow, a dragon's Frightful Presence.
- **When it takes damage:** Dominate Person. Hideous Laughter does both, with Advantage on the save from damage.
- **Only when it can't see the caster:** Fear.
- **Three successes or three failures:** Flesh to Stone, Contagion.
- **In two stages:** Petrifying Gaze, Paralyzing Breath and 2024 Sleep turn into their second condition when the second save fails.

Spells are listed in the module. Monster abilities, class features and items are read from their English description, so homebrew works too if it's worded the usual way: "the target repeats the save at the end of each of its turns, ending the effect on itself on a success."

Not automated: extra damage on a failed repeat save (Phantasmal Killer, Weird), saves that cost an action (Irresistible Dance), and waking a sleeper by damage or by shaking it.

## For players

- [Roll-Time Bonuses](docs/roll-time-bonuses.md): why many bonuses don't show on your character sheet, what the module checks when you roll, and what to look at if a bonus seems to be missing.

## If something doesn't happen

- Check whether Midi-QoL is active. If it is, the automation settings do nothing.
- Repeat saves, lingering areas, and changes to creatures a player doesn't own are carried out by the GM's client, so a GM has to be logged in.
- Turn on **Debug Logging** and look in the browser console (F12). [Report a problem](https://github.com/nscarpinatodev/scorpious187s-luck-dice-automation/issues) with what it shows.

## Development

The scripts run as they are; there's no build step. The tests need Node 20 or later, and the library checked out next to this repository, since it's imported by relative path:

```
git clone https://github.com/nscarpinatodev/scorpious187s-lib.git
git clone https://github.com/nscarpinatodev/scorpious187s-luck-dice-automation.git
cd scorpious187s-luck-dice-automation
npm test
```

- `scripts/*.js`: Luck Dice, shared settings and dialogs, and the Midi-QoL side.
- `scripts/native/`: the automation without Midi-QoL, one file per feature, with its hooks in `index.mjs`.
- `tests/`: run against a small stand-in for Foundry and dnd5e (`tests/env.mjs`).

Pushing a tag such as `v2.9.0` runs the tests and publishes a release. The version in `module.json` is filled in from the tag, so it isn't edited by hand.
