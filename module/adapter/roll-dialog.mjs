/* global console, foundry, game, ui */

import { isRollCancellation } from '../roll-cancellation.mjs'
import { descriptorAbilities, spellburnTermFromDescriptor } from '../spellburn.mjs'

/**
 * Adapter-side roll-modifier dialog.
 *
 * Companion to the legacy `RollModifierDialog` (`module/roll-modifier.js`),
 * which is wired to the Foundry `DCCRoll.createRoll` path. The adapter
 * path bypasses `DCCRoll.createRoll` and therefore never surfaces that
 * dialog, so it needs its own thin wrapper to surface the same UI when
 * an adapter-routed roll requests `showModifierDialog`.
 *
 * `promptRollModifierDialog` (session 26, open question #7) wraps
 * `game.dcc.DCCRoll.createRoll({ showModifierDialog })` so adapter
 * routes can surface the same general-purpose modifier dialog the
 * legacy `DCCRoll.createRoll` path used. Parses the resulting Foundry
 * Roll into an `actionDie` + flat `modifierTotal` pair the adapter
 * folds into its lib pass. Q7-phase2 (session 27) extended it with
 * an optional Spellburn descriptor so the wizard / naked adapter
 * spell-check routes can collect Str/Agl/Sta burn in the same dialog
 * the legacy path used (retiring the bespoke spellburn pop-up).
 */

/**
 * Open the legacy `RollModifierDialog` as an adapter-side prompt.
 *
 * Reuses `game.dcc.DCCRoll.createRoll({ showModifierDialog: true })` so
 * the dialog UI / term partials / preset buttons stay in one place
 * (`module/roll-modifier.js`). The adapter caller passes the same
 * term-descriptor array the legacy `_rollSkillCheckLegacy` and the
 * pre-adapter `DCCItem.rollSpellCheck` built (Die / Compound / Modifier /
 * CheckPenalty / Spellburn / ...), and gets back the parsed parts it
 * needs to feed the lib pass: the user-selected action die and the
 * flat sum of every non-die term.
 *
 * Attribution is intentionally flattened: the dialog reduces its term
 * list to a single Foundry `Roll` formula, so per-source attribution
 * (skill value vs ability mod vs level) is lost the moment the user
 * submits. The legacy `DCCRoll.createRoll` callers had the same
 * behaviour — anything the user could see in the dialog they could
 * edit to any value, so the post-dialog modifier-list contract was
 * always "trust the user's total."
 *
 * Q7-phase2 (session 27) added the optional `spellburn` descriptor.
 * When set, a Spellburn term is appended to the dialog so the user
 * can allocate Str/Agl/Sta burn alongside the other modifiers; the
 * returned `spellburn` object holds the chosen BURN amounts (current
 * ability − final ability). The burn formula contribution is
 * deliberately removed from `modifierTotal` so callers can forward
 * the commitment through the lib's `input.spellburn` without
 * double-counting (the lib also injects a "spellburn" modifier into
 * its computed total).
 *
 * @param {Array<Object>} terms       Term descriptors. Same shape the
 *                                    legacy callers pass to
 *                                    `DCCRoll.createRoll`.
 * @param {Object}        [options]
 * @param {Object}        [options.rollData]   Foundry roll data for
 *                                             `@`-substitutions.
 * @param {string}        [options.title]      Dialog window title.
 * @param {string}        [options.rollLabel]  Submit button label.
 * @param {boolean}       [options.offerBlindRoll]  Show the "Send results
 *                                             only to the Judge" checkbox
 *                                             (#1141). Only set it when the
 *                                             caller passes `messageMode`
 *                                             on to its chat card.
 * @param {{abilities: (string[]|undefined), level: (number|undefined)}} [options.spellburn]
 *                                             The casting actor's
 *                                             spellburn descriptor
 *                                             (`spellburnDescriptor`):
 *                                             the abilities it burns
 *                                             (Str/Agl/Sta when
 *                                             absent) and one current
 *                                             score per ability, keyed
 *                                             by ability id.
 *                                             When set, the dialog
 *                                             surfaces a Spellburn
 *                                             term and the result
 *                                             carries a `spellburn`
 *                                             field with the chosen
 *                                             burn amounts.
 *
 * @returns {Promise<{
 *   actionDie: string | null,
 *   modifierTotal: number,
 *   luckBurn: number,
 *   extraDice: Array<{sign: number, dice: string}>,
 *   formula: string,
 *   roll: Roll,
 *   spellburn: {adjustHP: boolean} | null,  plus points burned per ability id (#1187)
 *   messageMode: string | null
 * } | null>}
 *   Returns `null` if the user cancelled (closed without submitting).
 *   Otherwise returns the user's final action die (e.g. `'1d20'`,
 *   `'1d24'`), the signed flat sum of every non-die / non-spellburn
 *   term in the resulting roll (`luckBurn` is the Luck Burn share of
 *   it, so callers can show it as its own line — see
 *   `dialogModifierLines`), the underlying Foundry Roll for
 *   callers that want the raw formula, and (when `options.spellburn`
 *   was requested) the chosen burn commitment. `messageMode` is `'blind'`
 *   when the roller ticked the Judge-only checkbox, otherwise `null` (use
 *   the core roll-mode setting).
 */
