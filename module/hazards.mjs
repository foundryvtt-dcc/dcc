/* global CONFIG, ChatMessage, Roll, console, foundry, fromUuid, game, ui */

/**
 * Falling and catching fire (DCC core rulebook p. 96, issue #973).
 *
 * - **Falling** rolls the damage for a distance and counts the broken bones.
 *   Each bone offers the player's choice of a permanent Strength or Agility loss.
 * - **On fire** is core's `burning` status effect. Its damage and the DC to
 *   put it out are on the effect's `flags.dcc.fire` when they aren't the
 *   defaults. At the start of the creature's turn a card offers the two ways
 *   the round can go.
 *
 * The rules come from the lib (`calculateFallingDamage`, `processFireRound`).
 * Damage goes through the same card path as weapon damage: applied at once
 * with `autoApplyDamage` on, otherwise by a button on the card.
 *
 * Tier (docs/dev/RULES_AUTOMATION.md): someone declares the fall or the fire,
 * so the dice are certain. The per-turn card is an Offer behind
 * `burningPrompt`; with it off, the card is a note without buttons.
 */

import { calculateFallingDamage, createOnFireState, processFireRound } from './vendor/dcc-core-lib/index.js'
import { logAbilityChange } from './ability-score-log.js'
import { applyAutomatedCardDamage, canApplyCardDamage } from './auto-apply-damage.mjs'
import { hasStatus } from './charge.mjs'
import { isActorDefeated } from './defeated.mjs'
import { executeAsGM, isActiveGM, registerSocketHandler } from './socket.mjs'
import { wantsModifierDialog } from './utilities.js'

export const BURNING_STATUS = 'burning'
export const HAZARD_ACTION = 'dcc.hazardCard'

/** Abilities a broken bone can cost. */
const BONE_ABILITIES = ['str', 'agl']

/** Card ids the GM is acting on right now, so a double-click counts once. */
const cardsBusy = new Set()

const escapeHTML = text => foundry.utils.escapeHTML(String(text))

/** A dialog row with one input. */
function field (name, label, attributes) {
  return `<div class="form-group"><label for="dcc-hazard-${name}">${escapeHTML(game.i18n.localize(label))}</label>` +
    `<div class="form-fields"><input id="dcc-hazard-${name}" name="${name}" ${attributes}></div></div>`
}

/**
 * Post a card whose damage roll is owed to `actor`, and apply the damage right
 * away when the world does that.
 * @returns {Promise<ChatMessage>}
 */
