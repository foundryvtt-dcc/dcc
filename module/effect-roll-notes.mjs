/* global ChatMessage, foundry, game */

import DCCActiveEffect from './active-effect.js'
import { itemEffectsApply } from './item-effects.mjs'
import { ensurePlus } from './utilities.js'

/**
 * Conditional notes on roll cards from Active Effects (#964).
 *
 * Some effects only count in a situation the system can't see: a save
 * against poison, an attack from horseback. Per docs/dev/RULES_AUTOMATION.md
 * those stay at the Note tier. An effect lists the rolls it might touch:
 *
 *   flags.dcc.rollNote = { rolls: ['save.frt'], value: '@system.details.birthAugurLuckMod' }
 *
 * and the matching cards say "+2 if this applies: Survived a spider bite: …".
 * The total is never changed. Kinds: `save`, `save.ref|frt|wil`, `attack`,
 * `attack.melee`, `attack.missile`, `ability`, `spell`.
 *
 * Notes are stored on the message as it is created, so a card keeps the note
 * it was rolled with after the effect is gone.
 */

/**
 * The kinds of roll a message is, from its `flags.dcc`
 * @param {Object} flags
 * @returns {string[]}
 */
export function messageRollKinds (flags) {
  if (!flags) return []
  if (flags.isSave) return ['save', `save.${flags.Save}`]
  if (flags.isToHit) return ['attack', flags.isMelee === false ? 'attack.missile' : 'attack.melee']
  if (flags.RollType === 'AbilityCheck') return ['ability']
  // Skills that roll like spells (Turn Unholy) carry a SkillId
  if (flags.RollType === 'SpellCheck' && !flags.SkillId) return ['spell']
  return []
}

/**
 * The notes an actor's effects add to a roll of these kinds
 * @param {Actor} actor
 * @param {string[]} kinds
 * @returns {Array<{name: string, value: number}>}
 */
export function effectRollNotes (actor, kinds) {
  if (!kinds.length || !actor?.allApplicableEffects) return []
  const notes = []
  for (const effect of actor.allApplicableEffects()) {
    const rollNote = effect.flags?.dcc?.rollNote
    if (!Array.isArray(rollNote?.rolls) || effect.disabled || effect.isSuppressed) continue
    if (effect.parent?.documentName === 'Item' && !itemEffectsApply(effect.parent)) continue
    if (!rollNote.rolls.some(roll => kinds.includes(roll))) continue
    const value = Number(DCCActiveEffect.resolveValue(actor, rollNote.value)) || 0
    if (value) notes.push({ name: effect.name, value })
  }
  return notes
}

/**
 * `preCreateChatMessage` handler: record the roller's notes on the card
 * @param {ChatMessage} message
 */
export function onPreCreateChatMessageForRollNotes (message) {
  const kinds = messageRollKinds(message.flags?.dcc)
  if (!kinds.length) return
  const notes = effectRollNotes(ChatMessage.getSpeakerActor(message.speaker), kinds)
  if (notes.length) message.updateSource({ 'flags.dcc.rollNotes': notes })
}

/**
 * Add the recorded notes to a rendered card. Runs after the other card
 * handlers, since the emote and enhanced cards replace the content.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function renderRollNotes (message, html) {
  const notes = message?.getFlag?.('dcc', 'rollNotes')
  if (!Array.isArray(notes) || !message.isContentVisible) return
  const container = html?.querySelector?.('.message-content')
  if (!container) return
  for (const note of notes) {
    const text = game.i18n.format('DCC.EffectRollNote', { value: ensurePlus(Number(note.value) || 0), name: String(note.name ?? '') })
    container.insertAdjacentHTML('beforeend', `<p class="dcc-effect-roll-note">${foundry.utils.escapeHTML(text)}</p>`)
  }
}
