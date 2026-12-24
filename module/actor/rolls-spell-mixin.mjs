/* global game, CONFIG, Roll, ui */

import {
  castSpell as libCastSpell,
  calculateSpellCheck as libCalculateSpellCheck,
  getCasterProfile as libGetCasterProfile,
  getAbilityModifier as libGetAbilityModifier,
  rollMercurialMagic as libRollMercurialMagic,
  evaluateRoll as libEvaluateRoll,
  rollTriggersDisapproval
} from '../vendor/dcc-core-lib/index.js'
import { spellCheckSucceeded } from '../spell-check-success.mjs'
import { applySpellburn, scoresFromBurnAmounts, spellburnCommitmentFor, spellburnDescriptor } from '../spellburn.mjs'
import { renderSpellCheck, renderMercurialEffect } from '../adapter/chat-renderer.mjs'
import { buildSpellCastInput, buildSpellCheckArgs, loadDisapprovalTable, loadMercurialMagicTable, loadPatronTaintTable, loadSpellResultsTable, spellActionDice } from '../adapter/spell-input.mjs'
import { createSpellEvents } from '../adapter/spell-events.mjs'
import { promptRollModifierDialog } from '../adapter/roll-dialog.mjs'
import { buildLuckBurnTerm } from '../luck-burn.mjs'
import { logDispatch, warnIfDivergent, withRollErrorBoundary } from '../adapter/debug.mjs'
import { applyForceCritToFoundryRoll, rolledDiceCount } from './force-crit.mjs'
import { emitAfterSpellCheckResult, sumSpellburn } from './spell-result-hook.mjs'
import { planActionDie, spendPlannedActionDie, formatActionDiceChatLine, slotRollFormula, actionDicePresetsFromPlan, reconcilePlannedActionDie } from '../action-dice-tracker.mjs'
import { formatMercurialDescriptionHTML, getSingleActionDie } from '../utilities.js'
import { getClassTrait } from '../extension-api.mjs'
import { disapprovalIncreasesOnFailure } from '../adapter/disapproval-traits.mjs'

/**
 * Split the dialog's Luck Burn (#963) out of its `dialog-modifier`
 * situational line so the spell-check card shows it on its own line.
 *
 * @param {Object} options  Dispatch options carrying `dialogLuckBurn`
 * @param {{source: string, value: number, label: string}} dialogLine
 * @returns {Array<Object>} the non-zero situational lines
 */
function spellDialogLuckBurnLines (options, dialogLine) {
  const luckBurn = Number(options.dialogLuckBurn) || 0
  return [
    { ...dialogLine, value: dialogLine.value - luckBurn },
    { source: 'luck-burn', value: luckBurn, label: game.i18n.localize('DCC.RollModifierLuckBurnTerm') }
  ].filter(line => line.value !== 0)
}

/**
 * Spell-check dispatch mixin for {@link DCCActor}.
 *
 * Phase 7 actor.js shrinkage (continued): the spell-check dispatch layer
 * — the public `rollSpellCheck` wrapper plus its private dispatchers
 * (`_rollSpellCheckDispatch`, `_promptSpellCheckDialog`,
 * `_applySpellCheckDialogToOptions`, `_rollSpellCheckViaAdapter`,
 * `_castNakedViaAdapter`, `_castViaCastSpell`,
 * `_castViaCalculateSpellCheck`, `_rollMercurialIfNeeded`,
 * `_buildSpellCheckFlavor`) — was lifted out of `module/actor.js` into
 * this mixin. `DCCActor` composes it into its `extends` chain so every
 * method remains an instance method with byte-identical behavior and
 * `this` semantics; `this.rollDisapproval` / `this.applyDisapproval` /
 * `this.getRollData` / `this.classId` still resolve up the prototype
 * chain to whichever class (actor.js or another mixin) defines them.
 *
 * Public surface unchanged: `actor.rollSpellCheck()` is the documented
 * entry point; the `_*` helpers are internal. Self-contained: depends
 * only on the spell adapter/lib imports above, the shared
 * `applyForceCritToFoundryRoll` helper, and the Foundry globals.
 *
 * @param {typeof import('foundry').Actor} Base - the class to extend.
 * @returns {typeof Base} a subclass carrying the spell-check dispatchers.
 */
