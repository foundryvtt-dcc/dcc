/* global CONFIG, console, game */

/**
 * Foundry → dcc-core-lib spell input builders.
 *
 * Adapter paths:
 *   - `buildSpellCastInput(actor, spellItem, options)` — lib
 *     `SpellCastInput` for `castSpell` (generic-castingMode path,
 *     session 1). Uses `syntheticGenericProfile()` so the lib sees a
 *     side-effect-free caster.
 *   - `buildSpellCheckArgs(actor, spellItem, options)` — returns
 *     `{ character, input, profile }` for `calculateSpellCheck`
 *     (wizard / cleric / elf paths). Looks up the real caster
 *     profile via `getCasterProfile(classId)`, builds a lib
 *     `SpellbookEntry` from the Foundry spell item, and populates
 *     `character.state.classState.<type>.spellbook` so the lib's
 *     orchestration finds the entry. Returns `null` when the actor's
 *     class has no lib-side caster profile — callers should fall
 *     back to the legacy path.
 *   - `loadDisapprovalTable(actor)` / `loadMercurialMagicTable(classKey)` /
 *     `loadPatronTaintTable(actor)` — async. Each returns a lib
 *     `SimpleTable` / `MercurialTable` loaded from a configured
 *     Foundry `RollTable` (compendium or world), or `null` when
 *     unavailable. `loadMercurialMagicTable` takes a lowercase class
 *     key (e.g. `'wizard'`, `'elf'`, `'gnome'`); a world table named
 *     after the configured table (or `Table 5-2: Mercurial Magic`)
 *     wins, then the per-class registry via
 *     `resolveMercurialMagicTableName` — see
 *     `dcc.registerMercurialMagicTable` (Group E session 1).
 *
 * Session 4 populates `wizard.patron` / `elf.patron` so
 * `getPatronId(character)` resolves; D3a (2026-04-24) additionally
 * threads `input.patronTaintChance` + `input.isPatronSpell` so the
 * lib's RAW creeping-chance + result-table triggers fire. Post-cast,
 * `_castViaCalculateSpellCheck` persists `result.newPatronTaintChance`
 * back to `system.class.patronTaintChance`.
 *
 * Session 5 adds spellburn + mercurial wiring:
 *   - `input.spellburn` is forwarded from `options.spellburn` when the
 *     caller provides an ability-burn commitment. Callers today pass
 *     it programmatically — the spellburn modifier-dialog UI (see
 *     `roll-modifier.js`) still sits on the legacy path until a
 *     dedicated dialog-adapter lands.
 *   - `spellbookEntry.mercurialEffect` is populated from the Foundry
 *     item's stored mercurial effect so the lib's `onMercurialEffect`
 *     event fires per cast; when no mercurial is stored yet on a
 *     wizard / elf spell, the adapter pre-rolls one via
 *     `rollMercurialIfMissing` (see `module/actor.js`).
 */

import { getCasterProfile } from '../vendor/dcc-core-lib/index.js'
import { spellburnCommitmentFor } from '../spellburn.mjs'
import { disapprovalDieFaces, disapprovalIncreasesOnFailure } from './disapproval-traits.mjs'
import { actorToCharacter } from './character-accessors.mjs'
import { disapprovalTableCache, mercurialMagicTableCache } from './table-cache.mjs'
import { normalizeLibDie } from './attack-input.mjs'
import { normalizeSpellLevel } from '../spell-check-success.mjs'
import { MERCURIAL_MAGIC_TABLE_NAME, docNameMatches, findPackEntryByName, getMercurialSpecial, getSingleActionDie, hasClassMercurialMagicTable, resolveMercurialMagicRollTable, resolveMercurialMagicTableName } from '../utilities.js'

// Re-exported so existing importers of the name resolver keep working.
export { resolveMercurialMagicTableName }

/**
 * Caster-type whitelist declared on spell definitions for the
 * lib's `calculateSpellCheck` gate (`spell.casterTypes.includes(
 * profile.type)`). Liberal superset — the Foundry adapter does not
 * yet differentiate spell availability per caster type.
 */
