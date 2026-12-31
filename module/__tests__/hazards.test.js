/* global ChatMessage, game */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'

vi.mock('../ability-score-log.js', async importOriginal => ({ ...await importOriginal(), logAbilityChange: vi.fn() }))
vi.mock('../socket.mjs', async importOriginal => ({ ...await importOriginal(), isActiveGM: () => true }))

const { logAbilityChange } = await import('../ability-score-log.js')
const { hazardCardHandler, onUpdateCombatForBurning, rollBurningRound, rollFall } = await import('../hazards.mjs')

const RealRoll = global.Roll
const original = { messages: game.messages, users: game.users, combats: game.combats, fromUuid: global.fromUuid }
let posted
let dice

const makeActor = (type = 'Player', fire) => ({
  type,
  name: 'Hob',
  uuid: 'Actor.hob',
  effects: fire ? [{ statuses: new Set(['burning']), flags: { dcc: { fire } } }] : [],
  toggleStatusEffect: vi.fn(),
  applyDamage: vi.fn(),
  rollSavingThrow: vi.fn()
})

beforeEach(() => {
  dice = []
  global.Roll = class {
    constructor (formula, data, options) { Object.assign(this, { formula, options }) }
    async evaluate () {
      const [count] = this.formula.split('d')
      const results = Array.from({ length: Number(count) || 1 }, () => ({ result: dice.shift() }))
      this.dice = [{ results }]
      this.total = results.reduce((sum, die) => sum + die.result, 0)
    }

    async render () { return '' }
  }
  ChatMessage.applyMode ??= () => {}
  posted = vi.spyOn(ChatMessage, 'create').mockImplementation(async data => data)
  vi.spyOn(game.settings, 'get').mockImplementation((scope, key) => key === 'burningPrompt')
  game.combats = [{ started: true, combatants: { some: () => true } }]
})
afterEach(() => {
  global.Roll = RealRoll
  global.fromUuid = original.fromUuid
  Object.assign(game, { messages: original.messages, users: original.users, combats: original.combats })
  vi.restoreAllMocks()
  logAbilityChange.mockClear()
})

test('a fall rolls 1d6 per 10 feet and offers a character one ability loss per 6', async () => {
  dice = [6, 2, 6]
  const { flags, rolls } = await rollFall(makeActor(), 35)
  expect(rolls[0].formula).toBe('3d6')
  expect(flags.dcc.hazard).toEqual({ bones: 2, lost: [] })

  dice = [6]
  expect((await rollFall(makeActor('NPC'), 10)).flags.dcc.hazard.bones).toBe(0)
  expect((await rollFall(makeActor(), 9)).rolls).toEqual([])
})

test('a successful save puts the fire out with no damage; a failed one burns', async () => {
  const actor = makeActor('Player', { damage: '2d6', dc: 15 })
  actor.rollSavingThrow.mockResolvedValueOnce({ total: 15, dice: [{ total: 12 }] })
  expect((await rollBurningRound(actor, { extinguish: true, messageId: 'card' })).rolls).toEqual([])
  expect(actor.rollSavingThrow).toHaveBeenCalledWith('ref', expect.objectContaining({ dc: 15 }))
  expect(actor.toggleStatusEffect).toHaveBeenCalledWith('burning', { active: false })

  actor.toggleStatusEffect.mockClear()
  actor.rollSavingThrow.mockResolvedValueOnce({ total: 14, dice: [{ total: 11 }] })
  dice = [3, 4]
  const burned = await rollBurningRound(actor, { extinguish: true, messageId: 'card' })
  expect(burned.rolls[0].total).toBe(7)
  expect(burned.flags.dcc.burningRound).toBe('card')
  expect(actor.toggleStatusEffect).not.toHaveBeenCalled()
})

test('the burning card comes at the start of the creature\'s own turn, forward only', async () => {
  const combat = actor => ({ started: true, combatant: { actor } })
  const burning = makeActor('NPC', { damage: '1d6', dc: 10 })
  await onUpdateCombatForBurning(combat(burning), { turn: 1 }, { direction: -1 })
  await onUpdateCombatForBurning(combat(makeActor()), { turn: 1 }, { direction: 1 })
  expect(posted).not.toHaveBeenCalled()
  await onUpdateCombatForBurning(combat(burning), { turn: 1 }, { direction: 1 })
  expect(posted.mock.calls[0][0].flags.dcc.burning).toEqual({ actorUuid: 'Actor.hob', damage: '1d6', dc: 10, offer: true })
})

test('a card\'s damage and each broken bone land once, for its owner only', async () => {
  const actor = makeActor()
  const flags = { targetUuid: actor.uuid, hazard: { bones: 1, lost: [] } }
  const message = {
    speaker: {},
    rolls: [{ total: 9, options: { dcc: { isDamageRoll: true } } }],
    getFlag: (scope, key) => flags[key],
    setFlag: async (scope, key, value) => { flags[key] = value },
    update: async changes => { flags.hazard = { ...flags.hazard, lost: changes['flags.dcc.hazard.lost'] } },
    testUserPermission: user => user.id === 'owner'
  }
  global.fromUuid = async () => actor
  game.messages = { get: () => message }
  game.users = { get: id => ({ id, isGM: false }) }

  await hazardCardHandler({ messageId: 'm', choice: 'damage' }, 'stranger')
  expect(actor.applyDamage).not.toHaveBeenCalled()
  for (const choice of ['damage', 'damage', 'agl', 'str']) await hazardCardHandler({ messageId: 'm', choice }, 'owner')
  expect(actor.applyDamage.mock.calls).toEqual([[9, 1]])
  expect(logAbilityChange).toHaveBeenCalledTimes(1)
  expect(logAbilityChange.mock.calls[0][1]).toMatchObject({ ability: 'agl', change: -1, maxChange: -1 })
})
