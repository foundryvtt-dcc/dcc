/* global Hooks, gameSettingsGetMock, dccRollCreateRollMock, actorUpdateMock, uiNotificationsInfoMock, Roll */
/**
 * Adapter round-trip test — weapon attack (Phase 3 sessions 2–14,
 * D1 session 15).
 *
 * `DCCActor.rollToHit` is a single path post-D1: gate exhaustiveness
 * was reached at A7 (session 14), and `_rollToHitLegacy` was retired
 * at D1 (session 15). Every runtime input — happy path, backstab on
 * a thief, showModifierDialog with damageTerms, non-deed dice in
 * bonus, deed die, two-weapon, automate off — flows through the
 * lib's `makeAttackRoll`.
 *
 * Validation points:
 *   - `dcc.modifyAttackRollTerms` hook fires with the terms array.
 *   - `DCCRoll.createRoll` is invoked for chat rendering.
 *   - The result carries `libResult` populated from the lib's
 *     `makeAttackRoll` so `rollWeaponAttack` can surface it as
 *     `dcc.libResult` chat flags.
 */

import { describe, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import DCCActor from '../actor.js'
import DCCItem from '../item.js'
import { buildAttackInput, hookTermsToBonuses, normalizeLibDie, parseDeedAttackBonus } from '../adapter/attack-input.mjs'
import { logDispatch } from '../adapter/debug.mjs'
import { RollCancelledError } from '../roll-cancellation.mjs'

vi.mock('../actor-level-change.js')

// Mock logDispatch so tests can assert on dispatch-path selection
// deterministically (vitest's reporter intercepts console.log before
// spies see it).
vi.mock('../adapter/debug.mjs', () => ({
  logDispatch: vi.fn(),
  warnIfDivergent: vi.fn()
}))

function makeSimpleWeapon (overrides = {}) {
  return new DCCItem({
    name: 'longsword',
    type: 'weapon',
    system: {
      actionDie: '1d20',
      toHit: '+2',
      critRange: 20,
      damage: '1d8',
      melee: true,
      equipped: true,
      twoWeaponPrimary: false,
      twoWeaponSecondary: false,
      ...overrides
    }
  })
}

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

function assertDispatched (path, rollType = 'rollWeaponAttack') {
  return logDispatch.mock.calls.some(args =>
    args[0] === rollType && args[1] === path
  )
}

/**
 * Mock `DCCRoll.createRoll` to return a Roll with two dice terms — the
 * action die at `dice[0]` and a deed die at `dice[1]`. Required for the
 * deed-die adapter path: `rollToHit` throws if `deedDie` is set on the
 * input but the Roll only produced one dice term.
 *
 * Returns a restore function that reverts the mock.
 */
function withDeedDiceRoll (d20Natural = 10, deedNatural = 2) {
  const previous = dccRollCreateRollMock.getMockImplementation()
  dccRollCreateRollMock.mockImplementation(() => ({
    total: d20Natural + deedNatural,
    formula: '1d20+1d3+0',
    options: { dcc: {} },
    dice: [
      { total: d20Natural, formula: '1d20', options: {} },
      { total: deedNatural, formula: '1d3', options: {} }
    ],
    terms: [
      { apply: false, class: 'Die', options: { flavor: null }, evaluated: false, number: 1, faces: 20, modifiers: [], results: [] }
    ],
    evaluate: async () => {},
    render: async () => '',
    toAnchor: () => ({ outerHTML: '' })
  }))
  return () => {
    if (previous) dccRollCreateRollMock.mockImplementation(previous)
    else dccRollCreateRollMock.mockReset()
  }
}

test('adapter path fires for simplest weapon with automate on', async () => {
  logDispatch.mockClear()
  dccRollCreateRollMock.mockClear()
  const hookCallSpy = vi.fn(() => true)
  const originalCall = Hooks.call
  Hooks.call = hookCallSpy
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
    Hooks.call = originalCall
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(
    hookCallSpy.mock.calls.some(args => args[0] === 'dcc.modifyAttackRollTerms')
  ).toBe(true)
  expect(dccRollCreateRollMock).toHaveBeenCalled()
})

test('rollToHit computes getActionDice once (hoist regression guard)', async () => {
  // The action-die preset list is hoisted into a single `const`
  // (`actionDicePresets`) and reused for both `die` (the [0] formula)
  // and the action-die term `presets`. `getActionDice` also performs a
  // side-effecting implicit `config.actionDice` migration write, so a
  // regression that re-introduced a second call would do that work
  // twice — assert exactly one call per rollToHit.
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()
  const spy = vi.spyOn(actor, 'getActionDice')

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(spy).toHaveBeenCalledTimes(1)
  // `forAction: 'attack'` applies the Phase 4 soft spells-only preset filter
  // (a no-op here — no derived list — but the call site carries it).
  expect(spy).toHaveBeenCalledWith({ includeUntrained: true, forAction: 'attack' })
})

test('adapter path result carries lib classification + modifier list', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(result).toBeDefined()
  expect(result.rolled).toBe(true)
  expect(result.libResult).toBeDefined()
  expect(result.libResult.die).toBe('d20')
  expect(Array.isArray(result.libResult.modifiers)).toBe(true)
  // `natural` is populated from `attackRoll.dice[0].total` at runtime; the
  // unit mock doesn't expose `total` on the dice term, so assert only
  // that the field exists on the result object.
  expect('natural' in result.libResult).toBe(true)
  expect(typeof result.libResult.isCriticalThreat).toBe('boolean')
  expect(typeof result.libResult.isFumble).toBe('boolean')
})

test('adapter path fires when automate off (session 12 / A5)', async () => {
  // A5: `automateDamageFumblesCrits` gates the downstream damage /
  // crit / fumble chain inside `rollWeaponAttack`, not the attack-side
  // adapter. Verify the attack routes via adapter regardless, with
  // `libResult` populated so the chat flags still surface lib data.
  logDispatch.mockClear()
  const restore = withAutomate(false)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(assertDispatched('legacy')).toBe(false)
  expect(result.libResult).toBeDefined()
})

test('adapter path fires when options.backstab is set (session 9)', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.backstab = '+3'
  const weapon = makeSimpleWeapon({ backstabDamage: '1d10' })

  try {
    await actor.rollToHit(weapon, { backstab: true })
  } finally {
    restore()
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(assertDispatched('legacy')).toBe(false)
})

test('adapter path with backstab sets isBackstab + class:backstab RollBonus', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  // L3 chaotic thief backstab bonus (Table 1-9).
  actor.system.class.backstab = '+7'
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, { backstab: true })
  } finally {
    restore()
  }

  expect(result.libResult).toBeDefined()
  // `bonuses` aggregate in the lib result has a `class:backstab` entry
  // with value 7.
  const backstabEntry = result.libResult.bonuses?.find(b => b.id === 'class:backstab')
  expect(backstabEntry).toBeDefined()
  expect(backstabEntry.effect).toEqual({ type: 'modifier', value: 7 })
  expect(backstabEntry.source).toEqual({ type: 'class', id: 'thief' })
})

test('lucky weapon adds a class:lucky-weapon RollBonus for the chosen weapon only (#971)', async () => {
  const original = gameSettingsGetMock.getMockImplementation()
  gameSettingsGetMock.mockImplementation((module, key) => key === 'automateLuckyWeapon' ? true : original?.(module, key))
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.type = 'Player'
  actor.system.details.xp = { value: 0 }
  actor.system.details.sheetClass = 'Warrior'
  actor.system.class.luckyWeapon = 'Longsword'
  actor.system.class.luckyWeaponMod = '+2'

  try {
    const lucky = await actor.rollToHit(makeSimpleWeapon(), {})
    expect(lucky.libResult.bonuses?.find(b => b.id === 'class:lucky-weapon')?.effect).toEqual({ type: 'modifier', value: 2 })

    const dagger = makeSimpleWeapon()
    dagger.name = 'dagger'
    const other = await actor.rollToHit(dagger, {})
    expect(other.libResult.bonuses?.find(b => b.id === 'class:lucky-weapon')).toBeUndefined()
  } finally {
    gameSettingsGetMock.mockImplementation(original)
  }
})

