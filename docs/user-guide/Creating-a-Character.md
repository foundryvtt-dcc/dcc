# Creating a player character

To create a character, log into FoundryVTT.

Click the **Actors** Directory icon in the top right, it looks like a person.

Click **Create Actor**.

Name your character, make sure **Player** is selected as **Type**, and click **Create Actor**.

![Create New Actor](images/create_actor_dialog.png)

## Choosing a Class

To select your character's class, click the **Toggle Controls** button (three vertical dots) in the title bar of the character sheet, then click **Configure Sheet**.

In the **This Sheet** dropdown, select your class (Cleric, Dwarf, Elf, Halfling, Thief, Warrior, or Wizard). Click **Save Sheet Configuration**.

![Character Class Selection](images/character_class_selection.png)

The character sheet will update to show class-specific tabs and abilities.

Now you can start entering stats into the boxes. The **Character** tab is fairly straightforward. Each stat has a box for the current and maximum (or initial) value to allow tracking stat loss, spellburn, luck spend, etc.

Some boxes, such as attack bonuses, are calculated values that you can't change directly.

You can use the tabs along the top to add equipment, spells, or to adjust class-specific abilities.

## Equipment

In **Equipment**, you can create weapons, armor, etc., or you can drag them from the Core Book compendium if you own that and have it insalled:

![Core Book Compendium](images/core_book_compendium.png)

## Weapons
Click **Add** to add a Melee Weapon. You can quick-edit it on the Equipment tab, but most options are available when you click the pencil to edit it.

![Weapon Edit Dialog](images/weapon_edit_dialog.png)

This dialog looks intimidating, as it provides a lot of options to let you override regular values for specific weapons and custom character classes. But for most basic weapons and characters, you will not need to use this dialog, especially if you are dragging in items from the Compendium.

Thieves (or character sheets with Backstab enabled) are given an extra button next to their weapons for backstabs, which use the extra backstab damage if enabled and automatically roll a crit when the attack hits.

Unchecking the **Melee** checkbox indicates **Ranged** weapon which will be sorted sorted into its own section of the inventory, and range field will be shown instead of the notes summary.

Fields are provided to set the value of the weapon in Platinum, Electrum, Gold, Silver, and Copper pieces.

The **Config** option in the title bar menu of the sheet (the three vertical dots) provides access to further customization, including disabling auto-calculations.

For a Warrior you can also set some options in the class tab. **Critical Threat Range** will make you crit on 19s, or 18s, or whatever you set it to — as long as the attack hits.

With a target selected, the system checks the attack against the target's AC: a roll in the threat range (or a backstab) that misses is just a miss. With no target selected, the crit is still rolled, and the chat card notes that it only counts if the attack hits. A natural roll of the die's highest face always hits.

**Lucky Weapon**: type the kind of weapon (for example `longsword`) and set **Lucky Weapon Mod** to the character's Luck modifier at 1st level. Attack rolls with any weapon whose name contains that text add the modifier as an extra term in the roll formula (labelled Lucky Weapon in the roll dialog). Type the weapon kind only, without a magic bonus, and do not also add the modifier to the weapon's own to-hit. Turn this off with the **Automate Lucky Weapon** system setting to keep both fields as notes.


## Armor
![Armor Edit Dialog](images/armor_edit_dialog.png)

**Armor** can be entered the same way. You can click the pencil next to it to enter the details.

The checkbox next to an armor item can be unticked to unequip it. This will remove it from consideration for AC and fumble calculations if they are enabled.
