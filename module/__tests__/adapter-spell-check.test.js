/* global rollToMessageMock, ChatMessage, uiNotificationsWarnMock, gameSettingsGetMock, actorUpdateMock, CONFIG, game, Hooks */
/**
 * Adapter round-trip test — Phase 2 (spell check).
 *
 * Dispatcher + adapter coverage:
 *   DCCActor.rollSpellCheck →
 *     (generic item + no patron + not Cleric) → _castViaCastSpell
 *     (wizard item + no patron + not Cleric) → _castViaCalculateSpellCheck
 *     (cleric item + no patron + Cleric actor) → _castViaCalculateSpellCheck
 *     (patron-bound | naked | mismatched casting mode) → legacy
 *
 * Wizard path exercises the `calculateSpellCheck` route with a real
 * `getCasterProfile('wizard')` profile and a single-entry spellbook
 * built from the spell item. Cleric path uses `getCasterProfile('cleric')`
 * with `disapprovalRange` populated on `character.state.classState.cleric`.
 * The `onSpellLost` / `onDisapprovalIncreased` event bridges are each
 * covered by dedicated tests against `createSpellEvents` so we don't
 * need to drive the lib to those specific outcomes in the round-trip.
 */

import { expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import DCCActor from '../actor.js'
import DCCItem from '../item.js'
import { createSpellEvents } from '../adapter/spell-events.mjs'
import { buildSpellCastInput, buildSpellCheckArgs, loadDisapprovalTable, loadMercurialMagicTable, loadPatronTaintTable, loadSpellResultsTable, resolveDisapprovalTablePath, resolveMercurialMagicTableName, spellActionDice } from '../adapter/spell-input.mjs'
import { clearAllTableCaches, disapprovalTableCache, mercurialMagicTableCache } from '../adapter/table-cache.mjs'
import { promptRollModifierDialog } from '../adapter/roll-dialog.mjs'
import { calculateSpellCheck as libCalcSpellCheckMock, rollSpellFumble, rollSpellFumbleWithModifier } from '../vendor/dcc-core-lib/index.js'

// Mock actor-level-change like actor.test.js does
vi.mock('../actor-level-change.js')

// Mock the dialog-adapter so the dispatcher's showModifierDialog branch
// can drive the code path deterministically. Tests override the return
// value per-case via `promptRollModifierDialog.mockResolvedValue(...)`.
// Q7-phase2 (session 27): the bespoke `promptSpellburnCommitment` pop-up
// retired in favor of the unified `promptRollModifierDialog`, which now
// surfaces Spellburn alongside die / modifier / CheckPenalty in one form.
vi.mock('../adapter/roll-dialog.mjs', () => ({
  promptRollModifierDialog: vi.fn()
}))

// Passthrough mock over the vendor lib so a single test can force
// `calculateSpellCheck` into the error path on demand. Every other
// test still exercises the real lib behavior via the passthrough
// default — `libMocks.actualCalc` holds the genuine implementation.
const libMocks = vi.hoisted(() => ({ actualCalc: null }))
vi.mock('../vendor/dcc-core-lib/index.js', async (importOriginal) => {
  const actual = await importOriginal()
  libMocks.actualCalc = actual.calculateSpellCheck
  return {
    ...actual,
    calculateSpellCheck: vi.fn((...args) => libMocks.actualCalc(...args))
  }
})

function makeGenericSpellItem (overrides = {}) {
  const spell = new DCCItem({ name: 'Generic Cantrip', type: 'spell' }, {})
  spell.system = {
    level: 1,
    config: { castingMode: 'generic', inheritCheckPenalty: true },
    spellCheck: { die: '1d20', value: '+0', penalty: '-0' },
    results: { table: '', collection: '' },
    lost: false,
    ...overrides
  }
  return spell
}

function makeWizardSpellItem (overrides = {}) {
  const spell = new DCCItem({ name: 'Magic Missile', type: 'spell' }, {})
  spell.system = {
    level: 1,
    config: { castingMode: 'wizard', inheritCheckPenalty: true },
    spellCheck: { die: '1d20', value: '+0', penalty: '-0' },
    results: { table: '', collection: '' },
    lost: false,
    timesPreparedOrCast: 0,
    ...overrides
  }
  spell.update = vi.fn().mockResolvedValue(undefined)
  return spell
}

function makeClericSpellItem (overrides = {}) {
  const spell = new DCCItem({ name: 'Cure Light Wounds', type: 'spell' }, {})
  spell.system = {
    level: 1,
    config: { castingMode: 'cleric', inheritCheckPenalty: true },
    spellCheck: { die: '1d20', value: '+0', penalty: '-0' },
    results: { table: '', collection: '' },
    lost: false,
    ...overrides
  }
  spell.update = vi.fn().mockResolvedValue(undefined)
  return spell
}

test('adapter path fires for a generic spell item on a non-cleric non-patron actor', async () => {
  rollToMessageMock.mockClear()
  const chatMessageCreateSpy = vi.spyOn(ChatMessage, 'create')

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Generic Cantrip' })

  expect(findSpy).toHaveBeenCalledTimes(1)
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')
  expect(messageData.flags['dcc.isSpellCheck']).toBe(true)

  const libResult = messageData.flags['dcc.libResult']
  expect(libResult).toBeDefined()
  expect(libResult.die).toBe('d20')
  expect(Array.isArray(libResult.modifiers)).toBe(true)
  expect(chatMessageCreateSpy).toHaveBeenCalledTimes(1)

  chatMessageCreateSpy.mockRestore()
  findSpy.mockRestore()
})

test('adapter path fires for a wizard-castingMode item on a Wizard actor', async () => {
  rollToMessageMock.mockClear()
  const chatMessageCreateSpy = vi.spyOn(ChatMessage, 'create')
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(findSpy).toHaveBeenCalledTimes(1)
  // Wizard adapter does NOT delegate to DCCItem — that's the whole
  // point of migrating away from the legacy path.
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')
  const libResult = messageData.flags['dcc.libResult']
  expect(libResult).toBeDefined()
  expect(libResult.die).toBe('d20')
  // Wizard profile emits the Intelligence ability mod + caster level
  // into the modifier list. We don't assert on exact values (actor
  // mock stats vary) — just that the lib ran through the real
  // calculateSpellCheck pipeline.
  expect(Array.isArray(libResult.modifiers)).toBe(true)

  itemSpy.mockRestore()
  chatMessageCreateSpy.mockRestore()
  findSpy.mockRestore()
})

test('already-lost wizard spell + automateWizardSpellLoss on → warn + early return', async () => {
  rollToMessageMock.mockClear()
  uiNotificationsWarnMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // `mockImplementationOnce` only covered the FIRST settings read, which
  // `planActionDie` consumes — so this used to pass on the LIB's refusal
  // (a raw English "Spell X is lost for the day"), not the dispatcher's
  // localized pre-check. Make the setting genuinely on (#923).
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateWizardSpellLoss')

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({ lost: true })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(uiNotificationsWarnMock).toHaveBeenCalledTimes(1)
  // The localized key, not the lib's English string.
  expect(uiNotificationsWarnMock).toHaveBeenCalledWith(expect.stringContaining('SpellLostWarning'))
  // Neither the adapter nor the legacy path continued with the cast.
  expect(rollToMessageMock).not.toHaveBeenCalled()
  expect(itemSpy).not.toHaveBeenCalled()

  gameSettingsGetMock.mockReset()
  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('wizard-castingMode item on a patron-bound wizard routes to adapter (session 4)', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Bobugbubilz'
  actor.system.class.patronTaintChance = '1%'
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  // Spell name without 'Patron' and no associatedPatron — adapter
  // routes through but the legacy taint helper is a no-op.
  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // Adapter took over; legacy item delegation must not fire.
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  // Spell isn't patron-related → no patronTaintChance bump.
  expect(actorUpdateMock).not.toHaveBeenCalledWith(
    expect.objectContaining({ 'system.class.patronTaintChance': expect.anything() })
  )

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('patron-related spell (name contains Patron) bumps patronTaintChance adapter-side', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Bobugbubilz'
  actor.system.class.patronTaintChance = '3%'
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  spellItem.name = 'Patron Bond'
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Patron Bond' })

  // Adapter ran the cast (one chat) AND bumped the chance via the
  // legacy verbatim helper.
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  expect(actorUpdateMock).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '4%' })

  findSpy.mockRestore()
})

test('suppressPatronTaint:true skips the lib creeping-chance so patronTaintChance is not bumped', async () => {
  // #732 opt-out parity for the adapter calculate path: clearing
  // `input.isPatronSpell` collapses the patron-taint table load + d100/d6
  // pre-rolls and the lib's pass-2 runs no taint sub-roll, so the chance
  // is left untouched. Mirrors the legacy `!suppressPatronTaint` guard in
  // `processSpellCheck`. Same setup as the bump test above, only the flag
  // differs.
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Bobugbubilz'
  actor.system.class.patronTaintChance = '3%'
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  spellItem.name = 'Patron Bond'
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Patron Bond', suppressPatronTaint: true })

  // Cast still rendered, but the patron-taint chance was NOT touched.
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  expect(actorUpdateMock).not.toHaveBeenCalledWith(
    expect.objectContaining({ 'system.class.patronTaintChance': expect.anything() })
  )

  findSpy.mockRestore()
})

test('spell with system.associatedPatron set bumps patronTaintChance adapter-side', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Cthulhu'
  actor.system.class.patronTaintChance = '1%'
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({ associatedPatron: 'Cthulhu' })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(actorUpdateMock).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '2%' })

  findSpy.mockRestore()
})

test('non-patron-related spell on patron-bound wizard does not bump patronTaintChance', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Bobugbubilz'
  actor.system.class.patronTaintChance = '5%'
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(actorUpdateMock).not.toHaveBeenCalledWith(
    expect.objectContaining({ 'system.class.patronTaintChance': expect.anything() })
  )

  findSpy.mockRestore()
})

