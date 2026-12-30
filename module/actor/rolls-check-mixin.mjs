/* global game, CONFIG, Roll, ChatMessage, ui */

import { abilityModifier, ensurePlus } from '../utilities.js'
import {
  calculateMoraleModifier,
  makeMoraleCheck,
  rollCheck as libRollCheck,
  rollLuckCheck as libRollLuckCheck,
  rollSavingThrow as libRollSavingThrow
} from '../vendor/dcc-core-lib/index.js'
import { actorToCharacter, foundrySaveIdToLib } from '../adapter/character-accessors.mjs'
import { normalizeLibDie } from '../adapter/attack-input.mjs'
import { renderAbilityCheck, renderAbilityCheckRollUnder, renderMoraleCheck, renderSavingThrow } from '../adapter/chat-renderer.mjs'
import { dialogDiceLines, dialogModifierLines, foundryDiceRoller, promptRollModifierDialog } from '../adapter/roll-dialog.mjs'
import { buildLuckBurnTerm } from '../luck-burn.mjs'
import { logDispatch, withRollErrorBoundary, withRollErrorBoundarySync } from '../adapter/debug.mjs'
import { planActionDie, spendPlannedActionDie, formatActionDiceChatLine } from '../action-dice-tracker.mjs'
import { rollOrNullOnCancel } from '../roll-cancellation.mjs'
import { initiativeModifier } from '../mounted.mjs'

/**
 * Rolls that carry the armor check penalty note (#951): Strength and
 * Agility checks (RAW: "climb, jump, balance, swim, move silently, and
 * other such physical activities", Table 3-3 p. 72) and, as a judge's
 * call, Reflex saves. Ability ids and save ids don't overlap, so one set
 * serves both.
 */
const CHECK_PENALTY_ROLL_IDS = new Set(['str', 'agl', 'ref'])

/**
 * Normalize the extra modifiers a caller passed on `options.modifiers`
 * (the extension pass-through for class modules, #987). Each entry is
 * `{ label, value }` for a flat bonus or penalty, or `{ label, dice }` for
 * extra dice; `dice` wins when an entry carries both. An optional `id`
 * tags the entry's line in `flags.dcc.libResult.modifiers`.
 *
 * What comes back is safe to hand the lib, whose formula parser only
 * understands `NdM` dice and whole-number modifiers — anything looser
 * would make the lib's total drift from the Foundry Roll's:
 *
 * - `dice` must be one plain die term: `1d5`, `d5`, `2d6`, `-1d4`. The
 *   count is filled in (`d5` → `1d5`) and the case lowered.
 * - `value` is truncated to a whole number; zero is dropped.
 * - A missing label falls back to the generic "Modifier".
 *
 * Anything else is dropped with a console warning naming the entry, so a
 * module author sees why their bonus did not apply.
 *
 * @param {Object} options  Roll options
 * @returns {Array<{id: string, label: string, value: (number|undefined), dice: (string|undefined)}>}
 */
export function callerModifiers (options = {}) {
  const entries = Array.isArray(options.modifiers) ? options.modifiers : []
  return entries.flatMap((entry) => {
    const base = {
      id: String(entry?.id || 'caller-modifier'),
      label: String(entry?.label || game.i18n.localize('DCC.Modifier'))
    }
    if (entry?.dice !== undefined && entry.dice !== null && entry.dice !== '') {
      const match = /^([+-]?)\s*(\d*)d(\d+)$/i.exec(String(entry.dice).trim())
      if (match) return [{ ...base, dice: `${match[1] === '-' ? '-' : ''}${match[2] || 1}d${match[3]}` }]
    } else {
      const value = Math.trunc(Number(entry?.value))
      if (Number.isFinite(value)) return value === 0 ? [] : [{ ...base, value }]
    }
    console.warn('DCC | rollAbilityCheck: ignored an options.modifiers entry that is neither a whole-number value nor a plain die such as "1d5"', entry)
    return []
  })
}

/**
 * The lib modifier lines for {@link callerModifiers}: `add` for a flat
 * value, `add-dice` for dice. The label rides on the origin so the roll
 * card's modifier breakdown names each one.
 * @param {Object} options  Roll options
 * @returns {Array<Object>} lib `RollModifier` entries
 */
function callerModifierLines (options) {
  return callerModifiers(options).map(({ id, label, value, dice }) => {
    const origin = { category: 'other', id, label }
    return dice ? { kind: 'add-dice', dice, origin } : { kind: 'add', value, origin }
  })
}

/**
 * Ability/luck/initiative/hit-dice/saving-throw dispatch mixin for
 * {@link DCCActor}.
 *
 * Phase 7 actor.js shrinkage (continued): the non-spell, non-weapon,
 * non-skill roll dispatchers — the public `rollAbilityCheck`,
 * `getInitiativeRoll`, `rollInit`, `rollHitDice`, `rollSavingThrow`
 * wrappers plus their private adapters/dialog helpers — were lifted out
 * of `module/actor.js` into this mixin. `DCCActor` composes it into its
 * `extends` chain so every method stays an instance method with
 * byte-identical behavior and `this` semantics. `this._stripDieCount`
 * (skill mixin) and `this.getActionDice` / `this.getRollData`
 * (roll-data mixin) resolve up the prototype chain — every roll mixin is
 * always co-composed on DCCActor.
 *
 * Public surface unchanged: dcc-qol / token-action-hud-dcc depend on the
 * public shapes of `rollAbilityCheck` / `getInitiativeRoll` /
 * `rollSavingThrow`. Self-contained: depends only on the check adapter/
 * lib imports above and the Foundry globals.
 *
 * @param {typeof import('foundry').Actor} Base - the class to extend.
 * @returns {typeof Base} a subclass carrying the check/init/save dispatchers.
 */