const DEFAULT_SPELL_CASTER_TYPES = Object.freeze(['wizard', 'cleric', 'elf', 'generic'])

/**
 * Synthetic caster profile for the generic-castingMode path. Every
 * side-effect flag off — no spell loss, corruption, disapproval,
 * spellburn, or mercurial magic. Matches DCC's idol-magic /
 * side-effect-free semantics.
 */
export function syntheticGenericProfile (spellCheckAbility = 'int') {
  return {
    type: 'generic',
    spellCheckAbility,
    usesMercurial: false,
    usesCorruption: false,
    usesDisapproval: false,
    canSpellburn: false,
    lostSpellRecovery: 'rest'
  }
}

function deriveSpellId (spellItem) {
  return spellItem?.id || spellItem?.name || 'generic-spell-check'
}

/**
 * Lib action-die input for a spell check, keeping the dice count: a spell
 * set to `2d12` rolls both dice. `normalizeLibDie` drops the count, which is
 * right for a stat block's `2d20` (two actions), so pass the actor's own
 * action dice through `getSingleActionDie` first. Only a plain `NdM` keeps
 * its count; one with a dice modifier (`2d20kh`) rolls a single die.
 *
 * @param {string} formula
 * @returns {{actionDie: string, actionDieCount: number}}
 */
export function spellActionDice (formula) {
  const count = /^\s*(\d+)d\d+(?![a-z0-9<>=!])/i.exec(String(formula ?? ''))?.[1]
  return {
    actionDie: normalizeLibDie(formula),
    actionDieCount: Math.max(1, Number(count) || 1)
  }
}

function deriveActionDice (actor, spellItem) {
  return spellActionDice(
    spellItem?.system?.spellCheck?.die ||
    actor.system.class?.spellCheckOverrideDie ||
    getSingleActionDie(actor.system.attributes?.actionDice?.value)
  )
}

function deriveAbility (actor, options) {
  const abilityId = options.abilityId || actor.system.class?.spellCheckAbility || 'int'
  const ability = actor.system.abilities?.[abilityId] || {}
  return {
    abilityId,
    // abilityScore is informational pass-through — nothing in the lib's
    // resolution path reads it (spellburn caps come from the adapter's
    // dialog descriptor in rolls-spell-mixin, built from the base score).
    // abilityModifier is what feeds the check math: the prepared mod,
    // which follows the effective score (value + otherMod, #801).
    abilityScore: Number(ability.value) || 10,
    abilityModifier: Number(ability.mod) || 0
  }
}

/**
 * Build a lib `SpellDefinition` from a Foundry spell item.
 */
function buildSpellDefinition (spellItem) {
  return {
    id: deriveSpellId(spellItem),
    name: spellItem?.name || '',
    level: normalizeSpellLevel(spellItem?.system?.level),
    description: '',
    range: '',
    duration: '',
    castingTime: '',
    save: '',
    casterTypes: DEFAULT_SPELL_CASTER_TYPES,
    results: []
  }
}

/**
 * Convert the Foundry spell item's `system.mercurialEffect` to a lib
 * `MercurialEffect`. Returns `null` when the item has no rolled effect
 * (the `value` field is the d100 roll total; absent until the wizard
 * rolls via `DCCItem.rollMercurialMagic` or the adapter's first-cast
 * auto-roll).
 */
function readMercurialEffect (spellItem) {
  const me = spellItem?.system?.mercurialEffect
  if (!me) return null
  const rollValue = Number(me.value)
  if (!Number.isFinite(rollValue) || rollValue === 0) return null
  return {
    rollValue,
    summary: me.summary || '',
    description: me.description || '',
    displayOnCast: me.displayInChat !== false
  }
}

/**
 * Build a lib `SpellbookEntry` from a Foundry spell item. Only the
 * fields the lib actually reads (`spellId`, `lost`, optional
 * `mercurialEffect` / `manifestation` / `lastResult`).
 */
