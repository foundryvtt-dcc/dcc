/* global CONFIG, foundry, game */

/**
 * Birth augurs (#964): pick one from the `CONFIG.DCC.birthAugurEffectsPack`
 * compendium and put its Active Effect on a character. Used by the sheet's
 * Lucky Roll box and by the Purple Sorcerer importer.
 *
 * The effects read `@system.details.birthAugurLuckMod`, the Luck modifier the
 * character had at creation, so the bonus stays put when Luck changes later
 * (core rulebook p. 19).
 *
 * Effects placed here carry `flags.dcc.birthAugur`, so choosing another augur
 * replaces the old one. Effects dragged from the compendium before that flag
 * existed are recognized by name.
 */

import DCCActiveEffect from './active-effect.js'
import { ensurePlus } from './utilities.js'

const SPEED_KEY = 'system.attributes.speed.otherMod'

/**
 * The birth augur effects compendium, if one is installed
 * @returns {CompendiumCollection|undefined}
 */
export function birthAugurPack () {
  return game.packs?.get(CONFIG.DCC.birthAugurEffectsPack)
}

/** Lowercase, straight quotes, and no leading "the" */
function normalizeAugurName (name) {
  return String(name ?? '').toLowerCase().replace(/[’‘]/g, "'").trim().replace(/^the\s+/, '')
}

/**
 * The compendium index entry a birth augur text names
 * @param {Iterable<Object>} index  Pack index entries
 * @param {string} text  E.g. "Harsh winter (All attack rolls) (+2)"
 * @returns {Object|undefined}
 */
