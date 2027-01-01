/* global foundry, game */

/**
 * The rules every spell-check path shares once its dice are down (#980): the
 * crit / fumble / disapproval verdict, the results-table row, the no-table
 * verdict text and the failure automation.
 *
 * Three paths render a spell check: the actor's cast terminals
 * (`adapter/chat-renderer.mjs`), skill-table checks such as Turn Unholy
 * (`actor/rolls-skill-mixin.mjs`) and the stable `game.dcc.processSpellCheck`
 * API (`spell-check-processor.mjs`). The cast terminals take their verdict
 * from the lib's `castSpell`; the other two, which have no lib cast, use
 * `classifySpellCheck` here. The success threshold is in
 * `spell-check-success.mjs`.
 */

import { disapprovalIncreasesOnFailure } from './adapter/disapproval-traits.mjs'
import { getTableRowsForTotal } from './utilities.js'
import { isSpellCheckCritical, isSpellCheckFumble, rollTriggersDisapproval } from './vendor/dcc-core-lib/index.js'

/**
 * Crit / fumble / disapproval verdict for an evaluated spell check.
 *
 * The thresholds follow the dice actually rolled: a smaller action die crits
 * on its own top face, and several dice (2d12) crit only on their maximum and
 * fumble only on their minimum. Only player characters crit.
 *
 * Any natural inside a cleric's disapproval range fails automatically, even
 * a would-be crit (core rulebook p. 30, #874). A fumble stays a fumble.
 *
 * @param {Object} check
 * @param {Actor} check.actor
 * @param {number} check.naturalRoll - Total of the spell-check dice, unmodified.
 * @param {number} [check.dieFaces=20]
 * @param {number} [check.diceCount=1]
 * @param {string} [check.castingMode] - `'cleric'` turns the disapproval rule on.
 * @param {boolean} [check.canCrit=true] - False for a die that never crits
 *   (the untrained d10, #969).
 * @returns {{crit: boolean, fumble: boolean, disapprovalFailure: boolean, disapprovalRange: number}}
 */
export function classifySpellCheck ({ actor, naturalRoll, dieFaces = 20, diceCount = 1, castingMode, canCrit = true }) {
  const disapprovalRange = parseInt(actor.system.class?.disapproval, 10) || 1
  const fumble = isSpellCheckFumble(naturalRoll, diceCount)
  const disapprovalFailure = castingMode === 'cleric' && !fumble && rollTriggersDisapproval(naturalRoll, disapprovalRange)
  const crit = canCrit && !fumble && !disapprovalFailure && actor.type === 'Player' &&
    isSpellCheckCritical(naturalRoll, dieFaces, diceCount)
  return { crit, fumble, disapprovalFailure, disapprovalRange }
}

/**
 * Draw the results-table row for a spell check.
 *
 * A fumble or disapproval failure reads row 1. A crit adds the caster level,
 * which is also pushed onto the roll so the card shows the arithmetic it used.
 * A total off either end of the table reads the end row.
 *
 * @param {Object} check
 * @param {Actor} check.actor
 * @param {Roll} check.roll - The evaluated roll; a crit mutates it.
 * @param {RollTable} check.rollTable
 * @param {boolean} [check.crit]
 * @param {boolean} [check.fumble]
 * @param {boolean} [check.disapprovalFailure]
 * @returns {TableResult[]}
 */
export function drawSpellResult ({ actor, roll, rollTable, crit = false, fumble = false, disapprovalFailure = false }) {
  if (fumble || disapprovalFailure) return getTableRowsForTotal(rollTable, 1)
  let total = roll.total
  if (crit) {
    const level = parseInt(actor?.system?.details?.level?.value, 10) || 0
    roll.terms.push(new foundry.dice.terms.OperatorTerm({ operator: '+' }))
    roll.terms.push(new foundry.dice.terms.NumericTerm({ number: level }))
    roll._formula += ` + ${level}`
    roll._total += level
    total += level
  }
  return getTableRowsForTotal(rollTable, total)
}

/**
 * Pass / fail / crit / fumble text for a spell check with no results table.
 *
 * @param {Object} verdict
 * @param {boolean} [verdict.crit]
 * @param {boolean} [verdict.fumble]
 * @param {boolean} [verdict.disapprovalFailure]
 * @param {boolean} [verdict.success] - Whether the total met the threshold.
 * @returns {string} HTML
 */
export function spellVerdictHtml ({ crit = false, fumble = false, disapprovalFailure = false, success = false }) {
  let key = 'DCC.SpellCheckFailureNoTable'
  let style = 'fumble'
  if (fumble) {
    key = 'DCC.SpellCheckFumbleNoTable'
  } else if (disapprovalFailure) {
    key = 'DCC.SpellCheckDisapprovalFailure'
  } else if (crit || success) {
    key = crit ? 'DCC.SpellCheckCritNoTable' : 'DCC.SpellCheckSuccessNoTable'
    style = 'critical'
  }
  return `<p class="emote-alert ${style}">${game.i18n.localize(key)}</p>`
}

/**
 * Apply what a spell check costs the caster, when the matching setting is on:
 * a failed wizard check loses the spell; a cleric natural inside the
 * disapproval range rolls disapproval, and a failed check widens the range.
 *
 * Item casts from the actor don't come through here: the lib's events already
 * widen the range for them (`_applySpellFailureAutomation`).
 *
 * @param {Object} check
 * @param {Actor} check.actor
 * @param {Item} [check.item] - The spell a wizard would lose.
 * @param {string} [check.castingMode]
 * @param {number} check.naturalRoll
 * @param {boolean} check.fumble
 * @param {boolean} check.success - From `spellCheckSucceeded`.
 * @param {string|null} [check.messageMode] - Chat mode for the follow-up
 *   messages, so a blind check's consequences stay blind.
 */
export async function applySpellCheckConsequences ({ actor, item, castingMode, naturalRoll, fumble, success, messageMode = null }) {
  const followUp = messageMode ? { messageMode } : {}

  if (castingMode === 'wizard') {
    if (!success && game.settings.get('dcc', 'automateWizardSpellLoss')) {
      await actor.loseSpell(item, followUp)
    }
    return
  }

  if (castingMode !== 'cleric' || !game.settings.get('dcc', 'automateClericDisapproval')) return

  const disapprovalRange = parseInt(actor.system.class?.disapproval, 10) || 1
  // A fumble on several dice totals more than 1 but counts as a natural 1
  const disapprovalRoll = fumble ? 1 : naturalRoll
  if (rollTriggersDisapproval(disapprovalRoll, disapprovalRange)) {
    await actor.rollDisapproval(disapprovalRoll, { disapprovalRange, ...followUp })
  }
  if (!success && disapprovalIncreasesOnFailure(actor)) {
    await actor.applyDisapproval(1, followUp)
  }
}