test('backstab auto-crit is a crit but not a natural crit (no Fleeting Luck)', async () => {
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.class.backstab = '+7'

  // No target AC is passed, so the lib treats the attack as a hit and the
  // backstab auto-crit applies regardless of the natural roll.
  let restoreRoll = withActionDieRoll(8, '1d20')
  let result
  try {
    result = await actor.rollToHit(makeSimpleWeapon(), { backstab: true })
    expect(result.libResult.critSource).toBe('backstab-auto')
    expect(result.crit).toBe(true)
    expect(result.naturalCrit).toBe(false)

    // A backstab that also lands in the threat range is still natural.
    restoreRoll()
    restoreRoll = withActionDieRoll(20, '1d20')
    result = await actor.rollToHit(makeSimpleWeapon(), { backstab: true })
    expect(result.libResult.critSource).toBe('natural-max')
    expect(result.crit).toBe(true)
    expect(result.naturalCrit).toBe(true)
  } finally {
    restoreRoll()
    restore()
  }
})

test('adapter path fires when options.showModifierDialog is set (session 13 / A6)', async () => {
  // A6: modifier-dialog case now routes via adapter with `damageTerms`
  // threaded into `DCCRoll.createRoll` so the dialog can modify both
  // attack and damage in one step. `modifiedDamageFormula` from the
  // dialog result flows through identically to legacy.
  logDispatch.mockClear()
  dccRollCreateRollMock.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  try {
    await actor.rollToHit(weapon, { showModifierDialog: true })
  } finally {
    restore()
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(assertDispatched('legacy')).toBe(false)
  // Verify the adapter passed damageTerms through when the dialog is
  // requested (legacy parity — dialog needs damage terms to render the
  // damage-modification fields).
  const createRollCall = dccRollCreateRollMock.mock.calls.at(-1)
  expect(createRollCall).toBeDefined()
  const createRollOptions = createRollCall[2]
  expect(createRollOptions.showModifierDialog).toBe(true)
  expect(Array.isArray(createRollOptions.damageTerms)).toBe(true)
  expect(createRollOptions.damageTerms).toHaveLength(1)
  expect(createRollOptions.damageTerms[0].formula).toBe('1d8')
})

test('cancelling the modifier dialog returns null instead of throwing (issue #867)', async () => {
  // The dialog rejects with a `RollCancelledError` when the user closes
  // or cancels it. That is a decision, not a failure: `rollToHit` must
  // return falsy so `_rollWeaponAttackDispatch`'s
  // `if (!attackRollResult) return` bail runs and no chat card is
  // posted. Left to propagate it reached `rollWeaponAttack`'s error
  // boundary and showed the player "The Attack roll failed
  // unexpectedly" — which is what #867 was.
  logDispatch.mockClear()
  const previous = dccRollCreateRollMock.getMockImplementation()
  dccRollCreateRollMock.mockImplementation(() => Promise.reject(new RollCancelledError()))
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, { showModifierDialog: true })
  } finally {
    restore()
    if (previous) dccRollCreateRollMock.mockImplementation(previous)
    else dccRollCreateRollMock.mockReset()
  }

  expect(result).toBeNull()
})

test('a genuine createRoll failure still propagates out of rollToHit (issue #867)', async () => {
  // The cancel guard must not become a catch-all: a real dialog/roll
  // failure has to keep reaching the error boundary.
  logDispatch.mockClear()
  const boom = new Error('createRoll exploded')
  const previous = dccRollCreateRollMock.getMockImplementation()
  dccRollCreateRollMock.mockImplementation(() => Promise.reject(boom))
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  try {
    await expect(actor.rollToHit(weapon, { showModifierDialog: true })).rejects.toBe(boom)
  } finally {
    restore()
    if (previous) dccRollCreateRollMock.mockImplementation(previous)
    else dccRollCreateRollMock.mockReset()
  }
})

test('adapter path appends a situational "+0" bonus term when the dialog is shown (issue #791)', async () => {
  // The modifier dialog must always expose a flat, editable bonus row so
  // warriors/dwarves — whose to-hit is a deed die with no flat component —
  // have somewhere to type a separate attack bonus (e.g. +2).
  logDispatch.mockClear()
  dccRollCreateRollMock.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  try {
    await actor.rollToHit(weapon, { showModifierDialog: true })
  } finally {
    restore()
  }

  const terms = dccRollCreateRollMock.mock.calls.at(-1)[0]
  const bonusTerm = terms.find(t => t.type === 'Modifier' && t.formula === '+0')
  expect(bonusTerm).toBeDefined()
  expect(bonusTerm.label).toBe(globalThis.game.i18n.localize('DCC.Bonus'))
})

test('adapter path does NOT append the situational bonus term when no dialog is shown (issue #791)', async () => {
  // Gate defensive: normal (non-dialog) attacks must be byte-identical, so
  // the "+0" bonus term is never added when showModifierDialog is unset.
  logDispatch.mockClear()
  dccRollCreateRollMock.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  const terms = dccRollCreateRollMock.mock.calls.at(-1)[0]
  const bonusTerm = terms.find(t => t.type === 'Modifier' && t.formula === '+0')
  expect(bonusTerm).toBeUndefined()
})

test('adapter path skips damageTerms when dialog shown but weapon has no damage', async () => {
  // Gate defensive: `rollOptions.damageTerms` should NOT be set if the
  // weapon lacks a damage formula — mirrors legacy branch at
  // `if (options.showModifierDialog && weapon.system?.damage)`.
  logDispatch.mockClear()
  dccRollCreateRollMock.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({ damage: '' })

  try {
    await actor.rollToHit(weapon, { showModifierDialog: true })
  } finally {
    restore()
  }

  const createRollCall = dccRollCreateRollMock.mock.calls.at(-1)
  const createRollOptions = createRollCall[2]
  expect(createRollOptions.damageTerms).toBeUndefined()
})

test('adapter path fires for two-weapon primary weapons (session 11 / A4)', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  // item.js:prepareBaseData would normally bake this — mirror the
  // post-prepare state here: action die bumped from d20 to d16,
  // tagged with the off-hand label.
  const weapon = makeSimpleWeapon({
    twoWeaponPrimary: true,
    actionDie: '1d16[2w-primary]'
  })

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(assertDispatched('legacy')).toBe(false)
})

test('adapter path surfaces twoWeapon flags on libResult', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({
    twoWeaponSecondary: true,
    actionDie: '1d14[2w-off-hand]'
  })

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(result.libResult).toBeDefined()
  // Lib die is the bumped die (the `[tag]` flavor stripped by
  // normalizeLibDie). DCC's two-weapon mechanic is a dice-chain
  // reduction — no flat penalty in the modifiers list.
  expect(result.libResult.die).toBe('d14')
  expect(result.libResult.isTwoWeaponSecondary).toBe(true)
  expect(result.libResult.isTwoWeaponPrimary).toBe(false)
  // Sanity: no `two-weapon fighting` source on the lib's modifier list.
  // (Pre-0.5.0 the lib had `AttackInput.twoWeaponPenalty` for a flat
  // -1/-2 ruleset we deliberately didn't use; 0.5.0 removed that field
  // and adopted DCC's dice-chain model natively.)
  const flatTwoWeaponMod = result.libResult.modifiers.find(m => m.source === 'two-weapon fighting')
  expect(flatTwoWeaponMod).toBeUndefined()
})

