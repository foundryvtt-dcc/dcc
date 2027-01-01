/* global ChatMessage, console, foundry, fromUuid, game, Roll */

/**
 * Mounted combat (DCC core rulebook p. 87, issue #973).
 *
 * A rider carries the `mounted` status effect, which holds the +1 AC
 * (`status-icons.js`). Mounting from the sheet also records which token is
 * the mount, whether it is a warhorse and whether the rider is trained, on the
 * effect's `flags.dcc.mount`. The status alone (from the token HUD) gives the
 * AC, attack and damage rules; the rest needs the mount:
 *
 * - melee attacks get +1 against a target that isn't mounted
 * - a charge with a lance or spear doubles the weapon's damage die
 * - initiative uses the worse modifier of rider and mount
 * - a spooked mount posts a card with a button for the DC 10 check to stay
 *   mounted
 *
 * The rules come from the lib. Tier (docs/dev/RULES_AUTOMATION.md): the rider
 * declares everything the bonuses depend on. Whether lost hit points were a
 * wound that spooks the horse is inferred, so that is an Offer behind the
 * `mountSpookPrompt` setting, and being thrown is only described.
 */

import {
  checkHorseAttackSpook, checkHorseSpooked, getMountedChargeDamageMultiplier,
  getMountedCombatBonuses, getMountedInitiativeModifier, makeStayMountedCheck
} from './vendor/dcc-core-lib/index.js'
import { CHARGING_STATUS, hasStatus } from './charge.mjs'
import { HP_BEFORE_OPTION } from './morale.mjs'
import { isActiveGM } from './socket.mjs'
import { ensurePlus } from './utilities.js'
import { getAttackerTokenDoc, getFirstTargetDoc, measureTokenDistance } from './weapon-range.mjs'

export const MOUNTED_STATUS = 'mounted'

/** Only preselects the dialog's Warhorse box; the rider confirms it. */
const WARHORSE_NAME = /war\s?-?horse/i

/** The effect that carries an actor's mounted status, or undefined. */
function mountedEffect (actor) {
  return [...(actor?.effects ?? [])].find(effect => !effect.disabled && effect.statuses?.has?.(MOUNTED_STATUS))
}

/** The recorded mount: `{uuid, name, warhorse, trained, halfHPChecked}`, or undefined. */
function mountData (actor) {
  return mountedEffect(actor)?.flags?.dcc?.mount
}

/** The recorded mount's actor, or null when there is none or it is gone. */
function mountActor (actor) {
  const uuid = mountData(actor)?.uuid
  return uuid ? (foundry.utils.fromUuidSync(uuid, { strict: false }) ?? null) : null
}

/** The parts of the lib's `MountState` that the spook rules read. */
function mountState (mount, hp = {}) {
  return {
    horseType: mount.warhorse ? 'warhorse' : 'riding-horse',
    combatTrained: !!mount.warhorse,
    currentHP: hp.current ?? 0,
    maxHP: hp.max ?? 0,
    halfHPChecked: !!mount.halfHPChecked
  }
}

// -- Mounting ---------------------------------------------------------------

/**
 * Tokens the actor could be riding: NPCs on its scene, nearest first.
 * @param {Actor} actor
 * @returns {TokenDocument[]}
 */
function mountCandidates (actor) {
  const rider = getAttackerTokenDoc(actor)
  const distance = token => rider ? measureTokenDistance(rider, token) : 0
  return (game.canvas?.tokens?.placeables ?? [])
    .map(token => token.document)
    .filter(token => token?.actor?.type === 'NPC' && token.actor !== actor && (game.user.isGM || !token.hidden))
    .sort((a, b) => distance(a) - distance(b))
}

/**
 * Ask which token is the mount and what the system can't know about it.
 * @returns {Promise<{uuid: string, name: string, warhorse: boolean, trained: boolean}|null>}
 *   null when cancelled; an empty `uuid` when the mount has no token
 */