test('wizard-castingMode item on a patron-bound elf routes to adapter (session 4)', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Sezrekan'
  actor.system.class.patronTaintChance = '2%'
  actor.system.class.className = 'Elf'
  actor.system.details.sheetClass = 'Elf'

  const spellItem = makeWizardSpellItem({ associatedPatron: 'Sezrekan' })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // Elf profile + patron flows through the adapter and bumps chance.
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  expect(actorUpdateMock).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '3%' })

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('generic item on a Cleric actor routes to the synthetic-generic adapter path (Phase 7 session 16)', async () => {
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Cleric'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  await actor.rollSpellCheck({ spell: 'Generic Cantrip' })

  // Generic-castingMode spells are side-effect-free per DCC's
  // generic / idol-magic semantics — cleric disapproval does NOT apply.
  // Pre-s16 the `!isCleric && !hasPatron` guard sent this to legacy
  // (`DCCItem.rollSpellCheck`); now the dispatcher routes it straight
  // through the adapter's synthetic-generic `_castViaCastSpell`.
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('adapter path fires for a cleric-castingMode item on a Cleric actor', async () => {
  rollToMessageMock.mockClear()
  const chatMessageCreateSpy = vi.spyOn(ChatMessage, 'create')
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.class.disapproval = 1
  actor.system.details.sheetClass = 'Cleric'

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Cure Light Wounds' })

  expect(findSpy).toHaveBeenCalledTimes(1)
  // Cleric adapter drives the cast directly; legacy item delegation
  // must not fire (that's what sessions 3 migrates away from).
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')
  const libResult = messageData.flags['dcc.libResult']
  expect(libResult).toBeDefined()
  expect(libResult.die).toBe('d20')
  expect(Array.isArray(libResult.modifiers)).toBe(true)

  itemSpy.mockRestore()
  chatMessageCreateSpy.mockRestore()
  findSpy.mockRestore()
})

test('adapter path fires for a cleric-castingMode item on a className-only Cleric (no sheetClass)', async () => {
  // Regression: pre-fix the dispatcher gated `isCleric` on
  // `details.sheetClass` alone, so a PC created with
  // `class.className: 'Cleric'` but no `sheetClass` (anything other than
  // the level-change dialog) fell through to the legacy path — which
  // silently no-ops for cleric-castingMode items on
  // non-sheetClass-Cleric actors (DCCItem.rollSpellCheck delegates back
  // with no handler).
  rollToMessageMock.mockClear()
  const chatMessageCreateSpy = vi.spyOn(ChatMessage, 'create')
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.class.disapproval = 1
  // Intentionally leave details.sheetClass unset (undefined / not 'Cleric').
  actor.system.details.sheetClass = ''

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Cure Light Wounds' })

  // Adapter path — not the silent-no-op legacy delegate.
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')

  itemSpy.mockRestore()
  chatMessageCreateSpy.mockRestore()
  findSpy.mockRestore()
})

test('cleric-castingMode item on a patron-bound cleric routes to adapter with cleric profile override (Phase 3 session 24 / D4)', async () => {
  // Pre-D4 this case routed to legacy because the dispatcher excluded
  // `hasPatron` from the cleric branch (clerics are anomalous when
  // patron-bound). D4 routes it via the adapter with an explicit
  // cleric `profileOverride` — the profile is harmless (matches the
  // derived cleric profile) and the patron is dropped by the cleric
  // profile (no `usesCorruption`, so no patron-taint plumbing fires).
  rollToMessageMock.mockClear()
  libCalcSpellCheckMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Bobugbubilz'
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.spellCheckAbility = 'per'

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Cure Light Wounds' })

  expect(itemSpy).not.toHaveBeenCalled()
  expect(libCalcSpellCheckMock).toHaveBeenCalled()
  const libOptions = libCalcSpellCheckMock.mock.calls[0][2]
  expect(libOptions.profileOverride?.type).toBe('cleric')

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('cleric-castingMode item on a non-Cleric actor routes to adapter with cleric profile override (Phase 3 session 24 / D4)', async () => {
  // Pre-D4 this case routed to legacy because the actor's class
  // profile (wizard) doesn't match the spell's mechanic class
  // (cleric). D4 unlocks it via `SpellCheckOptions.profileOverride`:
  // the adapter resolves the cleric profile from the spell's
  // castingMode, synthesizes a cleric classState slot, and the lib
  // applies cleric mechanics (disapproval, no spellburn) to the
  // wizard actor's cast.
  rollToMessageMock.mockClear()
  libCalcSpellCheckMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.class.spellCheckAbility = 'int'

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Cure Light Wounds' })

  expect(itemSpy).not.toHaveBeenCalled()
  expect(libCalcSpellCheckMock).toHaveBeenCalled()
  const libOptions = libCalcSpellCheckMock.mock.calls[0][2]
  expect(libOptions.profileOverride?.type).toBe('cleric')

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('wizard-castingMode item on a Cleric actor routes to adapter with wizard profile override (Phase 3 session 24 / D4)', async () => {
  // Symmetric to the cleric-mode-on-non-cleric case: a cleric actor
  // casting a wizard-mode spell gets wizard mechanics (spellburn,
  // spell-loss, patron-taint if a patron is bound) via the override.
  // Pre-D4 the dispatcher gated this on `!isCleric` and fell to
  // legacy.
  rollToMessageMock.mockClear()
  libCalcSpellCheckMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.spellCheckAbility = 'per'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(itemSpy).not.toHaveBeenCalled()
  expect(libCalcSpellCheckMock).toHaveBeenCalled()
  const libOptions = libCalcSpellCheckMock.mock.calls[0][2]
  expect(libOptions.profileOverride?.type).toBe('wizard')

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('generic item on a patron-bound actor routes to the synthetic-generic adapter path (no taint — generic spells are side-effect-free)', async () => {
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = 'Cthulhu'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  await actor.rollSpellCheck({ spell: 'Generic Cantrip' })

  // A generic-castingMode spell carries no patron taint per RAW (taint
  // triggers on patron-spell casts, not generic checks). Pre-s16 the
  // `!isCleric && !hasPatron` guard sent this to legacy to run
  // `processSpellCheck`'s taint pass; now the dispatcher routes it
  // through the adapter's synthetic-generic, side-effect-free path.
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('naked spell check (no item) routes via adapter through libCastSpell (D4 naked)', async () => {
  // Phase 3 session 25 / D4(naked) — naked checks no longer hit
  // legacy `processSpellCheck`. The adapter calls `libCastSpell` with
  // a synthetic SpellDefinition + no spellbookEntry (lib 0.10.0) and
  // emits chat via `renderSpellCheck`.
  rollToMessageMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  await actor.rollSpellCheck()

  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')
  expect(messageData.flags['dcc.isSpellCheck']).toBe(true)
  // Naked-mode chat carries the SpellCheck*NoTable HTML indicator on
  // both the flag and the message content.
  expect(messageData.flags['dcc.spellResult']).toBeDefined()
  expect(messageData.content).toContain(messageData.flags['dcc.spellResult'])

  itemSpy.mockRestore()
})

async function nakedWizardCheck (classFields) {
  rollToMessageMock.mockClear()
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  Object.assign(actor.system.class, { spellCheckOverride: '', spellCheckOtherMod: null, ...classFields })
  await actor.rollSpellCheck()
  const [messageData] = rollToMessageMock.mock.calls[0]
  return { formula: rollToMessageMock.mock.contexts[0].formula, modifiers: messageData.flags['dcc.libResult'].modifiers }
}

test('naked spell check sums a chained spellCheckOverride like the item path (#989)', async () => {
  // parseInt('+1+2') was 1; the item path's _evaluateBonusString gives 3.
  const { formula } = await nakedWizardCheck({ spellCheckOverride: '+1+2' })
  expect(formula).toBe('1d20+3')
})

test('naked spell check sums a chained spellCheckOtherMod like the item path (#989)', async () => {
  const { modifiers } = await nakedWizardCheck({ spellCheckOtherMod: '+1+1' })
  expect(modifiers).toContainEqual(expect.objectContaining({ source: 'spell-check-other-mod', value: 2 }))
})

test('naked spell check fires dcc.afterSpellCheckResult with the documented payload (adapter seam parity)', async () => {
  // #732 seam parity: naked casts route through `_castNakedViaAdapter`
  // (not `processSpellCheck`), so the post-result hook is emitted via
  // `emitAfterSpellCheckResult`. A variant module (e.g. MCC) observes the
  // outcome regardless of cast path. `result` / `patronTaint` are null on
  // the adapter path (the lib classifies tiers + routes taint via
  // onPatronTaint); listeners key off `naturalRoll` for the nat-1 trigger.
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)
  const callAllSpy = vi.spyOn(Hooks, 'callAll')

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  await actor.rollSpellCheck()

  const call = callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')
  expect(call).toBeDefined()
  const [, hookActor, payload] = call
  expect(hookActor).toBe(actor)
  expect(payload).toMatchObject({
    item: null,
    result: null,
    patronTaint: null,
    castingMode: 'wizard',
    suppressPatronTaint: false,
    spellburn: 0
  })
  expect(typeof payload.naturalRoll).toBe('number')
  expect(typeof payload.total).toBe('number')
  expect(typeof payload.crit).toBe('boolean')
  expect(typeof payload.fumble).toBe('boolean')
  expect(typeof payload.success).toBe('boolean')
  expect(payload.roll).toBeDefined()

  callAllSpy.mockRestore()
  itemSpy.mockRestore()
})

test('naked spell check spellburn may reduce a physical ability to 0 (floor-0, _castNakedViaAdapter)', async () => {
  // The naked path deducts spellburn inline in `_castNakedViaAdapter`
  // (no spellItem → no `createSpellEvents`/`onSpellburnApplied` wiring).
  // Per DCC RAW the floor is 0, not 1 — burning Stamina to 0 is lethal.
  // This pins the inline deduct's floor in lockstep with the item-bound
  // bridge in `adapter/spell-events.mjs`.
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)
  const callAllSpy = vi.spyOn(Hooks, 'callAll')

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 12
  actor.system.abilities.agl.value = 12
  actor.system.abilities.sta.value = 3

  await actor.rollSpellCheck({ spellburn: { str: 0, agl: 0, sta: 3 } })

  // Stamina burned 3 → 0 (not floored at 1); `logSpellburn` writes only
  // the scores that changed, so unburned str/agl are omitted.
  expect(actorUpdateMock).toHaveBeenCalledWith({
    'system.abilities.sta.value': 0
  })

  // The burned total (3) is surfaced on the afterSpellCheckResult payload
  // so a listener (MCC glowburn) can key off it without sniffing the roll.
  const call = callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')
  expect(call?.[2]?.spellburn).toBe(3)

  callAllSpy.mockRestore()
  itemSpy.mockRestore()
})

// #921 forwarding hops. Each layer of the hit point opt-in was unit-tested in
// isolation, but the wiring BETWEEN them was not — which is exactly how the
// feature shipped missing from the sheet cast path. Mutating either forwarding
// expression to a hard `false` used to leave the whole suite green.
test('naked spell check forwards the HP opt-in through to the actor update (#921)', async () => {
  actorUpdateMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.details.level.value = 2
  actor.system.abilities.sta.value = 13
  actor.system.attributes.hp.value = 8
  actor.system.attributes.hp.max = 10

  // sta 13 (mod +1) -> 11 (mod 0): Δmod = -1, level 2 is three hit point
  // rolls (0-level + 2 levels) -> -3 hit points (#983)
  await actor.rollSpellCheck({ spellburn: { str: 0, agl: 0, sta: 2, adjustHP: true } })

  expect(actorUpdateMock).toHaveBeenCalledWith(expect.objectContaining({
    'system.abilities.sta.value': 11,
    'system.attributes.hp.value': 5,
    'system.attributes.hp.max': 7
  }))

  itemSpy.mockRestore()
})

test('naked spell check leaves hit points alone without the opt-in (#921)', async () => {
  actorUpdateMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.details.level.value = 2
  actor.system.abilities.sta.value = 13
  actor.system.attributes.hp.value = 8

  await actor.rollSpellCheck({ spellburn: { str: 0, agl: 0, sta: 2 } })

  expect(actorUpdateMock).toHaveBeenCalledWith({ 'system.abilities.sta.value': 11 })

  itemSpy.mockRestore()
})

test('naked spell check on a Cleric actor uses cleric profile (D4 naked)', async () => {
  // Cleric naked check: actor's `sheetClass = 'Cleric'` selects the
  // cleric profile (no spellburn, idol-magic check, disapproval-
  // increment book-keeping). The lib's `castSpell` consumes the
  // synthetic disapprovalRange the adapter populates from
  // `system.class.disapproval`.
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 1

  await actor.rollSpellCheck({ abilityId: 'per' })

  expect(rollToMessageMock).toHaveBeenCalled()
  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')
  // Cleric naked check still emits the no-table HTML indicator.
  expect(messageData.flags['dcc.spellResult']).toBeDefined()
})

test('naked cleric check with the natural inside the disapproval range emits the auto-failure verdict (#874)', async () => {
  // The lib flags `disapprovalAutoFail` when the natural lands inside the
  // disapproval range (an automatic failure per RAW even on a successful
  // total); the naked-verdict HTML must say why instead of the generic
  // failure line. Range 20 swallows the mock d20's fixed natural (10),
  // making the outcome deterministic without touching the roller.
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 20

  await actor.rollSpellCheck({ abilityId: 'per' })

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.spellResult']).toContain('SpellCheckDisapprovalFailure')
  expect(messageData.flags['dcc.libResult'].fumble).toBe(false)
})

test('naked spell check honors options.checkLabel as the chat flavor base (raw-check relabel)', async () => {
  // checkLabel override: a raw (no-item) spell check rolled from
  // a class cell can carry a label override so e.g. MCC's "Mutation
  // Check" reads correctly in chat instead of the generic "Spell Check".
  // `checkLabel` is an i18n key or a literal — `localize` passes a
  // non-key literal through unchanged.
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  await actor.rollSpellCheck({ checkLabel: 'Mutation Check' })

  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flavor.startsWith('Mutation Check')).toBe(true)
})

test('naked spell check without checkLabel still flavors as the generic spell check (regression)', async () => {
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  await actor.rollSpellCheck()

  const [messageData] = rollToMessageMock.mock.calls[0]
  const expected = game.i18n.localize('DCC.SpellCheck')
  expect(messageData.flavor.startsWith(expected)).toBe(true)
  expect(messageData.flavor.startsWith('Mutation Check')).toBe(false)
})

test('item cast ignores options.checkLabel — flavor stays the item name', async () => {
  // checkLabel only affects the raw/no-item path; an item cast already
  // flavors with the item name, so setting checkLabel is a harmless no-op.
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Generic Cantrip', checkLabel: 'Mutation Check' })

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flavor.startsWith('Generic Cantrip')).toBe(true)
  expect(messageData.flavor).not.toContain('Mutation Check')

  findSpy.mockRestore()
})

test('rollSkillCheck routes turnUnholy via adapter skill-table path (D4 skill-table)', async () => {
  // Phase 3 session 25 / D4(skill-table) — `useDisapprovalRange`
  // skills (Turn Unholy, layOnHands, divineAid) flow through
  // `_skillTableViaAdapter` instead of legacy `processSpellCheck`.
  rollToMessageMock.mockClear()
  const processSpellCheckMock = global.processSpellCheckMock
  processSpellCheckMock.mockClear()
  global.getDCCSkillTableMock.mockResolvedValue(null)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 1
  actor.system.skills.turnUnholy = {
    label: 'DCC.TurnUnholy',
    die: '1d20',
    value: 0,
    useDisapprovalRange: true
  }

  await actor.rollSkillCheck('turnUnholy')

  expect(processSpellCheckMock).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalled()
})

test('createSpellEvents no longer bridges onSpellLost — loseSpell owns it (#923)', () => {
  // The bridge fired only when the lib's tier came back 'lost' (a natural 1,
  // with no result table fed to the lib) and wrote the flag silently.
  // `_applySpellFailureAutomation` now applies the RAW threshold rule through
  // `actor.loseSpell`, which also posts the "spell lost" emote.
  const events = createSpellEvents({ actor: {}, spellItem: { update: vi.fn() } })

  expect(events.onSpellLost).toBeUndefined()
})

test('createSpellEvents without spellItem does not wire onSpellLost (naked path)', () => {
  const events = createSpellEvents({ actor: {}, spellItem: null })
  expect(events.onSpellLost).toBeUndefined()
})

test('createSpellEvents onDisapprovalIncreased updates system.class.disapproval', () => {
  actorUpdateMock.mockClear()
  // `automateClericDisapproval` is a setting too, so turn it on here (#923).
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateClericDisapproval')
  const actor = {
    update: vi.fn(),
    isNPC: false
  }
  const events = createSpellEvents({ actor, spellItem: null })

  expect(typeof events.onDisapprovalIncreased).toBe('function')
  events.onDisapprovalIncreased({ newDisapprovalRange: 2 }, 2)

  expect(actor.update).toHaveBeenCalledWith({ 'system.class.disapproval': 2 })
  gameSettingsGetMock.mockReset()
})

test('createSpellEvents onDisapprovalIncreased bails early for NPC actors (mirrors applyDisapproval)', () => {
  const actor = {
    update: vi.fn(),
    isNPC: true
  }
  const events = createSpellEvents({ actor, spellItem: null })

  events.onDisapprovalIncreased({ newDisapprovalRange: 3 }, 3)

  expect(actor.update).not.toHaveBeenCalled()
})

test('createSpellEvents without actor does not wire onDisapprovalIncreased', () => {
  const events = createSpellEvents({ actor: null, spellItem: { update: vi.fn() } })
  expect(events.onDisapprovalIncreased).toBeUndefined()
})

// ---- Session 5 — spellburn + mercurial magic ----

test('createSpellEvents onSpellburnApplied subtracts burn amounts from physical abilities', () => {
  const actor = {
    update: vi.fn(),
    isNPC: false,
    system: {
      abilities: {
        str: { value: 14 },
        agl: { value: 12 },
        sta: { value: 13 }
      }
    }
  }
  const events = createSpellEvents({ actor, spellItem: null })

  expect(typeof events.onSpellburnApplied).toBe('function')
  events.onSpellburnApplied({ str: 2, agl: 0, sta: 3 })

  expect(actor.update).toHaveBeenCalledTimes(1)
  expect(actor.update).toHaveBeenCalledWith({
    'system.abilities.str.value': 12,
    'system.abilities.sta.value': 10
  })
})

test('createSpellEvents onSpellburnApplied does not touch the actor for an all-zero commitment', () => {
  const actor = {
    update: vi.fn(),
    isNPC: false,
    system: { abilities: { str: { value: 14 }, agl: { value: 12 }, sta: { value: 13 } } }
  }
  const events = createSpellEvents({ actor, spellItem: null })

  events.onSpellburnApplied({ str: 0, agl: 0, sta: 0 })

  expect(actor.update).not.toHaveBeenCalled()
})

test('createSpellEvents onSpellburnApplied honours the dialog HP opt-in for Stamina (#921)', () => {
  const actor = {
    update: vi.fn(),
    isNPC: false,
    system: {
      abilities: { str: { value: 14 }, agl: { value: 12 }, sta: { value: 13 } },
      attributes: { hp: { value: 8, max: 10 } },
      details: { level: { value: 2 } }
    }
  }
  // The lib's SpellburnCommitment carries only amounts, so the checkbox
  // state rides in on createSpellEvents.
  const events = createSpellEvents({ actor, spellItem: null, adjustSpellburnHP: true })

  // sta 13 (mod +1) -> 11 (mod 0): Δmod = -1, level 2 is three hit point
  // rolls (0-level + 2 levels) -> -3 HP (#983)
  events.onSpellburnApplied({ str: 0, agl: 0, sta: 2 })

  expect(actor.update).toHaveBeenCalledWith({
    'system.abilities.sta.value': 11,
    'system.attributes.hp.value': 5,
    'system.attributes.hp.max': 7
  })
})

test('createSpellEvents onSpellburnApplied leaves hit points alone without the opt-in (#921)', () => {
  const actor = {
    update: vi.fn(),
    isNPC: false,
    system: {
      abilities: { str: { value: 14 }, agl: { value: 12 }, sta: { value: 13 } },
      attributes: { hp: { value: 8, max: 10 } },
      details: { level: { value: 2 } }
    }
  }
  const events = createSpellEvents({ actor, spellItem: null })

  events.onSpellburnApplied({ str: 0, agl: 0, sta: 2 })

  expect(actor.update).toHaveBeenCalledWith({ 'system.abilities.sta.value': 11 })
})

test('createSpellEvents onSpellburnApplied allows burning a physical ability to 0 (DCC RAW, lethal)', () => {
  const actor = {
    update: vi.fn(),
    isNPC: false,
    system: { abilities: { str: { value: 12 }, agl: { value: 12 }, sta: { value: 3 } } }
  }
  const events = createSpellEvents({ actor, spellItem: null })

  // Burn all 3 of Stamina — RAW permits reaching 0 (and 0 STA is lethal).
  // The floor is 0, not 1: a wizard CAN kill themselves with spellburn.
  events.onSpellburnApplied({ str: 0, agl: 0, sta: 3 })

  expect(actor.update).toHaveBeenCalledWith({ 'system.abilities.sta.value': 0 })
})

test('createSpellEvents onSpellburnApplied clamps an oversized burn at 0, not below', () => {
  const actor = {
    update: vi.fn(),
    isNPC: false,
    system: { abilities: { str: { value: 3 }, agl: { value: 5 }, sta: { value: 5 } } }
  }
  const events = createSpellEvents({ actor, spellItem: null })

  // Burn 5 from str (would go to -2) — clamp at 0 (never negative, never 1).
  events.onSpellburnApplied({ str: 5, agl: 0, sta: 0 })

  expect(actor.update).toHaveBeenCalledWith({ 'system.abilities.str.value': 0 })
})

test('createSpellEvents onSpellburnApplied bails early for NPC actors', () => {
  const actor = {
    update: vi.fn(),
    isNPC: true,
    system: { abilities: { str: { value: 10 }, agl: { value: 10 }, sta: { value: 10 } } }
  }
  const events = createSpellEvents({ actor, spellItem: null })

  events.onSpellburnApplied({ str: 2, agl: 1, sta: 0 })

  expect(actor.update).not.toHaveBeenCalled()
})

test('createSpellEvents onSpellburnApplied with zero commitment does not update', () => {
  const actor = {
    update: vi.fn(),
    isNPC: false,
    system: { abilities: { str: { value: 10 }, agl: { value: 10 }, sta: { value: 10 } } }
  }
  const events = createSpellEvents({ actor, spellItem: null })

  events.onSpellburnApplied({ str: 0, agl: 0, sta: 0 })

  expect(actor.update).not.toHaveBeenCalled()
})

test('createSpellEvents without actor does not wire onSpellburnApplied', () => {
  const events = createSpellEvents({ actor: null, spellItem: { update: vi.fn() } })
  expect(events.onSpellburnApplied).toBeUndefined()
})

test('renderMercurialEffect posts a chat with the mercurial flag payload', async () => {
  rollToMessageMock.mockClear()
  const { renderMercurialEffect } = await import('../adapter/chat-renderer.mjs')
  const actor = { name: 'Wiz' }
  const spellItem = { id: 'Magic Missile' }

  await renderMercurialEffect({
    actor,
    spellItem,
    effect: { rollValue: 55, summary: 'Blue sparks', description: 'Blue sparks accompany the cast.', displayOnCast: true }
  })

  expect(rollToMessageMock).toHaveBeenCalled()
  const [messageData] = rollToMessageMock.mock.calls[rollToMessageMock.mock.calls.length - 1]
  expect(messageData.flags['dcc.RollType']).toBe('MercurialMagic')
  expect(messageData.flags['dcc.libMercurial']).toMatchObject({ rollValue: 55, summary: 'Blue sparks' })
  expect(messageData.flags['dcc.ItemId']).toBe('Magic Missile')
})

test('buildSpellCheckArgs threads options.spellburn into input.spellburn', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const args = buildSpellCheckArgs(actor, spellItem, {
    spellburn: { str: 2, agl: 0, sta: 1 }
  })

  expect(args.input.spellburn).toEqual({ str: 2, sta: 1 })
})

test('buildSpellCheckArgs forwards only the abilities the class burns from (#1187)', () => {
  CONFIG.DCC.classTraits = { sage: { spellburnAbilities: ['per'] } }
  try {
    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.system.class.className = 'Wizard'
    actor.system.details.sheetClass = 'Sage'

    const args = buildSpellCheckArgs(actor, makeWizardSpellItem(), {
      spellburn: { str: 2, per: 3 }
    })

    expect(args.input.spellburn).toEqual({ per: 3 })
  } finally {
    delete CONFIG.DCC.classTraits
  }
})

test('generic cast input carries the effective-derived abilityModifier (#801)', () => {
  // int 12 + otherMod 1 -> effective 13 -> mod +1. The modifier feeds the
  // check math, so it must be the prepared effective-derived mod, not a
  // base re-derivation (+0). abilityScore is informational pass-through in
  // the lib and stays on the raw base.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.spellCheckAbility = 'int'
  actor.system.abilities.int.value = 12
  actor.system.abilities.int.otherMod = 1
  actor.prepareBaseData()

  const input = buildSpellCastInput(actor, makeGenericSpellItem(), {})

  expect(input.abilityScore).toBe(12) // raw base, not effective 13
  expect(input.abilityModifier).toBe(1) // effective-derived, not base 0
})

test('buildSpellCheckArgs drops an all-zero spellburn commitment', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const args = buildSpellCheckArgs(actor, spellItem, {
    spellburn: { str: 0, agl: 0, sta: 0 }
  })

  // Avoids a no-op modifier surfacing in the lib's result — matches
  // the lib's `totalSpellburn > 0` gate in `cast.js`.
  expect(args.input.spellburn).toBeUndefined()
})

test('buildSpellCheckArgs populates spellbookEntry.mercurialEffect from existing Foundry item', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({
    mercurialEffect: {
      value: 42,
      summary: 'Blue aura',
      description: 'Spell is surrounded by a shimmering blue aura.',
      displayInChat: true
    }
  })

  const args = buildSpellCheckArgs(actor, spellItem, {})
  const spellbookEntry = args.character.state.classState.wizard.spellbook.spells[0]

  expect(spellbookEntry.mercurialEffect).toEqual({
    rollValue: 42,
    summary: 'Blue aura',
    description: 'Spell is surrounded by a shimmering blue aura.',
    displayOnCast: true
  })
})

test('buildSpellCheckArgs omits mercurialEffect when the Foundry item has no rolled value', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  // No mercurial on the item — spellbook entry should not carry one,
  // so `_rollMercurialIfNeeded` in the adapter picks it up for the
  // first-cast pre-roll path.
  const spellItem = makeWizardSpellItem()
  const args = buildSpellCheckArgs(actor, spellItem, {})
  const spellbookEntry = args.character.state.classState.wizard.spellbook.spells[0]

  expect(spellbookEntry.mercurialEffect).toBeUndefined()
})

test('adapter wizard first-cast pre-rolls mercurial magic when the item has none', async () => {
  rollToMessageMock.mockClear()

  // Configure a world mercurial-magic table the adapter's
  // `loadMercurialMagicTable` can resolve. One entry spans the full
  // d100 + luck-mod range so the lookup always succeeds.
  const originalTable = CONFIG.DCC.mercurialMagicTable
  const originalTables = game.tables
  CONFIG.DCC.mercurialMagicTable = 'Mercurial Magic'
  const fakeTable = {
    id: 'merc-magic',
    name: 'Mercurial Magic',
    results: [
      {
        range: [-20, 130],
        description: 'Blue aura. The spell is surrounded by a shimmering blue aura.'
      }
    ]
  }
  game.tables = {
    getName: (name) => (name === 'Mercurial Magic' ? fakeTable : null),
    find: () => null
  }

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // Item updated with the rolled mercurial effect so later casts
  // display it without rolling again. Summary is the leading
  // sentence-fragment of the table row (split on '.').
  expect(spellItem.update).toHaveBeenCalledWith(expect.objectContaining({
    'system.mercurialEffect.value': expect.any(Number),
    'system.mercurialEffect.summary': 'Blue aura',
    'system.mercurialEffect.description': expect.stringContaining('Blue aura')
  }))

  // Main spell-check chat + mercurial display chat (two toMessage
  // calls in evaluate order).
  expect(rollToMessageMock.mock.calls.length).toBeGreaterThanOrEqual(2)
  const mercurialCall = rollToMessageMock.mock.calls.find(([data]) =>
    data?.flags?.['dcc.RollType'] === 'MercurialMagic'
  )
  expect(mercurialCall).toBeDefined()

  // Cleanup test state so other tests aren't affected.
  CONFIG.DCC.mercurialMagicTable = originalTable
  game.tables = originalTables
  findSpy.mockRestore()
})

// Issue #339 — a first-cast pre-roll that lands on a flagged rollAgain
// entry must expand it with FRESH sub-rolls. This drives the roller
// closure in `_rollMercurialIfNeeded` end-to-end: the pre-evaluated
// Foundry d100 serves only the trigger roll, and each sub-roll parses
// via the lib's `evaluateRoll` and draws its dice from Foundry's sync
// RNG stream (`CONFIG.Dice.randomUniform`) — NOT from a Foundry Roll,
// whose `evaluateSync` can never evaluate dice terms in v14 (#848).
// Under the old fixed-total roller, every sub-roll would replay the
// trigger total (99), recurse to the depth cap, and store "Roll again
// twice" literals — which this test would catch.
test('adapter wizard first-cast expands a flagged rollAgain entry with fresh sub-rolls', async () => {
  rollToMessageMock.mockClear()

  const OriginalRoll = globalThis.Roll
  const originalTable = CONFIG.DCC.mercurialMagicTable
  const originalTables = game.tables
  const originalConfigDice = CONFIG.Dice

  // The trigger d100 rolls 99 (the flagged entry). Sub-rolls draw one
  // die at a time from CONFIG.Dice.randomUniform with Foundry's face
  // mapping, ceil((1 − u) × 20) per d20, so the two 4d20 sub-rolls
  // serve 12+11+11+11 = 45 and 15+14+13+13 = 55.
  const rolledFormulas = []
  class SeqRoll extends OriginalRoll {
    constructor (formula) {
      super(formula)
      rolledFormulas.push(formula)
      if (formula === '1d100') {
        this.total = 99
      }
    }
  }
  globalThis.Roll = SeqRoll
  const uniformQueue = [0.4, 0.45, 0.45, 0.45, 0.25, 0.3, 0.35, 0.35]
  CONFIG.Dice = { randomUniform: () => uniformQueue.shift() ?? 0.5 }

  CONFIG.DCC.mercurialMagicTable = 'Roll Again Mercurial'
  const specialTable = {
    id: 'roll-again-merc',
    name: 'Roll Again Mercurial',
    results: [
      { range: [-20, 98], description: 'Blue aura. A shimmering aura.' },
      {
        range: [99, 200],
        description: 'Roll again twice, but with 4d20.',
        flags: { dcc: { mercurial: { action: 'rollAgain', count: 2, formula: '4d20' } } }
      }
    ]
  }
  game.tables = {
    getName: (name) => (name === 'Roll Again Mercurial' ? specialTable : null),
    find: () => null
  }

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  let remainingUniforms
  let mercUpdate
  try {
    await actor.rollSpellCheck({ spell: 'Magic Missile' })

    remainingUniforms = uniformQueue.length
    mercUpdate = spellItem.update.mock.calls
      .map(([data]) => data)
      .find((data) => data && 'system.mercurialEffect.summary' in data)
  } finally {
    // Restore shared globals BEFORE asserting — and even if the cast
    // itself throws — so a failure here cannot poison the tests that
    // follow (withRollErrorBoundary rethrows).
    globalThis.Roll = OriginalRoll
    CONFIG.DCC.mercurialMagicTable = originalTable
    CONFIG.Dice = originalConfigDice
    game.tables = originalTables
    findSpy.mockRestore()
  }

  // Both 4d20 sub-rolls drew all 8 dice from the sync RNG — fresh rolls,
  // not the replayed trigger.
  expect(remainingUniforms).toBe(0)
  // Sub-rolls never construct a Foundry Roll: `Roll#evaluateSync` cannot
  // evaluate dice terms in v14 and would throw (#848). Only the trigger
  // d100 (and unrelated spell-check machinery) may build Rolls.
  expect(rolledFormulas).not.toContain('4d20')

  expect(mercUpdate).toBeDefined()
  // The mock actor's Luck 18 gives mod +3, so every roll carries +30:
  // trigger 99 → 129 (flagged entry), subs 45/55 → 75/85 (Blue aura).
  expect(mercUpdate['system.mercurialEffect.value']).toBe(129)
  expect(mercUpdate['system.mercurialEffect.summary']).toBe('Blue aura; Blue aura')
  expect(mercUpdate['system.mercurialEffect.description']).toBe(
    '<p>(75) Blue aura. A shimmering aura.</p><p>(85) Blue aura. A shimmering aura.</p>'
  )
})

test('adapter wizard cast on a spell item that already has mercurial does not re-roll', async () => {
  rollToMessageMock.mockClear()

  // Provide a table even though we expect NOT to load it — proves the
  // "already-rolled" short-circuit, not a missing-table early return.
  const originalTable = CONFIG.DCC.mercurialMagicTable
  const originalTables = game.tables
  CONFIG.DCC.mercurialMagicTable = 'Mercurial Magic'
  game.tables = {
    getName: () => ({ id: 'm', name: 'Mercurial Magic', results: [] }),
    find: () => null
  }

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({
    mercurialEffect: {
      value: 60,
      summary: 'Existing',
      description: 'Pre-rolled effect',
      displayInChat: true
    }
  })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // spellItem.update NOT called for mercurial re-roll (no keys
  // matching `system.mercurialEffect.*`).
  const mercurialUpdates = spellItem.update.mock.calls.filter(([data]) =>
    Object.keys(data || {}).some((k) => k.startsWith('system.mercurialEffect'))
  )
  expect(mercurialUpdates).toHaveLength(0)

  // The existing mercurial effect still fires the display-chat bridge.
  const mercurialCall = rollToMessageMock.mock.calls.find(([data]) =>
    data?.flags?.['dcc.RollType'] === 'MercurialMagic'
  )
  expect(mercurialCall).toBeDefined()
  expect(mercurialCall[0].flags['dcc.libMercurial'].rollValue).toBe(60)

  CONFIG.DCC.mercurialMagicTable = originalTable
  game.tables = originalTables
  findSpy.mockRestore()
})

// =========================================================================
// Group E session 1 — per-class mercurial-magic table registry
// =========================================================================
//
// `resolveMercurialMagicTableName(classKey)` walks the per-class
// registry (`CONFIG.DCC.mercurialMagicTables`) first, then the
// `'default'` slot, then the legacy `CONFIG.DCC.mercurialMagicTable`
// world-setting mirror. These tests assert each step of the cascade
// in isolation; the integration coverage that the resolver actually
// drives `loadMercurialMagicTable` is the third test below.

test('resolveMercurialMagicTableName: per-class registration wins over default', () => {
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable

  CONFIG.DCC.mercurialMagicTables = {
    default: 'core.tables.Default Mercurial',
    blaster: 'xcc-core-book.xcc-core-tables.Table 7-1: Blaster Mercurial Effects',
    gnome: 'xcc-core-book.xcc-core-tables.Table 7-2: Gnome Mercurial Effects'
  }
  CONFIG.DCC.mercurialMagicTable = 'core.tables.Default Mercurial'

  expect(resolveMercurialMagicTableName('blaster')).toBe(
    'xcc-core-book.xcc-core-tables.Table 7-1: Blaster Mercurial Effects'
  )
  expect(resolveMercurialMagicTableName('gnome')).toBe(
    'xcc-core-book.xcc-core-tables.Table 7-2: Gnome Mercurial Effects'
  )

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
})

test('resolveMercurialMagicTableName: unregistered class falls back to default registration', () => {
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable

  CONFIG.DCC.mercurialMagicTables = {
    default: 'core.tables.Default Mercurial',
    blaster: 'xcc-core-book.xcc-core-tables.Table 7-1: Blaster Mercurial Effects'
  }
  CONFIG.DCC.mercurialMagicTable = 'legacy-mirror'

  // Wizard isn't class-registered → falls to default.
  expect(resolveMercurialMagicTableName('wizard')).toBe('core.tables.Default Mercurial')
  // No classKey at all → also default.
  expect(resolveMercurialMagicTableName()).toBe('core.tables.Default Mercurial')

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
})

test('resolveMercurialMagicTableName: empty registry falls back to legacy field, then null', () => {
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable

  // Empty registry, legacy field set — legacy wins.
  CONFIG.DCC.mercurialMagicTables = {}
  CONFIG.DCC.mercurialMagicTable = 'legacy-mirror'
  expect(resolveMercurialMagicTableName('wizard')).toBe('legacy-mirror')

  // Empty registry, legacy field unset — null.
  CONFIG.DCC.mercurialMagicTable = null
  expect(resolveMercurialMagicTableName('wizard')).toBe(null)
  expect(resolveMercurialMagicTableName()).toBe(null)

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
})

test('loadMercurialMagicTable: classKey selects the class-specific world table', async () => {
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable
  const originalGameTables = game.tables

  CONFIG.DCC.mercurialMagicTables = {
    default: 'Default Mercurial',
    blaster: 'Blaster Mercurial'
  }
  CONFIG.DCC.mercurialMagicTable = 'Default Mercurial'

  const blasterTable = {
    id: 'blaster',
    name: 'Blaster Mercurial',
    results: [{ range: [-20, 130], description: 'Energy crackles.' }]
  }
  const defaultTable = {
    id: 'default',
    name: 'Default Mercurial',
    results: [{ range: [-20, 130], description: 'Blue aura.' }]
  }
  game.tables = {
    getName: (name) => {
      if (name === 'Blaster Mercurial') return blasterTable
      if (name === 'Default Mercurial') return defaultTable
      return null
    },
    find: () => null
  }

  const blasterLib = await loadMercurialMagicTable('blaster')
  expect(blasterLib?.name).toBe('Blaster Mercurial')
  expect(blasterLib?.entries?.[0]?.summary).toBe('Energy crackles')

  const wizardLib = await loadMercurialMagicTable('wizard')
  expect(wizardLib?.name).toBe('Default Mercurial')
  expect(wizardLib?.entries?.[0]?.summary).toBe('Blue aura')

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
  game.tables = originalGameTables
})

test('loadMercurialMagicTable: resolves a Babele-translated pack entry by its original name (#799)', async () => {
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable
  const originalGamePacks = game.packs
  const originalGameTables = game.tables

  // Configured 3-part pack path names the table in English; the translated
  // pack index shows a German display name and carries the original.
  CONFIG.DCC.mercurialMagicTables = { default: 'dcc-core-book.dcc-core-tables.Table 5-2: Mercurial Magic DE Probe' }
  CONFIG.DCC.mercurialMagicTable = null
  const fakeTable = {
    id: 'merc-de',
    name: 'Tabelle 5-2: Launische Magie',
    results: [{ range: [-20, 130], description: 'Blaue Aura.' }]
  }
  const fakePack = {
    index: [{ _id: 'm1', name: 'Tabelle 5-2: Launische Magie', originalName: 'Table 5-2: Mercurial Magic DE Probe' }],
    getDocument: vi.fn().mockResolvedValue(fakeTable)
  }
  game.packs = { get: (name) => (name === 'dcc-core-book.dcc-core-tables' ? fakePack : null) }
  game.tables = { getName: () => null, find: () => null }

  const libTable = await loadMercurialMagicTable('wizard')

  expect(libTable?.entries?.[0]?.summary).toBe('Blaue Aura')
  expect(fakePack.getDocument).toHaveBeenCalledWith('m1')

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
  game.packs = originalGamePacks
  game.tables = originalGameTables
})

// Issue #339 — special (roll-again) entries map onto the lib's
// `entry.special` so `rollMercurialMagic` expands them into sub-effects
// instead of returning the literal instruction text.
test('loadMercurialMagicTable: rollAgain flags and legacy text map to entry.special', async () => {
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable
  const originalGameTables = game.tables

  CONFIG.DCC.mercurialMagicTables = {}
  CONFIG.DCC.mercurialMagicTable = 'Special Mercurial'

  const specialTable = {
    id: 'special-merc',
    name: 'Special Mercurial',
    results: [
      { range: [-20, 98], description: 'Blue aura. A shimmering aura.' },
      {
        range: [99, 99],
        description: 'Roll again twice.',
        flags: { dcc: { mercurial: { action: 'rollAgain', count: 2 } } }
      },
      {
        // Un-flagged 4d20 variant — exercises the legacy text fallback
        range: [100, 500],
        description: 'Roll again twice, but instead of rolling d%, roll [[/roll 4d20]] modified by Luck.'
      }
    ]
  }
  game.tables = {
    getName: (name) => (name === 'Special Mercurial' ? specialTable : null),
    find: () => null
  }

  const lib = await loadMercurialMagicTable('wizard')
  expect(lib?.entries?.[0]?.special).toBeUndefined()
  expect(lib?.entries?.[1]?.special).toEqual({ action: 'rollAgain', count: 2, formula: '1d100' })
  expect(lib?.entries?.[2]?.special).toEqual({ action: 'rollAgain', count: 2, formula: '4d20' })

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
  game.tables = originalGameTables
})

test('adapter wizard first-cast threads profile.type through to loadMercurialMagicTable', async () => {
  rollToMessageMock.mockClear()

  // Register a wizard-specific table; leave 'default' unset so we can
  // assert the class-keyed slot is what got picked. The cleanup also
  // restores the original registry so other tests in this file are
  // unaffected.
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable
  const originalGameTables = game.tables
  CONFIG.DCC.mercurialMagicTables = {
    wizard: 'Wizard-only Mercurial'
  }
  CONFIG.DCC.mercurialMagicTable = null

  const wizardTable = {
    id: 'wiz-merc',
    name: 'Wizard-only Mercurial',
    results: [{ range: [-20, 130], description: 'Wizard sparkle. Spell tingles.' }]
  }
  game.tables = {
    getName: (name) => (name === 'Wizard-only Mercurial' ? wizardTable : null),
    find: () => null
  }

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // The wizard-class-specific table was the one used — summary is the
  // leading sentence-fragment of the wizard-table row.
  expect(spellItem.update).toHaveBeenCalledWith(expect.objectContaining({
    'system.mercurialEffect.summary': 'Wizard sparkle'
  }))

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
  game.tables = originalGameTables
  findSpy.mockRestore()
})

test('adapter wizard first-cast skips mercurial when neither class nor default registered', async () => {
  rollToMessageMock.mockClear()

  // Registry has 'blaster' only — wizard cast finds neither 'wizard'
  // nor 'default', legacy field is null → resolver returns null →
  // adapter logs `reason=noMercurialTable` and skips the pre-roll.
  // Proves the fallback chain terminates instead of silently picking
  // an unrelated class's table.
  const originalTables = CONFIG.DCC.mercurialMagicTables
  const originalDefault = CONFIG.DCC.mercurialMagicTable
  CONFIG.DCC.mercurialMagicTables = {
    blaster: 'Blaster Mercurial'
  }
  CONFIG.DCC.mercurialMagicTable = null

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // No mercurialEffect.* update happened — the pre-roll was skipped.
  const mercurialUpdates = spellItem.update.mock.calls.filter(([data]) =>
    Object.keys(data || {}).some((k) => k.startsWith('system.mercurialEffect'))
  )
  expect(mercurialUpdates).toHaveLength(0)

  CONFIG.DCC.mercurialMagicTables = originalTables
  CONFIG.DCC.mercurialMagicTable = originalDefault
  findSpy.mockRestore()
})

test('adapter wizard cast with options.spellburn reduces ability scores adapter-side', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 14
  actor.system.abilities.agl.value = 12
  actor.system.abilities.sta.value = 13

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({
    spell: 'Magic Missile',
    spellburn: { str: 2, agl: 0, sta: 1 }
  })

  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  // The onSpellburnApplied bridge updated the actor's physical stats
  // post-cast. Exact values: 14-2=12, 13-1=12 (agl unchanged so dropped).
  expect(actorUpdateMock).toHaveBeenCalledWith({
    'system.abilities.str.value': 12,
    'system.abilities.sta.value': 12
  })

  findSpy.mockRestore()
})

test('wizard cast with showModifierDialog prompts the unified dialog and forwards spellburn (Q7-phase2)', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  promptRollModifierDialog.mockReset()
  promptRollModifierDialog.mockResolvedValue({
    actionDie: '1d20',
    modifierTotal: 0,
    formula: '1d20',
    roll: { formula: '1d20', terms: [] },
    spellburn: { str: 1, agl: 0, sta: 2 }
  })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 14
  actor.system.abilities.agl.value = 12
  actor.system.abilities.sta.value = 13

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({
    spell: 'Magic Missile',
    showModifierDialog: true
  })

  expect(promptRollModifierDialog).toHaveBeenCalledTimes(1)
  // The unified prompt receives a term list (Die / Compound / CheckPenalty)
  // and a spellburn descriptor pre-loaded with the actor's current
  // ability values.
  const [termsArg, optsArg] = promptRollModifierDialog.mock.calls[0]
  expect(Array.isArray(termsArg)).toBe(true)
  expect(termsArg[0]).toMatchObject({ type: 'Die' })
  expect(termsArg.some((t) => t.type === 'Compound')).toBe(true)
  expect(optsArg.spellburn).toEqual({ abilities: ['str', 'agl', 'sta'], str: 14, agl: 12, sta: 13, level: 1 })

  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  // The prompted commitment reaches the onSpellburnApplied bridge:
  // 14-1=13 (str), 13-2=11 (sta); agl unchanged so dropped.
  expect(actorUpdateMock).toHaveBeenCalledWith({
    'system.abilities.str.value': 13,
    'system.abilities.sta.value': 11
  })

  findSpy.mockRestore()
})