/**
 * Mock `DCCRoll.createRoll` to return a Roll with a single evaluated
 * action-die term at `dice[0]` with the given natural and formula.
 * Returns a restore function that reverts the mock.
 */
function withActionDieRoll (natural, formula) {
  const previous = dccRollCreateRollMock.getMockImplementation()
  dccRollCreateRollMock.mockImplementation(() => ({
    total: natural,
    formula,
    options: { dcc: {} },
    dice: [
      { total: natural, formula, options: {} }
    ],
    terms: [
      { apply: false, class: 'Die', options: { flavor: null }, evaluated: true, number: 1, faces: parseInt(formula.match(/d(\d+)/)[1]), modifiers: [], results: [] }
    ],
    evaluate: async () => {},
    render: async () => '',
    toAnchor: () => ({ outerHTML: '' })
  }))
  return () => {
    if (previous) dccRollCreateRollMock.mockImplementation(previous)
    else dccRollCreateRollMock.mockReset()
  }
}

/** A halfling (two-weapon crit-and-auto-hit on the max face, #996). */
function makeHalfling () {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.type = 'Player'
  actor.system.details.xp ??= { value: 0 }
  actor.system.abilities.agl.value = 10
  actor.system.details.sheetClass = 'Halfling'
  return actor
}

test('halfling two-weapon pair fought on a d12 extra die crits only on the max face', async () => {
  // Regression for the crit-on-natural-11 bug: the halfling two-weapon crit
  // is the max face of the die actually rolled. The lib's
  // applyTwoWeaponHandRules judges it on the rolled die (#996), so a
  // natural 11 on the d12 is not a crit and a 12 is.
  const restore = withAutomate(true)
  const makePairWeapon = () => makeSimpleWeapon({
    twoWeaponPrimary: true,
    actionDie: '1d12[2w-primary]'
  })
  const actor = makeHalfling()

  let restoreRoll = withActionDieRoll(11, '1d12')
  let result
  try {
    result = await actor.rollToHit(makePairWeapon(), {})
    expect(result.naturalCrit).toBe(false)
    expect(result.crit).toBe(false)

    restoreRoll()
    restoreRoll = withActionDieRoll(12, '1d12')
    result = await actor.rollToHit(makePairWeapon(), {})
    expect(result.naturalCrit).toBe(true)
    expect(result.autoHit).toBe(true)
  } finally {
    restoreRoll()
    restore()
  }
})

test('multiple-action-dice override die moves the halfling max-die crit', async () => {
  // Drives the ACTUAL override path: the weapon carries its first-pair die
  // (d16) and `options._actionDieFormula` swaps in the extra-die pair's
  // 1d12 — the crit follows the die actually rolled, so a natural 11
  // misses the crit and 12 lands it.
  const restore = withAutomate(true)
  const makePairWeapon = () => makeSimpleWeapon({
    twoWeaponPrimary: true,
    actionDie: '1d16[2w-primary]'
  })
  const actor = makeHalfling()

  let restoreRoll = withActionDieRoll(11, '1d12')
  let result
  try {
    result = await actor.rollToHit(makePairWeapon(), { _actionDieFormula: '1d12' })
    expect(result.naturalCrit).toBe(false)

    restoreRoll()
    restoreRoll = withActionDieRoll(12, '1d12')
    result = await actor.rollToHit(makePairWeapon(), { _actionDieFormula: '1d12' })
    expect(result.naturalCrit).toBe(true)
  } finally {
    restoreRoll()
    restore()
  }
})

test('adapter path fires when actor + weapon both carry a deed-die formula (session 10)', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  const restoreRoll = withDeedDiceRoll()
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  // L1 warrior: +1d3 attack bonus (deed die). The weapon's toHit gets
  // built from this in real Foundry via prepareBaseData; the unit mock
  // requires us to set both.
  actor.system.details.attackBonus = '+1d3'
  const weapon = makeSimpleWeapon({ toHit: '+1d3+0' })

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restoreRoll()
    restore()
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(assertDispatched('legacy')).toBe(false)
})

// Out of combat: no combat or round stamped with the deed
const storedDeed = (die) => ({
  'system.details.lastRolledAttackBonus': die,
  'system.details.lastRolledAttackBonusCombat': '',
  'system.details.lastRolledAttackBonusRound': 0
})

describe('lastRolledAttackBonus write-back (#1041)', () => {
  async function attackWith (attackBonus, toHit, deedNatural) {
    const restore = withAutomate(true)
    const restoreRoll = deedNatural ? withDeedDiceRoll(10, deedNatural) : () => {}
    actorUpdateMock.mockClear()
    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.system.details.attackBonus = attackBonus
    try {
      await actor.rollToHit(makeSimpleWeapon({ toHit }), {})
    } finally {
      restoreRoll()
      restore()
    }
  }

  test('a deed attack stores the deed die', async () => {
    await attackWith('+1d3', '+1d3+0', 3)
    expect(actorUpdateMock).toHaveBeenCalledWith(storedDeed(3))
  })

  test('a deed attack stores only the die, not the flat part', async () => {
    await attackWith('+d4+1', '+1d4+1', 2)
    expect(actorUpdateMock).toHaveBeenCalledWith(storedDeed(2))
  })

  test('a deed attack by a user who cannot update the actor still resolves', async () => {
    const restore = withAutomate(true)
    const restoreRoll = withDeedDiceRoll(10, 3)
    actorUpdateMock.mockClear()
    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.isOwner = false
    actor.system.details.attackBonus = '+1d3'
    let result
    try {
      result = await actor.rollToHit(makeSimpleWeapon({ toHit: '+1d3+0' }), {})
    } finally {
      restoreRoll()
      restore()
    }
    expect(result.deedDieRollResult).toBe(3)
    expect(actorUpdateMock).not.toHaveBeenCalled()
  })

  test('a flat attack leaves it alone', async () => {
    await attackWith('+2', '+2', null)
    expect(actorUpdateMock.mock.calls.some(([data]) => 'system.details.lastRolledAttackBonus' in data)).toBe(false)
  })
})

