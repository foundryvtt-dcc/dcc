/* global gameSettingsGetMock, game */
/**
 * Adapter round-trip test — Phase 3 session 16 (D2 crit + fumble
 * retirement).
 *
 * Single-path coverage:
 *   DCCActor._rollCritical →
 *     (automate on) builds a real crit roll + surfaces libCritResult
 *     (automate off) returns inline-roll template, no libCritResult
 *   DCCActor._rollFumble → mirror of the crit route
 *
 * D2 (Phase 3 session 16) retired `_rollCriticalLegacy` and
 * `_rollFumbleLegacy` — the `!automate` branch folded directly into
 * the adapter body (no lib call when no roll evaluated).
 *
 * Adapter-path validation points:
 *   - `DCCRoll.createRoll` is invoked for chat rendering when automate
 *     is on.
 *   - `libCritResult` / `libFumbleResult` is populated from the lib's
 *     `rollCritical` / `rollFumble` so `rollWeaponAttack` can surface
 *     them as `dcc.libCritResult` / `dcc.libFumbleResult` chat flags.
 *   - With `automate` off, neither lib result nor Foundry Roll is
 *     produced — caller falls back to inline-roll-template chat.
 *
 * Note on the mock: the shared `__mocks__/dcc-roll.js` `createRoll` is
 * SYNC (matching production, module/dcc-roll.js:17). Tests that need a
 * specific stub Roll use the shared `withSyncCreateRoll` helper exported
 * from that mock; the per-file copy that used to live here was retired
 * once the shared mock stopped declaring `createRoll` as `static async`.
 */

import { expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import { withSyncCreateRoll } from '../__mocks__/dcc-roll.js'
import DCCActor from '../actor.js'
import { buildCriticalInput, buildFumbleInput } from '../adapter/crit-fumble-input.mjs'
import { getCritTableResult, findRollTableByName, getNPCFumbleTableResult } from '../utilities.js'
import { logDispatch } from '../adapter/debug.mjs'

vi.mock('../actor-level-change.js')
vi.mock('../integrations.mjs', () => ({ qolHandlingCombat: vi.fn(() => false) }))

vi.mock('../adapter/debug.mjs', () => ({
  logDispatch: vi.fn(),
  warnIfDivergent: vi.fn()
}))

vi.mock('../utilities.js', async () => {
  const actual = await vi.importActual('../utilities.js')
  return {
    ...actual,
    getCritTableLink: vi.fn(async (name, display) => `<a>${display || name}</a>`),
    getCritTableResult: vi.fn(async () => ({ description: 'Double damage and knockdown.' })),
    getFumbleTableResult: vi.fn(async () => ({ description: 'You drop your weapon.', parent: { link: 'Fumble Table 4-2' } })),
    getNPCFumbleTableResult: vi.fn(async () => ({ description: 'You trip and fall.', parent: { link: 'Fumble Table 4-2' } })),
    findRollTableByName: vi.fn(async () => null)
  }
})

function withAutomate (enabled) {
  const original = gameSettingsGetMock.getMockImplementation()
  gameSettingsGetMock.mockImplementation((module, key) => {
    if (module === 'dcc' && key === 'automateDamageFumblesCrits') return enabled
    if (module === 'dcc' && key === 'strictCriticalHits') return true
    if (module === 'dcc' && key === 'checkWeaponEquipment') return false
    return original ? original(module, key) : undefined
  })
  return () => gameSettingsGetMock.mockImplementation(original)
}

function makeStubRoll ({ total = 7, natural = 7 } = {}) {
  return {
    total,
    _total: total,
    dice: [{ total: natural, options: {} }],
    terms: [],
    options: { dcc: {} },
    evaluate: async () => {},
    toAnchor: () => ({ outerHTML: '<a>roll</a>' })
  }
}

function assertDispatched (rollType, path) {
  return logDispatch.mock.calls.some(args =>
    args[0] === rollType && args[1] === path
  )
}

// ============================================================================
// Input-builder unit tests
// ============================================================================

test('buildCriticalInput normalizes Foundry-style die and records luck + table', () => {
  expect(buildCriticalInput({
    critDie: '1d10',
    luckModifier: 2,
    critTableName: 'III'
  })).toEqual({
    critTable: 'III',
    critDie: 'd10',
    luckModifier: 2
  })
})

test('buildCriticalInput omits defenderLuckModifier unless a non-zero value is given', () => {
  // ordinary crit (PC attacker, or no targeted-PC Luck) — field absent
  expect(buildCriticalInput({ critDie: '1d10', luckModifier: 0, critTableName: 'I', defenderLuckModifier: 0 }))
    .not.toHaveProperty('defenderLuckModifier')
  // monster crit vs a +2-Luck PC — field carried through to the lib
  expect(buildCriticalInput({ critDie: '1d10', luckModifier: 0, critTableName: 'I', defenderLuckModifier: 2 }))
    .toMatchObject({ defenderLuckModifier: 2 })
})

test('buildCriticalInput falls back to crit table I when name is empty', () => {
  expect(buildCriticalInput({
    critDie: 'd14',
    luckModifier: 0,
    critTableName: ''
  })).toEqual({
    critTable: 'I',
    critDie: 'd14',
    luckModifier: 0
  })
})

test('buildFumbleInput passes the exact die through as fumbleDieOverride', () => {
  expect(buildFumbleInput({
    fumbleDie: '1d8',
    luckModifier: 1
  })).toEqual({
    armorType: 'unarmored',
    luckModifier: 1,
    fumbleDieOverride: 'd8'
  })
})

// ============================================================================
// D2 retirement guard — _canRoute / legacy / adapter-alias are gone
// ============================================================================

test('D2 retirement: crit + fumble gate/legacy/adapter-alias methods are absent from the prototype', () => {
  const proto = DCCActor.prototype
  expect(typeof proto._canRouteCritViaAdapter, '_canRouteCritViaAdapter retired in D2').toBe('undefined')
  expect(typeof proto._rollCriticalLegacy, '_rollCriticalLegacy retired in D2').toBe('undefined')
  expect(typeof proto._rollCriticalViaAdapter, '_rollCriticalViaAdapter folded into _rollCritical').toBe('undefined')
  expect(typeof proto._canRouteFumbleViaAdapter, '_canRouteFumbleViaAdapter retired in D2').toBe('undefined')
  expect(typeof proto._rollFumbleLegacy, '_rollFumbleLegacy retired in D2').toBe('undefined')
  expect(typeof proto._rollFumbleViaAdapter, '_rollFumbleViaAdapter folded into _rollFumble').toBe('undefined')
  expect(typeof proto._rollCritical, '_rollCritical remains the single path').toBe('function')
  expect(typeof proto._rollFumble, '_rollFumble remains the single path').toBe('function')
})

test('gate-style cleanup: the vestigial attackRollResult param was dropped from crit + fumble', () => {
  const proto = DCCActor.prototype
  // `attackRollResult` was unused since the D2 retirement; dropping it
  // leaves `(weapon, ctx)`. Function.length counts params before the
  // first default, so a 2-arity signature proves the middle param is gone.
  expect(proto._rollCritical.length, '_rollCritical is (weapon, ctx)').toBe(2)
  expect(proto._rollFumble.length, '_rollFumble is (weapon, ctx)').toBe(2)
})

// ============================================================================
// Crit dispatcher tests
// ============================================================================

test('adapter path logs rollCritical dispatch + returns libCritResult', async () => {
  logDispatch.mockClear()
  const restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 9, natural: 7 }))
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.attributes = { critical: { die: '1d10', table: 'III' } }
  actor.system.abilities = { lck: { mod: '+2' } }
  const weapon = { name: 'longsword' }

  let result
  try {
    result = await actor._rollCritical(weapon, {
      automate: true,
      luckMod: '+2',
      critTableName: 'III'
    })
  } finally {
    restore()
    restoreRoll()
  }

  expect(assertDispatched('rollCritical', 'adapter')).toBe(true)
  expect(result.critRoll).toBeDefined()
  expect(result.critRollFormula).toBe('1d10+2')
  expect(result.critRollTotal).toBe(9)
  expect(result.libCritResult).toBeDefined()
  expect(result.libCritResult.natural).toBe(7)
  expect(result.libCritResult.total).toBe(9) // natural 7 + luck 2
  expect(result.libCritResult.critTable).toBe('III')
})