export async function promptRollModifierDialog (terms, options = {}) {
  let spellburnCapture = null
  let effectiveTerms = terms

  if (options.spellburn && typeof options.spellburn === 'object') {
    const sb = options.spellburn
    const abilities = descriptorAbilities(sb)

    // Pre-burn scores stand in until the dialog submits: a cancelled or
    // untouched dialog reports "nothing burned" rather than a zeroed
    // commitment. The term itself comes from the shared spellburn helper
    // (#923) — this path captures the commitment instead of applying it,
    // because the lib's `onSpellburnApplied` event owns the write on the
    // adapter route (see `adapter/spell-events.mjs`).
    // One post-burn score per ability the class burns from (#1187).
    spellburnCapture = { abilities, scores: {}, adjustHP: false }
    for (const abilityId of abilities) {
      spellburnCapture.scores[abilityId] = Number(sb[abilityId]) || 0
    }

    const spellburnTerm = spellburnTermFromDescriptor(sb, (commitment) => {
      for (const abilityId of abilities) {
        spellburnCapture.scores[abilityId] = commitment[abilityId]
      }
      spellburnCapture.adjustHP = commitment.adjustHP
    })

    effectiveTerms = [...terms, spellburnTerm]
  }

  let roll
  try {
    roll = await game.dcc.DCCRoll.createRoll(effectiveTerms, options.rollData ?? {}, {
      showModifierDialog: true,
      title: options.title,
      rollLabel: options.rollLabel,
      offerBlindRoll: !!options.offerBlindRoll
    })
  } catch (err) {
    // A cancel is the expected way out of the dialog (issue #867). Anything
    // else is a real failure, and callers map `null` onto the cancel signal —
    // `DCCItem.castSpell` reads it as "no cast, keep the charge" — so a broken
    // dialog would otherwise be a click that silently does nothing at all.
    if (!isRollCancellation(err)) {
      console.error('[DCC adapter] promptRollModifierDialog: dialog threw', { err })
      ui.notifications?.error?.(game.i18n.localize('DCC.RollModifierDialogFailed'))
    }
    return null
  }
  if (!roll) return null

  const parsed = parseRollIntoDieAndModifier(roll)
  let modifierTotal = parsed.modifierTotal
  let spellburnResult = null

  if (spellburnCapture) {
    const sb = options.spellburn
    // Burn AMOUNTS per ability (the lib's SpellburnCommitment), plus the
    // hit point checkbox
    const burn = { adjustHP: spellburnCapture.adjustHP }
    let burnTotal = 0
    for (const abilityId of spellburnCapture.abilities) {
      const amount = Math.max(0, (Number(sb[abilityId]) || 0) - spellburnCapture.scores[abilityId])
      burn[abilityId] = amount
      burnTotal += amount
    }
    spellburnResult = burn
    // Subtract the spellburn formula contribution from `modifierTotal`.
    // The dialog wrote `+<points burned>` into the Roll's formula, but
    // callers forward the commitment through `input.spellburn` and the
    // lib injects its own "spellburn" modifier — keeping both would
    // double-count.
    modifierTotal -= burnTotal
  }

  return {
    actionDie: parsed.actionDie,
    modifierTotal,
    luckBurn: parsed.luckBurn,
    extraDice: parsed.extraDice,
    formula: roll.formula,
    roll,
    spellburn: spellburnResult,
    messageMode: roll.options?.messageMode || null
  }
}

/**
 * Walk a Foundry Roll's parsed terms array, pulling out the first Die
 * term as the action die and summing all signed numerics as the flat
 * modifier total. Operator terms drive the running sign.
 *
 * Exported for unit tests; not part of the adapter surface used by
 * `module/actor.js`.
 * @private
 */
