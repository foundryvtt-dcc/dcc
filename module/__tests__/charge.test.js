/* global game */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import DCCActor from '../actor.js'

const { chargeNote, onDeleteCombatForCharge, onUpdateCombatForCharge } = await import('../charge.mjs')

const makeActor = (statuses = ['charging'], speed = "30'") => ({
  name: 'Knight',
  effects: statuses.map(status => ({ statuses: new Set([status]) })),
  system: { attributes: { speed: { value: speed } } },
  toggleStatusEffect: vi.fn()
})

const originalUser = game.user
const originalUsers = game.users
beforeEach(() => {
  game.user = { isGM: true }
  game.users = { activeGM: game.user }
})
afterEach(() => {
  game.user = originalUser
  game.users = originalUsers
})

test('a charging melee attack carries a +2 line in the lib result; others do not', async () => {
  const actor = new DCCActor()
  const weapon = { name: 'Longsword', system: { actionDie: '1d20', toHit: '+1', critRange: 20, melee: true } }
  const chargeLine = result => result.libResult.bonuses.find(b => b.id === 'maneuver:charge')?.effect.value

  expect(chargeLine(await actor.rollToHit(weapon, {}))).toBeUndefined()
  actor.effects = [{ statuses: new Set(['charging']) }]
  expect(chargeLine(await actor.rollToHit(weapon, {}))).toBe(2)
  const bow = { name: 'Longbow', system: { ...weapon.system, melee: false } }
  expect(chargeLine(await actor.rollToHit(bow, {}))).toBeUndefined()
})

test('the card note gives half the speed, and only while charging', () => {
  const format = vi.spyOn(game.i18n, 'format')
  chargeNote(makeActor())
  expect(format).toHaveBeenCalledWith('DCC.ChargeNote', { attack: '+2', ac: -2, distance: 15 })
  format.mockRestore()
  expect(chargeNote(makeActor([]))).toBeNull()
})

test('a charge ends when the charger\'s next turn starts, not when others act or the tracker steps back', async () => {
  const knight = makeActor()
  const combat = { combatant: { actor: makeActor([]) } }
  await onUpdateCombatForCharge(combat, { turn: 1 }, {})
  combat.combatant = { actor: knight }
  await onUpdateCombatForCharge(combat, { turn: 0 }, { direction: -1 })
  expect(knight.toggleStatusEffect).not.toHaveBeenCalled()

  await onUpdateCombatForCharge(combat, { round: 2, turn: 0 }, { direction: 1 })
  expect(knight.toggleStatusEffect).toHaveBeenCalledWith('charging', { active: false })
})

test('ending the encounter ends every charge', async () => {
  const knight = makeActor()
  await onDeleteCombatForCharge({ combatants: [{ actor: makeActor([]) }, { actor: knight }] })
  expect(knight.toggleStatusEffect).toHaveBeenCalledWith('charging', { active: false })
})
