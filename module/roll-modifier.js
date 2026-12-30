/* global Die, OperatorTerm, Roll, game, foundry, ui */

import { RollCancelledError } from './roll-cancellation.mjs'
import { staminaHpDeltaForLevel } from './ability-score-log.js'
import { luckBurnFormula } from './luck-burn.mjs'
import { descriptorAbilities } from './spellburn.mjs'

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api

/**
 * Clean a formula by stripping any spaces and duplicate signs
 *
 * Spaces inside a `[flavor]` are kept, so a multi-word label such as
 * `+4[Luck Burn]` reaches chat as written.
 * @param formula {Object}
 * @return {Object}
 */
function _cleanFormula (formula) {
  if (formula) {
    return formula.toString().replace(/\s+(?![^[]*\])/g, '').replace(/\+\+/g, '+').replace(/--/g, '+').replace(/\+-/g, '-').replace(/-\+/g, '-').replace(/\+$/, '')
  }
  return ''
}

/**
 * Prepend a formula with a sign if one is not already present
 * @param formula {Object}
 * @return {Object}
 */
function _prependSign (formula) {
  const hasSignExpression = /^[+-]\d+$/
  if (!formula.toString().match(hasSignExpression)) {
    return '+' + formula
  }
  return formula
}

/**
 * Render a number with a leading sign for modifier display
 *
 * Zero renders bare ("0", not "+0"), matching how the ability score log
 * dialog writes the same modifiers.
 * @param value {number}
 * @return {string}
 */
function _signed (value) {
  return value > 0 ? `+${value}` : `${value}`
}

/**
 * Construct a DCC Die term object
 * @param options {Object}
 * @return {Object}
 */
function DCCDieTerm (options) {
  return [{
    apply: false,
    type: 'Die',
    label: game.i18n.localize('DCC.RollModifierDieTerm'),
    dieLabel: '',
    modifierLabel: '',
    partial: 'systems/dcc/templates/roll-modifier-partial-die.html',
    flavor: options.flavor,
    formula: _cleanFormula(options.formula),
    presets: options.presets || []
  }]
}

/**
 * Construct a DCC Disapproval Die term object
 * @param options {Object}
 * @return {Object}
 */
function DCCDisapprovalDieTerm (options) {
  return [{
    type: 'DisapprovalDie',
    label: game.i18n.localize('DCC.RollModifierDisapprovalDieTerm'),
    partial: 'systems/dcc/templates/roll-modifier-partial-disapproval-die.html',
    formula: _cleanFormula(options.formula)
  }]
}

/**
 * Construct a DCC Luck Die term object
 * @param options {Object}
 * @return {Object}
 */
function DCCLuckDieTerm (options) {
  return [{
    type: 'DisapprovalDie',
    label: game.i18n.localize('DCC.RollModifierLuckDieTerm'),
    partial: 'systems/dcc/templates/roll-modifier-partial-disapproval-die.html',
    formula: _cleanFormula(options.formula),
    maxCount: options.lck - 1,
    callback: options.callback
  }]
}

/**
 * Construct a DCC Modifier term object
 * @params options {Object}
 * @return {Object}
 */
function DCCModifierTerm (options) {
  const term = {
    type: 'Modifier',
    label: game.i18n.localize('DCC.RollModifierModifierTerm'),
    partial: 'systems/dcc/templates/roll-modifier-partial-modifiers.html',
    formula: _prependSign(_cleanFormula(options.formula))
  }
  // Optional inline flavor for the final roll formula (see `_constructRoll`)
  if (options.flavor) term.flavor = options.flavor
  return [term]
}

/**
 * Construct a DCC Check Penalty term object
 * @params options {Object}  `hint` names the tooltip key: the partial is shared
 *                           by the ability/save, skill and spell dialogs, and
 *                           what unticking does differs between them.
 * @return {Object}
 */
function DCCCheckPenaltyTerm (options) {
  const formula = _prependSign(_cleanFormula(options.formula))
  return [{
    type: 'CheckPenalty',
    label: game.i18n.localize('DCC.RollModifierCheckPenaltyTerm'),
    partial: 'systems/dcc/templates/roll-modifier-partial-check-penalty.html',
    hint: options.hint || 'DCC.RollModifierCheckPenaltyHint',
    formula: options.apply ? formula : '-0',
    checkedFormula: formula,
    startsChecked: options.apply,
    callback: options.callback
  }]
}

/**
 * Construct a DCC Spellburn term object
 * @params options {Object}
 * @return {Object}
 */
