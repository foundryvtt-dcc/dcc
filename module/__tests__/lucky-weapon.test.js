import { describe, test, expect, afterEach } from 'vitest'
import '../__mocks__/foundry.js'
import { luckyWeaponBonus } from '../lucky-weapon.mjs'

const originalSettings = globalThis.gameSettingsGetMock.getMockImplementation()
const setAutomation = enabled => globalThis.gameSettingsGetMock.mockImplementation(
  (module, key) => key === 'automateLuckyWeapon' ? enabled : originalSettings?.(module, key)
)
afterEach(() => globalThis.gameSettingsGetMock.mockImplementation(originalSettings))

const actor = (classId, luckyWeapon = 'Long sword', luckyWeaponMod = '+2') => ({
  type: 'Player',
  classId,
  system: { class: { luckyWeapon, luckyWeaponMod } }
})

describe('luckyWeaponBonus (#971)', () => {
  test('adds the modifier only for the chosen kind of weapon, a lucky-weapon class and the setting on', () => {
    setAutomation(true)
    expect(luckyWeaponBonus(actor('warrior'), { name: 'Longsword +1' })).toBe(2)
    expect(luckyWeaponBonus(actor('dwarf', 'Battleaxes', '-1'), { name: 'Battleaxe' })).toBe(-1)
    expect(luckyWeaponBonus(actor('warrior'), { name: 'Short sword' })).toBe(0)
    expect(luckyWeaponBonus(actor('warrior', ''), { name: 'Longsword' })).toBe(0)
    expect(luckyWeaponBonus(actor('thief'), { name: 'Longsword' })).toBe(0)

    setAutomation(false)
    expect(luckyWeaponBonus(actor('warrior'), { name: 'Longsword' })).toBe(0)
  })
})
