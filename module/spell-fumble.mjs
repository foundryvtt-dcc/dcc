/* global ChatMessage, CONFIG, console, foundry, fromUuid, game, Roll, ui */

/**
 * Wizard / elf natural 1 on a spell check: misfire, corruption and patron
 * taint rolls from the result card (#965).
 *
 * Offer tier (docs/dev/RULES_AUTOMATION.md). A natural 1 draws the spell's
 * lowest result row, whose text says what happens. Most rows call for a d6
 * modified by Luck and then list, per spell, which of misfire, corruption and
 * patron taint each d6 result means. The breakdown differs from spell to
 * spell and lives only in the row text, so the system does not read it.
 * Instead the card offers one button per roll the row can call for:
 *
 *   - the d6 modified by Luck (only when the row mentions a d6)
 *   - the spell's misfire table (`<spell name> Misfire`)
 *   - the spell's corruption table (`<spell name> Corruption`)
 *   - patron taint (only when the caster has a patron)
 *
 * Nothing rolls until someone clicks. The corruption rolls write to the
 * caster, so each is made once per card. A corruption result that only refers
 * on to minor, major or greater corruption gets a follow-up button for that
 * table (d10, minus the spell's level, plus the Luck modifier: core rulebook
 * p. 116). Any other corruption result, and every minor / major / greater
 * result, is appended to the caster's Corruption field.
 *
 * The card's record is `flags.dcc.spellFumble`; a corruption card that refers
 * on carries `flags.dcc.corruptionTier`. The buttons are added at render time,
 * so moving the spell result up or down the table keeps them. With the
 * `spellFumbleRolls` setting off, or no side-effect tables installed, the card
 * is the table text only, as before.
 */

import { loadPatronTaintTable } from './adapter/spell-input.mjs'
import { applyPatronTaintAcquisition } from './vendor/dcc-core-lib/index.js'
import { findPackEntryByName, findRollTableByName, getNameCandidates } from './utilities.js'

const DEFAULT_SIDE_EFFECTS_PACK = 'dcc-core-book.dcc-core-spell-side-effect-tables'

/** The rolls a fumbled spell card can offer, in display order. */
export const SPELL_FUMBLE_ROLLS = ['luck', 'misfire', 'corruption', 'patronTaint']

/** Corruption tiers and the core-book tables they roll on. */
export const CORRUPTION_TIER_TABLES = {
  minor: 'Table 5-3: Minor Corruption',
  major: 'Table 5-4: Major Corruption',
  greater: 'Table 5-5: Greater Corruption'
}

const TIER_BY_TABLE_NUMBER = { 3: 'minor', 4: 'major', 5: 'greater' }

const ROLL_LABELS = {
  misfire: 'DCC.SpellFumbleRollMisfire',
  corruption: 'DCC.SpellFumbleRollCorruption',
  patronTaint: 'DCC.SpellFumbleRollPatronTaint'
}

const TIER_LABELS = {
  minor: 'DCC.CorruptionTierMinor',
  major: 'DCC.CorruptionTierMajor',
  greater: 'DCC.CorruptionTierGreater'
}

/** Cards with a click in flight, keyed `<messageId>:<roll>` (double-click guard). */
const rollsInFlight = new Set()

/**
 * Rolls that write to the caster and so are made once per card: the spell's
 * corruption roll and the minor / major / greater follow-up.
 */
const ONCE_ONLY_ROLLS = ['corruption', 'tier']

/**
 * Once-only rolls made this session, keyed `<messageId>:<roll>`. The card's
 * `rolled` flag is the durable record, but a user who cannot update the card
 * can't stamp it, so the client also remembers.
 */
const rollsMade = new Set()

/**
 * Whether a once-only roll was already made from a card.
 * @param {ChatMessage} message
 * @param {'spellFumble'|'corruptionTier'} flag - the card's record
 * @param {string} key - one of {@link ONCE_ONLY_ROLLS}
 * @returns {boolean}
 */
