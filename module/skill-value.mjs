/**
 * Skill item modifier (`system.value`) parsing and display (#1153).
 *
 * The field is a free-text StringField. Most skills hold a flat number
 * (`+2`), but a modifier can also be a die (`+1d4`) or a mix (`1d4+1`).
 * Pure helpers so the roll path and the sheet templates agree on how a
 * value is read, and so both stay unit-testable without Foundry.
 */

const DICE_TERM = /^\d*d\d+$/i
// A whole value made only of signed numbers and plain dice (`+1d4-1`).
// Anything else, such as `+4 (d6 vs undead)` or `1d6x`, keeps the
// historical flat `parseInt` reading rather than gaining stray dice.
// Terms are sign-separated so the match can't backtrack exponentially
// on a long digit run (`+1111…1d`).
const DICE_VALUE = /^[+-]?(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/i

/**
 * Split a skill modifier into its flat part and its dice terms.
 *
 * A value with no dice keeps the historical `parseInt` reading, so
 * existing skills roll exactly as before. A value with dice is read term
 * by term: numbers sum into `flat`, positive dice go to `dice`, and
 * subtracted dice go to `negativeDice` (the lib's `add-dice` modifier
 * can only add, so callers report those instead of rolling them wrong).
 *
 * @param {string|number|null|undefined} value
 * @returns {{flat: number, dice: string[], negativeDice: string[]}}
 */
export function parseSkillValue (value) {
  const text = String(value ?? '').replace(/\s+/g, '')
  const result = { flat: 0, dice: [], negativeDice: [] }

  if (!/d/i.test(text) || !DICE_VALUE.test(text)) {
    result.flat = parseInt(text, 10) || 0
    return result
  }

  for (const [, sign, term] of text.matchAll(/([+-]?)(\d*d\d+|\d+)/gi)) {
    if (DICE_TERM.test(term)) {
      const dice = /^d/i.test(term) ? `1${term.toLowerCase()}` : term.toLowerCase()
      if (sign === '-') {
        result.negativeDice.push(dice)
      } else {
        result.dice.push(dice)
      }
    } else {
      result.flat += (sign === '-' ? -1 : 1) * parseInt(term, 10)
    }
  }
  return result
}

/**
 * The roll-dialog formula for a skill modifier. A plain value is passed
 * through unchanged; a dice value is rebuilt from `parseSkillValue` so the
 * dialog reads it exactly as the non-dialog roll does (`d4+2` → `+1d4+2`).
 *
 * @param {string|number} value
 * @returns {string}
 */
export function skillValueFormula (value) {
  const { flat, dice, negativeDice } = parseSkillValue(value)
  if (!dice.length && !negativeDice.length) return String(value)
  const parts = [...dice.map(d => `+${d}`), ...negativeDice.map(d => `-${d}`)]
  if (flat !== 0) parts.push(flat > 0 ? `+${flat}` : `${flat}`)
  return parts.join('')
}

/**
 * Format a skill modifier for the sheets: a plain number renders signed
 * (`+2`, `-1`), matching the old `numberFormat ... sign=true` output; a
 * dice expression renders as typed, with a leading `+` when it has no
 * sign (`1d4` → `+1d4`).
 *
 * @param {string|number|null|undefined} value
 * @returns {string}
 */
export function formatSkillValue (value) {
  const text = String(value ?? '').trim()
  if (text === '') return ''
  if (/^[+-]?\d+$/.test(text)) {
    const num = parseInt(text, 10)
    return num < 0 ? `${num}` : `+${num}`
  }
  return /^[+-]/.test(text) ? text : `+${text}`
}
