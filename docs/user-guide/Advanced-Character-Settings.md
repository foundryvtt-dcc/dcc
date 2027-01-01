# Advanced Character Settings

To access advanced character settings:

1. Click the **Toggle Controls** button (three vertical dots) in the title bar
2. Click **Config**

This will open a dialog with advanced settings:


![Advanced Character Settings Config](images/advanced_character_settings_config.png)

**Attack Bonus Mode** allows for Mighty Deeds.
* Flat Bonus is the default mode used by classes without access to Mighty Deeds.
* Roll Per Attack will automatically roll the Deed Die with every attack, the resulting deed roll is available as `@ab` (and in `@mab`, `@mad`, `@rab` and `@rad`). During combat it counts only for the round it was rolled in.

The Deed Die itself is set via the **Attack Bonus** field on the Character tab of the sheet.

**Compute AC** will auto-calculate the character's AC based on their agility and any equipped armor. The AC field on the sheet will be greyed out and show the calculated value when this option is enabled. Hovering over it will show the calculations.

**Compute Speed** will auto-calculate the character's speed from a base speed and their equipped armor. The Speed field on the sheet will be greyed out and show the calculated value when this option is enabled. Hovering over it will show the calculations.

**Show All Movement Speeds** adds the fly, swim, climb and burrow speeds and a movement note to the sheet even when they are empty. Without it, the sheet shows only the ones that are filled in. They are not part of the Compute Speed calculation. See [Movement Speeds](Movement-Speeds.md).

**Compute Check Penalty** will auto-calculate the character's armor check penalty from their armor. When it is off, the value entered in the Check Penalty field is used instead. Either way, the check penalty is applied to any spells cast that are marked as Wizard spells (it does not apply to Cleric spells) and to thief skills.

Strength and Agility checks and Reflex saves don't apply the penalty automatically. The rules apply it only to physical activities such as climbing, jumping, balancing, swimming, and moving silently, so the judge decides each time. The chat card instead adds a note with the total if the penalty applies, for example *With check penalty (-4): 11*. Applying it to Reflex saves at all is a judge's call; the rules only name checks.

The check penalty can be added or removed from relevant rolls if ctrl (or command) is held to display the Roll Modifier dialog when making the roll.

**Show Backstab** adds the backstab function for Thieves, or custom classes/characters where backstabs are allowed.

**Show Custom Spells / Skills** will add a custom tab for spell or skill rolls for extending the system without creating new character sheets.

Each custom skill has a **Trained** checkbox on its sheet (ticked by default). Untick it when the character is untrained in that skill, for example a 0-level character whose occupation doesn't cover it: the check then rolls 1d10 in place of the skill's die or the action die, and the Skills tab shows `1d10 (untrained)`. The modifier is unchanged. Which skills an occupation covers is the judge's call, so the system doesn't set this for you.

Sort Inventory will sort your inventory alphabetically.

Remove empty items will remove any items if their quantity is set to 0.