async function promptMount (actor) {
  const esc = foundry.utils.escapeHTML
  const t = key => esc(game.i18n.localize(key))
  const candidates = mountCandidates(actor)
  const target = getFirstTargetDoc(game.user.targets)
  const selected = candidates.includes(target) ? target : null
  const options = candidates.map(token =>
    `<option value="${esc(token.actor.uuid)}"${token === selected ? ' selected' : ''}>${esc(token.name)}</option>`)
  const trained = actor.getFlag('dcc', 'trainedRider') ?? actor.type === 'NPC'
  const checkbox = (name, label, checked) =>
    `<div class="form-group"><label for="dcc-mount-${name}">${label}</label><div class="form-fields"><input id="dcc-mount-${name}" name="${name}" type="checkbox"${checked ? ' checked' : ''}></div></div>`

  const content = '<div class="form-group"><label for="dcc-mount-mount">' + t('DCC.MountSelect') + '</label><div class="form-fields">' +
    `<select id="dcc-mount-mount" name="mount"><option value="">${t('DCC.MountNoToken')}</option>${options.join('')}</select></div></div>` +
    checkbox('warhorse', t('DCC.MountWarhorse'), WARHORSE_NAME.test(selected?.name ?? '')) +
    checkbox('trained', t('DCC.MountTrainedRider'), trained)

  return foundry.applications.api.DialogV2.prompt({
    classes: ['dcc-mount-dialog'],
    window: { title: game.i18n.format('DCC.MountTitle', { name: actor.name }) },
    content,
    render: (event, dialog) => {
      const form = dialog.element.querySelector('form') ?? dialog.element
      form.elements.mount.addEventListener('change', ({ target: select }) => {
        form.elements.warhorse.checked = WARHORSE_NAME.test(select.selectedOptions[0].text)
      })
    },
    ok: {
      label: game.i18n.localize('DCC.MountUp'),
      callback: (event, button) => {
        const { mount, warhorse, trained } = button.form.elements
        return {
          uuid: mount.value,
          name: mount.value ? mount.selectedOptions[0].text : '',
          warhorse: warhorse.checked,
          trained: trained.checked
        }
      }
    },
    rejectClose: false
  })
}

/**
 * Dismount, or ask for the mount and mount up.
 * @param {Actor} actor
 */
export async function toggleMounted (actor) {
  if (hasStatus(actor, MOUNTED_STATUS)) {
    return actor.toggleStatusEffect(MOUNTED_STATUS, { active: false })
  }
  const mount = await promptMount(actor)
  if (!mount) return
  await actor.setFlag('dcc', 'trainedRider', mount.trained)
  await actor.toggleStatusEffect(MOUNTED_STATUS, { active: true })
  if (mount.uuid) await mountedEffect(actor)?.update({ 'flags.dcc.mount': mount })
}

// -- Attacks and initiative -------------------------------------------------

/**
 * The attack roll bonus for a mounted attacker, or 0. It is the higher ground
 * modifier, which Table 4-1 gives to melee attacks only, and it needs a target
 * that isn't mounted.
 * @param {Actor} actor
 * @param {boolean} isMelee
 * @param {Actor} [target]
 * @returns {number}
 */
export function mountedAttackBonus (actor, isMelee, target) {
  if (!isMelee || !target || !hasStatus(actor, MOUNTED_STATUS) || hasStatus(target, MOUNTED_STATUS)) return 0
  return getMountedCombatBonuses().attackBonusVsUnmounted
}

/**
 * Whether this attack is a mounted charge that doubles the weapon's damage
 * die. A weapon that always doubles (`doubleIfMounted`) or has a damage
 * override is left as it is.
 * @param {Actor} actor
 * @param {Item} weapon
 * @returns {boolean}
 */
function doublesDamage (actor, weapon) {
  const { melee, doubleIfMounted, config } = weapon.system
  if (melee === false || doubleIfMounted || config?.damageOverride) return false
  const charging = hasStatus(actor, MOUNTED_STATUS) && hasStatus(actor, CHARGING_STATUS)
  return getMountedChargeDamageMultiplier(charging, weapon.name) > 1
}