export function findBirthAugurEntry (index, text) {
  const name = normalizeAugurName(String(text ?? '').replace(/\s*[(:].*$/s, ''))
  if (!name) return undefined
  return [...index].find(entry => normalizeAugurName(entry.name).startsWith(name))
}

/**
 * The sheet text for an augur, in the shape the importer and the
 * `birthAugurLuckMod` data migration read: "Name (what it affects) (+2)"
 * @param {string} effectName  E.g. "Harsh winter: All attack rolls"
 * @param {number} luckMod
 * @returns {string}
 */
export function birthAugurText (effectName, luckMod) {
  const [, name, affects] = effectName.match(/^([^:]+):\s*(.+)$/s) ?? [null, effectName, '']
  return `${name}${affects ? ` (${affects})` : ''} (${ensurePlus(luckMod)})`
}

/**
 * Remove the actor's birth augur effects, except any listed in `keep`
 * @param {Actor} actor
 * @param {Iterable<Object>} index  Pack index entries
 * @param {string[]} keep  Effect ids to leave alone
 */
async function removeBirthAugurEffects (actor, index, keep = []) {
  const names = new Set([...index].map(entry => entry.name))
  const ids = [...(actor.effects ?? [])]
    .filter(effect => !keep.includes(effect.id) && (effect.flags?.dcc?.birthAugur || names.has(effect.name)))
    .map(effect => effect.id)
  if (ids.length) await actor.deleteEmbeddedDocuments('ActiveEffect', ids)
}

/**
 * Copy an augur's effect from the compendium onto the actor, replacing any
 * augur effect already there
 * @param {Actor} actor
 * @param {CompendiumCollection} pack
 * @param {string} entryId
 * @returns {Promise<Object>} The effect data that was applied
 */
async function applyBirthAugurEffect (actor, pack, entryId) {
  const effectData = (await pack.getDocument(entryId)).toObject()
  delete effectData._id
  foundry.utils.setProperty(effectData, 'flags.dcc.birthAugur', true)
  const created = await actor.createEmbeddedDocuments('ActiveEffect', [effectData])
  await removeBirthAugurEffects(actor, pack.index, (created ?? []).map(effect => effect.id))
  return effectData
}

/**
 * Set a character's birth augur: the sheet text, the Luck modifier it uses,
 * and its Active Effect
 * @param {Actor} actor
 * @param {string|null} entryId  Compendium entry id, or null for no augur
 * @param {number} luckMod  Luck modifier at character creation
 */
export async function setBirthAugur (actor, entryId, luckMod) {
  const pack = birthAugurPack()
  if (!pack) return
  await pack.getIndex()
  const entry = entryId ? [...pack.index].find(e => e._id === entryId) : null
  if (entryId && !entry) return
  await actor.update({
    'system.details.birthAugur': entry ? birthAugurText(entry.name, luckMod) : '',
    'system.details.birthAugurLuckMod': entry ? luckMod : 0
  })
  if (entry) await applyBirthAugurEffect(actor, pack, entry._id)
  else await removeBirthAugurEffects(actor, pack.index)
}

/**
 * Apply the augur named in an imported stat block
 * @param {Actor} actor
 * @param {string} text  E.g. "Harsh winter (All attack rolls) (+2)"
 */
export async function applyImportedBirthAugur (actor, text) {
  const modMatch = text.match(/\(([+-]?\d+)\)\s*$/)
  if (modMatch) {
    await actor.update({ 'system.details.birthAugurLuckMod': parseInt(modMatch[1]) || 0 })
  }

  const pack = birthAugurPack()
  if (!pack) return
  const entry = findBirthAugurEntry(pack.index, text)
  if (!entry) return
  const effectData = await applyBirthAugurEffect(actor, pack, entry._id)

  // A stat block's speed is the character's final speed. Take the augur's
  // share out of the base so the effect doesn't change it.
  const speedChange = (effectData.system?.changes ?? effectData.changes ?? []).find(change => change.key === SPEED_KEY)
  const speedMod = speedChange ? Number(DCCActiveEffect.resolveValue(actor, speedChange.value)) || 0 : 0
  const base = parseInt(actor.system?.attributes?.speed?.base)
  if (speedMod && !isNaN(base)) {
    await actor.update({ 'system.attributes.speed.base': String(base - speedMod) })
  }
}

/**
 * Ask which birth augur a character has, and apply it
 * @param {Actor} actor
 */
export async function chooseBirthAugur (actor) {
  const pack = birthAugurPack()
  if (!pack) return
  await pack.getIndex()
  const { escapeHTML } = foundry.utils
  const details = actor.system.details
  const current = findBirthAugurEntry(pack.index, details.birthAugur)
  // A new character's Luck is still the Luck they were created with
  const luckMod = details.birthAugur ? details.birthAugurLuckMod : (parseInt(actor.system.abilities.lck.mod) || 0)
  const options = [...pack.index]
    .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))
    .map(entry => `<option value="${escapeHTML(entry._id)}"${entry === current ? ' selected' : ''}>${escapeHTML(entry.name)}</option>`)

  const choice = await foundry.applications.api.DialogV2.prompt({
    window: { title: game.i18n.localize('DCC.BirthAugurChoose') },
    // Room for the longest augur name
    position: { width: 680 },
    content: `<div class="form-group"><label for="birth-augur-choice">${game.i18n.localize('DCC.BirthAugur')}</label>` +
      `<select id="birth-augur-choice" name="augur"><option value="">${game.i18n.localize('DCC.BirthAugurNone')}</option>${options.join('')}</select></div>` +
      `<div class="form-group"><label for="birth-augur-luck">${game.i18n.localize('DCC.BirthAugurLuckMod')}</label>` +
      `<input id="birth-augur-luck" type="number" step="1" name="luckMod" value="${parseInt(luckMod) || 0}"></div>` +
      `<p class="hint">${game.i18n.localize('DCC.BirthAugurChooseHint')}</p>`,
    ok: {
      label: game.i18n.localize('DCC.Apply'),
      callback: (event, button) => ({
        entryId: button.form.elements.augur.value || null,
        luckMod: parseInt(button.form.elements.luckMod.value) || 0
      })
    },
    rejectClose: false
  })
  if (choice) await setBirthAugur(actor, choice.entryId, choice.luckMod)
}