describe('rollAttackBonus (#1041)', () => {
  function withAttackBonusRoll (dieTotal, flat = 0) {
    const previous = dccRollCreateRollMock.getMockImplementation()
    const roll = {
      total: dieTotal + flat,
      dice: [{ total: dieTotal, options: {} }],
      terms: [],
      evaluate: vi.fn(async () => {}),
      toMessage: vi.fn(async () => {})
    }
    dccRollCreateRollMock.mockImplementation(() => roll)
    return {
      roll,
      restore: () => dccRollCreateRollMock.mockImplementation(previous)
    }
  }

  async function rollWith (attackBonus, rollSetup) {
    const { roll, restore } = rollSetup
    dccRollCreateRollMock.mockClear()
    actorUpdateMock.mockClear()
    uiNotificationsInfoMock.mockClear()
    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.system.details.attackBonus = attackBonus
    try {
      return { roll, result: await actor.rollAttackBonus() }
    } finally {
      restore()
    }
  }

  test('rolls the deed die and flat part, stores the die, returns the total, and posts it to chat', async () => {
    const { roll, result } = await rollWith('+1d4+1', withAttackBonusRoll(2, 1))

    const [terms] = dccRollCreateRollMock.mock.calls[0]
    expect(terms).toEqual([
      { type: 'Die', label: 'DeedDie', formula: '1d4' },
      { type: 'Modifier', label: 'AttackBonus', formula: '+1' }
    ])
    expect(roll.dice[0].options.dcc).toEqual({ lowerThreshold: 2, upperThreshold: 3 })
    expect(actorUpdateMock).toHaveBeenCalledWith(storedDeed(2))
    expect(result).toEqual(expect.objectContaining({ rolled: true, roll, attackBonus: 3 }))
    expect(roll.toMessage).toHaveBeenCalledWith(expect.objectContaining({
      flags: { 'dcc.RollType': 'AttackBonus' }
    }))
  })

  test('a deed die with no flat part rolls a +0 modifier', async () => {
    const { result } = await rollWith('+d3', withAttackBonusRoll(2))

    const [terms] = dccRollCreateRollMock.mock.calls[0]
    expect(terms[1]).toEqual({ type: 'Modifier', label: 'AttackBonus', formula: '+0' })
    expect(result.attackBonus).toBe(2)
  })

  test('a flat bonus returns the bonus without rolling, storing or posting', async () => {
    const { roll, result } = await rollWith('+2', withAttackBonusRoll(0))

    expect(result).toEqual({ rolled: false, attackBonus: 2 })
    expect(dccRollCreateRollMock).not.toHaveBeenCalled()
    expect(actorUpdateMock).not.toHaveBeenCalled()
    expect(roll.toMessage).not.toHaveBeenCalled()
    expect(uiNotificationsInfoMock).toHaveBeenCalledWith('AttackBonusNoDeedDie')
  })

  test('dice that are not a deed die are rolled and posted but not stored', async () => {
    const { roll, result } = await rollWith('-1d3', withAttackBonusRoll(-2))

    const [terms] = dccRollCreateRollMock.mock.calls[0]
    expect(terms).toEqual([{ type: 'Die', label: 'AttackBonus', formula: '-1d3' }])
    expect(result).toEqual(expect.objectContaining({ rolled: true, attackBonus: -2 }))
    expect(roll.toMessage).toHaveBeenCalled()
    expect(actorUpdateMock).not.toHaveBeenCalled()
  })

  test('a cancelled dialog stores nothing', async () => {
    const previous = dccRollCreateRollMock.getMockImplementation()
    dccRollCreateRollMock.mockImplementation(() => Promise.reject(new RollCancelledError()))
    actorUpdateMock.mockClear()
    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    actor.system.details.attackBonus = '+1d3'

    try {
      expect(await actor.rollAttackBonus()).toBeUndefined()
    } finally {
      dccRollCreateRollMock.mockImplementation(previous)
    }

    expect(actorUpdateMock).not.toHaveBeenCalled()
  })
})

test('adapter path throws when deedDie is set but Roll has no dice[1] (session 11 hardening)', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // Default mock: dccRollCreateRollMock returns a Roll with only one
  // dice term. With deedDie set on the lib input, the mismatch should
  // surface immediately rather than silently producing deedSucceed=false
  // every time.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.details.attackBonus = '+1d3'
  const weapon = makeSimpleWeapon({ toHit: '+1d3+0' })

  let caught
  try {
    await actor.rollToHit(weapon, {})
  } catch (err) {
    caught = err
  } finally {
    restore()
  }

  expect(caught).toBeDefined()
  expect(String(caught?.message)).toMatch(/deed-die expected on attackRoll\.dice\[1\]/)
})

test('adapter path consumes exactly one natural for non-deed weapons (sequenced-roller contract)', async () => {
  // The sequenced roller throws on over-consumption rather than
  // silently feeding 0 (a future lib version that adds a third
  // internal roll would otherwise silently turn it into a fumble).
  // The closure is internal — this test exercises the simple-weapon
  // path end-to-end and asserts no throw fires when the lib's call
  // count matches the naturals length.
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }
  expect(result.libResult).toBeDefined()
})

test('adapter path fires when the actor attackBonus has dice that do not match the deed-die pattern (session 14 / A7)', async () => {
  // A7: multi-dice or mid-string dice patterns no longer fall to
  // legacy. Foundry's Roll evaluates the dice portion natively;
  // `buildAttackInput` takes the leading integer for the lib's flat
  // `attackBonus` and drops the trailing dice — consistent with
  // `hookTermsToBonuses`'s documented drop of dice-bearing hook
  // terms. `warnIfDivergent` surfaces the mismatch; chat total comes
  // from the Foundry Roll.
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  // Pathological / unsupported by the deed parser: two separate dice.
  actor.system.details.attackBonus = '+1d3+1d4'
  const weapon = makeSimpleWeapon()

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(assertDispatched('legacy')).toBe(false)
})

test('adapter path fires when the weapon toHit has dice mid-string (session 14 / A7)', async () => {
  // A7: leading flat + trailing die (`+2+1d3`) is a legitimate
  // pattern from magical weapons that grant deed-die-style bonuses
  // on top of a base. Routes via adapter; the lib sees the flat
  // portion, Foundry handles the dice.
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({ toHit: '+2+1d3' })

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(assertDispatched('adapter')).toBe(true)
  expect(assertDispatched('legacy')).toBe(false)
})

test('buildAttackInput translates weapon + actor to the lib AttackInput shape', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({ toHit: '+3', critRange: 19 })

  const input = buildAttackInput(actor, weapon)

  expect(input.attackType).toBe('melee')
  expect(input.actionDie).toBe('d20')
  expect(input.threatRange).toBe(19)
  expect(input.attackBonus).toBe(3)
  // Ability mod folded into attackBonus (weapon.toHit bakes it in)
  expect(input.abilityModifier).toBe(0)
})

test('buildAttackInput passes the weapon fumble range through (#343)', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()

  // Default: fumble only on a natural 1.
  const plain = buildAttackInput(actor, makeSimpleWeapon())
  expect(plain.fumbleRange).toBe(1)

  // A widened weapon fumble range reaches the lib unchanged — it is a
  // natural threshold, so no threatRange-style rescaling flag is needed.
  const cursed = buildAttackInput(actor, makeSimpleWeapon({ fumbleRange: 3 }))
  expect(cursed.fumbleRange).toBe(3)
})

test('buildAttackInput keeps a two-weapon hand\'s threat range d20-relative', () => {
  // Two-weapon crit rules are applied to the lib result per hand (#996),
  // not encoded in the threat range, so nothing flags it as natural.
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const input = buildAttackInput(actor, makeSimpleWeapon({ twoWeaponPrimary: true, actionDie: '1d16[2w-primary]' }))
  expect(input.threatRange).toBe(20)
  expect(input.threatRangeIsNatural).toBeUndefined()
})

test('buildAttackInput falls back to the sheet action die when the weapon die is blank', () => {
  // Owned weapons normally re-derive `system.actionDie` from the actor in
  // DCCItem.prepareBaseData; a blank die (e.g. a synthetic weapon object
  // from a module) must fall back to the sheet/AE-affected
  // `attributes.actionDice.value`, not the raw config preset (#813).
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const original = actor.system.attributes.actionDice.value
  actor.system.attributes.actionDice.value = '1d24' // "Action Die +1d" applied
  const weapon = makeSimpleWeapon({ actionDie: '' })

  const input = buildAttackInput(actor, weapon)
  expect(input.actionDie).toBe('d24')

  actor.system.attributes.actionDice.value = original
})

test('rollToHit uses the sheet action die for a weapon with a blank die', async () => {
  dccRollCreateRollMock.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const original = actor.system.attributes.actionDice.value
  actor.system.attributes.actionDice.value = '1d24'
  const weapon = makeSimpleWeapon({ actionDie: '' })

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
    actor.system.attributes.actionDice.value = original
  }

  const terms = dccRollCreateRollMock.mock.calls[0][0]
  const dieTerm = terms.find(t => t.type === 'Die')
  expect(dieTerm.formula).toBe('1d24')
})

test('buildAttackInput marks missile weapons correctly', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({ melee: false, toHit: '-1' })

  const input = buildAttackInput(actor, weapon)

  expect(input.attackType).toBe('missile')
  expect(input.attackBonus).toBe(-1)
})