test('wizard cast with showModifierDialog aborts when the dialog is canceled (Q7-phase2)', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  promptRollModifierDialog.mockReset()
  promptRollModifierDialog.mockResolvedValue(null)
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({
    spell: 'Magic Missile',
    showModifierDialog: true
  })

  expect(promptRollModifierDialog).toHaveBeenCalledTimes(1)
  // Neither the adapter nor the legacy path continued with the cast.
  expect(rollToMessageMock).not.toHaveBeenCalled()
  expect(itemSpy).not.toHaveBeenCalled()
  expect(actorUpdateMock).not.toHaveBeenCalled()

  itemSpy.mockRestore()
  findSpy.mockRestore()
})

test('wizard cast with preset options.spellburn bypasses the dialog', async () => {
  rollToMessageMock.mockClear()
  promptRollModifierDialog.mockReset()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 14
  actor.system.abilities.agl.value = 12
  actor.system.abilities.sta.value = 13

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({
    spell: 'Magic Missile',
    showModifierDialog: true,
    spellburn: { str: 0, agl: 0, sta: 1 }
  })

  expect(promptRollModifierDialog).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)

  findSpy.mockRestore()
})

// ── NPC modifier dialog ─────────────────────────────────────────────
// Records every formula the adapter hands to `new Roll(...)` so a test can
// assert which die the dialog's choice actually reached (the chat mock
// doesn't carry the roll). Returns the log plus a restore function that
// closes over the original class, so nothing leaks past the test.
function captureRollFormulas () {
  const rolledFormulas = []
  const OriginalRoll = globalThis.Roll
  class RecordingRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      rolledFormulas.push(typeof formula === 'string' ? formula : '')
    }
  }
  globalThis.Roll = RecordingRoll
  return { rolledFormulas, restore: () => { globalThis.Roll = OriginalRoll } }
}

