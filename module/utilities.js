/* global foundry, game, CONFIG, console */

import { critTableDocCache, critTableLinkCache } from './adapter/table-cache.mjs'
import {
  ensurePlus as libEnsurePlus,
  getAbilityModifier,
  getFirstDie,
  getFirstMod
} from './vendor/dcc-core-lib/index.js'

// The lib's formula helpers, re-exported under the names modules import from
// here (#987): first die ("1d20" from "1d20+5+1d6") and first flat modifier
// ("+5" from "1d20+5-2"), each '' when there is none.
export { getFirstDie, getFirstMod }

/**
 * Remove keys from an update data object that are overridden by active effects
 * Prevents form submission from persisting computed in-memory values,
 * which would cause effect values to accumulate over time (see #714)
 * @param {Actor} document - The actor document with overrides
 * @param {Object} updateData - The update data object to filter
 * @returns {Object} The filtered update data object
 */
export function removeActiveEffectOverrides (document, updateData) {
  const overrides = document.overrides
  if (overrides) {
    // Core stores effect overrides as a nested object (overrides.system.abilities.lck.value),
    // while DCC's derived-stat tracking adds flat dotted keys on top of it — flatten so both
    // forms are matched. updateData may itself be flat (FormDataExtended.object) or expanded
    // (DocumentSheetV2 submit data), so remove each key in whichever form it appears.
    for (const key of Object.keys(foundry.utils.flattenObject(overrides))) {
      if (key in updateData) {
        delete updateData[key]
      } else {
        foundry.utils.deleteProperty(updateData, key)
      }
    }
  }
  return updateData
}

/**
 * Read the special (roll-again) instruction from a mercurial-magic
 * TableResult. Flag-first: `flags.dcc.mercurial` with
 * `{ action: 'rollAgain', count, formula? }` (issue #339). Falls back to
 * a narrow text match covering the two core Table 5-2 entries ("Roll
 * again twice." at 99, and the 4d20 variant at 100+) so tables that
 * pre-date the flags still expand; the fallback can be dropped once
 * dcc-core-book ships flagged entries. `count` is clamped to 1..10
 * against malformed flag data.
 *
 * Shared by the item-sheet roll path (`item/spell-mixin.mjs`) and the
 * adapter table loader (`adapter/spell-input.mjs`, which maps it onto
 * the lib's `entry.special`).
 *
 * @param {Object} tableResult - a TableResult (or plain object in tests)
 * @returns {{action: String, count: Number, formula: String}|null} the
 *   expansion spec, or null for an ordinary (literal) entry
 */
export function getMercurialSpecial (tableResult) {
  const flag = tableResult?.flags?.dcc?.mercurial
  if (flag?.action === 'rollAgain') {
    // Canonicalize the user-authored formula to lowercase NdX(+M) with an
    // explicit count — the lib's parser requires exactly that shape, and a
    // near-miss like 'd6' or '1D8' would otherwise be swept up as flat
    // modifiers, making every sub-roll an identical constant.
    const match = /^(\d*)[dD]([1-9]\d*)([+-]\d+)?$/.exec(String(flag.formula || '').trim())
    return {
      action: 'rollAgain',
      count: Math.max(1, Math.min(10, parseInt(flag.count, 10) || 2)),
      formula: match ? `${match[1] || '1'}d${match[2]}${match[3] || ''}` : '1d100'
    }
  }

  const text = (tableResult?.description || '').trim()
  if (/^roll again twice/i.test(text)) {
    return {
      action: 'rollAgain',
      count: 2,
      formula: /4d20/.test(text) ? '4d20' : '1d100'
    }
  }

  return null
}

/**
 * Names a document can be looked up under in a translated (Babele) world:
 * the display name plus the untranslated original that Babele records in
 * `flags.babele.originalName`. Compendium content ships named in English,
 * so any lookup that reconstructs a table name from a document's name must
 * try the original name too — the display name alone never matches once
 * Babele has translated either side of the comparison (issue #799).
 *
 * @param {Object} doc - a Document (or plain object in tests)
 * @returns {Array<String>} unique candidate names (no priority implied —
 *   {@link findPackEntryByName} matches in pack index order)
 */
