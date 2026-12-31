/* global ChatMessage, CONFIG, CONST, foundry, game */

import {
  abilityScoreLogEnabled,
  getRecoveryClass,
  healAbilityLogEntry,
  isHealable,
  recoverLuckOvernight
} from './ability-score-log.js'
import { getHealingFromRest } from './vendor/dcc-core-lib/index.js'

/**
 * Night's Rest: everything that resets or recovers when a character sleeps
 * (#967). One click restores lost spells, resets the disapproval range,
 * heals a night's worth of logged ability loss and spent Luck, and
 * optionally applies natural healing. One chat card says what changed.
 */

/** Actors with a rest in flight, so a double-click can't rest twice */
const restingActors = new Set()

/**
 * Heal logged ability loss with rest, oldest entry first
 *
 * Never raises a score past its maximum: a score already there keeps its log
 * entries as they are instead of using them up. Luck is never included,
 * because lost Luck does not heal with rest (see `getRecoveryClass`).
 * @param {Object} actor     The actor resting
 * @param {number} points    Points each lowered ability recovers
 * @returns {Promise<Object>} Points recovered per ability id
 */
async function healAbilitiesWithRest (actor, points) {
  const recovered = {}
  const entries = [...(actor.system.abilityLog ?? [])]
    .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
  for (const { id, ability, type, change, healedAmount } of entries) {
    if (getRecoveryClass(type, actor, ability) !== 'rest' || !isHealable({ ability, type, change, healedAmount }, actor)) continue
    const score = () => parseInt(actor.system.abilities[ability]?.value) || 0
    const before = score()
    const lost = (parseInt(actor.system.abilities[ability]?.max) || 0) - before
    const heal = Math.min(points - (recovered[ability] ?? 0), lost)
    if (heal <= 0) continue
    await healAbilityLogEntry(actor, id, { points: heal, announce: false })
    const healed = score() - before
    if (healed > 0) recovered[ability] = (recovered[ability] ?? 0) + healed
  }
  return recovered
}

/**
 * Natural healing over one or more nights or days of rest: hit points, and
 * logged ability loss at the same rate (core book, Healing). Spells,
 * disapproval and spent Luck are left to `restOvernight`.
 *
 * Ability scores need the Ability Score Log, because nothing else says what
 * was lost. They heal first, so hit points regained with Stamina count
 * towards the maximum.
 *
 * @param {Object} actor      The actor resting
 * @param {string} restType   'active-adventure' (a night's rest) or 'bed-rest' (a day of bed rest)
 * @param {Object} [options]
 * @param {number|string} [options.days=1]   Nights or days of rest
 * @returns {Promise<Object|null>} Points recovered per ability id, or null
 *   when a rest for this actor is already running
 */
export async function healNaturally (actor, restType, { days = 1 } = {}) {
  if (restingActors.has(actor.id)) return null
  restingActors.add(actor.id)
  try {
    const nights = Math.max(1, parseInt(days) || 1)
    const abilities = abilityScoreLogEnabled()
      ? await healAbilitiesWithRest(actor, getHealingFromRest(restType) * nights)
      : {}
    await announceRest(actor, { abilities, spells: [] }, restType === 'bed-rest' ? 'DCC.NaturalHealingBedRest' : undefined)
    await actor.applyNaturalHealing(restType, { days: nights })
    return abilities
  } finally {
    restingActors.delete(actor.id)
  }
}

/**
 * Rest one actor for a night
 *
 * Lost spells and the disapproval range need no record, so they always
 * reset. Ability loss and Luck recover against the Ability Score Log, one
 * point per ability (Luck at the class's own rate), and are skipped when the
 * log is off because nothing says what was lost.
 *
 * @param {Object} actor     The actor resting
 * @param {Object} [options]
 * @param {boolean} [options.naturalHealing=true]  Also heal a night's hit points
 * @param {boolean} [options.announce=true]        Post the summary chat card
 * @returns {Promise<Object|null>} `{ changed, spells, disapproval, abilities,
 *   luck, hp, subdual }`, or null when a rest for this actor is already running
 */