export function buildSpellbookEntry (spellItem, spellId) {
  const entry = {
    spellId,
    // Gated on the automation setting: the sheets expose a manual Lost
    // checkbox, and with automation off `processSpellCheck` still cast the
    // spell. Marking the lib entry lost unconditionally made the lib refuse
    // the cast with a RAW ENGLISH error string — untranslated, and a cast
    // legacy allowed (#923). The dispatcher's own pre-check already warns,
    // localized, when the setting IS on.
    lost: !!spellItem?.system?.lost && !!game.settings?.get?.('dcc', 'automateWizardSpellLoss')
  }
  const lastResult = Number(spellItem?.system?.lastResult)
  if (Number.isFinite(lastResult) && lastResult !== 0) {
    entry.lastResult = lastResult
  }
  const mercurialEffect = readMercurialEffect(spellItem)
  if (mercurialEffect) {
    entry.mercurialEffect = mercurialEffect
  }
  return entry
}

/**
 * Build a lib `SpellCastInput` for the generic-castingMode adapter
 * path. Side-effect-free — uses `syntheticGenericProfile` so
 * `castSpell`'s spell-loss / corruption / disapproval branches all
 * stay dormant.
 */
export function buildSpellCastInput (actor, spellItem, options = {}) {
  const { abilityId, abilityScore, abilityModifier } = deriveAbility(actor, options)
  const casterLevel = Number(actor.system.details?.level?.value ?? 0)
  const actionDice = deriveActionDice(actor, spellItem)
  const spell = buildSpellDefinition(spellItem)

  return {
    spell,
    spellbookEntry: buildSpellbookEntry(spellItem, spell.id),
    casterProfile: syntheticGenericProfile(abilityId),
    casterLevel,
    abilityScore,
    abilityModifier,
    ...actionDice
  }
}

/**
 * Resolve the lib caster profile for the actor's class. Returns
 * `null` when no lib-side profile exists (e.g. Warrior, Thief, or a
 * homebrew class unknown to `getCasterProfile`) — the adapter treats
 * that as a signal to derive the profile from the spell's own
 * castingMode instead (see `_rollSpellCheckViaAdapter`).
 */
function resolveCasterProfile (actor) {
  const classId = (actor.system.class?.className || '').toLowerCase()
  if (!classId) return null
  return getCasterProfile(classId) ?? null
}

/**
 * Build `{ character, input, profile }` for the lib's
 * `calculateSpellCheck`. The returned `character` extends
 * `actorToCharacter` with:
 *   - `identity.birthAugur.multiplier` + `identity.startingLuck` —
 *     read by the lib's luck-modifier helpers. Session 2 does not
 *     migrate luck burn, so defaults are sensible (multiplier 1,
 *     startingLuck from `abilities.lck.max`).
 *   - `state.classState.<profile.type>.spellbook` — single-entry
 *     spellbook so `calculateSpellCheck`'s `findSpellEntry` lookup
 *     succeeds. The entry mirrors the Foundry item's `system.lost`
 *     field; marking-lost is a result-of-cast effect handled via
 *     `onSpellLost` in `spell-events.mjs`.
 *
 * Profile selection:
 *   - When `options.castingModeOverride` is supplied (Phase 3
 *     session 24 / D4 — wizard-castingMode spell on a cleric actor,
 *     cleric-castingMode spell on a non-cleric actor), the lib-side
 *     `getCasterProfile(override)` resolves the override profile,
 *     classState is keyed by the override's `type`, and the
 *     `_castViaCalculateSpellCheck` caller passes the profile as
 *     `SpellCheckOptions.profileOverride` so the lib's behavior
 *     follows the spell's mechanic class rather than the actor's.
 *   - Without an override, the actor's class profile is resolved via
 *     `resolveCasterProfile(actor)`. Returns `null` when the actor's
 *     class has no lib-side caster profile; the caller
 *     (`_rollSpellCheckViaAdapter`) then retries with the spell's own
 *     castingMode as the override so the cast stays adapter-owned.
 *
 * @param {Object} actor - DCCActor
 * @param {Object} spellItem - Foundry spell item
 * @param {Object} [options] - Call-site options. Reads `abilityId`,
 *   `castingModeOverride`.
 * @returns {Object|null}
 */
