/* global ChatMessage, foundry, game, Roll, ui */

/**
 * Grapple: opposed attack rolls between an actor and its one targeted token
 * (DCC core rulebook p. 96, issue #973).
 *
 * The rule (modifiers, size bonus, who wins) is the lib's `resolveGrapple`;
 * this module reads both sides' numbers, asks for what the system can't know,
 * rolls the dice in Foundry and posts one card with both rolls. Breaking free
 * of a pin is the same check with the pinned creature as the attacker.
 *
 * Tier (docs/dev/RULES_AUTOMATION.md): both rolls happen in one action, so
 * the card states the winner. What a pin then does is left as a note; no
 * status is applied. The size difference is only guessed from the tokens, so
 * the dialog always opens and the roller confirms it.
 */

import { getGrappleSizeBonus, resolveGrapple } from './vendor/dcc-core-lib/index.js'
import { normalizeLibDie, parseDeedAttackBonus } from './adapter/attack-input.mjs'
import { buildModifierBreakdownHtml } from './adapter/chat-renderer.mjs'
import { chargeAttackBonus } from './charge.mjs'
import { mountedAttackBonus } from './mounted.mjs'
import { withRollErrorBoundary } from './adapter/debug.mjs'
import {
  actionDicePresetsFromPlan, formatActionDiceChatLine, noEligibleActionDieWarning,
  planActionDie, reconcilePlannedActionDie, slotRollFormula, spendPlannedActionDie
} from './action-dice-tracker.mjs'
import { ensurePlus } from './utilities.js'
import { getAttackerTokenDoc } from './weapon-range.mjs'

/** Largest size multiple the dialog offers unless the tokens differ by more. */
const MAX_SIZE_MULTIPLE = 5

/** Statuses for a held creature (core's, and XCC's own); they preselect "Break Free". */
const PINNED_STATUSES = ['restrain', 'grappled']

/** Localization keys for the lib's modifier sources. */
const MODIFIER_LABEL_KEYS = {
  'attack-bonus': 'DCC.AttackBonus',
  'hit-dice': 'DCC.HitDice',
  ability: 'DCC.GrappleAbility',
  size: 'DCC.GrappleSizeBonus',
  situational: 'DCC.GrappleSituational'
}

/**
 * Split an attack bonus into its flat part and deed die.
 * @param {string|number} text - e.g. `+3`, `+1d3+1`
 * @returns {{attackBonus: number, deedDie: (string|undefined)}}
 */
function splitAttackBonus (text) {
  return parseDeedAttackBonus(String(text ?? '')) ?? { attackBonus: parseInt(text) || 0, deedDie: undefined }
}

/**
 * An actor's grapple numbers, in the lib's `GrappleParticipant` shape without
 * `size`, which depends on the pairing.
 *
 * A character's flat bonus is the class attack bonus plus the sheet's melee
 * adjustment, without Strength: the grapple adds the higher of Strength and
 * Agility itself. A monster has no separate attack bonus on its sheet, so its
 * best melee attack stands in for it, and it adds its hit dice instead of an
 * ability modifier.
 *
 * @param {Actor} actor
 * @returns {Object}
 */
export function grappleParticipant (actor) {
  const { details, attributes, abilities } = actor.system
  const adjustment = parseInt(details.attackHitBonus?.melee?.adjustment) || 0
  let bonus = splitAttackBonus(details.attackBonus)
  if (actor.type === 'NPC') {
    const attacks = actor.items
      .filter(item => item.type === 'weapon' && item.system.melee !== false)
      .map(item => splitAttackBonus(String(item.system.toHit ?? '').replaceAll('@ab', details.attackBonus)))
    if (attacks.length) bonus = attacks.reduce((best, attack) => attack.attackBonus > best.attackBonus ? attack : best)
  }
  const participant = {
    attackBonus: bonus.attackBonus + adjustment,
    actionDie: normalizeLibDie(attributes.actionDice?.value),
    strengthMod: parseInt(abilities.str?.mod) || 0,
    agilityMod: parseInt(abilities.agl?.mod) || 0
  }
  if (bonus.deedDie) participant.deedDie = bonus.deedDie
  // '2d8+6' is 2 hit dice; a bare 'd4' is 1
  if (actor.type === 'NPC') {
    const hitDice = String(attributes.hitDice?.value ?? '').trim()
    participant.hitDice = /^d\d/i.test(hitDice) ? 1 : (parseInt(hitDice) || 0)
  }
  return participant
}

/**
 * How many times the defender's size the attacker is, guessed from the
 * tokens' footprints. 1 when it isn't at least twice as large.
 * @param {TokenDocument|null} attackerToken
 * @param {TokenDocument|null} defenderToken
 * @returns {number}
 */
export function tokenSizeMultiple (attackerToken, defenderToken) {
  const size = token => Math.max(Number(token?.width) || 1, Number(token?.height) || 1)
  return Math.max(1, Math.floor(size(attackerToken) / size(defenderToken)))
}

/**
 * Whether the actor carries a held status. Reads the live effects: DCC's
 * `applyActiveEffects` override never fills `actor.statuses`.
 * @param {Actor} actor
 * @returns {boolean}
 */