export async function restOvernight (actor, { naturalHealing = true, announce = true } = {}) {
  if (restingActors.has(actor.id)) return null
  restingActors.add(actor.id)
  try {
    const result = { changed: false, spells: [], disapproval: null, abilities: {}, luck: 0, hp: 0, subdual: 0 }

    const lostSpells = actor.items.filter(item => item.type === 'spell' && item.system.lost)
    if (lostSpells.length) {
      await actor.updateEmbeddedDocuments('Item', lostSpells.map(item => ({ _id: item.id, 'system.lost': false })))
      result.spells = lostSpells.map(item => item.name)
    }

    const disapproval = parseInt(actor.system.class?.disapproval) || 0
    if (disapproval > 1) {
      await actor.update({ 'system.class.disapproval': 1 })
      result.disapproval = disapproval
    }

    if (abilityScoreLogEnabled()) {
      result.abilities = await healAbilitiesWithRest(actor, getHealingFromRest('active-adventure'))
      const luck = await recoverLuckOvernight(actor, { announce: false })
      if (luck.status === 'recovered') result.luck = luck.restored
    }

    // The summary goes first so the healing card reads as part of the rest
    const summarised = Boolean(result.spells.length || result.disapproval ||
      Object.keys(result.abilities).length || result.luck)
    if (announce && summarised) await announceRest(actor, result)

    if (naturalHealing) {
      const hp = actor.system.attributes.hp
      const before = Number(hp.value) || 0
      const subdualBefore = Number(hp.subdual) || 0
      if (before < (Number(hp.max) || 0) || subdualBefore > 0) {
        await actor.applyNaturalHealing('active-adventure')
        // Healing at full hit points still clears subdual damage
        result.hp = (Number(actor.system.attributes.hp.value) || 0) - before
        result.subdual = subdualBefore - (Number(actor.system.attributes.hp.subdual) || 0)
      }
    }

    result.changed = Boolean(summarised || result.hp || result.subdual)
    return result
  } finally {
    restingActors.delete(actor.id)
  }
}

/**
 * Post the rest summary card, if there is anything to report
 * Natural healing posts its own healing card, so it is not repeated here.
 * @param {Object} actor    The actor that rested
 * @param {Object} result   What the rest changed (`restOvernight`'s result shape)
 * @param {string} [headlineKey]  Localization key of the headline
 * @returns {Promise}
 */
async function announceRest (actor, result, headlineKey = 'DCC.NightsRestSummary') {
  const escape = foundry.utils.escapeHTML
  const list = game.i18n.getListFormatter({ type: 'conjunction' })
  const lines = []
  if (result.spells.length) {
    lines.push(game.i18n.format('DCC.NightsRestSpells', { spells: escape(list.format(result.spells)) }))
  }
  if (result.disapproval) {
    lines.push(game.i18n.format('DCC.NightsRestDisapproval', { range: result.disapproval }))
  }
  const abilities = Object.entries(result.abilities).map(([ability, points]) =>
    game.i18n.format('DCC.NightsRestAbility', {
      ability: game.i18n.localize(CONFIG.DCC.abilities[ability] ?? ability),
      points
    }))
  if (result.luck) {
    abilities.push(game.i18n.format('DCC.NightsRestAbility', {
      ability: game.i18n.localize(CONFIG.DCC.abilities.lck),
      points: result.luck
    }))
  }
  if (abilities.length) {
    lines.push(game.i18n.format('DCC.NightsRestAbilities', { abilities: list.format(abilities) }))
  }
  if (!lines.length) return
  const headline = game.i18n.localize(headlineKey)
  return CONFIG.ChatMessage.documentClass.create({
    user: game.user.id,
    speaker: ChatMessage.getSpeaker({ actor }),
    style: CONST.CHAT_MESSAGE_STYLES.EMOTE,
    content: `<div class="dcc ability-change-card nights-rest-card"><div class="headline"><i class="fas fa-moon" inert></i> ${headline}</div><ul>` +
      lines.map(line => `<li>${line}</li>`).join('') + '</ul></div>',
    flags: { 'dcc.isNightsRest': true }
  })
}

/**
 * Ask what a Night's Rest should include
 * @param {string} hint   Localized sentence saying who is resting
 * @returns {Promise<{naturalHealing: boolean}|null>} null when dismissed
 */
export async function promptNightsRest (hint) {
  const result = await foundry.applications.api.DialogV2.prompt({
    window: { title: game.i18n.localize('DCC.NightsRest') },
    content: `<p>${hint}</p><p>${game.i18n.localize('DCC.NightsRestIncludes')}</p>` +
      '<div class="form-group"><label for="nights-rest-healing">' +
      `${game.i18n.localize('DCC.NightsRestNaturalHealing')}</label>` +
      '<input id="nights-rest-healing" type="checkbox" name="naturalHealing" checked></div>',
    ok: {
      label: game.i18n.localize('DCC.NightsRest'),
      icon: 'fas fa-moon',
      callback: (event, button) => ({ naturalHealing: button.form.elements.naturalHealing.checked })
    },
    rejectClose: false
  })
  return result || null
}