export function buildSpellCheckArgs (actor, spellItem, options = {}) {
  const baseProfile = options.castingModeOverride
    ? (getCasterProfile(options.castingModeOverride) ?? null)
    : resolveCasterProfile(actor)
  if (!baseProfile) return null
  // The actor's class traits tune the lib's disapproval rules (#1001).
  const profile = baseProfile.usesDisapproval
    ? {
        ...baseProfile,
        disapprovalDieFaces: disapprovalDieFaces(actor),
        disapprovalIncreasesOnFailure: disapprovalIncreasesOnFailure(actor)
      }
    : baseProfile

  const spell = buildSpellDefinition(spellItem)
  const spellbookEntry = buildSpellbookEntry(spellItem, spell.id)

  const base = actorToCharacter(actor)
  const startingLuck = Number(
    actor.system.abilities?.lck?.max ??
    actor.system.abilities?.lck?.value ??
    0
  )

  const classState = {
    ...(base.state?.classState || {}),
    [profile.type]: {
      spellbook: { spells: [spellbookEntry] }
    }
  }

  // Cleric profile needs a disapproval range so the lib's
  // `getDisapprovalRange(character)` read succeeds. Fall back to the
  // lib's default (1) if the actor has no value yet.
  if (profile.type === 'cleric') {
    const disapprovalRange = Number(actor.system.class?.disapproval)
    classState.cleric = {
      ...classState.cleric,
      disapprovalRange: Number.isFinite(disapprovalRange) && disapprovalRange > 0
        ? disapprovalRange
        : 1
    }
  }

  // Wizard / elf profiles can be patron-bound. Populate the patron id
  // so `getPatronId(character)` returns the actor's bound patron and the
  // lib records `castInput.patron`. D3a (2026-04-24) routes patron taint
  // fully through the lib's RAW pipeline — creeping-chance + result-table
  // triggers — and the adapter persists `newPatronTaintChance` via
  // `_castViaCalculateSpellCheck`'s post-cast update. No Foundry-side
  // mechanic remains.
  if (profile.type === 'wizard' || profile.type === 'elf') {
    const patron = actor.system.class?.patron
    if (patron) {
      classState[profile.type] = {
        ...classState[profile.type],
        patron
      }
    }
  }

  const character = {
    ...base,
    identity: {
      ...base.identity,
      startingLuck,
      birthAugur: { multiplier: 1 }
    },
    state: {
      ...base.state,
      classState
    }
  }

  const actionDice = deriveActionDice(actor, spellItem)
  const abilityId = options.abilityId || profile.spellCheckAbility

  const input = {
    spell,
    ...actionDice
  }

  // Session 5 — spellburn commitment. The caller (not wired yet to the
  // roll-modifier dialog; see module docstring) passes a lib
  // `SpellburnCommitment` via `options.spellburn`. The lib's
  // `calculateSpellCheck` forwards it to `castInput.spellburn`; the
  // `onSpellburnApplied` bridge in `spell-events.mjs` subtracts the
  // burn from the actor's ability scores post-cast. Only wizard /
  // elf profiles have `canSpellburn: true` in the lib — for cleric
  // the commitment is dropped by `buildSpellCheckModifiers`. Only the
  // abilities the actor's class burns from are forwarded (#1187), so a
  // programmatic caller can't burn an ability the dialog wouldn't offer.
  const spellburn = spellburnCommitmentFor(actor, options.spellburn)
  if (spellburn) {
    input.spellburn = spellburn
  }

  // D3a — patron-taint plumbing for wizard / elf.
  // `patronTaintChance`: parsed from `system.class.patronTaintChance`
  //   (stored on the actor as a percent string like "3%"; defaults to 1
  //   when absent or unparseable).
  // `isPatronSpell`: `isPatronSpellItem` below, the same test
  //   `processSpellCheck` uses (#981).
  if (profile.type === 'wizard' || profile.type === 'elf') {
    const chanceStr = actor.system.class?.patronTaintChance
    const parsedChance = parseInt(chanceStr, 10)
    input.patronTaintChance = Number.isFinite(parsedChance) && parsedChance >= 1
      ? parsedChance
      : 1

    input.isPatronSpell = isPatronSpellItem(spellItem)
  }

  return { character, input, profile, abilityId }
}