test('wizard cast on an NPC actor prompts the modifier dialog without a spellburn term', async () => {
  // The NPC sheet's ctrl-click stopped opening the die / bonus dialog once
  // #923 routed the sheet cast through this dispatcher: the dialog gate
  // excluded NPCs outright. Keeping spellburn off for NPCs is the adapter's
  // choice (legacy offered it to them); the dialog is how an NPC picks a
  // custom die and must stay.
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  promptRollModifierDialog.mockReset()
  promptRollModifierDialog.mockResolvedValue({
    actionDie: '1d16',
    modifierTotal: 3,
    formula: '1d16+3',
    roll: { formula: '1d16+3', terms: [] }
  })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.type = 'NPC'
  actor.isNPC = true
  actor.isPC = false
  // A real NPC carries no class name, so the profile resolves from the
  // spell's own castingMode (the `profileFromCastingMode` fallback).
  actor.system.class.patron = ''
  actor.system.class.className = ''
  actor.system.details.sheetClass = ''

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
  const { rolledFormulas, restore } = captureRollFormulas()

  try {
    await actor.rollSpellCheck({
      spell: 'Magic Missile',
      showModifierDialog: true
    })
  } finally {
    restore()
  }

  expect(promptRollModifierDialog).toHaveBeenCalledTimes(1)
  const [termsArg, optsArg] = promptRollModifierDialog.mock.calls[0]
  expect(termsArg[0]).toMatchObject({ type: 'Die' })
  expect(termsArg.some((t) => t.type === 'Compound')).toBe(true)
  // NPCs never spellburn, so the dialog goes up without the descriptor.
  expect(optsArg.spellburn).toBeUndefined()

  // The dialog's die choice reaches the roll.
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  expect(rolledFormulas[0]).toContain('1d16')

  findSpy.mockRestore()
})

test('naked spell check on an NPC actor prompts the modifier dialog without a spellburn term', async () => {
  rollToMessageMock.mockClear()
  promptRollModifierDialog.mockReset()
  promptRollModifierDialog.mockResolvedValue({
    actionDie: '1d16',
    modifierTotal: 0,
    formula: '1d16',
    roll: { formula: '1d16', terms: [] }
  })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.type = 'NPC'
  actor.isNPC = true
  actor.isPC = false
  actor.system.class.patron = ''
  actor.system.class.className = ''
  actor.system.details.sheetClass = ''

  const { rolledFormulas, restore } = captureRollFormulas()
  try {
    await actor.rollSpellCheck({ showModifierDialog: true })
  } finally {
    restore()
  }

  expect(promptRollModifierDialog).toHaveBeenCalledTimes(1)
  const [termsArg, optsArg] = promptRollModifierDialog.mock.calls[0]
  expect(termsArg[0]).toMatchObject({ type: 'Die' })
  expect(optsArg.spellburn).toBeUndefined()

  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  expect(rolledFormulas[0]).toContain('1d16')
})

// ── dispatch-log reason codes for silent adapter→legacy fallbacks ─────────
// These assert the `reason=<tag>` telemetry emitted at otherwise-silent
// fallback sites. The Playwright dispatch spec mirrors each case
// end-to-end against a live Foundry; both are the regression net for
// the observability contract.

test('wizard-castingMode item on a class the lib does not know → adapter derives the wizard profile from the castingMode (reason=profileFromCastingMode)', async () => {
  rollToMessageMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)
  const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  // Warrior isn't in `getCasterProfile`'s registry → buildSpellCheckArgs
  // returns null for the class. Pre-s16 the dispatcher dropped to
  // `_rollSpellCheckLegacy` (which silently ignored spellburn); now the
  // adapter retries with `castingModeOverride: 'wizard'` and the cast
  // stays adapter-owned with canonical wizard mechanics.
  actor.system.class.className = 'Warrior'
  actor.system.details.sheetClass = 'Warrior'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // No legacy delegation — the adapter handled it via the derived profile.
  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.RollType']).toBe('SpellCheck')
  // Wizard profile ran → the lib emitted a modifier list (caster level +
  // ability mod), proving canonical wizard mechanics drove the cast.
  expect(Array.isArray(messageData.flags['dcc.libResult'].modifiers)).toBe(true)

  const fallbackLog = consoleSpy.mock.calls.find(([line]) =>
    typeof line === 'string' &&
    line.includes('[DCC adapter] rollSpellCheck') &&
    line.includes('via adapter') &&
    line.includes('reason=profileFromCastingMode') &&
    line.includes('mode=wizard')
  )
  expect(fallbackLog, `expected reason=profileFromCastingMode adapter log; got:\n${consoleSpy.mock.calls.map(c => c[0]).join('\n')}`).toBeDefined()

  itemSpy.mockRestore()
  findSpy.mockRestore()
  consoleSpy.mockRestore()
})

test('spellburn committed on a class the lib does not know is HONORED, not silently dropped (PR #720 design-call #1)', async () => {
  rollToMessageMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Warrior'
  actor.system.details.sheetClass = 'Warrior'
  actor.system.abilities.str.value = 12

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
  const updateSpy = vi.spyOn(actor, 'update').mockResolvedValue(undefined)

  // Pre-committed burn (3 Strength) — the shape `promptSpellCheckDialog`
  // would produce. Pre-s16 the noCasterProfile→legacy fallback dropped
  // this on the floor (no stat deduction, no roll bonus). Now the
  // castingMode-derived wizard profile routes it through
  // `_castViaCalculateSpellCheck`, whose `onSpellburnApplied` bridge
  // deducts the burned ability points.
  await actor.rollSpellCheck({ spell: 'Magic Missile', spellburn: { str: 3, agl: 0, sta: 0 } })

  expect(itemSpy).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  // The burn reached the lib and the event bridge deducted Strength.
  const strUpdate = updateSpy.mock.calls.find(([data]) =>
    data && Object.prototype.hasOwnProperty.call(data, 'system.abilities.str.value')
  )
  expect(strUpdate, 'expected a Strength deduction from the honored spellburn').toBeDefined()
  expect(strUpdate[0]['system.abilities.str.value']).toBe(9)

  itemSpy.mockRestore()
  findSpy.mockRestore()
  updateSpy.mockRestore()
})

test('item-bound wizard cast forwards the HP opt-in through createSpellEvents (#921)', async () => {
  // The third forwarding hop: dialog result -> options.spellburn.adjustHP ->
  // createSpellEvents({adjustSpellburnHP}) -> onSpellburnApplied ->
  // logSpellburn. Every layer had its own test; the wiring between them had
  // none, and mutating `rolls-spell-mixin.mjs` to a hard `false` left the
  // whole suite green.
  rollToMessageMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.details.level.value = 2
  actor.system.abilities.sta.value = 13
  actor.system.attributes.hp.value = 8
  actor.system.attributes.hp.max = 10

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
  const updateSpy = vi.spyOn(actor, 'update').mockResolvedValue(undefined)

  // sta 13 (mod +1) -> 11 (mod 0): Δmod = -1, level 2 is three hit point
  // rolls (0-level + 2 levels) -> -3 hit points (#983)
  await actor.rollSpellCheck({ spell: 'Magic Missile', spellburn: { str: 0, agl: 0, sta: 2, adjustHP: true } })

  const burnUpdate = updateSpy.mock.calls.find(([data]) =>
    data && Object.prototype.hasOwnProperty.call(data, 'system.abilities.sta.value')
  )
  expect(burnUpdate, 'expected a Stamina deduction from the spellburn').toBeDefined()
  expect(burnUpdate[0]['system.abilities.sta.value']).toBe(11)
  expect(burnUpdate[0]['system.attributes.hp.value']).toBe(5)
  expect(burnUpdate[0]['system.attributes.hp.max']).toBe(7)

  itemSpy.mockRestore()
  findSpy.mockRestore()
  updateSpy.mockRestore()
})

test('item-bound wizard cast leaves hit points alone without the opt-in (#921)', async () => {
  rollToMessageMock.mockClear()
  const itemSpy = vi.spyOn(DCCItem.prototype, 'rollSpellCheck').mockResolvedValue(undefined)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.details.level.value = 2
  actor.system.abilities.sta.value = 13
  actor.system.attributes.hp.value = 8

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
  const updateSpy = vi.spyOn(actor, 'update').mockResolvedValue(undefined)

  await actor.rollSpellCheck({ spell: 'Magic Missile', spellburn: { str: 0, agl: 0, sta: 2 } })

  const burnUpdate = updateSpy.mock.calls.find(([data]) =>
    data && Object.prototype.hasOwnProperty.call(data, 'system.abilities.sta.value')
  )
  expect(burnUpdate[0]['system.attributes.hp.value']).toBeUndefined()
  expect(burnUpdate[0]['system.attributes.hp.max']).toBeUndefined()

  itemSpy.mockRestore()
  findSpy.mockRestore()
  updateSpy.mockRestore()
})

test('cleric cast without a configured disapproval table emits reason=noDisapprovalTable', async () => {
  // Logged only when a disapproval roll actually happens (automation on,
  // natural in range) — not on every cleric cast.
  const cast = async (automate) => {
    rollToMessageMock.mockClear()
    gameSettingsGetMock.mockImplementation((module, key) =>
      module === 'dcc' && key === 'automateClericDisapproval' && automate)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.system.class.patron = ''
    actor.system.class.className = 'Cleric'
    actor.system.class.disapproval = 20 // the mocked natural lands in range
    // Intentionally no `class.disapprovalTable` — loadDisapprovalTable
    // returns null on the empty-tableName guard.
    actor.system.details.sheetClass = 'Cleric'

    const spellItem = makeClericSpellItem()
    const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
    const rollDisapprovalSpy = vi.spyOn(actor, 'rollDisapproval').mockResolvedValue(null)

    await actor.rollSpellCheck({ spell: 'Cure Light Wounds' })

    // The cleric cast still runs via the adapter — this is a degradation,
    // not a legacy fallback.
    expect(rollToMessageMock).toHaveBeenCalledTimes(1)

    const reasonLog = consoleSpy.mock.calls.find(([line]) =>
      typeof line === 'string' &&
      line.includes('[DCC adapter] rollSpellCheck') &&
      line.includes('via adapter') &&
      line.includes('reason=noDisapprovalTable')
    )
    const rolled = rollDisapprovalSpy.mock.calls.length

    findSpy.mockRestore()
    consoleSpy.mockRestore()
    gameSettingsGetMock.mockReset()
    return { reasonLog, rolled }
  }

  const on = await cast(true)
  expect(on.reasonLog, 'expected reason=noDisapprovalTable log').toBeDefined()
  expect(on.rolled).toBe(1)

  const off = await cast(false)
  expect(off.reasonLog).toBeUndefined()
  expect(off.rolled).toBe(0)
})

test('wizard first-cast without a configured mercurial table emits reason=noMercurialTable', async () => {
  rollToMessageMock.mockClear()
  const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

  // Foundry unit-test config defaults `CONFIG.DCC.mercurialMagicTable`
  // to `null`, so `loadMercurialMagicTable` early-returns. Defensive
  // assertion in case that default drifts.
  const originalTable = CONFIG.DCC.mercurialMagicTable
  CONFIG.DCC.mercurialMagicTable = null

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  // Spell item with no mercurial effect → _rollMercurialIfNeeded runs,
  // loadMercurialMagicTable returns null, reason log fires.
  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // Spell item update was NOT called with mercurial keys (no roll happened).
  const mercurialUpdates = spellItem.update.mock.calls.filter(([data]) =>
    Object.keys(data || {}).some((k) => k.startsWith('system.mercurialEffect'))
  )
  expect(mercurialUpdates).toHaveLength(0)

  const reasonLog = consoleSpy.mock.calls.find(([line]) =>
    typeof line === 'string' &&
    line.includes('[DCC adapter] rollSpellCheck') &&
    line.includes('via adapter') &&
    line.includes('reason=noMercurialTable')
  )
  expect(reasonLog, `expected reason=noMercurialTable log; got:\n${consoleSpy.mock.calls.map(c => c[0]).join('\n')}`).toBeDefined()

  CONFIG.DCC.mercurialMagicTable = originalTable
  findSpy.mockRestore()
  consoleSpy.mockRestore()
})

// ── partial-failure rollback for _castViaCalculateSpellCheck pass 2 ─────
// Pass 2 is run twice: a probe (no events wired) to detect
// `result.error`, then a commit (events wired) only when the probe
// is clean. The probe absorbs the error before `onSpellburnApplied`
// / `onSpellLost` / `onDisapprovalIncreased` can mutate actor+item
// state. The roller is deterministic (pre-rolled Foundry values), so
// the two passes return identical results with no double-rolling.

function makeProbeErrorResult () {
  return {
    spellId: 'Magic Missile',
    die: 'd20',
    formula: '',
    modifiers: [],
    critical: false,
    fumble: false,
    spellLost: false,
    corruptionTriggered: false,
    disapprovalIncrease: 0,
    luckBurned: 0,
    error: 'test probe error'
  }
}

function isProbeCall (options, events) {
  return options?.mode === 'evaluate' && (!events || Object.keys(events).length === 0)
}

test('pass-2 probe error aborts before spellburn / spell-lost mutations', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  uiNotificationsWarnMock.mockClear()
  libCalcSpellCheckMock.mockClear()
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 14
  actor.system.abilities.agl.value = 12
  actor.system.abilities.sta.value = 13

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  // Formula pass (mode === 'formula') + commit pass (mode ==='evaluate'
  // with events) pass through. Probe pass returns an error.
  libCalcSpellCheckMock.mockImplementation((character, input, options, events) => {
    if (isProbeCall(options, events)) {
      return makeProbeErrorResult()
    }
    return libMocks.actualCalc(character, input, options, events)
  })

  try {
    await actor.rollSpellCheck({
      spell: 'Magic Missile',
      spellburn: { str: 2, agl: 0, sta: 1 }
    })

    // User-facing warn with the lib-surfaced error text.
    expect(uiNotificationsWarnMock).toHaveBeenCalledTimes(1)
    expect(uiNotificationsWarnMock).toHaveBeenCalledWith('test probe error')
    // Diagnostic console.error is still useful signal.
    expect(consoleErrorSpy).toHaveBeenCalled()

    // Crucial: no mutations, no chat. The probe caught the error
    // BEFORE onSpellburnApplied / onSpellLost fired.
    expect(actorUpdateMock).not.toHaveBeenCalled()
    expect(spellItem.update).not.toHaveBeenCalled()
    expect(rollToMessageMock).not.toHaveBeenCalled()

    // Call pattern: pass 1 formula + pass 2 probe = 2 calls; commit
    // is never reached because the probe returned error.
    expect(libCalcSpellCheckMock).toHaveBeenCalledTimes(2)
  } finally {
    libCalcSpellCheckMock.mockImplementation((...args) => libMocks.actualCalc(...args))
    consoleErrorSpy.mockRestore()
    findSpy.mockRestore()
  }
})

