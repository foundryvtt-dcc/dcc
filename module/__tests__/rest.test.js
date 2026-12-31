import { describe, test, expect, vi, afterEach } from 'vitest'
import '../__mocks__/foundry.js'
import { healNaturally, restOvernight } from '../rest.mjs'

const originalSettings = globalThis.gameSettingsGetMock.getMockImplementation()
const setLog = enabled => globalThis.gameSettingsGetMock.mockImplementation(
  (module, key) => key === 'enableAbilityScoreLog' ? enabled : originalSettings?.(module, key)
)
afterEach(() => globalThis.gameSettingsGetMock.mockImplementation(originalSettings))

/** A cleric with one lost spell, a widened disapproval range and 3 points of spellburned Strength */
function tiredCaster () {
  const actor = {
    id: 'caster',
    name: 'Caster',
    type: 'Player',
    items: [
      { id: 's1', name: 'Sleep', type: 'spell', system: { lost: true } },
      { id: 's2', name: 'Light', type: 'spell', system: { lost: false } },
      { id: 'w1', name: 'Mace', type: 'weapon', system: {} }
    ],
    system: {
      abilities: { str: { value: 9, max: 12 }, lck: { value: 10, max: 10 } },
      attributes: { hp: { value: 3, max: 8, subdual: 0 } },
      class: { disapproval: 4 },
      details: { level: { value: 2 }, sheetClass: 'Cleric' },
      abilityLog: [
        { id: 'new', timestamp: 2, ability: 'str', change: -1, type: 'spellburn', healedAmount: 0 },
        { id: 'old', timestamp: 1, ability: 'str', change: -2, type: 'spellburn', healedAmount: 0 }
      ]
    },
    updateEmbeddedDocuments: vi.fn(),
    applyNaturalHealing: vi.fn(async () => { actor.system.attributes.hp.value += 1 })
  }
  // Apply dotted-path updates so later steps read what earlier ones wrote
  actor.update = vi.fn(async changes => {
    for (const [path, value] of Object.entries(changes)) {
      const keys = path.split('.')
      const last = keys.pop()
      keys.reduce((node, key) => node[key], actor)[last] = value
    }
  })
  return actor
}

describe('restOvernight (#967)', () => {
  test('restores spells, resets disapproval, heals one point per ability and the HP for a night', async () => {
    setLog(true)
    const actor = tiredCaster()
    const result = await restOvernight(actor, { announce: false })

    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith('Item', [{ _id: 's1', 'system.lost': false }])
    expect(actor.system.class.disapproval).toBe(1)
    // One point, against the oldest spellburn entry only
    expect(actor.system.abilities.str.value).toBe(10)
    expect(actor.system.abilityLog.map(e => [e.id, e.healedAmount])).toEqual([['new', 0], ['old', 1]])
    expect(result).toMatchObject({ changed: true, spells: ['Sleep'], disapproval: 4, abilities: { str: 1 }, luck: 0, hp: 1 })

    // A score already at its maximum is not healed or reported, and its log entry is kept
    actor.system.abilities.str.value = 12
    const again = await restOvernight(actor, { naturalHealing: false, announce: false })
    expect(again.abilities).toEqual({})
    expect(actor.system.abilityLog.find(e => e.id === 'old').healedAmount).toBe(1)
  })

  test('lost Luck does not heal overnight, whatever reason it was logged under', async () => {
    setLog(true)
    const actor = tiredCaster()
    actor.system.abilities.lck.value = 7
    actor.system.abilityLog = ['damage', 'otherTemporary', 'luckSpend'].map((type, i) =>
      ({ id: type, timestamp: i, ability: 'lck', change: -1, type, healedAmount: 0 }))
    const result = await restOvernight(actor, { announce: false })

    expect(actor.system.abilities.lck.value).toBe(7)
    expect(result).toMatchObject({ abilities: {}, luck: 0 })
  })

  test('with the log off and healing declined, only spells and disapproval reset', async () => {
    setLog(false)
    const actor = tiredCaster()
    const result = await restOvernight(actor, { naturalHealing: false, announce: false })

    expect(actor.system.abilities.str.value).toBe(9)
    expect(actor.applyNaturalHealing).not.toHaveBeenCalled()
    expect(result).toMatchObject({ changed: true, spells: ['Sleep'], disapproval: 4, abilities: {}, hp: 0 })
  })
})

describe('healNaturally', () => {
  const i18n = globalThis.game.i18n
  afterEach(() => { globalThis.game.i18n = i18n })

  test('bed rest heals 2 points per lowered ability per day across log entries, never past the maximum', async () => {
    setLog(true)
    globalThis.game.i18n = {
      localize: key => key,
      format: key => key,
      getListFormatter: () => new Intl.ListFormat('en', { type: 'conjunction' })
    }
    const actor = tiredCaster()
    // 9/12 with 3 points logged over two entries
    expect(await healNaturally(actor, 'bed-rest')).toEqual({ str: 2 })
    expect(actor.system.abilities.str.value).toBe(11)
    expect(actor.system.abilityLog.map(e => [e.id, e.healedAmount])).toEqual([['new', 0], ['old', 2]])
    expect(actor.applyNaturalHealing).toHaveBeenCalledWith('bed-rest', { days: 1 })

    expect(await healNaturally(actor, 'bed-rest', { days: '3' })).toEqual({ str: 1 })
    expect(actor.system.abilities.str.value).toBe(12)
    expect(actor.applyNaturalHealing).toHaveBeenLastCalledWith('bed-rest', { days: 3 })
  })
})
