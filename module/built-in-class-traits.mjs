/**
 * Built-in class-trait registrations for the DCC system itself (#998).
 *
 * Rules that used to check for a specific built-in class ID read a trait
 * from `game.dcc.registerClassTraits` instead, so a sibling-module class can
 * opt in to the same rule (a crawl Halfling Champion's two-weapon fighting,
 * a Dwarven Priest's idol magic). The system registers the built-in classes'
 * traits through the same helper, and `getClassTrait` falls back to this
 * table before the registry is populated (unit tests, pre-init).
 *
 * Traits (see `CLASS_TRAIT_TYPES` in `module/extension-api.mjs`):
 *
 * - `twoWeaponMinAgility` (number): two-weapon fighting uses at least this
 *   Agility for Table 4-3.
 * - `twoWeaponCritOnMax` (boolean): selects the lib's halfling two-weapon
 *   rules — at an effective Agility of 17 or less, a natural max on the
 *   reduced die is a crit and an automatic hit, on either hand. It also
 *   floors the Table 4-3 row at Agility 16 (#996).
 * - `twoWeaponFumbleBothOnes` (boolean): a two-weapon fumble needs both
 *   hands to roll a natural 1 (#968).
 * - `idolMagic` (boolean): spell checks and spell-like skills with no
 *   casting mode of their own default to cleric casting (disapproval, no
 *   spell loss).
 * - `detectSecretDoorsBonus` (string): bonus written to the Detect Secret
 *   Doors skill, e.g. `'+4'`.
 * - `luckRecovers` (boolean): spent Luck recovers rather than being lost
 *   for good (ability score log recovery class); Night's Rest recovers it
 *   at one point per level (#1064).
 * - `disapprovalDie` (string): the die rolled per point of the natural roll
 *   on a disapproval roll, e.g. `'d10'`. Default `'d4'` (#1001).
 * - `disapprovalIncreasesOnFailure` (boolean): set `false` for a class whose
 *   failed checks don't widen the disapproval range. Default true (#1001).
 * - `luckBurnDie` (boolean): each point of burned Luck rolls the class luck
 *   die (`system.class.luckDie`) instead of adding +1 (#963).
 * - `luckBurnMultiplier` (number): each point of burned Luck adds this much
 *   instead of +1, e.g. 2 for a halfling's good luck charm (#963).
 * - `luckBurnForAllies` (boolean): the class can burn its Luck on another
 *   PC's roll card, at its own burn rate (#1063).
 * - `luckyWeapon` (boolean): the 1st-level Luck modifier on the class tab
 *   (`system.class.luckyWeaponMod`) is added to attack rolls with the
 *   chosen kind of weapon (`system.class.luckyWeapon`) (#971).
 * - `spellburnAbilities` (array of ability ids): the abilities the class's
 *   spellburn draws from, e.g. `['per', 'int']`. Luck is not allowed (it is
 *   spent through the Luck Burn term). An empty list means the
 *   class can't spellburn. A class that doesn't register it burns Strength,
 *   Agility and Stamina (#1187).
 */

export const BUILT_IN_CLASS_TRAITS = {
  cleric: {
    idolMagic: true
  },
  dwarf: {
    luckyWeapon: true
  },
  elf: {
    detectSecretDoorsBonus: '+4',
    spellburnAbilities: Object.freeze(['str', 'agl', 'sta'])
  },
  halfling: {
    twoWeaponMinAgility: 16,
    twoWeaponCritOnMax: true,
    twoWeaponFumbleBothOnes: true,
    luckRecovers: true,
    luckBurnMultiplier: 2,
    luckBurnForAllies: true
  },
  thief: {
    luckRecovers: true,
    luckBurnDie: true
  },
  warrior: {
    luckyWeapon: true
  },
  wizard: {
    spellburnAbilities: Object.freeze(['str', 'agl', 'sta'])
  }
}

/**
 * Register every built-in class's traits through the supplied register
 * function (the system calls it with `registerClassTraits` at init).
 * @param {(classId: string, traits: object) => void} register
 */
export function registerBuiltInClassTraits (register) {
  for (const [classId, traits] of Object.entries(BUILT_IN_CLASS_TRAITS)) {
    register(classId, traits)
  }
}