test('pass-2 probe clean → commit pass fires events and posts chat', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  uiNotificationsWarnMock.mockClear()
  // Reset call count so we can assert probe+commit=3 total calls.
  libCalcSpellCheckMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 14
  actor.system.abilities.agl.value = 12
  actor.system.abilities.sta.value = 13

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({
    spell: 'Magic Missile',
    spellburn: { str: 1, agl: 0, sta: 0 }
  })

  // No error path — warn does not fire.
  expect(uiNotificationsWarnMock).not.toHaveBeenCalled()
  // Normal post-cast flow: chat posts + spellburn commits adapter-side.
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  expect(actorUpdateMock).toHaveBeenCalledWith({
    'system.abilities.str.value': 13
  })
  // Call pattern: pass 1 formula + pass 2 probe + pass 2 commit = 3.
  expect(libCalcSpellCheckMock).toHaveBeenCalledTimes(3)

  findSpy.mockRestore()
})

// ---------------------------------------------------------------------------
// D3b — patron-taint manifestation table loader
// ---------------------------------------------------------------------------

function makePatronTaintActor (patron) {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = patron
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  return actor
}

test('loadPatronTaintTable returns null when actor has no patron', async () => {
  expect(await loadPatronTaintTable(makePatronTaintActor(''))).toBeNull()
  expect(await loadPatronTaintTable(makePatronTaintActor(null))).toBeNull()
  expect(await loadPatronTaintTable(makePatronTaintActor('   '))).toBeNull()
})

test('loadPatronTaintTable returns null when nothing resolves', async () => {
  const originalPacks = CONFIG.DCC.patronTaintPacks
  const originalTables = game.tables
  CONFIG.DCC.patronTaintPacks = { packs: [] }
  game.tables = { find: () => null }

  expect(await loadPatronTaintTable(makePatronTaintActor('Bobugbubilz'))).toBeNull()

  CONFIG.DCC.patronTaintPacks = originalPacks
  game.tables = originalTables
})

test('loadPatronTaintTable resolves an exact-name match from a compendium pack', async () => {
  const originalPacks = CONFIG.DCC.patronTaintPacks
  const originalGamePacks = game.packs
  const fakeTable = {
    id: 'bob-taint',
    name: 'Patron Taint: Bobugbubilz',
    results: [{ range: [1, 1], description: 'Buzzing flies' }]
  }
  const fakePack = {
    index: [{ _id: 'e1', name: 'Patron Taint: Bobugbubilz' }],
    getDocument: vi.fn().mockResolvedValue(fakeTable)
  }
  CONFIG.DCC.patronTaintPacks = { packs: ['dcc-core-book.dcc-core-spell-side-effect-tables'] }
  game.packs = {
    get: (name) => (name === 'dcc-core-book.dcc-core-spell-side-effect-tables' ? fakePack : null)
  }

  const libTable = await loadPatronTaintTable(makePatronTaintActor('Bobugbubilz'))

  expect(libTable).toMatchObject({
    name: 'Patron Taint: Bobugbubilz',
    entries: [{ min: 1, max: 1, text: 'Buzzing flies' }]
  })
  expect(fakePack.getDocument).toHaveBeenCalledWith('e1')

  CONFIG.DCC.patronTaintPacks = originalPacks
  game.packs = originalGamePacks
})

test('loadPatronTaintTable resolves a Babele-translated pack entry by its original name (#799)', async () => {
  // In a translated world the pack index shows the translated table name,
  // but the reconstructed `Patron Taint: <patron>` string is English — the
  // loader must match on the untranslated original name Babele carries.
  const originalPacks = CONFIG.DCC.patronTaintPacks
  const originalGamePacks = game.packs
  const fakeTable = {
    id: 'bob-taint-de',
    name: 'Schutzpatron-Makel: Bobugbubilz',
    results: [{ range: [1, 1], description: 'Surrende Fliegen' }]
  }
  const fakePack = {
    index: [{ _id: 'e3', name: 'Schutzpatron-Makel: Bobugbubilz', originalName: 'Patron Taint: Bobugbubilz' }],
    getDocument: vi.fn().mockResolvedValue(fakeTable)
  }
  CONFIG.DCC.patronTaintPacks = { packs: ['dcc-core-book.dcc-core-spell-side-effect-tables'] }
  game.packs = { get: () => fakePack }

  const libTable = await loadPatronTaintTable(makePatronTaintActor('Bobugbubilz'))

  expect(libTable?.entries).toHaveLength(1)
  expect(fakePack.getDocument).toHaveBeenCalledWith('e3')

  CONFIG.DCC.patronTaintPacks = originalPacks
  game.packs = originalGamePacks
})

test('loadPatronTaintTable case-insensitive fallback resolves "The King of Elfland" against lowercase "the"', async () => {
  // The official dcc-core-book table is named
  // "Patron Taint: the King of Elfland" (lowercase "the"), but actors
  // commonly record "The King of Elfland" (capitalized). The loader's
  // second-pass scan normalizes case so both spellings resolve.
  const originalPacks = CONFIG.DCC.patronTaintPacks
  const originalGamePacks = game.packs
  const fakeTable = {
    id: 'elfland-taint',
    name: 'Patron Taint: the King of Elfland',
    results: [{ range: [1, 1], description: 'Fey antlers sprout' }]
  }
  const fakePack = {
    index: [{ _id: 'e2', name: 'Patron Taint: the King of Elfland' }],
    getDocument: vi.fn().mockResolvedValue(fakeTable)
  }
  CONFIG.DCC.patronTaintPacks = { packs: ['dcc-core-book.dcc-core-spell-side-effect-tables'] }
  game.packs = {
    get: () => fakePack
  }

  const libTable = await loadPatronTaintTable(makePatronTaintActor('The King of Elfland'))

  expect(libTable?.name).toBe('Patron Taint: the King of Elfland')
  expect(libTable?.entries).toHaveLength(1)

  CONFIG.DCC.patronTaintPacks = originalPacks
  game.packs = originalGamePacks
})

test('loadPatronTaintTable falls back to world tables when compendium lookup misses', async () => {
  const originalPacks = CONFIG.DCC.patronTaintPacks
  const originalTables = game.tables
  const originalGamePacks = game.packs
  CONFIG.DCC.patronTaintPacks = { packs: ['not-installed.not-installed'] }
  game.packs = { get: () => null }
  const worldTable = {
    id: 'world-sezrekan',
    name: 'Patron Taint: Sezrekan',
    results: [{ range: [1, 6], description: 'Withered hand' }]
  }
  game.tables = {
    find: (predicate) => (predicate(worldTable) ? worldTable : null)
  }

  const libTable = await loadPatronTaintTable(makePatronTaintActor('Sezrekan'))

  expect(libTable?.name).toBe('Patron Taint: Sezrekan')
  expect(libTable?.entries[0]).toMatchObject({ min: 1, max: 6, text: 'Withered hand' })

  CONFIG.DCC.patronTaintPacks = originalPacks
  game.packs = originalGamePacks
  game.tables = originalTables
})

test('loadPatronTaintTable continues pack walk when one pack throws', async () => {
  const originalPacks = CONFIG.DCC.patronTaintPacks
  const originalGamePacks = game.packs
  const brokenPack = {
    index: [{ _id: 'broken', name: 'Patron Taint: Bobugbubilz' }],
    getDocument: vi.fn().mockRejectedValue(new Error('socket dropped'))
  }
  const goodTable = {
    id: 'bob-taint',
    name: 'Patron Taint: Bobugbubilz',
    results: [{ range: [1, 1], description: 'Flies' }]
  }
  const goodPack = {
    index: [{ _id: 'good', name: 'Patron Taint: Bobugbubilz' }],
    getDocument: vi.fn().mockResolvedValue(goodTable)
  }
  CONFIG.DCC.patronTaintPacks = { packs: ['broken.pack', 'good.pack'] }
  game.packs = {
    get: (name) => (name === 'broken.pack' ? brokenPack : goodPack)
  }
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

  const libTable = await loadPatronTaintTable(makePatronTaintActor('Bobugbubilz'))

  expect(libTable?.name).toBe('Patron Taint: Bobugbubilz')
  expect(warnSpy).toHaveBeenCalled()

  warnSpy.mockRestore()
  CONFIG.DCC.patronTaintPacks = originalPacks
  game.packs = originalGamePacks
})

// ---------------------------------------------------------------------------
// D3c — SpellFumbleResult.patronTaint flag retired (dcc-core-lib@0.8.0)
// ---------------------------------------------------------------------------

test('D3c: SpellFumbleResult no longer carries a patronTaint flag', () => {
  // Construct a fumble table whose roll-1 entry is tagged with the old
  // `patron-taint` effect type + the legacy `data.patronTaint: true`
  // flag. Pre-0.8.0 the lib used these tags to set `result.patronTaint
  // = true`. Post-0.8.0 the lib ignores them entirely and the flag is
  // absent from the result shape. This regression guard keeps the
  // vendor sync honest: if the old parsing sneaks back in, this test
  // fails immediately.
  const fumbleTable = {
    id: 'd3c-guard',
    name: 'D3c Fumble Guard',
    entries: [
      {
        min: 1,
        max: 1,
        text: 'Tagged taint outcome',
        effect: { type: 'patron-taint', data: { patronTaint: true } }
      }
    ]
  }

  const result = rollSpellFumble(1, fumbleTable, { roller: () => 1 })
  expect('patronTaint' in result).toBe(false)
  expect(result.misfire).toBe(false)
  expect(result.corruption).toBe(false)

  const modResult = rollSpellFumbleWithModifier(1, 0, fumbleTable, { roller: () => 1 })
  expect('patronTaint' in modResult).toBe(false)
})

// ---------------------------------------------------------------------------

test('adapter wizard patron-cast with a resolvable taint table posts manifestation chat on acquisition', async () => {
  rollToMessageMock.mockClear()
  actorUpdateMock.mockClear()
  CONFIG.ChatMessage.documentClass.create.mockClear()

  // Configure a world-scoped taint table the loader can resolve. One
  // entry covering 1-6 so any d6 hits it. Starting chance 100%
  // guarantees creeping-chance acquisition (d100 1..100 all qualify
  // since roll <= chance).
  const originalPacks = CONFIG.DCC.patronTaintPacks
  const originalTables = game.tables
  const originalGamePacks = game.packs
  CONFIG.DCC.patronTaintPacks = { packs: [] }
  game.packs = { get: () => null }
  // Roll mock fixes `total = 10` for every Roll; widen the range so
  // the d6 manifestation lookup ([1..6] in RAW) hits this entry in
  // the mock env even though the pre-rolled d6 is synthetically 10.
  const taintTable = {
    id: 'world-bob-taint',
    name: 'Patron Taint: Bobugbubilz',
    results: [{ range: [1, 100], description: 'Buzzing, biting flies appear when the caster casts any spell.' }]
  }
  game.tables = {
    find: (predicate) => (predicate(taintTable) ? taintTable : null)
  }

  const actor = makePatronTaintActor('Bobugbubilz')
  actor.system.class.patronTaintChance = '100%'

  const spellItem = makeWizardSpellItem({ associatedPatron: 'Bobugbubilz' })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // Main spell-check chat fires; the patron-taint manifestation
  // message is posted via `CONFIG.ChatMessage.documentClass.create`
  // from the `onPatronTaint` event bridge (not through
  // `rollToMessage`) — see `spell-events.mjs`. Its content carries
  // the manifestation text the lib's `rollPatronTaint` pulled off
  // the table entry.
  const chatCalls = CONFIG.ChatMessage.documentClass.create.mock.calls
  const taintCall = chatCalls.find(([data]) => data?.flags?.['dcc.isPatronTaint'] === true)
  expect(taintCall).toBeDefined()
  expect(taintCall[0].content).toContain('Buzzing, biting flies')

  // Per RAW, acquisition resets the chance to 1%.
  expect(actorUpdateMock).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '1%' })

  CONFIG.DCC.patronTaintPacks = originalPacks
  game.packs = originalGamePacks
  game.tables = originalTables
  findSpy.mockRestore()
})

// ---------------------------------------------------------------------------
// Phase 7 session 9 — table-loader fallback-order + caching
// ---------------------------------------------------------------------------
//
// Backfills the PR #720 review-backlog gap for `loadDisapprovalTable` and
// `loadMercurialMagicTable` isolated coverage (compendium hit / world
// fallback / both miss / pack throws), and asserts the new cache layer
// from `module/adapter/table-cache.mjs` short-circuits repeat lookups.

function makeDisapprovalActor (tableName) {
  return { system: { class: { disapprovalTable: tableName } } }
}

function makeDisapprovalSourceTable (id, name) {
  return {
    id,
    name,
    results: [
      { range: [1, 1], description: 'Minor misalignment' },
      { range: [2, 2], description: 'Major misalignment' }
    ]
  }
}

test('loadDisapprovalTable resolves a compendium table via CONFIG.DCC.disapprovalPacks', async () => {
  const originalPacks = CONFIG.DCC.disapprovalPacks
  const originalGamePacks = game.packs
  clearAllTableCaches()
  const sourceTable = makeDisapprovalSourceTable('pack-doc-id', 'Disapproval-1')
  const pack = {
    index: [{ _id: 'pack-doc-id', name: 'Disapproval-1' }],
    getDocument: vi.fn().mockResolvedValue(sourceTable)
  }
  CONFIG.DCC.disapprovalPacks = { packs: ['dcc-core-book.dcc-disapproval-tables'] }
  game.packs = { get: vi.fn().mockReturnValue(pack) }

  const libTable = await loadDisapprovalTable(makeDisapprovalActor('dcc-core-book.dcc-disapproval-tables.Disapproval-1'))

  expect(libTable?.name).toBe('Disapproval-1')
  expect(libTable?.entries).toHaveLength(2)
  expect(pack.getDocument).toHaveBeenCalledTimes(1)

  CONFIG.DCC.disapprovalPacks = originalPacks
  game.packs = originalGamePacks
})

test('loadDisapprovalTable resolves a Babele-translated pack entry by its original name (#799)', async () => {
  const originalPacks = CONFIG.DCC.disapprovalPacks
  const originalGamePacks = game.packs
  clearAllTableCaches()
  const sourceTable = makeDisapprovalSourceTable('pack-doc-de', 'Missbilligung-1')
  const pack = {
    index: [{ _id: 'pack-doc-de', name: 'Missbilligung-1', originalName: 'Disapproval-1' }],
    getDocument: vi.fn().mockResolvedValue(sourceTable)
  }
  CONFIG.DCC.disapprovalPacks = { packs: ['dcc-core-book.dcc-disapproval-tables'] }
  game.packs = { get: vi.fn().mockReturnValue(pack) }

  const libTable = await loadDisapprovalTable(makeDisapprovalActor('dcc-core-book.dcc-disapproval-tables.Disapproval-1'))

  expect(libTable?.entries).toHaveLength(2)
  expect(pack.getDocument).toHaveBeenCalledWith('pack-doc-de')

  CONFIG.DCC.disapprovalPacks = originalPacks
  game.packs = originalGamePacks
})

test('loadDisapprovalTable resolves the bare table name a new character starts with', async () => {
  const originalPacks = CONFIG.DCC.disapprovalPacks
  const originalGamePacks = game.packs
  clearAllTableCaches()
  const pack = {
    index: [{ _id: 'pack-doc-de', name: 'Missbilligung', originalName: 'Disapproval' }],
    getDocument: vi.fn().mockResolvedValue(makeDisapprovalSourceTable('pack-doc-de', 'Missbilligung'))
  }
  CONFIG.DCC.disapprovalPacks = { packs: ['dcc-core-book.dcc-core-disapproval'] }
  game.packs = { get: vi.fn().mockReturnValue(pack) }

  // The sheet's table list selects by this path.
  expect(resolveDisapprovalTablePath('Disapproval')).toBe('dcc-core-book.dcc-core-disapproval.Missbilligung')
  const libTable = await loadDisapprovalTable(makeDisapprovalActor('Disapproval'))
  expect(libTable?.entries).toHaveLength(2)

  CONFIG.DCC.disapprovalPacks = originalPacks
  game.packs = originalGamePacks
})

test('loadDisapprovalTable falls back to world tables when compendium lookup misses', async () => {
  const originalPacks = CONFIG.DCC.disapprovalPacks
  const originalGamePacks = game.packs
  const originalGameTables = game.tables
  clearAllTableCaches()
  const worldTable = makeDisapprovalSourceTable('world-id', 'Disapproval-2')
  CONFIG.DCC.disapprovalPacks = { packs: ['not-installed.not-installed'] }
  game.packs = { get: () => null }
  game.tables = {
    find: (predicate) => (predicate(worldTable) ? worldTable : null)
  }

  const libTable = await loadDisapprovalTable(makeDisapprovalActor('Disapproval-2'))

  expect(libTable?.name).toBe('Disapproval-2')
  expect(libTable?.entries).toHaveLength(2)

  CONFIG.DCC.disapprovalPacks = originalPacks
  game.packs = originalGamePacks
  game.tables = originalGameTables
})

test('loadDisapprovalTable returns null when both compendium and world lookups miss', async () => {
  const originalPacks = CONFIG.DCC.disapprovalPacks
  const originalGamePacks = game.packs
  const originalGameTables = game.tables
  clearAllTableCaches()
  CONFIG.DCC.disapprovalPacks = { packs: [] }
  game.packs = { get: () => null }
  game.tables = { find: () => null }

  const libTable = await loadDisapprovalTable(makeDisapprovalActor('Disapproval-Nowhere'))
  expect(libTable).toBeNull()

  CONFIG.DCC.disapprovalPacks = originalPacks
  game.packs = originalGamePacks
  game.tables = originalGameTables
})

