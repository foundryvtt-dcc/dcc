# System Settings

To change System Settings, you can click the 3 gears (**Game Settings**) in the top right corner, then click the **Dungeon Crawl Classics** tab. Note that **none of the table settings need to be changed out of the box if you have purchased the Core Book module**.

![System Settings](images/system_settings.png)

At the top of the tab are three buttons that open grouped settings dialogs — **Enhanced Combat**, **Tables & Compendia**, and **Multiple Action Dice** — followed by the standalone settings described [further below](#standalone-settings).

## Enhanced Combat

Click the **Enhanced Combat** button to configure the enhanced attack cards and the built-in combat automation.

### Attack Cards

**Enhanced attack cards** switches attack rolls to a redesigned chat card with a hit/miss banner versus the selected target, the weapon image and name (click to show its description), separate Roll Damage / Crit / Fumble buttons, and a weapon-properties footer. This is a per-player choice — each player can turn it on or off for themselves. The two settings below only apply while it is on.

**Attack card layout** chooses between the **Full** card (complete dice breakdown, full-width buttons) and a **Compact** card (inline die total, condensed buttons).

**Show hit/miss on attack cards** shows whether the attack hit or missed the selected target on the card.

### Combat Automation

**Automate Damage/Crits/Fumbles** will automatically apply damage, critical hits, and fumbles to the chat rolls you roll an attack. If this is unchecked, it will show clickable dice rolls for damage and critical hits in the chat log.

**Check weapon is equipped** will check if the weapon is equipped before rolling an attack, and show an error if it is not equipped.

The remaining settings add automated combat rules to the system. Each can be turned on or off independently. **Player Luck vs monster crits**, **Auto-apply dead status to NPCs**, **Prompt morale checks at half HP**, **Prompt a check when a mount is spooked** and **Offer rolls when a burning creature's turn starts** are on by default; the rest are off by default, because they depend on where tokens sit on the map or make changes that are hard to undo. Worlds created before these defaults changed keep these settings as they were, so turn them on here if you want them. They act on the **targeted** token, so for the target-based options (range, firing into melee, damage, monster Luck) you must target a token when you attack — hover over it and press **T**.

> **Using the DCC Quality of Life (dcc-qol) module?** These settings have no effect while it is active. While dcc-qol is active it provides this automation, and the system steps aside so the two never apply a rule twice. These built-in settings are intended for tables that do **not** run dcc-qol.

**Check missile weapon range** applies the DCC range penalties to a ranged (missile) attack against a targeted token, based on the distance between the attacker and the target (DCC core rulebook, p. 96):

- **Medium range:** −2 to the attack roll.
- **Long range:** the action die drops one step down the dice chain (e.g. d20 → d16).
- **Beyond long range:** a prompt asks whether to fire anyway; if you confirm, the shot is made at the long-range penalty.

**Firing into melee penalty** applies a −1 penalty when a ranged attack targets a creature that is in melee with one of the attacker's allies (DCC core rulebook, p. 96) — representing the risk of hitting your friend.

**Automate friendly fire** — when a missile attack into melee misses, there is a 50% chance the stray shot is directed at a random ally engaged with the target, who is then attacked normally (DCC core rulebook, p. 96).

**Player Luck vs monster crits** (on by default in new worlds) applies a targeted player character's Luck modifier to a monster's critical hit against them, per DCC rules: a positive Luck modifier reduces the monster's crit roll, a negative one increases it. (When several PCs are targeted, the highest Luck applies.) This also covers clicking **Crit Die** on the monster's sheet with a PC targeted.

**Monster fumbles (Yearbook #8)** is the optional rule from DCC Yearbook #8: when a monster fumbles against player characters, its fumble die is stepped along the dice chain by the highest targeted PC's Luck modifier (base 1d10 → e.g. 1d14 for a +2-Luck target, 1d6 for a −3-Luck target). With this off, monster fumbles use the standard flat 1d10.

**Auto-apply damage to target** automatically applies a hit's rolled damage to the targeted token. The application is performed by the GM, so it works even when a player attacks a monster they don't own. Damage is only applied when the attack hits (the attack total meets the target's AC, or the die shows its highest face); a miss or fumble applies nothing. It works whether or not **Automate Damage/Crits/Fumbles** is on: with automation off, the damage is applied when you roll it from the attack card (the Roll Damage button, or the inline damage roll), once per attack.

**Auto-apply dead status to NPCs** (on by default in new worlds) automatically adds the "dead" status effect to a non-player character whose hit points drop to 0 or below. Player characters are left alone (at 0 HP they are dying and may recover per DCC rules). The status is added automatically but not removed automatically — a GM can clear it if the creature is healed or revived.

**Prompt morale checks at half HP** (on by default) whispers the GM a card with a **Roll morale** button when damage takes a non-player character from above half its hit points to half or below. Nothing is rolled until the GM clicks. To stop the prompt for one NPC, tick **Never checks morale** in its sheet configuration. See [Morale Checks](Morale-Checks.md).

**Prompt a check when a mount is spooked** (on by default) posts a card with a **Roll to stay mounted** button when a wound, or its own attack, spooks a mount that a rider chose on their sheet. Nothing is rolled until someone clicks. See [Mounted Combat](Mounted-Combat.md).

**Offer rolls when a burning creature's turn starts** (on by default) puts buttons on the card for a creature that is on fire: one to try to put the fire out, one to roll its damage. Nothing is rolled until someone clicks. With it off, the card is only a reminder. See [Falling and Fire](Falling-and-Fire.md).

**Enable death clock for PCs** implements the DCC death and dying rules for player characters: a PC dropping to 0 hit points begins bleeding out with their level in rounds to be healed (tracked in the combat tracker and the sidebar Death Clock tool), death applied like the tracker's skull button, the permanent Stamina cost of a bleed-out save, and the Roll the Body recovery check. See the [Death Clock](Death-Clock.md) guide for the full feature.

## Tables & Compendia

Click the **Tables & Compendia** button to choose which compendia and roll tables the system uses for lookups.

**Manually Configure Compendia** is a checkbox that will allow you to manually configure the compendia used by the system. If this is unchecked, the system will automatically configure the compendia it needs, and the pickers below are shown grayed out. Checking it enables the pickers; after saving, accept the reload prompt for the change to take effect.

**Critical Hits Compendium** is the compendium where you store your Critical Hits tables. This is a drop down.

**Spell Side Effects Compendium** is the compendium where you store Manifestations and Corruptions.

**Disapproval Tables Compendium** is the compendium where you store Cleric Disappproval tables. The Cleric can choose their table from their character sheet.

**Mighty Deeds Tables Compendium** is the compendium where you store Mighty Deed tables, used by the deed table prompt on attack cards (see [Mighty Deeds](Mighty-Deeds.md)).

**Fumble Table** is the table where you store Fumbles. The drop down shows all the tables you have in Compendiums.

**Turn Unholy Table** is the compendium where you store Turn Unholy tables. The Cleric can choose their table from their character sheet.

**Lay on Hands Table** is the table where you store Lay on Hands effects. When no table is configured, a world table named "Lay on Hands" (or its localized equivalent) is used — see [Cleric](Cleric.md).

**Divine Aid Table** is the table where you store Divine Aid effects. When no table is configured, a world table named "Divine Aid" (or its localized equivalent) is used — see [Cleric](Cleric.md).

**Mercurial Magic Table** is the compendium table used for Mercurial Magic effects. A world table named "Table 5-2: Mercurial Magic" overrides it — see [Custom Mercurial Magic Table](Custom-Mercurial-Magic-Table.md).

## Multiple Action Dice

Click the **Multiple Action Dice** button to configure the experimental multiple-action-dice feature: the master switch plus its sub-options (combat tracker pips, automatic per-round reset, and hiding pips for single-die actors). See [Action Dice](Action-Dice.md) for how the feature works.

## Standalone settings

**Enable Fleeting Luck** will enable Fleeting Luck for the system. If this is unchecked, Fleeting Luck will not be available.

**Automate Fleeting Luck** will automatically add Fleeting Luck on criticals. If this is unchecked, it will not automatically apply Fleeting Luck.

**Fleeting Luck on a Natural 20** chooses who gains a point of Fleeting Luck when a player rolls a natural 20 or a critical hit: **The player who rolled** (the default) or **Every active player** (everyone logged in, plus the player who rolled). It only matters when Fleeting Luck is automated.

**Vision From All Owned Tokens** (on by default) lets players see from every token they own — or can observe, matching Foundry's own vision fallback rule — even while controlling a single token. Foundry normally limits vision to the controlled token only, so when a player runs several characters — such as during a funnel — a character who walks out of the selected token's line of sight disappears from the map and can't be clicked. With this setting on, all of a player's characters keep providing vision, so they stay visible and selectable wherever they are. Turn it off to use standard Foundry vision. Judges are unaffected either way.

**Color the Movement Ruler** (on by default) colors the ruler for a token dragged in combat: green within its normal speed, yellow for distance that costs actions, and red beyond that. It never stops a move. See [Movement Speeds](Movement-Speeds.md).

**Active Variant** selects the active ruleset variant. Variant modules (XCC, MCC, etc.) register themselves with the system; their styles and class lists apply when their variant is selected. Leave this on **Dungeon Crawl Classics** unless a variant module tells you otherwise.

**Enable Mighty Deed Tables** (on by default in new worlds) offers a Mighty Deed table prompt on attack cards when a warrior's deed die succeeds (3 or higher). See [Mighty Deeds](Mighty-Deeds.md).

**Prompt for Item Deletion** asks for confirmation before deleting equipment, spells, or custom skills from character sheets.

**Show rolls as emotes** will change rolls made from character sheets in to compact emotes in the chat log. An attack emote reads as a miss (with no damage) when the attack misses its selected target or fumbles, matching what the enhanced attack card shows.

**Automate Cleric Disapproval** (on by default in new worlds) will automatically increase the Cleric's Disapproval score when they roll a 1 on a spell casting roll (or under their current disapproval). If this is unchecked, it will not automatically increase the Disapproval score.

**Automate Lucky Weapon** (on by default) adds a warrior's or dwarf's Lucky Weapon Mod to attack rolls with a weapon whose name contains the Lucky Weapon text from their class tab. When off, both fields are notes only.

**Automated Wizard/Elf Spell Loss** (on by default in new worlds) will automatically mark a spell as lost if the spell fails.

**Spell Check Natural 1: Offer Misfire and Corruption Rolls** (on by default) adds buttons to a wizard's or elf's spell result card after a natural 1, for the misfire, corruption and patron taint rolls. See [Wizard](Wizard.md#rolling-a-natural-1).

**Lay on Hands: Offer to Heal the Target** (on by default) adds a heal button to a Lay on Hands result card when one token is targeted. See [Cleric](Cleric.md#healing-with-lay-on-hands).

**Turn Unholy: Offer to Roll Creatures Turned** (on by default) adds buttons to a Turn Unholy result card that roll how many creatures are turned. See [Cleric](Cleric.md#turning-unholy-creatures).

**Track Subdual Damage** (on by default) keeps subdual damage as its own total instead of taking it off hit points. See [Applying Damage](Applying-Damage.md#subdual-damage).

**Show the Modify Roll dialog by default** will show the Modify Roll dialog when you roll from the character sheet. If this is unchecked, you will need to cmd/ctrl click to show the Modify Roll dialog.

**Enable Ability Score Log** tracks ability score changes on Player sheets with a reason, recovery expectation, and a per-actor history log — useful for spellburn and stat drain. Click an ability score to record a change: arrows step the new value up or down, and the most likely reason is preselected (Spellburn on physical stats for wizards and elves, Ability Damage otherwise, Luck Spend for Luck).

Thieves and halflings (and any class with the `luckRecovers` trait) get a **Night's Rest** button in the log viewer. It recovers one point of spent Luck per level, up to the natural maximum, against the oldest logged Luck spends, so it never hands back more than was burned. **Night's Rest** in a character sheet's window menu, and the GM's party sheet button of the same name, rest a whole night at once: lost spells return, disapproval resets, each lowered ability score except Luck recovers 1 point, and spent Luck recovers as above (see [Party Sheet](Party-Sheet.md#nights-rest)). The ability score and Luck part needs this setting: without the log there's no record of what was lost.

**Disable icon filter in dark theme** turns off the sepia filter applied to item and sheet icons when using the dark theme (per player).

**Chat Cards Use App Theme** makes chat cards follow the core application light/dark theme setting instead of the interface theme (per player).

**Strict Critical Hit Rules** (on by default) makes critical hit ranges scale with the die rolled. For example, if you normally crit on 20 and roll a d24, you only crit on 24. If you normally crit on 18-20 and roll a d24, you crit on 22-24. This follows the strict RAW interpretation of how critical hits work with the dice chain. When it is off, the crit range keeps its number instead: crit on 20 with a d24 crits on 20-24, and on a die smaller than your crit range (a long-range d16, say) you crit only on its highest face.

**Coin Weight (coins per pound)** sets how many coins equal one pound of weight for encumbrance. Default is 10 (B/X style). Set to 0 to disable coin weight entirely.

**Show Welcome Dialog on Startup** will show the Welcome Dialog when you first open the game. If this is unchecked, it will not show the Welcome Dialog.
