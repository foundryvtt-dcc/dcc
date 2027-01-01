# Cleric

## Setting Up a Cleric

First, select the "Cleric" sheet type:

1. Click the **Toggle Controls** button (three vertical dots) in the title bar
2. Click **Configure Sheet**
3. In the **This Sheet** dropdown, select **Cleric**
4. Click **Save Sheet Configuration**

## Cleric Tab

The Cleric tab has the cleric-specific skills, such as Lay on Hands, Divine Aid, and Turn Unholy.

![Cleric Tab Skills](images/cleric_tab_skills.png)

As your cleric accrues disapproval from failed spells, the disapproval number on this tab will go up. You can adjust or reset it manually, and **Night's Rest** (in the sheet's window menu or on the party sheet) resets it to 1.

If your cleric's deity has their own disapproval table that you have created, you can choose that here.

There is also a handy reference chart for those skills on this tab.

## Healing with Lay on Hands

Target the creature you're healing (one token), then roll Lay on Hands. The result card offers a button that heals the target, for example **Heal Bob: same alignment, 3 dice capped at 2 HD, 2d8**. The button says what it assumes:

- the alignment relationship, from the cleric's and the target's alignments (same, adjacent, or opposed)
- the dice count from the Lay on Hands table row
- the target's hit die, and the cap: no more dice than the target's hit dice (a character's level)

Clicking it rolls the healing dice and applies them to the target, once. If the judge rules the relationship differently, use one of the smaller buttons for the other alignment columns. If the target has no alignment set, the card asks you to pick one.

With no target, or more than one, the card shows the table result only. The GM must be connected for a player's click to heal a token they don't own. Turn the button off with the **Lay on Hands: Offer to Heal the Target** setting.

The dice counts are read from the active Lay on Hands table. A custom table works if each result lists the dice for same, adjacent and opposed alignment in that order, as rows of an HTML table, like the core book table.

Cleric spells are on the Spells tab.

![Cleric Spells Tab](images/cleric_spells_tab.png)

## Turning Unholy Creatures

Roll Turn Unholy. The result card offers a button for each Hit Dice the result affects, for example **Turn 1 HD: 1d4+3**, where the dice are the number of creatures. Whoever made the roll, or the GM, can click the one that fits.

If the player targets one token before rolling, the GM also sees which button fits it, for example **Turn Skeleton (1 HD): 1d4+3**, or that the result has no effect on it. Players don't see this, because it gives away the creature's Hit Dice.

Clicking a button rolls once and posts:

- how many creatures of that many Hit Dice are turned, or killed
- the damage each takes, when the result has any
- a link to roll their Will save against the turn check, unless the result allows none
- how long a turned creature flees

Nothing is applied to any token. The judge decides which creatures are unholy and in range. Any creatures left over come from those with fewer Hit Dice. To roll again, delete the message the button posted. If you move the result up or down the table, the buttons follow it, but the Will save still uses the original check total.

The effects are read from the active Turn Unholy table. A custom table works if each result is an HTML table with one row per Hit Dice (such as **3-4 HD**) and an effect written like the core book's (such as **T1d4+CL**, or **NE** for no effect). If any Hit Dice row can't be read, the card shows no buttons. Turn the buttons off with the **Turn Unholy: Offer to Roll Creatures Turned** setting.

## Creating World-Local Disapproval Tables

You can create custom disapproval tables specific to your world or deity. The system will automatically find and add world tables to the dropdown if their name contains "Disapproval" (or the localized equivalent in your language).

### Step 1: Create a RollTable

1. Click on the **RollTables** tab in the sidebar
2. Click **Create RollTable**
3. Fill in the table details:
   - **Name**: Must contain "Disapproval" in the name (e.g., "Cthulhu Disapproval", "Lord of All Smiths Disapproval", or just "Disapproval")
   - **Description**: Optional description of the deity or table
   - **Roll Formula**: Leave blank or set to any formula - it is not used (the system automatically rolls based on the spell check result)
4. Add table results in the **Results** section:
   - **IMPORTANT**: Your first result should have a minimum range of **-500** (or lower) to catch all low rolls
   - **IMPORTANT**: Your last result should have a maximum range of **500** (or higher) to catch all high rolls
   - For each row in the disapproval table, click **Add Result**
   - Set the **Range** to match the DCC disapproval table (e.g., 1-1, 2-3, 4-5, etc.)
   - Set the **Text** to the disapproval effect for that range
   - Example ranges:
     - First result: `-500 to 1` (catches all rolls of 1 or below)
     - Middle results: `2-3`, `4-5`, `6-8`, etc.
     - Last result: `16 to 500` (catches all rolls of 16 or above)
5. Click **Create RollTable** to save

**Why these ranges?** The disapproval roll formula is `(natural spell check roll)d4 - luck modifier`. For example, if you rolled a natural 3 on your spell check with -1 luck, the disapproval roll is `3d4 - (-1)` = `3d4 + 1`, which can range from 4 to 13. Using wide ranges like -500 to 500 ensures all possible results are covered.

A total below 1 (possible with a high Luck modifier) is treated as 1, so a first result covering 1 is enough at the low end. A total above your last result's range finds no result, so keep the wide upper range.

### Step 2: Select the Table on Your Cleric

1. Open your Cleric's character sheet
2. Go to the **Cleric** tab
3. In the **Disapproval Table** dropdown, your world table will appear automatically if it contains "Disapproval" in its name
4. Select your custom table from the dropdown
5. The table is now ready to roll when disapproval is incurred

The system will automatically find and list your world table in the dropdown. If you rename the table and remove "Disapproval" from the name, it will be removed from the dropdown automatically.

### Tips

- The table name **must contain "Disapproval"** to appear in the dropdown (e.g., "Zeus Disapproval", "Disapproval of Ares")
- Create a separate RollTable for each deity's disapproval effects
- Each Cleric can select their own deity's disapproval table
- The dropdown updates automatically when you create, rename, or delete tables
- Tables are rollable by clicking the **Disapproval Range** label or dragging it to the hotbar
- If you have the Core Book module, it includes the standard disapproval table automatically
- Works with localized versions of "Disapproval" in other languages (e.g., "Ungnade" in German, "Désapprobation" in French)

## Creating Cleric Ability Roll Tables

By default, cleric abilities (Turn Unholy, Lay on Hands, Divine Aid) roll a spell check and show a simple pass/fail result. If you want detailed results from a roll table (like the tables in the DCC RPG rulebook), you can create your own world RollTables and the system will find them automatically.

If you have the **Core Book module** installed, these tables are included automatically and no setup is needed.

### Step 1: Create a RollTable

1. Click on the **RollTables** tab in the sidebar
2. Click **Create RollTable**
3. **Name the table one of these exact names** (must match exactly):
   - **Turn Unholy**
   - **Lay on Hands**
   - **Divine Aid**
4. Leave the **Roll Formula** blank — the system uses the spell check result to look up the table row
5. Add table results in the **Results** section. Each row maps a spell check total to its effect:
   - Click **Add Result** for each row
   - Set the **Range** to match the spell check totals from the DCC RPG rulebook
   - Set the **Text** to the effect description
   - **IMPORTANT**: Your first result should have a minimum range of **1** to catch low rolls
   - **IMPORTANT**: Your last result should have a high maximum range (e.g., **40**) to catch high rolls with bonuses

   Example for Turn Unholy:
   - `1 to 11`: No effect
   - `12 to 13`: Turned 1d4 HD of unholy creatures, etc.
   - `14 to 19`: Greater effect...
   - `20 to 40`: Maximum effect...
6. Click **Create RollTable** to save

The system will automatically find and use your world table the next time that ability is rolled. The table result text will be displayed in the chat card instead of the simple "Success." / "Failure." message.

### Tips

- The table name must **exactly match** one of the three names above — the system looks up world tables by the localized ability name, so non-English users should use the translated name from their language file
- Each ability needs its own RollTable — they have different result ranges and effects
- Fumbles (natural 1) always use the lowest table result, and crits (natural 20) add the cleric's level to the roll before looking up the result
- To stop using a table, simply delete or rename the world RollTable — the system will fall back to the simple pass/fail display

