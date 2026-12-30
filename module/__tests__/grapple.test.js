/* global ChatMessage, foundry, game, ui */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'

const { grappleParticipant, rollGrapple, tokenSizeMultiple } = await import('../grapple.mjs')

function makeActor (type, { attackBonus = '+0', adjustment = '+0', str = 0, agl = 0, die = '1d20', hitDice = '1d6', attacks = [], statuses = [] } = {}) {
  return {
    type,
    name: type,
    uuid: `Actor.${type}`,
    statuses: new Set(), // never filled in DCC
    effects: statuses.map(status => ({ statuses: new Set([status]) })),
    items: attacks.map(([toHit, melee]) => ({ type: 'weapon', system: { toHit, melee } })),
    system: {
      abilities: { str: { mod: str }, agl: { mod: agl } },
      attributes: { actionDice: { value: die }, hitDice: { value: hitDice } },
      details: { attackBonus, attackHitBonus: { melee: { adjustment } } }
    },
    getActionDice: () => [{ label: '1d20', formula: '1d20' }]
  }
}

describe('grappleParticipant', () => {
  test('character: attack bonus without Strength, deed die split out', () => {
    expect(grappleParticipant(makeActor('Player', { attackBonus: '+1d3+1', adjustment: '+1', str: 2, agl: -1, die: '1d16' })))
      .toEqual({ attackBonus: 2, deedDie: 'd3', actionDie: 'd16', strengthMod: 2, agilityMod: -1 })
  })

  test('NPC: best melee attack plus the number of hit dice', () => {
    const ogre = makeActor('NPC', { hitDice: '4d8+4', attacks: [['+2', true], ['+5', true], ['+9', false]] })
    expect(grappleParticipant(ogre)).toMatchObject({ attackBonus: 5, hitDice: 4 })
    expect(grappleParticipant(makeActor('NPC', { hitDice: 'd4' })).hitDice).toBe(1)
  })
})

test('tokenSizeMultiple uses the larger side and never drops below 1', () => {
  expect(tokenSizeMultiple({ width: 2, height: 3 }, { width: 1, height: 1 })).toBe(3)
  expect(tokenSizeMultiple({ width: 1, height: 1 }, { width: 2, height: 2 })).toBe(1)
  expect(tokenSizeMultiple(null, { width: 0.5, height: 0.5 })).toBe(2)
})

describe('rollGrapple', () => {
  const RealRoll = global.Roll
  const RealDialog = foundry.applications.api.DialogV2
  let naturals
  let prompt

  beforeEach(() => {
    naturals = []
    global.Roll = class {
      constructor (formula) {
        this.formula = formula
        this.dice = []
      }

      async evaluate () {
        this.dice = this.formula.match(/\dd\d+/g).map(() => ({ total: naturals.shift() }))
      }

      async render () { return `<div>${this.formula}</div>` }
    }
    prompt = vi.fn().mockResolvedValue({ breakFree: false, actionDie: '1d20', sizeMultiple: 2, attackerModifier: 1, defenderModifier: 0 })
    foundry.applications.api.DialogV2 = { ...RealDialog, prompt }
    vi.spyOn(ChatMessage, 'create').mockImplementation(async data => data)
    ui.notifications.warn.mockClear()
  })

  afterEach(() => {
    global.Roll = RealRoll
    foundry.applications.api.DialogV2 = RealDialog
    vi.restoreAllMocks()
  })

  const target = actor => ({ actor, document: { name: 'Bob', width: 1, height: 1 } })
  const ogre = () => makeActor('NPC', { hitDice: '4d8', attacks: [['+5', true]] })
  const warrior = () => makeActor('Player', { attackBonus: '+1d3', str: 2 })

  test('rolls both sides once and reports the lib verdict for those dice', async () => {
    naturals = [6, 17, 1]
    const message = await rollGrapple(ogre(), { target: target(warrior()) })
    const { attackerTotal, defenderTotal, attackerWins, modifiers } = message.flags['dcc.libResult']

    expect(message.rolls.map(r => r.formula)).toEqual(['1d20 + 14', '1d20 + 1d3 + 2'])
    expect(attackerTotal).toBe(20) // 6 + 5 attack + 4 HD + 4 size + 1 situational
    expect(defenderTotal).toBe(20) // 17 + 1 deed + 2 Str
    expect(attackerWins).toBe(false) // a tie goes to the defender
    expect(modifiers.map(m => [m.source, m.value])).toEqual([['attack-bonus', 5], ['hit-dice', 4], ['size', 4], ['situational', 1]])
  })

  test('escapes token names on the card', async () => {
    naturals = [20, 1, 1]
    const mark = { ...target(warrior()), document: { name: '<b>Bob</b>' } }
    const { content } = await rollGrapple(ogre(), { target: mark })
    expect(content).not.toContain('<b>Bob</b>')
  })

  test('a restrained creature is offered Break Free first', async () => {
    prompt.mockResolvedValue(null)
    expect(await rollGrapple(makeActor('NPC', { statuses: ['restrain'] }), { target: target(warrior()) })).toBeNull()
    expect(prompt.mock.calls[0][0].content).toMatch(/value="breakFree" selected/)
    expect(ChatMessage.create).not.toHaveBeenCalled()
  })

  test('needs exactly one other creature targeted', async () => {
    const actor = ogre()
    game.user.targets = new Set()
    expect(await rollGrapple(actor)).toBeNull()
    game.user.targets = new Set([target(warrior()), target(warrior())])
    expect(await rollGrapple(actor)).toBeNull()
    expect(await rollGrapple(actor, { target: target(actor) })).toBeNull()
    expect(ui.notifications.warn).toHaveBeenCalledTimes(3)
    expect(prompt).not.toHaveBeenCalled()
  })
})