async function postDamageCard (actor, { text, roll, hazard, flags = {} }) {
  const messageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<p>${text}</p>${roll ? await roll.render() : ''}`,
    rolls: roll ? [roll] : [],
    flags: {
      dcc: {
        ...flags,
        ...(roll ? { isHazard: true, automated: true, hitsTarget: true, targetUuid: actor.uuid, hazard } : {})
      }
    }
  }
  ChatMessage.applyMode(messageData, game.settings.get('core', 'messageMode'))
  const message = await ChatMessage.create(messageData)
  if (roll) await applyAutomatedCardDamage(message)
  return message
}

// -- Falling ----------------------------------------------------------------

/** Ask how far the actor falls. Null when cancelled. */
async function promptFall (actor) {
  return foundry.applications.api.DialogV2.prompt({
    classes: ['dcc-hazard-dialog'],
    window: { title: game.i18n.format('DCC.FallTitle', { name: actor.name }) },
    content: field('distance', 'DCC.FallDistance', 'type="number" min="0" step="5" value="10" autofocus'),
    ok: {
      label: game.i18n.localize('DCC.Roll'),
      callback: (event, button) => Number(button.form.elements.distance.value) || 0
    },
    rejectClose: false
  })
}

/**
 * Roll the damage from a fall and post it.
 * @param {Actor} actor
 * @param {number} [distance] - feet fallen; asked for when left out
 * @returns {Promise<ChatMessage|null>} null when cancelled
 */
export async function rollFall (actor, distance) {
  distance ??= await promptFall(actor)
  if (!Number.isFinite(distance)) return null

  // The lib says how many dice and reads the bones; Foundry rolls them.
  const count = calculateFallingDamage(distance, () => 1).diceResults.length
  const names = { name: escapeHTML(actor.name), distance }
  if (!count) return postDamageCard(actor, { text: game.i18n.format('DCC.FallNoDamage', names) })

  const roll = new Roll(`${count}d6`, {}, { dcc: { isDamageRoll: true } })
  await roll.evaluate()
  const naturals = roll.dice[0].results.map(die => die.result)
  const { damage, permanentLoss } = calculateFallingDamage(distance, () => naturals.shift())
  let text = game.i18n.format('DCC.FallDamage', { ...names, damage })
  if (permanentLoss) text += ` ${game.i18n.format('DCC.FallBrokenBones', { count: permanentLoss })}`
  // Only characters track ability scores
  const bones = actor.type === 'Player' ? permanentLoss : 0
  return postDamageCard(actor, { text, roll, hazard: { bones, lost: [] } })
}

// -- On fire ----------------------------------------------------------------

function burningEffect (actor) {
  return [...(actor?.effects ?? [])].find(effect => !effect.disabled && effect.statuses?.has?.(BURNING_STATUS))
}

/** The lib's fire state for a burning actor. */
function fireState (actor) {
  const { damage, dc } = burningEffect(actor)?.flags?.dcc?.fire ?? {}
  return createOnFireState({ damageDie: damage, extinguishDC: dc })
}

/**
 * Set the actor on fire, asking how fierce the fire is, or put it out.
 * @param {Actor} actor
 */
export async function toggleBurning (actor) {
  if (hasStatus(actor, BURNING_STATUS)) return actor.toggleStatusEffect(BURNING_STATUS, { active: false })

  const { damageDie, extinguishDC } = createOnFireState()
  const fire = await foundry.applications.api.DialogV2.prompt({
    classes: ['dcc-hazard-dialog'],
    window: { title: game.i18n.format('DCC.BurningTitle', { name: actor.name }) },
    content: field('damage', 'DCC.BurningDamagePerRound', `type="text" pattern="\\d*d\\d+" value="${damageDie}"`) +
      field('dc', 'DCC.BurningDC', `type="number" min="1" step="1" value="${extinguishDC}"`),
    ok: {
      label: game.i18n.localize('DCC.BurningIgnite'),
      callback: (event, button) => {
        const { damage, dc } = button.form.elements
        return {
          damage: /^[1-9]?\d*d[1-9]\d*$/i.test(damage.value.trim()) ? damage.value.trim().toLowerCase() : damageDie,
          dc: parseInt(dc.value) || extinguishDC
        }
      }
    },
    rejectClose: false
  })
  if (!fire) return
  await actor.toggleStatusEffect(BURNING_STATUS, { active: true })
  await burningEffect(actor)?.update({ 'flags.dcc.fire': fire })
  // In combat the first card comes with the creature's next turn
  if (!inCombat(actor)) await postBurningCard(actor)
}

function inCombat (actor) {
  return [...(game.combats ?? [])].some(combat => combat.started && combat.combatants.some(combatant => combatant.actor === actor))
}

/** Post the card for one round of burning. */
async function postBurningCard (actor, hidden = false) {
  const { damageDie, extinguishDC } = fireState(actor)
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<p>${game.i18n.format('DCC.BurningCard', { name: escapeHTML(actor.name), damage: damageDie, dc: extinguishDC })}</p>`,
    ...(hidden ? { whisper: ChatMessage.getWhisperRecipients('GM').map(user => user.id) } : {}),
    flags: { dcc: { burning: { actorUuid: actor.uuid, damage: damageDie, dc: extinguishDC, offer: game.settings.get('dcc', 'burningPrompt') } } }
  })
}

/**
 * `updateCombat` handler: the active GM posts the card when a burning
 * creature's turn starts. Stepping the tracker back is a correction.
 * @param {Combat} combat
 * @param {object} changed - the update diff
 * @param {object} [options] - the update options
 */
