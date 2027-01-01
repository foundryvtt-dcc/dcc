/* global game, dccRollCreateRollMock, rollToMessageMock */
/**
 * Multiple-action-dice slot handling in the skill-table adapter branch
 * (issue #873).
 *
 * Cleric spell-like skills (Lay on Hands, Turn Unholy, divine aid) ARE
 * spell checks per RAW, so when they are a later action in the round they
 * must roll that slot's (lower) action die. `_skillTableViaAdapter`
 * previously planned + spent the slot but never overrode the die, so a
 * cleric's second action rolled the primary d20 again.
 *
 * The action-dice tracker is mocked at the planning/spending seam so each
 * test can hand the branch a deterministic plan; `slotRollFormula` and
 * `formatActionDiceChatLine` stay real (pure helpers).
 */

import { expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import DCCActor from '../actor'
import DCCItem from '../item'
import { planActionDie, reconcilePlannedActionDie, spendPlannedActionDie, actionDicePresetsFromPlan } from '../action-dice-tracker.mjs'

// Mock the actor-level-change module
vi.mock('../actor-level-change.js')

vi.mock('../action-dice-tracker.mjs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    planActionDie: vi.fn(() => null),
    reconcilePlannedActionDie: vi.fn((plan) => plan),
    spendPlannedActionDie: vi.fn(async () => null),
    actionDicePresetsFromPlan: vi.fn(() => null)
  }
})

const slot2Plan = () => ({
  combatant: {},
  round: 1,
  choice: { index: 1, slot: { die: 'd14', use: 'any' } }
})

function makeClericActor ({ overrideDie = null, skillDie = null } = {}) {
  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.system.details.sheetClass = 'Cleric'
  actor.system.class.disapproval = 1
  if (overrideDie) {
    actor.system.class.spellCheckOverrideDie = overrideDie
  }
  // Like the real built-in cleric slots, no authored die by default — the
  // resolver falls back to the actor's action die (dieSource 'actionDice'),
  // which is the only provenance a later slot may replace.
  actor.system.skills.layOnHands = {
    label: 'DCC.LayOnHands',
    value: 0,
    useDisapprovalRange: true,
    ...(skillDie ? { die: skillDie } : {})
  }
  return actor
}

function installSpellResultMock () {
  const addChatMessage = vi.fn()
  const original = game.dcc.SpellResult
  game.dcc.SpellResult = { addChatMessage }
  return { addChatMessage, restore: () => { game.dcc.SpellResult = original } }
}

test('a later action-die slot overrides the skill-table die and lands in the chat card (#873)', async () => {
  dccRollCreateRollMock.mockClear()
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'Healing' }] })
  const spellResult = installSpellResultMock()

  planActionDie.mockReturnValueOnce(slot2Plan())
  spendPlannedActionDie.mockResolvedValueOnce({ actionNumber: 2, count: 2, die: '1d14' })

  const actor = makeClericActor()
  await actor.rollSkillCheck('layOnHands')

  // The Die term rolls the slot's die, not the primary d20.
  const [terms] = dccRollCreateRollMock.mock.calls[0]
  const dieTerm = terms.find(t => t.type === 'Die')
  expect(dieTerm.formula).toBe('1d14')

  // The "Action N of M" line rides on the spell-result card.
  expect(spellResult.addChatMessage).toHaveBeenCalledTimes(1)
  const opts = spellResult.addChatMessage.mock.calls[0][3]
  expect(opts.actionDiceChatLine).toContain('ActionDiceChatLine')

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})

test('the first slot (index 0) leaves the skill die unchanged', async () => {
  dccRollCreateRollMock.mockClear()
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'Healing' }] })
  const spellResult = installSpellResultMock()

  planActionDie.mockReturnValueOnce({
    combatant: {},
    round: 1,
    choice: { index: 0, slot: { die: 'd20', use: 'any' } }
  })

  const actor = makeClericActor()
  await actor.rollSkillCheck('layOnHands')

  const [terms] = dccRollCreateRollMock.mock.calls[0]
  expect(terms.find(t => t.type === 'Die').formula).toBe('1d20')

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})

