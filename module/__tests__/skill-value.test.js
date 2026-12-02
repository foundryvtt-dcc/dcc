import { describe, expect, test } from 'vitest'
import { formatSkillValue, parseSkillValue } from '../skill-value.mjs'

describe('parseSkillValue (#1153)', () => {
  test('flat values keep the parseInt reading', () => {
    expect(parseSkillValue('+2')).toEqual({ flat: 2, dice: [], negativeDice: [] })
    expect(parseSkillValue(-1)).toEqual({ flat: -1, dice: [], negativeDice: [] })
    expect(parseSkillValue('')).toEqual({ flat: 0, dice: [], negativeDice: [] })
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