export const RollsSpellMixin = (Base) => class extends Base {
  /**
   * Roll a Spell Check.
   *
   * Dispatcher. Phase 2 scope — as sessions land, more casting modes
   * peel off onto the adapter:
   *   - Session 1: generic-castingMode items on non-cleric, non-patron-bound
   *     actors (no side effects).
   *   - Session 2: wizard-castingMode items on non-cleric, non-patron-bound
   *     actors; wizard spell loss via the lib's `onSpellLost` event.
   *     Pre-check for already-lost spells (mirrors
   *     `DCCItem.rollSpellCheck:260`) fires adapter-side.
   *   - Session 3: cleric-castingMode items on cleric actors without
   *     patrons; cleric disapproval via the lib's
   *     `onDisapprovalIncreased` event (replaces
   *     `actor.applyDisapproval()` + `actor.rollDisapproval()`).
   *   - Session 4: wizard-castingMode items on patron-bound wizard /
   *     elf actors flow through the adapter. The patron field populates
   *     `character.state.classState.<type>.patron` so the lib records
   *     `castInput.patron`. D3a (2026-04-24) extended this to feed the
   *     RAW patron-taint pipeline: `patronTaintChance` + `isPatronSpell`
   *     on `castInput`; the lib runs creeping-chance + result-table
   *     triggers; this method persists `result.newPatronTaintChance`
   *     back to `system.class.patronTaintChance` each cast (see below).
   *     The `onPatronTaint` event (spell-events.mjs) posts a chat
   *     EMOTE on acquisition.
   *   - Session 5: spellburn + mercurial magic on wizard / elf
   *     casts. `input.spellburn` is forwarded from `options.spellburn`
   *     when the caller provides a `SpellburnCommitment`; the
   *     `onSpellburnApplied` bridge subtracts the burn from
   *     `system.abilities.<ability>.value` for each ability the class
   *     burns from (#1187). Mercurial magic
   *     pre-rolls via `_rollMercurialIfNeeded` when the spell item
   *     has no stored effect — updates the item and attaches the
   *     effect to the in-flight spellbook entry so the lib's
   *     `onMercurialEffect` fires with the fresh result.
   *
   * Everything else (wizard on cleric, cleric on non-cleric,
   * patron-bound clerics, naked spell checks, unknown casting modes)
   * stays on the legacy path. The item lookup is hoisted here so the
   * existing actor.test.js `collectionFindMock` call-count assertions
   * still match.
   *
   * @param options
   */
  async rollSpellCheck (options = {}) {
    return withRollErrorBoundary('rollSpellCheck', game.i18n.localize('DCC.SpellCheck'), () => {
      return this._rollSpellCheckDispatch(options)
    })
  }

  /**
   * Internal spell-check dispatch body. Extracted from `rollSpellCheck`
   * so the public method is a thin `withRollErrorBoundary` wrapper while
   * the routing logic (no-item naked cast, wizard / cleric castingMode
   * overrides, generic fall-through) stays readable at one indent level.
   * @private
   */
  async _rollSpellCheckDispatch (options = {}) {
    if (!options.abilityId) {
      options.abilityId = this.system.class.spellCheckAbility || ''
    }

    let spellItem = null
    if (options.spellItem) {
      // The caller handed the document straight over — the character sheet's
      // cast button and `DCCItem.rollSpellCheck` (#923). Load-bearing for
      // `DCCItem.castSpell`, which rolls an EPHEMERAL copy of a magic item's
      // attached spell that the actor does not own: a name lookup in
      // `this.items` could never find it.
      if (options.spellItem.type !== 'spell') {
        return ui.notifications.warn(game.i18n.localize('DCC.SpellCheckNonSpellWarning'))
      }
      spellItem = options.spellItem
    } else if (options.spell) {
      const item = this.items.find(i => i.name === options.spell)
      if (item) {
        if (item.type === 'spell') {
          spellItem = item
        } else {
          return ui.notifications.warn(game.i18n.localize('DCC.SpellCheckNonSpellWarning'))
        }
      } else {
        return ui.notifications.warn(game.i18n.localize('DCC.SpellCheckNoOwnedItemWarning'))
      }
    }

    // Multiple action dice (Phase 3) — plan the spell's action-die slot and
    // default the die to the next eligible extra slot. A spells-only die *is*
    // eligible for a spell (the canonical wizard "cast with the second die"
    // case), so a wizard's restricted die is offered here. Off-path
    // (`planActionDie` → null) leaves today's behavior; the spend happens in
    // the cast branch after the roll resolves (so a cancelled dialog spends
    // nothing). Only an extra die (index > 0) overrides the spell-check die —
    // the first action of a round, and the off-path, stay byte-identical.
    //
    // The planned die is also handed to the modifier dialog (below) as its Die
    // term default plus the slot presets, so the dialog shows the die that will
    // actually be rolled and can be used to pick a different slot. Before that
    // the dialog defaulted to the spell's own (always-first-slot) die and
    // `_applySpellCheckDialogToOptions` wrote it straight back over the planned
    // override, so with the dialog on, an extra-die cast silently reverted to
    // the primary die (#857).
    const actionDicePlan = planActionDie(this, 'spell')
    options._actionDicePlan = actionDicePlan
    // The slot only replaces a die that WAS derived from the action die.
    // `DCCItem.prepareBaseData` composes `spellCheck.die`: it reads the action
    // die only when `config.inheritActionDie` is set, and a class's
    // `spellCheckOverrideDie` wins over it. Either of those is a deliberate
    // authoring choice, so stepping to another slot must not silently discard
    // it — the same "re-apply relative to the chosen base die, don't discard
    // it" rule #834 established for the two-weapon penalty. A naked cast has
    // no item to consult, so only the class override guards it. (#857; this
    // guard came over from `DCCItem.rollSpellCheck` when the sheet's cast
    // button moved onto this dispatcher — see #923.)
    const dieFollowsActionDie = !this.system.class?.spellCheckOverrideDie &&
      (spellItem ? !!spellItem.system?.config?.inheritActionDie : true)
    if (dieFollowsActionDie && actionDicePlan?.choice && actionDicePlan.choice.index > 0 && !options.actionDieOverride) {
      options.actionDieOverride = slotRollFormula(actionDicePlan.choice.slot)
    }
    // Slot-aware presets for the dialog (#834 §3); null when there is only one
    // slot or off-path, in which case the dialog's Die term is unchanged.
    delete options._actionDicePresets
    if (actionDicePlan) {
      const slotPresets = actionDicePresetsFromPlan(actionDicePlan, { action: 'spell' })
      if (slotPresets?.length) options._actionDicePresets = slotPresets
    }
    // Faces of the die the roll uses with no player intervention, so the
    // post-roll reconcile can tell a real slot choice from the default.
    const defaultDie = options.actionDieOverride ||
      spellItem?.system?.spellCheck?.die ||
      this.system.class?.spellCheckOverrideDie ||
      this.system.attributes?.actionDice?.value ||
      '1d20'
    options._actionDiceDefaultFaces = parseInt(String(defaultDie).match(/d(\d+)/)?.[1] || '') || null

    const castingMode = spellItem?.system?.config?.castingMode
    const hasPatron = !!this.system.class?.patron
    // Widened 2026-04-23: accept `class.className === 'Cleric'` as the
    // cleric signal, not just `details.sheetClass`. Programmatic PCs
    // (anything not routed through the level-change dialog) can have
    // `className: 'Cleric'` without `sheetClass` populated; pre-fix the
    // cleric-castingMode branch took the no-override adapter route, which
    // (before the castingMode-derived profile fallback) couldn't resolve a
    // profile for a cleric-by-className-only actor. `resolveCasterProfile`
    // in `spell-input.mjs` already keys on `className`, so widening here
    // routes the symmetric "Wizard spell on cleric-by-className-only actor"
    // case through the adapter with the right `castingModeOverride`.
    const isCleric =
      getClassTrait(this, 'idolMagic') === true ||
      this.system.class?.className === 'Cleric'

    if (!spellItem) {
      // Phase 3 session 25 / D4(naked) — no spell item supplied (no
      // `options.spell` or the actor doesn't own the named item).
      // Routes through the adapter via `castSpell` with an optional
      // spellbookEntry (lib 0.10.0); replaces the inline term-builder
      // + `processSpellCheck({rollTable: null})` legacy path.
      return this._castNakedViaAdapter(options)
    }

    if (castingMode === 'wizard') {
      // Adapter-side spell-loss pre-check — mirrors the legacy
      // `DCCItem.rollSpellCheck:260` gate that would otherwise warn
      // and abort. Once the cast reaches the adapter the item has
      // already been looked up, so this is the natural place.
      if (spellItem.system.lost && game.settings.get('dcc', 'automateWizardSpellLoss')) {
        return ui.notifications.warn(game.i18n.format('DCC.SpellLostWarning', {
          actor: this.name,
          spell: spellItem.name
        }))
      }
      // Phase 3 session 24 / D4 — wizard-castingMode item on a
      // cleric actor routes through the adapter with an explicit
      // wizard `profileOverride` so the lib applies wizard
      // mechanics (spellburn, spell-loss, patron-taint) even though
      // the actor's class is cleric. Pre-D4 this fell to legacy via
      // `DCCItem.rollSpellCheck` → `processSpellCheck`.
      if (isCleric) {
        return this._rollSpellCheckViaAdapter(spellItem, options, { castingModeOverride: 'wizard' })
      }
      return this._rollSpellCheckViaAdapter(spellItem, options)
    }
    if (castingMode === 'cleric') {
      // Phase 3 session 24 / D4 — cleric-castingMode item on a
      // non-cleric or patron-bound actor routes through the adapter
      // with an explicit cleric `profileOverride` so cleric
      // mechanics (disapproval, no spellburn) drive the cast. The
      // override is harmless for the canonical "cleric actor, no
      // patron" case (it matches the derived profile) so the
      // dispatcher passes it uniformly.
      if (!isCleric || hasPatron) {
        return this._rollSpellCheckViaAdapter(spellItem, options, { castingModeOverride: 'cleric' })
      }
      return this._rollSpellCheckViaAdapter(spellItem, options)
    }

    // generic castingMode — and any mode the system doesn't define, plus
    // generic-mode spells cast by cleric/patron actors — route through the
    // adapter's synthetic-generic path (`_castViaCastSpell`): side-effect-free
    // per DCC's generic / idol-magic semantics. This is the former
    // `_rollSpellCheckLegacy` fall-through, now fully adapter-owned (Phase 7
    // session 16). Generic spells carry no disapproval / patron taint, so the
    // earlier `!isCleric && !hasPatron` guard on the generic branch is gone.
    return this._rollSpellCheckViaAdapter(spellItem, options)
  }

  /**
   * Q7-phase2 (session 27) — surface the unified roll-modifier dialog
   * for an adapter-routed spell check. Builds the same term list
   * `DCCItem.rollSpellCheck` constructs for the legacy
   * `DCCRoll.createRoll` path: Die / Compound (spell-check bonus) /
   * CheckPenalty (when applicable) / Other Bonus (when set) /
   * Spellburn (when eligible).
   *
   * Returns the parsed dialog result `{actionDie, modifierTotal,
   * spellburn}` or `null` on user-cancel. Callers feed the result back
   * into `options` via `_applySpellCheckDialogToOptions`, then route
   * through the same `_rollSpellCheckViaAdapter` / `_castNakedViaAdapter`
   * path the no-dialog case takes.
   *
   * `ctx.castingMode` (one of `'wizard'` / `'cleric'` / `'naked'`)
   * drives the CheckPenalty `apply` flag — `castingMode === 'wizard'`
   * applies it by default (matches legacy DCCItem.rollSpellCheck:307).
   * `ctx.isIdolMagic` skips the CheckPenalty term entirely (idol-magic
   * clerics don't pay check penalty in any form), as does a resolved
   * penalty of 0 — an empty column with a checkbox that does nothing.
   * `ctx.spellburnEligible` adds the Spellburn descriptor so the user can
   * allocate burn in the same dialog (clerics / NPCs are ineligible, as is
   * a class with an empty `spellburnAbilities` trait).
   * @private
   */
  async _promptSpellCheckDialog (spellItem, ctx = {}) {
    const {
      castingMode = 'wizard',
      isIdolMagic = false,
      spellburnEligible = false,
      actionDie = '',
      actionDicePresets = null
    } = ctx

    // `ctx.actionDie` is the multiple-action-dice override the dispatcher
    // planned for this cast (#857). It has to win over the spell's own
    // `spellCheck.die` — that value is always derived from the FIRST action die
    // (`getSingleActionDie`), so defaulting to it here and then folding the
    // dialog result back into `options.actionDieOverride` is what used to undo
    // the plan.
    const die =
      actionDie ||
      spellItem?.system?.spellCheck?.die ||
      this.system.class?.spellCheckOverrideDie ||
      // A stat block's `2d20` is two actions, not two dice on one check
      getSingleActionDie(this.system.attributes?.actionDice?.value) ||
      '1d20'

    let bonus
    if (spellItem) {
      bonus = (spellItem.system?.spellCheck?.value ?? '+0').toString()
      // Mirror DCCItem.rollSpellCheck:276 — consolidate `@`-substituted
      // bonuses so the modifier dialog doesn't show an unevaluated
      // formula. Falls back to the raw string if `Roll.safeEval` rejects.
      if (bonus.includes('@')) {
        try {
          bonus = Roll.safeEval(bonus)
        } catch {
          // Leave the raw `@`-formula; the lib's `Roll` parser will
          // substitute when it evaluates.
        }
      }
    } else {
      bonus = this.system.class?.spellCheck ?? '+0'
    }

    const terms = [
      {
        type: 'Die',
        label: game.i18n.localize('DCC.ActionDie'),
        formula: die,
        // Only present on-path with two or more slots, so the dialog otherwise
        // renders the plain die field it always has.
        ...(actionDicePresets?.length ? { presets: actionDicePresets } : {})
      },
      {
        type: 'Compound',
        dieLabel: game.i18n.localize('DCC.RollModifierDieTerm'),
        modifierLabel: game.i18n.localize('DCC.SpellCheck'),
        // The class bonus (also what a spell inherits) reads as Level,
        // ability and other modifier columns rather than several "Spell Check"s
        ...(bonus === this.system.class?.spellCheck && this.system.class?.spellCheckLabels
          ? { labels: this.system.class.spellCheckLabels.map(key => game.i18n.localize(key)) }
          : {}),
        formula: bonus
      }
    ]

    // The penalty comes from the armor the actor wears when the spell
    // inherits it, otherwise from the spell's own entry. A naked cast has
    // neither, so it resolves to 0 and gets no column; handing it the
    // actor's penalty is the naked-cast fix (#1078), tracked separately.
    const checkPenalty = (spellItem?.system?.config?.inheritCheckPenalty
      ? parseInt(this.system.attributes?.ac?.checkPenalty || '0')
      : parseInt(spellItem?.system?.spellCheck?.penalty || '0')) || 0
    // No penalty, no column: a ticked `+0` term is the empty column #1076
    // removes from the other dialogs.
    if (!isIdolMagic && checkPenalty) {
      terms.push({
        type: 'CheckPenalty',
        formula: checkPenalty,
        hint: 'DCC.RollModifierCheckPenaltyHintSpell',
        // Legacy parity (`DCCItem.rollSpellCheck`): only a wizard-castingMode
        // cast pays the armor check penalty by default. Idol magic skips the
        // term entirely (`isIdolMagic`); a generic cast — a wand, say — gets
        // the term unticked so the player can still opt in.
        apply: castingMode === 'wizard'
      })
    }

    const otherBonus = spellItem?.system?.spellCheck?.otherBonus
    if (otherBonus) {
      terms.push({
        type: 'Modifier',
        label: game.i18n.localize('DCC.SpellOtherBonus'),
        formula: otherBonus
      })
    }

    const luckBurnTerm = buildLuckBurnTerm(this, {
      source: spellItem?.name || game.i18n.localize('DCC.SpellCheck')
    })
    if (luckBurnTerm) terms.push(luckBurnTerm)

    const promptOptions = {
      rollData: this.getRollData(),
      title: spellItem
        ? game.i18n.format('DCC.RollModifierTitleCasting', { spell: spellItem.name })
        : game.i18n.localize('DCC.SpellCheck'),
      rollLabel: game.i18n.localize('DCC.RollModifierRoll')
    }

    if (spellburnEligible) {
      // Pre-burn scores + caster level, from the shared spellburn helper
      // (#923). The level scales the Stamina modifier threshold hit point
      // preview (#921). A class whose `spellburnAbilities` trait is empty
      // can't spellburn, so it gets no Spellburn term (#1187).
      const descriptor = spellburnDescriptor(this)
      if (descriptor.abilities.length > 0) {
        promptOptions.spellburn = descriptor
      }
    }

    return promptRollModifierDialog(terms, promptOptions)
  }

  /**
   * Q7-phase2 (session 27) — fold a `_promptSpellCheckDialog` result
   * back into the `options` bag the adapter routes consume:
   *   - `spellburn` (when the dialog included the descriptor) becomes
   *     `options.spellburn`; the lib's `castSpell` adds it as a
   *     modifier and the `onSpellburnApplied` bridge deducts ability
   *     points (see `spell-events.mjs`).
   *   - `actionDie` becomes `options.actionDieOverride`; the adapter
   *     swaps it into `input.actionDie` so the lib's formula honors
   *     the user's dice-chain bump.
   *   - `modifierTotal` becomes `options.dialogModifierTotal`; the
   *     adapter subtracts the lib's auto-computed `casterLevel +
   *     abilityModifier` and feeds the net as a single
   *     `dialog-modifier` situational so the rolled total matches the
   *     legacy "trust the user's total" contract without double-
   *     counting the level + ability the lib re-adds from `character`.
   * @private
   */
  _applySpellCheckDialogToOptions (prompt, options) {
    if (prompt.spellburn) options.spellburn = prompt.spellburn
    if (prompt.actionDie) options.actionDieOverride = prompt.actionDie
    options.dialogModifierTotal = prompt.modifierTotal
    options.dialogLuckBurn = prompt.luckBurn
  }

  /**
   * Adapter path for spell checks. Dispatches to the lib entry point
   * appropriate for the item's casting mode:
   *   - Generic: `castSpell` with a synthetic side-effect-free profile.
   *     No spellbook lookup, no events wired.
   *   - Wizard: `calculateSpellCheck` with the real wizard caster
   *     profile + a single-entry spellbook built from the item's
   *     `system.lost` / `system.timesPreparedOrCast`. `onSpellLost`
   *     fires when the lib marks the spell lost; the event bridge in
   *     `spell-events.mjs` mirrors that to the Foundry item via
   *     `item.update({ 'system.lost': true })`, replacing the
   *     `actor.loseSpell(item)` side effect `processSpellCheck`
   *     performs on the legacy path.
   *
   * Two-pass formula/evaluate pattern established by the Phase 1
   * adapter methods: pass 1 yields a formula, Foundry rolls it, pass
   * 2 classifies against the pre-rolled natural.
   * @private
   */
  async _rollSpellCheckViaAdapter (spellItem, options, dispatch = {}) {
    const castingMode = spellItem?.system?.config?.castingMode || 'generic'
    const logDetails = {
      spell: spellItem?.name ?? '',
      mode: castingMode
    }
    if (dispatch.castingModeOverride) {
      logDetails.profileOverride = dispatch.castingModeOverride
    }
    logDispatch('rollSpellCheck', 'adapter', logDetails)

    // Q7-phase2 (session 27) — surface the unified roll-modifier
    // dialog adapter-side. Replaces the bespoke spellburn pop-up from
    // session 1 / open question #6: wizard / cleric branches now show
    // Die / Compound / CheckPenalty / Spellburn / Other Bonus in one
    // dialog (same shape `DCCItem.rollSpellCheck` builds for the
    // legacy path). A pre-committed burn skips the dialog (legacy
    // parity). Wizard-castingMode spells route Spellburn
    // through `input.spellburn`; cleric-castingMode (idol magic) drops
    // both Spellburn and CheckPenalty per RAW. The dispatch log
    // already fired above so a cancel still leaves a traceable adapter
    // path in the log.
    // Every casting mode, not just wizard / cleric: the legacy
    // `DCCItem.rollSpellCheck` handed `showModifierDialog` straight to
    // `DCCRoll.createRoll`, so a generic-castingMode spell got the dialog too
    // — and generic is what `DCCItem.castSpell` forces for a magic item's
    // attached spell. Gating it here would have silently dropped the dialog
    // (and its spellburn term) from every wand cast once the character
    // sheet's cast button moved onto this dispatcher (#923).
    // Every actor type, too. The legacy `DCCRoll.createRoll` path put the
    // dialog up for an NPC ctrl-click (Spellburn term and all — it never
    // looked at the actor type). The adapter keeps spellburn off for NPCs,
    // an adapter-era choice (the spellburn event bridge bails for them
    // anyway), but that only drops the Spellburn term. This gate used to
    // read `!this.isNPC`, which was harmless while the NPC sheet's cast
    // button bypassed the dispatcher and became a regression the moment
    // #923 routed it here: ctrl-click on an NPC's Spells tab silently rolled
    // with no way to pick a custom die.
    if (options.showModifierDialog && !options.spellburn) {
      const isCleric = castingMode === 'cleric' || dispatch.castingModeOverride === 'cleric'
      const prompt = await this._promptSpellCheckDialog(spellItem, {
        castingMode: isCleric ? 'cleric' : castingMode,
        isIdolMagic: isCleric,
        spellburnEligible: !isCleric && !this.isNPC,
        actionDie: options.actionDieOverride || '',
        actionDicePresets: options._actionDicePresets || null
      })
      // `false` is the cancel signal for callers that must not commit a cost
      // for a cast that never happened — see `DCCItem.castSpell`, which spends
      // a charge per cast attempt. Every other exit returns a Roll, undefined,
      // or a notification, never `false`.
      if (prompt === null) return false
      this._applySpellCheckDialogToOptions(prompt, options)
    }

    if (castingMode === 'wizard' || castingMode === 'cleric') {
      // Phase 3 session 24 / D4 — `dispatch.castingModeOverride` lets
      // the dispatcher request a profile that diverges from the
      // actor's class (wizard spell on cleric, cleric spell on
      // non-cleric). `buildSpellCheckArgs` resolves the override
      // profile via the lib and populates the synthetic classState
      // slot; the resulting `args.profile` flows into
      // `_castViaCalculateSpellCheck`, which forwards it as the lib's
      // `SpellCheckOptions.profileOverride` so the lib uses it for
      // every behavior switch (casterTypes validation, spellburn,
      // disapproval, patron-taint, spell-loss recovery).
      let args = buildSpellCheckArgs(this, spellItem, {
        ...options,
        castingModeOverride: dispatch.castingModeOverride
      })
      // No lib-side profile for this actor's *class* (homebrew / unregistered
      // class casting a wizard- or cleric-castingMode spell). Pre-Phase-7-s16
      // this dropped to `_rollSpellCheckLegacy`, which silently ignored
      // `options.spellburn` (PR #720 design-call #1). Instead derive the
      // profile from the spell's own castingMode — `getCasterProfile('wizard'
      // |'cleric')` always resolves the canonical profile — so the cast keeps
      // RAW wizard/cleric side-effects (spellburn, spell-loss, disapproval,
      // patron-taint) driven by the spell rather than the class. A homebrew
      // class wanting bespoke mechanics registers its own profile via
      // `registerClassProgression`, in which case `args` resolves on the first
      // call and this branch never fires.
      if (!args) {
        logDispatch('rollSpellCheck', 'adapter', { reason: 'profileFromCastingMode', mode: castingMode })
        args = buildSpellCheckArgs(this, spellItem, {
          ...options,
          castingModeOverride: castingMode
        })
      }
      return this._castViaCalculateSpellCheck(args, spellItem, options)
    }

    return this._castViaCastSpell(spellItem, options)
  }

  /**
   * Naked spell-check adapter branch (Phase 3 session 25 / D4(naked)).
   *
   * Routes ad-hoc spell-check rolls (no spellItem — `rollSpellCheck()`
   * with no `options.spell`, or `options.spell` referencing an item the
   * actor doesn't own) through the lib's `castSpell` with an optional
   * `spellbookEntry` (lib 0.10.0). Replaces the inline term-builder +
   * `processSpellCheck({rollTable: null})` legacy flow.
   *
   * Behavior parity with the pre-adapter no-item spell-check flow:
   *   - Action die from `system.attributes.actionDice.value`, overridden
   *     by `system.class.spellCheckOverrideDie` when set.
   *   - When `system.class.spellCheckOverride` is set, that string
   *     replaces level + abilityMod + otherMod as the sole modifier
   *     (matches the legacy Compound term that hides the breakdown).
   *   - When unset, level + abilityMod + spellCheckOtherMod combine as
   *     situational modifiers.
   *   - Check penalty applies for non-cleric actors (Idol-magic
   *     clerics skip).
   *   - The modifier dialog prompts every caster when
   *     `options.showModifierDialog` is set and no commitment is
   *     pre-attached, mirroring the item-bound adapter route; only
   *     non-NPC non-cleric casters get its Spellburn term.
   *   - Foundry rolls the d20; `applyForceCritToFoundryRoll` honors
   *     shift-click GM forceCrit.
   *   - Cleric disapproval mechanics fire through the existing
   *     `actor.rollDisapproval` + `actor.applyDisapproval` system
   *     methods when natural ≤ disapprovalRange (mirrors legacy
   *     `processSpellCheck` cleric branch).
   *   - Chat emit uses the existing `renderSpellCheck` adapter helper;
   *     the no-table pass/fail/crit/fumble HTML indicator lives in
   *     chat-renderer.mjs and surfaces on `flags['dcc.spellResult']`.
   * @private
   */
  async _castNakedViaAdapter (options) {
    logDispatch('rollSpellCheck', 'adapter', { spell: options.spell ?? '', mode: 'naked' })

    const abilityId = options.abilityId || this.system.class.spellCheckAbility || ''
    const ability = this.system.abilities[abilityId] || { value: 10, mod: 0 }

    const isIdolMagic = getClassTrait(this, 'idolMagic') === true
    const profileType = isIdolMagic ? 'cleric' : 'wizard'
    const casterProfile = libGetCasterProfile(profileType) || libGetCasterProfile('wizard')

    let actionDie = getSingleActionDie(this.system.attributes?.actionDice?.value) || '1d20'
    if (this.system.class.spellCheckOverrideDie) {
      actionDie = this.system.class.spellCheckOverrideDie
    }

    // Q7-phase2 (session 27) — surface the unified modifier dialog
    // for naked checks too. Spellburn eligibility mirrors the
    // wizard-item route: idol-magic clerics skip it per RAW, NPCs by
    // adapter-era choice (legacy offered it to any non-cleric, NPCs
    // included). Idol-magic clerics and NPCs still get the dialog
    // without Spellburn (and, for idol magic, without CheckPenalty) so
    // they can override the die / Compound bonus — see the item-bound
    // route above for why the NPC gate had to go.
    if (options.showModifierDialog && !options.spellburn) {
      const prompt = await this._promptSpellCheckDialog(null, {
        castingMode: isIdolMagic ? 'cleric' : 'wizard',
        isIdolMagic,
        spellburnEligible: !isIdolMagic && !this.isNPC,
        actionDie: options.actionDieOverride || '',
        actionDicePresets: options._actionDicePresets || null
      })
      // `false` is the cancel signal — see the item-bound route above.
      if (prompt === null) return false
      this._applySpellCheckDialogToOptions(prompt, options)
    }

    if (options.actionDieOverride) {
      actionDie = options.actionDieOverride
    }

    const casterLevel = Number(this.system.details?.level?.value || 0)
    const abilityModifier = parseInt(ability.mod || 0, 10) || 0
    const situationalModifiers = []
    const dialogModifierTotal = typeof options.dialogModifierTotal === 'number'
      ? options.dialogModifierTotal
      : null

    if (dialogModifierTotal !== null) {
      // Q7-phase2 — the dialog's flat total subsumes spellCheckOverride
      // / spellCheckOtherMod / check-penalty (the user saw and edited
      // them in the Compound + CheckPenalty terms). Lib level + ability
      // get zeroed out below so the rolled total = die + dialogTotal +
      // spellburn (matches the legacy "trust the user's total" contract).
      situationalModifiers.push(...spellDialogLuckBurnLines(options, {
        source: 'dialog-modifier',
        value: dialogModifierTotal,
        label: game.i18n.localize('DCC.RollModifierTitle')
      }))
    } else if (this.system.class.spellCheckOverride) {
      // Legacy parity: when this class-level override is set, level +
      // abilityMod + otherMod are SUPPRESSED and a single bonus replaces
      // them. Surface it as a situational modifier and zero out the
      // ability+level contributions.
      const overrideValue = this._evaluateBonusString(this.system.class.spellCheckOverride) ?? 0
      situationalModifiers.push({
        source: 'spell-check-override',
        value: overrideValue,
        label: game.i18n.localize('DCC.SpellCheck')
      })
    } else if (this.system.class.spellCheckOtherMod) {
      const otherMod = this._evaluateBonusString(this.system.class.spellCheckOtherMod) ?? 0
      if (otherMod !== 0) {
        situationalModifiers.push({
          source: 'spell-check-other-mod',
          value: otherMod,
          label: game.i18n.localize('DCC.SpellCheckOtherMod')
        })
      }
    }

    // Idol-magic clerics skip the AC check penalty (matches the
    // legacy `applyCheckPenalty = !isIdolMagic` switch). When the
    // dialog is in play the user toggled it in the CheckPenalty term;
    // skip the auto-append.
    if (!isIdolMagic && dialogModifierTotal === null) {
      const checkPenalty = parseInt(this.system?.attributes?.ac?.checkPenalty || 0, 10) || 0
      if (checkPenalty !== 0) {
        situationalModifiers.push({
          source: 'check-penalty',
          value: checkPenalty,
          label: game.i18n.localize('DCC.CheckPenalty')
        })
      }
    }

    const spell = {
      id: 'naked-spell-check',
      name: options.spell || game.i18n.localize('DCC.SpellCheck'),
      level: 1,
      casterTypes: ['wizard', 'cleric', 'elf'],
      description: ''
    }

    // Suppress lib's auto-additive level + ability when the dialog's
    // flat total drives the modifier list, OR when the legacy
    // `spellCheckOverride` shim replaces them. Both paths feed the
    // full bonus through `situationalModifiers`.
    const suppressLibAuto = dialogModifierTotal !== null || !!this.system.class.spellCheckOverride

    const input = {
      spell,
      casterProfile,
      casterLevel: suppressLibAuto ? 0 : casterLevel,
      abilityScore: parseInt(ability.value || 10, 10) || 10,
      abilityModifier: suppressLibAuto ? 0 : abilityModifier,
      ...spellActionDice(actionDie)
    }

    if (situationalModifiers.length > 0) {
      input.situationalModifiers = situationalModifiers
    }

    // Only the abilities the class burns from (#1187)
    const spellburn = spellburnCommitmentFor(this, options.spellburn)
    if (spellburn) {
      input.spellburn = spellburn
    }

    // Cleric disapproval range — the lib's `castSpell` reads
    // `input.disapprovalRange` for its `calculateDisapprovalIncrease`
    // book-keeping. Adapter handles the actual disapproval roll +
    // chat below via `actor.rollDisapproval` (legacy parity).
    if (isIdolMagic) {
      const disapprovalRange = parseInt(this.system.class?.disapproval || 1, 10) || 1
      input.disapprovalRange = disapprovalRange
    }

    const plan = libCastSpell(input, { mode: 'formula' })

    const foundryRoll = new Roll(plan.formula)
    await foundryRoll.evaluate()

    const natural = applyForceCritToFoundryRoll(
      foundryRoll,
      foundryRoll.dice?.[0]?.total ?? foundryRoll.total,
      options
    )

    const result = libCastSpell(input, {
      mode: 'evaluate',
      roller: () => natural
    })

    // Flavor base: an explicit spell name wins; otherwise an optional
    // `checkLabel` (i18n key or literal — `localize` passes a non-key
    // through unchanged) lets a class/module relabel the raw check
    // (e.g. "Mutation Check"); falls back to the generic "Spell Check".
    const flavorBase = options.spell ||
      (options.checkLabel ? game.i18n.localize(options.checkLabel) : game.i18n.localize('DCC.SpellCheck'))

    // Spellburn applied via the lib's event in item-bound routes; for
    // naked we deduct here since there's no `createSpellEvents` wiring (no
    // spellItem to mutate). The lib input carries burn AMOUNTS; the shared
    // helper converts them to post-burn SCORES and owns the apply (#923).
    if (input.spellburn) {
      await applySpellburn(
        this,
        scoresFromBurnAmounts(this, input.spellburn),
        flavorBase,
        { adjustHP: options.spellburn?.adjustHP === true }
      )
    }

    const abilityLabel = abilityId ? CONFIG.DCC.abilities[abilityId] : undefined
    let flavor = flavorBase
    if (abilityLabel) {
      flavor += ` (${game.i18n.localize(abilityLabel)})`
    }

    this._annotateSpellCheckRoll(foundryRoll)
    const actionDiceChatLine = await this._spendActionDiceLine(options, foundryRoll)
    await renderSpellCheck({
      actor: this,
      spellItem: null,
      flavor,
      result,
      foundryRoll,
      actionDiceChatLine
    })

    // Cleric disapproval: legacy parity. When natural is in the
    // disapproval range and automation is enabled, draw the
    // disapproval table + emit chat. Failed casts increment the
    // disapproval range via `applyDisapproval`.
    const success = this._spellCheckSucceeded(null, foundryRoll, result)
    if (isIdolMagic && game.settings.get('dcc', 'automateClericDisapproval')) {
      const disapprovalRange = parseInt(this.system.class?.disapproval || 1, 10) || 1
      // A fumble on several dice totals more than 1 but counts as a natural 1
      const disapprovalRoll = result.fumble ? 1 : natural
      const inRange = rollTriggersDisapproval(disapprovalRoll, disapprovalRange)
      if (inRange) {
        await this.rollDisapproval(disapprovalRoll, { disapprovalRange })
      }
      if (!success && disapprovalIncreasesOnFailure(this)) {
        await this.applyDisapproval()
      }
    }

    // Post-result seam parity with the legacy `processSpellCheck` path
    // (item casts fire it there; this adapter route does not). Naked casts
    // carry no patron taint, so `suppressPatronTaint` is moot here.
    emitAfterSpellCheckResult(this, {
      foundryRoll,
      result,
      spellItem: null,
      castingMode: isIdolMagic ? 'cleric' : 'wizard',
      spellburn: sumSpellburn(input.spellburn),
      success
    })

    return foundryRoll
  }

  /**
   * Generic-castingMode adapter branch. Side-effect-free cast via the
   * lib's `castSpell`.
   * @private
   */
  async _castViaCastSpell (spellItem, options) {
    const input = buildSpellCastInput(this, spellItem, options)

    // Multiple action dice (Phase 3) — the generic-cast input builder reads the
    // spell/actor die directly, so apply the next-unspent-slot override here
    // (the naked + calculate branches read `actionDieOverride` themselves).
    if (options.actionDieOverride) {
      Object.assign(input, spellActionDice(options.actionDieOverride))
    }

    // The dialog reaches this branch now that it is offered for every casting
    // mode (#923), so its total — plus the per-spell modifiers a no-dialog
    // cast would otherwise lose — have to be folded in here. `castSpell` takes
    // the lib's auto-additive level + ability straight off the input.
    this._applySpellCheckModifiers(
      input,
      spellItem,
      options,
      (Number(input.casterLevel) || 0) + (Number(input.abilityModifier) || 0)
    )

    // Only the abilities the class burns from (#1187)
    const spellburn = spellburnCommitmentFor(this, options.spellburn)
    if (spellburn) {
      input.spellburn = spellburn
    }

    // `syntheticGenericProfile` sets `canSpellburn: false`, and the lib gates
    // its own burn modifier on that flag (`cast.js:50`) — so without this the
    // player pays the ability cost (and the #921 Stamina hit point cost) for
    // no change to the roll at all. The legacy term list put the burn straight
    // into the Foundry formula, and the dialog offers the term for every
    // non-cleric casting mode, so the bonus has to land here (#923).
    if (input.spellburn && !input.casterProfile?.canSpellburn) {
      const burnTotal = sumSpellburn(input.spellburn)
      if (burnTotal > 0) {
        input.situationalModifiers = [
          ...(input.situationalModifiers ?? []),
          {
            source: 'spellburn',
            value: burnTotal,
            label: game.i18n.localize('DCC.RollModifierSpellburnTerm')
          }
        ]
      }
    }

    const plan = libCastSpell(input, { mode: 'formula' })

    const foundryRoll = new Roll(plan.formula)
    await foundryRoll.evaluate()

    const natural = applyForceCritToFoundryRoll(
      foundryRoll,
      foundryRoll.dice?.[0]?.total ?? foundryRoll.total,
      options
    )

    const result = libCastSpell(input, {
      mode: 'evaluate',
      roller: () => natural
    })

    this._annotateSpellCheckRoll(foundryRoll)
    const flavor = this._buildSpellCheckFlavor(spellItem, options)

    // This branch passes the lib no events, so — like the naked route — it
    // applies the burn itself; otherwise the dialog's commitment vanishes.
    if (input.spellburn) {
      await applySpellburn(
        this,
        scoresFromBurnAmounts(this, input.spellburn),
        spellItem?.name ?? '',
        { adjustHP: options.spellburn?.adjustHP === true }
      )
    }

    const actionDiceChatLine = await this._spendActionDiceLine(options, foundryRoll)
    const { tableResult } = await renderSpellCheck({
      actor: this,
      spellItem,
      flavor,
      result,
      foundryRoll,
      actionDiceChatLine,
      // The spell's own results table, so the card carries the drawn effect
      // row rather than a bare roll (#923).
      rollTable: await loadSpellResultsTable(spellItem)
    })
    this._recordSpellLastResult(spellItem, foundryRoll)

    // Post-result seam parity (see `processSpellCheck`). Generic-mode casts
    // carry no patron taint, so `suppressPatronTaint` is moot here.
    emitAfterSpellCheckResult(this, {
      foundryRoll,
      result,
      spellItem,
      tableResult,
      castingMode: 'generic',
      // `DCCItem.castSpell` sets this for every magic-item cast; omitting it
      // reported `false` to listeners that key off it (#923).
      suppressPatronTaint: !!options.suppressPatronTaint,
      spellburn: sumSpellburn(input.spellburn),
      success: this._spellCheckSucceeded(spellItem, foundryRoll, result)
    })

    return foundryRoll
  }

  /**
   * Wizard / cleric-castingMode adapter branch. Routes through
   * `calculateSpellCheck` so the lib's spell-loss bookkeeping (wizard)
   * and disapproval handling (cleric) drive the cast. Event callbacks
   * in `spell-events.mjs` bridge lib events to Foundry side effects:
   * `onSpellLost` → `item.update({system.lost: true})`,
   * `onDisapprovalIncreased` → `actor.update({system.class.disapproval:
   * newRange})` + gain chat. The disapproval roll itself goes through
   * `this.rollDisapproval` after the cast, the lib-backed path every
   * disapproval caller shares (#961).
   *
   * Two-pass formula/evaluate pattern. The pass-2 roller is
   * formula-dispatching: returns the pre-rolled spell-check natural
   * for the action-die formula, plus the patron-taint sub-rolls.
   * @private
   */
  async _castViaCalculateSpellCheck (args, spellItem, options) {
    const { character, input, profile } = args
    const events = createSpellEvents({
      actor: this,
      spellItem,
      // The lib's SpellburnCommitment carries only the burn amounts, so the
      // dialog's "also adjust hit points" choice (#921) rides along here
      adjustSpellburnHP: options.spellburn?.adjustHP === true
    })

    // `suppressPatronTaint` opt-out: clear the lib's patron-spell flag so
    // its RAW creeping-chance pipeline is skipped for this cast (mirrors the
    // legacy `processSpellCheck` `!suppressPatronTaint` guard). With the flag
    // off, the patron-taint table load + d100/d6 pre-rolls below collapse,
    // and the lib's pass-2 runs no taint sub-roll. For variant modules (e.g.
    // MCC) that implement their own patron mechanic off `afterSpellCheckResult`.
    if (options.suppressPatronTaint) {
      input.isPatronSpell = false
    }

    // Q7-phase2 (session 27) — fold dialog overrides into the lib
    // input. The dispatcher captured them in `options` (see
    // `_applySpellCheckDialogToOptions`). Action die maps directly to
    // `input.actionDie`; the user's flat modifier total flows in as a
    // `dialog-modifier` situational AFTER subtracting the lib's
    // auto-additive `casterLevel + abilityModifier` so the rolled
    // total matches the legacy "trust the user's total" contract
    // without double-counting (the lib re-adds level + ability from
    // `character` inside `buildSpellCastInput`).
    if (options.actionDieOverride) {
      Object.assign(input, spellActionDice(options.actionDieOverride))
    }
    // Dialog total + per-spell modifiers (#923). Here the lib's auto-additive
    // level + ability come off the `character`, not the input — the lib
    // re-derives them inside `buildSpellCastInput`.
    {
      const casterLevel = character.classInfo?.level ?? 0
      const abilityScore = character.state?.abilities?.[profile.spellCheckAbility]?.current ?? 10
      this._applySpellCheckModifiers(
        input,
        spellItem,
        options,
        casterLevel + libGetAbilityModifier(abilityScore)
      )
    }

    // The disapproval table is deliberately not passed to the cast: the
    // roll goes through `this.rollDisapproval` after the cast (below), the
    // same lib-backed path every other caller uses (#961). The lib cast
    // still owns the auto-failure and the in-range range increase.

    // Wizard / elf path — if the spell item doesn't yet carry a
    // rolled mercurial effect, pre-roll one via the lib's
    // `rollMercurialMagic`, persist it to the Foundry item, and
    // attach it to the lib's spellbook entry so the cast's
    // `onMercurialEffect` event fires with the freshly rolled
    // effect. When a table isn't configured (setting unset, unit-test
    // env), skip the pre-roll — matches legacy `DCCItem.rollSpellCheck`
    // behavior (the legacy path only displays an existing mercurial
    // effect and leaves first-cast rolling to the user-triggered
    // `DCCItem.rollMercurialMagic` item-sheet button).
    if (profile && profile.usesMercurial && spellItem) {
      const spellbookEntry = character.state?.classState?.[profile.type]?.spellbook?.spells?.[0]
      if (spellbookEntry && !spellbookEntry.mercurialEffect) {
        await this._rollMercurialIfNeeded(spellItem, spellbookEntry, profile.type)
      }
    }

    // D3b — wizard / elf patron-taint manifestation table. Loaded
    // when the cast qualifies for the creeping-chance check (patron-
    // bound + patron-based spell); the lib's
    // `applyPatronTaintAcquisition` indexes a d6 on this table when
    // acquisition fires (either path). When no table resolves for
    // the actor's patron, the lib falls back to the minimal
    // "Patron taint from ${patronId}" event — matches legacy
    // behavior for unauthored patrons.
    if (
      (profile?.type === 'wizard' || profile?.type === 'elf') &&
      input.isPatronSpell &&
      this.system.class?.patron
    ) {
      const patronTaintTable = await loadPatronTaintTable(this)
      if (patronTaintTable) {
        input.patronTaintTable = patronTaintTable
      }
    }

    // Pass 1: build the formula without rolling. Events are omitted
    // here — the lib fires `onSpellburnApplied` + `onMercurialEffect`
    // unconditionally when their inputs are set (see `cast.js:339-343`),
    // so passing `events` to pass 1 would double-apply the burn / emit
    // duplicate mercurial chat. Pass 2 is the authoritative side-effect
    // pass. `onSpellLost` / `onDisapprovalIncreased` are gated on
    // pass-2-only conditions (spell lost / natural roll), so earlier
    // sessions could pass events to both passes without issue; the
    // unconditional events introduced by session 5 force the split.
    // Pass `profileOverride` on every lib call so the lib uses the
    // adapter-resolved profile regardless of `character.classInfo.classId`.
    // This is a no-op when the override matches the character-derived
    // profile (canonical Wizard / Cleric / Elf cases) and is load-bearing
    // for the D4 cross-class cases (wizard spell on cleric actor, cleric
    // spell on non-cleric actor) where the lib would otherwise pick the
    // actor's class profile and misroute behavior.
    const libOptions = { profileOverride: profile }
    const plan = libCalculateSpellCheck(character, input, { mode: 'formula', ...libOptions }, {})
    if (plan.error) {
      ui.notifications.warn(plan.error)
      return
    }

    const foundryRoll = new Roll(plan.formula)
    await foundryRoll.evaluate()

    const natural = applyForceCritToFoundryRoll(
      foundryRoll,
      foundryRoll.dice?.[0]?.total ?? foundryRoll.total,
      options
    )

    // D3a — pre-roll the patron-taint 1d100 for the lib's creeping-chance
    // check. Only fired when this cast qualifies for the check (patron-
    // bound wizard/elf casting a patron-related spell); avoids a spurious
    // d100 roll otherwise. D3b adds the paired 1d6 pre-roll for the
    // manifestation lookup — only when a `patronTaintTable` resolved
    // for this patron (otherwise the lib skips the sub-roll and emits
    // a minimal "Patron taint from <patron>" event).
    let patronTaintD100 = null
    let patronTaintD6 = null
    if (
      (profile?.type === 'wizard' || profile?.type === 'elf') &&
      input.isPatronSpell &&
      this.system.class?.patron
    ) {
      const d100Roll = new Roll('1d100')
      await d100Roll.evaluate()
      patronTaintD100 = d100Roll.total

      if (input.patronTaintTable) {
        const d6Roll = new Roll('1d6')
        await d6Roll.evaluate()
        patronTaintD6 = d6Roll.total
      }
    }

    // Pass 2 runs twice to avoid partial-failure mutations. The probe
    // runs with an empty events object so any `result.error` the lib
    // surfaces (misconfigured spell definition, wrong casterTypes,
    // corrupted spellbook entry) is detected BEFORE `onSpellburnApplied`
    // / `onSpellLost` / `onDisapprovalIncreased` / `onPatronTaint` mutate
    // actor+item state. Only when the probe is clean do we replay with
    // the real events wired — the roller is deterministic (pre-rolled
    // natural, creeping-chance d100, and manifestation
    // d6), so both passes return identical results and no sub-roll is
    // consumed twice.
    const roller = (formula) => {
      if (formula === '1d100' && patronTaintD100 !== null) return patronTaintD100
      if (formula === '1d6' && patronTaintD6 !== null) return patronTaintD6
      return natural
    }

    const probe = libCalculateSpellCheck(
      character,
      input,
      { mode: 'evaluate', roller, ...libOptions },
      {}
    )
    if (probe.error) {
      console.error('[DCC adapter] calculateSpellCheck pass-2 error', { actor: this.name, spell: spellItem?.name, error: probe.error })
      ui.notifications.warn(probe.error)
      return
    }

    const result = libCalculateSpellCheck(
      character,
      input,
      { mode: 'evaluate', roller, ...libOptions },
      events
    )

    // The lib deliberately forces `total = 1` for fumbles and disapproval
    // auto-failures (the failure-row lookup rule), so the Foundry roll's
    // arithmetic total legitimately diverges there — not a formula drift.
    if (!result.fumble && !result.disapprovalAutoFail) {
      warnIfDivergent('rollSpellCheck', foundryRoll.total, result.total, { actor: this.name, spell: spellItem?.name })
    }

    this._annotateSpellCheckRoll(foundryRoll)
    const flavor = this._buildSpellCheckFlavor(spellItem, options, profile)
    const actionDiceChatLine = await this._spendActionDiceLine(options, foundryRoll)
    // The spell's own results table, so the card carries the drawn effect row
    // rather than a bare roll (#923). Also decides where the mercurial effect
    // is shown — see the mercurial block below.
    const resultsTable = await loadSpellResultsTable(spellItem)
    const { tableResult } = await renderSpellCheck({
      actor: this,
      spellItem,
      flavor,
      result,
      foundryRoll,
      actionDiceChatLine,
      rollTable: resultsTable,
      usesCorruption: !!profile?.usesCorruption
    })
    this._recordSpellLastResult(spellItem, foundryRoll)

    // Post the disapproval roll after the main spell-check chat, mirroring
    // the legacy ordering: spell check, then disapproval roll. Both are
    // awaited here, so their relative order IS guaranteed. The
    // "gained-range" EMOTE is NOT part of that guarantee — it's emitted by
    // the `onDisapprovalIncreased` callback inside pass 2 above
    // (`libCalculateSpellCheck(..., events)`), and that callback creates
    // its ChatMessage fire-and-forget (see `spell-events.mjs` — the lib
    // doesn't await the callback). So the emote's landing position
    // relative to these two messages is not deterministic; treat it as
    // "around the same time," not strictly last.
    // Gated like the range bump in `spell-events.mjs`: legacy
    // `processSpellCheck` drew the disapproval table only when
    // `automateClericDisapproval` was on, and a GM can turn it off (#923).
    // `rollDisapproval` is the shared lib-backed roll (#961).
    // The range is the pre-cast snapshot the lib checked against; the
    // actor's own range may already have been raised by the cast.
    const castDisapprovalRange = character.state.classState?.cleric?.disapprovalRange ?? 1
    // A fumble on several dice totals more than 1 but counts as a natural 1
    const disapprovalRoll = result.fumble ? 1 : result.natural
    if (
      profile?.usesDisapproval &&
      disapprovalRoll !== undefined &&
      rollTriggersDisapproval(disapprovalRoll, castDisapprovalRange) &&
      game.settings.get('dcc', 'automateClericDisapproval')
    ) {
      if (!(await loadDisapprovalTable(this))) {
        // Telemetry for a silent degradation: with no table configured the
        // disapproval roll is posted without a result entry.
        logDispatch('rollSpellCheck', 'adapter', { reason: 'noDisapprovalTable' })
      }
      await this.rollDisapproval(disapprovalRoll, { disapprovalRange: castDisapprovalRange })
    }

    // Session 5 — mercurial display chat. Rendered directly from
    // `result.mercurialEffect` rather than via the lib's
    // `onMercurialEffect` event because that event fires on both
    // formula + evaluate passes (unconditional when the spellbook
    // entry carries an effect) and its Promise return isn't
    // awaitable through the lib. Legacy parity: the effect's
    // `displayOnCast` gate mirrors the item's `displayInChat` flag
    // (`DCCItem.rollSpellCheck:382`).
    // Skipped when the spell-result card rendered: `SpellResult.addChatMessage`
    // reads `system.mercurialEffect` off the item and shows it inside that
    // card (legacy parity), so posting here too would double it (#923).
    if (!resultsTable && spellItem && result.mercurialEffect && result.mercurialEffect.displayOnCast !== false) {
      await renderMercurialEffect({
        actor: this,
        spellItem,
        effect: result.mercurialEffect
      })
    }

    const success = this._spellCheckSucceeded(spellItem, foundryRoll, result)
    await this._applySpellFailureAutomation({ spellItem, success, result, profile })

    // D3a (2026-04-24) — persist the lib's per-cast patron-taint chance
    // update. The lib runs the RAW creeping-chance check + result-table
    // detection inside `calculateSpellCheck`; when the check ran this
    // cast, `result.newPatronTaintChance` carries the updated value
    // (1 on acquisition, currentChance + 1 on miss). The actor stores
    // the chance as a percent string (`"3%"`), so format before writing.
    // NPCs bail — matches the legacy `processSpellCheck:601-637`
    // PC-only mechanic.
    if (
      !this.isNPC &&
      result.patronTaintChecked &&
      Number.isFinite(result.newPatronTaintChance)
    ) {
      await this.update({
        'system.class.patronTaintChance': `${result.newPatronTaintChance}%`
      })
    }

    // Post-result seam parity (see `processSpellCheck`). `castingMode` is the
    // adapter-resolved profile (`wizard` / `cleric` / `elf`); the lib applied
    // any spellburn via `onSpellburnApplied`, so report the input amount.
    emitAfterSpellCheckResult(this, {
      foundryRoll,
      result,
      spellItem,
      tableResult,
      castingMode: profile?.type,
      suppressPatronTaint: !!options.suppressPatronTaint,
      spellburn: sumSpellburn(input.spellburn),
      success
    })

    return foundryRoll
  }

  /**
   * Pre-roll a mercurial magic effect for a wizard / elf spell whose
   * Foundry item doesn't yet carry one. Mirrors the lib-spec flow in
   * `dcc-core-lib/spells/mercurial.js`: d100 + (luckMod × 10) lookup
   * on a mercurial table. The rolled effect is persisted to the
   * Foundry item so later casts display it without re-rolling, and
   * attached to the supplied `spellbookEntry` so the same cast's
   * `onMercurialEffect` event fires with the fresh effect. Silent
   * no-op when no mercurial magic table is configured — matches the
   * legacy `DCCItem.rollMercurialMagic:564` fall-back.
   *
   * `classKey` is the lowercase caster profile type (`'wizard'`,
   * `'elf'`, …) and selects the per-class registration first; the
   * resolver falls back to `'default'` then the legacy single-table
   * field. See `dcc.registerMercurialMagicTable` (Group E session 1)
   * for the registry contract.
   *
   * @private
   */
  async _rollMercurialIfNeeded (spellItem, spellbookEntry, classKey) {
    const mercurialTable = await loadMercurialMagicTable(classKey)
    if (!mercurialTable) {
      // Telemetry for the silent skip: the cast continues but without
      // a fresh mercurial effect, matching the legacy
      // `DCCItem.rollMercurialMagic:564` no-table fall-back.
      logDispatch('rollSpellCheck', 'adapter', { reason: 'noMercurialTable' })
      return
    }

    // Foundry-side d100 so Dice So Nice + chat breakdown show a real
    // roll. The lib's roller receives the expression and we hand back a
    // Foundry total; the luck modifier is applied inside the lib.
    //
    // The pre-evaluated total serves ONLY the first call — special
    // (roll-again) entries make the lib call the roller again for each
    // sub-roll (issue #339), and those must be fresh rolls, not the
    // trigger total replayed. The lib's roller contract is synchronous,
    // and Foundry's `Roll#evaluateSync` can NEVER evaluate a dice term
    // (v14 `DiceTerm.isDeterministic` is hard false; strict mode throws
    // "cannot be synchronously evaluated" — issue #848), so sub-rolls
    // parse via the lib's `evaluateRoll` and draw from Foundry's own
    // RNG stream (`CONFIG.Dice.randomUniform`) one die at a time. This
    // also lets the special's own formula (e.g. 4d20) differ from the
    // initial d100.
    const d100Roll = new Roll('1d100')
    await d100Roll.evaluate()
    const luckMod = Number(this.system?.abilities?.lck?.mod) || 0

    // `dice` is one plain dice group ("4d20") from the lib's parser. The
    // face mapping mirrors Foundry's `DiceTerm#mapRandomFace` —
    // ceil((1 − u) × faces) — so sub-rolls behave identically to native
    // Foundry dice drawn from the same RNG stream.
    const randomUniform = globalThis.CONFIG?.Dice?.randomUniform ?? Math.random
    const syncDiceRoller = (dice) => {
      const [count, faces] = dice.split('d').map(Number)
      let total = 0
      for (let i = 0; i < count; i++) {
        total += Math.ceil((1 - randomUniform()) * faces)
      }
      return total
    }

    let firstRoll = true
    const effect = libRollMercurialMagic(luckMod, mercurialTable, {
      roller: (expression) => {
        if (firstRoll && expression === '1d100') {
          firstRoll = false
          return d100Roll.total
        }
        return libEvaluateRoll(expression, { mode: 'evaluate', roller: syncDiceRoller }).total
      }
    })

    // Store the description as HTML paragraphs — the lib's expanded
    // (roll-again) effects join sub-effects with '\n\n', which HTML
    // collapses to a space; this also matches the <p>-wrapped format the
    // item-sheet roll path stores (#339).
    await spellItem.update({
      'system.mercurialEffect.value': effect.rollValue,
      'system.mercurialEffect.summary': effect.summary || '',
      'system.mercurialEffect.description': formatMercurialDescriptionHTML(effect.description),
      'system.mercurialEffect.displayInChat': effect.displayOnCast !== false
    })

    // Attach to the in-flight spellbookEntry so the lib's pass-2
    // `castSpell` surfaces the mercurial effect on the result, and
    // `_castViaCalculateSpellCheck`'s post-cast render sees it.
    spellbookEntry.mercurialEffect = effect
  }

  /**
   * Spend the planned multiple-action-dice slot (Phase 3) and return the
   * localized "Action N of M" chat line. Reads the plan stashed on `options`
   * by `_rollSpellCheckDispatch`; null plan ⇒ off-path ⇒ `''`. Called by each
   * cast branch after its roll resolves, so a cancelled dialog (which returns
   * before reaching the cast) spends nothing.
   *
   * `foundryRoll` re-points the plan at the slot whose die was actually rolled
   * (#834 §3) before spending, so choosing a different slot in the modifier
   * dialog moves the spend instead of silently burning the auto-picked one.
   * @param {object} options
   * @param {Roll} [foundryRoll] - the evaluated roll, for the reconcile
   * @private
   */
  async _spendActionDiceLine (options, foundryRoll = null) {
    const plan = reconcilePlannedActionDie(
      options?._actionDicePlan,
      foundryRoll?.dice?.[0]?.faces,
      { action: 'spell', defaultFaces: options?._actionDiceDefaultFaces ?? null }
    )
    return formatActionDiceChatLine(await spendPlannedActionDie(plan))
  }

  /**
   * Whether an adapter spell check succeeded (`spellCheckSucceeded` on the
   * Foundry total). Shared by the failure automation and the
   * `dcc.afterSpellCheckResult` payload so the two always agree (#979). A
   * naked cast (no item) is level 1.
   * @private
   */
  _spellCheckSucceeded (spellItem, foundryRoll, result) {
    return spellCheckSucceeded({
      total: foundryRoll.total,
      level: spellItem?.system?.level,
      fumble: !!result?.fumble,
      disapprovalFailure: !!result?.disapprovalAutoFail
    })
  }

  /**
   * DCC RAW failure automation, restored from `processSpellCheck` (#923).
   *
   * The rule is a THRESHOLD (see `_spellCheckSucceeded`): a failed cast costs
   * a wizard the spell or a cleric a point of disapproval.
   *
   * The lib's `result.spellLost` is not used: the adapter never sets
   * `input.resultTable` (see `loadSpellResultsTable` — the table drives the
   * card, not the lib's classification), so the lib only reports a spell lost
   * on the forced `total = 1` of a natural 1.
   *
   * `loseSpell` / `applyDisapproval` are the system's own methods, so the
   * "spell lost" emote and the disapproval chat come back with them — the
   * event bridge only ever wrote the flag.
   * @private
   */
  async _applySpellFailureAutomation ({ spellItem, success, result, profile }) {
    if (success) return

    if (profile?.type === 'cleric') {
      if (!game.settings.get('dcc', 'automateClericDisapproval')) return
      if (!disapprovalIncreasesOnFailure(this)) return
      // An in-range natural already raised the range through the lib's
      // `onDisapprovalIncreased`; legacy applied exactly one point per failed
      // cast, so a second here would double it.
      if (!(result.disapprovalIncrease > 0)) await this.applyDisapproval()
      return
    }

    if (!game.settings.get('dcc', 'automateWizardSpellLoss')) return
    await this.loseSpell(spellItem)
  }

  /**
   * Evaluate an authored bonus string to a number.
   *
   * These fields are authored formulas, not integers: `system.class.spellCheck`
   * is built by string concatenation (`derived-stats-mixin.mjs`), so `'+1+2+1'`
   * is a real shape that `parseInt` truncates to 1; and any of them may carry
   * `@`-data (`'@details.level.value + 3'`). The legacy path handed the whole
   * string to `DCCRoll` and let it evaluate, so both worked.
   *
   * `Roll.safeEval` evaluates arithmetic but does NOT substitute `@`-data —
   * that is `replaceFormulaData` — so substitution comes first. Returns `null`
   * rather than 0 when the string cannot be resolved: a 0 here is subtracted
   * against the lib's auto-additive level + ability and would cancel the
   * caster's whole bonus, which is #874's failure mode all over again.
   *
   * @param {*} raw
   * @returns {number|null}
   * @private
   */
  _evaluateBonusString (raw) {
    if (raw === undefined || raw === null || raw === '') return null
    let expression = String(raw).trim()
    if (expression === '') return null

    if (expression.includes('@')) {
      try {
        expression = Roll.replaceFormulaData(expression, this.getRollData(), { missing: '0' })
      } catch {
        return null
      }
    }

    // These are additive chains (`'+1+2+1'`, `'-2'`, `'5 + 3'`), so sum the
    // signed terms directly rather than leaning on `Roll.safeEval` — this is
    // arithmetic the system can do itself, and doing so keeps the result
    // independent of Foundry's evaluator being available.
    const terms = expression.match(/[+-]?\s*\d+(?:\.\d+)?/g)
    if (terms && expression.replace(/[+-]?\s*\d+(?:\.\d+)?/g, '').trim() === '') {
      return terms.reduce((sum, term) => sum + Number(term.replace(/\s+/g, '')), 0)
    }

    // Anything else (parentheses, multiplication) goes to Foundry's evaluator.
    try {
      const value = Number(Roll.safeEval(expression))
      return Number.isFinite(value) ? value : null
    } catch {
      return null
    }
  }

  /**
   * The per-spell modifiers the legacy `DCCItem.rollSpellCheck` term list
   * carried into every cast, folded into the lib input for casts that never
   * open the roll modifier dialog (#923).
   *
   * The dialog builds these as real terms and their sum arrives as
   * `options.dialogModifierTotal`, so this runs only when there was no dialog
   * — a plain click on the sheet's cast button, or a macro. Without it an
   * armored wizard silently stopped paying their check penalty, and a spell's
   * `otherBonus` never reached the roll.
   *
   * @param {Object} spellItem
   * @returns {Array<{source: string, value: number, label: string}>}
   * @private
   */
  _spellItemModifiers (spellItem) {
    const mods = []
    if (!spellItem) return mods

    // Legacy parity: the armor / spell check penalty applies by default only
    // on a wizard-castingMode cast. Idol magic doesn't pay it in any form and
    // a generic cast (a wand) doesn't either.
    if (spellItem.system?.config?.castingMode === 'wizard') {
      const penalty = this._evaluateBonusString(
        spellItem.system?.config?.inheritCheckPenalty
          ? this.system.attributes?.ac?.checkPenalty
          : spellItem.system?.spellCheck?.penalty
      )
      if (penalty) {
        mods.push({
          source: 'check-penalty',
          value: penalty,
          label: game.i18n.localize('DCC.CheckPenalty')
        })
      }
    }

    const otherBonus = this._evaluateBonusString(spellItem.system?.spellCheck?.otherBonus)
    if (otherBonus) {
      mods.push({
        source: 'spell-other-bonus',
        value: otherBonus,
        label: game.i18n.localize('DCC.SpellOtherBonus')
      })
    }

    // `system.class.spellCheckOtherMod` is folded into `class.spellCheck` by
    // `derived-stats-mixin.mjs` and so rides the dialog's Compound term — but
    // the lib contributes only level + ability, so a no-dialog cast dropped it
    // entirely. `_castNakedViaAdapter` already handled it; the item terminals
    // did not (#923). Skipped when an authored total already replaces the
    // whole bonus, which by construction includes this.
    if (this._authoredSpellCheckTotal(spellItem) === null) {
      const otherMod = this._evaluateBonusString(this.system.class?.spellCheckOtherMod)
      if (otherMod) {
        mods.push({
          source: 'spell-check-other-mod',
          value: otherMod,
          label: game.i18n.localize('DCC.SpellCheckOtherMod')
        })
      }
    }

    return mods
  }

  /**
   * Fold every non-lib modifier into the lib input for one cast (#923).
   *
   * Two independent pieces, both of which the legacy `DCCItem.rollSpellCheck`
   * term list carried and the adapter dropped:
   *
   *   - A FLAT total that REPLACES the lib's auto-additive level + ability —
   *     the roll modifier dialog's total when a dialog ran, otherwise the
   *     spell's (or the class's) authored spell-check bonus. Applied as the
   *     net against `libAutoTotal` so the rolled total matches the legacy
   *     "trust this total" contract without double-counting.
   *   - The per-spell ADDITIVE modifiers (armor check penalty, `otherBonus`),
   *     skipped when a dialog ran because its total already carries them.
   *
   * `libAutoTotal` differs per terminal — `castSpell` takes level + ability off
   * the input, `calculateSpellCheck` off the character — so the caller supplies
   * it rather than this reaching for either shape.
   * @private
   */
  _applySpellCheckModifiers (input, spellItem, options, libAutoTotal) {
    const fromDialog = typeof options.dialogModifierTotal === 'number'
    const mods = []

    const flatTotal = fromDialog
      ? options.dialogModifierTotal
      : this._authoredSpellCheckTotal(spellItem)
    if (fromDialog) {
      mods.push(...spellDialogLuckBurnLines(options, {
        source: 'dialog-modifier',
        value: flatTotal - libAutoTotal,
        label: game.i18n.localize('DCC.RollModifierTitle')
      }))
    } else if (typeof flatTotal === 'number' && flatTotal !== libAutoTotal) {
      mods.push({
        source: 'authored-spell-check',
        value: flatTotal - libAutoTotal,
        label: game.i18n.localize('DCC.SpellCheck')
      })
    }

    // The dialog builds these as real terms, so its total already carries
    // them; only a no-dialog cast needs them folded in.
    if (!fromDialog) {
      mods.push(...this._spellItemModifiers(spellItem))
    }

    if (mods.length) {
      input.situationalModifiers = [...(input.situationalModifiers ?? []), ...mods]
    }
  }

  /**
   * The authored spell-check bonus for this cast — the flat total that
   * REPLACES the caster's level + ability modifier rather than adding to it.
   * Two sources, in priority order:
   *
   *   - the spell's own `spellCheck.value` when it opts out of inheriting
   *     (`config.inheritSpellCheck: false`) — exactly the shape
   *     `DCCItem.castSpell` builds for a magic item casting at its own fixed
   *     spell check;
   *   - otherwise the actor's class-wide `spellCheckOverride`.
   *
   * The lib computes level + ability from the character and never reads
   * either, so without this a wand rolled the caster's own bonus and a cleric
   * with an override rolled their raw natural (#923).
   *
   * Returns `null` when neither applies (the overwhelmingly common case),
   * leaving the lib's own arithmetic untouched.
   *
   * @returns {number|null}
   * @private
   */
  _authoredSpellCheckTotal (spellItem) {
    // `_castNakedViaAdapter` already applied the class-override rule; the
    // item-bound terminals did not, which is what #874's spec caught.
    const raw = spellItem?.system?.config?.inheritSpellCheck === false
      ? spellItem?.system?.spellCheck?.value
      : this.system.class?.spellCheckOverride
    return this._evaluateBonusString(raw)
  }

  _annotateSpellCheckRoll (foundryRoll) {
    if (foundryRoll?.dice?.length > 0) {
      const die = foundryRoll.dice[0]
      die.options.dcc = {
        lowerThreshold: this.system.class?.disapproval
      }
      // Several dice: color the highest and lowest totals they can make
      const count = rolledDiceCount(die)
      if (count > 1) {
        die.options.dcc.upperThreshold = die.faces * count
        die.options.dcc.lowerThreshold = Math.max(count, parseInt(this.system.class?.disapproval) || 0)
      }
    }
  }

  /**
   * Record the check total on the spell item — the value the cleric spells tab
   * renders beside each spell. Carried over from `processSpellCheck` when the
   * character sheet's cast button moved onto this dispatcher (#923).
   *
   * Called AFTER the card renders, matching the legacy ordering: a critical
   * adds the caster level to the roll during the result-table lookup, and the
   * recorded total has to include that bump.
   *
   * Fire-and-forget with a catch — `DCCItem.castSpell` rolls an ephemeral,
   * unowned copy of a magic item's attached spell, and a rejected update there
   * must not take the cast down with it. Skill items update their own
   * `lastResult` on the skill path, so they are skipped exactly as the legacy
   * path skipped them.
   * @private
   */
  _recordSpellLastResult (spellItem, foundryRoll) {
    if (!spellItem?.id || spellItem.type === 'skill') return
    Promise.resolve(spellItem.update({ 'system.lastResult': foundryRoll.total })).catch((err) => {
      console.error('[DCC adapter] lastResult update rejected', { spell: spellItem?.name, err })
    })
  }

  _buildSpellCheckFlavor (spellItem, options, profile) {
    const abilityId = options.abilityId || profile?.spellCheckAbility
    const abilityLabel = abilityId ? CONFIG.DCC.abilities[abilityId] : undefined
    let flavor = spellItem?.name ?? game.i18n.localize('DCC.SpellCheck')
    if (abilityLabel) {
      flavor += ` (${game.i18n.localize(abilityLabel)})`
    }
    return flavor
  }
}