test('spellCheckOverrideDie pins the die against a later slot', async () => {
  dccRollCreateRollMock.mockClear()
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'Healing' }] })
  const spellResult = installSpellResultMock()

  planActionDie.mockReturnValueOnce(slot2Plan())

  const actor = makeClericActor({ overrideDie: '1d16' })
  await actor.rollSkillCheck('layOnHands')

  const [terms] = dccRollCreateRollMock.mock.calls[0]
  expect(terms.find(t => t.type === 'Die').formula).toBe('1d16')

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
  delete actor.system.class.spellCheckOverrideDie
})

test('the plan is reconciled against the rolled die before spending', async () => {
  dccRollCreateRollMock.mockClear()
  reconcilePlannedActionDie.mockClear()
  spendPlannedActionDie.mockClear()
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'Healing' }] })
  const spellResult = installSpellResultMock()

  const plan = slot2Plan()
  planActionDie.mockReturnValueOnce(plan)

  const actor = makeClericActor()
  await actor.rollSkillCheck('layOnHands')

  // Reconcile runs with the planned die's faces as the no-intervention
  // default, then the (possibly re-pointed) plan is spent.
  expect(reconcilePlannedActionDie).toHaveBeenCalledWith(plan, undefined, {
    action: 'check',
    defaultFaces: 14
  })
  expect(spendPlannedActionDie).toHaveBeenCalledWith(plan)

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})

test('an authored per-skill die is never replaced by a slot (dieSource guard)', async () => {
  dccRollCreateRollMock.mockClear()
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'Healing' }] })
  const spellResult = installSpellResultMock()

  planActionDie.mockReturnValueOnce(slot2Plan())

  const actor = makeClericActor({ skillDie: '1d24' })
  await actor.rollSkillCheck('layOnHands')

  const [terms] = dccRollCreateRollMock.mock.calls[0]
  expect(terms.find(t => t.type === 'Die').formula).toBe('1d24')

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})

test('a cleric natural inside the disapproval range draws the failure row with the banner (#874 parity)', async () => {
  dccRollCreateRollMock.mockClear()
  const getResultsForRoll = vi.fn(() => [{ text: 'row' }])
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll })
  const spellResult = installSpellResultMock()
  const callAllSpy = vi.spyOn(globalThis.Hooks, 'callAll')

  // The mock d20 rolls a fixed natural 10 — range 10 swallows it.
  const actor = makeClericActor()
  actor.system.class.disapproval = 10
  await actor.rollSkillCheck('layOnHands')

  expect(getResultsForRoll).toHaveBeenLastCalledWith(1)
  const opts = spellResult.addChatMessage.mock.calls[0][3]
  expect(opts.disapprovalFailure).toBe(true)
  expect(opts.fumble).toBe(false)

  // Hook payload parity with processSpellCheck (#874)
  const hookCall = callAllSpy.mock.calls.find(c => c[0] === 'dcc.afterSpellCheckResult')
  expect(hookCall[2].disapprovalFailure).toBe(true)
  expect(hookCall[2].success).toBe(false)

  callAllSpy.mockRestore()
  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})

test('the no-table branch emits the disapproval auto-failure banner', async () => {
  dccRollCreateRollMock.mockClear()
  rollToMessageMock.mockClear()
  game.dcc.getSkillTable.mockResolvedValue(null)

  const actor = makeClericActor()
  actor.system.class.disapproval = 10
  await actor.rollSkillCheck('layOnHands')

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.content).toContain('SpellCheckDisapprovalFailure')
})

test('crit detection follows the rolled die faces, not a hardcoded 20', async () => {
  const getResultsForRoll = vi.fn(() => [{ text: 'row' }])
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll })
  const spellResult = installSpellResultMock()

  // A d10 slot whose natural 10 is its max face — must crit (lookup total+level)
  const customRoll = {
    _evaluated: true,
    _total: 10,
    _formula: '1d10',
    get total () { return this._total },
    dice: [{ total: 10, faces: 10, options: {} }],
    terms: [{ results: [{ result: 10 }], _total: 10 }],
    evaluate: vi.fn(),
    render: vi.fn(async () => ''),
    toMessage: vi.fn(async () => ({}))
  }
  dccRollCreateRollMock.mockImplementationOnce(() => customRoll)

  // The crit branch appends +level terms via foundry.dice.terms — stub them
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

  const actor = makeClericActor()
  actor.type = 'Player' // crit detection is Player-only
  actor.system.details.xp = { value: 0 } // getRollData reads this for Players
  await actor.rollSkillCheck('layOnHands')
  globalThis.foundry = savedFoundry

  // Crit lookup is roll.total + level (level 0 in the mock actor ⇒ 10),
  // and the crit flag reaches the card.
  const opts = spellResult.addChatMessage.mock.calls[0][3]
  expect(opts.crit).toBe(true)

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})

