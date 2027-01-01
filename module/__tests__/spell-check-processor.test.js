/**
 * Unit coverage for `processSpellCheck` extracted from `module/dcc.js`
 * into `module/spell-check-processor.mjs`.
 *
 * The function consumes a small surface of Foundry globals (`game`,
 * `ChatMessage`, `Roll`, `foundry.dice.terms.*`) plus the `game.dcc.*`
 * registry (`SpellResult`, `FleetingLuck`). All are stubbed per-test
 * so each branch can be exercised as a pure function without booting
 * Foundry. Pattern mirrors `module/__tests__/macros.test.js` and
 * `module/__tests__/settings-table-hooks.test.js`.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { processSpellCheck } from '../spell-check-processor.mjs'

const savedGlobals = {}

function snapshotGlobals () {
  savedGlobals.game = globalThis.game
  savedGlobals.ChatMessage = globalThis.ChatMessage
  savedGlobals.foundry = globalThis.foundry
  savedGlobals.Roll = globalThis.Roll
}

function restoreGlobals () {
  globalThis.game = savedGlobals.game
  globalThis.ChatMessage = savedGlobals.ChatMessage
  globalThis.foundry = savedGlobals.foundry
  globalThis.Roll = savedGlobals.Roll
}

function makeRoll ({ natural = 10, total = null, evaluated = true } = {}) {
  const effectiveTotal = total === null ? natural + 5 : total
  const roll = {
    _evaluated: evaluated,
    _total: effectiveTotal,
    _formula: '1d20+5',
    get total () { return this._total },
    dice: [{ total: natural }],
    terms: [{
      results: [{ result: natural }],
      _total: natural
    }],
    evaluate: vi.fn(async function () { this._evaluated = true }),
    toMessage: vi.fn(async function () { return { id: 'msg' } }),
    render: vi.fn(async () => '<div class="dice-roll"></div>')
  }
  return roll
}

function installFoundryStubs ({
  addChatMessage = vi.fn(),
  updateFlags = vi.fn(),
  getSpeaker = vi.fn(() => ({ alias: 'Probe' })),
  localize = (key) => key,
  settings = { automateWizardSpellLoss: false, automateClericDisapproval: false },
  patronTaintRoll = { total: 50 }
} = {}) {
  globalThis.game = {
    i18n: { localize, format: (key, data) => `${key} ${JSON.stringify(data)}` },
    settings: {
      get: vi.fn((scope, key) => settings[key])
    },
    dcc: {
      SpellResult: { addChatMessage },
      FleetingLuck: { updateFlags }
    }
  }
  globalThis.ChatMessage = { getSpeaker }
  globalThis.foundry = {
    dice: {
      terms: {
        OperatorTerm: class { constructor (opts) { Object.assign(this, opts) } },
        NumericTerm: class { constructor (opts) { Object.assign(this, opts) } }
      }
    }
  }
  globalThis.Roll = class {
    constructor (formula) {
      this.formula = formula
      this._evaluated = false
      this.total = patronTaintRoll.total
    }

    async evaluate () { this._evaluated = true }
  }
  return { addChatMessage, updateFlags, getSpeaker }
}

beforeEach(() => {
  snapshotGlobals()
})

afterEach(() => {
  restoreGlobals()
  vi.restoreAllMocks()
})

describe('processSpellCheck — roll evaluation + forceCrit', () => {
  test('evaluates the roll if not already evaluated', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 10, evaluated: false })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll })

    expect(roll.evaluate).toHaveBeenCalled()
    expect(stubs.updateFlags).toHaveBeenCalled()
  })

  test('forceCrit rewrites natural roll to 20 and recalculates total', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 7, total: 12 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll, forceCrit: true })

    expect(roll.terms[0].results[0].result).toBe(20)
    expect(roll.terms[0]._total).toBe(20)
    // Original total 12 + (20 - 7) = 25
    expect(roll._total).toBe(25)
  })

  test('forceCrit is a no-op when natural roll is already 1 (preserves fumble)', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 1, total: 6 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll, forceCrit: true })

    expect(roll.terms[0].results[0].result).toBe(1)
    expect(roll._total).toBe(6)
  })
})

describe('processSpellCheck — natural fumble / crit detection', () => {
  test('natural 1 with no rollTable sets fumble HTML on flags', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 1, total: 3 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll })

    expect(stubs.updateFlags).toHaveBeenCalledTimes(1)
    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckFumbleNoTable')
    expect(flags['dcc.RollType']).toBe('SpellCheck')
    expect(flags['dcc.isSpellCheck']).toBe(true)
    expect(flags['dcc.isSkillCheck']).toBe(true)
  })

  test('natural 20 on a Player with no rollTable sets crit HTML on flags', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 20, total: 25 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll })

    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckCritNoTable')
  })

  test('natural 20 on an NPC does NOT set crit (Player-only rule)', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 20, total: 25 })
    const actor = { type: 'NPC', system: { class: {}, details: { level: { value: 3 } } } }

    await processSpellCheck(actor, { roll })

    const flags = stubs.updateFlags.mock.calls[0][0]
    // Success threshold for level 1 (no item) is 12; 25 >= 12 → success HTML, not crit.
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckSuccessNoTable')
    expect(flags['dcc.spellResult']).not.toContain('DCC.SpellCheckCritNoTable')
  })

  test('successful no-table roll emits the success indicator', async () => {
    const stubs = installFoundryStubs()
    // level 1 success threshold is 10 + 2 = 12.
    const roll = makeRoll({ natural: 15, total: 18 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll })

    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckSuccessNoTable')
  })

  test('failed no-table roll emits the failure indicator', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 5, total: 8 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll })

    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckFailureNoTable')
  })
})

describe('processSpellCheck — spell-level threshold (#979)', () => {
  test('a level-3 spell totalling 14 shows the failure indicator', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 9, total: 14 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 3 } } } }
    const item = { id: 'spell3', system: { level: 3 } }

    await processSpellCheck(actor, { roll, item })

    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckFailureNoTable')
  })

  test('a level-0 spell uses the level-1 threshold (11 fails)', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 9, total: 11 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }
    const item = { id: 'spell0', system: { level: 0 } }

    await processSpellCheck(actor, { roll, item })

    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckFailureNoTable')
  })

  test('a level-3 spell totalling 16 shows the success indicator', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 11, total: 16 })
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 3 } } } }
    const item = { id: 'spell3', system: { level: 3 } }

    await processSpellCheck(actor, { roll, item })

    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckSuccessNoTable')
  })
})

describe('processSpellCheck — rollTable branch', () => {
  test('non-crit non-fumble looks up table by roll.total', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 12, total: 17 })
    const rollTable = {
      getResultsForRoll: vi.fn(() => [{ text: 'middling result' }])
    }
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll, rollTable })

    expect(rollTable.getResultsForRoll).toHaveBeenCalledWith(17)
    expect(stubs.addChatMessage).toHaveBeenCalledTimes(1)
    const [passedRoll, passedTable, passedResult, opts] = stubs.addChatMessage.mock.calls[0]
    expect(passedRoll).toBe(roll)
    expect(passedTable).toBe(rollTable)
    expect(passedResult).toEqual([{ text: 'middling result' }])
    expect(opts.crit).toBe(false)
    expect(opts.fumble).toBe(false)
  })

  test.each([
    { total: -1, row: 'lowest' },
    { total: 45, row: 'highest' }
  ])('a total of $total, off the end of the table, reads the $row row (#980)', async ({ total, row }) => {
    const stubs = installFoundryStubs()
    const rows = [
      { text: 'lowest', range: [1, 11] },
      { text: 'highest', range: [12, 32] }
    ]
    const rollTable = {
      results: new Map(rows.map(r => [r.text, r])),
      getResultsForRoll: n => rows.filter(r => n >= r.range[0] && n <= r.range[1])
    }
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll: makeRoll({ natural: 2, total }), rollTable })

    expect(stubs.addChatMessage.mock.calls[0][2].map(r => r.text)).toEqual([row])
  })

  test('natural 1 with rollTable forces lookup of row 1', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 1, total: 4 })
    const rollTable = {
      getResultsForRoll: vi.fn(() => [{ text: 'fumble row' }])
    }
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 3 } } } }

    await processSpellCheck(actor, { roll, rollTable })

    expect(rollTable.getResultsForRoll).toHaveBeenLastCalledWith(1)
  })

  test('natural 20 on a Player with rollTable boosts result lookup by level and mutates the roll', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 20, total: 28 })
    const rollTable = {
      getResultsForRoll: vi.fn(() => [{ text: 'crit row' }])
    }
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 4 } } } }

    await processSpellCheck(actor, { roll, rollTable })

    // Final lookup uses roll.total + level = 28 + 4 = 32.
    expect(rollTable.getResultsForRoll).toHaveBeenLastCalledWith(32)
    // Roll mutated to reflect the +level adjustment.
    expect(roll._total).toBe(32)
    expect(roll._formula).toBe('1d20+5 + 4')
    expect(roll.terms.length).toBe(3) // original term + OperatorTerm + NumericTerm
    expect(roll.terms[1]).toMatchObject({ operator: '+' })
    expect(roll.terms[2]).toMatchObject({ number: 4 })
  })

  test('string level on a crit is coerced via parseInt (no string concat)', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 20, total: 26 })
    const rollTable = {
      getResultsForRoll: vi.fn(() => [{ text: 'crit row' }])
    }
    // Level value as STRING — this is the spell-check-crit.test.js scenario.
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: '3' } } } }

    await processSpellCheck(actor, { roll, rollTable })

    // 26 + 3 = 29 (not "263" string-concat).
    expect(rollTable.getResultsForRoll).toHaveBeenLastCalledWith(29)
    expect(roll._total).toBe(29)
  })

  test('passes flavor + messageData speaker into SpellResult.addChatMessage when no item', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 10, total: 15 })
    const rollTable = {
      getResultsForRoll: vi.fn(() => [{ text: 'row' }])
    }
    const actor = { type: 'Player', system: { class: {}, details: { level: { value: 1 } } } }

    await processSpellCheck(actor, { roll, rollTable, flavor: 'My Spell' })

    const opts = stubs.addChatMessage.mock.calls[0][3]
    expect(opts.messageData.flavor).toBe('My Spell')
    expect(opts.messageData.speaker).toEqual({ alias: 'Probe' })
    expect(stubs.getSpeaker).toHaveBeenCalledWith({ actor })
  })
})

describe('processSpellCheck — cleric disapproval auto-failure (#874)', () => {
  const makeClericItem = (id = 'c1') => ({
    id,
    name: 'Paralysis',
    system: { level: 1, config: { castingMode: 'cleric' }, associatedPatron: '' },
    update: vi.fn()
  })
  const makeCleric = (disapproval) => ({
    type: 'Player',
    system: { class: { disapproval }, details: { level: { value: 6 } } },
    classId: 'cleric',
    rollDisapproval: vi.fn(),
    applyDisapproval: vi.fn()
  })

  test('natural roll inside disapproval range shows the failure row even when the total succeeds', async () => {
    const stubs = installFoundryStubs()
    // Natural 4 + 8 = 12 — would hit the 12-13 success row, but range 4 auto-fails per RAW
    const roll = makeRoll({ natural: 4, total: 12 })
    const rollTable = { getResultsForRoll: vi.fn(() => [{ text: 'row' }]) }
    const actor = makeCleric(4)

    await processSpellCheck(actor, { roll, rollTable, item: makeClericItem() })

    expect(rollTable.getResultsForRoll).toHaveBeenLastCalledWith(1)
    const opts = stubs.addChatMessage.mock.calls[0][3]
    expect(opts.disapprovalFailure).toBe(true)
    expect(opts.fumble).toBe(false)
  })

  test('natural roll just outside the disapproval range keeps the total-based row', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 5, total: 13 })
    const rollTable = { getResultsForRoll: vi.fn(() => [{ text: 'row' }]) }
    const actor = makeCleric(4)

    await processSpellCheck(actor, { roll, rollTable, item: makeClericItem() })

    expect(rollTable.getResultsForRoll).toHaveBeenLastCalledWith(13)
    expect(stubs.addChatMessage.mock.calls[0][3].disapprovalFailure).toBe(false)
  })

  test('wizard casts never auto-fail from the disapproval field', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 4, total: 12 })
    const rollTable = { getResultsForRoll: vi.fn(() => [{ text: 'row' }]) }
    const item = {
      id: 'w1',
      name: 'Magic Missile',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: { class: { disapproval: 4 }, details: { level: { value: 6 } } },
      classId: 'wizard',
      loseSpell: vi.fn()
    }

    await processSpellCheck(actor, { roll, rollTable, item })

    expect(rollTable.getResultsForRoll).toHaveBeenLastCalledWith(12)
    expect(stubs.addChatMessage.mock.calls[0][3].disapprovalFailure).toBe(false)
  })

  test('a would-be crit inside the disapproval range is an automatic failure, not a crit', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 20, total: 28 })
    const rollTable = { getResultsForRoll: vi.fn(() => [{ text: 'row' }]) }
    const actor = makeCleric(20)

    await processSpellCheck(actor, { roll, rollTable, item: makeClericItem() })

    expect(rollTable.getResultsForRoll).toHaveBeenLastCalledWith(1)
    const opts = stubs.addChatMessage.mock.calls[0][3]
    expect(opts.crit).toBe(false)
    expect(opts.disapprovalFailure).toBe(true)
  })

  test('no-table branch emits the disapproval auto-failure verdict', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 4, total: 12 })
    const actor = makeCleric(4)

    await processSpellCheck(actor, { roll, item: makeClericItem() })

    const flags = stubs.updateFlags.mock.calls[0][0]
    expect(flags['dcc.spellResult']).toContain('DCC.SpellCheckDisapprovalFailure')
  })

  test('automation ON: auto-failure triggers rollDisapproval and applyDisapproval despite the successful total', async () => {
    installFoundryStubs({ settings: { automateClericDisapproval: true } })
    const roll = makeRoll({ natural: 4, total: 12 })
    const rollTable = { getResultsForRoll: vi.fn(() => [{ text: 'row' }]) }
    const actor = makeCleric(4)

    await processSpellCheck(actor, { roll, rollTable, item: makeClericItem() })

    expect(actor.rollDisapproval).toHaveBeenCalledWith(4, { disapprovalRange: 4 })
    expect(actor.applyDisapproval).toHaveBeenCalled()
  })
})

describe('processSpellCheck — casting-mode side effects', () => {
  test('wizard automation OFF does NOT call loseSpell on failure', async () => {
    installFoundryStubs({ settings: { automateWizardSpellLoss: false } })
    const roll = makeRoll({ natural: 5, total: 8 })
    const loseSpell = vi.fn()
    const item = {
      id: 'i1',
      name: 'Magic Missile',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: { class: {}, details: { level: { value: 1 } } },
      classId: 'wizard',
      loseSpell
    }

    await processSpellCheck(actor, { roll, item })

    expect(loseSpell).not.toHaveBeenCalled()
    expect(item.update).toHaveBeenCalledWith({ 'system.lastResult': 8 })
  })

  test('wizard automation ON calls loseSpell when roll fails the threshold', async () => {
    installFoundryStubs({ settings: { automateWizardSpellLoss: true } })
    const roll = makeRoll({ natural: 4, total: 7 })
    const loseSpell = vi.fn()
    const item = {
      id: 'i2',
      name: 'Magic Missile',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: { class: {}, details: { level: { value: 1 } } },
      classId: 'wizard',
      loseSpell
    }

    await processSpellCheck(actor, { roll, item })

    // 7 < 12 = failure → loseSpell fires.
    expect(loseSpell).toHaveBeenCalledWith(item, {})
  })

  test('wizard automation ON loses the spell on a natural 1 even when the total clears the threshold (#979)', async () => {
    installFoundryStubs({ settings: { automateWizardSpellLoss: true } })
    const roll = makeRoll({ natural: 1, total: 25 })
    const loseSpell = vi.fn()
    const item = {
      id: 'i3',
      name: 'Magic Missile',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: { class: {}, details: { level: { value: 1 } } },
      classId: 'wizard',
      loseSpell
    }

    await processSpellCheck(actor, { roll, item })

    expect(loseSpell).toHaveBeenCalledWith(item, {})
  })

  test('cleric automation ON with naturalRoll inside disapproval range triggers rollDisapproval + applyDisapproval', async () => {
    installFoundryStubs({ settings: { automateClericDisapproval: true } })
    const roll = makeRoll({ natural: 1, total: 5 })
    const rollDisapproval = vi.fn()
    const applyDisapproval = vi.fn()
    const item = {
      id: 'i3',
      name: 'Cure Light Wounds',
      system: { level: 1, config: { castingMode: 'cleric' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: { class: { disapproval: 2 }, details: { level: { value: 1 } } },
      classId: 'cleric',
      rollDisapproval,
      applyDisapproval
    }

    await processSpellCheck(actor, { roll, item })

    expect(rollDisapproval).toHaveBeenCalledWith(1, { disapprovalRange: 2 })
    // After disapproval, success forced to false → applyDisapproval also called.
    expect(applyDisapproval).toHaveBeenCalled()
  })

  test('cleric automation ON, naturalRoll outside disapproval range AND failed cast still applies disapproval', async () => {
    installFoundryStubs({ settings: { automateClericDisapproval: true } })
    const roll = makeRoll({ natural: 8, total: 8 })
    const rollDisapproval = vi.fn()
    const applyDisapproval = vi.fn()
    const item = {
      id: 'i4',
      name: 'Bless',
      system: { level: 1, config: { castingMode: 'cleric' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: { class: { disapproval: 2 }, details: { level: { value: 1 } } },
      classId: 'cleric',
      rollDisapproval,
      applyDisapproval
    }

    await processSpellCheck(actor, { roll, item })

    expect(rollDisapproval).not.toHaveBeenCalled()
    // 8 < 12 threshold → still a failure → applyDisapproval fires.
    expect(applyDisapproval).toHaveBeenCalled()
  })

  test('no-item cleric path infers cleric castingMode from actor.classId', async () => {
    installFoundryStubs({ settings: { automateClericDisapproval: true } })
    const roll = makeRoll({ natural: 2, total: 6 })
    const rollDisapproval = vi.fn()
    const applyDisapproval = vi.fn()
    const actor = {
      type: 'Player',
      system: { class: { disapproval: 3 }, details: { level: { value: 1 } } },
      classId: 'cleric',
      rollDisapproval,
      applyDisapproval
    }

    await processSpellCheck(actor, { roll })

    expect(rollDisapproval).toHaveBeenCalledWith(2, { disapprovalRange: 3 })
  })
})

describe('processSpellCheck — patron taint branch', () => {
  test('actor with patron casting a Patron-named spell rolls 1d100 and updates patronTaintChance', async () => {
    installFoundryStubs({ patronTaintRoll: { total: 50 } })
    const roll = makeRoll({ natural: 12, total: 17 })
    const item = {
      id: 'i5',
      name: 'Invoke Patron',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: {
        class: { patron: 'Bobugbubilz', patronTaintChance: '1%' },
        details: { level: { value: 1 } }
      },
      classId: 'wizard',
      loseSpell: vi.fn(),
      update: vi.fn()
    }

    await processSpellCheck(actor, { roll, item, rollTable: { getResultsForRoll: vi.fn(() => []) } })

    // currentChance=1, newChance=2 → "2%" persisted.
    expect(actor.update).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '2%' })
  })

  test('actor without patron does NOT update patronTaintChance even on Patron-named spell', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 10, total: 15 })
    const item = {
      id: 'i6',
      name: 'Invoke Patron',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: {
        class: { /* no patron field */ },
        details: { level: { value: 1 } }
      },
      classId: 'wizard',
      loseSpell: vi.fn(),
      update: vi.fn()
    }

    await processSpellCheck(actor, { roll, item, rollTable: { getResultsForRoll: vi.fn(() => []) } })

    expect(actor.update).not.toHaveBeenCalledWith(expect.objectContaining({ 'system.class.patronTaintChance': expect.anything() }))
  })

  test('patronTaint object is forwarded into SpellResult.addChatMessage', async () => {
    const stubs = installFoundryStubs({ patronTaintRoll: { total: 1 } })
    const roll = makeRoll({ natural: 10, total: 15 })
    const item = {
      id: 'i7',
      name: 'Invoke Patron',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const rollTable = { getResultsForRoll: vi.fn(() => []) }
    const actor = {
      type: 'Player',
      system: {
        class: { patron: 'Sezrekan', patronTaintChance: '5%' },
        details: { level: { value: 1 } }
      },
      classId: 'wizard',
      loseSpell: vi.fn(),
      update: vi.fn()
    }

    await processSpellCheck(actor, { roll, item, rollTable })

    const opts = stubs.addChatMessage.mock.calls[0][3]
    expect(opts.patronTaint).not.toBeNull()
    // 1 <= 5 → tainted, and the chance resets to 1% (#981)
    expect(opts.patronTaint.tainted).toBe(true)
    expect(opts.patronTaint.oldChance).toBe(5)
    expect(opts.patronTaint.newChance).toBe(1)
    expect(opts.patronTaint.roll).toBe(1)
    expect(actor.update).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '1%' })
  })

  test('acquiring taint rolls the patron taint table (#981)', async () => {
    // Every stub Roll totals 1: the d100 acquires and the d6 lands on row 1
    const stubs = installFoundryStubs({ patronTaintRoll: { total: 1 } })
    globalThis.game.tables = [{
      name: 'Patron Taint: Sezrekan',
      results: [
        { range: [1, 1], description: 'Taint row one' },
        { range: [2, 6], description: 'Taint row two' }
      ]
    }]
    const roll = makeRoll({ natural: 10, total: 15 })
    const item = {
      id: 'i9',
      name: 'Patron Bond',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: {
        class: { patron: 'Sezrekan', patronTaintChance: '3%' },
        details: { level: { value: 1 } }
      },
      classId: 'wizard',
      loseSpell: vi.fn(),
      update: vi.fn()
    }

    await processSpellCheck(actor, { roll, item, rollTable: { getResultsForRoll: vi.fn(() => []) } })

    const opts = stubs.addChatMessage.mock.calls[0][3]
    expect(opts.patronTaint.manifestation).toBe('Taint row one')
    expect(opts.patronTaint.description).toContain('Taint row one')
  })

  test('a missed taint check raises the chance by 1%', async () => {
    const stubs = installFoundryStubs({ patronTaintRoll: { total: 60 } })
    const roll = makeRoll({ natural: 10, total: 15 })
    const item = {
      id: 'i10',
      name: 'Magic Missile',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: 'Sezrekan' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: {
        class: { patron: 'Sezrekan', patronTaintChance: '4%' },
        details: { level: { value: 1 } }
      },
      classId: 'wizard',
      loseSpell: vi.fn(),
      update: vi.fn()
    }

    await processSpellCheck(actor, { roll, item, rollTable: { getResultsForRoll: vi.fn(() => []) } })

    const opts = stubs.addChatMessage.mock.calls[0][3]
    expect(opts.patronTaint).toMatchObject({ tainted: false, oldChance: 4, newChance: 5, manifestation: '' })
    expect(actor.update).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '5%' })
  })

  test('NPCs do not roll patron taint (#981)', async () => {
    const stubs = installFoundryStubs({ patronTaintRoll: { total: 1 } })
    const roll = makeRoll({ natural: 10, total: 15 })
    const item = {
      id: 'i11',
      name: 'Invoke Patron',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'NPC',
      system: {
        class: { patron: 'Sezrekan', patronTaintChance: '5%' },
        details: { level: { value: 1 } }
      },
      loseSpell: vi.fn(),
      update: vi.fn()
    }

    await processSpellCheck(actor, { roll, item, rollTable: { getResultsForRoll: vi.fn(() => []) } })

    expect(stubs.addChatMessage.mock.calls[0][3].patronTaint).toBeNull()
    expect(actor.update).not.toHaveBeenCalledWith(expect.objectContaining({ 'system.class.patronTaintChance': expect.anything() }))
  })
})