test('hookTermsToBonuses translates Modifier-kind terms with parseable formulas', () => {
  const bonuses = hookTermsToBonuses([
    { type: 'Modifier', label: 'Firing Into Melee', formula: '-1' },
    { type: 'Modifier', label: 'Medium Range', formula: '-2' },
    { type: 'Modifier', label: 'Whole Number', formula: 3 }
  ])

  expect(bonuses).toHaveLength(3)
  expect(bonuses[0].effect).toEqual({ type: 'modifier', value: -1 })
  expect(bonuses[0].category).toBe('circumstance')
  expect(bonuses[0].label).toBe('Firing Into Melee')
  expect(bonuses[1].effect.value).toBe(-2)
  expect(bonuses[2].effect.value).toBe(3)
})

test('hookTermsToBonuses skips non-Modifier terms and unparseable formulas', () => {
  const bonuses = hookTermsToBonuses([
    { type: 'Die', formula: '1d20' },
    { type: 'Compound', formula: '+2' },
    { type: 'Modifier', label: 'Dice Bump', formula: '1d3' },
    { type: 'Modifier', label: 'Empty', formula: '' }
  ])

  expect(bonuses).toEqual([])
})

test('hookTermsToBonuses handles empty / missing input safely', () => {
  expect(hookTermsToBonuses([])).toEqual([])
  expect(hookTermsToBonuses(null)).toEqual([])
  expect(hookTermsToBonuses(undefined)).toEqual([])
})

test('adapter path surfaces hook-injected Modifier terms via libResult.bonuses', async () => {
  logDispatch.mockClear()
  const originalCall = Hooks.call
  Hooks.call = (hook, terms) => {
    if (hook === 'dcc.modifyAttackRollTerms') {
      terms.push({ type: 'Modifier', label: 'QoL Penalty', formula: '-1' })
    }
    return true
  }
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
    Hooks.call = originalCall
  }

  expect(result.libResult.bonuses).toHaveLength(1)
  expect(result.libResult.bonuses[0].label).toBe('QoL Penalty')
  expect(result.libResult.bonuses[0].effect.value).toBe(-1)
  // The lib aggregates the hook bonus into `totalBonus` alongside the
  // +2 toHit; assert on the single aggregated `bonuses` modifier the
  // lib emits so the translator's contribution is observable.
  const bonusAggregate = result.libResult.modifiers.find(m => m.source === 'bonuses')
  expect(bonusAggregate).toBeDefined()
  expect(bonusAggregate.value).toBe(-1)
})

test('adapter path leaves libResult.bonuses empty when no hook pushes terms', async () => {
  logDispatch.mockClear()
  const restore = withAutomate(true)
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  expect(result.libResult.bonuses).toEqual([])
})

test('normalizeLibDie strips the leading count from Foundry-style die strings', () => {
  expect(normalizeLibDie('1d20')).toBe('d20')
  expect(normalizeLibDie('1d16')).toBe('d16')
  expect(normalizeLibDie('d24')).toBe('d24')
  expect(normalizeLibDie('')).toBe('d20')
  expect(normalizeLibDie(null)).toBe('d20')
})

test('normalizeLibDie is case-insensitive and defaults unparseable input to the fallback', () => {
  // Phase 7 session 12 consolidation: the canonical normalizer now takes
  // a `fallback`. Default fallback is 'd20'; a no-match returns it (the
  // pre-consolidation attack-input copy returned the original string, but
  // every real call site passes a single die string or a falsy value, so
  // feeding the lib a valid DieType is the correct normalization).
  expect(normalizeLibDie('D20')).toBe('d20')
  expect(normalizeLibDie('garbage')).toBe('d20')
  expect(normalizeLibDie(undefined)).toBe('d20')
})

test('normalizeLibDie with an explicit null fallback backs the DCCActor._stripDieCount contract', () => {
  // _stripDieCount delegates to normalizeLibDie(formula, null): a parsed
  // single die returns its bare type, and falsy / unparseable input
  // returns null (callers either `|| 'd20'` it or keep the existing die).
  expect(normalizeLibDie('1d14', null)).toBe('d14')
  expect(normalizeLibDie('d20', null)).toBe('d20')
  expect(normalizeLibDie('', null)).toBe(null)
  expect(normalizeLibDie(null, null)).toBe(null)
  expect(normalizeLibDie('not-a-die', null)).toBe(null)
})

test('adapter path reflects in-place dice-chain bump of terms[0].formula', async () => {
  logDispatch.mockClear()
  const originalCall = Hooks.call
  Hooks.call = (hook, terms) => {
    if (hook === 'dcc.modifyAttackRollTerms') {
      // Simulate dcc-qol long-range: rewrite the action die in place
      // (DiceChain.bumpDie('1d20') === '1d16').
      terms[0].formula = '1d16'
    }
    return true
  }
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
    Hooks.call = originalCall
  }

  // Pre-fix: stuck on 'd20'. Post-fix: matches the bumped die.
  expect(result.libResult.die).toBe('d16')
})

test('adapter path keeps libResult.die on the original action die when the hook leaves terms[0] alone', async () => {
  logDispatch.mockClear()
  const originalCall = Hooks.call
  Hooks.call = (hook, terms) => {
    if (hook === 'dcc.modifyAttackRollTerms') {
      // Hook listener that only adds a flat penalty — does not touch
      // the action die. The post-hook re-read should be a no-op.
      terms.push({ type: 'Modifier', label: 'Cover', formula: '-1' })
    }
    return true
  }
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon()

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
    Hooks.call = originalCall
  }

  expect(result.libResult.die).toBe('d20')
})

test('adapter path does NOT capture an in-place mutation of an existing terms[N] (N>0) — two-pass boundary', async () => {
  // Two-pass boundary (documented at attack-input.mjs:139): the post-hook
  // re-read captures only (a) terms[0].formula → the lib action die, and
  // (b) APPENDED Modifier terms → lib bonuses (hookTermsToBonuses operates on
  // `terms.slice(termsLengthBefore)`). An IN-PLACE mutation of an existing
  // terms[N] (N>0) is captured by NEITHER — it flows through the Foundry Roll
  // natively (Foundry total stays chat-authoritative) and surfaces only as a
  // divergence. This guards that boundary, complementing the terms[0]-bump
  // test above and the appended-Modifier→bonus test below.
  logDispatch.mockClear()
  const observed = {}
  const originalCall = Hooks.call
  Hooks.call = (hook, terms) => {
    if (hook === 'dcc.modifyAttackRollTerms') {
      // The Compound to-hit term sits at terms[1] (terms[0] is the action
      // die). Mutate it in place — do NOT append a term and do NOT touch
      // terms[0].
      observed.lengthBefore = terms.length
      observed.term1Type = terms[1]?.type
      terms[1].formula = '+99'
      observed.appendedNothing = terms.length === observed.lengthBefore
    }
    return true
  }
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon() // toHit '+2'

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    restore()
    Hooks.call = originalCall
  }

  // The hook genuinely mutated an existing Compound term in place (not an
  // append) — so the test exercises the real in-place path, not a no-op.
  expect(observed.term1Type).toBe('Compound')
  expect(observed.appendedNothing).toBe(true)
  // Lib side captured nothing from the in-place mutation:
  //  - die unchanged (the mutation was to terms[1], not the terms[0] die)
  expect(result.libResult.die).toBe('d20')
  //  - no hook bonus (nothing was appended, so hookTermsToBonuses saw [])
  expect(result.libResult.bonuses).toEqual([])
})