export function getNameCandidates (doc) {
  return [...new Set([doc?.name, doc?.flags?.babele?.originalName].filter(Boolean))]
}

/**
 * Test whether a document (or index entry) is known under any of the given
 * names, tolerating Babele translation: the display name is checked alongside
 * the untranslated original Babele records (`originalName` on translated
 * index entries, `flags.babele.originalName` on documents).
 *
 * @param {Object} doc - a Document or index entry (or plain object in tests)
 * @param {String|Array<String>} names - candidate name(s) to match
 * @param {Object} [options]
 * @param {Boolean} [options.prefix] - match on startsWith instead of equality
 *   (for the `Crit Table III …` style lookups that tolerate name suffixes)
 * @returns {Boolean}
 */
export function docNameMatches (doc, names, { prefix = false } = {}) {
  const candidates = Array.isArray(names) ? names : [names]
  return [doc?.name, doc?.originalName, doc?.flags?.babele?.originalName]
    .some((name) => name && (prefix
      ? candidates.some((candidate) => name.startsWith(candidate))
      : candidates.includes(name)))
}

/**
 * Find a compendium index entry by name, tolerating Babele translation on
 * the entry side (see {@link docNameMatches}) so a translated table still
 * matches its English name and vice versa. Matches in pack index order.
 *
 * @param {Object} pack - a CompendiumCollection (or stub in tests)
 * @param {String|Array<String>} names - candidate name(s) to match
 * @param {Object} [options] - passed through to {@link docNameMatches}
 * @returns {Object|null} the matching index entry, or null
 */
export function findPackEntryByName (pack, names, options = {}) {
  return pack?.index?.find?.((entry) => docNameMatches(entry, names, options)) ?? null
}

/**
 * Wrap a dcc-core-lib mercurial-effect description in HTML paragraphs.
 * The lib joins expanded (roll-again) sub-effect descriptions with a
 * plain `\n\n` (it is renderer-agnostic); browsers collapse that to a
 * space, so each chunk gets its own `<p>` here. A single-effect
 * description (no `\n\n`) comes back as one paragraph unchanged in
 * content.
 *
 * @param {string} description - lib `MercurialEffect.description`
 * @returns {string} HTML string, '' when the description is empty
 */
export function formatMercurialDescriptionHTML (description) {
  if (!description) { return '' }
  return description.split('\n\n').map((block) => `<p>${block}</p>`).join('')
}

/**
 * Ability modifier for a score, from the lib's `getAbilityModifier` (#987)
 *
 * The lib clamps: its table spans 0-24, and a score past either edge takes
 * that edge's modifier. A bare `table[score] ?? 0` reads such a score as
 * modifier 0, which is a real value in the 9-12 band, so the miss looks like
 * a hit: a score of 25 came out as +0 rather than +6.
 *
 * System lookups go through here or call the lib function directly, which is
 * also what the lib's own checks use, so the sheet and the rolls agree. `CONFIG.DCC.abilityModifiers`
 * is a copy of the same table kept for modules that read it; changing it does
 * not change what the system computes.
 *
 * @param {number|string} score - The ability score to look up
 * @return {number} - The modifier (0 for a missing or non-numeric score)
 */
export function abilityModifier (score) {
  // parseFloat, not Number: null and '' must read as "no score" (0), not as a
  // score of 0 (-4).
  return getAbilityModifier(typeof score === 'number' ? score : parseFloat(score))
}

/**
 * Ensure modifiers have a + on the front of them if they aren't negative
 *
 * The lib's `ensurePlus` does the work (#987). It takes a string, and callers
 * here pass numbers too (a computed modifier), so the value is converted on
 * the way in.
 *
 * @param {string|number} value - value to ensure has a plus
 * @param {boolean} includeZero - if true, will return +0 if the value is 0
 * @return {string} - value with + on the front if zero or positive
 */