test('automated crit with no available table surfaces a look-it-up hint instead of failing silently', async () => {
  // Core-book module disabled: the table lookup resolves to nothing.
  // The roll still happens (total is shown), and instead of an empty
  // crit-result block we hand back a prompt to look it up by hand.
  logDispatch.mockClear()
  getCritTableResult.mockResolvedValueOnce(undefined)
  const restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 9, natural: 7 }))
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.attributes = { critical: { die: '1d10', table: 'III' } }
  actor.system.abilities = { lck: { mod: '+2' } }

  let result
  try {
    result = await actor._rollCritical({ name: 'longsword' }, {
      automate: true,
      luckMod: '+2',
      critTableName: 'III'
    })
  } finally {
    restore()
    restoreRoll()
  }

  // The roll still resolves and the total is preserved …
  expect(result.critRoll).toBeDefined()
  expect(result.critRollTotal).toBe(9)
  // … but with no table available, the navigable result is empty and a
  // look-it-up hint naming the crit table is surfaced instead.
  expect(result.critResult).toBe('')
  expect(result.critTableLookupHint).toBeTruthy()
  expect(result.critTableLookupHint).toContain('III')
})

test('crit path returns inline-roll template (no lib result, no Roll) when automate is off', async () => {
  logDispatch.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.attributes = { critical: { die: '1d10', table: 'III' } }
  actor.system.abilities = { lck: { mod: '+0' } }

  const result = await actor._rollCritical({ name: 'sword' }, {
    automate: false,
    luckMod: '+0',
    critTableName: 'III'
  })

  expect(assertDispatched('rollCritical', 'adapter')).toBe(true)
  expect(result.critRoll).toBeUndefined()
  expect(result.critRollTotal).toBeNull()
  expect(result.libCritResult).toBeUndefined()
  expect(result.critInlineRoll).toContain('[[/r 1d10+0')
  expect(result.critRollFormula).toBe('1d10+0')
})

// ============================================================================
// Fumble dispatcher tests
// ============================================================================

test('adapter path logs rollFumble dispatch + returns libFumbleResult', async () => {
  logDispatch.mockClear()
  const restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 2, natural: 3 }))
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.isPC = true
  actor.isNPC = false
  actor.system.attributes = {
    critical: { die: '1d10', table: 'III' },
    fumble: { die: '1d8' }
  }
  actor.system.abilities = { lck: { mod: '+1' } }
  const weapon = { name: 'longsword' }

  let result
  try {
    result = await actor._rollFumble(weapon, {
      automate: true,
      luckMod: '+1',
      inverseLuckMod: '-1',
      useNPCFumbles: true,
      fumbleTableName: 'Table 4-2: Fumbles',
      originalFumbleTableName: 'Table 4-2: Fumbles'
    })
  } finally {
    restore()
    restoreRoll()
  }

  expect(assertDispatched('rollFumble', 'adapter')).toBe(true)
  expect(result.fumbleRoll).toBeDefined()
  expect(result.fumbleRollFormula).toBe('1d8-1')
  expect(result.libFumbleResult).toBeDefined()
  expect(result.libFumbleResult.natural).toBe(3)
  expect(result.libFumbleResult.total).toBe(2) // natural 3 - luck 1
  expect(result.libFumbleResult.fumbleDie).toBe('d8')
})

test('fumble path returns inline-roll template (no lib result, no Roll) when automate is off', async () => {
  logDispatch.mockClear()

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.isPC = true
  actor.isNPC = false
  actor.system.attributes = {
    critical: { die: '1d10', table: 'III' },
    fumble: { die: '1d8' }
  }
  actor.system.abilities = { lck: { mod: '+0' } }

  const result = await actor._rollFumble({ name: 'sword' }, {
    automate: false,
    luckMod: '+0',
    inverseLuckMod: '+0',
    useNPCFumbles: true,
    fumbleTableName: 'Table 4-2: Fumbles',
    originalFumbleTableName: 'Table 4-2: Fumbles'
  })

  expect(assertDispatched('rollFumble', 'adapter')).toBe(true)
  expect(result.fumbleRoll).toBeUndefined()
  expect(result.fumbleRollTotal).toBeNull()
  expect(result.libFumbleResult).toBeUndefined()
  expect(result.isNPCFumble).toBe(false)
  expect(result.fumbleInlineRoll).toContain('[[/r 1d8+0 # Fumble')
  expect(result.fumbleRollFormula).toBe('1d8+0')
})

