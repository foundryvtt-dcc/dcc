# Wizard

## Setting Up a Wizard

First, select the "Wizard" sheet type:

1. Click the **Toggle Controls** button (three vertical dots) in the title bar
2. Click **Configure Sheet**
3. In the **This Sheet** dropdown, select **Wizard**
4. Click **Save Sheet Configuration**

## Wizard Tab

The **Wizard** tab shows your Spell Check calculation and Wizard-specific abilities:

- **Spell Check**: Shows the die and bonuses used for spell checks (level + Intelligence modifier)
- **Override** fields allow you to manually set values instead of using auto-calculation

## Adding Spells

To add a spell:

1. Click the **Spells** tab
2. Click **+ Add** in the Wizard Spells section
3. Click the pencil icon to edit the spell details
4. Click the d20 icon to roll a spell check for that spell

Spells will use the Spell Check value from the Wizard tab when rolled.

## Rolling a Natural 1

When a wizard or elf rolls a natural 1 on a spell check, the result card shows the spell's worst result. That text says what to roll next, and which of misfire, corruption and patron taint each outcome means. The card adds a button for each roll:

- **Roll 1d6 (Luck)**: the d6 modified by your Luck modifier, when the result calls for one
- **Roll misfire**: the spell's own misfire table
- **Roll corruption**: the spell's own corruption table
- **Roll patron taint**: only when the character has a patron

Nothing is rolled until you click, and the system doesn't choose for you: read the result, then click the rolls it calls for. Only the character's owner or the judge can click.

A corruption result is added to the **Corruption** field on the character's class tab, with the spell's name. When the spell's table sends you on to minor, major or greater corruption, the corruption card offers one more button for that table. It rolls 1d10, minus the spell's level, plus your Luck modifier, and adds that result to the Corruption field instead.

The two corruption buttons work once per card, because each one writes to the character. The other buttons can be clicked again.

The buttons need the misfire and corruption tables from the DCC Core Book module (or world tables named like `Chill Touch Misfire` and `Chill Touch Corruption`). A spell with neither table gets no buttons. To turn the buttons off, see **Spell Check Natural 1: Offer Misfire and Corruption Rolls** in [System Settings](System-Settings.md).