export function ensurePlus (value, includeZero = true) {
  return libEnsurePlus(String(value ?? ''), includeZero)
}

/**
 * Replace the deed die in a damage formula with the value it rolled on the
 * attack, so damage uses the same deed roll instead of rolling it again.
 * Matches a signed deed die term whether it is written "+d4" (the weapon's
 * stored damage) or "+1d4" (a formula that went through the roll modifier
 * dialog, which Foundry writes with an explicit die count). A die without a
 * leading sign is the weapon's own damage die and is left alone, even when it
 * is the same size as the deed die (#527).
 * The deed die follows the weapon die in the damage formula, so any signed
 * dice of the same size inside the weapon die (e.g. "1d6+1d3") are skipped.
 * @param {string} formula - damage formula, e.g. "1d6+d3+1"
 * @param {string} deedDieFormula - the deed die that was rolled, e.g. "d3" or "1d3"
 * @param {number|string} deedResult - what the deed die rolled, e.g. 2
 * @param {string} [weaponDie] - the weapon's own damage die that leads the formula, e.g. "1d6+1d3"
 * @return {string} - formula with the deed die replaced, e.g. "1d6+2+1"
 */
export function substituteDeedDieResult (formula, deedDieFormula, deedResult, weaponDie = '') {
  const faces = String(deedDieFormula).match(/d(\d+)/)?.[1]
  if (!faces) return formula
  const deedDie = new RegExp(`([+-])(\\s*)1?d${faces}(?!\\d)`, 'g')
  let skip = String(weaponDie || '').match(deedDie)?.length || 0
  return formula.replace(deedDie, (match, sign, space) => {
    if (skip-- !== 0) return match
    return `${sign}${space}${deedResult}`
  })
}

/**
 * Normalize an action-dice expression to a single die of its first term.
 * 'Act 2d20' means two d20 *actions*, so the per-roll die is always one die
 * of the first listed faces: '2d20' → '1d20', '1d20,1d16' → '1d20',
 * '1d24' → '1d24'. A flat rider on that first die is part of the roll and
 * is kept ('1d20+4' → '1d20+4'), but additional dice are separate actions
 * and are dropped ('1d20+1d16' → '1d20'). Used to mirror the config
 * authoring string onto `attributes.actionDice.value` (importers and
 * migration) and to derive per-roll weapon/spell dies.
 * @param {string} value - action dice expression (comma or plus separated)
 * @return {string} - single-die formula or an empty string if no die found
 */
export function getSingleActionDie (value) {
  const first = String(value || '').split(',')[0]
  const match = first.match(/d(\d+)/)
  if (!match) return ''
  // Rider: flat +N/-N terms directly after the die — but never the count of
  // a following die term ('+1d16' is another action, not a +1 rider).
  const after = first.slice(first.indexOf(match[0]) + match[0].length)
  const rider = after.match(/^(?:[+-]\d+(?!\d*d\d))+/)?.[0] ?? ''
  return `1d${match[1]}${rider}`
}

/**
 * Infer the weapon die from a legacy-shape damage formula (`system.damage`
 * set with no `system.damageWeapon` recorded — older worlds and imports).
 *
 * Conservative by design: only recognizes a formula that is exactly the
 * bare die (`1d4`) or exactly die + the owning actor's current damage
 * bonus (`1d4-1` with bonus `-1`, tolerating a dropped `+0`). Anything
 * else — baked-in bonuses that no longer match, `@ab` deed forms, custom
 * expressions — returns '' so the caller leaves the stored formula alone
 * rather than baking a wrong attribution (#907).
 *
 * Dice outside `getFirstDie`'s 1-2-digit range (`d6` with no count,
 * `1d100`, `100d6`) never produce an exact match, so those formulas are
 * likewise declined and roll as stored — a conservative miss, never a
 * truncated die.
 *
 * @param {string} damage - the stored damage formula
 * @param {string} [bonus] - the actor's current damage bonus for the
 *   weapon's attack mode (e.g. `+2`, `-1`), if known
 * @return {string} - the weapon die, or an empty string if not confidently inferable
 */