test('adapter fumble path swaps to NPC fumble die when actor is NPC + useNPCFumbles', async () => {
  logDispatch.mockClear()
  const restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 5, natural: 5 }))
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.isPC = false
  actor.isNPC = true
  actor.system.attributes = {
    critical: { die: '1d10', table: 'III' },
    fumble: { die: '1d4' } // would normally be used, but NPC + useNPCFumbles forces 1d10
  }
  actor.system.abilities = { lck: { mod: '+0' } }

  let result
  try {
    result = await actor._rollFumble({ name: 'claws' }, {
      automate: true,
      luckMod: '+0',
      inverseLuckMod: '+0',
      useNPCFumbles: true,
      fumbleTableName: 'Fumble Table Claws',
      originalFumbleTableName: 'Fumble Table Claws'
    })
  } finally {
    restore()
    restoreRoll()
  }

  expect(result.fumbleRollFormula).toBe('1d10')
  expect(result.isNPCFumble).toBe(true)
  expect(result.libFumbleResult.fumbleDie).toBe('d10')
})

test('weapon fumble table override draws from that table and keeps the fumble die; an unknown name is ignored (#1110)', async () => {
  const overrideTable = {
    getResultsForRoll: vi.fn(() => [{ description: 'Your gun jams.', parent: { link: 'Firearm Fumbles' } }])
  }
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.isPC = false
  actor.isNPC = true
  actor.system.attributes = { critical: { die: '1d10', table: 'III' }, fumble: { die: '1d4' } }
  actor.system.abilities = { lck: { mod: '+0' } }
  const ctx = {
    automate: true,
    luckMod: '+0',
    inverseLuckMod: '+0',
    useNPCFumbles: true,
    fumbleTableName: 'Fumble Table H',
    originalFumbleTableName: 'Fumble Table H',
    fumbleTableOverride: 'Firearm Fumbles'
  }
  const restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 6, natural: 6 }))
  const restore = withAutomate(true)
  const shortTable = { link: '<a>Firearm Fumbles</a>', getResultsForRoll: vi.fn(() => []) }
  let found, missing, outOfRange
  try {
    findRollTableByName.mockResolvedValueOnce(overrideTable)
    getNPCFumbleTableResult.mockClear()
    found = await actor._rollFumble({ name: 'pistol' }, ctx)
    missing = await actor._rollFumble({ name: 'pistol' }, ctx)
    findRollTableByName.mockResolvedValueOnce(shortTable)
    outOfRange = await actor._rollFumble({ name: 'pistol' }, ctx)
  } finally {
    restore()
    restoreRoll()
  }

  expect(overrideTable.getResultsForRoll).toHaveBeenCalledWith(6)
  expect(found.fumbleResult).toContain('Your gun jams.')
  expect(found.originalFumbleTableName).toBe('Firearm Fumbles')
  expect(found.isNPCFumble).toBe(false)
  expect(found.fumbleRollFormula).toBe('1d10')
  expect(getNPCFumbleTableResult).toHaveBeenCalledTimes(1)
  expect(missing.originalFumbleTableName).toBe('Fumble Table H')
  expect(missing.isNPCFumble).toBe(true)
  // a total the custom table doesn't cover keeps the table's name on the card
  expect(outOfRange.fumbleInlineRoll).toContain('Firearm Fumbles')
  expect(outOfRange.fumbleResult).toContain('FumbleNoResult')
})

// ============================================================================
// Crit / fumble adjustment keys (#1079: Warrior's Arm, The Broken Star)
// ============================================================================

test('buildCriticalInput / buildFumbleInput carry the crit and fumble adjustments', () => {
  // Crit adjustment rides the lib's `bonuses`; zero leaves the input unchanged
  expect(buildCriticalInput({ critDie: '1d12', luckModifier: 1, critAdjustment: 0, critTableName: 'III' }))
    .not.toHaveProperty('bonuses')
  expect(buildCriticalInput({ critDie: '1d12', luckModifier: 1, critAdjustment: 1, critTableName: 'III' }).bonuses)
    .toEqual([expect.objectContaining({ effect: { type: 'modifier', value: 1 } })])
  // Fumble adjustment has Luck's sign, so it folds into luckModifier
  expect(buildFumbleInput({ fumbleDie: '1d8', luckModifier: 2, fumbleAdjustment: 2 }).luckModifier).toBe(4)
})

