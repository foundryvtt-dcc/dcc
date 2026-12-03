import { getXPForNextLevel } from '../vendor/dcc-core-lib/index.js'

/**
 * Where a character stands against the next level's XP threshold (#970)
 *
 * The thresholds come from the lib, which falls back to the standard
 * progression for any class without its own registered table.
 *
 * @param {Object} params
 * @param {string|null} params.classId   Lowercase class id (null for 0-level)
 * @param {number|string} params.level   Current level
 * @param {number|string} params.xp      Current XP total
 * @returns {{next: number|null, ready: boolean}} `next` is null at max level
 */
export function xpProgress ({ classId, level, xp } = {}) {
  const next = getXPForNextLevel(classId || '', parseInt(level) || 0)
  if (next === undefined) return { next: null, ready: false }
  return { next, ready: (parseInt(xp) || 0) >= next }
}

/**
 * Add the same XP award to every player character given (#970)
 *
 * @param {Array<Object>} actors   Candidate actors; non-Players are skipped
 * @param {number} amount          XP to add (negative takes XP away, floor 0)
 * @returns {Promise<Array<Object>>} The actors that were updated
 */
export async function awardXP (actors, amount) {
  const award = parseInt(amount) || 0
  if (!award) return []
  const awarded = []
  // A party can list the same actor twice; award once
  for (const actor of new Set(actors)) {
    if (actor?.type !== 'Player') continue
    const current = parseInt(actor.system.details.xp.value) || 0
    await actor.update({ 'system.details.xp.value': Math.max(0, current + award) })
    awarded.push(actor)
  }
  return awarded
}
