/* global CONFIG */

import {
  bumpDie as libBumpDie,
  bumpDieCount as libBumpDieCount,
  calculateCritAdjustment as libCalculateCritAdjustment,
  calculateProportionalCritRange as libCalculateProportionalCritRange,
  countDice as libCountDice,
  getDieRank,
  getPrimaryDie as libGetPrimaryDie,
  getPrimaryDieFaces as libGetPrimaryDieFaces,
  parseDiceExpression
} from './vendor/dcc-core-lib/index.js'

/**
 * The lib reads a dice expression from its first character and wants a die
 * count ("1d8"). System values are looser: a die can be written bare ("d8")
 * and can sit behind a sign or other text ("+1d6"). Split the expression at
 * its first die so the lib sees the form it expects.
 *
 * @param {string} expression  Roll expression
 * @returns {{lead: string, dice: string, bare: boolean}}  Text before the
 *   first die, the expression from that die on ('' when there is no die), and
 *   whether the die was written without a count
 */
function splitAtFirstDie (expression) {
  const text = String(expression ?? '')
  // A die at the very start may omit its count
  if (/^d\d/.test(text)) {
    return { lead: '', dice: `1${text}`, bare: true }
  }
  const index = text.search(/\d+d\d/)
  if (index < 0) {
    return { lead: text, dice: '', bare: false }
  }
  return { lead: text.slice(0, index), dice: text.slice(index), bare: false }
}

/**
 * Prepare an expression for the lib functions that read its leading die: drop
 * leading space and a leading sign ("+1d3" is a d3), accept "D" for "d", and
 * give a bare die its count ("d8" becomes "1d8"). Foundry's own parser, which
 * these reads used to go through, allowed all three.
 * @param {string} expression  Roll expression
 * @returns {string}
 */
function leadingDie (expression) {
  return String(expression ?? '')
    .replace(/^\s*[+-]?\s*/, '')
    .replace(/^(\d*)D(?=\d)/, '$1d')
    .replace(/^d(?=\d)/, '1d')
}

/**
 * The dice chain: the system's wrapper over the lib's dice-chain functions
 * (#987). Exposed to modules as `game.dcc.DiceChain`.
 *
 * The rules live in the lib. This class adapts system values to it (see
 * `splitAtFirstDie`) and passes in `CONFIG.DCC.DICE_CHAIN`, so a module that
 * changes the chain changes every bump.
 */
class DiceChain {
  /**
   * Return the name of the primary die in an expression
   * @param {string} expression  Roll expression
   * @returns {string|null}      Primary die (e.g. d3, d8, d14), d20 when the
   *   expression has no die, null when the die cannot be read
   */
  static getPrimaryDie (expression) {
    return libGetPrimaryDie(leadingDie(expression))
  }

  /**
   * Return the number of faces on the primary die in an expression
   * @param {string} expression  Roll expression
   * @returns {number}           Faces of the primary die, 20 when there is none
   */
  static getPrimaryDieFaces (expression) {
    return libGetPrimaryDieFaces(leadingDie(expression))
  }

  /**
   * Return the rank in the dice chain of the die that leads an expression
   *
   * An expression that does not start with a die ("2+1d6"), or whose die is
   * not on the chain, ranks
   * 0. Callers compare ranks to find the largest die, so "not on the chain"
   * must never outrank a real die.
   *
   * @param {string} expression  Roll expression
   * @returns {number}           Rank of the die
   */
  static rankDiceExpression (expression) {
    const parsed = parseDiceExpression(leadingDie(expression))
    if (!parsed) {
      return 0
    }
    return Math.max(0, getDieRank(parsed.faces, CONFIG.DCC.DICE_CHAIN))
  }

  /**
   * Count the number of dice in the first die term of an expression
   * @param {string} expression  Die term formula
   * @returns {number}           Number of dice, 0 when there is no die
   */
  static countDice (expression) {
    return libCountDice(splitAtFirstDie(expression).dice)
  }

  /**
   * Bump a dice expression up or down the dice chain
   * @param {string} expression       Die term formula
   * @param {number|string} modifier  Steps up (positive) or down the chain
   * @returns {string}                New formula, or the original when the die
   *   is not on the chain or the bump would run off either end
   */
  static bumpDie (expression, modifier) {
    const { lead, dice, bare } = splitAtFirstDie(expression)
    // A bare "d8" is left as written: only a counted die is bumped
    if (!dice || bare) {
      return expression
    }
    const bumped = libBumpDie(dice, parseInt(modifier), CONFIG.DCC.DICE_CHAIN)
    return bumped === dice ? expression : `${lead}${bumped}`
  }

  /**
   * Bump a dice expression adjusting the number of dice
   * @param {string} expression       Die term formula
   * @param {number|string} modifier  The number of dice to add or remove
   * @param {number} [maxCount]       Optional maximum number of dice
   * @returns {string}                New formula, or the original when it has
   *   no die or the count would drop below one
   */
  static bumpDieCount (expression, modifier, maxCount) {
    const { lead, dice, bare } = splitAtFirstDie(expression)
    const adjustment = parseInt(modifier)
    if (!dice || bare || isNaN(adjustment)) {
      return expression
    }
    const bumped = libBumpDieCount(dice, adjustment, maxCount || undefined)
    return bumped === dice ? expression : `${lead}${bumped}`
  }

  /**
   * The change in die size between two formulae, used to adjust a crit range
   * @param {string} original  Original die term formula
   * @param {string} adjusted  Adjusted die term formula
   * @returns {number}         Adjusted faces minus original faces, 0 when
   *   either formula has no die
   */
  static calculateCritAdjustment (original, adjusted) {
    return libCalculateCritAdjustment(splitAtFirstDie(original).dice, splitAtFirstDie(adjusted).dice)
  }

  /**
   * Calculate the proportional crit range for strict critical hit rules
   * @param {number} originalCritRange  Original crit range (e.g. 20 for normal, 18 for warrior)
   * @param {number} originalDieSize    Original die size (e.g. 20)
   * @param {number} newDieSize         New die size (e.g. 24)
   * @returns {number}                  Lowest roll that crits on the new die
   */
  static calculateProportionalCritRange (originalCritRange, originalDieSize, newDieSize) {
    return libCalculateProportionalCritRange(originalCritRange, originalDieSize, newDieSize)
  }
}

export default DiceChain