function DCCSpellburnTerm (options) {
  // One column per ability the class burns from (#1187). A module's own
  // Spellburn term without an `abilities` list gets Strength, Agility and
  // Stamina, as before.
  const abilities = descriptorAbilities(options)
  // The hit point row is opt-in via `level` (#921), and only for a burn that
  // can reach Stamina. Dependent modules build their own Spellburn terms
  // with a bespoke apply callback (XCC's class sheets, for one) and never
  // read the `adjustHP` flag, so offering them a checkbox that silently
  // does nothing would be worse than not offering it.
  const level = parseInt(options.level)
  const hpAdjustable = !isNaN(level) && abilities.includes('sta')
  const scores = {}
  for (const abilityId of abilities) {
    scores[abilityId] = options[abilityId]
  }
  return [{
    type: 'Spellburn',
    label: game.i18n.localize('DCC.RollModifierSpellburnTerm'),
    partial: 'systems/dcc/templates/roll-modifier-partial-spellburn.html',
    formula: _prependSign(_cleanFormula(options.formula)),
    abilities,
    // The template's columns. `max` is the pre-burn score, fixed here so a
    // re-render can't lower the cap to the mutated score
    burnAbilities: abilities.map(abilityId => ({
      id: abilityId,
      label: game.i18n.localize(`DCC.Ability${abilityId.charAt(0).toUpperCase()}${abilityId.slice(1)}Short`),
      max: parseInt(options[abilityId]) || 0
    })),
    // Per-ability scores, keyed by ability id and mutated in place as the
    // +/- buttons are clicked
    ...scores,
    // `staStart` is the pre-burn score; `sta` above is mutated in place as
    // the player clicks the +/- buttons, so the preview needs the original to
    // compare against. `level` scales the delta (ΔHP = Δmod × (level + 1), #983).
    staStart: options.sta,
    level: hpAdjustable ? level : 0,
    // `hpAdjustable` is the template's cue to render the row at all. Mirrors
    // the Ability Score Log dialog: it only becomes visible once the pending
    // burn actually crosses a threshold, and is checked by default there, so
    // the checkbox starts checked here too
    hpAdjustable,
    adjustHP: hpAdjustable,
    callback: options.callback
  }]
}

/**
 * Construct a DCC Luck Burn term object (#963)
 *
 * The bonus field is read-only: the +/- buttons set how many points are
 * burned, and the field shows what they buy (`+2`, `+4`, `+2d3`).
 * `points` is mutated in place as the buttons are clicked, so the submit
 * callback reads the final burn off the term.
 * @params options {Object}
 * @return {Object}
 */
function DCCLuckBurnTerm (options) {
  const lck = parseInt(options.lck) || 0
  return [{
    type: 'LuckBurn',
    label: game.i18n.localize('DCC.RollModifierLuckBurnTerm'),
    partial: 'systems/dcc/templates/roll-modifier-partial-luck-burn.html',
    formula: '+0',
    lck,
    lckStart: lck,
    luckDie: options.luckDie || null,
    multiplier: Number(options.multiplier) || 1,
    points: 0,
    callback: options.callback
  }]
}

/**
 * Construct a DCC Fleeting Luck term object
 * @params options {Object}
 * @return {Object}
 */
function DCCFleetingLuckTerm (options) {
  return [{
    type: 'Modifier',
    label: game.i18n.localize('DCC.FleetingLuckTerm'),
    partial: 'systems/dcc/templates/roll-modifier-partial-modifiers.html',
    formula: _prependSign(_cleanFormula(options.formula)),
    minAmount: Math.min(1, options.fleetingLuck),
    maxAmount: options.fleetingLuck
  }]
}

/**
 * Split a cleaned formula into signed terms at top-level `+` / `-`, leaving
 * `[flavor]` text intact (a localized label such as "Patzer-Anpassung" can
 * contain a hyphen), and parenthesized groups such as `(1d6+1d3)*2`
 * @param formula {String}
 * @return {Array<String>}
 */
function _splitFormulaTerms (formula) {
  const terms = []
  let current = ''
  let depth = 0
  for (const char of formula) {
    if (char === '[' || char === '(') depth++
    if (char === ']' || char === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && (char === '+' || char === '-')) {
      if (current) terms.push(current)
      current = char === '-' ? '-' : ''
      continue
    }
    current += char
  }
  if (current) terms.push(current)
  return terms
}

/**
 * Construct DCC term objects from a compound term
 * @params options {Object}  `labels`, when it has one entry per piece of
 *                           `formula`, names each piece's column; otherwise
 *                           every die gets `dieLabel` and every modifier
 *                           `modifierLabel`.
 * @return {Object}
 */