describe('processSpellCheck — patron taint without a results table or with failures', () => {
  function taintActor (chance = '5%') {
    return {
      type: 'Player',
      system: {
        class: { patron: 'Sezrekan', patronTaintChance: chance },
        details: { level: { value: 1 } }
      },
      classId: 'wizard',
      loseSpell: vi.fn(),
      update: vi.fn()
    }
  }
  function patronItem () {
    return {
      id: 'i12',
      name: 'Invoke Patron',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
  }

  test('acquisition with no results table still reports the taint and reset in chat', async () => {
    installFoundryStubs({ patronTaintRoll: { total: 1 } })
    const roll = makeRoll({ natural: 10, total: 15 })
    const actor = taintActor()

    await processSpellCheck(actor, { roll, item: patronItem(), rollTable: null })

    expect(actor.update).toHaveBeenCalledWith({ 'system.class.patronTaintChance': '1%' })
    const content = roll.toMessage.mock.calls[0][0].content
    expect(content).toContain('DCC.PatronTaint')
    expect(content).toContain('DCC.PatronTaintChanceReset')
    expect(content).toContain('1%')
  })

  test('acquisition with no taint table leaves the manifestation empty', async () => {
    const stubs = installFoundryStubs({ patronTaintRoll: { total: 1 } })
    const roll = makeRoll({ natural: 10, total: 15 })

    await processSpellCheck(taintActor(), { roll, item: patronItem(), rollTable: { getResultsForRoll: vi.fn(() => []) } })

    const taint = stubs.addChatMessage.mock.calls[0][3].patronTaint
    expect(taint.manifestation).toBe('')
    expect(taint.description).toBe('<strong>DCC.PatronTaintChance!</strong>')
  })

  test('suppressPatronTaint skips the check entirely', async () => {
    const stubs = installFoundryStubs({ patronTaintRoll: { total: 1 } })
    const roll = makeRoll({ natural: 10, total: 15 })
    const actor = taintActor()

    await processSpellCheck(actor, { roll, item: patronItem(), rollTable: { getResultsForRoll: vi.fn(() => []) }, suppressPatronTaint: true })

    expect(stubs.addChatMessage.mock.calls[0][3].patronTaint).toBeNull()
    expect(actor.update).not.toHaveBeenCalledWith(expect.objectContaining({ 'system.class.patronTaintChance': expect.anything() }))
  })

  test('a failing taint step still renders the spell result', async () => {
    const stubs = installFoundryStubs({ patronTaintRoll: { total: 50 } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const roll = makeRoll({ natural: 10, total: 15 })
    const actor = taintActor()
    actor.update = vi.fn(async () => { throw new Error('not permitted') })

    await processSpellCheck(actor, { roll, item: patronItem(), rollTable: { getResultsForRoll: vi.fn(() => []) } })

    expect(stubs.addChatMessage).toHaveBeenCalled()
    expect(stubs.addChatMessage.mock.calls[0][3].patronTaint).toBeNull()
  })
})

describe('processSpellCheck — item lastResult update', () => {
  test('writes roll.total back to item.system.lastResult after a successful cast', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 15, total: 19 })
    const item = {
      id: 'i8',
      name: 'Magic Missile',
      system: { level: 1, config: { castingMode: 'wizard' }, associatedPatron: '' },
      update: vi.fn()
    }
    const actor = {
      type: 'Player',
      system: { class: {}, details: { level: { value: 1 } } },
      classId: 'wizard',
      loseSpell: vi.fn()
    }

    await processSpellCheck(actor, { roll, item })

    expect(item.update).toHaveBeenCalledWith({ 'system.lastResult': 19 })
  })

  test('no item passed → no lastResult update attempted', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 10, total: 15 })
    const actor = {
      type: 'Player',
      system: { class: {}, details: { level: { value: 1 } } },
      classId: 'wizard'
    }

    await processSpellCheck(actor, { roll })

    expect(stubs.updateFlags).toHaveBeenCalledTimes(1)
    expect(roll.toMessage).toHaveBeenCalledTimes(1)
  })
})