/**
 * Is this spell item a patron spell, for the patron-taint check?
 *
 * A name containing "Patron" (Patron Bond, Invoke Patron) or a configured
 * `system.associatedPatron`. The adapter cast path and `processSpellCheck`
 * both use this, so the two always agree on which casts risk taint (#981).
 * @param {Object} item   The spell item (or an item-like object)
 * @returns {boolean}
 */
export function isPatronSpellItem (item) {
  const spellName = item?.name || ''
  return spellName.includes('Patron') || !!item?.system?.associatedPatron
}

/**
 * Walk a Foundry `RollTable`'s results list, producing `[min, max,
 * source]` triples for any entry with a valid numeric range.
 * Shared by `toLibSimpleTable` + `toLibMercurialTable` — the only
 * difference between the two is the per-entry projection.
 */
function foundryTableEntries (foundryTable, project) {
  const results = foundryTable?.results
  if (!results) return null
  const entries = []
  for (const entry of results) {
    const [min, max] = Array.isArray(entry.range) ? entry.range : [0, 0]
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue
    entries.push(project(entry, min, max))
  }
  if (entries.length === 0) return null
  return entries
}

/**
 * Convert a Foundry `RollTable` document to a lib `SimpleTable`. The
 * lib's `lookupSimple` indexes entries by `[min, max]` ranges, so
 * each Foundry `TableResult` maps to one entry.
 */
function toLibSimpleTable (foundryTable) {
  const entries = foundryTableEntries(foundryTable, (entry, min, max) => ({
    min,
    max,
    text: entry.description || entry.text || entry.name || ''
  }))
  if (!entries) return null
  return {
    id: foundryTable.id || foundryTable.name || 'foundry-table',
    name: foundryTable.name || '',
    entries
  }
}

/**
 * Convert a Foundry `RollTable` document to a lib `MercurialTable`.
 * Per-entry shape carries `summary` + `description` + `displayOnCast`
 * so the lib's `MercurialEffect` lookup (see `spells/mercurial.js`)
 * builds a complete effect. Summary is the first sentence of the
 * Foundry row description (mirrors `DCCItem.rollMercurialMagic:583`
 * which splits on `.` for the item's stored summary).
 *
 * Special (roll-again) entries — `flags.dcc.mercurial` or the legacy
 * text form, resolved by `getMercurialSpecial` — map onto the lib's
 * `entry.special`, so the lib's `rollMercurialMagic` expands them into
 * sub-effects instead of returning the instruction text (issue #339).
 */
function toLibMercurialTable (foundryTable) {
  const entries = foundryTableEntries(foundryTable, (entry, min, max) => {
    const text = entry.description || entry.text || entry.name || ''
    const summary = text.split('.')[0] || text
    const libEntry = {
      min,
      max,
      summary,
      description: text,
      displayOnCast: true
    }
    const special = getMercurialSpecial(entry)
    if (special) {
      libEntry.special = special
    }
    return libEntry
  })
  if (!entries) return null
  return {
    id: foundryTable.id || foundryTable.name || 'foundry-table',
    name: foundryTable.name || '',
    entries
  }
}

/**
 * The full path of a disapproval table that is stored by name only, which is
 * how a new character starts (`Disapproval`): the key of the matching entry in
 * the sheet's table list, `<pack>.<table>` or a world table's name. Anything
 * already resolved, or matching no table, is returned unchanged.
 *
 * @param {string} tableName - `system.class.disapprovalTable`.
 * @returns {string}
 */