test('slot presets replace the config-derived presets on the dialog die term', async () => {
  dccRollCreateRollMock.mockClear()
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'Healing' }] })
  const spellResult = installSpellResultMock()

  planActionDie.mockReturnValueOnce(slot2Plan())
  const presets = [
    { formula: '1d20', label: '1d20 — action die 1 (ready)' },
    { formula: '1d14', label: '1d14 — action die 2 (ready)' }
  ]
  actionDicePresetsFromPlan.mockReturnValueOnce(presets)

  const actor = makeClericActor()
  await actor.rollSkillCheck('layOnHands')

  const [terms] = dccRollCreateRollMock.mock.calls[0]
  expect(terms.find(t => t.type === 'Die').presets).toBe(presets)

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})

test('an untrained skill item keeps its d10 on a later action-die slot (#969)', async () => {
  rollToMessageMock.mockClear()
  spendPlannedActionDie.mockClear()
  const skillItem = new DCCItem({
    name: 'Animal Handling',
    type: 'skill',
    system: { config: { useAbility: true, useDie: true }, ability: 'per', die: '1d20', trained: false, description: { value: '' } }
  })
  global.itemTypesMock.mockReturnValue({ skill: { find: vi.fn().mockReturnValue(skillItem) } })
  const plan = slot2Plan()
  planActionDie.mockReturnValueOnce(plan)

  // noinspection JSCheckFunctionSignatures
  await new DCCActor().rollSkillCheck('Animal Handling')

  const [messageData] = rollToMessageMock.mock.calls[0]
  expect(messageData.flags['dcc.libResult'].die).toBe('d10')
  expect(spendPlannedActionDie).toHaveBeenCalledWith(plan)

  global.itemTypesMock.mockReset()
})

test('an untrained spell-like skill does not crit on a natural 10 (#969)', async () => {
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'row' }] })
  const spellResult = installSpellResultMock()
  const skillItem = new DCCItem({
    name: 'Rune Lore',
    type: 'skill',
    system: { config: { useDie: true, castingMode: 'wizard' }, die: '1d20', trained: false, description: { value: '' } }
  })
  global.itemTypesMock.mockReturnValue({ skill: { find: vi.fn().mockReturnValue(skillItem) } })
  dccRollCreateRollMock.mockImplementationOnce(() => ({
    _evaluated: true,
    total: 10,
    dice: [{ total: 10, faces: 10, options: {} }],
    terms: [{ results: [{ result: 10 }], _total: 10 }],
    evaluate: vi.fn(),
    render: vi.fn(async () => ''),
    toMessage: vi.fn(async () => ({}))
  }))

  // noinspection JSCheckFunctionSignatures
  const actor = new DCCActor()
  actor.type = 'Player'
  actor.system.details.xp = { value: 0 }
  await actor.rollSkillCheck('Rune Lore')

  expect(spellResult.addChatMessage.mock.calls[0][3].crit).toBe(false)

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
  global.itemTypesMock.mockReset()
})

test('a 12 on 2d12 is not a crit (#980)', async () => {
  game.dcc.getSkillTable.mockResolvedValue({ getResultsForRoll: () => [{ text: 'row' }] })
  const spellResult = installSpellResultMock()
  dccRollCreateRollMock.mockImplementationOnce(() => ({
    _evaluated: true,
    total: 12,
    dice: [{ total: 12, faces: 12, options: {}, results: [{ result: 5, active: true }, { result: 7, active: true }] }],
    terms: [],
    evaluate: vi.fn()
  }))

  const actor = makeClericActor({ overrideDie: '2d12' })
  actor.type = 'Player'
  actor.system.details.xp = { value: 0 }
  await actor.rollSkillCheck('layOnHands')

  expect(spellResult.addChatMessage.mock.calls[0][3].crit).toBe(false)

  spellResult.restore()
  game.dcc.getSkillTable.mockResolvedValue(null)
})