test('rollToHit returns { rolled: false } without building a roll when toHit is not a valid Roll formula', async () => {
  // actor.js:3634 early-returns when `Roll.validate(toHit)` is false. The
  // shared Roll mock returns true unconditionally (which is why this branch
  // was unit-untested), so force it false to exercise the production gate a
  // genuinely-invalid toHit would hit live.
  logDispatch.mockClear()
  dccRollCreateRollMock.mockClear()
  const origValidate = Roll.validate
  Roll.validate = () => false
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({ toHit: 'not-a-formula' })

  let result
  try {
    result = await actor.rollToHit(weapon, {})
  } finally {
    Roll.validate = origValidate
    restore()
  }

  expect(result).toEqual({ rolled: false, formula: 'not-a-formula' })
  // logDispatch fires before the validate gate; the roll itself never builds.
  expect(assertDispatched('adapter')).toBe(true)
  expect(dccRollCreateRollMock).not.toHaveBeenCalled()
})

test('NPC melee attack injects attackHitBonus.melee.adjustment as a Modifier term', async () => {
  // actor.js:3669-3681 — an NPC's non-zero melee (or missile) attack
  // adjustment is pushed as a Modifier term so the Foundry Roll reflects it.
  // Prior coverage exercised a test-local reimplementation; this drives the
  // real rollToHit NPC branch and captures the terms handed to createRoll.
  logDispatch.mockClear()
  dccRollCreateRollMock.mockClear()
  const restore = withAutomate(true)

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.type = 'NPC'
  actor.isNPC = true
  actor.isPC = false
  actor.system.details.attackHitBonus = {
    melee: { value: '+0', adjustment: 3 },
    missile: { value: '+0', adjustment: 0 }
  }
  const weapon = makeSimpleWeapon({ toHit: '+0' })

  try {
    await actor.rollToHit(weapon, {})
  } finally {
    restore()
  }

  const terms = dccRollCreateRollMock.mock.calls[0][0]
  const adjTerm = terms.find(t => t.type === 'Modifier' && t.formula === 3)
  expect(adjTerm, 'NPC melee adjustment must be injected as a Modifier term').toBeDefined()
  // The zero missile adjustment must NOT add a term (only the melee +3).
  const modifierTerms = terms.filter(t => t.type === 'Modifier')
  expect(modifierTerms).toHaveLength(1)
})

test('parseDeedAttackBonus matches deed-die formulas with optional count + multiple flat mods', () => {
  expect(parseDeedAttackBonus('+1d3+0')).toEqual({ deedDie: 'd3', attackBonus: 0 })
  expect(parseDeedAttackBonus('+1d3+2')).toEqual({ deedDie: 'd3', attackBonus: 2 })
  expect(parseDeedAttackBonus('+d4-1')).toEqual({ deedDie: 'd4', attackBonus: -1 })
  expect(parseDeedAttackBonus('1d3+2+1')).toEqual({ deedDie: 'd3', attackBonus: 3 })
  expect(parseDeedAttackBonus('+1d5')).toEqual({ deedDie: 'd5', attackBonus: 0 })
})

test('parseDeedAttackBonus rejects non-deed-die / mixed-dice / negative-die inputs', () => {
  expect(parseDeedAttackBonus('+3')).toBeNull()
  expect(parseDeedAttackBonus('+1d3+1d4')).toBeNull()
  expect(parseDeedAttackBonus('+2+1d3')).toBeNull()
  expect(parseDeedAttackBonus('-1d3')).toBeNull()
  expect(parseDeedAttackBonus('')).toBeNull()
  expect(parseDeedAttackBonus(null)).toBeNull()
  expect(parseDeedAttackBonus(undefined)).toBeNull()
})

test('buildAttackInput surfaces deedDie + flat attackBonus when toHit has a deed pattern', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({ toHit: '+1d3+2' })

  const input = buildAttackInput(actor, weapon)

  expect(input.deedDie).toBe('d3')
  expect(input.attackBonus).toBe(2)
  expect(input.actionDie).toBe('d20')
})

test('buildAttackInput omits deedDie for plain numeric toHits', () => {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  const weapon = makeSimpleWeapon({ toHit: '+3' })

  const input = buildAttackInput(actor, weapon)

  expect('deedDie' in input).toBe(false)
  expect(input.attackBonus).toBe(3)
})

// ============================================================================
// Crit range scaling (#977) — the lib scales the d20-relative threat range
// to the die actually rolled; rollToHit must not pre-scale it
// ============================================================================

async function rollToHitWith ({ faces, natural, weaponOverrides = {}, bumpTo = null, strict = true, options = {}, bareDie = false, agility = null, sheetClass = null }) {
  const originalCall = Hooks.call
  Hooks.call = (hook, terms) => {
    if (hook === 'dcc.modifyAttackRollTerms' && bumpTo) terms[0].formula = bumpTo
    return true
  }
  const restoreRoll = withActionDieRoll(natural, `1d${faces}`)
  if (bareDie) {
    // A die term that reports neither `faces` nor a parseable formula.
    const rollImpl = dccRollCreateRollMock.getMockImplementation()
    dccRollCreateRollMock.mockImplementation((...args) => {
      const roll = rollImpl(...args)
      roll.dice[0] = { total: natural, options: {} }
      return roll
    })
  }
  const restore = withAutomate(true)
  const automateGet = gameSettingsGetMock.getMockImplementation()
  gameSettingsGetMock.mockImplementation((module, key) =>
    module === 'dcc' && key === 'strictCriticalHits' ? strict : automateGet(module, key))
  try {
    // noinspection JSCheckFunctionSignatures
    const actor = new DCCActor()
    if (agility !== null) {
      // Two-weapon rules apply to Player actors, as in DCCItem.prepareBaseData.
      actor.type = 'Player'
      actor.system.details.xp ??= { value: 0 }
      actor.system.abilities.agl.value = agility
    }
    if (sheetClass) actor.system.details.sheetClass = sheetClass
    return await actor.rollToHit(makeSimpleWeapon(weaponOverrides), options)
  } finally {
    restore()
    restoreRoll()
    Hooks.call = originalCall
  }
}

test('#977: crit 20 on a hook-bumped d16 (long range) crits only on 16, not 12–16', async () => {
  const miss = await rollToHitWith({ faces: 16, natural: 12, bumpTo: '1d16' })
  expect(miss.libResult.die).toBe('d16')
  expect(miss.crit).toBe(false)
  expect(miss.roll.dice[0].options.dcc.upperThreshold).toBe(16)

  const max = await rollToHitWith({ faces: 16, natural: 16, bumpTo: '1d16' })
  expect(max.crit).toBe(true)
})

test('#977: a warrior 19–20 range on a bumped d16 scales once, to 15–16', async () => {
  const fifteen = await rollToHitWith({ faces: 16, natural: 15, bumpTo: '1d16', weaponOverrides: { critRange: 19 } })
  expect(fifteen.crit).toBe(true)
  expect(fifteen.roll.dice[0].options.dcc.upperThreshold).toBe(15)

  const fourteen = await rollToHitWith({ faces: 16, natural: 14, bumpTo: '1d16', weaponOverrides: { critRange: 19 } })
  expect(fourteen.crit).toBe(false)
})

test('#977: a die changed outside the hook (roll dialog) still reaches the lib', async () => {
  // terms[0] stays 1d20, but Foundry evaluated a d24 — the lib must judge
  // the crit (and auto-hit) against the d24 that was rolled.
  const twentyThree = await rollToHitWith({ faces: 24, natural: 23 })
  expect(twentyThree.libResult.die).toBe('d24')
  expect(twentyThree.crit).toBe(false)
  expect(twentyThree.roll.dice[0].options.dcc.upperThreshold).toBe(24)

  const twentyFour = await rollToHitWith({ faces: 24, natural: 24 })
  expect(twentyFour.crit).toBe(true)
  expect(twentyFour.libResult.critSource).toBe('natural-max')
})