function DCCCompoundTerm (options) {
  const dieExpression = /^-?\d+d\d+(\[.+\])?$/
  const dieLabel = options.dieLabel || null
  // A flavored modifier (e.g. "-2[Fumble Adjustment]", #1079) keeps its flavor
  const modifierExpression = /^(-?\d+)(?:\[([^\]]+)\])?$/
  const modifierLabel = options.modifierLabel || null
  const variableExpression = /@(\w+)/
  const terms = []
  // Clean formula, then split it into signed terms
  const inputTerms = _splitFormulaTerms(_cleanFormula(options.formula))
  let rawTerms = _cleanFormula(options.rawFormula).replace(/-/, '+-').replace(/^\+/, '').split('+')

  // If the raw and input terms arrays don't match fall back to just using inputTerms
  if (inputTerms.length !== rawTerms.length) {
    rawTerms = inputTerms
  }
  const labels = options.labels?.length === inputTerms.length ? options.labels : []

  for (let index = 0; index < inputTerms.length; ++index) {
    const inputTerm = inputTerms[index]
    const rawTerm = rawTerms[index]
    if (inputTerm.match(dieExpression)) {
      for (const term of DCCDieTerm({ formula: inputTerm })) {
        if (rawTerm.match(variableExpression)) {
          term.label = rawTerm
        } else if (labels[index] || dieLabel) {
          term.label = labels[index] || dieLabel
        }
        if (options.flavor) {
          term.flavor = options.flavor
        }
        terms.push(term)
      }
    } else if (inputTerm.match(modifierExpression)) {
      const [, modifier, flavor] = inputTerm.match(modifierExpression)
      for (const term of DCCModifierTerm({ formula: modifier, flavor })) {
        if (rawTerm.match(variableExpression)) {
          term.label = rawTerm
        } else if (labels[index] || modifierLabel) {
          term.label = labels[index] || modifierLabel
        }
        terms.push(term)
      }
    } else {
      terms.push({
        type: 'Compound',
        partial: 'systems/dcc/templates/roll-modifier-partial-none.html',
        formula: inputTerm
      })
    }
  }
  return terms
}

/**
 * Roll each Luck burn term's luck dice (thief) ahead of `_constructRoll`,
 * leaving the total on `term.rolledBonus`. Asynchronous because v14's
 * `Roll#evaluateSync` can never evaluate a dice term (#848).
 * @param terms {Array<Object>}
 * @return {Promise<void>}
 * @private
 */
async function _rollLuckBurnDice (terms) {
  for (const term of terms) {
    if (term.type !== 'LuckBurn' || !term.luckDie || !(term.points > 0)) continue
    const roll = await new Roll(luckBurnFormula(term.points, term).slice(1)).evaluate()
    term.rolledBonus = roll.total
  }
}

/**
 * The roll-formula piece for a Luck burn term: flat and flavored, so every
 * roll path reads it as a plain modifier. A luck die's total (rolled by
 * `_rollLuckBurnDice`) is written in with the dice in the flavor
 * (`+5[Luck Burn 2d3]`) — the adapter paths keep only the action die and
 * flat numbers from the dialog's roll, so a die left in the formula would
 * be dropped. The bonus is also left on `term.bonus` for the callback.
 * @param term {Object}
 * @return {string}
 * @private
 */
function _luckBurnPiece (term) {
  const points = Number(term.points) || 0
  term.bonus = 0
  if (points <= 0) return '+0'
  const label = game.i18n.localize('DCC.RollModifierLuckBurnTerm')
  const bonus = luckBurnFormula(points, term)
  if (!term.luckDie) {
    term.bonus = parseInt(bonus)
    return `${bonus}[${label}]`
  }
  term.bonus = Number(term.rolledBonus) || 0
  return `+${term.bonus}[${label} ${bonus.slice(1)}]`
}

// Array of constructors for DCC term objects by type
const DCCTerms = {
  Die: DCCDieTerm,
  DisapprovalDie: DCCDisapprovalDieTerm,
  LuckDie: DCCLuckDieTerm,
  Modifier: DCCModifierTerm,
  CheckPenalty: DCCCheckPenaltyTerm,
  Spellburn: DCCSpellburnTerm,
  LuckBurn: DCCLuckBurnTerm,
  Compound: DCCCompoundTerm,
  FleetingLuck: DCCFleetingLuckTerm
}

/**
 * Construct a DCC term of a specific type
 * @params type {String}     The type of term to construct
 * @params options {Object}  Parameters for the constructor
 * @return {Object}
 */
