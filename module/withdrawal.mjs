/* global ChatMessage, foundry, fromUuid, game, ui */

/**
 * Withdrawing from melee (DCC core rulebook p. 95, issue #973): each opponent
 * in melee with the creature that withdraws gets a single free attack.
 *
 * Withdrawing posts a card with one button per opponent. The button rolls an
 * ordinary weapon attack against the withdrawing token, without spending an
 * action die, so criticals, fumbles, deeds and damage all work as usual.
 *
 * Tier (docs/dev/RULES_AUTOMATION.md): someone declares the withdrawal, but
 * who is in melee is only inferred from the tokens, so each attack is an
 * Offer. Nothing is posted unasked, so there is no setting. Which attacks were
 * taken is read from the attack cards themselves: deleting one frees its button.
 */

import { isActorDefeated } from './defeated.mjs'
import { wantsModifierDialog } from './utilities.js'
import { getAttackerTokenDoc, measureTokenDistance } from './weapon-range.mjs'

/**
 * The tokens in melee with a token: visible, undefeated ones of the opposing
 * disposition within one space, plus whatever the user has targeted (for
 * reach, or for sides the dispositions don't show).
 * @param {TokenDocument|null} token
 * @param {Actor} actor - the withdrawing actor
 * @returns {TokenDocument[]}
 */
export function engagedOpponents (token, actor) {
  const canFight = doc => ['Player', 'NPC'].includes(doc?.actor?.type) && doc.actor !== actor && !isActorDefeated(doc.actor)
  const reach = game.canvas?.dimensions?.distance ?? 0
  const adjacent = token
    ? (game.canvas?.tokens?.placeables ?? []).map(placeable => placeable.document).filter(doc =>
        doc !== token && !doc.hidden &&
        doc.disposition * token.disposition === -1 && // friendly against hostile
        measureTokenDistance(token, doc) <= reach)
    : []
  const targeted = [...(game.user.targets ?? [])].map(target => target.document)
  return [...new Set([...adjacent, ...targeted])].filter(canFight)
}

/**
 * Post the card that offers each opponent its free attack.
 * @param {Actor} actor
 * @returns {Promise<ChatMessage>}
 */
export async function withdraw (actor) {
  const token = getAttackerTokenDoc(actor)
  const name = token?.name || actor.name
  const opponents = engagedOpponents(token, actor).map(doc => ({ uuid: doc.uuid, name: doc.name }))
  const key = opponents.length ? 'DCC.WithdrawCard' : 'DCC.WithdrawNoOpponents'
  return ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<p>${game.i18n.format(key, { name: foundry.utils.escapeHTML(name) })}</p>`,
    ...(token?.hidden ? { whisper: ChatMessage.getWhisperRecipients('GM').map(user => user.id) } : {}),
    flags: { dcc: { withdrawal: { uuid: token?.uuid ?? actor.uuid, name, opponents } } }
  })
}

/** Whether an opponent's free attack from this card is already in the chat log. */
function attackTaken (message, opponentUuid) {
  return game.messages.some(other => {
    const taken = other.getFlag('dcc', 'freeAttack')
    return taken?.messageId === message.id && taken.opponent === opponentUuid
  })
}

/**
 * The melee weapon for the free attack: the only one, or the user's pick.
 * Equipped weapons come first when there are any.
 * @returns {Promise<Item|null>} null when there is none or the dialog is cancelled
 */
async function chooseWeapon (actor, name) {
  const melee = actor.items.filter(item => item.type === 'weapon' && item.system.melee !== false)
  const equipped = melee.filter(item => item.system.equipped)
  const weapons = equipped.length ? equipped : melee
  if (!weapons.length) ui.notifications.warn(game.i18n.format('DCC.WithdrawNoWeapon', { name }))
  if (weapons.length < 2) return weapons[0] ?? null

  const esc = foundry.utils.escapeHTML
  const options = weapons.map(weapon => `<option value="${weapon.id}">${esc(weapon.name)}</option>`).join('')
  const id = await foundry.applications.api.DialogV2.prompt({
    classes: ['dcc-free-attack-dialog'],
    window: { title: game.i18n.format('DCC.WithdrawFreeAttack', { name }) },
    content: `<div class="form-group"><label for="dcc-free-attack-weapon">${esc(game.i18n.localize('DCC.Weapon'))}</label>` +
      `<div class="form-fields"><select id="dcc-free-attack-weapon" name="weapon">${options}</select></div></div>`,
    ok: {
      label: game.i18n.localize('DCC.Roll'),
      callback: (event, button) => button.form.elements.weapon.value
    },
    rejectClose: false
  })
  return weapons.find(weapon => weapon.id === id) ?? null
}

/**
 * Roll one opponent's free attack against the withdrawing token.
 * @param {ChatMessage} message - the withdrawal card
 * @param {string} opponentUuid
 * @param {boolean} [showModifierDialog]
 */
export async function rollFreeAttack (message, opponentUuid, showModifierDialog = false) {
  const { uuid, name, opponents } = message.getFlag('dcc', 'withdrawal')
  const opponentName = opponents.find(opponent => opponent.uuid === opponentUuid)?.name
  const [opponent, withdrawing] = await Promise.all([fromUuid(opponentUuid), fromUuid(uuid)])
  if (!opponent?.actor || !withdrawing) {
    ui.notifications.warn(game.i18n.localize('DCC.WithdrawTokenGone'))
    return
  }
  const weapon = await chooseWeapon(opponent.actor, opponentName)
  if (!weapon) return
  // Someone else may have rolled it while the dialog was open
  if (attackTaken(message, opponentUuid)) {
    ui.notifications.warn(game.i18n.format('DCC.WithdrawAttackTaken', { name: opponentName }))
    return
  }
  // A token off the viewed scene has no placeable, and an actor has no token
  const target = withdrawing.object ?? { document: withdrawing, actor: withdrawing.actor ?? withdrawing, name }
  await opponent.actor.rollWeaponAttack(weapon.id, {
    token: opponent,
    target,
    freeAttack: { messageId: message.id, opponent: opponentUuid, name },
    showModifierDialog
  })
}

/**
 * `renderChatMessageHTML` handler: add a button per opponent, for whoever
 * controls that opponent.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function onRenderChatMessageHTMLForWithdrawal (message, html) {
  const opponents = message?.getFlag?.('dcc', 'withdrawal')?.opponents
  if (!opponents?.length || !message.isContentVisible) return
  const row = document.createElement('div')
  row.className = 'dcc-maneuver-actions'
  for (const { uuid, name } of opponents) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.action = 'rollFreeAttack'
    button.dataset.opponentUuid = uuid
    button.textContent = game.i18n.format('DCC.WithdrawFreeAttack', { name })
    button.disabled = !foundry.utils.fromUuidSync(uuid, { strict: false })?.actor?.isOwner || attackTaken(message, uuid)
    button.addEventListener('click', async event => {
      button.disabled = true
      try {
        await rollFreeAttack(message, uuid, wantsModifierDialog(event))
      } finally {
        button.disabled = attackTaken(message, uuid)
      }
    })
    row.append(button)
  }
  html?.querySelector?.('.message-content')?.append(row)
}