// Multiple-action-dice "Action N of M" line (#857). `DCCItem.rollSpellCheck`
// supplies it; it is optional, so callers that never set it — including sibling
// content modules using this stable API — must be unaffected.
// Crit/fumble follow the die actually rolled, not a hardcoded 20 (#857). The
// multiple-action-dice override can hand this path a smaller action die, on which
// a natural 20 is unrollable — a hardcoded threshold made a crit impossible.
describe('processSpellCheck — crit threshold follows the rolled die', () => {
  const actor = () => ({
    type: 'Player',
    name: 'Probe',
    system: { class: {}, details: { level: { value: 3 } } },
    classId: 'wizard',
    loseSpell: vi.fn()
  })

  const rollWithFaces = (faces, natural) => {
    const roll = makeRoll({ natural, total: natural + 5 })
    roll.dice = [{ total: natural, faces }]
    return roll
  }

  test('a natural max on a d14 action die is a crit', async () => {
    const stubs = installFoundryStubs()
    const roll = rollWithFaces(14, 14)
    const rollTable = { getResultsForRoll: vi.fn(() => [{ _id: 'r1' }]), displayRoll: true }

    await processSpellCheck(actor(), { roll, rollTable })

    expect(stubs.addChatMessage).toHaveBeenCalledWith(
      roll, rollTable, expect.anything(), expect.objectContaining({ crit: true })
    )
  })

  test('a natural 20 is still the crit on a d20', async () => {
    const stubs = installFoundryStubs()
    const roll = rollWithFaces(20, 20)
    const rollTable = { getResultsForRoll: vi.fn(() => [{ _id: 'r1' }]), displayRoll: true }

    await processSpellCheck(actor(), { roll, rollTable })

    expect(stubs.addChatMessage).toHaveBeenCalledWith(
      roll, rollTable, expect.anything(), expect.objectContaining({ crit: true })
    )
  })

  test('a natural 14 on a d20 is NOT a crit', async () => {
    const stubs = installFoundryStubs()
    const roll = rollWithFaces(20, 14)
    const rollTable = { getResultsForRoll: vi.fn(() => [{ _id: 'r1' }]), displayRoll: true }

    await processSpellCheck(actor(), { roll, rollTable })

    expect(stubs.addChatMessage).toHaveBeenCalledWith(
      roll, rollTable, expect.anything(), expect.objectContaining({ crit: false })
    )
  })

  test('forceCrit lands on the die max, not a literal 20', async () => {
    installFoundryStubs()
    const roll = rollWithFaces(14, 7)
    roll.terms = [{ results: [{ result: 7 }], _total: 7 }]
    const rollTable = { getResultsForRoll: vi.fn(() => [{ _id: 'r1' }]), displayRoll: true }

    await processSpellCheck(actor(), { roll, rollTable, forceCrit: true })

    // The forced result must be rollable on a d14 and must register as the crit.
    expect(roll.terms[0].results[0].result).toBe(14)
  })

  test('on 2d12, only the highest total is a crit and only the lowest a fumble', async () => {
    const roll2d12 = (...faces) => {
      const total = faces[0] + faces[1]
      const term = { faces: 12, total, _total: total, results: faces.map(result => ({ result, active: true })) }
      return { _evaluated: true, _total: total, total, _formula: '2d12', dice: [term], terms: [term] }
    }
    const rollTable = { getResultsForRoll: vi.fn(() => [{ _id: 'r1' }]), displayRoll: true }

    const cases = [
      [roll2d12(5, 7), {}, { crit: false, fumble: false }],
      [roll2d12(12, 12), {}, { crit: true, fumble: false }],
      [roll2d12(1, 1), {}, { crit: false, fumble: true }],
      [roll2d12(5, 7), { forceCrit: true }, { crit: true, fumble: false }]
    ]
    for (const [roll, force, expected] of cases) {
      const stubs = installFoundryStubs()
      await processSpellCheck(actor(), { roll, rollTable, ...force })
      expect(stubs.addChatMessage).toHaveBeenCalledWith(
        roll, rollTable, expect.anything(), expect.objectContaining(expected)
      )
    }
    expect(cases[3][0].terms[0].results.map(r => r.result)).toEqual([12, 12])
  })
})