function isPinned (actor) {
  return [...(actor.effects ?? [])].some(effect =>
    !effect.disabled && PINNED_STATUSES.some(status => effect.statuses?.has?.(status)))
}

/**
 * Ask for what the system can't know: whether this is a grapple or an attempt
 * to break free, the action die, the size difference and any situational
 * modifiers. A grapple is an attack roll, so `maneuverBonus` (from a charge or
 * a mount) is filled in for the attacker.
 * @returns {Promise<{breakFree: boolean, actionDie: string, sizeMultiple: number, attackerModifier: number, defenderModifier: number}|null>}
 *   null when cancelled
 */
async function promptGrapple ({ actor, defenderName, dice, actionDie, sizeMultiple, breakFree, maneuverBonus }) {
  const esc = foundry.utils.escapeHTML
  const t = key => esc(game.i18n.localize(key))
  const option = (value, label, selected) => `<option value="${esc(String(value))}"${selected ? ' selected' : ''}>${label}</option>`
  const group = (name, label, field) =>
    `<div class="form-group"><label for="dcc-grapple-${name}">${label}</label><div class="form-fields">${field}</div></div>`
  const select = (name, options) => `<select id="dcc-grapple-${name}" name="${name}">${options.join('')}</select>`
  const number = (name, value = 0) => `<input id="dcc-grapple-${name}" name="${name}" type="number" step="1" value="${value}">`

  const multiples = Array.from({ length: Math.max(MAX_SIZE_MULTIPLE, sizeMultiple) }, (_, i) => i + 1)
  const sizeOptions = multiples.map(multiple => option(multiple, multiple === 1
    ? t('DCC.GrappleSizeSame')
    : esc(game.i18n.format('DCC.GrappleSizeMultiple', { multiple, bonus: ensurePlus(getGrappleSizeBonus(multiple, 1)) })),
  multiple === sizeMultiple))
  const situationalLabel = name => esc(game.i18n.format('DCC.GrappleModifierFor', { name }))

  const content = [
    group('attempt', t('DCC.GrappleAttempt'), select('attempt', [
      option('grapple', t('DCC.Grapple'), !breakFree),
      option('breakFree', t('DCC.GrappleBreakFree'), breakFree)
    ])),
    group('actionDie', t('DCC.ActionDie'), select('actionDie', dice.map(die => option(die.formula, esc(die.label), die.formula === actionDie)))),
    group('sizeMultiple', t('DCC.GrappleSize'), select('sizeMultiple', sizeOptions)),
    group('attackerModifier', situationalLabel(actor.name), number('attackerModifier', maneuverBonus)),
    group('defenderModifier', situationalLabel(defenderName), number('defenderModifier'))
  ].join('')

  return foundry.applications.api.DialogV2.prompt({
    classes: ['dcc-grapple-dialog'],
    window: { title: game.i18n.format('DCC.GrappleTitle', { name: actor.name, target: defenderName }) },
    content,
    ok: {
      label: game.i18n.localize('DCC.Roll'),
      callback: (event, button) => {
        const fields = button.form.elements
        return {
          breakFree: fields.attempt.value === 'breakFree',
          actionDie: fields.actionDie.value,
          sizeMultiple: parseInt(fields.sizeMultiple.value) || 1,
          attackerModifier: parseInt(fields.attackerModifier.value) || 0,
          defenderModifier: parseInt(fields.defenderModifier.value) || 0
        }
      }
    },
    rejectClose: false
  })
}

/**
 * Roll one side's dice in Foundry. The flat part is the lib's own modifier
 * list, so the roll's total and the lib's agree.
 * @returns {Promise<Roll>}
 */
async function rollSide (participant, flat) {
  const deed = participant.deedDie ? ` + 1${participant.deedDie}` : ''
  const roll = new Roll(`1${participant.actionDie}${deed} ${flat < 0 ? '-' : '+'} ${Math.abs(flat)}`)
  await roll.evaluate()
  return roll
}

/** The lib's modifier lines with localized labels and the situational part split out. */
function displayModifiers (modifiers, situational) {
  const lines = modifiers.map(mod => mod.source === 'attack-bonus' ? { ...mod, value: mod.value - situational } : mod)
  if (situational) lines.push({ source: 'situational', value: situational })
  return lines.map(mod => ({ ...mod, label: game.i18n.localize(MODIFIER_LABEL_KEYS[mod.source] ?? mod.source) }))
}

/** The outcome line and, for a new pin, the rules note under it. */
function outcomeHtml ({ breakFree, won, name, target }) {
  const names = { name: foundry.utils.escapeHTML(name), target: foundry.utils.escapeHTML(target) }
  const key = breakFree
    ? (won ? 'DCC.GrappleBrokeFree' : 'DCC.GrappleStillPinned')
    : (won ? 'DCC.GrapplePinned' : 'DCC.GrappleFailed')
  const note = won && !breakFree ? `<p class="grapple-note">${game.i18n.format('DCC.GrapplePinnedNote', names)}</p>` : ''
  return `<p class="grapple-outcome"><strong>${game.i18n.format(key, names)}</strong></p>${note}`
}