function constructDCCTerm (type, data = {}, options = {}) {
  if (type in DCCTerms) {
    // Use foundry's Roll class to apply any substitutions
    if (options.formula) {
      options.rawFormula = options.formula.toString()
      // Replace '-' with '+-' to avoid Roll performing arithmetic directly on substitutions
      const roll = new Roll(options.rawFormula.replace(/-/g, '+-'), data)
      options.formula = roll.formula
    }

    // Construct the term (or terms)
    const terms = DCCTerms[type].call(this, options) || []

    // Override labels if provided
    if (options.label) {
      for (const term of terms) {
        term.label = options.label
      }
    }

    return terms
  }
  return []
}

/**
 * Give a term after the first a leading sign, so it joins the formula
 *
 * The dice chain keeps whatever sign the term already has, so a sign is added
 * only when there is none: adding one each click stacked them ("++1d5"), and a
 * subtracted die ("-1d4") must stay subtracted.
 * @param {string} termFormula - The term's formula after a bump
 * @param {string|number} index - The term's position in the roll
 * @returns {string}
 */
export function signLaterTerm (termFormula, index) {
  if (index === '0' || index === 0 || /^\s*[+-]/.test(termFormula)) {
    return termFormula
  }
  return '+' + termFormula
}

class RollModifierDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * Construct a Roll Modifier Dialog
   * @params resolve {Function}     Function to resolve the promise
   * @params reject {Function}      Function to reject the promise
   * @params terms {Array}          Array of DCCTerm declarations, or a Foundry Roll object
   * @params options {Object}       Options
   * @return {Object}
   */
  constructor (resolve, reject, terms, options = {}) {
    super(options)
    this._resolve = resolve
    this._reject = reject
    if (terms instanceof Array) {
      this._terms = this._constructTermsFromArray(terms)
    } else {
      this._terms = this._constructTermsFromRoll(terms, options.rollData)
    }
    this._roll = this._constructRoll()

    // Handle damage terms if provided
    if (options.damageTerms) {
      this._damageTerms = this._constructTermsFromArray(options.damageTerms, 'damage-')
    } else {
      this._damageTerms = null
    }
  }

  /** @inheritDoc */
  static DEFAULT_OPTIONS = {
    classes: ['dcc', 'sheet', 'roll-modifier'],
    tag: 'form',
    position: {
      width: 'auto',
      height: 'auto'
    },
    window: {
      resizable: true,
      title: 'DCC.RollModifierTitle'
    },
    form: {
      handler: RollModifierDialog.#onSubmitForm,
      submitOnChange: false,
      closeOnSubmit: false
    },
    actions: {
      cancel: RollModifierDialog.#onCancel,
      modifyDie: RollModifierDialog.#modifyDie,
      modifyDieCount: RollModifierDialog.#modifyDieCount,
      modifyBonus: RollModifierDialog.#modifyBonus,
      applyPreset: RollModifierDialog.#applyPreset,
      modifySpellburn: RollModifierDialog.#modifySpellburn,
      modifyLuckBurn: RollModifierDialog.#modifyLuckBurn,
      spellburnAdjustHP: RollModifierDialog.#spellburnAdjustHP,
      resetTerm: RollModifierDialog.#resetTerm,
      checkboxChange: RollModifierDialog.#checkboxChange
    }
  }

  /** @inheritDoc */
  static PARTS = {
    form: {
      template: 'systems/dcc/templates/dialog-roll-modifiers.html'
    }
  }

  /*
   * Title
   * @type {string}
   */
  get title () {
    return this.options.title || game.i18n.localize('DCC.RollModifierTitle')
  }

  /*
   * The roll object generated by the modifiers
   * @type {Roll}
   */
  get roll () {
    return this._roll
  }

  /*
   * The original terms of the expression being edited
   * @type {Array}
   */
  get terms () {
    return this._terms
  }

  /*
   * The damage terms (if any)
   * @type {Array|null}
   */
  get damageTerms () {
    return this._damageTerms
  }

  /**
   * Get a term by its index (handles both attack and damage terms)
   * @param {string|number} index - The term index (e.g., "0", "1", "damage-0")
   * @return {Object|undefined}
   */
  getTermByIndex (index) {
    const indexStr = String(index)
    if (indexStr.startsWith('damage-')) {
      const damageIndex = parseInt(indexStr.replace('damage-', ''))
      return this._damageTerms?.[damageIndex]
    }
    return this._terms[parseInt(indexStr)]
  }

  /* -------------------------------------------- */

  /**
   * Construct and return the data object used to render the HTML template for this form application.
   * @return {Object}
   */
  _prepareContext (options) {
    const data = {}
    data.user = game.user
    data.options = this.options
    data.terms = this._terms
    data.damageTerms = this._damageTerms
    data.rollLabel = this.options.rollLabel || game.i18n.localize('DCC.RollModifierRoll')
    // Only callers that pass the chosen mode on to their chat card ask for
    // the "results only to the Judge" checkbox (#1141)
    data.offerBlindRoll = !!this.options.offerBlindRoll
    data.cancelLabel = this.options.cancelLabel || game.i18n.localize('DCC.RollModifierCancel')
    return data
  }

  /* -------------------------------------------- */

  // activateListeners replaced by actions system in V2

  /**
   * Handle form submission
   * @this {RollModifierDialog}
   * @param {SubmitEvent} event - The form submission event
   * @param {HTMLFormElement} form - The form element
   * @param {FormDataExtended} formData - The processed form data
   * @private
   */
  static async #onSubmitForm (event, form, formData) {
    event.preventDefault()
    // A second submit (double-click, Enter during the close) would re-run
    // the term callbacks and spend a Luck or spellburn commitment twice
    if (this._submitted) return
    this._submitted = true

    await _rollLuckBurnDice(this.terms)
    this._roll = this._constructRoll()
    // Let a term's spend (Luck burn) land before the caller reads the actor
    await Promise.all(this.terms.map(term => term.pending).filter(Boolean))
    // If damage terms exist, construct the damage formula and store it on the roll
    if (this._damageTerms) {
      const damageFormula = this._constructDamageFormula()
      foundry.utils.mergeObject(this._roll.options, { modifiedDamageFormula: damageFormula })
    }
    const messageMode = this._chosenMessageMode(form)
    if (messageMode) this._roll.options.messageMode = messageMode
    this._resolve(this.roll)
    await this.close()
  }

  /**
   * The chat message mode the roller picked in the dialog (#1141).
   * Ticking "Send results only to the Judge" posts the roll in Foundry's
   * blind mode. Otherwise returns null, so the caller falls back to the
   * core roll-mode setting.
   * @param {HTMLFormElement} form - The submitted dialog form
   * @return {string|null}
   */
  _chosenMessageMode (form) {
    if (!this.options?.offerBlindRoll) return null
    return form?.elements?.blindRoll?.checked ? 'blind' : null
  }

  /**
   * Construct a Foundry Roll object from the collected attack terms
   * @return {Object}
   * @private
   */
  _constructRoll () {
    // Helper to safely call the resolve method for a term
    const resolveTerm = function (formula, term) {
      if (term.callback) {
        term.callback(formula, term)
      }
    }
    // The roll is built purely from concatenated formulas, so term identity is
    // otherwise lost in the result. Tag the spellburn contribution with inline
    // flavor so a burned bonus renders as e.g. "+3[Spellburn]" in chat. Only
    // when non-zero (an unused spellburn term is "+0"), and only in the final
    // formula — the dialog input keeps its plain value. The label is localized
    // (DCC.RollModifierSpellburnTerm) so variant modules can rename it — MCC
    // overrides it to "Glowburn".
    const flavored = function (piece, term) {
      if (term.type === 'Spellburn' && piece && parseInt(piece) !== 0) {
        return `${piece}[${game.i18n.localize('DCC.RollModifierSpellburnTerm')}]`
      }
      if (term.type === 'LuckBurn') {
        return _luckBurnPiece(term)
      }
      // A Modifier term built with a `flavor` (e.g. a crit/fumble
      // adjustment, #1079) is tagged the same way, so chat shows its source.
      if (term.type === 'Modifier' && term.flavor && piece && parseInt(piece) !== 0) {
        return `${piece}[${term.flavor}]`
      }
      return piece
    }
    // Build a new Roll object from the collected terms (excluding damage terms)
    let formula = ''
    let termIndex = 0
    if (this._state !== ApplicationV2.RENDER_STATES.NONE && this.element) {
      // Once the form is constructed extract data from the form fields
      // Only process attack terms (IDs that are numeric, not prefixed with 'damage-')
      for (const term of this.terms) {
        const element = this.element.querySelector(`#term-${term.index}`)
        if (element) {
          // An empty field counts as zero for every term. That is what lets the
          // unticked CheckPenalty term, whose field is blank, still submit a
          // "0" to its callback (meaning "not applied").
          const value = element.value || '0'
          if (termIndex > 0) {
            formula += '+'
          }
          formula += flavored(value, term)
          resolveTerm(value, term)
          termIndex++
        }
      }
    } else {
      // Otherwise extract data straight from the terms array
      for (const term of this.terms) {
        if (term.index > 0) {
          formula += '+'
        }
        formula += flavored(term.formula, term)
        resolveTerm(term.formula, term)
      }
    }
    formula = _cleanFormula(formula)
    return new Roll(formula)
  }

  /**
   * Construct a damage formula from the collected damage terms
   * @return {String}
   * @private
   */
  _constructDamageFormula () {
    if (!this._damageTerms) return ''

    // Helper to safely call the resolve method for a term
    const resolveTerm = function (formula, term) {
      if (term.callback) {
        term.callback(formula, term)
      }
    }

    let formula = ''
    let termIndex = 0
    if (this._state !== ApplicationV2.RENDER_STATES.NONE && this.element) {
      // Extract data from the damage term form fields
      for (const term of this._damageTerms) {
        const element = this.element.querySelector(`#term-${term.index}`)
        if (element) {
          if (termIndex > 0) {
            formula += '+'
          }
          formula += element.value
          resolveTerm(element.value, term)
          termIndex++
        }
      }
    } else {
      // Extract data straight from the damage terms array
      for (let i = 0; i < this._damageTerms.length; i++) {
        const term = this._damageTerms[i]
        if (i > 0) {
          formula += '+'
        }
        formula += term.formula
        resolveTerm(term.formula, term)
      }
    }
    return _cleanFormula(formula)
  }

  /**
   * Handle the Cancel button
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #onCancel (event, target) {
    event.preventDefault()
    // `close()` is the cancel — it settles the roll promise as a
    // cancellation on the way out, so there is nothing to do here first.
    await this.close()
  }

  /**
   * Modify a Die term (via dice chain)
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #modifyDie (event, target) {
    event.preventDefault()
    const index = target.dataset.term
    const mod = target.dataset.mod
    const formField = this.element.querySelector('#term-' + index)
    const termFormula = game.dcc.DiceChain.bumpDie(formField.value, parseInt(mod))
    formField.value = signLaterTerm(termFormula, index)
  }

  /**
   * Modify a Die term (number of dice)
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #modifyDieCount (event, target) {
    event.preventDefault()
    const index = target.dataset.term
    const mod = target.dataset.mod
    const term = this.getTermByIndex(index)
    const formField = this.element.querySelector('#term-' + index)
    const termFormula = game.dcc.DiceChain.bumpDieCount(formField.value, parseInt(mod), term.maxCount)
    formField.value = signLaterTerm(termFormula, index)
  }

  /**
   * Modify a non-Die term
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #modifyBonus (event, target) {
    event.preventDefault()
    const index = target.dataset.term
    const mod = target.dataset.mod
    const term = this.getTermByIndex(index)
    const formField = this.element.querySelector('#term-' + index)
    let termFormula = parseInt(formField.value) + parseInt(mod)
    if (term?.minAmount) {
      termFormula = Math.max(termFormula, parseInt(term.minAmount))
    }
    if (term?.maxAmount) {
      termFormula = Math.min(termFormula, parseInt(term.maxAmount))
    }
    termFormula = termFormula.toString()
    if (termFormula[0] !== '-') {
      // Always add a sign
      termFormula = '+' + termFormula
    }
    formField.value = termFormula
  }

  /**
   * Apply a preset
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #applyPreset (event, target) {
    event.preventDefault()
    const index = target.dataset.term
    const formula = target.dataset.formula
    const formField = this.element.querySelector('#term-' + index)
    formField.value = formula
  }

  /**
   * Modify a spellburn term
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #modifySpellburn (event, target) {
    event.preventDefault()
    const index = target.dataset.term
    const mod = parseInt(target.dataset.mod)
    const stat = target.dataset.stat
    const formField = this.element.querySelector('#term-' + index)
    const statField = this.element.querySelector(`#spellburn-${index}-${stat}`)
    if (!statField) return
    const statMax = parseInt(statField.dataset.max)
    const statValue = parseInt(statField.value)
    const newValue = parseInt(formField.value) + mod
    const newStat = statValue - mod
    if (newStat >= 0 && newStat <= statMax) {
      let termFormula = newValue.toString()
      if (termFormula[0] !== '-') {
        // Always add a sign
        termFormula = '+' + termFormula
      }
      formField.value = termFormula
      statField.value = newStat
      // Kept on the term too, so a re-render shows the burn and its bonus
      // together rather than the burned scores with a +0 bonus
      this.terms[index].formula = termFormula
      this.terms[index][stat] = newStat
      if (stat === 'sta') {
        this._updateSpellburnHpRow(index)
      }
    }
  }

  /**
   * Modify a Luck burn term: one point more or less, between 0 and the
   * actor's Luck
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #modifyLuckBurn (event, target) {
    event.preventDefault()
    const index = target.dataset.term
    const term = this.getTermByIndex(index)
    if (!term) return
    const points = Math.min(Math.max((term.points || 0) + parseInt(target.dataset.mod), 0), term.lckStart)
    term.points = points
    term.lck = term.lckStart - points
    // Kept on the term too, so a re-render shows the burn rather than +0
    term.formula = luckBurnFormula(points, term)
    const formField = this.element.querySelector('#term-' + index)
    if (formField) formField.value = term.formula
    const luckField = this.element.querySelector(`#luck-burn-lck-${index}`)
    if (luckField) luckField.value = term.lck
  }

  /**
   * Toggle the Stamina hit point adjustment for a spellburn term
   *
   * The term object is what the submit callback reads, so the checkbox state
   * is mirrored onto it as it changes rather than scraped from the DOM later.
   * @this {RollModifierDialog}
   * @param {Event} event - The originating change event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #spellburnAdjustHP (event, target) {
    const term = this.getTermByIndex(target.dataset.term)
    if (!term) {
      // Failing quietly here would discard an explicit opt-OUT: `adjustHP`
      // starts true, so a lost term means the box reads unchecked while the
      // hit points still move
      console.error('[DCC] spellburn hit point checkbox has no matching term', { index: target.dataset.term })
      ui.notifications?.warn?.(game.i18n.localize('DCC.SpellburnApplyFailed'))
      return
    }
    term.adjustHP = target.checked
  }

  /**
   * Refresh the "also adjust hit points" row for a spellburn term (#921)
   *
   * Mirrors the Ability Score Log dialog: the row is only shown when the
   * pending Stamina burn actually crosses an ability modifier threshold, and
   * it restates the delta with the same wording (DCC.AbilityLogAdjustHP).
   * Hidden rows keep both their checkbox and their last label text - only
   * visibility is toggled. That is safe because `logSpellburn` recomputes the
   * delta on apply, so a stale checked box on a burn that crosses nothing
   * applies nothing.
   * @param {string|number} index - The term index
   * @returns {void}
   * @private
   */
  _updateSpellburnHpRow (index) {
    const term = this.getTermByIndex(index)
    // No row is expected when the term never opted in - anything else is the
    // template and the term list having drifted apart, which is exactly how
    // this feature went missing on the sheet cast path (#921)
    if (!term?.hpAdjustable) return
    const row = this.element?.querySelector(`.spellburn-adjust-hp-row[data-term="${index}"]`)
    if (!row) {
      console.error('[DCC] spellburn term is hit point adjustable but its row is missing from the dialog', { index })
      return
    }
    const { hpChange, oldMod, newMod } = staminaHpDeltaForLevel(term.level, term.staStart, term.sta)
    if (hpChange) {
      const label = row.querySelector('.adjust-hp-label')
      if (label) {
        label.textContent = game.i18n.format('DCC.AbilityLogAdjustHP', {
          hpChange: _signed(hpChange),
          oldMod: _signed(oldMod),
          newMod: _signed(newMod),
          level: term.level
        })
      }
    }
    row.classList.toggle('hidden', !hpChange)
  }

  /**
   * Handle a checkbox change event
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating change event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #checkboxChange (event, target) {
    const index = target.dataset.term
    const term = this.getTermByIndex(index)
    const formField = this.element.querySelector('#term-' + index)
    const checked = target.checked
    formField.value = checked ? term.checkedFormula : ''
  }

  /**
   * Reset a term
   * @this {RollModifierDialog}
   * @param {PointerEvent} event - The originating click event
   * @param {HTMLElement} target - The capturing HTML element which defined a [data-action]
   * @private
   */
  static async #resetTerm (event, target) {
    event.preventDefault()
    const index = target.dataset.term
    const formField = this.element.querySelector('#term-' + index)
    formField.value = this.getTermByIndex(index).formula
  }

  /**
   * @override
   * Re-render rebuilds the row from the template, so restore each spellburn
   * term's live state (visibility + label) rather than leaving the freshly
   * rendered default. `adjustHP` itself round-trips through the template's
   * `checked` binding.
   */
  _onRender (context, options) {
    super._onRender?.(context, options)
    for (const term of this.terms ?? []) {
      if (term.hpAdjustable) {
        this._updateSpellburnHpRow(term.index)
      }
    }
  }

  /**
   * @override
   * `_onClose` rather than a `close()` override: core invokes it however
   * the window went away (✕, Escape, `close()`, a module's
   * `closeApplicationV2` handler), it runs even if the close animation
   * throws, and it leaves `close()`'s "resolves to the application"
   * contract intact.
   */
  _onClose (options) {
    super._onClose(options)
    this._cancel()
  }

  /**
   * Settle the roll promise as a *cancellation* — the user closed or
   * cancelled the dialog without submitting.
   *
   * Rejects with a typed `RollCancelledError` rather than the bare
   * `null` this used to throw: callers (and the roll error boundary in
   * `adapter/debug.mjs`) can then tell a deliberate cancel apart from a
   * crash and stay quiet instead of showing the player a contentless
   * "the roll failed unexpectedly" error (issue #867).
   *
   * A no-op once the promise has settled, so the `close()` that follows
   * a successful submit can't clobber the resolved roll. Optional-call:
   * `createRollFromTerms` builds a never-rendered dialog with no
   * resolve/reject pair.
   * @private
   */
  _cancel () {
    this._reject?.(new RollCancelledError())
  }

  /**
   * Construct the terms from an array
   * @param termConstructors {Object}
   * @param idPrefix {String}  Optional prefix for term IDs (e.g., 'damage-' for damage terms)
   * @private
   */
  _constructTermsFromArray (termConstructors, idPrefix = '') {
    const terms = []

    // Construct and number the terms
    let index = 0
    for (const constructor of termConstructors) {
      // A builder that offers no term returns null (`buildLuckBurnTerm` for
      // an NPC, `buildSpellburnTerm` for a class that can't spellburn,
      // #1187), and a module may push that straight into its terms
      if (!constructor) continue
      const constructedTerms = constructDCCTerm(constructor.type, this.options.rollData, constructor)
      for (const term of constructedTerms) {
        if (term) {
          term.index = idPrefix + index++
          terms.push(term)
        }
      }
    }

    return terms
  }

  /**
   * Construct the terms from a roll
   * @param formula {String}  Formula to extract terms from
   * @param data {Object}     Extra data for the roll
   * @private
   */
  _constructTermsFromRoll (formula, data) {
    // Let Foundry turn a roll into terms for us
    const roll = new Roll(formula, data)

    // State
    const terms = []
    const validNumber = /[+-]*\d+/
    let termAccumulator = ''
    let anyModifierTerms = false

    // Helper functions
    const addDieTerm = function (term) {
      Array.prototype.push.apply(terms, DCCDieTerm({ formula: term.formula }))
      termAccumulator = ''
    }
    const addModifierTerm = function () {
      // Remove duplicate operator terms and other unexpected things
      if (termAccumulator.match(validNumber)) {
        Array.prototype.push.apply(terms, DCCModifierTerm({ formula: termAccumulator }))
        anyModifierTerms = true
      }
      termAccumulator = ''
    }
    const accumulateTerm = function (term) {
      termAccumulator += term.formula.replace(/\s+/g, '')
    }

    // Extract terms from the Roll
    for (const term of roll.terms) {
      if (term instanceof Die) {
        // Isolate Die terms
        if (termAccumulator) {
          addModifierTerm()
        }
        addDieTerm(term)
      } else if (term instanceof OperatorTerm) {
        // If we hit an operator term output the current term and continue accumulating
        if (termAccumulator) {
          addModifierTerm()
        }
        accumulateTerm(term)
      } else {
        // Accumulate and concatenate non-die terms
        accumulateTerm(term)
      }
    }
    if (termAccumulator) {
      // Mop up any remaining modifiers
      addModifierTerm()
    }

    // Add a modifier term if none were present
    if (!anyModifierTerms) {
      termAccumulator = '+0'
      addModifierTerm()
    }

    // Number the terms
    let index = 0
    for (const term of terms) {
      term.index = index++
    }

    return terms
  }
}

async function showRollModifier (roll, options) {
  return new Promise((resolve, reject) => {
    // `.catch(reject)` matters: an un-awaited render failure (a bad
    // template/partial) would otherwise leave this promise pending
    // forever, hanging whichever roll is awaiting the dialog.
    new RollModifierDialog(resolve, reject, roll, options).render(true).catch(reject)
  })
}

function createRollFromTerms (terms, options) {
  return new RollModifierDialog(null, null, terms, options).roll
}

export {
  showRollModifier,
  createRollFromTerms,
  // Exposed for unit testing the dialog's formula construction + term routing.
  RollModifierDialog
}