test('#977: the Agl 16-17 two-weapon max-die crit follows a changed die to its max face', async () => {
  const twoWeapon = { agility: 16, weaponOverrides: { twoWeaponPrimary: true, actionDie: '1d16' } }
  const sixteen = await rollToHitWith({ faces: 20, natural: 16, ...twoWeapon })
  expect(sixteen.crit).toBe(false)
  expect(sixteen.roll.dice[0].options.dcc.upperThreshold).toBe(20)

  // No target: the max face isn't an auto-hit on this row, so the crit
  // only counts if the attack hits.
  const twenty = await rollToHitWith({ faces: 20, natural: 20, ...twoWeapon })
  expect(twenty.crit).toBe(true)
  expect(twenty.autoHit).toBe(false)
  expect(twenty.critNeedsHit).toBe(true)
})

test('#977: with strict crits off, a d24 keeps the literal 20–24 range', async () => {
  const twenty = await rollToHitWith({ faces: 24, natural: 20, strict: false })
  expect(twenty.crit).toBe(true)
  expect(twenty.libResult.critSource).toBe('threat-range')
  expect(twenty.roll.dice[0].options.dcc.upperThreshold).toBe(20)

  const nineteen = await rollToHitWith({ faces: 24, natural: 19, strict: false })
  expect(nineteen.crit).toBe(false)
})

test('#977: with strict crits off, a smaller die crits only on its max face', async () => {
  const warrior = { critRange: 19 }
  const fifteen = await rollToHitWith({ faces: 16, natural: 15, bumpTo: '1d16', weaponOverrides: warrior, strict: false })
  expect(fifteen.crit).toBe(false)
  expect(fifteen.roll.dice[0].options.dcc.upperThreshold).toBe(16)

  const sixteen = await rollToHitWith({ faces: 16, natural: 16, bumpTo: '1d16', weaponOverrides: warrior, strict: false })
  expect(sixteen.crit).toBe(true)
})

test('#977: with strict crits off, a two-weapon hand that cannot crit still cannot crit', async () => {
  const offHand = await rollToHitWith({ faces: 16, natural: 16, agility: 16, weaponOverrides: { twoWeaponSecondary: true, actionDie: '1d16' }, strict: false })
  expect(offHand.crit).toBe(false)
  expect(offHand.roll.dice[0].options.dcc.upperThreshold).toBe(17)
})

test('#977: the multiple-action-dice override die scales the range in both modes', async () => {
  const warrior = { critRange: 18 }
  const options = { _actionDieFormula: '1d14' }
  // Strict: 18–20 is the top three faces, so 12–14 on the d14.
  const twelve = await rollToHitWith({ faces: 14, natural: 12, weaponOverrides: warrior, options })
  expect(twelve.libResult.die).toBe('d14')
  expect(twelve.crit).toBe(true)
  expect(twelve.roll.dice[0].options.dcc.upperThreshold).toBe(12)
  const eleven = await rollToHitWith({ faces: 14, natural: 11, weaponOverrides: warrior, options })
  expect(eleven.crit).toBe(false)

  // Off: 18 is capped at the d14's top face.
  const thirteen = await rollToHitWith({ faces: 14, natural: 13, weaponOverrides: warrior, options, strict: false })
  expect(thirteen.crit).toBe(false)
  const fourteen = await rollToHitWith({ faces: 14, natural: 14, weaponOverrides: warrior, options, strict: false })
  expect(fourteen.crit).toBe(true)
  expect(fourteen.roll.dice[0].options.dcc.upperThreshold).toBe(14)
})

test('#977: a die term without a readable size falls back to the formula die', async () => {
  // Off mode must still apply: 19 capped at the bumped d16's top face.
  const fifteen = await rollToHitWith({ faces: 16, natural: 15, bumpTo: '1d16', bareDie: true, weaponOverrides: { critRange: 19 }, strict: false })
  expect(fifteen.libResult.die).toBe('d16')
  expect(fifteen.crit).toBe(false)
  expect(fifteen.roll.dice[0].options.dcc.upperThreshold).toBe(16)
})

test('#977: an Agl ≤15 two-weapon hand never crits', async () => {
  for (const strict of [true, false]) {
    const max = await rollToHitWith({ faces: 24, natural: 24, agility: 14, weaponOverrides: { twoWeaponPrimary: true }, strict })
    expect(max.crit, `strict=${strict}`).toBe(false)
    expect(max.autoHit, `strict=${strict}`).toBe(true)
  }
})

test('#977: a d30 scales to the top faces when strict, keeps the number when not', async () => {
  const warrior = { critRange: 19 }
  const strict29 = await rollToHitWith({ faces: 30, natural: 29, weaponOverrides: warrior })
  expect(strict29.crit).toBe(true)
  const strict28 = await rollToHitWith({ faces: 30, natural: 28, weaponOverrides: warrior })
  expect(strict28.crit).toBe(false)

  const literal19 = await rollToHitWith({ faces: 30, natural: 19, weaponOverrides: warrior, strict: false })
  expect(literal19.crit).toBe(true)
  const literal18 = await rollToHitWith({ faces: 30, natural: 18, weaponOverrides: warrior, strict: false })
  expect(literal18.crit).toBe(false)
})

describe('target AC confirms the crit (#978)', () => {
  const targetWithAC = (ac) => ({ first: () => ({ actor: { system: { attributes: { ac: { value: ac } } } } }) })

  test('a threat-range roll that misses the target is a plain miss', async () => {
    const result = await rollToHitWith({ faces: 20, natural: 19, weaponOverrides: { critRange: 19 }, options: { targets: targetWithAC(25) } })
    expect(result.hitsTarget).toBe(false)
    expect(result.crit).toBe(false)
    expect(result.naturalCrit).toBe(false)
    expect(result.critNeedsHit).toBe(false)
  })

  test('a threat-range roll that hits the target is a confirmed crit', async () => {
    const result = await rollToHitWith({ faces: 20, natural: 19, weaponOverrides: { critRange: 19 }, options: { targets: targetWithAC(15) } })
    expect(result.hitsTarget).toBe(true)
    expect(result.crit).toBe(true)
    expect(result.naturalCrit).toBe(true)
    expect(result.critNeedsHit).toBe(false)
  })

  test('the hit test uses the Foundry total, not a lib total missing dialog edits', async () => {
    // The mocked roll totals the natural alone (19, as if the dialog dropped
    // the +2); the lib's own total would add the weapon's +2 and reach 21.
    // Against AC 20 the card's 19 misses, so the crit must not land.
    const result = await rollToHitWith({ faces: 20, natural: 19, weaponOverrides: { critRange: 19 }, options: { targets: targetWithAC(20) } })
    expect(result.hitsAc).toBe(19)
    expect(result.libResult.total).toBe(19)
    expect(result.hitsTarget).toBe(false)
    expect(result.crit).toBe(false)
  })

  test('with no target a threat-range crit still rolls but needs the hit', async () => {
    const result = await rollToHitWith({ faces: 20, natural: 19, weaponOverrides: { critRange: 19 } })
    expect(result.hitsTarget).toBeUndefined()
    expect(result.crit).toBe(true)
    expect(result.critNeedsHit).toBe(true)
    expect(result.naturalCrit).toBe(false)
  })

  test('a natural max is a confirmed crit with or without a target', async () => {
    const noTarget = await rollToHitWith({ faces: 20, natural: 20 })
    expect(noTarget.critNeedsHit).toBe(false)
    expect(noTarget.naturalCrit).toBe(true)
    const vsHighAC = await rollToHitWith({ faces: 20, natural: 20, options: { targets: targetWithAC(40) } })
    expect(vsHighAC.hitsTarget).toBe(true)
    expect(vsHighAC.crit).toBe(true)
  })

  test('a natural max on a reduced die auto-hits', async () => {
    const result = await rollToHitWith({ faces: 16, natural: 16, options: { targets: targetWithAC(40) } })
    expect(result.autoHit).toBe(true)
    expect(result.hitsTarget).toBe(true)
  })

  test('a backstab that misses does not auto-crit', async () => {
    const miss = await rollToHitWith({ faces: 20, natural: 5, options: { backstab: true, targets: targetWithAC(25) } })
    expect(miss.crit).toBe(false)
    const hit = await rollToHitWith({ faces: 20, natural: 15, options: { backstab: true, targets: targetWithAC(10) } })
    expect(hit.crit).toBe(true)
    expect(hit.libResult.critSource).toBe('backstab-auto')
  })

  test('a backstab with no target needs the hit', async () => {
    const result = await rollToHitWith({ faces: 20, natural: 5, options: { backstab: true } })
    expect(result.crit).toBe(true)
    expect(result.critNeedsHit).toBe(true)
  })

  test('a card total above the lib total turns a miss into a confirmed crit', async () => {
    // e.g. a hook adds +1d4 the lib never sees: the mocked roll totals the
    // natural (15) while the lib's own total applies the weapon's -5 (10).
    // Against AC 14 the card's 15 hits, so the threat-range 15 crits.
    const result = await rollToHitWith({ faces: 20, natural: 15, weaponOverrides: { toHit: '-5', critRange: 15 }, options: { targets: targetWithAC(14) } })
    expect(result.hitsAc).toBe(15)
    expect(result.libResult.total).toBe(15)
    expect(result.hitsTarget).toBe(true)
    expect(result.crit).toBe(true)
    expect(result.critNeedsHit).toBe(false)
  })

  test("a target whose AC can't be read is treated like no target", async () => {
    const unreadable = { first: () => ({ actor: { system: { attributes: { ac: { value: '' } } } } }) }
    const result = await rollToHitWith({ faces: 20, natural: 19, weaponOverrides: { critRange: 19 }, options: { targets: unreadable } })
    expect(result.hitsTarget).toBeUndefined()
    expect(result.crit).toBe(true)
    expect(result.critNeedsHit).toBe(true)
  })

  test('strict crits off: a literal-range 20 on a d24 that misses is not a crit', async () => {
    const miss = await rollToHitWith({ faces: 24, natural: 20, bumpTo: '1d24', strict: false, options: { targets: targetWithAC(40) } })
    expect(miss.hitsTarget).toBe(false)
    expect(miss.crit).toBe(false)
    const hit = await rollToHitWith({ faces: 24, natural: 20, bumpTo: '1d24', strict: false, options: { targets: targetWithAC(10) } })
    expect(hit.hitsTarget).toBe(true)
    expect(hit.crit).toBe(true)
  })

  test('a fumble misses whatever the AC', async () => {
    const result = await rollToHitWith({ faces: 20, natural: 1, options: { targets: targetWithAC(1) } })
    expect(result.fumble).toBe(true)
    expect(result.hitsTarget).toBe(false)
  })
})

