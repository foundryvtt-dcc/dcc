# Grappling

A grapple is a pair of opposed attack rolls. The system rolls both sides at once and posts one chat card that says who won.

## Making a grapple attempt

1. Target the one creature you want to grapple.
2. On your character or NPC sheet, click **Grapple** (the fist) in the title bar of the melee weapons section.
3. Check the dialog, then click **Roll**.

The dialog asks for:

* **Attempt**: **Grapple**, or **Break Free** if you're the one being held. It starts on **Break Free** when your token has Foundry's **Restrained** status.
* **Action Die**: which of your action dice to use. With [multiple action dice](Multiple-Action-Dice.md) on, the grapple spends that die like any other attack.
* **Size compared to the target**: a bigger attacker gets a bonus, starting at twice the target's size. The system guesses from the size of the two tokens, so correct it if the tokens don't show the creatures' real sizes.
* **Situational modifiers** for each side.

## What goes into each roll

* **Characters** roll their action die plus their attack bonus (deed die included) plus the higher of their Strength and Agility modifiers. Strength is counted once.
* **NPCs** roll their action die plus their best melee attack bonus plus their number of hit dice.
* Only the creature making the attempt gets the size bonus.

The attempt has to beat the other roll; a tie goes to the defender.

## After a pin

The card reminds you what a pin means. The system doesn't track who is pinned, so add the **Restrained** status to the token if you want a marker.

To escape, the pinned creature targets the one holding it, clicks **Grapple** and rolls with **Break Free**.

A melee attack that misses a pinned creature may endanger the ally holding it. The card has the reminder; the judge rolls for it.

## Macros

`actor.rollGrapple()` opens the same dialog for an actor against your current target.