export function resolveDisapprovalTablePath (tableName) {
  if (!tableName) return tableName
  const listed = CONFIG.DCC?.disapprovalTables?.[tableName]
  if (listed) return listed.path
  const packs = CONFIG.DCC?.disapprovalPacks?.packs ?? []
  if (packs.some((packName) => tableName.startsWith(`${packName}.`))) return tableName
  // Babele-aware: the list above is keyed by translated names (issue #799).
  for (const packName of packs) {
    const entry = findPackEntryByName(game.packs?.get?.(packName), tableName)
    if (entry) return `${packName}.${entry.name}`
  }
  return tableName
}

/**
 * Load the actor's configured disapproval table and convert it to
 * the lib's `SimpleTable` shape. Reads from the compendium pack
 * registry (`CONFIG.DCC.disapprovalPacks`) first, then falls back
 * to world tables — mirrors the resolution order the legacy
 * `_onRollDisapproval` walks (`actor.js:2858-2886`).
 *
 * Returns `null` when no table is resolvable (no pack configured,
 * table missing, or running under the Vitest mock environment with
 * no `CONFIG.DCC.disapprovalPacks` registry). Callers drop the
 * `input.disapprovalTable` field; the lib's `handleClericDisapproval`
 * then detects the triggered natural roll but skips the table-driven
 * sub-roll (which is the legacy behavior when the table is missing).
 *
 * Sessions 4–5 (corruption, patron taint, spellburn, mercurial) will
 * reuse the same Foundry-RollTable → lib-SimpleTable adapter via
 * `toLibSimpleTable`. Extract a shared loader then if the lookup
 * logic stays identical.
 *
 * @param {Object} actor - DCCActor (reads `system.class.disapprovalTable`).
 * @returns {Promise<Object|null>}
 */
export async function loadDisapprovalTable (actor) {
  const tableName = resolveDisapprovalTablePath(actor?.system?.class?.disapprovalTable)
  if (!tableName) return null

  // Cache hit — same tableName returns the same lib SimpleTable until a
  // world-RollTable lifecycle hook fires (`table-cache.mjs` invalidator).
  if (disapprovalTableCache.has(tableName)) {
    return disapprovalTableCache.get(tableName)
  }

  const libTable = await resolveDisapprovalTable(tableName)
  disapprovalTableCache.set(tableName, libTable)
  return libTable
}

async function resolveDisapprovalTable (tableName) {
  const packManager = (typeof CONFIG !== 'undefined' && CONFIG?.DCC?.disapprovalPacks) || null
  const packs = packManager?.packs || []

  for (const packName of packs) {
    if (!packName) continue
    const pack = game.packs?.get?.(packName)
    if (!pack) continue
    // Only this pack's tables can match the `packName.tableName` path; match
    // the tail Babele-aware so a translated index still resolves (issue #799).
    if (!tableName.startsWith(`${packName}.`)) continue
    const entry = findPackEntryByName(pack, tableName.slice(packName.length + 1))
    if (!entry) continue
    let doc
    try {
      doc = await pack.getDocument(entry._id)
    } catch (err) {
      // Corrupted pack entry, permission error, or socket failure —
      // continue the walk so the world-table fallback (and, failing
      // that, the null return) can take over instead of crashing the
      // cast with an unhandled rejection.
      console.warn('[DCC adapter] loadDisapprovalTable: pack.getDocument rejected', { packName, entryId: entry._id, err })
      continue
    }
    const libTable = toLibSimpleTable(doc)
    if (libTable) return libTable
  }

  // Fall back to world tables — same resolution pattern as the legacy
  // `_onRollDisapproval` walk: strip the pack prefix if present and
  // match by name.
  const worldTableName = tableName.includes('.')
    ? tableName.split('.').pop()
    : tableName
  const worldTable = game.tables?.find?.((t) => docNameMatches(t, worldTableName))
  if (worldTable) {
    const libTable = toLibSimpleTable(worldTable)
    if (libTable) return libTable
  }

  return null
}

