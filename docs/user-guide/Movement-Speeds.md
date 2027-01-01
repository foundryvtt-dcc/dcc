# Movement Speeds

The **Speed** field is the walking speed. A creature can also have a fly, swim, climb and burrow speed, and a movement note for anything else, such as "can hover". The sheet shows the ones that are filled in. To see them all, turn on **Show All Movement Speeds** in the sheet's Config menu (3 dots in the title bar).

## Typing and importing speeds

Type several speeds into the **Speed** field at once, such as `20', fly 40'` or `30' or climb 20'`, and they are sorted into their own fields. The NPC importer does the same with a stat block's MV entry. Creatures saved with the old combined text are sorted when they load.

A creature that only flies, such as `fly 30'`, gets a walking speed of 0'. Text that can't be read, such as `10'-50'` or `none`, stays as you typed it.

## Movement on the map

- The token's movement menu offers **Fly** and **Burrow** only to creatures with that speed, or riders whose mount has it. To let a character under a flying spell use it, give them a fly speed.
- Foundry counts climbing as double distance. A creature with a climb speed pays the plain distance instead.
- A creature that can't walk starts with its other movement mode.

## Ruler colors

In a started combat, dragging a token in the encounter colors the ruler by how far it can go that turn:

- **Green**: within its normal speed.
- **Yellow**: needs actions. Each action die can be traded for another move, so a character with two action dice can go up to three times their speed.
- **Red**: farther than that.

Movement already made this turn counts. A path that mixes walking and flying counts each part against its own speed. A mounted rider uses the mount's speed.

The colors never stop a move. The ruler keeps Foundry's normal color when the system can't tell: on scenes not measured in feet, for movement without a speed (such as climbing without a climb speed), and for players looking at a creature whose sheet they can't view.

To turn the colors off, clear **Color the Movement Ruler** in the system settings.