export function inferWeaponDie (damage, bonus = '') {
  if (typeof damage !== 'string' || damage === '') {
    return ''
  }
  const die = getFirstDie(damage)
  if (!die) {
    return ''
  }
  if (damage === die) {
    return die
  }
  const total = `${die}${bonus || ''}`
  if (damage === total || damage === total.replaceAll('+0', '')) {
    return die
  }
  return ''
}

/**
 * Add #damage flavor to inline dice rolls that are followed by "damage", "additional damage", or "extra damage".
 * This makes the rolls clickable as damage rolls in chat, enabling "Apply Damage" context option.
 * Only modifies rolls that don't already have a flavor and are specifically damage rolls.
 * @param {string} text - Text containing inline roll syntax like [[1d6]]
 * @returns {string} - Text with #damage added to damage rolls, e.g. [[1d6 #damage]] damage
 */
export function addDamageFlavorToRolls (text) {
  if (!text) return text
  // Match inline rolls that contain dice notation (XdY) but don't already have a # flavor
  // Only match when followed by optional horizontal whitespace and "damage" (with optional "additional" or "extra" prefix)
  // Uses positive lookahead to check for "damage" without consuming it
  // Uses [ \t] instead of \s to avoid matching across newlines/sentences
  return text.replace(/\[\[([^\]#]*\d+d\d+[^\]#]*)\]\](?=[ \t]*(?:additional[ \t]+|extra[ \t]+)?damage)/gi, '[[$1 #damage]]')
}

/**
 * The rows of a RollTable matching a total. A total off either end of the
 * table reads the end row, where Foundry's own lookup finds nothing.
 * @param {RollTable} table
 * @param {number} total
 * @returns {TableResult[]}
 */
export function getTableRowsForTotal (table, total) {
  const rows = table.getResultsForRoll(total)
  if (rows.length) return rows
  const ranges = Array.from(table.results?.values?.() ?? [], r => r.range).filter(Array.isArray)
  if (!ranges.length) return rows
  const low = Math.min(...ranges.map(r => r[0]))
  const high = Math.max(...ranges.map(r => r[1]))
  const nearest = Math.min(high, Math.max(low, total))
  return nearest === total ? rows : table.getResultsForRoll(nearest)
}

/**
 * Draw a result from the crit table
 * @param roll - roll instance to use
 * @param critTableName - name of the crit table - like 'Crit Table III' -- might be localized, e.g. "Table d'critique III"
 */
export async function getCritTableResult (roll, critTableName) {
  // Make sure the roll is evaluated first
  if (!roll._evaluated) {
    await roll.evaluate()
  }

  // Extract the crit table suffix (e.g. "III" from "Crit Table III" or "T. dei Critici III")
  // The table name might be passed as either "Crit Table III" (English) or localized
  let critTableSuffix = critTableName

  // First try to remove the English "Crit Table " prefix (with space)
  if (critTableName.startsWith('Crit Table ')) {
    critTableSuffix = critTableName.substring('Crit Table '.length).trim()
  } else {
    // If not English, try with the localized text
    const critTableText = game.i18n.localize('DCC.CritTable')
    if (critTableName.startsWith(critTableText)) {
      critTableSuffix = critTableName.substring(critTableText.length).trim()
    }
  }

  let critTableCanonical = 'Crit Table ' + critTableSuffix

  // Check to see if this is the Elemental Crit/Fumble table.
  // `addPack` is idempotent (duplicate inserts are no-ops in
  // `TablePackManager.addPack`), so re-running on every EL crit while
  // the doc cache is warm is safe.
  if (critTableSuffix === 'EL') {
    critTableCanonical = 'Crit/Fumble Table EL'
    CONFIG.DCC.criticalHitPacks.addPack('dcc-core-book.dcc-monster-fumble-tables')
  }

  // Cache hit — the loaded RollTable doc is stable per session;
  // `getResultsForRoll(roll.total)` is cheap once the doc is in hand.
  let critTable = critTableDocCache.get(critTableCanonical)
  if (critTable === undefined) {
    critTable = await resolveCritTable(critTableCanonical)
    critTableDocCache.set(critTableCanonical, critTable)
  }

  if (critTable) {
    // A Luck penalty can take a 0-level or wizard crit under Crit Table I's
    // first row (0), which then reads that row
    const critResult = getTableRowsForTotal(critTable, roll.total)
    return critResult[0] || 'Unable to find crit result'
  }
}

/**
 * Walk the configured critical-hit packs + world tables for a crit
 * table whose name starts with `critTableCanonical`. Returns the
 * loaded Foundry `RollTable` document, or `null` when no match is
 * found. Pulled out of `getCritTableResult` so the cache-miss path
 * is a single named call.
 */
async function resolveCritTable (critTableCanonical) {
  for (const criticalHitPackName of CONFIG.DCC?.criticalHitPacks?.packs || []) {
    if (!criticalHitPackName) continue
    const pack = game.packs.get(criticalHitPackName)
    if (!pack) continue
    // Prefix + Babele-aware: translated indexes match on originalName (#799)
    const entry = findPackEntryByName(pack, critTableCanonical, { prefix: true })
    if (!entry) continue
    return await pack.getDocument(entry._id)
  }

  const worldCritTable = game.tables.find((entity) => docNameMatches(entity, critTableCanonical, { prefix: true }))
  if (worldCritTable) return worldCritTable

  return null
}

/**
 * Get a link to the crit table if available, otherwise return plain text
 * @param {string} critTableSuffix - The crit table suffix (e.g. "III", "IV")
 * @param {string} displayText - The text to display for the link
 * @returns {string} - A UUID link if the table is found, otherwise just the display text
 */
export async function getCritTableLink (critTableSuffix, displayText) {
  // Cache the resolved `@UUID[...]` prefix (without `{displayText}`)
  // so chat-card re-renders with different labels still get one walk.
  // A cached `null` means "no table found" and skips the rebuild.
  let uuidPrefix = critTableLinkCache.get(critTableSuffix)
  if (uuidPrefix === undefined) {
    uuidPrefix = resolveCritTableLink(critTableSuffix)
    critTableLinkCache.set(critTableSuffix, uuidPrefix)
  }

  if (uuidPrefix === null) return displayText
  return `${uuidPrefix}{${displayText}}`
}

/**
 * Walk the configured critical-hit packs + world tables for a crit
 * table whose name starts with the canonical form of
 * `critTableSuffix`. Returns the `@UUID[Compendium...|RollTable...]`
 * prefix (string) for the matching entry, or `null` when no match is
 * found. The caller concatenates `{displayText}` so the same suffix
 * can render with different labels.
 */
function resolveCritTableLink (critTableSuffix) {
  let critTableCanonical = 'Crit Table ' + critTableSuffix

  // Check to see if this is the Elemental Crit/Fumble table
  if (critTableSuffix === 'EL') {
    critTableCanonical = 'Crit/Fumble Table EL'
  }

  // Look up the crit table in compendium packs
  for (const criticalHitPackName of CONFIG.DCC?.criticalHitPacks?.packs || []) {
    if (!criticalHitPackName) continue
    const pack = game.packs.get(criticalHitPackName)
    if (!pack) continue
    // Prefix + Babele-aware: translated indexes match on originalName (#799)
    const entry = findPackEntryByName(pack, critTableCanonical, { prefix: true })
    if (entry) {
      return `@UUID[Compendium.${criticalHitPackName}.${entry._id}]`
    }
  }

  // Try in the local world
  const worldCritTable = game.tables.find((entity) => docNameMatches(entity, critTableCanonical, { prefix: true }))
  if (worldCritTable) {
    return `@UUID[RollTable.${worldCritTable.id}]`
  }

  return null
}

/**
 * Resolve a RollTable from a path string
 * @param {string} tablePath - a world table name, or a compendium path like 'scope.pack-name.Table Name'
 * @returns {Promise<Object|null>} - the RollTable document, or null if not found
 */
export async function getTableFromPath (tablePath) {
  if (!tablePath) { return null }

  // Compendium paths have at least three components: scope, pack name, table name
  const pathComponents = tablePath.split('.')
  if (pathComponents.length >= 3) {
    const packName = pathComponents.slice(0, 2).join('.')
    const tableName = pathComponents.slice(2).join('.')
    const pack = game.packs.get(packName)
    if (pack) {
      // Babele-aware: translated indexes match on originalName (#799)
      const entry = findPackEntryByName(pack, tableName)
      if (entry) {
        return pack.getDocument(entry._id)
      }
    }
  }

  // Fall back to a world table by name (or its untranslated original)
  return game.tables.getName(tablePath) ||
    game.tables.find?.((entity) => docNameMatches(entity, tablePath)) ||
    null
}

/**
 * Canonical name of the core-rules Mercurial Magic table. A world
 * RollTable with this name overrides whatever compendium table is
 * configured or registered — the same world-first rule the custom
 * fumble table uses (`Table 4-2: Fumbles`).
 */
export const MERCURIAL_MAGIC_TABLE_NAME = 'Table 5-2: Mercurial Magic'

/**
 * Resolve the configured mercurial-magic table *name* for a caster
 * class: per-class registry (`CONFIG.DCC.mercurialMagicTables[classKey]`,
 * populated by `dcc.registerMercurialMagicTable`) first, then the
 * `'default'` slot, then the legacy `CONFIG.DCC.mercurialMagicTable`
 * world-setting mirror. The legacy-field fallback covers callers that
 * pre-date the registry hook or worlds where only the setting is set.
 *
 * @param {string} [classKey] - Lowercase `system.details.sheetClass`
 * @returns {string|null}
 */
export function resolveMercurialMagicTableName (classKey) {
  if (typeof CONFIG === 'undefined') return null
  const registry = CONFIG?.DCC?.mercurialMagicTables || {}
  if (classKey && registry[classKey]) return registry[classKey]
  if (registry.default) return registry.default
  return CONFIG?.DCC?.mercurialMagicTable || null
}

/**
 * Whether `classKey` has its own table in the per-class registry
 * (`dcc.registerMercurialMagicTable`). Such a class is exempt from the
 * canonical `Table 5-2` world override — see {@link resolveMercurialMagicRollTable}.
 *
 * @param {string} [classKey] - Lowercase `system.details.sheetClass`
 * @returns {boolean}
 */
export function hasClassMercurialMagicTable (classKey) {
  if (typeof CONFIG === 'undefined' || !classKey) return false
  return !!CONFIG?.DCC?.mercurialMagicTables?.[classKey]
}

/**
 * World-table names that override the configured mercurial-magic table:
 * the bare name of the configured table (its compendium prefix stripped)
 * plus, unless `includeCanonical` is false, the canonical
 * `Table 5-2: Mercurial Magic`.
 *
 * @param {string|null} tableName - value from {@link resolveMercurialMagicTableName}
 * @param {Object} [options]
 * @param {boolean} [options.includeCanonical=true] - also match the canonical name
 * @returns {Array<string>}
 */
export function mercurialMagicWorldTableNames (tableName, { includeCanonical = true } = {}) {
  const names = includeCanonical ? [MERCURIAL_MAGIC_TABLE_NAME] : []
  if (tableName) {
    const parts = tableName.split('.')
    const bare = parts.length >= 3 ? parts.slice(2).join('.') : tableName
    if (bare && !names.includes(bare)) names.unshift(bare)
  }
  return names
}

/**
 * Resolve the mercurial-magic RollTable document for a caster class.
 *
 * Order: a world RollTable whose name matches one of
 * {@link mercurialMagicWorldTableNames} wins (so a Judge can drop a custom
 * `Table 5-2: Mercurial Magic` into the world and have it used even with
 * the Core Book module active); otherwise the configured compendium table
 * from {@link resolveMercurialMagicTableName}. Returns `null` when nothing
 * is found.
 *
 * A class with its own registered table (`dcc.registerMercurialMagicTable`,
 * e.g. XCC's blaster / gnome) is only overridden by a world table named
 * like that class table — the canonical `Table 5-2` name is the wizard's
 * table and must not hijack a class-specific one.
 *
 * @param {string} [classKey] - Lowercase `system.details.sheetClass`
 * @returns {Promise<Object|null>} the RollTable document, or null
 */
export async function resolveMercurialMagicRollTable (classKey) {
  const tableName = resolveMercurialMagicTableName(classKey)
  const classRegistered = hasClassMercurialMagicTable(classKey)

  // Exact-name lookup first, then a Babele-aware scan (translated name or
  // untranslated original) — see docNameMatches (#799).
  const names = mercurialMagicWorldTableNames(tableName, { includeCanonical: !classRegistered })
  const worldTable = names.map((name) => game.tables?.getName?.(name)).find(Boolean) ||
    game.tables?.find?.((entity) => docNameMatches(entity, names))
  if (worldTable) return worldTable

  if (!tableName) return null
  try {
    return await getTableFromPath(tableName)
  } catch (err) {
    // A corrupted pack / permission / socket error must not crash the cast.
    console.warn('DCC | resolveMercurialMagicRollTable: table lookup rejected', { tableName, err })
    return null
  }
}

/**
 * Name of the default PC fumble table. A world RollTable with this name
 * replaces the configured compendium fumble table.
 */
export const PC_FUMBLE_TABLE_NAME = 'Table 4-2: Fumbles'

/**
 * Find a RollTable by name for a weapon's fumble table override (#1110):
 * a world table first, then a compendium path (`scope.pack.Table`), then
 * the first RollTable compendium with a table of that name. Babele-aware.
 *
 * @param {string} tableName - table name or compendium path
 * @returns {Promise<Object|null>} the RollTable document, or null
 */
export async function findRollTableByName (tableName) {
  if (!tableName) { return null }
  const worldTable = game.tables?.find?.((entity) => docNameMatches(entity, tableName))
  if (worldTable) { return worldTable }
  try {
    const pathTable = await getTableFromPath(tableName)
    if (pathTable) { return pathTable }
    for (const pack of game.packs ?? []) {
      if (pack.documentName !== 'RollTable') { continue }
      const entry = findPackEntryByName(pack, tableName)
      if (entry) { return await pack.getDocument(entry._id) }
    }
  } catch (err) {
    console.warn('DCC | findRollTableByName: table lookup rejected', { tableName, err })
  }
  return null
}

/**
 * Draw a result from the fumble table
 * @param roll - roll instance to use
 * @param localTableName - name of the table to use. The default PC table is
 *   looked up as a world table, then the configured compendium table. Any
 *   other name is a weapon's fumble table override (#1110): it is looked up
 *   in the world and in compendiums, falling back to the default PC table
 *   when no table has that name.
 */
export async function getFumbleTableResult (roll, localTableName = PC_FUMBLE_TABLE_NAME) {
  if (localTableName && localTableName !== PC_FUMBLE_TABLE_NAME) {
    const overrideTable = await findRollTableByName(localTableName)
    if (overrideTable) {
      const fumbleResult = getTableRowsForTotal(overrideTable, roll.total)
      return fumbleResult[0] || 'Unable to find fumble result'
    }
    console.warn(`DCC | Fumble table "${localTableName}" not found, using ${PC_FUMBLE_TABLE_NAME}`)
    localTableName = PC_FUMBLE_TABLE_NAME
  }

  // First check for a local world table
  const worldFumbleTable = game.tables.find((entity) => docNameMatches(entity, localTableName))
  if (worldFumbleTable) {
    const fumbleResult = getTableRowsForTotal(worldFumbleTable, roll.total)
    return fumbleResult[0] || 'Unable to find fumble result'
  }

  // Lookup the fumble table in compendium packs if available
  const fumbleTableName = CONFIG.DCC.fumbleTable
  if (fumbleTableName) {
    const fumbleTablePath = fumbleTableName.split('.')
    let pack
    if (fumbleTablePath.length === 3) {
      pack = game.packs.get(fumbleTablePath[0] + '.' + fumbleTablePath[1])
    }
    if (pack) {
      // Babele-aware: translated indexes match on originalName (#799)
      const entry = findPackEntryByName(pack, fumbleTablePath[2])
      if (entry) {
        const table = await pack.getDocument(entry._id)
        const fumbleResult = getTableRowsForTotal(table, roll.total)
        return fumbleResult[0] || 'Unable to find fumble result'
      }
    }
  }
}

/**
 * Determine the fumble table name from a crit table name
 * @param {string} critTableName - name of the crit table - like 'III'
 * @return {string} - fumble table name - like 'Fumble Table H'
 */
export function getFumbleTableNameFromCritTableName (critTableName) {
  if (!critTableName) {
    return '(Table 4-2: Fumbles).' // Default PC fumble table
  }
  const humanoidCritTables = ['III', 'IV', 'V']
  if (humanoidCritTables.some(ctn => critTableName.includes(ctn))) {
    return 'Fumble Table H'
  }
  // Check for EL suffix (works with both English and localized)
  if (critTableName === 'EL' || critTableName.endsWith(' EL')) {
    return 'Crit/Fumble Table EL'
  }
  return `Fumble Table ${critTableName}`
}

/**
 * Draw a result from the monster fumble table
 * @param roll - roll instance to use
 * @param fumbleTableName - name of the fumble table - like 'Fumble Table M'
 */
export async function getNPCFumbleTableResult (roll, fumbleTableName) {
// Lookup the fumble table if available
  if (fumbleTableName) {
    const fumblePackName = 'dcc-core-book.dcc-monster-fumble-tables'
    const pack = game.packs.get(fumblePackName)
    if (pack) {
      // Prefix + Babele-aware: translated indexes match on originalName (#799)
      const entry = findPackEntryByName(pack, fumbleTableName, { prefix: true })
      if (entry) {
        const table = await pack.getDocument(entry._id)
        const fumbleResult = getTableRowsForTotal(table, roll.total)
        return fumbleResult[0] || 'Unable to find fumble result'
      }
    }

    // Fall back to searching world tables by name
    const worldTable = game.tables.find((entity) => docNameMatches(entity, fumbleTableName, { prefix: true }))
    if (worldTable) {
      const fumbleResult = getTableRowsForTotal(worldTable, roll.total)
      return fumbleResult[0] || 'Unable to find fumble result'
    }
  }
}

/**
 * Should a modifier/adjustment dialog show for this click?
 * The "Show Roll Modifier by Default" setting XOR ctrl/cmd — so the modifier
 * key always flips whatever the setting makes the default.
 * @param {Event} event The triggering click event (may be undefined)
 * @returns {boolean}
 */
export function wantsModifierDialog (event) {
  let dflt = false
  try { dflt = game.settings.get('dcc', 'showRollModifierByDefault') } catch { dflt = false }
  return !!(dflt ^ (event?.ctrlKey || event?.metaKey))
}

/** The die an untrained skill check rolls (#969). */
export const UNTRAINED_SKILL_DIE = '1d10'

/**
 * The full id of a pack named in a module's manifest.
 * @param {string} moduleId
 * @param {string} name  A pack name from that module, or a full `package.pack` id
 * @returns {string}
 */
export function resolvePackId (moduleId, name) {
  return name.includes('.') ? name : `${moduleId}.${name}`
}