test('loadDisapprovalTable returns null when actor has no disapprovalTable field', async () => {
  clearAllTableCaches()
  // No system.class.disapprovalTable — early return; never hits cache.
  expect(await loadDisapprovalTable({ system: { class: {} } })).toBeNull()
  expect(disapprovalTableCache.size).toBe(0)
})

test('loadDisapprovalTable warns and falls through to the world table when pack.getDocument throws', async () => {
  // Disapproval matching: `${packName}.${entry.name} === tableName`. A
  // configured tableName can only match one pack key, so the realistic
  // "broken pack throws" path is followed by the world-table fallback
  // (not another pack). The test asserts both: the warn fires AND the
  // world-table fallback resolves the call.
  const originalPacks = CONFIG.DCC.disapprovalPacks
  const originalGamePacks = game.packs
  const originalGameTables = game.tables
  clearAllTableCaches()
  const brokenPack = {
    index: [{ _id: 'broken', name: 'Disapproval-3' }],
    getDocument: vi.fn().mockRejectedValue(new Error('socket dropped'))
  }
  const worldTable = makeDisapprovalSourceTable('world-fallback', 'Disapproval-3')
  CONFIG.DCC.disapprovalPacks = { packs: ['broken.pack'] }
  game.packs = { get: () => brokenPack }
  game.tables = {
    find: (predicate) => (predicate(worldTable) ? worldTable : null)
  }
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

  const libTable = await loadDisapprovalTable(makeDisapprovalActor('broken.pack.Disapproval-3'))

  expect(libTable?.name).toBe('Disapproval-3')
  expect(warnSpy).toHaveBeenCalled()

  warnSpy.mockRestore()
  CONFIG.DCC.disapprovalPacks = originalPacks
  game.packs = originalGamePacks
  game.tables = originalGameTables
})

test('loadDisapprovalTable caches per tableName — second call skips pack.getDocument', async () => {
  const originalPacks = CONFIG.DCC.disapprovalPacks
  const originalGamePacks = game.packs
  clearAllTableCaches()
  const sourceTable = makeDisapprovalSourceTable('cache-doc', 'Disapproval-Cached')
  const pack = {
    index: [{ _id: 'cache-doc', name: 'Disapproval-Cached' }],
    getDocument: vi.fn().mockResolvedValue(sourceTable)
  }
  CONFIG.DCC.disapprovalPacks = { packs: ['some.pack'] }
  game.packs = { get: vi.fn().mockReturnValue(pack) }

  const actor = makeDisapprovalActor('some.pack.Disapproval-Cached')
  await loadDisapprovalTable(actor)
  await loadDisapprovalTable(actor)

  expect(pack.getDocument).toHaveBeenCalledTimes(1)
  expect(disapprovalTableCache.size).toBe(1)

  CONFIG.DCC.disapprovalPacks = originalPacks
  game.packs = originalGamePacks
})

function makeMercurialSourceTable (id, name) {
  return {
    id,
    name,
    results: [
      {
        range: [1, 5],
        description: 'A weird vibration travels through the caster. Spell works as normal.'
      }
    ]
  }
}

test('loadMercurialMagicTable resolves a compendium table by 3-part tableName', async () => {
  const originalRegistry = CONFIG.DCC.mercurialMagicTables
  const originalGamePacks = game.packs
  clearAllTableCaches()
  const sourceTable = makeMercurialSourceTable('merc-doc-id', 'Mercurial-1')
  const pack = {
    index: [{ _id: 'merc-doc-id', name: 'Mercurial-1' }],
    getDocument: vi.fn().mockResolvedValue(sourceTable)
  }
  CONFIG.DCC.mercurialMagicTables = { wizard: 'dcc-core-book.dcc-mercurial-tables.Mercurial-1' }
  game.packs = { get: vi.fn().mockReturnValue(pack) }

  const libTable = await loadMercurialMagicTable('wizard')

  expect(libTable?.name).toBe('Mercurial-1')
  expect(libTable?.entries).toHaveLength(1)
  expect(pack.getDocument).toHaveBeenCalledTimes(1)

  CONFIG.DCC.mercurialMagicTables = originalRegistry
  game.packs = originalGamePacks
})

test('loadMercurialMagicTable falls back to world tables when compendium lookup misses', async () => {
  const originalRegistry = CONFIG.DCC.mercurialMagicTables
  const originalGamePacks = game.packs
  const originalGameTables = game.tables
  clearAllTableCaches()
  const worldTable = makeMercurialSourceTable('world-merc', 'Mercurial-2')
  CONFIG.DCC.mercurialMagicTables = { wizard: 'not-installed.not-installed.Mercurial-2' }
  game.packs = { get: () => null }
  game.tables = { getName: (name) => (name === 'Mercurial-2' ? worldTable : null) }

  const libTable = await loadMercurialMagicTable('wizard')

  expect(libTable?.name).toBe('Mercurial-2')

  CONFIG.DCC.mercurialMagicTables = originalRegistry
  game.packs = originalGamePacks
  game.tables = originalGameTables
})

test('loadMercurialMagicTable returns null when both compendium and world lookups miss', async () => {
  const originalRegistry = CONFIG.DCC.mercurialMagicTables
  const originalLegacy = CONFIG.DCC.mercurialMagicTable
  const originalGamePacks = game.packs
  const originalGameTables = game.tables
  clearAllTableCaches()
  CONFIG.DCC.mercurialMagicTables = { wizard: 'not-installed.not-installed.Mercurial-Nowhere' }
  CONFIG.DCC.mercurialMagicTable = null
  game.packs = { get: () => null }
  game.tables = { getName: () => null }

  expect(await loadMercurialMagicTable('wizard')).toBeNull()

  CONFIG.DCC.mercurialMagicTables = originalRegistry
  CONFIG.DCC.mercurialMagicTable = originalLegacy
  game.packs = originalGamePacks
  game.tables = originalGameTables
})

test('loadMercurialMagicTable returns null when nothing is configured and no world table exists', async () => {
  const originalRegistry = CONFIG.DCC.mercurialMagicTables
  const originalLegacy = CONFIG.DCC.mercurialMagicTable
  const originalGameTables = game.tables
  clearAllTableCaches()
  CONFIG.DCC.mercurialMagicTables = {}
  CONFIG.DCC.mercurialMagicTable = null
  game.tables = { getName: () => null, find: () => null }

  expect(await loadMercurialMagicTable('wizard')).toBeNull()

  CONFIG.DCC.mercurialMagicTables = originalRegistry
  CONFIG.DCC.mercurialMagicTable = originalLegacy
  game.tables = originalGameTables
})

test('loadMercurialMagicTable uses a world "Table 5-2: Mercurial Magic" when nothing is configured', async () => {
  const originalRegistry = CONFIG.DCC.mercurialMagicTables
  const originalLegacy = CONFIG.DCC.mercurialMagicTable
  const originalGameTables = game.tables
  clearAllTableCaches()
  CONFIG.DCC.mercurialMagicTables = {}
  CONFIG.DCC.mercurialMagicTable = null
  const worldTable = makeMercurialSourceTable('world-merc', 'Table 5-2: Mercurial Magic')
  game.tables = {
    getName: () => null,
    find: (predicate) => (predicate(worldTable) ? worldTable : null)
  }

  const libTable = await loadMercurialMagicTable('wizard')
  expect(libTable).not.toBeNull()
  expect(mercurialMagicTableCache.has('Table 5-2: Mercurial Magic')).toBe(true)

  CONFIG.DCC.mercurialMagicTables = originalRegistry
  CONFIG.DCC.mercurialMagicTable = originalLegacy
  game.tables = originalGameTables
})

test('loadMercurialMagicTable keys a class-registered resolution separately from the default one', async () => {
  const originalRegistry = CONFIG.DCC.mercurialMagicTables
  const originalLegacy = CONFIG.DCC.mercurialMagicTable
  const originalGamePacks = game.packs
  const originalGameTables = game.tables
  clearAllTableCaches()
  // Elf registered to the same compendium table the world setting holds,
  // plus a world "Table 5-2" that should override wizards but not elves.
  const packTable = makeMercurialSourceTable('pack-merc', 'Umerica Mercurial')
  const worldTable = makeMercurialSourceTable('world-merc', 'Table 5-2: Mercurial Magic')
  CONFIG.DCC.mercurialMagicTables = { elf: 'world.custom-tables.Umerica Mercurial' }
  CONFIG.DCC.mercurialMagicTable = 'world.custom-tables.Umerica Mercurial'
  game.packs = { get: () => ({ index: [{ _id: 'pack-merc', name: 'Umerica Mercurial' }], getDocument: vi.fn().mockResolvedValue(packTable) }) }
  game.tables = {
    getName: (name) => (name === worldTable.name ? worldTable : null),
    find: () => null
  }

  expect((await loadMercurialMagicTable('wizard'))?.id).toBe('world-merc')
  expect((await loadMercurialMagicTable('elf'))?.id).toBe('pack-merc')
  expect(mercurialMagicTableCache.size).toBe(2)

  CONFIG.DCC.mercurialMagicTables = originalRegistry
  CONFIG.DCC.mercurialMagicTable = originalLegacy
  game.packs = originalGamePacks
  game.tables = originalGameTables
})

test('loadMercurialMagicTable caches per resolved tableName — second call skips pack.getDocument', async () => {
  const originalRegistry = CONFIG.DCC.mercurialMagicTables
  const originalGamePacks = game.packs
  clearAllTableCaches()
  const sourceTable = makeMercurialSourceTable('merc-cache', 'Mercurial-Cached')
  const pack = {
    index: [{ _id: 'merc-cache', name: 'Mercurial-Cached' }],
    getDocument: vi.fn().mockResolvedValue(sourceTable)
  }
  CONFIG.DCC.mercurialMagicTables = { wizard: 'some.pack.Mercurial-Cached' }
  game.packs = { get: vi.fn().mockReturnValue(pack) }

  await loadMercurialMagicTable('wizard')
  await loadMercurialMagicTable('wizard')

  expect(pack.getDocument).toHaveBeenCalledTimes(1)
  expect(mercurialMagicTableCache.size).toBe(1)

  CONFIG.DCC.mercurialMagicTables = originalRegistry
  game.packs = originalGamePacks
})

// ---- #923 — the spell's results table renders on the adapter path ----
//
// The adapter's spell-check terminals rendered a bare roll: `buildSpellDefinition`
// hardcodes `results: []` and nothing ever resolved `system.results.table`, so
// `renderSpellCheck` emitted roll + modifier breakdown and no spell effect at
// all. Only the legacy `DCCItem.rollSpellCheck` → `processSpellCheck` path drew
// the row. That was invisible while the character sheet used the legacy path and
// only macros (`macros.mjs:152`) reached the adapter — and it is a hard blocker
// on routing the sheet's cast button through the dispatcher.
//
// These drive `actor.rollSpellCheck` (the adapter entry point) and assert the
// row lands on the card through the same `SpellResult.addChatMessage` renderer
// the legacy path uses, with the same fumble / crit lookup rules.

/** Install a stub `game.dcc.SpellResult` and return the spy + a restore fn. */
function installSpellResultSpy () {
  const addChatMessage = vi.fn().mockResolvedValue(undefined)
  const original = game.dcc.SpellResult
  game.dcc.SpellResult = { addChatMessage }
  return { addChatMessage, restore: () => { game.dcc.SpellResult = original } }
}

/** A world RollTable that records the totals it was asked to look up. */
function makeResultsTable (name = 'Magic Missile') {
  const lookups = []
  return {
    lookups,
    table: {
      id: 'results-table',
      name,
      description: '',
      displayRoll: true,
      getResultsForRoll: (total) => {
        lookups.push(total)
        return [{ text: `row for ${total}`, description: `row for ${total}` }]
      }
    }
  }
}

/**
 * Drive an adapter wizard cast against a world results table, forcing the
 * natural roll so crit / fumble / ordinary outcomes are deterministic.
 *
 * The natural is what the lib classifies on (`natural === die faces` ⇒ crit,
 * `=== 1` ⇒ fumble); `total` is what the row lookup uses. The Roll mock is
 * subclassed rather than patched at the DiceTerm level — the mock has no
 * DiceTerm — and `foundry.dice.terms` is stubbed for the crit branch's
 * level-bump terms, matching `actor-skill-table-action-dice.test.js`.
 */
async function castWithResultsTable ({ natural = 10, total = 10, tableName = 'Magic Missile', level = 3 } = {}) {
  const originalTables = game.tables
  const { lookups, table } = makeResultsTable(tableName)
  game.tables = { contents: [table], getName: () => null, find: () => null }

  const spellResult = installSpellResultSpy()

  const OriginalRoll = globalThis.Roll
  class ForcedRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      this._formula = typeof formula === 'string' ? formula : '1d20'
      this.total = total
      this._total = total
      this.dice = [{ total: natural, results: [natural], options: {}, faces: 20 }]
    }
  }
  ForcedRoll.safeEval = OriginalRoll.safeEval
  ForcedRoll.validate = OriginalRoll.validate
  globalThis.Roll = ForcedRoll

  const savedFoundry = globalThis.foundry
  globalThis.foundry = {
    ...savedFoundry,
    dice: {
      ...(savedFoundry?.dice || {}),
      terms: {
        OperatorTerm: class { constructor (o) { Object.assign(this, o) } },
        NumericTerm: class { constructor (o) { Object.assign(this, o) } }
      }
    }
  }

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.details.level.value = level

  const spellItem = makeWizardSpellItem({ results: { table: tableName, collection: '' } })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  try {
    await actor.rollSpellCheck({ spell: tableName })
  } finally {
    globalThis.Roll = OriginalRoll
    globalThis.foundry = savedFoundry
  }

  const call = spellResult.addChatMessage.mock.calls[0]
  spellResult.restore()
  findSpy.mockRestore()
  game.tables = originalTables
  return { call, lookups, addChatMessage: spellResult.addChatMessage, spellItem, actor }
}

test('#923 adapter renders the spell results table row through SpellResult', async () => {
  rollToMessageMock.mockClear()
  const { call, spellItem } = await castWithResultsTable({ natural: 10 })

  expect(call).toBeDefined()
  const [roll, rollTable, drawn, options] = call
  expect(rollTable.name).toBe('Magic Missile')
  expect(drawn[0].text).toContain('row for')
  expect(options.item).toBe(spellItem)
  expect(roll).toBeDefined()
})

test('#923 a fumble draws row 1 rather than the rolled total', async () => {
  rollToMessageMock.mockClear()
  // A high total with a natural 1: RAW says the fumble row wins.
  const { call, lookups } = await castWithResultsTable({ natural: 1, total: 18 })

  expect(lookups).toEqual([1])
  expect(call[3].fumble).toBe(true)
})

test('#923 a crit adds the caster level to the lookup total and to the rolled formula', async () => {
  rollToMessageMock.mockClear()
  // Natural 20 on a d20 is a crit; the legacy path looks the row up at
  // total + caster level and shows the bump on the card.
  const { call, lookups } = await castWithResultsTable({ natural: 20, total: 24, level: 3 })

  expect(call[3].crit).toBe(true)
  expect(lookups).toEqual([27])
  const roll = call[0]
  expect(roll._total).toBe(27)
  expect(roll._formula).toContain('+ 3')
})

test('#923 a spell with no configured results table renders the no-table verdict card', async () => {
  // BEHAVIOR CHANGE: the legacy `DCCItem.rollSpellCheck` rolled, then warned
  // `DCC.NoSpellResultsTableWarning` and posted nothing at all. Now that the
  // sheet's cast button routes through the dispatcher, a table-less spell gets
  // the same pass/fail/crit/fumble verdict card a naked class-level spell
  // check already got, instead of a warning and no card. `DCCItem.castSpell`
  // still pre-checks the table before spending a charge.
  rollToMessageMock.mockClear()
  uiNotificationsWarnMock.mockClear()
  const spellResult = installSpellResultSpy()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(spellResult.addChatMessage).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)
  expect(uiNotificationsWarnMock).not.toHaveBeenCalled()

  spellResult.restore()
  findSpy.mockRestore()
})

test('#923 a configured table that resolves nowhere falls back to the plain roll', async () => {
  rollToMessageMock.mockClear()
  const originalTables = game.tables
  game.tables = { contents: [], getName: () => null, find: () => null }
  const spellResult = installSpellResultSpy()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({ results: { table: 'Missing Table', collection: '' } })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  // Matches the legacy path: a name that resolves to nothing renders the
  // no-table card rather than throwing or posting nothing.
  expect(spellResult.addChatMessage).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalledTimes(1)

  spellResult.restore()
  findSpy.mockRestore()
  game.tables = originalTables
})

test('#923 loadSpellResultsTable prefers the configured compendium over world tables', async () => {
  const originalPacks = game.packs
  const originalTables = game.tables
  const packTable = { id: 'pack-t', name: 'Magic Missile' }
  game.packs = {
    get: vi.fn().mockReturnValue({
      index: [{ _id: 'pack-t', name: 'Magic Missile' }],
      getDocument: vi.fn().mockResolvedValue(packTable)
    })
  }
  game.tables = { contents: [{ id: 'world-t', name: 'Magic Missile' }] }

  const spellItem = makeWizardSpellItem({
    results: { table: 'Magic Missile', collection: 'dcc-core-book.spells' }
  })
  expect(await loadSpellResultsTable(spellItem)).toBe(packTable)

  game.packs = originalPacks
  game.tables = originalTables
})

test('#923 loadSpellResultsTable falls back to the world when the pack has no match', async () => {
  const originalPacks = game.packs
  const originalTables = game.tables
  const worldTable = { id: 'world-t', name: 'Magic Missile' }
  // A pack that is configured but doesn't carry the entry: the legacy
  // lookup dereferenced `entry._id` unguarded and threw here.
  game.packs = { get: vi.fn().mockReturnValue({ index: [], getDocument: vi.fn() }) }
  game.tables = { contents: [worldTable] }

  const spellItem = makeWizardSpellItem({
    results: { table: 'Magic Missile', collection: 'dcc-core-book.spells' }
  })
  expect(await loadSpellResultsTable(spellItem)).toBe(worldTable)

  game.packs = originalPacks
  game.tables = originalTables
})