export const RollsCheckMixin = (Base) => class extends Base {
  /**
   * Roll an Ability Check.
   *
   * Single-path through the adapter (legacy fully decommissioned for
   * this dispatcher): every flavour — the simple two-pass
   * lib-backed ability-check flow, the roll-under (Luck) flow, the
   * modifier dialog, and the non-zero armor check-penalty display — is
   * handled adapter-side in `_rollAbilityCheckViaAdapter`. The former
   * `_rollAbilityCheckLegacy` body was deleted at Phase 7 session 25.
   *
   * Signature and emitted chat-message flags are preserved — dcc-qol
   * and token-action-hud-dcc depend on the public shape of this
   * method.
   *
   * @param {String} abilityId  The ability ID (e.g. "str")
   * @param {Object} options    Options which configure how ability checks are rolled
   * @param {Array<{label: string, value: number, id: (string|undefined)}|{label: string, dice: string, id: (string|undefined)}>} [options.modifiers]
   *   Extra modifiers for this one roll, on top of the ability modifier: a
   *   whole-number `value`, or one plain `dice` term such as `'1d5'` or
   *   `'-1d4'` (see {@link callerModifiers} for what is accepted). Each is
   *   added to the roll and named in the card's modifier breakdown. With
   *   the modifier dialog open each is its own editable row instead, and
   *   the card then shows what the user submitted: flat values folded into
   *   the dialog's one modifier line, dice under the roll's title. (A
   *   subtracted die has no row; it is applied as given.) Ignored
   *   by roll-under checks, which take no modifiers. This is how a class
   *   module adds a conditional bonus without touching actor data or
   *   `CONFIG.DCC`.
   */
  async rollAbilityCheck (abilityId, options = {}) {
    return withRollErrorBoundary('rollAbilityCheck', game.i18n.localize('DCC.Check'), () => {
      // Roll-under (Luck checks): a naked d20 vs the Luck score, no
      // modifiers and no check-penalty display. Routes through the lib's
      // dedicated `rollLuckCheck` rather than the standard ability-check
      // two-pass flow. Truthy check — the sheet's fillRollOptions uses
      // bitwise XOR, which returns 0 or 1, not true/false.
      if (options.rollUnder) {
        return this._rollLuckCheckViaAdapter(abilityId, options)
      }

      return this._rollAbilityCheckViaAdapter(abilityId, options)
    })
  }

  /**
   * Adapter path for ability checks. Two-pass sync flow:
   * pass 1 asks the lib for the formula (no evaluation), Foundry
   * rolls it, pass 2 classifies against the same natural for crit
   * / fumble and emits the chat message via the renderer.
   * @private
   */
  async _rollAbilityCheckViaAdapter (abilityId, options) {
    logDispatch('rollAbilityCheck', 'adapter', { abilityId })
    const abilityLabel = game.i18n.localize(CONFIG.DCC.abilities[abilityId])

    const character = actorToCharacter(this)

    // Roll-modifier dialog (legacy-decom step 2): mirror the skill-check
    // adapter dialog. Build the legacy ability-check term list, surface
    // the unified modifier dialog adapter-side, then route the user's
    // flattened die + total through the lib via `rollCheck`.
    if (options.showModifierDialog) {
      return this._rollAbilityCheckWithDialog(abilityId, options, abilityLabel, character)
    }

    // Multiple action dice (Phase 3) — plan the next eligible slot for this
    // check (off-path `null` ⇒ no plan). A planned *extra* die (slot index
    // > 0) wins over the sheet die; a wizard's spells-only die is ineligible
    // for a check. Otherwise the roll uses the actor's action die, like the
    // skill and spell paths do: a Dice Chain effect on
    // `system.attributes.actionDice.value` applies to ability checks too
    // (docs/user-guide/Active-Effects.md, #1048). The lib's ability-check
    // default is a hard d20, so the die has to be passed explicitly.
    const actionDicePlan = planActionDie(this, 'check')
    const overrideDie = (actionDicePlan?.choice && actionDicePlan.choice.index > 0)
      ? actionDicePlan.choice.slot.die
      : null
    const die = overrideDie || normalizeLibDie(this.system.attributes.actionDice?.value || '1d20')
    const modifiers = callerModifierLines(options)
    const runCheck = (mode, roller) =>
      libRollCheck({ ability: abilityId, die }, character, { mode, roller, luckBurn: options.luckBurn, modifiers })

    // Pass 1: ask the lib for the formula it wants rolled (no evaluation).
    const plan = runCheck('formula')

    // Foundry rolls the FULL formula so the Roll object has the correct
    // display-total (dice + modifiers), not just the naked dice total.
    // Keep the Roll reference; .evaluate() returns `this` in real Foundry
    // but returns a plain object in some test mocks.
    const foundryRoll = new Roll(plan.formula)
    await foundryRoll.evaluate()

    // Extract the natural die value from the Foundry Roll so the lib's
    // second pass classifies against the same dice outcome we'll display.
    const primaryDie = foundryRoll.dice?.[0]
    const natural = primaryDie?.total ?? foundryRoll.total

    // Pass 2: lib classifies the rolled result (crit / fumble / resources /
    // applied flags on modifiers). The sync roller returns the pre-rolled
    // natural so the lib doesn't re-roll.
    // Caller-supplied extra dice (`options.modifiers`) are replayed from the
    // same Roll, in formula order, so the lib total matches the Roll's.
    const result = runCheck('evaluate', foundryDiceRoller(foundryRoll, natural))

    // Spend the planned die (the tracker pip flips on the flag update) and
    // build the "Action N of M" chat line. Null plan ⇒ off-path, no line.
    const actionDiceChatLine = formatActionDiceChatLine(await spendPlannedActionDie(actionDicePlan))

    // Non-zero armor check penalty (str/agl). The penalty is NOT applied
    // to the result — the lib roll is clean — so the renderer shows the
    // would-be total as a "With check penalty (−X): Y" note (#951).
    const checkPenalty = this._buildCheckPenaltyNote(abilityId, foundryRoll.total)

    return renderAbilityCheck({
      actor: this,
      abilityId,
      abilityLabel,
      result,
      foundryRoll,
      checkPenalty,
      actionDiceChatLine,
      options
    })
  }

  /**
   * Build the armor check penalty note data for a Str/Agl ability check
   * or a Reflex save (#951).
   *
   * The penalty is informational rather than applied: the rules limit it
   * to physical activities (climb, jump, balance, swim, move silently),
   * so the judge decides per roll whether it bites. The renderer shows
   * the would-be total as "With check penalty (−X): Y".
   *
   * The value comes from `attributes.ac.checkPenalty` whether it was
   * computed from equipped armor (`config.computeCheckPenalty`) or
   * entered by hand. That flag only controls how the value is derived,
   * matching skill and spell checks, which read the field directly.
   *
   * Returns null (no note) for a roll id outside str/agl/ref, a zero
   * penalty, or when the user already toggled the penalty into the
   * roll on the modifier dialog.
   *
   * @param {string} rollId      Ability id ('str', 'agl') or save id
   *                             ('ref').
   * @param {number} mainTotal   The clean rolled total.
   * @param {Object} [opts]
   * @param {boolean} [opts.alreadyApplied]  The penalty is already in
   *                             the roll (dialog path).
   * @returns {{penalty: number, total: number}|null}
   * @private
   */
  _buildCheckPenaltyNote (rollId, mainTotal, { alreadyApplied = false } = {}) {
    if (alreadyApplied) return null
    if (!CHECK_PENALTY_ROLL_IDS.has(rollId)) return null
    const penalty = this._getCheckPenalty()
    if (!penalty) return null
    return { penalty, total: mainTotal + penalty }
  }

  /**
   * The actor's armor check penalty as an integer (0 when unset).
   * @returns {number}
   * @private
   */
  _getCheckPenalty () {
    return parseInt(this.system.attributes?.ac?.checkPenalty || 0) || 0
  }

  /**
   * The modifier-dialog CheckPenalty term (off by default) for a roll
   * that carries the check penalty note, or null for any other roll or
   * an actor with no check penalty (a zero toggle is an empty column).
   *
   * The dialog reports each term's submitted value through `callback`,
   * so `state.applied` says whether the penalty went into the roll. A
   * substring match on the submitted formula can't tell: a Reflex save
   * of -1 with a -1 penalty gives `1d20-1` either way.
   *
   * @param {string} rollId  Ability id or save id.
   * @returns {{term: Object, state: {applied: boolean}}|null}
   * @private
   */
  _checkPenaltyDialogTerm (rollId) {
    if (!CHECK_PENALTY_ROLL_IDS.has(rollId)) return null
    const penalty = this._getCheckPenalty()
    if (!penalty) return null
    const state = { applied: false }
    const term = {
      type: 'CheckPenalty',
      formula: ensurePlus(penalty),
      apply: false,
      hint: 'DCC.RollModifierCheckPenaltyHint',
      // Unticked, the field is empty and `_constructRoll` submits '0'; the
      // penalty itself, or a hand-edited expression like '-(2)', is in the roll.
      callback: formula => { state.applied = !/^[+-]?0$/.test(String(formula).trim()) }
    }
    return { term, state }
  }

  /**
   * Roll-modifier-dialog branch of the ability-check adapter path
   * (legacy-decom step 2). The dialog term list mirrors the former
   * legacy ability-check builder (action die + ability modifier, plus a
   * check-penalty toggle for str/agl from `_checkPenaltyDialogTerm`). If
   * the user toggles the penalty on it folds into `modifierTotal` and
   * applies to the roll; if left off, the labeled check-penalty note is
   * shown (matching the non-dialog path). The term's callback reports
   * which, via `state.applied`.
   *
   * On submit, the user's chosen die overrides the lib definition and
   * the per-source modifier list collapses to a single flat total — the
   * dialog flattens every non-die term on submit, losing per-source
   * attribution, so (like the skill-check dialog) we route through
   * `rollCheck` with a bare definition + one `dialog-modifier` line
   * rather than the `rollAbilityCheck` wrapper (which would auto-add the
   * ability mod the dialog total already includes).
   * @private
   */
  async _rollAbilityCheckWithDialog (abilityId, options, abilityLabel, character) {
    const ability = this.system.abilities[abilityId]
    // Use the prepared mod (derived from value + otherMod, #801) rather than
    // re-deriving from the raw base value, which would drop effect-driven
    // otherMod contributions from the dialog's ability-modifier term.
    const abilityMod = parseInt(ability.mod ?? abilityModifier(ability.value)) || 0
    const flavor = `${abilityLabel} ${game.i18n.localize('DCC.Check')}`

    // Multiple action dice (Phase 3) — default the dialog's action die to the
    // next eligible extra slot (index > 0) and spend it after a non-cancelled
    // roll. Off-path (`null`) keeps the actor's first die exactly as today;
    // the user can still change the die in the dialog (their choice wins).
    const actionDicePlan = planActionDie(this, 'check')
    let die = this.system.attributes.actionDice.value || '1d20'
    if (actionDicePlan?.choice && actionDicePlan.choice.index > 0) {
      die = `1${actionDicePlan.choice.slot.die}`
    }

    const terms = [
      {
        type: 'Die',
        label: game.i18n.localize('DCC.ActionDie'),
        formula: die,
        // Soft filter (Phase 4): a spells-only die can't take an ability check.
        presets: this.getActionDice({ includeUntrained: true, forAction: 'check' })
      },
      {
        type: 'Modifier',
        label: abilityLabel,
        formula: ensurePlus(abilityMod)
      }
    ]
    // Caller-supplied modifiers (`options.modifiers`) get a row each, so the
    // user sees them and can change them before rolling.
    // A subtracted die is the exception: the dialog rewrites a row that
    // starts as `-1d4` into `(1d4*-1)`, which then never reaches the roll.
    // Those skip the dialog and go straight to the lib below.
    const isSubtractedDie = ({ dice }) => !!dice?.startsWith('-')
    for (const { label, value, dice } of callerModifiers(options)) {
      if (isSubtractedDie({ dice })) continue
      terms.push({ type: 'Modifier', label, formula: ensurePlus(dice ?? value) })
    }
    const checkPenaltyTerm = this._checkPenaltyDialogTerm(abilityId)
    if (checkPenaltyTerm) terms.push(checkPenaltyTerm.term)
    const luckBurnTerm = buildLuckBurnTerm(this, { source: flavor })
    if (luckBurnTerm) terms.push(luckBurnTerm)

    const prompt = await promptRollModifierDialog(terms, {
      rollData: this.getRollData(),
      title: options.title || flavor,
      rollLabel: game.i18n.localize('DCC.RollModifierRoll'),
      offerBlindRoll: true
    })
    if (prompt === null) return
    // Judge-only checkbox (#1141): the renderer reads `options.messageMode`
    if (prompt.messageMode) options = { ...options, messageMode: prompt.messageMode }

    const libDie = (prompt.actionDie && this._stripDieCount(prompt.actionDie)) ||
      this._stripDieCount(die) || 'd20'

    const definition = {
      id: `ability-${abilityId}`,
      name: abilityLabel,
      type: 'check',
      roll: { die: libDie }
    }

    // Extra dice typed into the dialog (`+1d4`, `-1d4`) roll as lib
    // `add-dice` lines (#1153)
    const modifiers = [
      ...dialogDiceLines(prompt, options.title || flavor),
      ...dialogModifierLines(prompt, options.title || flavor),
      ...callerModifierLines(options).filter(isSubtractedDie)
    ]

    logDispatch('rollAbilityCheck', 'adapter', {
      abilityId,
      dialog: true,
      actionDie: prompt.actionDie,
      modifierTotal: prompt.modifierTotal
    })

    // Pass 1: lib builds the formula (no evaluation).
    const plan = libRollCheck(definition, character, { mode: 'formula', modifiers })
    const foundryRoll = new Roll(plan.formula)
    await foundryRoll.evaluate()
    const natural = foundryRoll.dice?.[0]?.total ?? foundryRoll.total

    // Pass 2: lib classifies against the rolled natural, replaying any
    // extra dice so the lib total matches the Roll's.
    const result = libRollCheck(definition, character, {
      mode: 'evaluate',
      roller: foundryDiceRoller(foundryRoll, natural),
      modifiers
    })

    // Non-zero check-penalty note. If the user toggled the CheckPenalty
    // term on, the penalty is already in the dialog roll (and thus in the
    // lib total), so no note is shown.
    const checkPenalty = this._buildCheckPenaltyNote(abilityId, foundryRoll.total, {
      alreadyApplied: checkPenaltyTerm?.state.applied
    })

    // Spend the planned die (reached only after a non-cancelled dialog) and
    // build the "Action N of M" line. Null plan ⇒ off-path, no line.
    const actionDiceChatLine = formatActionDiceChatLine(await spendPlannedActionDie(actionDicePlan))

    return renderAbilityCheck({
      actor: this,
      abilityId,
      abilityLabel,
      result,
      foundryRoll,
      checkPenalty,
      actionDiceChatLine,
      options
    })
  }

  /**
   * Adapter path for roll-under ability checks (Luck checks). DCC luck
   * checks use roll-under mechanics — roll 1d20, succeed if the result
   * is ≤ the Luck score, no modifiers — so this routes through the lib's
   * dedicated `rollLuckCheck` rather than the standard ability-check
   * two-pass flow. Foundry owns the d20 (so chat shows the real dice);
   * the lib classifies success against the same natural.
   *
   * Roll-under is Luck-only in practice — the only triggers (`#rollAbilityCheck`,
   * the `luck-roll-under` template class, the roll-under macro) all gate
   * on `lck`. The lib's `getLuck` reads the character's `current` Luck,
   * which `actorToCharacter` populates from the EFFECTIVE score (base
   * value + Active Effect `otherMod`, #801) — so a transient Luck effect
   * intentionally shifts the roll-under success boundary, while luck
   * *spending* (luck die, spellburn-style burns) still consumes the raw
   * base score.
   * @private
   */
  async _rollLuckCheckViaAdapter (abilityId, options) {
    logDispatch('rollAbilityCheck', 'adapter', { abilityId, rollUnder: true })
    const abilityLabel = game.i18n.localize(CONFIG.DCC.abilities[abilityId])
    const character = actorToCharacter(this)

    // Multiple action dice (Phase 3): a Luck check is an action, so plan + spend
    // a die. Consistent with every other check path, the spent slot's die is the
    // one rolled — so a second-action Luck check rolls the smaller action die
    // (e.g. 1d16) and the chat line names the die actually rolled. Roll-under
    // succeeds on a roll ≤ the Luck score, so a *smaller* die happens to improve
    // the odds; that asymmetry is just a consequence of differently-sized action
    // dice (RAW doesn't special-case it), not a bug. Off-path (`null`) ⇒ naked
    // 1d20, no spend, no line — byte-identical to before.
    const actionDicePlan = planActionDie(this, 'check')
    const rollUnderDie = (actionDicePlan?.choice && actionDicePlan.choice.index > 0)
      ? `1${actionDicePlan.choice.slot.die}`
      : '1d20'

    // Roll-under is a naked die — no modifiers, so no formula pass is
    // needed. Foundry evaluates the die so chat shows the real result.
    const foundryRoll = new Roll(rollUnderDie)
    await foundryRoll.evaluate()
    const primaryDie = foundryRoll.dice?.[0]
    const natural = primaryDie?.total ?? foundryRoll.total

    // Lib classifies success (roll ≤ Luck score) against the same natural.
    const result = libRollLuckCheck(character, {
      roller: () => natural,
      label: abilityLabel
    })

    const actionDiceChatLine = formatActionDiceChatLine(await spendPlannedActionDie(actionDicePlan))

    return renderAbilityCheckRollUnder({
      actor: this,
      abilityId,
      abilityLabel,
      result,
      foundryRoll,
      actionDiceChatLine
    })
  }

  // noinspection JSUnusedGlobalSymbols
  /**
   * Generate Initiative Roll formula. Invoked by Foundry's core init
   * flow via `DCCCombatant.getInitiativeRoll`, and by `rollInit` when
   * a modifier dialog is requested.
   *
   * Phase 1 adapter dispatcher. The default (no-dialog) path flows
   * through the lib via `rollCheck(mode: 'formula')` — the lib builds
   * the formula string, Foundry evaluates it. Init has no gameplay
   * crit/fumble semantics, so there's no pass-2 classification; the
   * chat message is emitted by Foundry's core `Combat#rollInitiative`
   * (with the `core.initiativeRoll` flag that `emoteInitiativeRoll`
   * gates on). The dialog path routes through
   * `_getInitiativeRollWithDialogViaAdapter`, which surfaces the unified
   * modifier dialog adapter-side and hands back the user's dialog-built
   * Roll (legacy-decom step 2).
   *
   * Return shape is unchanged: a Foundry `Roll` the combat tracker
   * evaluates.
   */
  getInitiativeRoll (formula, options = {}) {
    // SYNC boundary — `getInitiativeRoll` must stay synchronous because
    // `DCCCombatant.getInitiativeRoll` overrides Foundry core's sync
    // `Combatant.getInitiativeRoll` contract (combat tracker expects a
    // `Roll`, not a Promise). The whole init path is sync by design.
    return withRollErrorBoundarySync('getInitiativeRoll', game.i18n.localize('DCC.Initiative'), () => {
      // Handle coming back from a modifier dialog with a pre-built Roll.
      if (formula instanceof Roll) {
        return formula
      }

      // Honor an explicit formula string (Foundry core's
      // `Combat#rollInitiative({ formula })` override contract), building a
      // fresh Roll per combatant. The party sheet uses this to roll the best
      // member's initiative formula on the party actor (#789).
      if (typeof formula === 'string' && formula) {
        return new Roll(formula, this.getRollData())
      }

      // Roll-modifier dialog (legacy-decom step 2). The dialog is async
      // and is only ever reached via `rollInit`, which awaits the
      // returned promise — so the dialog branch returns a Promise<Roll>
      // through this sync boundary (matching the pre-step-2 legacy path,
      // which also returned a promise here). The combat-tracker path (no
      // dialog) stays synchronous so `DCCCombatant.getInitiativeRoll` can
      // hand back a `Roll` directly. Truthy check — the sheet's
      // fillRollOptions uses bitwise XOR, which returns 0 or 1.
      if (options.showModifierDialog) {
        return this._getInitiativeRollWithDialogViaAdapter(options)
      }

      return this._getInitiativeRollViaAdapter()
    })
  }

  /**
   * Adapter path for initiative. Builds a lib `SkillDefinition` with
   * no ability (init.value already bakes in agl mod + otherMod + class
   * level from `computeInitiative`), emits init.value as a single
   * aggregate `add` modifier, and asks the lib for the formula string.
   * Weapon-die overrides (two-handed / custom init die) are applied
   * Foundry-side because the `[Two-Handed]` / `[Weapon]` die label is
   * a Foundry display idiom the lib doesn't model.
   *
   * Takes no options: the modifier-dialog bridge lives entirely in the
   * sibling `_getInitiativeRollWithDialogViaAdapter`, which the caller
   * routes to on `options.showModifierDialog`. This no-dialog path reads
   * only actor + equipped-weapon state, so there's nothing for an
   * `options` argument to influence.
   * @private
   */
  _getInitiativeRollViaAdapter () {
    let dieFormula = this.system.attributes.init.die || '1d20'
    let weaponLabel = null

    // Single pass over items: gather the first equipped two-handed weapon and
    // the first equipped custom-init-die weapon together (was two separate
    // `items.find` scans). Apply order is preserved — a custom-init-die weapon
    // still overrides a two-handed one.
    let twoHandedWeapon = null
    let customInitDieWeapon = null
    for (const t of this.items) {
      if (!t.system.equipped) continue
      if (!twoHandedWeapon && t.system.twoHanded) twoHandedWeapon = t
      if (!customInitDieWeapon && (t.system.config?.initiativeDieOverride || '')) customInitDieWeapon = t
    }
    if (twoHandedWeapon) {
      dieFormula = twoHandedWeapon.system.initiativeDie
      weaponLabel = game.i18n.localize('DCC.WeaponPropertiesTwoHanded')
    }
    if (customInitDieWeapon) {
      dieFormula = customInitDieWeapon.system.initiativeDie
      weaponLabel = game.i18n.localize('DCC.Weapon')
    }

    logDispatch('rollInit', 'adapter', { die: dieFormula })

    const libDie = this._stripDieCount(dieFormula) || 'd20'
    const initValue = initiativeModifier(this)

    const definition = {
      id: 'initiative',
      name: game.i18n.localize('DCC.Initiative'),
      type: 'check',
      roll: {
        die: libDie,
        levelModifier: 'none'
      }
    }

    const modifiers = initValue !== 0
      ? [{
          kind: 'add',
          value: initValue,
          origin: {
            category: 'other',
            id: 'initiative-total',
            label: game.i18n.localize('DCC.Initiative')
          }
        }]
      : []

    const character = actorToCharacter(this)
    const plan = libRollCheck(definition, character, {
      mode: 'formula',
      modifiers
    })

    // Re-inject the Foundry `[Two-Handed]` / `[Weapon]` die label so the
    // Roll Breakdown surfaces where the die came from.
    const finalFormula = weaponLabel
      ? plan.formula.replace(/^(1d\d+)/i, `$1[${weaponLabel}]`)
      : plan.formula

    // Re-append any additive init-die tail (e.g. MCC's Mutant Horror folds
    // its die into init.die as `1d20+1d3`, up to `1d20+1d7+7` at higher
    // levels). The lib models initiative as a single die + flat modifiers,
    // so an *additive die* is a Foundry-side idiom it can't represent — we
    // re-append it the same way as the weapon-die label above. Computed
    // from the actor's own `init.die` (not the possibly weapon-overridden
    // `dieFormula`) and suppressed when a weapon override is in effect: an
    // equipped two-handed / `initiativeDieOverride` weapon replaces the
    // init die entirely (matches `main` + the legacy dialog path).
    const additiveInitTerms = weaponLabel
      ? ''
      : this._initDieAdditiveTerms(this.system.attributes.init.die || '')
    const rolledFormula = additiveInitTerms
      ? `${finalFormula} ${additiveInitTerms}`
      : finalFormula

    return new Roll(rolledFormula, this.getRollData())
  }

  /**
   * Roll-modifier-dialog branch of the initiative adapter path
   * (legacy-decom step 2). Builds a structured term list (init die —
   * including any additive tail folded into `init.die`, plus weapon-die
   * overrides — and the flat initiative modifier) and surfaces the
   * unified modifier dialog adapter-side via `promptRollModifierDialog`.
   *
   * Unlike the ability / save dialogs, initiative does NOT round-trip
   * through the lib: init has no crit/fumble semantics and Foundry's
   * `Combat#rollInitiative` posts the chat (with the
   * `flags.core.initiativeRoll` the emote handler gates on), so we hand
   * back the user's dialog-built `Roll` for Foundry to evaluate. Async;
   * only reached via `rollInit`, which awaits the returned promise.
   * @private
   */
  async _getInitiativeRollWithDialogViaAdapter (options = {}) {
    let die = this.system.attributes.init.die || '1d20'
    const init = ensurePlus(initiativeModifier(this))
    options.title = game.i18n.localize('DCC.RollModifierTitleInitiative')

    // Single pass over items (see `_getInitiativeRollViaAdapter`): first
    // equipped two-handed + first equipped custom-init-die weapon, custom
    // overrides two-handed.
    let twoHandedWeapon = null
    let customInitDieWeapon = null
    for (const t of this.items) {
      if (!t.system.equipped) continue
      if (!twoHandedWeapon && t.system.twoHanded) twoHandedWeapon = t
      if (!customInitDieWeapon && (t.system.config?.initiativeDieOverride || '')) customInitDieWeapon = t
    }
    if (twoHandedWeapon) {
      die = `${twoHandedWeapon.system.initiativeDie}[${game.i18n.localize('DCC.WeaponPropertiesTwoHanded')}]`
    }
    if (customInitDieWeapon) {
      die = `${customInitDieWeapon.system.initiativeDie}[${game.i18n.localize('DCC.Weapon')}]`
    }

    logDispatch('rollInit', 'adapter', { die, dialog: true })

    const terms = [
      {
        type: 'Die',
        formula: die
      },
      {
        type: 'Modifier',
        label: game.i18n.localize('DCC.Initiative'),
        formula: init
      }
    ]

    const prompt = await promptRollModifierDialog(terms, {
      rollData: this.getRollData(),
      title: options.title,
      rollLabel: game.i18n.localize('DCC.RollModifierRoll')
    })
    if (prompt === null) return null

    return prompt.roll
  }

  /**
   * The additive tail of an initiative die formula — everything after the
   * leading die. e.g. '1d20+1d3' -> '+1d3', '1d20+1d7+7' -> '+1d7+7',
   * '1d20' -> ''. The lib models initiative as a single die + flat
   * modifiers, so an *additive* die (MCC's Mutant Horror folds one into
   * `init.die`; see mcc-core-book §9.2a) is a Foundry-side idiom the lib
   * can't represent — `_getInitiativeRollViaAdapter` re-appends it the same
   * way the weapon-die label is re-injected.
   * @param {string} formula
   * @returns {string}
   * @private
   */
  _initDieAdditiveTerms (formula) {
    const m = /^\s*\d*d\d+(.*)$/i.exec(String(formula ?? '').trim())
    return m ? m[1].trim() : ''
  }

  /**
   * Optionally show modifier dialog, then pass off to Foundry's actor rollInitiative
   * @param event
   * @param options
   * @param token
   * @returns {Promise<void>}
   */
  async rollInit (event, options, token) {
    if (token?.combatant?.initiative || this.inCombat) {
      ui.notifications.warn(game.i18n.localize('DCC.AlreadyHasInitiative'))
      return
    }

    let formula = null
    if (options?.showModifierDialog) {
      formula = await this.getInitiativeRoll(formula, { showModifierDialog: true })
    }

    const initOptions = {
      createCombatants: true,
      initiativeOptions: {
        formula
      }
    }

    if (token) {
      token.actor.rollInitiative(initOptions)
    } else {
      await this.rollInitiative(initOptions)
    }
  }

  // noinspection JSUnusedGlobalSymbols
  /**
   * Roll Hit Dice
   * Used by the core Foundry methods
   */
  async rollHitDice (options = {}) {
    let die = this.system.attributes.hitDice.value || '1d4'
    options.title = game.i18n.localize('DCC.RollModifierHitDice')

    // Handle fractional HD
    let fraction = ''
    if (die.startsWith('1⁄2') || die.startsWith('½')) {
      die = die.replace('1/2', '1').replace('½', '1')
      fraction = `ceil(${die}/2)`
    }
    if (die.startsWith('1⁄4') || die.startsWith('¼')) {
      die = die.replace('1/4', '1').replace('¼', '1')
      fraction = `ceil(${die}/4)`
    }

    // Collate terms for the roll
    const terms = [
      {
        type: 'Compound',
        formula: fraction || die
      }
    ]

    // Players have a stamina modifier they can add
    if (this.type === 'Player') {
      const staminaMod = ensurePlus(this.system.abilities.sta.mod) || '+0'
      terms.push({
        type: 'Modifier',
        label: game.i18n.localize('DCC.AbilitySta'),
        formula: staminaMod
      })
    }

    const roll = await rollOrNullOnCancel(game.dcc.DCCRoll.createRoll(terms, this.getRollData(), options))
    if (!roll) return // Dialog cancelled — leave hit points untouched

    if (this.type !== 'Player') {
      await roll.evaluate()

      await this.update({
        'system.attributes.hp.max': Number(roll.total),
        'system.attributes.hp.value': Number(roll.total)
      })
    }

    // Convert the roll to a chat message
    roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flavor: game.i18n.localize('DCC.HitDice'),
      flags: {
        'dcc.RollType': 'HitDice'
      }
    })
  }

  /**
   * Roll a Saving Throw.
   *
   * Single-path through the adapter (legacy fully decommissioned): both
   * the simple (no-dialog) path and the modifier-dialog path flow
   * through `_rollSavingThrowViaAdapter` via character-accessors →
   * two-pass formula/evaluate → chat-renderer. The former
   * `_rollSavingThrowLegacy` body was deleted at Phase 7 session 25.
   *
   * Signature and emitted chat-message flags are preserved — downstream
   * modules depend on the public shape of this method.
   *
   * @param {String} saveId       The save ID (e.g. "ref"/"frt"/"wil")
   * @param {Object} options      Roll options
   */
  async rollSavingThrow (saveId, options = {}) {
    return withRollErrorBoundary('rollSavingThrow', game.i18n.localize('DCC.Save'), () => {
      // Single-path through the adapter (legacy-decom step 2). The
      // modifier dialog is handled inside `_rollSavingThrowViaAdapter`;
      // DCC saves never use roll-under (only Luck *ability* checks do),
      // so there is no remaining option flag that needs the legacy body.
      return this._rollSavingThrowViaAdapter(saveId, options)
    })
  }

  /**
   * Adapter path for saving throws. Two-pass sync flow:
   * Pass 1 asks the lib for the formula, Foundry evaluates the full
   * formula so its Roll.total includes modifiers, Pass 2 classifies
   * against the same natural for crit/fumble/resources.
   * @private
   */
  async _rollSavingThrowViaAdapter (saveId, options) {
    logDispatch('rollSavingThrow', 'adapter', { saveId })
    const saveLabel = game.i18n.localize(CONFIG.DCC.saves[saveId])
    const character = actorToCharacter(this)

    // Roll-modifier dialog (legacy-decom step 2): mirror the ability /
    // skill adapter dialogs — build the legacy save term list, surface
    // the unified modifier dialog adapter-side, then route the user's
    // flattened die + total through the lib via `rollCheck`.
    if (options.showModifierDialog) {
      return this._rollSavingThrowWithDialog(saveId, options, saveLabel, character)
    }

    const libSaveId = foundrySaveIdToLib(saveId)

    // Pass 1: ask the lib for the formula (no evaluation).
    const plan = libRollSavingThrow(libSaveId, character, {
      mode: 'formula'
    })

    const foundryRoll = new Roll(plan.formula)
    await foundryRoll.evaluate()

    const primaryDie = foundryRoll.dice?.[0]
    const natural = primaryDie?.total ?? foundryRoll.total

    // Pass 2: lib classifies the rolled result.
    const result = libRollSavingThrow(libSaveId, character, {
      mode: 'evaluate',
      roller: () => natural
    })

    // Reflex saves show the armor check penalty note like Str/Agl checks
    // (#951). Not RAW, which limits the penalty to checks, so it is
    // shown, never applied: the judge decides.
    const checkPenalty = this._buildCheckPenaltyNote(saveId, foundryRoll.total)

    await renderSavingThrow({
      actor: this,
      saveId,
      saveLabel,
      result,
      foundryRoll,
      checkPenalty,
      options
    })

    // Legacy rollSavingThrow returned the evaluated Roll; preserve
    // that contract for downstream macros / tests.
    return foundryRoll
  }

  /**
   * Roll-modifier-dialog branch of the saving-throw adapter path
   * (legacy-decom step 2). The dialog term list mirrors the former
   * legacy saving-throw builder (fixed 1d20 + save modifier). On
   * submit, the per-source modifier list collapses to a single flat
   * total (the dialog flattens attribution), so — like the ability /
   * skill dialogs — we route through `rollCheck` with a bare definition
   * + one `dialog-modifier` line rather than the `rollSavingThrow`
   * wrapper (which would auto-add the save value the dialog total
   * already includes). The DC success/failure suffix is preserved by
   * forwarding `options` to `renderSavingThrow`.
   * @private
   */
  async _rollSavingThrowWithDialog (saveId, options, saveLabel, character) {
    const save = this.system.saves[saveId]
    const flavor = `${saveLabel} ${game.i18n.localize('DCC.Save')}`

    const terms = [
      {
        type: 'Die',
        formula: '1d20'
      },
      {
        type: 'Modifier',
        label: saveLabel,
        // A blank NPC save is null; a bare '+' here turns into +NaN when the
        // dialog's bonus buttons are clicked
        formula: ensurePlus(save.value ?? 0)
      }
    ]
    const checkPenaltyTerm = this._checkPenaltyDialogTerm(saveId)
    if (checkPenaltyTerm) terms.push(checkPenaltyTerm.term)
    const luckBurnTerm = buildLuckBurnTerm(this, { source: flavor })
    if (luckBurnTerm) terms.push(luckBurnTerm)

    const prompt = await promptRollModifierDialog(terms, {
      rollData: this.getRollData(),
      title: options.title || flavor,
      rollLabel: game.i18n.localize('DCC.RollModifierRoll'),
      offerBlindRoll: true
    })
    if (prompt === null) return
    // Judge-only checkbox (#1141): the renderer reads `options.messageMode`
    if (prompt.messageMode) options = { ...options, messageMode: prompt.messageMode }

    const libDie = (prompt.actionDie && this._stripDieCount(prompt.actionDie)) || 'd20'

    const definition = {
      id: `save-${saveId}`,
      name: saveLabel,
      type: 'check',
      roll: { die: libDie }
    }

    // Extra dice typed into the dialog (`+1d4`, `-1d4`) roll as lib
    // `add-dice` lines (#1153)
    const modifiers = [
      ...dialogDiceLines(prompt, options.title || flavor),
      ...dialogModifierLines(prompt, options.title || flavor)
    ]

    logDispatch('rollSavingThrow', 'adapter', {
      saveId,
      dialog: true,
      actionDie: prompt.actionDie,
      modifierTotal: prompt.modifierTotal
    })

    // Pass 1: lib builds the formula (no evaluation).
    const plan = libRollCheck(definition, character, { mode: 'formula', modifiers })
    const foundryRoll = new Roll(plan.formula)
    await foundryRoll.evaluate()
    const natural = foundryRoll.dice?.[0]?.total ?? foundryRoll.total

    // Pass 2: lib classifies against the rolled natural, replaying any
    // extra dice so the lib total matches the Roll's.
    const result = libRollCheck(definition, character, {
      mode: 'evaluate',
      roller: foundryDiceRoller(foundryRoll, natural),
      modifiers
    })

    const checkPenalty = this._buildCheckPenaltyNote(saveId, foundryRoll.total, {
      alreadyApplied: checkPenaltyTerm?.state.applied
    })

    await renderSavingThrow({
      actor: this,
      saveId,
      saveLabel,
      result,
      foundryRoll,
      checkPenalty,
      options
    })

    return foundryRoll
  }

  /**
   * Roll a morale check (#972): 1d20 + Will save against DC 11, through
   * the lib's `makeMoraleCheck`. The judge rolls it from the NPC sheet,
   * the combat tracker, or the half-HP prompt card.
   *
   * With `showModifierDialog`, whatever the judge adds beyond the Will
   * save becomes the lib's situational modifier, which the lib clamps to
   * its allowed range. The Foundry roll uses the same clamped total, so
   * the card and the lib result agree, and a notification says when the
   * clamp changed what the judge entered.
   *
   * @param {Object} [options]
   * @param {boolean} [options.showModifierDialog] - Show the roll-modifier dialog
   * @param {number} [options.dc] - Override the DC (e.g. a magical fear effect)
   * @param {string} [options.trigger] - Lib morale trigger (default `other`)
   * @param {string} [options.messageMode] - Chat message mode (e.g. `gm` for a hidden combatant)
   * @returns {Promise<Roll|null|undefined>} The evaluated Roll, or null if the dialog was cancelled
   */
  async rollMoraleCheck (options = {}) {
    const label = game.i18n.localize('DCC.MoraleCheck')
    return withRollErrorBoundary('rollMoraleCheck', label, async () => {
      logDispatch('rollMoraleCheck', 'adapter', {})
      const willSave = parseInt(this.system.saves?.wil?.value) || 0
      let die = '1d20'
      let situationalModifier = 0

      if (options.showModifierDialog) {
        const terms = [
          { type: 'Die', formula: '1d20' },
          { type: 'Modifier', label: game.i18n.localize('DCC.MoraleWillSave'), formula: ensurePlus(willSave) },
          { type: 'Modifier', label: game.i18n.localize('DCC.MoraleSituational'), formula: '+0' }
        ]
        const prompt = await promptRollModifierDialog(terms, {
          rollData: this.getRollData(),
          title: options.title || label,
          rollLabel: game.i18n.localize('DCC.RollModifierRoll')
        })
        if (prompt === null) return null
        die = prompt.actionDie || die
        situationalModifier = prompt.modifierTotal - willSave
      }

      const input = { entityType: 'monster', willSave, trigger: options.trigger || 'other', situationalModifier }
      const parsedDc = parseInt(options.dc)
      if (Number.isFinite(parsedDc)) input.dc = parsedDc

      const moraleModifier = calculateMoraleModifier(willSave, situationalModifier)
      if (moraleModifier !== willSave + situationalModifier) {
        ui.notifications.info(game.i18n.format('DCC.MoraleSituationalCapped', {
          entered: ensurePlus(situationalModifier),
          applied: ensurePlus(moraleModifier - willSave)
        }))
      }

      const foundryRoll = new Roll(`${die}${ensurePlus(moraleModifier)}`)
      await foundryRoll.evaluate()
      const natural = foundryRoll.dice?.[0]?.total ?? foundryRoll.total

      const result = makeMoraleCheck(input, () => natural)

      await renderMoraleCheck({ actor: this, result, foundryRoll, messageMode: options.messageMode })
      return foundryRoll
    })
  }
}
