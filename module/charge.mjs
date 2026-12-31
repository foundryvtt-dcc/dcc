/* global console, foundry, game */

/**
 * Charge (DCC core rulebook p. 96, issue #973): +2 to melee attack rolls and -2 AC
 * until the charger's next turn, for a move of at least half its speed.
 *
 * A charge is the `charging` status effect, so the token shows it and anyone
 * who can edit the actor can end it. The effect itself carries the AC penalty
 * (`status-icons.js`); the attack bonus is its own line on each melee attack roll.
 * The numbers come from the lib's `getChargeModifiers`.
 *
 * Tier (docs/dev/RULES_AUTOMATION.md): the player declares the charge, so its
 * modifiers are certain and there is no setting. How far the charger moved is
 * not, so the attack card carries a note instead of a check. Only the combat
 * tracker says when the next turn starts; outside combat the charge lasts
 * until someone ends it.
 */

import { getChargeModifiers } from './vendor/dcc-core-lib/index.js'
import { isActiveGM } from './socket.mjs'
import { ensurePlus } from './utilities.js'

export const CHARGING_STATUS = 'charging'

/**
 * Whether an actor carries a status. Reads the live effects: DCC's
 * `applyActiveEffects` override never fills `actor.statuses`.
 * @param {Actor} actor
 * @param {string} status
 * @returns {boolean}
 */
export function hasStatus (actor, status) {
  return [...(actor?.effects ?? [])].some(effect => !effect.disabled && !!effect.statuses?.has?.(status))
}

/**
 * The attack roll bonus from charging, or 0. Missile attacks don't get it.
 * @param {Actor} actor
 * @param {boolean} isMelee
 * @returns {number}
 */
export function chargeAttackBonus (actor, isMelee) {
  return isMelee && hasStatus(actor, CHARGING_STATUS) ? getChargeModifiers(0).attackBonus : 0
}

/**
 * Start or end the actor's charge.
 * @param {Actor} actor
 * @param {boolean} [active] - defaults to the opposite of the current state
 */
export async function toggleCharge (actor, active = !hasStatus(actor, CHARGING_STATUS)) {
  return actor.toggleStatusEffect(CHARGING_STATUS, { active })
}

/**
 * The note for a charging actor's attack card, or null.
 * @param {Actor} actor
 * @param {string|number} [chargerSpeed] - speed the charge is measured by;
 *   a rider's is the mount's
 * @returns {string|null}
 */
export function chargeNote (actor, chargerSpeed) {
  if (!hasStatus(actor, CHARGING_STATUS)) return null
  const speed = parseInt(chargerSpeed) || 0
  const { attackBonus, acPenalty, minDistance } = getChargeModifiers(speed)
  return game.i18n.format(speed ? 'DCC.ChargeNote' : 'DCC.ChargeNoteNoSpeed', {
    attack: ensurePlus(attackBonus),
    ac: acPenalty,
    distance: minDistance
  })
}

/**
 * `renderChatMessageHTML` handler: add the recorded charge, mounted combat
 * and withdrawal notes under an attack card. Runs after the handlers that replace the card's content.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function renderManeuverNotes (message, html) {
  if (!message?.isContentVisible) return
  for (const flag of ['chargeNote', 'mountedNote', 'withdrawalNote']) {
    const note = message.getFlag?.('dcc', flag)
    if (!note) continue
    html?.querySelector?.('.message-content')
      ?.insertAdjacentHTML('beforeend', `<p class="dcc-effect-roll-note">${foundry.utils.escapeHTML(String(note))}</p>`)
  }
}

/** End a combatant's charge; a failure must not break the combat update. */
async function endCharge (combatant) {
  const actor = combatant?.actor
  if (!hasStatus(actor, CHARGING_STATUS)) return
  try {
    await toggleCharge(actor, false)
  } catch (err) {
    console.error(`DCC | could not end the charge of ${actor.name}`, err)
  }
}

/**
 * `updateCombat` handler: a charge ends when the charger's next turn starts.
 * Stepping the tracker back is a correction, not a new turn.
 * @param {Combat} combat
 * @param {object} changed - the update diff
 * @param {object} [options] - the update options
 */
export async function onUpdateCombatForCharge (combat, changed, options = {}) {
  if (!isActiveGM() || options.direction === -1) return
  if (!('turn' in changed) && !('round' in changed)) return
  await endCharge(combat.combatant)
}

/**
 * `deleteCombat` handler: no charge outlasts the encounter.
 * @param {Combat} combat
 */
export async function onDeleteCombatForCharge (combat) {
  if (!isActiveGM()) return
  for (const combatant of combat.combatants) await endCharge(combatant)
}
