import { describe, expect, test } from 'vitest'
import { collectPdfValues } from '../actor-sheet/pdf/collect.mjs'

describe('collectPdfValues', () => {
  test('preserves zeroes, orders spells, retains coin items separately, and does not mutate actor', () => {
    const actor = {
      name: 'A',
      system: {
        details: {
          level: { value: 0 },
          title: { value: 'Title' },
          occupation: { value: 'Farmer' },
          attackBonus: '+d3',
          attackHitBonus: { melee: { value: '+d3+2', adjustment: 2 } },
          notes: { value: 'Visible text' }
        },
        abilities: { str: { value: 0, mod: 0 }, agl: { value: 12, effectiveValue: 15, mod: 1 } },
        currency: { gp: 4 },
        attributes: { hp: { value: 0, max: 1 } },
        saves: {},
        class: { className: 'Warrior' },
        skills: { castSpellFromScroll: { die: '1d12', value: 'wrong' } }
      },
      items: [
        { type: 'spell', name: 'Later', system: { level: 2, spellCheck: { value: 0 }, associatedPatron: 'Patron X', lastResult: 'secret' } },
        { type: 'treasure', name: 'Coins', system: { isCoins: true, value: { gp: 3 }, quantity: 1 } },
        { type: 'spell', name: 'First', system: { level: 1 } }
      ]
    }
    const before = JSON.stringify(actor)
    const result = collectPdfValues(actor)
    expect(result.stats.level).toBe(0)
    expect(result.identity.title).toBe('Title')
    expect(result.identity.occupation).toBe('Farmer')
    expect(result.identity.className).toBe('Warrior')
    expect(result.stats.abilities.str.mod).toBe(0)
    expect(result.stats.abilities.agl).toEqual({ value: 15, mod: 1 })
    expect(result.stats.attackBonus).toBe('+d3')
    expect(result.stats.adjustments.meleeAttack).toBe(2)
    expect(result.spells.map(({ name }) => name)).toEqual(['First', 'Later'])
    expect(result.spells[1].spellCheck).toBe(0)
    expect(result.spells[1].patron).toBe('Patron X')
    expect(result.spells[1]).not.toHaveProperty('prepared')
    expect(result.treasure.currency.gp).toBe(4)
    expect(result.treasure.items[0].value.gp).toBe(3)
    expect(result.notes).toBe('Visible text')
    expect(result.skills.thief.castSpellFromScroll).toBe('1d12')
    expect(JSON.stringify(actor)).toBe(before)
  })
})