export async function onUpdateCombatForBurning (combat, changed, options = {}) {
  try {
    if (!isActiveGM() || options.direction === -1 || !combat.started) return
    if (!('turn' in changed) && !('round' in changed)) return
    const combatant = combat.combatant
    const actor = combatant?.actor
    if (!hasStatus(actor, BURNING_STATUS) || isActorDefeated(actor)) return
    await postBurningCard(actor, !!(combatant.hidden || combatant.token?.hidden))
  } catch (err) {
    console.error('DCC | burning card failed', err)
  }
}

/** Whether this card's round of burning is already in the chat log. */
function roundRolled (message) {
  return game.messages.some(other => other.getFlag('dcc', 'burningRound') === message.id)
}

/**
 * Resolve one round of burning.
 * @param {Actor} actor
 * @param {object} [options]
 * @param {boolean} [options.extinguish] - spend the round trying to put it out
 * @param {string} [options.messageId] - the card the round was rolled from
 * @param {boolean} [options.showModifierDialog] - for the Reflex save
 * @returns {Promise<ChatMessage|null>} null when the save was cancelled
 */
export async function rollBurningRound (actor, { extinguish = false, messageId = '', showModifierDialog = false } = {}) {
  const state = fireState(actor)
  const flags = { burningRound: messageId }
  const name = escapeHTML(actor.name)

  // The sheet's own save, so its modifiers and dialog apply. The lib gets the
  // natural and everything else as the bonus.
  let natural = 0
  let bonus = 0
  if (extinguish) {
    const save = await actor.rollSavingThrow('ref', { dc: state.extinguishDC, showModifierDialog })
    if (!save) return null
    natural = save.dice[0]?.total ?? save.total
    bonus = save.total - natural
    const { extinguished } = processFireRound(state, true, bonus, () => natural)
    if (extinguished) {
      await actor.toggleStatusEffect(BURNING_STATUS, { active: false })
      return postDamageCard(actor, { text: game.i18n.format('DCC.BurningOut', { name }), flags })
    }
  }

  const roll = new Roll(state.damageDie, {}, { dcc: { isDamageRoll: true } })
  await roll.evaluate()
  const naturals = [...(extinguish ? [natural] : []), roll.total]
  const { damage } = processFireRound(state, extinguish, bonus, () => naturals.shift())
  const message = await postDamageCard(actor, {
    text: game.i18n.format('DCC.BurningDamage', { name, damage }),
    roll,
    hazard: { bones: 0, lost: [] },
    flags
  })
  if (!inCombat(actor)) await postBurningCard(actor)
  return message
}

// -- Card buttons -----------------------------------------------------------

/**
 * GM-side handler for a damage card's buttons: apply its damage once, or one
 * broken bone's ability loss. The target and amounts come from the card, never
 * from the payload.
 * @param {{messageId: string, choice: string}} payload - `damage`, `str` or `agl`
 * @param {string} [userId] - requesting user id, stamped by the server
 */
export async function hazardCardHandler ({ messageId, choice } = {}, userId) {
  const message = game.messages?.get(messageId)
  const hazard = message?.getFlag('dcc', 'hazard')
  if (!hazard || cardsBusy.has(messageId) || !canApplyCardDamage(message, game.users?.get(userId))) return
  cardsBusy.add(messageId)
  try {
    const actor = await fromUuid(message.getFlag('dcc', 'targetUuid'))
    if (!actor) return
    if (choice === 'damage') {
      const damage = message.rolls.find(roll => roll.options?.dcc?.isDamageRoll)?.total
      if (message.getFlag('dcc', 'damageApplied') || !(damage > 0)) return
      await message.setFlag('dcc', 'damageApplied', true)
      await actor.applyDamage(damage, 1)
    } else if (BONE_ABILITIES.includes(choice) && hazard.lost.length < hazard.bones) {
      await message.update({ 'flags.dcc.hazard.lost': [...hazard.lost, choice] })
      await logAbilityChange(actor, {
        ability: choice,
        change: -1,
        maxChange: -1,
        type: 'otherPermanent',
        source: game.i18n.localize('DCC.FallBrokenBoneSource')
      }, { announce: false })
    }
  } catch (err) {
    console.error('DCC | hazard card failed', err)
  } finally {
    cardsBusy.delete(messageId)
  }
}

