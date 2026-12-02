import { describe, expect, test } from 'vitest'
import { formatSkillValue, parseSkillValue, skillValueFormula } from '../skill-value.mjs'

describe('parseSkillValue (#1153)', () => {
  test('flat values keep the parseInt reading', () => {
    expect(parseSkillValue('+2')).toEqual({ flat: 2, dice: [], negativeDice: [] })
    expect(parseSkillValue(-1)).toEqual({ flat: -1, dice: [], negativeDice: [] })
    expect(parseSkillValue('')).toEqual({ flat: 0, dice: [], negativeDice: [] })
  })

  test('free text keeps the flat parseInt reading instead of gaining dice', () => {
    expect(parseSkillValue('+4 (d6 vs undead)')).toEqual({ flat: 4, dice: [], negativeDice: [] })
    expect(parseSkillValue('1d6x')).toEqual({ flat: 1, dice: [], negativeDice: [] })
  })

  test('a long digit run with a stray d is read in linear time', () => {
    const start = performance.now()
    expect(parseSkillValue(`+${'1'.repeat(40)}d`).dice).toEqual([])
    expect(performance.now() - start).toBeLessThan(100)
  })

  test('the dialog formula matches the roll reading', () => {
    expect(skillValueFormula(3)).toBe('3')
    expect(skillValueFormula('D4 + 2')).toBe('+1d4+2')
  })

  test('splits dice from numbers and keeps subtracted dice apart', () => {
    expect(parseSkillValue('d4 + 1d6 - 1d3 - 2')).toEqual({ flat: -2, dice: ['1d4', '1d6'], negativeDice: ['1d3'] })
  })
})

describe('formatSkillValue (#1153)', () => {
  test('signs numbers and dice for the sheet', () => {
    expect(formatSkillValue('2')).toBe('+2')
    expect(formatSkillValue(-1)).toBe('-1')
    expect(formatSkillValue('1d4')).toBe('+1d4')
    expect(formatSkillValue('-1d4')).toBe('-1d4')
  })
})