export function parseRollIntoDieAndModifier (roll) {
  const Die = foundry?.dice?.terms?.Die
  const Numeric = foundry?.dice?.terms?.NumericTerm
  const Operator = foundry?.dice?.terms?.OperatorTerm

  const matches = (term, Cls, name) => {
    if (Cls && term instanceof Cls) return true
    if (term?.constructor?.name === name) return true
    if (term?.class === name) return true
    return false
  }

  let actionDie = null
  let modifierTotal = 0
  let luckBurn = 0
  // Dice after the action die (e.g. a skill's `+1d4`, #1153), each with
  // the sign of the operator before it
  const extraDice = []
  let sign = 1
  // The dialog flavors its flattened Luck Burn as `+N[Luck Burn …]`
  const luckBurnLabel = game.i18n?.localize?.('DCC.RollModifierLuckBurnTerm')

  for (const term of roll.terms ?? []) {
    if (matches(term, Die, 'Die')) {
      const formula = term.formula ?? `${term.number ?? 1}d${term.faces ?? 20}`
      if (!actionDie) {
        actionDie = formula
      } else {
        // `expression` drops the flavor (`1d4[Sneak]`) the formula carries
        extraDice.push({ sign, dice: term.expression ?? formula })
      }
      sign = 1
      continue
    }
    if (matches(term, Operator, 'OperatorTerm')) {
      sign = term.operator === '-' ? -1 : 1
      continue
    }
    if (matches(term, Numeric, 'NumericTerm')) {
      const value = Number(term.number)
      if (Number.isFinite(value)) {
        modifierTotal += sign * value
        const flavor = term.flavor ?? term.options?.flavor ?? ''
        if (luckBurnLabel && flavor.startsWith(luckBurnLabel)) luckBurn += sign * value
      }
      sign = 1
      continue
    }
    sign = 1
  }

  return { actionDie, modifierTotal, luckBurn, extraDice }
}

/**
 * Lib `add-dice` lines for the extra dice a dialog roll carried after
 * its action die (#1153). A subtracted die keeps its sign (`-1d4`).
 *
 * @param {{extraDice: (Array<{sign: number, dice: string}>|undefined)}} prompt
 * @param {string} label  Label for the dice lines
 * @returns {Array<Object>} lib `RollModifier` entries
 */
export function dialogDiceLines (prompt, label) {
  return (prompt.extraDice ?? []).map(entry => ({
    kind: 'add-dice',
    dice: entry.sign < 0 ? `-${entry.dice}` : entry.dice,
    origin: { category: 'other', id: 'dialog-dice', label }
  }))
}

/**
 * A pass-2 lib roller that replays an evaluated Foundry roll. The lib asks
 * for the action die first, then each `add-dice` term in formula order, so
 * handing back Foundry's dice in the same order keeps the lib total equal
 * to the Roll's (#1153).
 *
 * @param {Roll} foundryRoll  The evaluated pass-1 roll
 * @param {number} natural    The action die's natural result
 * @returns {function(): number}
 */
export function foundryDiceRoller (foundryRoll, natural) {
  let index = 0
  return () => {
    const total = index === 0 ? natural : (foundryRoll.dice?.[index]?.total ?? 0)
    index++
    return total
  }
}

/**
 * The lib modifier lines for a dialog result: the flat total as one
 * `dialog-modifier` line, with any Luck Burn split out as its own
 * `luck-burn` line so the roll card shows what the burn bought.
 *
 * @param {{modifierTotal: number, luckBurn: (number|undefined)}} prompt
 * @param {string} label  Label for the `dialog-modifier` line
 * @returns {Array<Object>} lib `RollModifier` entries
 */
export function dialogModifierLines (prompt, label) {
  const luckBurn = Number(prompt.luckBurn) || 0
  const rest = prompt.modifierTotal - luckBurn
  const lines = []
  if (rest !== 0) {
    lines.push({ kind: 'add', value: rest, origin: { category: 'other', id: 'dialog-modifier', label } })
  }
  if (luckBurn !== 0) {
    lines.push({
      kind: 'add',
      value: luckBurn,
      origin: { category: 'luck-burn', id: 'luck-burn', label: game.i18n.localize('DCC.RollModifierLuckBurnTerm') }
    })
  }
  return lines
}