test('#923 loadSpellResultsTable returns null when no table is configured', async () => {
  expect(await loadSpellResultsTable(makeWizardSpellItem())).toBeNull()
  expect(await loadSpellResultsTable(null)).toBeNull()
})

test('#923 a spell with a results table shows its mercurial effect once, inside the card', async () => {
  // `SpellResult.addChatMessage` reads `system.mercurialEffect` off the item
  // and renders it inside the spell-result card (legacy parity), so the
  // adapter's separate `renderMercurialEffect` message has to stand down or
  // the player sees the effect twice.
  rollToMessageMock.mockClear()
  const originalTables = game.tables
  const { table } = makeResultsTable('Magic Missile')
  game.tables = { contents: [table], getName: () => null, find: () => null }
  const spellResult = installSpellResultSpy()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({
    results: { table: 'Magic Missile', collection: '' },
    mercurialEffect: {
      value: 42,
      summary: 'Blue aura',
      description: 'The spell is surrounded by a shimmering blue aura.',
      displayInChat: true
    }
  })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(spellResult.addChatMessage).toHaveBeenCalledTimes(1)
  const mercurialMessages = rollToMessageMock.mock.calls.filter(([data]) =>
    data?.flags?.['dcc.RollType'] === 'MercurialMagic'
  )
  expect(mercurialMessages).toHaveLength(0)

  spellResult.restore()
  findSpy.mockRestore()
  game.tables = originalTables
})

test('#923 a spell with no results table still posts its mercurial effect separately', async () => {
  // The no-table card has nowhere to carry the effect, so the standalone
  // message stays — this is the behavior the guard must not break.
  rollToMessageMock.mockClear()
  const spellResult = installSpellResultSpy()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({
    mercurialEffect: {
      value: 42,
      summary: 'Blue aura',
      description: 'The spell is surrounded by a shimmering blue aura.',
      displayInChat: true
    }
  })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(spellResult.addChatMessage).not.toHaveBeenCalled()
  const mercurialMessages = rollToMessageMock.mock.calls.filter(([data]) =>
    data?.flags?.['dcc.RollType'] === 'MercurialMagic'
  )
  expect(mercurialMessages).toHaveLength(1)

  spellResult.restore()
  findSpy.mockRestore()
})

// ---- #923 — side effects the legacy `processSpellCheck` owned ----
//
// Routing the character sheet's cast button onto the dispatcher means the
// adapter has to carry everything the legacy item path did. These two were
// missing and are invisible in a roll-only assertion: the spells tab stops
// showing the last result, and a cleric's disapproval-range roll stops being
// painted red on the card.

test('#923 the cast records its total on the spell item for the spells tab', async () => {
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  spellItem.id = 'spell-1'
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spell: 'Magic Missile' })

  expect(spellItem.update).toHaveBeenCalledWith(
    expect.objectContaining({ 'system.lastResult': expect.any(Number) })
  )

  findSpy.mockRestore()
})

test('#923 the spell-check die carries the disapproval range so the card can highlight it', async () => {
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 4

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const OriginalRoll = globalThis.Roll
  const built = []
  class RecordingRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      built.push(this)
    }
  }
  RecordingRoll.safeEval = OriginalRoll.safeEval
  RecordingRoll.validate = OriginalRoll.validate
  globalThis.Roll = RecordingRoll
  try {
    await actor.rollSpellCheck({ spell: 'Cure Light Wounds' })
  } finally {
    globalThis.Roll = OriginalRoll
  }

  // `chat.js` paints a die total at or below `lowerThreshold` red. Without
  // this the legacy sheet cast's disapproval highlight silently disappears.
  expect(built[0].dice[0].options.dcc).toEqual({ lowerThreshold: 4 })

  findSpy.mockRestore()
})

// ---- #923 — the modifier dialog on generic-castingMode casts ----
//
// The adapter only opened the roll modifier dialog for wizard / cleric
// castingMode. The legacy `DCCItem.rollSpellCheck` opened it for ANY casting
// mode, because it just passed `options.showModifierDialog` to
// `DCCRoll.createRoll`. Generic is what `DCCItem.castSpell` forces for a magic
// item's attached spell, so a meta-clicked wand cast would have silently lost
// its dialog — and with it the spellburn term — once the sheet moved onto the
// dispatcher.

test('#923 a generic-castingMode cast opens the modifier dialog', async () => {
  rollToMessageMock.mockClear()
  promptRollModifierDialog.mockClear()
  promptRollModifierDialog.mockResolvedValue({ actionDie: '1d20', modifierTotal: 0, spellburn: null })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem, showModifierDialog: true })

  expect(promptRollModifierDialog).toHaveBeenCalledTimes(1)
  // Spellburn is offered: the legacy term was gated on `castingMode !== 'cleric'`.
  const promptOptions = promptRollModifierDialog.mock.calls[0][1]
  expect(promptOptions.spellburn).toMatchObject({ level: expect.any(Number) })

  findSpy.mockRestore()
})

test('#923 a generic cast does not tick the check penalty by default', async () => {
  // Legacy: `apply: castingMode === 'wizard'`. An armor check penalty is a
  // wizard-spell concept; a wand does not pay it.
  promptRollModifierDialog.mockClear()
  promptRollModifierDialog.mockResolvedValue({ actionDie: '1d20', modifierTotal: 0, spellburn: null })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'
  // A zero penalty now leaves the term out entirely (#1076), so the flag
  // needs a penalty to be observable.
  actor.system.attributes.ac.checkPenalty = '-4'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem, showModifierDialog: true })

  const terms = promptRollModifierDialog.mock.calls[0][0]
  expect(terms.find(t => t.type === 'CheckPenalty').apply).toBe(false)

  findSpy.mockRestore()
})

test('#923 a cancelled dialog returns false so no charge is spent', async () => {
  // `DCCItem.castSpell` spends a charge per cast attempt and keys off `false`
  // to decline for a cast that never happened (#867).
  promptRollModifierDialog.mockClear()
  promptRollModifierDialog.mockResolvedValue(null)
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const result = await actor.rollSpellCheck({ spellItem, showModifierDialog: true })

  expect(result).toBe(false)
  expect(rollToMessageMock).not.toHaveBeenCalled()

  findSpy.mockRestore()
})

test('#923 a generic cast applies the spellburn committed in the dialog', async () => {
  promptRollModifierDialog.mockClear()
  promptRollModifierDialog.mockResolvedValue({
    actionDie: '1d20',
    modifierTotal: 0,
    spellburn: { str: 2, agl: 0, sta: 0, adjustHP: false }
  })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 14
  actorUpdateMock.mockClear()

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem, showModifierDialog: true })

  // The generic branch passes no lib events, so — like the naked route — it
  // has to apply the burn itself or the dialog's commitment vanishes.
  expect(actorUpdateMock).toHaveBeenCalledWith(
    expect.objectContaining({ 'system.abilities.str.value': 12 })
  )

  findSpy.mockRestore()
})

test('#923 a generic cast folds the dialog modifier into the roll', async () => {
  promptRollModifierDialog.mockClear()
  promptRollModifierDialog.mockResolvedValue({ actionDie: '1d20', modifierTotal: 7, spellburn: null })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const OriginalRoll = globalThis.Roll
  const formulas = []
  class RecordingRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      formulas.push(String(formula))
    }
  }
  RecordingRoll.safeEval = OriginalRoll.safeEval
  RecordingRoll.validate = OriginalRoll.validate
  globalThis.Roll = RecordingRoll
  try {
    await actor.rollSpellCheck({ spellItem, showModifierDialog: true })
  } finally {
    globalThis.Roll = OriginalRoll
  }

  // The player's flat total drives the roll: without this the dialog's
  // modifier was silently dropped on the generic path.
  const flat = formulas[0].split('+').slice(1).reduce((sum, p) => sum + (parseInt(p.trim()) || 0), 0)
  expect(flat).toBe(7)

  findSpy.mockRestore()
})

// ---- #923 — per-spell modifiers on a cast with no dialog ----
//
// The legacy term list carried three things the lib input did not: the armor /
// spell check penalty, the spell's `otherBonus`, and an authored spell-check
// value when the item opts out of inheriting the caster's. They reached the
// adapter only through `_promptSpellCheckDialog`, so a PLAIN click on the
// sheet's cast button — the common case — silently dropped all three once the
// sheet routed through the dispatcher. An armored wizard would stop paying
// their check penalty on every cast.

/** Roll formulas the adapter built, in order. */
function recordFormulas (fn) {
  const OriginalRoll = globalThis.Roll
  const formulas = []
  class RecordingRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      formulas.push(String(formula))
    }
  }
  RecordingRoll.safeEval = OriginalRoll.safeEval
  RecordingRoll.validate = OriginalRoll.validate
  globalThis.Roll = RecordingRoll
  return fn().finally(() => { globalThis.Roll = OriginalRoll }).then(() => formulas)
}

/** Signed flat total of every numeric term after the die. */
function flatTotalOf (formula) {
  const parts = String(formula).match(/[+-]\s*\d+/g) ?? []
  return parts.reduce((sum, p) => sum + parseInt(p.replace(/\s+/g, '')), 0)
}

test('#923 a wizard cast with no dialog still pays the armor check penalty', async () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  actor.system.attributes.ac.checkPenalty = '-4'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const withPenalty = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  actor.system.attributes.ac.checkPenalty = '0'
  const withoutPenalty = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  expect(flatTotalOf(withPenalty[0])).toBe(flatTotalOf(withoutPenalty[0]) - 4)

  findSpy.mockRestore()
})

test('#923 a generic cast does NOT pay the check penalty (legacy parity)', async () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'
  actor.system.attributes.ac.checkPenalty = '-4'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const withPenalty = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  actor.system.attributes.ac.checkPenalty = '0'
  const withoutPenalty = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  expect(flatTotalOf(withPenalty[0])).toBe(flatTotalOf(withoutPenalty[0]))

  findSpy.mockRestore()
})

test("#923 a cast with no dialog includes the spell's own otherBonus", async () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const plainItem = makeWizardSpellItem()
  const bonusItem = makeWizardSpellItem({
    spellCheck: { die: '1d20', value: '+0', penalty: '-0', otherBonus: '+3' }
  })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(plainItem)

  const plain = await recordFormulas(() => actor.rollSpellCheck({ spellItem: plainItem }))
  const bonused = await recordFormulas(() => actor.rollSpellCheck({ spellItem: bonusItem }))

  expect(flatTotalOf(bonused[0])).toBe(flatTotalOf(plain[0]) + 3)

  findSpy.mockRestore()
})

test('#923 an authored spell check replaces the caster\'s own level + ability modifier', async () => {
  // `DCCItem.castSpell` builds exactly this shape for a magic item that casts
  // at its own fixed spell check: `inheritSpellCheck: false` plus an authored
  // `spellCheck.value`. The lib otherwise computes level + ability and ignores
  // the item entirely, so a wand would roll the caster's bonus instead of its
  // own.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'
  actor.system.details.level.value = 5

  const spellItem = makeGenericSpellItem({
    config: { castingMode: 'generic', inheritCheckPenalty: true, inheritSpellCheck: false },
    spellCheck: { die: '1d20', value: '+2', penalty: '-0' }
  })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const formulas = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  // +2 flat — not +5 (level) plus the caster's ability modifier.
  expect(flatTotalOf(formulas[0])).toBe(2)

  findSpy.mockRestore()
})

test('#923 a class spellCheckOverride replaces the lib arithmetic on an item cast', async () => {
  // `system.class.spellCheckOverride` replaces level + ability as the whole
  // spell-check bonus (`derived-stats-mixin.mjs:155` mirrors it onto
  // `class.spellCheck`, which the item inherits). `_castNakedViaAdapter`
  // already honored it; the item-bound terminals did not, so a cleric with an
  // override rolled their raw natural once the sheet routed here — caught by
  // `cleric-disapproval-failure.spec.js` (#874), which expects 4 + 8 = 12.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.details.level.value = 3
  actor.system.class.spellCheckOverride = '+8'

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const formulas = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  expect(flatTotalOf(formulas[0])).toBe(8)

  findSpy.mockRestore()
})

test('#923 the item\'s own authored bonus still wins over a class override', async () => {
  // `inheritSpellCheck: false` means the item keeps its own value regardless
  // of the class — the shape `DCCItem.castSpell` builds for a wand.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'
  actor.system.class.spellCheckOverride = '+8'

  const spellItem = makeGenericSpellItem({
    config: { castingMode: 'generic', inheritCheckPenalty: true, inheritSpellCheck: false },
    spellCheck: { die: '1d20', value: '+2', penalty: '-0' }
  })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const formulas = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  expect(flatTotalOf(formulas[0])).toBe(2)

  findSpy.mockRestore()
})

test('#923 the drawn table row reaches the dcc.afterSpellCheckResult payload', async () => {
  // `processSpellCheck` passed the drawn `TableResult` to listeners as
  // `result`. The adapter terminals had no table, so they always passed null —
  // fine while only macros reached them, a payload regression once the sheet
  // cast routed here. Now that the row is drawn adapter-side it rides along.
  const originalTables = game.tables
  const { table } = makeResultsTable('Magic Missile')
  game.tables = { contents: [table], getName: () => null, find: () => null }
  const spellResult = installSpellResultSpy()
  const callAllSpy = vi.spyOn(Hooks, 'callAll')
  callAllSpy.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({ results: { table: 'Magic Missile', collection: '' } })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem })

  const call = callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')
  expect(call).toBeDefined()
  expect(call[2].result).not.toBeNull()
  expect(call[2].result[0].text).toContain('row for')

  callAllSpy.mockRestore()
  spellResult.restore()
  findSpy.mockRestore()
  game.tables = originalTables
})

test('#923 a cast with no results table still reports a null result to listeners', async () => {
  const callAllSpy = vi.spyOn(Hooks, 'callAll')
  callAllSpy.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem })

  const call = callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')
  expect(call[2].result).toBeNull()

  callAllSpy.mockRestore()
  findSpy.mockRestore()
})

// ---- #923 review: parity gaps against the legacy orchestrator ----

test('#923 disapproval respects automateClericDisapproval when off', () => {
  const actor = { isNPC: false, update: vi.fn(), system: { abilities: {} } }

  gameSettingsGetMock.mockImplementation(() => false)
  createSpellEvents({ actor, spellItem: null }).onDisapprovalIncreased({}, 5)
  expect(actor.update).not.toHaveBeenCalled()

  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateClericDisapproval')
  createSpellEvents({ actor, spellItem: null }).onDisapprovalIncreased({}, 5)
  expect(actor.update).toHaveBeenCalledWith({ 'system.class.disapproval': 5 })

  gameSettingsGetMock.mockReset()
})

test('#923 an @-formula spell check falls back to the lib arithmetic, not zero', async () => {
  // `Roll.safeEval` does NOT substitute `@`-data (that is
  // `replaceFormulaData`), so the old catch did `parseInt('@…') || 0` and
  // returned 0 — which then cancelled the caster's whole level + ability via
  // the net-vs-libAutoTotal subtraction. Exactly #874's failure mode.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'
  actor.system.details.level.value = 5
  actor.system.class.spellCheckOverride = '@details.level.value + 3'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const formulas = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  // Resolved to 5 + 3 = 8. The bug returned 0, which subtracted the caster's
  // level + ability right back out of the roll.
  expect(flatTotalOf(formulas[0])).toBe(8)

  findSpy.mockRestore()
})

test('#923 a concatenated bonus string evaluates instead of truncating at the first term', async () => {
  // `system.class.spellCheck` is built by string concatenation
  // (`derived-stats-mixin.mjs`), so '+1+2+1' is a real shape. `parseInt` on it
  // yields 1; the legacy path handed the whole string to DCCRoll to evaluate.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeGenericSpellItem({
    config: { castingMode: 'generic', inheritCheckPenalty: true, inheritSpellCheck: false },
    spellCheck: { die: '1d20', value: '+1+2+1', penalty: '-0' }
  })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const formulas = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  expect(flatTotalOf(formulas[0])).toBe(4)

  findSpy.mockRestore()
})

test('#923 class spellCheckOtherMod reaches a no-dialog item cast', async () => {
  // Folded into `system.class.spellCheck` by `derived-stats-mixin.mjs` and so
  // carried by the dialog's Compound term — but the lib contributes only
  // level + ability, so a no-dialog cast dropped it. `_castNakedViaAdapter`
  // already handled it; the item terminals did not.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const without = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))
  actor.system.class.spellCheckOtherMod = '+2'
  const with2 = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))

  expect(flatTotalOf(with2[0])).toBe(flatTotalOf(without[0]) + 2)

  findSpy.mockRestore()
})

test('#923 a generic cast that burns gets the spellburn bonus it paid for', async () => {
  // `syntheticGenericProfile` has `canSpellburn: false`, and the lib gates the
  // burn modifier on that flag (`cast.js:50`) — so once the dialog was offered
  // for generic casts, a wand caster paid Str/Agl/Sta (and the #921 HP hit)
  // for no change to the roll at all. The legacy term list put the burn
  // straight into the formula.
  promptRollModifierDialog.mockClear()
  promptRollModifierDialog.mockResolvedValue({ actionDie: '1d20', modifierTotal: 0, spellburn: null })

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'
  actor.system.abilities.str.value = 14

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const plain = await recordFormulas(() => actor.rollSpellCheck({ spellItem }))
  const burned = await recordFormulas(() => actor.rollSpellCheck({
    spellItem, spellburn: { str: 3, agl: 0, sta: 0 }
  }))

  expect(flatTotalOf(burned[0])).toBe(flatTotalOf(plain[0]) + 3)

  findSpy.mockRestore()
})

test('#923 a generic cast reports suppressPatronTaint on the result hook', async () => {
  // `DCCItem.castSpell` sets `suppressPatronTaint: true` for every magic-item
  // cast; the generic terminal omitted it from the payload, so listeners saw
  // false. The documented MCC use case keys off exactly this field.
  const callAllSpy = vi.spyOn(Hooks, 'callAll')
  callAllSpy.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeGenericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem, suppressPatronTaint: true })

  const call = callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')
  expect(call[2].suppressPatronTaint).toBe(true)

  callAllSpy.mockRestore()
  findSpy.mockRestore()
})