/**
 * Load the mercurial magic table and convert it to the lib's
 * `MercurialTable` shape. Resolution is `resolveMercurialMagicRollTable`
 * in `utilities.js`: a world RollTable named after the configured table
 * (or `Table 5-2: Mercurial Magic`) first, then the per-class registry /
 * `'default'` slot / legacy world-setting compendium table. Shared with
 * the item-sheet `DCCItem.rollMercurialMagic` path so both agree.
 *
 * Returns `null` when no table is resolvable (nothing registered, pack
 * missing, unit-test env). Callers should skip mercurial pre-rolling
 * in that case — matches legacy "fall back to just displaying the
 * roll" behavior.
 *
 * Cached per resolved table name (the canonical name stands in when
 * nothing is configured). A class-registered resolution is keyed
 * separately (`class:` prefix) because the resolver skips the canonical
 * world override for it, so the same name can map to a different table.
 * World-RollTable lifecycle hooks clear the cache.
 *
 * @param {string} [classKey] - Lowercase `sheetClass` for per-class lookup.
 * @returns {Promise<Object|null>}
 */
export async function loadMercurialMagicTable (classKey) {
  if (typeof CONFIG === 'undefined') return null
  const tableName = resolveMercurialMagicTableName(classKey) || MERCURIAL_MAGIC_TABLE_NAME
  const cacheKey = hasClassMercurialMagicTable(classKey) ? `class:${tableName}` : tableName

  if (mercurialMagicTableCache.has(cacheKey)) {
    return mercurialMagicTableCache.get(cacheKey)
  }

  const doc = await resolveMercurialMagicRollTable(classKey)
  const libTable = doc ? toLibMercurialTable(doc) : null
  mercurialMagicTableCache.set(cacheKey, libTable)
  return libTable
}

/**
 * Load the patron-taint manifestation table for the actor's bound
 * patron. The DCC core rulebook (pp. 320-346) lists a d6 manifestation
 * table per patron; both `dcc-core-book` and `xcc-core-book` ship
 * these as `RollTable` documents named `Patron Taint: ${patron}`.
 *
 * Adapter walks `CONFIG.DCC.patronTaintPacks` (a `TablePackManager`
 * seeded in `module/dcc.js` with the core + xcc side-effect packs;
 * sibling modules can push their own packs too) looking for a table
 * whose name matches `Patron Taint: ${actor.system.class.patron}`.
 * Falls back to world tables. Returns a lib `SimpleTable` for the
 * lib's `rollPatronTaint` to index against.
 *
 * Graceful null: returns `null` when the actor has no patron set,
 * no pack is registered, no matching table is found, or we're in the
 * Vitest mock env. Callers drop `input.patronTaintTable`; the lib's
 * `applyPatronTaintAcquisition` then falls back to the minimal
 * "Patron taint from ${patronId}" event message (see the `onPatronTaint`
 * bridge in `spell-events.mjs`).
 *
 * Match is exact on `Patron Taint: ${patron}` first, then case-
 * insensitive on the tail — the official Bobugbubilz / Azi Dahaka /
 * Sezrekan tables use capitalized patron names, but "the King of
 * Elfland" (note: lowercase "the") needs the case-insensitive pass
 * so an actor whose `system.class.patron` is "The King of Elfland"
 * still resolves.
 *
 * @param {Object} actor - DCCActor (reads `system.class.patron`).
 * @returns {Promise<Object|null>}
 */