describe('two-weapon crit rules from the lib (#996)', () => {
  const targetWithAC = (ac) => ({ first: () => ({ actor: { system: { attributes: { ac: { value: ac } } } } }) })
  const agl16Primary = { agility: 16, weaponOverrides: { twoWeaponPrimary: true, actionDie: '1d16[2w-primary]', toHit: '+0' } }

  test('Agl 16-17 primary: a natural max that misses AC is neither a hit nor a crit', async () => {
    const result = await rollToHitWith({ faces: 16, natural: 16, ...agl16Primary, options: { targets: targetWithAC(20) } })
    expect(result.autoHit).toBe(false)
    expect(result.hitsTarget).toBe(false)
    expect(result.crit).toBe(false)
  })

  test('Agl 16-17 primary: with no target a natural max crit is unconfirmed', async () => {
    const result = await rollToHitWith({ faces: 16, natural: 16, ...agl16Primary })
    expect(result.crit).toBe(true)
    expect(result.autoHit).toBe(false)
    expect(result.critNeedsHit).toBe(true)
    // Not a natural crit until it hits, so no Fleeting Luck yet (#978).
    expect(result.naturalCrit).toBe(false)
  })

  test('Agl 16-17 primary: a natural max that beats AC crits', async () => {
    const result = await rollToHitWith({ faces: 16, natural: 16, ...agl16Primary, options: { targets: targetWithAC(12) } })
    expect(result.hitsTarget).toBe(true)
    expect(result.crit).toBe(true)
    expect(result.naturalCrit).toBe(true)
    expect(result.libResult.critSource).toBe('natural-max')
  })

  test('Agl 16-17 primary: an improved range below the max face does not crit', async () => {
    const result = await rollToHitWith({ faces: 16, natural: 15, agility: 16, weaponOverrides: { twoWeaponPrimary: true, actionDie: '1d16[2w-primary]', critRange: 19 } })
    expect(result.crit).toBe(false)
    expect(result.roll.dice[0].options.dcc.upperThreshold).toBe(16)
  })

  test('Agl 18+ primary keeps an improved crit range', async () => {
    const result = await rollToHitWith({ faces: 20, natural: 19, agility: 18, weaponOverrides: { twoWeaponPrimary: true, critRange: 19 } })
    expect(result.crit).toBe(true)
    expect(result.roll.dice[0].options.dcc.upperThreshold).toBe(19)
  })

  test('halfling off-hand: a natural max auto-hits and crits whatever the AC', async () => {
    const result = await rollToHitWith({ faces: 16, natural: 16, agility: 10, sheetClass: 'Halfling', weaponOverrides: { twoWeaponSecondary: true, actionDie: '1d16[2w-off-hand]' }, options: { targets: targetWithAC(30) } })
    expect(result.autoHit).toBe(true)
    expect(result.hitsTarget).toBe(true)
    expect(result.crit).toBe(true)
  })

  test('an NPC ignores two-weapon flags, as its weapon die does', async () => {
    const result = await rollToHitWith({ faces: 20, natural: 20, weaponOverrides: { twoWeaponSecondary: true } })
    expect(result.crit).toBe(true)
  })
})

describe('a Mighty Deed needs the attack to hit (#1018)', () => {
  const targetWithAC = (ac) => ({ first: () => ({ actor: { system: { attributes: { ac: { value: ac } } } } }) })

  /** L1 warrior (+1d3 deed die) attack with fixed action-die and deed-die naturals. */
  async function deedAttack (d20Natural, deedNatural, options = {}) {
    const restore = withAutomate(true)
    const restoreRoll = withDeedDiceRoll(d20Natural, deedNatural)
    try {
      // noinspection JSCheckFunctionSignatures
      const actor = new DCCActor()
      actor.system.details.attackBonus = '+1d3'
      return await actor.rollToHit(makeSimpleWeapon({ toHit: '+1d3+0' }), options)
    } finally {
      restoreRoll()
      restore()
    }
  }

  test('a 3+ deed that hits the target succeeds', async () => {
    const result = await deedAttack(15, 3, { targets: targetWithAC(10) })
    expect(result.deedSucceed).toBe(true)
    expect(result.deedNeedsHit).toBe(false)
  })

  test('a 3+ deed that misses the target fails', async () => {
    const result = await deedAttack(5, 3, { targets: targetWithAC(20) })
    expect(result.hitsTarget).toBe(false)
    expect(result.deedSucceed).toBe(false)
    expect(result.deedNeedsHit).toBe(false)
  })

  test('a 3+ deed on a fumble fails, even with no target', async () => {
    const result = await deedAttack(1, 3)
    expect(result.fumble).toBe(true)
    expect(result.deedSucceed).toBe(false)
  })

  test('a 3+ deed with no target still shows, noting it needs a hit', async () => {
    const result = await deedAttack(10, 3)
    expect(result.deedSucceed).toBe(true)
    expect(result.deedNeedsHit).toBe(true)
  })

  test('a natural max always hits, so its deed needs no note', async () => {
    const result = await deedAttack(20, 3)
    expect(result.deedSucceed).toBe(true)
    expect(result.deedNeedsHit).toBe(false)
  })
})