describe('processSpellCheck — actionDiceChatLine', () => {
  const actor = () => ({
    type: 'Player',
    system: { class: {}, details: { level: { value: 1 } } },
    classId: 'wizard'
  })

  test('forwards the line into SpellResult.addChatMessage on the table branch', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 12, total: 17 })
    const rollTable = { getResultsForRoll: vi.fn(() => [{ _id: 'r1' }]), displayRoll: true }

    await processSpellCheck(actor(), { roll, rollTable, actionDiceChatLine: 'Action 2 of 2 (1d14)' })

    expect(stubs.addChatMessage).toHaveBeenCalledWith(
      roll,
      rollTable,
      expect.anything(),
      expect.objectContaining({ actionDiceChatLine: 'Action 2 of 2 (1d14)' })
    )
  })

  test('renders the line under the roll on the no-table branch', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 12, total: 17 })

    await processSpellCheck(actor(), { roll, actionDiceChatLine: 'Action 2 of 2 (1d14)' })

    const content = roll.toMessage.mock.calls[0][0].content
    expect(content).toContain('<div class="dice-roll"></div>')
    expect(content).toContain('<div class="dcc-action-dice-line">Action 2 of 2 (1d14)</div>')
  })

  test('escapes the line rather than trusting it as HTML', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 12, total: 17 })

    await processSpellCheck(actor(), { roll, actionDiceChatLine: '<img src=x onerror=alert(1)>' })

    expect(roll.toMessage.mock.calls[0][0].content).not.toContain('<img')
  })

  test('with no line the no-table branch leaves content unset (default body)', async () => {
    installFoundryStubs()
    const roll = makeRoll({ natural: 12, total: 17 })

    await processSpellCheck(actor(), { roll })

    expect(roll.toMessage.mock.calls[0][0].content).toBeUndefined()
    expect(roll.render).not.toHaveBeenCalled()
  })

  test('with no line the table branch passes an empty string through', async () => {
    const stubs = installFoundryStubs()
    const roll = makeRoll({ natural: 12, total: 17 })
    const rollTable = { getResultsForRoll: vi.fn(() => [{ _id: 'r1' }]), displayRoll: true }

    await processSpellCheck(actor(), { roll, rollTable })

    expect(stubs.addChatMessage).toHaveBeenCalledWith(
      roll,
      rollTable,
      expect.anything(),
      expect.objectContaining({ actionDiceChatLine: '' })
    )
  })
})
