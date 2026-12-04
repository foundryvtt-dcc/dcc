import { describe, expect, test } from 'vitest'
import { transformItemForItemPiles } from '../item-piles-support.js'

// #1171: only weapons and armor can be re-equipped from the sheet, so they are
// the only types Item Piles may unequip; anything else would lose its effects.
describe('transformItemForItemPiles', () => {
  test('unequips weapons and armor but keeps other items equipped', () => {
    expect(transformItemForItemPiles({ type: 'weapon', system: { equipped: true } }).system.equipped).toBe(false)
    expect(transformItemForItemPiles({ type: 'armor', system: { equipped: true } }).system.equipped).toBe(false)
    expect(transformItemForItemPiles({ type: 'equipment', system: { equipped: true } }).system.equipped).toBe(true)
  })
})