export async function loadPatronTaintTable (actor) {
  const patron = actor?.system?.class?.patron
  if (!patron || typeof patron !== 'string' || !patron.trim()) return null

  const expectedName = `Patron Taint: ${patron.trim()}`
  const expectedLower = expectedName.toLowerCase()

  // Names a table can be matched under — the display name plus the
  // untranslated original a Babele-translated pack index carries, so the
  // reconstructed English `Patron Taint: <patron>` still resolves in a
  // translated world (issue #799).
  const namesOf = (doc) =>
    [doc?.name, doc?.originalName, doc?.flags?.babele?.originalName]
      .filter((name) => typeof name === 'string')

  const packManager = (typeof CONFIG !== 'undefined' && CONFIG?.DCC?.patronTaintPacks) || null
  const packs = packManager?.packs || []

  for (const packName of packs) {
    if (!packName) continue
    const pack = game.packs?.get?.(packName)
    if (!pack) continue
    const entry =
      pack.index?.find?.((e) => namesOf(e).includes(expectedName)) ||
      pack.index?.find?.((e) => namesOf(e).some((name) => name.toLowerCase() === expectedLower))
    if (!entry) continue
    let doc
    try {
      doc = await pack.getDocument(entry._id)
    } catch (err) {
      // Corrupted pack entry, permission error, or socket failure —
      // continue the walk so remaining packs (and the world-table
      // fallback) can take over instead of crashing the cast with an
      // unhandled rejection.
      console.warn('[DCC adapter] loadPatronTaintTable: pack.getDocument rejected', { packName, entryId: entry._id, err })
      continue
    }
    const libTable = toLibSimpleTable(doc)
    if (libTable) return libTable
  }

  // World-table fallback — match the full `Patron Taint: <patron>`
  // name, with case-insensitive fallback as above.
  const worldTable =
    game.tables?.find?.((t) => namesOf(t).includes(expectedName)) ||
    game.tables?.find?.((t) => namesOf(t).some((name) => name.toLowerCase() === expectedLower))
  if (worldTable) {
    const libTable = toLibSimpleTable(worldTable)
    if (libTable) return libTable
  }

  return null
}

/**
 * Resolve a spell item's configured results table — the RollTable whose row
 * is the spell's actual effect.
 *
 * Mirrors the lookup `DCCItem.rollSpellCheck` performs (`module/item/spell-mixin.mjs`):
 * an explicit compendium named by `system.results.collection` wins, falling
 * back to the world tables, matching on either the table's name or the bare
 * id from a `RollTable.<id>` reference.
 *
 * Returns the Foundry document, NOT a lib table: the adapter renders the row
 * through `game.dcc.SpellResult.addChatMessage`, the same renderer the legacy
 * path uses, so the card is identical whichever entry point cast the spell
 * (#923). Feeding the table into the lib's `input.resultTable` instead would
 * also change tier / spell-loss classification, which is a separate call.
 *
 * Deliberately unmemoized. The disapproval / mercurial / patron-taint loaders
 * cache because they resolve one shared table per class; this resolves a
 * different table per spell, and `getResultsForRoll` on an in-hand document
 * is cheap.
 *
 * @param {Object} spellItem - The Foundry spell item being cast.
 * @returns {Promise<Object|null>} The RollTable document, or null when the
 *   spell configures no table or the configured one resolves nowhere (the
 *   caller then renders the no-table card, matching legacy).
 */
export async function loadSpellResultsTable (spellItem) {
  const resultsRef = spellItem?.system?.results
  if (!resultsRef?.table) return null

  const predicate = (t) =>
    t.name === resultsRef.table || t._id === resultsRef.table.replace('RollTable.', '')

  if (resultsRef.collection) {
    const pack = game.packs?.get(resultsRef.collection)
    // The legacy lookup dereferenced `entry._id` unguarded, so a spell
    // pointing at a table its pack no longer carries threw out of the cast.
    // Fall through to the world tables instead.
    const entry = pack?.index?.find(predicate)
    if (entry) {
      try {
        const doc = await pack.getDocument(entry._id)
        if (doc) return doc
      } catch (err) {
        // Matches the other three loaders in this file: a corrupted entry or a
        // permission / socket failure falls through to the world tables rather
        // than throwing out of a cast whose dice are already rolled.
        console.warn('DCC | Spell results table fetch failed; falling back to world tables', { table: resultsRef.table, err })
      }
    }
  }

  return game.tables?.contents?.find(predicate) ?? null
}
