import { describe, expect, test } from 'vitest'
import { levelZeroClericReset, levelZeroSheetUpdate } from '../level-zero-sheet.mjs'

const actor = ({ sheetClass, assigned, level = 0, from } = {}) => ({
  type: 'Player',
  flags: assigned ? { core: { sheetClass: assigned } } : {},
  _stats: { compendiumSource: from ?? null },
  system: { details: { sheetClass, level: { value: level } } }
})
const PREGEN = 'Compendium.dcc-core-book.dcc-core-pregens-level-zero.Actor.abcdefghijklmnop'

describe('levelZeroSheetUpdate', () => {
  test('moves a level-zero character to the Generic sheet', () => {
    const update = { 'flags.core.sheetClass': 'dcc.DCCActorSheetGeneric', 'system.details.sheetClass': 'Generic' }
    expect(levelZeroSheetUpdate(actor({ sheetClass: 'Zero' }))).toEqual(update)
    expect(levelZeroSheetUpdate(actor({ sheetClass: 'Zero', assigned: 'dcc.DCCActorSheetGeneric' }))).toEqual(update)
  })

  test('leaves other characters alone', () => {
    expect(levelZeroSheetUpdate(actor({ sheetClass: 'Zero', assigned: 'dcc.DCCActorSheetWarrior' }))).toBeNull()
    expect(levelZeroSheetUpdate(actor({ sheetClass: '' }))).toBeNull()
    expect(levelZeroSheetUpdate({ ...actor({ sheetClass: 'Zero' }), type: 'NPC' })).toBeNull()
  })
})

describe('levelZeroClericReset', () => {
  test('turns an opened core book pregen back', () => {
    expect(levelZeroClericReset(actor({ sheetClass: 'Cleric', from: PREGEN }))).toMatchObject({
      'flags.core.sheetClass': 'dcc.DCCActorSheetGeneric',
      'system.class.className': 'Zero-Level'
    })
  })

  test('keeps clerics made on purpose', () => {
    expect(levelZeroClericReset(actor({ sheetClass: 'Cleric' }))).toBeNull()
    expect(levelZeroClericReset(actor({ sheetClass: 'Cleric', from: PREGEN, level: 1 }))).toBeNull()
    expect(levelZeroClericReset(actor({ sheetClass: 'Cleric', from: PREGEN, assigned: 'dcc.DCCActorSheetCleric' }))).toBeNull()
    const played = actor({ sheetClass: 'Cleric', from: PREGEN })
    expect(levelZeroClericReset({ ...played, items: [{ type: 'spell' }] })).toBeNull()
    expect(levelZeroClericReset({ ...played, system: { ...played.system, class: { deity: 'Shul' } } })).toBeNull()
  })
})