/**
 * The weapon to attack with: a copy with its damage die doubled on a mounted
 * charge with a lance or spear, otherwise the weapon itself.
 * @param {Actor} actor
 * @param {Item} weapon
 * @returns {Item}
 */
export function mountedChargeWeapon (actor, weapon) {
  if (!doublesDamage(actor, weapon)) return weapon
  const changes = actor.type === 'Player' && weapon.system.damageWeapon
    ? { 'system.doubleIfMounted': true }
    : { 'system.damage': String(weapon.system.damage ?? '').replace(/^\s*\d*d\d+/i, die => `(${die.trim()})*2`) }
  return weapon.clone(changes, { keepId: true })
}

/**
 * The note for a mounted actor's attack card, or null.
 * @param {Actor} actor
 * @param {Item} weapon - the weapon as passed to {@link mountedChargeWeapon}
 * @param {boolean} hasTarget
 * @returns {string|null}
 */
export function mountedNote (actor, weapon, hasTarget) {
  const notes = []
  if (doublesDamage(actor, weapon)) notes.push(game.i18n.localize('DCC.MountedChargeNote'))
  if (hasStatus(actor, MOUNTED_STATUS) && weapon.system.melee !== false && !hasTarget) {
    const bonus = ensurePlus(getMountedCombatBonuses().attackBonusVsUnmounted)
    notes.push(game.i18n.format('DCC.MountedNoTargetNote', { bonus }))
  }
  return notes.join(' ') || null
}

/**
 * The actor whose speed counts: a rider moves at the mount's speed.
 * @param {Actor} actor
 * @returns {Actor|null} null when mounted on an unknown mount
 */
export function mover (actor) {
  return hasStatus(actor, MOUNTED_STATUS) ? mountActor(actor) : actor
}

/**
 * The speed a charge is measured by.
 * @param {Actor} actor
 * @returns {string|number|undefined} undefined when mounted on an unknown mount
 */
export function chargeSpeed (actor) {
  return mover(actor)?.system.attributes.speed?.value
}

/**
 * The actor's initiative modifier, or its mount's when that is worse.
 * @param {Actor} actor
 * @returns {number}
 */
export function initiativeModifier (actor) {
  const own = parseInt(actor.system.attributes.init.value) || 0
  const mount = mountActor(actor)
  return mount ? getMountedInitiativeModifier(own, parseInt(mount.system.attributes.init.value) || 0) : own
}

// -- Staying mounted --------------------------------------------------------

/**
 * The actor riding this mount, or undefined. Looks at the world's actors, and
 * at combatants and tokens in view for riders with unlinked tokens.
 * @param {Actor} mount
 * @returns {Actor|undefined}
 */
function findRider (mount) {
  const actors = [
    ...(game.actors ?? []),
    ...[...(game.combats ?? [])].flatMap(combat => [...combat.combatants].map(combatant => combatant.actor)),
    ...(game.canvas?.tokens?.placeables ?? []).map(token => token.actor)
  ]
  return actors.find(actor => actor && mountData(actor)?.uuid === mount.uuid)
}

/** Post the card that offers the check to stay mounted. */
async function postSpookedCard (rider, mount, reasonKey) {
  const esc = foundry.utils.escapeHTML
  const names = { rider: esc(rider.name), mount: esc(mountData(rider).name || mount.name) }
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: rider }),
    content: `<p>${game.i18n.format(reasonKey, names)}</p>` +
      '<div class="dcc-morale-actions">' +
      `<button type="button" data-action="rollStayMounted" data-actor-uuid="${rider.uuid}">${esc(game.i18n.localize('DCC.StayMountedButton'))}</button></div>`,
    flags: { dcc: { mountSpooked: true } }
  })
}

/**
 * `updateActor` handler: when a mount loses hit points, ask the lib whether
 * that spooks it. The active GM posts the card. A mount dropped to 0 is down,
 * not spooked.
 * @param {Actor} actor
 * @param {object} changes - the update diff
 * @param {object} options - the update options, with the HP before the change
 */