test('crit adjustment adds a labeled term to the crit roll and the lib total agrees', async () => {
  const restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 9, natural: 7 }))
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.attributes = { critical: { die: '1d12', table: 'III', otherMod: 1 } }
  actor.system.abilities = { lck: { mod: '+1' } }

  let result
  try {
    result = await actor._rollCritical({ name: 'longsword' }, { automate: true, luckMod: '+1', critTableName: 'III' })
    // The existing compound term is unchanged; the adjustment is its own flavored Modifier term
    expect(game.dcc.DCCRoll.createRoll).toHaveBeenCalledWith([
      expect.objectContaining({ type: 'Compound', formula: '1d12+1' }),
      expect.objectContaining({ type: 'Modifier', formula: '+1', flavor: 'CritAdjustment' })
    ])
  } finally {
    restore()
    restoreRoll()
  }

  expect(result.critRollFormula).toBe('1d12+1+1[CritAdjustment]')
  expect(result.libCritResult.total).toBe(9) // natural 7 + luck 1 + adjustment 1
})

test('fumble adjustment lowers a PC fumble, but NPC fumble tables ignore it and Luck', async () => {
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const pc = new DCCActor()
  pc.isPC = true
  pc.isNPC = false
  pc.system.attributes = { critical: { die: '1d10', table: 'III' }, fumble: { die: '1d8', otherMod: 2 } }
  pc.system.abilities = { lck: { mod: '+2' } }
  // noinspection JSCheckFunctionSignatures
  const npc = new DCCActor()
  npc.isPC = false
  npc.isNPC = true
  npc.system.attributes = { critical: { die: '1d10', table: 'M' }, fumble: { die: '1d4', otherMod: 2 } }
  npc.system.abilities = { lck: { mod: '+2' } }
  const ctx = { automate: true, luckMod: '+2', inverseLuckMod: '-2', useNPCFumbles: true, fumbleTableName: 'Table 4-2: Fumbles', originalFumbleTableName: 'Table 4-2: Fumbles' }

  let pcResult, npcResult
  let restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 2, natural: 6 }))
  try {
    pcResult = await pc._rollFumble({ name: 'longsword' }, ctx)
  } finally {
    restoreRoll()
  }
  restoreRoll = withSyncCreateRoll(() => makeStubRoll({ total: 6, natural: 6 }))
  try {
    npcResult = await npc._rollFumble({ name: 'claws' }, ctx)
  } finally {
    restoreRoll()
    restore()
  }

  expect(pcResult.fumbleRollFormula).toBe('1d8-2-2[FumbleAdjustment]')
  expect(pcResult.libFumbleResult.total).toBe(2) // natural 6 - luck 2 - adjustment 2
  expect(npcResult.fumbleRollFormula).toBe('1d10')
  expect(npcResult.libFumbleResult.total).toBe(6) // flat NPC table die: no Luck, no adjustment
})

test('the sheet crit die subtracts a targeted PC\'s Luck from a monster\'s crit (#985)', async () => {
  const settings = gameSettingsGetMock.getMockImplementation()
  gameSettingsGetMock.mockImplementation((module, key) => key === 'playerLuckVsMonsterCrits' ? true : settings?.(module, key))
  const termsRolled = []
  const restoreRoll = withSyncCreateRoll((terms) => {
    termsRolled.push(terms)
    return makeStubRoll()
  })
  const targets = game.user.targets
  game.user.targets = new Set([{ actor: { type: 'Player', system: { abilities: { lck: { mod: '+2' } } } } }])
  try {
    const actor = new DCCActor()
    for (const isNPC of [true, false]) {
      actor.isNPC = isNPC
      await actor.rollCritical()
    }
  } finally {
    game.user.targets = targets
    restoreRoll()
    gameSettingsGetMock.mockImplementation(settings)
  }
  const targetLuck = termsRolled.map(terms => terms.find(t => t.label === game.i18n.localize('DCC.TargetLuck'))?.formula)
  expect(targetLuck).toEqual(['-2', undefined])
})