function alreadyRolled (message, flag, key) {
  return rollsMade.has(`${message?.id}:${key}`) || !!message?.getFlag?.('dcc', flag)?.rolled?.[key]
}

/**
 * Record a once-only roll before it is made, so a second click (here or on
 * another client) finds it taken.
 * @param {ChatMessage} message
 * @param {'spellFumble'|'corruptionTier'} flag
 * @param {string} key
 */
async function markRolled (message, flag, key) {
  rollsMade.add(`${message.id}:${key}`)
  if (message.canUserModify?.(game.user, 'update')) {
    await message.update({ [`flags.dcc.${flag}.rolled.${key}`]: true })
  }
}

/**
 * Whether the natural-1 roll offers are on in this world.
 * @returns {boolean}
 */
function offersEnabled () {
  try {
    return !!game.settings.get('dcc', 'spellFumbleRolls')
  } catch {
    return false
  }
}

/**
 * Escape text for HTML.
 * @param {string} text
 * @returns {string}
 */
function escapeHtml (text) {
  return String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

/**
 * Text of a table result with the markup removed.
 * @param {string} html
 * @returns {string}
 */
function plainText (html) {
  return String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * The description of the first drawn table result.
 * @param {Array<TableResult>|TableResult|null} tableResult
 * @returns {string}
 */
function resultText (tableResult) {
  const result = Array.isArray(tableResult) ? tableResult[0] : tableResult
  return result?.description ?? result?.text ?? ''
}

/**
 * A signed modifier for a formula or label ("+1", "-2", "" for zero).
 * @param {number} mod
 * @returns {string}
 */
function signed (mod) {
  if (!mod) return ''
  return mod > 0 ? `+${mod}` : `${mod}`
}

/**
 * The actor's current Luck modifier.
 * @param {Actor} actor
 * @returns {number}
 */
function luckModifier (actor) {
  return parseInt(actor?.system?.abilities?.lck?.mod) || 0
}

/**
 * Whether a result row calls for a d6 (the roll modified by Luck). Dice
 * notation is read rather than words, so translated tables work ("1d6",
 * "d6", German "1W6").
 * @param {string} html - the drawn row's description
 * @returns {boolean}
 */
export function rowCallsForD6 (html) {
  return /(^|[^\w])1?[dw]6(?!\d)/i.test(plainText(html))
}

/**
 * Which corruption table a corruption result refers on to, if any. A row
 * counts as a referral when it links one of the three core-book tables
 * (by number, so a translated table name still matches), or
 * when it is no more than the tier itself ("minor corruption;", "greater").
 * A longer row that only mentions a tier in passing is a result in its own
 * right.
 * @param {string} html - the drawn corruption row's description
 * @returns {'minor'|'major'|'greater'|null}
 */
export function corruptionTierReferral (html) {
  const raw = String(html ?? '')
  const linked = raw.match(/\b5-([345])\b/)
  if (linked) return TIER_BY_TABLE_NUMBER[linked[1]]
  const text = plainText(raw)
  if (text.length > 40) return null
  const named = text.match(/^(minor|major|greater)\b/i)
  return named ? named[1].toLowerCase() : null
}

/**
 * Find one of a spell's side-effect tables by the `<spell name> <suffix>`
 * naming convention: the configured side-effects compendium first, then the
 * world. Babele-aware, like the manifestation lookup.
 * @param {Item} spellItem
 * @param {'Misfire'|'Corruption'} suffix
 * @returns {Promise<RollTable|null>}
 */
export async function findSpellSideEffectTable (spellItem, suffix) {
  const names = getNameCandidates(spellItem).map(name => `${name} ${suffix}`)
  if (!names.length) return null
  let packName = DEFAULT_SIDE_EFFECTS_PACK
  try {
    packName = game.settings.get('dcc', 'spellSideEffectsCompendium') || DEFAULT_SIDE_EFFECTS_PACK
  } catch { /* setting not registered yet: use the default pack */ }
  try {
    const pack = game.packs?.get?.(packName)
    const entry = pack ? findPackEntryByName(pack, names) : null
    if (entry) return await pack.getDocument(entry._id)
  } catch (err) {
    console.warn('DCC | spell side-effect table lookup rejected', { names, err })
  }
  return names.map(name => game.tables?.getName?.(name)).find(Boolean) ?? null
}

/**
 * Build the `flags.dcc.spellFumble` record for a spell-check card, or null to
 * leave the card as the table text only.
 * @param {Actor} actor - the caster
 * @param {Item} spellItem - the spell cast
 * @param {Object} context
 * @param {boolean} context.fumble - the check was a natural 1
 * @param {boolean} context.usesCorruption - the cast follows wizard / elf rules
 * @param {Array<TableResult>|null} [context.tableResult] - the drawn result row
 * @returns {Promise<Object|null>}
 */
export async function buildSpellFumbleFlag (actor, spellItem, { fumble, usesCorruption, tableResult = null } = {}) {
  if (!fumble || !usesCorruption || !actor || !spellItem || !offersEnabled()) return null
  const misfire = !!(await findSpellSideEffectTable(spellItem, 'Misfire'))
  const corruption = !!(await findSpellSideEffectTable(spellItem, 'Corruption'))
  // Neither table: the spell has no misfire or corruption of its own (or the
  // tables aren't installed), so there is nothing to offer.
  if (!misfire && !corruption) return null
  return {
    actorUuid: actor.uuid,
    itemUuid: spellItem.uuid ?? null,
    spellName: spellItem.name ?? '',
    spellLevel: parseInt(spellItem.system?.level) || 0,
    luck: rowCallsForD6(resultText(tableResult)),
    misfire,
    corruption,
    patronTaint: !!String(actor.system?.class?.patron ?? '').trim()
  }
}

/**
 * The offer section's HTML for a fumbled spell card.
 * @param {Object} record - `flags.dcc.spellFumble`
 * @param {Actor|null} actor - the caster, for the Luck modifier in the label
 * @returns {string} empty when the record offers nothing
 */
export function spellFumbleHtml (record, actor) {
  if (!record || typeof record !== 'object') return ''
  const buttons = []
  for (const roll of SPELL_FUMBLE_ROLLS) {
    if (!record[roll]) continue
    const label = roll === 'luck'
      ? game.i18n.format('DCC.SpellFumbleRollLuck', { formula: `1d6${signed(luckModifier(actor))}` })
      : game.i18n.localize(ROLL_LABELS[roll])
    const done = record.rolled?.[roll] === true ? ' data-rolled="true"' : ''
    buttons.push(`<button type="button" class="spell-fumble-roll" data-action="spellFumbleRoll" data-roll="${roll}"${done}>${label}</button>`)
  }
  if (!buttons.length) return ''
  const hint = game.i18n.localize('DCC.SpellFumbleHint')
  return `<div class="dcc-spell-fumble"><p class="hint">${hint}</p>${buttons.join('')}</div>`
}

/**
 * The follow-up section's HTML for a corruption card that refers on to a
 * minor / major / greater corruption table.
 * @param {Object} record - `flags.dcc.corruptionTier`
 * @param {Actor|null} actor
 * @returns {string}
 */
export function corruptionTierHtml (record, actor) {
  const tier = record?.tier
  if (!Object.hasOwn(TIER_LABELS, tier)) return ''
  const label = game.i18n.format('DCC.SpellFumbleRollCorruptionTier', {
    tier: game.i18n.localize(TIER_LABELS[tier]),
    formula: corruptionTierFormula(record, actor)
  })
  const done = record.rolled?.tier === true ? ' data-rolled="true"' : ''
  return `<div class="dcc-spell-fumble"><button type="button" class="spell-fumble-roll" data-action="corruptionTierRoll"${done}>${label}</button></div>`
}

/**
 * The roll for a minor / major / greater corruption table: d10, minus the
 * spell's level, plus the caster's Luck modifier.
 * @param {Object} record - a card record carrying `spellLevel`
 * @param {Actor|null} actor
 * @returns {string}
 */
export function corruptionTierFormula (record, actor) {
  const level = Math.max(0, parseInt(record?.spellLevel) || 0)
  return `1d10${level ? `-${level}` : ''}${signed(luckModifier(actor))}`
}

/**
 * Resolve a card record's caster.
 * @param {Object} record
 * @returns {Promise<Actor|null>}
 */
async function recordActor (record) {
  if (!record?.actorUuid) return null
  try {
    const doc = await fromUuid(record.actorUuid)
    return doc?.documentName === 'Actor' ? doc : (doc?.actor ?? null)
  } catch {
    return null
  }
}

/**
 * Resolve a card record's caster without awaiting, for render-time labels.
 * @param {Object} record
 * @returns {Actor|null}
 */
function recordActorSync (record) {
  if (!record?.actorUuid) return null
  try {
    const doc = foundry.utils.fromUuidSync?.(record.actorUuid)
    return doc?.documentName === 'Actor' ? doc : (doc?.actor ?? null)
  } catch {
    return null
  }
}

/**
 * Chat data shared by every follow-up card: the caster speaks, and the card
 * is whispered or blind exactly as the card it follows.
 * @param {ChatMessage} source - the card the button was on
 * @param {Actor} actor
 * @returns {Object}
 */
function followUpChatData (source, actor) {
  const data = { speaker: ChatMessage.getSpeaker({ actor }) }
  if (source?.whisper?.length) data.whisper = [...source.whisper]
  if (source?.blind) data.blind = true
  return data
}

/**
 * Roll a table's own die and draw the row for the total, clamped to the
 * table's range so a modified roll off either end takes the end row.
 * @param {RollTable} table
 * @param {string} [formula] - defaults to the table's own formula
 * @returns {Promise<{roll: Roll, result: TableResult|null}>}
 */
async function rollOnTable (table, formula) {
  const ranges = [...(table.results ?? [])].map(r => r.range).filter(Array.isArray)
  const low = Math.min(...ranges.map(r => r[0]))
  const high = Math.max(...ranges.map(r => r[1]))
  const roll = new Roll(formula || table.formula || `1d${Number.isFinite(high) ? high : 6}`)
  await roll.evaluate()
  const lookup = ranges.length ? Math.min(high, Math.max(low, roll.total)) : roll.total
  return { roll, result: table.getResultsForRoll(lookup)?.[0] ?? null }
}

/**
 * Post a follow-up card: a heading, the roll, and the drawn text.
 * @param {Object} params
 * @returns {Promise<ChatMessage>}
 */
async function postFollowUp ({ source, actor, heading, roll, text = '', note = '', flags = {} }) {
  const enriched = text ? await foundry.applications.ux.TextEditor.enrichHTML(text) : ''
  const rollHtml = roll ? await roll.render() : ''
  const noteHtml = note ? `<p class="dcc-spell-fumble-note">${note}</p>` : ''
  return ChatMessage.create({
    ...followUpChatData(source, actor),
    flavor: heading,
    content: `${rollHtml}<div class="dcc-spell-fumble-result">${enriched}</div>${noteHtml}`,
    rolls: roll ? [roll] : [],
    sound: roll ? (CONFIG.sounds?.dice ?? null) : null,
    flags: { 'dcc.RollType': 'SpellFumble', ...flags }
  })
}

/**
 * Append a corruption to the caster's Corruption field.
 * @param {Actor} actor
 * @param {string} text - the corruption's description (HTML)
 * @param {string} spellName
 * @returns {Promise<boolean>} whether the field was written
 */
export async function appendCorruption (actor, text, spellName) {
  if (actor?.type !== 'Player' || !plainText(text)) return false
  const current = actor.system?.class?.corruption
  if (typeof current !== 'string') return false
  const entry = `<p>${text} <em>(${escapeHtml(spellName)})</em></p>`
  await actor.update({ 'system.class.corruption': `${current}${entry}` })
  return true
}

/**
 * The note under a corruption result saying where it was recorded.
 * @param {Actor} actor
 * @param {boolean} recorded
 * @returns {string}
 */
function corruptionRecordedNote (actor, recorded) {
  return recorded ? game.i18n.format('DCC.SpellFumbleCorruptionRecorded', { actor: escapeHtml(actor.name) }) : ''
}

/**
 * Make one of the rolls a fumbled spell card offers.
 * @param {ChatMessage} message - the spell-check card
 * @param {string} rollKey - one of {@link SPELL_FUMBLE_ROLLS}
 * @returns {Promise<ChatMessage|null>} the follow-up card
 */
export async function rollSpellFumble (message, rollKey) {
  const record = message?.getFlag?.('dcc', 'spellFumble')
  if (!record?.[rollKey] || !SPELL_FUMBLE_ROLLS.includes(rollKey)) return null
  const actor = await recordActor(record)
  if (!actor?.isOwner) return null
  const spell = escapeHtml(record.spellName)

  if (rollKey === 'luck') {
    const roll = new Roll(`1d6${signed(luckModifier(actor))}`)
    await roll.evaluate()
    return postFollowUp({
      source: message,
      actor,
      heading: game.i18n.format('DCC.SpellFumbleLuckFlavor', { spell }),
      roll
    })
  }

  if (rollKey === 'patronTaint') {
    const patron = String(actor.system?.class?.patron ?? '').trim()
    const table = await loadPatronTaintTable(actor)
    const d6 = table ? new Roll('1d6') : null
    await d6?.evaluate()
    const taint = applyPatronTaintAcquisition(patron, table ?? undefined, { roller: () => d6?.total }, undefined, {})
    return postFollowUp({
      source: message,
      actor,
      heading: game.i18n.format('DCC.SpellFumblePatronTaintFlavor', { spell, patron: escapeHtml(patron) }),
      roll: d6,
      text: table ? (taint?.description ?? '') : '',
      note: table ? '' : game.i18n.format('DCC.SpellFumbleNoPatronTaintTable', { patron: escapeHtml(patron) })
    })
  }

  const item = record.itemUuid ? await fromUuid(record.itemUuid).catch(() => null) : null
  const suffix = rollKey === 'misfire' ? 'Misfire' : 'Corruption'
  const table = await findSpellSideEffectTable(item ?? { name: record.spellName }, suffix)
  if (!table) {
    ui.notifications?.warn(game.i18n.format('DCC.SpellFumbleTableMissing', { table: `${record.spellName} ${suffix}` }))
    return null
  }
  const { roll, result } = await rollOnTable(table)
  const text = resultText(result)

  if (rollKey === 'misfire') {
    return postFollowUp({
      source: message,
      actor,
      heading: game.i18n.format('DCC.SpellFumbleMisfireFlavor', { spell }),
      roll,
      text
    })
  }

  if (alreadyRolled(message, 'spellFumble', 'corruption')) return null
  await markRolled(message, 'spellFumble', 'corruption')
  const tier = corruptionTierReferral(text)
  const recorded = tier ? false : await appendCorruption(actor, text, record.spellName)
  return postFollowUp({
    source: message,
    actor,
    heading: game.i18n.format('DCC.SpellFumbleCorruptionFlavor', { spell }),
    roll,
    text,
    note: corruptionRecordedNote(actor, recorded),
    flags: tier
      ? { 'dcc.corruptionTier': { tier, actorUuid: record.actorUuid, spellName: record.spellName, spellLevel: record.spellLevel } }
      : {}
  })
}

/**
 * Roll on the minor / major / greater corruption table a corruption card
 * refers on to, and record the result on the caster.
 * @param {ChatMessage} message - the corruption card
 * @returns {Promise<ChatMessage|null>} the follow-up card
 */
export async function rollCorruptionTier (message) {
  const record = message?.getFlag?.('dcc', 'corruptionTier')
  const tableName = Object.hasOwn(CORRUPTION_TIER_TABLES, record?.tier ?? '') ? CORRUPTION_TIER_TABLES[record.tier] : null
  if (!tableName || alreadyRolled(message, 'corruptionTier', 'tier')) return null
  const actor = await recordActor(record)
  if (!actor?.isOwner) return null
  const table = await findRollTableByName(tableName)
  if (!table) {
    ui.notifications?.warn(game.i18n.format('DCC.SpellFumbleTableMissing', { table: tableName }))
    return null
  }
  await markRolled(message, 'corruptionTier', 'tier')
  const { roll, result } = await rollOnTable(table, corruptionTierFormula(record, actor))
  const text = resultText(result)
  const recorded = await appendCorruption(actor, text, record.spellName)
  return postFollowUp({
    source: message,
    actor,
    heading: game.i18n.format('DCC.SpellFumbleCorruptionTierFlavor', {
      tier: game.i18n.localize(TIER_LABELS[record.tier]),
      spell: escapeHtml(record.spellName)
    }),
    roll,
    text,
    note: corruptionRecordedNote(actor, recorded)
  })
}

/**
 * Wire a section's buttons: disabled for users who don't own the caster and
 * for a once-only roll already made, otherwise one roll per click with a
 * guard against double clicks.
 * @param {HTMLElement} container
 * @param {string} selector
 * @param {boolean} allowed
 * @param {string} messageId
 * @param {function(HTMLButtonElement): Promise} run
 */
function wireButtons (container, selector, allowed, messageId, run) {
  for (const button of container.querySelectorAll(selector)) {
    const rollKey = button.dataset.roll ?? 'tier'
    const once = ONCE_ONLY_ROLLS.includes(rollKey)
    const taken = () => once && (button.dataset.rolled === 'true' || rollsMade.has(`${messageId}:${rollKey}`))
    if (!allowed || taken()) {
      button.disabled = true
      continue
    }
    button.addEventListener('click', async event => {
      event.preventDefault()
      event.stopPropagation()
      const key = `${messageId}:${rollKey}`
      if (rollsInFlight.has(key) || taken()) return
      rollsInFlight.add(key)
      button.disabled = true
      try {
        await run(button)
      } catch (err) {
        console.error('DCC | spell fumble roll failed', err)
        ui.notifications?.error(game.i18n.localize('DCC.SpellFumbleRollFailed'))
      } finally {
        rollsInFlight.delete(key)
        button.disabled = taken()
      }
    })
  }
}

/**
 * `renderChatMessageHTML` handler: add the natural-1 roll offers to a fumbled
 * wizard / elf spell card, and the minor / major / greater follow-up to a
 * corruption card that refers on.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function onRenderChatMessageHTMLForSpellFumble (message, html) {
  const fumble = message?.getFlag?.('dcc', 'spellFumble')
  const tier = message?.getFlag?.('dcc', 'corruptionTier')
  if ((!fumble && !tier) || !message.isContentVisible || !offersEnabled()) return
  const container = html?.querySelector?.('.message-content')
  if (!container) return
  const actor = recordActorSync(fumble ?? tier)
  const markup = fumble ? spellFumbleHtml(fumble, actor) : corruptionTierHtml(tier, actor)
  if (!markup) return
  container.querySelector('.dcc-spell-fumble')?.remove()
  container.insertAdjacentHTML('beforeend', markup)

  const allowed = !!actor?.isOwner
  wireButtons(container, 'button[data-action="spellFumbleRoll"]', allowed, message.id, button => rollSpellFumble(message, button.dataset.roll))
  wireButtons(container, 'button[data-action="corruptionTierRoll"]', allowed, message.id, () => rollCorruptionTier(message))
}

/**
 * Re-render fumbled spell cards already in the log. Call once at ready, after
 * the system settings are registered: the chat log first renders before that,
 * while the `spellFumbleRolls` setting can't be read yet.
 */
export function refreshSpellFumbleCards () {
  for (const message of game.messages ?? []) {
    if (message.getFlag?.('dcc', 'spellFumble') || message.getFlag?.('dcc', 'corruptionTier')) {
      ui.chat?.updateMessage?.(message)
    }
  }
}