export async function onUpdateActorForMount (actor, changes, options) {
  try {
    const before = options?.[HP_BEFORE_OPTION]
    const after = Number(changes?.system?.attributes?.hp?.value)
    if (!isActiveGM() || !Number.isFinite(before) || !(after < before) || after <= 0) return
    if (!game.settings.get('dcc', 'mountSpookPrompt')) return
    const rider = findRider(actor)
    if (!rider) return

    const mount = mountData(rider)
    const state = mountState(mount, { current: before, max: Number(actor.system.attributes.hp.max) || 0 })
    const { result, newState } = checkHorseSpooked(state, before - after)
    if (!result.requiresStayMountedCheck) return
    // A warhorse is only spooked the first time
    if (newState.halfHPChecked) await mountedEffect(rider).update({ 'flags.dcc.mount.halfHPChecked': true })
    await postSpookedCard(rider, actor, mount.warhorse ? 'DCC.MountSpookedHalfHp' : 'DCC.MountSpookedWound')
  } catch (err) {
    console.error('DCC | mount spook check failed', err)
  }
}

/**
 * After an attack by a mount that isn't trained for combat, offer its rider
 * the check to stay mounted.
 * @param {Actor} attacker
 */
export async function maybeMountAttackPrompt (attacker) {
  try {
    if (attacker.type !== 'NPC' || !game.settings.get('dcc', 'mountSpookPrompt')) return
    const rider = findRider(attacker)
    if (!rider || !checkHorseAttackSpook(mountState(mountData(rider))).requiresStayMountedCheck) return
    await postSpookedCard(rider, attacker, 'DCC.MountSpookedAttack')
  } catch (err) {
    console.error('DCC | mount attack check failed', err)
  }
}

/**
 * Roll the check to stay mounted and post the result.
 * @param {Actor} rider
 * @returns {Promise<ChatMessage>}
 */
export async function rollStayMounted (rider) {
  const agility = rider.system.abilities.agl
  const trained = !!(mountData(rider)?.trained ?? rider.getFlag('dcc', 'trainedRider'))
  const score = agility.effectiveValue ?? (parseInt(agility.value) || 0)
  const check = natural => makeStayMountedCheck(score, trained, '', undefined, () => natural)

  // The lib picks the die and the modifier; Foundry rolls them.
  const plan = check(0)
  const roll = new Roll(`${plan.dieUsed} ${plan.roll < 0 ? '-' : '+'} ${Math.abs(plan.roll)}`)
  await roll.evaluate()
  const result = check(roll.dice[0].total)

  const names = { rider: foundry.utils.escapeHTML(rider.name) }
  const outcome = game.i18n.format(result.stayedMounted ? 'DCC.StayMountedSuccess' : 'DCC.StayMountedFailure', names)
  const messageData = {
    speaker: ChatMessage.getSpeaker({ actor: rider }),
    flavor: game.i18n.format('DCC.StayMountedCheck', { dc: result.dc }),
    content: `${await roll.render()}<p><strong>${outcome}</strong></p>`,
    rolls: [roll],
    flags: { 'dcc.RollType': 'StayMounted', 'dcc.libResult': result }
  }
  ChatMessage.applyMode(messageData, game.settings.get('core', 'messageMode'))
  return ChatMessage.create(messageData)
}

/**
 * `renderChatMessageHTML` handler: wire the card's button, for whoever may
 * roll for the rider.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function onRenderChatMessageHTMLForMount (message, html) {
  if (!message?.getFlag?.('dcc', 'mountSpooked')) return
  for (const button of html?.querySelectorAll?.('button[data-action="rollStayMounted"]') ?? []) {
    const rider = foundry.utils.fromUuidSync(button.dataset.actorUuid, { strict: false })
    if (!rider?.isOwner) {
      button.disabled = true
      continue
    }
    button.addEventListener('click', async () => {
      const actor = await fromUuid(button.dataset.actorUuid)
      if (actor) await rollStayMounted(actor)
    })
  }
}