test('#923 the disapproval table draw respects automateClericDisapproval', async () => {
  // Legacy `processSpellCheck` gated `actor.rollDisapproval` on the setting
  // alongside the range bump. The adapter posted the draw unconditionally, so
  // a world with the setting off started seeing
  // disapproval cards on every low cleric roll once the sheet routed here.
  const cast = async (automate) => {
    gameSettingsGetMock.mockImplementation((module, key) => {
      if (module !== 'dcc') return false
      if (key === 'automateClericDisapproval') return automate
      if (key === 'disapprovalPacks') return 'dcc-core-book.dcc-disapproval'
      return false
    })
    const originalTables = game.tables
    const disapprovalTable = {
      id: 'dis',
      name: 'P923 Disapproval',
      results: [{ range: [1, 4], description: 'Smitten' }]
    }
    // `resolveDisapprovalTable` falls back to `game.tables.find`, and caches
    // the resolved lib table per name — clear it so each half resolves fresh.
    clearAllTableCaches()
    game.tables = {
      contents: [disapprovalTable],
      getName: () => null,
      find: (predicate) => ([disapprovalTable].find(predicate) ?? null)
    }

    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.system.class.patron = ''
    actor.system.class.className = 'Cleric'
    actor.system.details.sheetClass = 'Cleric'
    actor.system.class.disapproval = 20 // any natural lands in range
    actor.system.class.disapprovalTable = 'P923 Disapproval'

    const spellItem = makeClericSpellItem()
    const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
    rollToMessageMock.mockClear()

    await actor.rollSpellCheck({ spellItem })

    const disapprovalCards = rollToMessageMock.mock.calls.filter(([data]) =>
      data?.flags?.['dcc.isDisapproval'] === true
    ).length

    findSpy.mockRestore()
    game.tables = originalTables
    gameSettingsGetMock.mockReset()
    return disapprovalCards
  }

  expect(await cast(false)).toBe(0)
  expect(await cast(true)).toBeGreaterThan(0)
})

test('#961 a cleric cast rolls disapproval through actor.rollDisapproval with the natural', async () => {
  // Every disapproval caller shares the lib-backed `rollDisapproval`; the
  // spell path used to roll its own 1d4 inside the lib cast instead.
  const cast = async (disapproval) => {
    gameSettingsGetMock.mockImplementation((module, key) => {
      if (module !== 'dcc') return false
      if (key === 'automateClericDisapproval') return true
      if (key === 'disapprovalPacks') return 'dcc-core-book.dcc-disapproval'
      return false
    })
    const originalTables = game.tables
    const disapprovalTable = {
      id: 'dis',
      name: 'P961 Disapproval',
      results: [{ range: [1, 4], description: 'Smitten' }]
    }
    clearAllTableCaches()
    game.tables = {
      contents: [disapprovalTable],
      getName: () => null,
      find: (predicate) => ([disapprovalTable].find(predicate) ?? null)
    }

    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.system.class.patron = ''
    actor.system.class.className = 'Cleric'
    actor.system.details.sheetClass = 'Cleric'
    actor.system.class.disapproval = disapproval
    actor.system.class.disapprovalTable = 'P961 Disapproval'

    const spellItem = makeClericSpellItem()
    const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
    const rollDisapprovalSpy = vi.spyOn(actor, 'rollDisapproval').mockResolvedValue(null)
    libCalcSpellCheckMock.mockClear()

    await actor.rollSpellCheck({ spellItem })

    // The table is never handed to the lib cast, so the lib can't roll a
    // second disapproval of its own.
    expect(libCalcSpellCheckMock).toHaveBeenCalled()
    for (const [, input] of libCalcSpellCheckMock.mock.calls) expect(input.disapprovalTable).toBeUndefined()
    const calls = rollDisapprovalSpy.mock.calls
    findSpy.mockRestore()
    game.tables = originalTables
    gameSettingsGetMock.mockReset()
    return calls
  }

  // The mocked spell-check roll is a natural 10.
  // The cast records the pre-cast range it was checked against.
  expect(await cast(10)).toEqual([[10, { disapprovalRange: 10 }]])
  expect(await cast(9)).toEqual([])
})

// ---- #923 audit: legacy failure automation ----
//
// DCC RAW is a THRESHOLD rule: a check under 10 + level*2 fails, and a failed
// cast costs a wizard the spell / a cleric a point of disapproval. The lib
// classifies tiers from its DEFAULT ladder because the adapter deliberately
// never sets `input.resultTable`, so `result.spellLost` only fires on a forced
// total of 1 — i.e. a natural 1. Driving the automation off the lib tier meant
// a wizard failing at 9 kept the spell and a cleric failing at 9 gained no
// disapproval at all.

/** Cast a wizard spell at a chosen total with spell-loss automation on. */
async function castWizardAtTotal (total, { automate = true, level = 1, natural = 10, onHook = null } = {}) {
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateWizardSpellLoss' && automate)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'
  const loseSpellSpy = vi.spyOn(actor, 'loseSpell').mockResolvedValue(undefined)

  const spellItem = makeWizardSpellItem({ level })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)
  const callAllSpy = vi.spyOn(Hooks, 'callAll')

  const OriginalRoll = globalThis.Roll
  class FixedRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      this.total = total
      this._total = total
      this._formula = String(formula)
      this.dice = [{ total: natural, results: [natural], options: {}, faces: 20 }]
    }
  }
  FixedRoll.safeEval = OriginalRoll.safeEval
  FixedRoll.replaceFormulaData = OriginalRoll.replaceFormulaData
  FixedRoll.validate = OriginalRoll.validate
  globalThis.Roll = FixedRoll
  try {
    await actor.rollSpellCheck({ spellItem })
  } finally {
    globalThis.Roll = OriginalRoll
    gameSettingsGetMock.mockReset()
  }

  findSpy.mockRestore()
  if (onHook) {
    onHook(callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')?.[2])
  }
  callAllSpy.mockRestore()
  return loseSpellSpy
}

test('#923 a wizard who fails the threshold loses the spell, not just on a natural 1', async () => {
  // A level-1 spell needs 12. Rolling 9 is a plain failure — legacy lost the
  // spell here; the lib tier ladder called it 'failure', not 'lost'.
  const lost = await castWizardAtTotal(9)
  expect(lost).toHaveBeenCalledTimes(1)
})

test('#923 a wizard who makes the threshold keeps the spell', async () => {
  const lost = await castWizardAtTotal(14)
  expect(lost).not.toHaveBeenCalled()
})

test('#979 a level-3 spell totalling 14 fails: the spell is lost and the hook reports failure', async () => {
  // Level 3 needs 16 (10 + 2 × 3). The hook used to read `success` from the
  // lib's level-blind tier ladder (≥ 12 = success) and disagree.
  let payload
  const lost = await castWizardAtTotal(14, { level: 3, onHook: (p) => { payload = p } })
  expect(lost).toHaveBeenCalledTimes(1)
  expect(payload.success).toBe(false)
})

test('#979 a level-3 spell totalling 16 succeeds: the spell is kept and the hook reports success', async () => {
  let payload
  const lost = await castWizardAtTotal(16, { level: 3, onHook: (p) => { payload = p } })
  expect(lost).not.toHaveBeenCalled()
  expect(payload.success).toBe(true)
})

test('#979 a natural 1 fails even when the total clears the threshold', async () => {
  // A fumble is a failure whatever the modifiers: natural 1 + 24 = 25 on a
  // level-1 spell still loses it, and the hook must not report success.
  let payload
  const lost = await castWizardAtTotal(25, { natural: 1, onHook: (p) => { payload = p } })
  expect(lost).toHaveBeenCalledTimes(1)
  expect(payload.fumble).toBe(true)
  expect(payload.success).toBe(false)
})

test('#979 a level-0 spell uses the level-1 threshold (11 fails)', async () => {
  const lost = await castWizardAtTotal(11, { level: 0 })
  expect(lost).toHaveBeenCalledTimes(1)
})

test('#923 spell loss on a failed threshold still respects the automation setting', async () => {
  const lost = await castWizardAtTotal(9, { automate: false })
  expect(lost).not.toHaveBeenCalled()
})

test('#923 a cleric who fails the threshold gains a point of disapproval', async () => {
  // Legacy applied +1 disapproval for ANY failed cleric check. The adapter
  // only bumped via the lib event, which fires on an in-range natural.
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateClericDisapproval')

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 1
  const applySpy = vi.spyOn(actor, 'applyDisapproval').mockResolvedValue(undefined)

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const OriginalRoll = globalThis.Roll
  class FixedRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      this.total = 9
      this._total = 9
      this._formula = String(formula)
      // Natural 10 — outside the disapproval range, so the lib bumps nothing.
      this.dice = [{ total: 10, results: [10], options: {}, faces: 20 }]
    }
  }
  FixedRoll.safeEval = OriginalRoll.safeEval
  FixedRoll.replaceFormulaData = OriginalRoll.replaceFormulaData
  FixedRoll.validate = OriginalRoll.validate
  globalThis.Roll = FixedRoll
  try {
    await actor.rollSpellCheck({ spellItem })
  } finally {
    globalThis.Roll = OriginalRoll
    gameSettingsGetMock.mockReset()
  }

  expect(applySpy).toHaveBeenCalledTimes(1)
  findSpy.mockRestore()
})

test('#1001 a class registered with disapprovalIncreasesOnFailure: false gains no disapproval on a failed cast', async () => {
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateClericDisapproval')
  CONFIG.DCC.classTraits = { cleric: { idolMagic: true, disapprovalIncreasesOnFailure: false } }

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 1
  const applySpy = vi.spyOn(actor, 'applyDisapproval').mockResolvedValue(undefined)

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const OriginalRoll = globalThis.Roll
  class FixedRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      this.total = 9
      this._total = 9
      this._formula = String(formula)
      this.dice = [{ total: 10, results: [10], options: {}, faces: 20 }]
    }
  }
  FixedRoll.safeEval = OriginalRoll.safeEval
  FixedRoll.replaceFormulaData = OriginalRoll.replaceFormulaData
  FixedRoll.validate = OriginalRoll.validate
  globalThis.Roll = FixedRoll
  try {
    await actor.rollSpellCheck({ spellItem })
  } finally {
    globalThis.Roll = OriginalRoll
    gameSettingsGetMock.mockReset()
    delete CONFIG.DCC.classTraits
  }

  expect(applySpy).not.toHaveBeenCalled()
  findSpy.mockRestore()
})

test('#979 a level-3 cleric spell totalling 14 gains disapproval and reports failure', async () => {
  // Legacy applied +1 disapproval for ANY failed cleric check. The adapter
  // only bumped via the lib event, which fires on an in-range natural.
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateClericDisapproval')

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 1
  const applySpy = vi.spyOn(actor, 'applyDisapproval').mockResolvedValue(undefined)

  const spellItem = makeClericSpellItem({ level: 3 })
  const callAllSpy = vi.spyOn(Hooks, 'callAll')
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  const OriginalRoll = globalThis.Roll
  class FixedRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      this.total = 14
      this._total = 14
      this._formula = String(formula)
      // Natural 10 — outside the disapproval range, so the lib bumps nothing.
      this.dice = [{ total: 10, results: [10], options: {}, faces: 20 }]
    }
  }
  FixedRoll.safeEval = OriginalRoll.safeEval
  FixedRoll.replaceFormulaData = OriginalRoll.replaceFormulaData
  FixedRoll.validate = OriginalRoll.validate
  globalThis.Roll = FixedRoll
  try {
    await actor.rollSpellCheck({ spellItem })
  } finally {
    globalThis.Roll = OriginalRoll
    gameSettingsGetMock.mockReset()
  }

  expect(applySpy).toHaveBeenCalledTimes(1)
  const payload = callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')?.[2]
  expect(payload.success).toBe(false)
  callAllSpy.mockRestore()
  findSpy.mockRestore()
})

test('#923 a table-less item cast still shows a pass/fail verdict', async () => {
  // `buildNakedSpellResultHtml` was gated on `!spellItem`, so a spell with no
  // results table produced a card with the roll and a modifier breakdown and
  // NO success/failure text at all — worse than the warning it replaced.
  rollToMessageMock.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem })

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.spellResult']).toBeTruthy()
  expect(messageData.content).toContain(messageData.flags['dcc.spellResult'])

  findSpy.mockRestore()
})

test('#923 a manually-flagged lost spell still casts when automation is off', async () => {
  // The sheets expose a manual Lost checkbox. `buildSpellbookEntry` marked the
  // lib entry lost unconditionally, so the lib refused the cast with a RAW
  // ENGLISH string ('Spell "X" is lost for the day') — an untranslated message
  // reaching users, and a cast legacy allowed with automation off.
  rollToMessageMock.mockClear()
  uiNotificationsWarnMock.mockClear()
  gameSettingsGetMock.mockImplementation(() => false)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Wizard'
  actor.system.details.sheetClass = 'Wizard'

  const spellItem = makeWizardSpellItem({ lost: true })
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  await actor.rollSpellCheck({ spellItem })

  expect(uiNotificationsWarnMock).not.toHaveBeenCalled()
  expect(rollToMessageMock).toHaveBeenCalled()

  gameSettingsGetMock.mockReset()
  findSpy.mockRestore()
})

test('#923 an in-range cleric natural bumps disapproval exactly once', async () => {
  // The lib raises the range itself through `onDisapprovalIncreased` when the
  // natural is in range. Legacy applied exactly ONE point per failed cast, so
  // adding `applyDisapproval` unconditionally on top would double it.
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'automateClericDisapproval')

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.patron = ''
  actor.system.class.className = 'Cleric'
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 1
  const applySpy = vi.spyOn(actor, 'applyDisapproval').mockResolvedValue(undefined)
  actorUpdateMock.mockClear()

  const spellItem = makeClericSpellItem()
  const findSpy = vi.spyOn(actor.items, 'find').mockReturnValue(spellItem)

  // Natural 1 — inside any disapproval range, and what the lib's
  // `calculateDisapprovalIncrease` keys off. (forceFumble can't be used here:
  // the Roll mock has no `terms[0].results` for it to mutate.)
  const OriginalRoll = globalThis.Roll
  class FumbleRoll extends OriginalRoll {
    constructor (formula, data) {
      super(formula, data)
      this.total = 1
      this._total = 1
      this._formula = String(formula)
      this.dice = [{ total: 1, results: [1], options: {}, faces: 20 }]
    }
  }
  FumbleRoll.safeEval = OriginalRoll.safeEval
  FumbleRoll.replaceFormulaData = OriginalRoll.replaceFormulaData
  FumbleRoll.validate = OriginalRoll.validate
  globalThis.Roll = FumbleRoll
  try {
    await actor.rollSpellCheck({ spellItem })
  } finally {
    globalThis.Roll = OriginalRoll
  }

  // The lib's event owns the bump for this cast; the threshold rule must not
  // add a second one.
  expect(applySpy).not.toHaveBeenCalled()
  const rangeWrites = actorUpdateMock.mock.calls.filter(([data]) =>
    data && 'system.class.disapproval' in data
  )
  expect(rangeWrites).toHaveLength(1)

  gameSettingsGetMock.mockReset()
  findSpy.mockRestore()
})

// ── Several action dice on a spell (2d12) ───────────────────────────
// A half-dice mercurial effect has the caster set 2d12 on the spell; the
// adapter dropped the count and rolled 1d12.
function makeNPCCaster () {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.type = 'NPC'
  actor.isNPC = true
  actor.isPC = false
  actor.system.class.patron = ''
  actor.system.class.className = ''
  actor.system.details.sheetClass = ''
  return actor
}

test.each(['wizard', 'cleric', 'generic'])('a %s spell set to 2d12 rolls both dice', async (castingMode) => {
  const actor = makeNPCCaster()
  const spellItem = makeWizardSpellItem()
  spellItem.system.config = { castingMode, inheritActionDie: false }
  spellItem.system.spellCheck = { die: '2d12', value: '6' }
  const { rolledFormulas, restore } = captureRollFormulas()

  try {
    await actor.rollSpellCheck({ spellItem })
  } finally {
    restore()
  }

  expect(rolledFormulas[0]).toMatch(/^2d12\+/)
})

test('2d12 picked in the modifier dialog rolls both dice', async () => {
  promptRollModifierDialog.mockReset()
  promptRollModifierDialog.mockResolvedValue({ actionDie: '2d12', modifierTotal: 6 })
  const actor = makeNPCCaster()
  const { rolledFormulas, restore } = captureRollFormulas()

  try {
    await actor.rollSpellCheck({ spellItem: makeWizardSpellItem(), showModifierDialog: true })
  } finally {
    restore()
  }

  expect(rolledFormulas[0]).toMatch(/^2d12\+/)
})

test('a stat block 2d20 is two actions, so a naked check rolls and offers 1d20', async () => {
  promptRollModifierDialog.mockReset()
  promptRollModifierDialog.mockImplementation(async (terms) => ({ actionDie: terms[0].formula, modifierTotal: 0 }))
  const actor = makeNPCCaster()
  actor.system.attributes.actionDice = { value: '2d20' }
  const { rolledFormulas, restore } = captureRollFormulas()

  try {
    await actor.rollSpellCheck()
    await actor.rollSpellCheck({ showModifierDialog: true })
  } finally {
    restore()
  }

  expect(promptRollModifierDialog.mock.calls[0][0][0].formula).toBe('1d20')
  expect(rolledFormulas.filter(formula => formula.includes('d20'))).toHaveLength(2)
  expect(rolledFormulas.every(formula => !formula.startsWith('2d20'))).toBe(true)
})

test('spellActionDice keeps the count of plain dice only', () => {
  expect(spellActionDice('2d12')).toEqual({ actionDie: 'd12', actionDieCount: 2 })
  expect(spellActionDice('1d20+1d4')).toEqual({ actionDie: 'd20', actionDieCount: 1 })
  expect(spellActionDice('2d20kh')).toEqual({ actionDie: 'd20', actionDieCount: 1 })
  expect(spellActionDice('')).toEqual({ actionDie: 'd20', actionDieCount: 1 })
})