/**
 * Grapple the one targeted token, or try to break free of it.
 * @param {Actor} actor - the creature making the attempt
 * @param {Object} [options]
 * @param {Token} [options.target] - target token; defaults to the user's one target
 * @param {TokenDocument} [options.token] - the attacker's token
 * @returns {Promise<ChatMessage|null>} null when there's no valid target or the dialog is cancelled
 */
export function rollGrapple (actor, options = {}) {
  return withRollErrorBoundary('rollGrapple', game.i18n.localize('DCC.Grapple'), async () => {
    const targets = options.target ? [options.target] : [...(game.user.targets ?? [])]
    const target = targets[0]
    const defender = target?.actor
    if (targets.length !== 1 || !['Player', 'NPC'].includes(defender?.type) || defender === actor) {
      ui.notifications.warn(game.i18n.localize('DCC.GrappleNeedsTarget'))
      return null
    }
    const defenderToken = target.document ?? target
    const defenderName = defenderToken.name || defender.name
    const attackerToken = getAttackerTokenDoc(actor, options)

    const attackerSide = grappleParticipant(actor)
    const defenderSide = grappleParticipant(defender)

    // Same action-die budget as a weapon attack; the defender's roll is a
    // response and spends nothing.
    let plan = planActionDie(actor, 'attack')
    const warning = noEligibleActionDieWarning(plan, 'attack')
    if (warning) ui.notifications.warn(warning)
    const plannedDie = plan?.choice?.index > 0 ? slotRollFormula(plan.choice.slot) : `1${attackerSide.actionDie}`
    const dice = [...((plan && actionDicePresetsFromPlan(plan)) || actor.getActionDice({ forAction: 'attack' }))]
    if (!dice.some(die => die.formula === plannedDie)) dice.unshift({ label: plannedDie, formula: plannedDie })

    const choice = await promptGrapple({
      actor,
      defenderName,
      dice,
      actionDie: plannedDie,
      sizeMultiple: tokenSizeMultiple(attackerToken, defenderToken),
      breakFree: isPinned(actor),
      maneuverBonus: chargeAttackBonus(actor, true) + mountedAttackBonus(actor, true, defender)
    })
    if (!choice) return null

    attackerSide.actionDie = normalizeLibDie(choice.actionDie)
    attackerSide.size = choice.sizeMultiple
    attackerSide.attackBonus += choice.attackerModifier
    defenderSide.size = 1
    defenderSide.attackBonus += choice.defenderModifier

    // Price both sides first (dice don't affect the modifiers), then roll in
    // Foundry and replay the naturals through the lib for the verdict.
    const flatTotal = modifiers => modifiers.reduce((sum, mod) => sum + mod.value, 0)
    const priced = resolveGrapple(attackerSide, defenderSide, () => 0)
    const attackerRoll = await rollSide(attackerSide, flatTotal(priced.modifiers))
    const defenderRoll = await rollSide(defenderSide, flatTotal(priced.defenderModifiers))
    const naturals = [...attackerRoll.dice, ...defenderRoll.dice].map(die => die.total)
    const result = resolveGrapple(attackerSide, defenderSide, () => naturals.shift())

    const faces = parseInt(attackerSide.actionDie.slice(1))
    plan = reconcilePlannedActionDie(plan, faces, { defaultFaces: parseInt(normalizeLibDie(plannedDie).slice(1)) })
    const actionDiceLine = formatActionDiceChatLine(await spendPlannedActionDie(plan))

    const heading = game.i18n.localize('DCC.ModifierBreakdown')
    const sideHtml = async (name, roll, modifiers) =>
      `<section class="grapple-side"><h4>${foundry.utils.escapeHTML(name)}</h4>${await roll.render()}${buildModifierBreakdownHtml(modifiers, heading)}</section>`
    const attackerName = attackerToken?.name || actor.name
    const modifiers = displayModifiers(result.modifiers, choice.attackerModifier)
    const defenderModifiers = displayModifiers(result.defenderModifiers, choice.defenderModifier)
    const content = '<div class="dcc chat-card dcc-grapple-card">' +
      outcomeHtml({ breakFree: choice.breakFree, won: result.attackerWins, name: attackerName, target: defenderName }) +
      await sideHtml(attackerName, attackerRoll, modifiers) +
      await sideHtml(defenderName, defenderRoll, defenderModifiers) +
      (actionDiceLine ? `<div class="dcc-action-dice-line">${actionDiceLine}</div>` : '') +
      '</div>'

    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor: game.i18n.localize(choice.breakFree ? 'DCC.GrappleBreakFree' : 'DCC.Grapple'),
      content,
      rolls: [attackerRoll, defenderRoll],
      flags: {
        'dcc.RollType': 'Grapple',
        'dcc.isGrappleCheck': true,
        'dcc.libResult': { ...result, modifiers, defenderModifiers, breakFree: choice.breakFree }
      }
    }
    ChatMessage.applyMode(messageData, game.settings.get('core', 'messageMode'))
    return ChatMessage.create(messageData)
  })
}
