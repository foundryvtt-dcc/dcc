/* global game */

import { getClassTrait } from './extension-api.mjs'

/**
 * Lucky weapon (#971): a warrior or dwarf (any class with the `luckyWeapon`
 * trait) adds the Luck modifier they had at 1st level to attack rolls with
 * one chosen kind of weapon. Both values are what the player typed on the
 * class tab: `system.class.luckyWeapon` and `system.class.luckyWeaponMod`.
 */

/** Lowercase letters and digits only, so "Long Sword" matches "longsword" */
function normalizeWeaponName (name) {
  return String(name ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

/**
 * Is this weapon the actor's lucky kind of weapon?
 * The weapon's name must contain the lucky weapon text (singular or plural),
 * so "longsword" covers "Longsword +1" but not "Short sword".
 * @param {string} luckyWeapon   The actor's lucky weapon text
 * @param {string} weaponName    The weapon being rolled
 * @returns {boolean}
 */
export function isLuckyWeapon (luckyWeapon, weaponName) {
  const lucky = normalizeWeaponName(luckyWeapon)
  const weapon = normalizeWeaponName(weaponName)
  if (lucky.length < 3 || !weapon) return false
  if (weapon.includes(lucky)) return true
  return lucky.endsWith('s') && lucky.length > 3 && weapon.includes(lucky.slice(0, -1))
}

/**
 * The lucky weapon modifier for an attack with this weapon, or 0
 * @param {Object} actor    The attacker
 * @param {Object} weapon   The weapon item being rolled
 * @returns {number}
 */
export function luckyWeaponBonus (actor, weapon) {
  if (actor?.type !== 'Player' || !getClassTrait(actor, 'luckyWeapon')) return 0
  if (!game.settings.get('dcc', 'automateLuckyWeapon')) return 0
  const bonus = parseInt(actor.system?.class?.luckyWeaponMod) || 0
  if (!bonus) return 0
  return isLuckyWeapon(actor.system.class.luckyWeapon, weapon?.name) ? bonus : 0
}
