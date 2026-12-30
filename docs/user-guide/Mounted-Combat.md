# Mounted Combat

Tell the system who is riding what, and it applies the mounted combat rules (DCC core rulebook, p. 87) to the rider's rolls.

## Mounting up

1. On the rider's character or NPC sheet, click **Mounted** (the horse) in the title bar of the melee weapons section.
2. Choose the mount. The list shows the NPC tokens on the scene, nearest first. If you target the mount first, it's already chosen.
3. Check the two boxes:
   * **Warhorse**: is the mount trained for combat? This is already ticked if "warhorse" is in its name.
   * **Rider is trained in horseback riding**: this depends on the character's background, so ask the judge. The system remembers it for next time.
4. Click **Mount Up**. The rider's token gets the **Mounted** status.

Click **Mounted** again to dismount.

You can also set the **Mounted** status from the token, or choose **No token**. You then get the AC, attack and damage rules below, but not the ones that need to know the mount.

## What the system applies

* **AC:** +1. On a character sheet this needs **Compute AC**, which is on by default.
* **Melee attacks:** +1 against a target that isn't mounted. Target a token first. Without a target, the attack card reminds you of the bonus instead. A [grapple](Grappling.md) starts with the bonus in your situational modifier.
* **Mounted charge:** [charging](Charging.md) with a lance or spear doubles the weapon's damage die. The weapon needs "lance" or "spear" in its name.
* **Initiative:** the rider rolls with the worse of their own modifier and the mount's.

A weapon with **2x Mounted Damage** ticked, such as the "Mounted Charge" lance and spear in the core book, always doubles its die, mounted or not. It isn't doubled twice.

## When the mount is spooked

The system posts a card with a **Roll to stay mounted** button when:

* a warhorse drops below half its hit points for the first time
* any other mount is wounded
* a mount that isn't a warhorse makes an attack of its own

The rider's player or the judge can click it to roll an Agility check against DC 10, with 1d20 for a trained rider and 1d10 for an untrained one. A rider who fails is thrown, lands prone and spends the next round standing up. The system says so, but doesn't change any status: dismount the rider yourself.

A mount that drops to 0 hit points doesn't get a card. To turn the cards off, untick **Prompt a check when a mount is spooked** in [System Settings](System-Settings.md#combat-automation).

## What's left to you

* The rider moves at the mount's speed, using the mount's action dice.
* The rider and mount act on the same initiative. If both are in the combat tracker, give them the same number.
* A warhorse can attack with its own action die. Roll it from the mount's sheet.
* A lance can only be used while mounted.