/** Register the GM-side handler. Call once at ready. */
export function registerHazardCardHandler () {
  registerSocketHandler(HAZARD_ACTION, hazardCardHandler)
}

function addButton (row, action, label, { disabled, onClick }) {
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset.action = action
  button.textContent = label
  button.disabled = disabled
  button.addEventListener('click', async event => {
    button.disabled = true
    await onClick(event, button)
  })
  row.append(button)
}

/** The damage and broken-bone buttons, and the points already lost. */
function renderDamageButtons (message, hazard, row) {
  const disabled = !canApplyCardDamage(message, game.user)
  const add = (choice, label) => addButton(row, `hazard-${choice}`, label, {
    disabled,
    onClick: async (event, button) => {
      await executeAsGM(HAZARD_ACTION, { messageId: message.id, choice })
      // With no GM connected nothing happened (executeAsGM warned): allow a retry
      if (!game.users?.activeGM) button.disabled = false
    }
  })
  const abilityName = id => game.i18n.localize(CONFIG.DCC.abilities[id])

  if (!message.getFlag('dcc', 'damageApplied')) {
    const damage = message.rolls.find(roll => roll.options?.dcc?.isDamageRoll)?.total ?? 0
    add('damage', game.i18n.format('DCC.HazardTakeDamage', { damage }))
  }
  if (hazard.lost.length < hazard.bones) {
    for (const id of BONE_ABILITIES) add(id, game.i18n.format('DCC.FallLoseAbility', { ability: abilityName(id) }))
  }
  if (hazard.lost.length) {
    const lost = document.createElement('p')
    lost.className = 'dcc-hazard-lost'
    lost.textContent = game.i18n.format('DCC.FallAbilityLost', { abilities: hazard.lost.map(abilityName).join(', ') })
    row.before(lost)
  }
}

/** The two ways a round of burning can go. */
function renderBurningButtons (message, burning, row) {
  const actor = foundry.utils.fromUuidSync(burning.actorUuid, { strict: false })
  const disabled = !actor?.isOwner || roundRolled(message)
  const add = (extinguish, label) => addButton(row, extinguish ? 'burningExtinguish' : 'burningDamage', label, {
    disabled,
    onClick: async event => {
      const buttons = row.querySelectorAll('button')
      buttons.forEach(button => { button.disabled = true })
      try {
        const actor = await fromUuid(burning.actorUuid)
        if (roundRolled(message) || !hasStatus(actor, BURNING_STATUS)) {
          ui.notifications.warn(game.i18n.localize('DCC.BurningRoundDone'))
          return
        }
        await rollBurningRound(actor, { extinguish, messageId: message.id, showModifierDialog: extinguish && wantsModifierDialog(event) })
      } finally {
        const done = roundRolled(message)
        buttons.forEach(button => { button.disabled = done })
      }
    }
  })
  add(true, game.i18n.format('DCC.BurningExtinguish', { dc: burning.dc }))
  add(false, game.i18n.format('DCC.BurningKeepBurning', { damage: burning.damage }))
}

/**
 * `renderChatMessageHTML` handler: add the buttons to falling and burning cards.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function onRenderChatMessageHTMLForHazards (message, html) {
  const hazard = message?.getFlag?.('dcc', 'hazard')
  const burning = message?.getFlag?.('dcc', 'burning')
  const content = html?.querySelector?.('.message-content')
  if (!content || !message.isContentVisible || !(hazard || burning?.offer)) return
  const row = document.createElement('div')
  row.className = 'dcc-maneuver-actions'
  content.append(row)
  if (hazard) renderDamageButtons(message, hazard, row)
  else renderBurningButtons(message, burning, row)
  if (!row.childElementCount) row.remove()
}
