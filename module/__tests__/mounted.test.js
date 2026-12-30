/* global ChatMessage, foundry, game */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import DCCActor from '../actor.js'

vi.mock('../socket.mjs', async importOriginal => ({ ...await importOriginal(), isActiveGM: () => true }))

const { HP_BEFORE_OPTION } = await import('../morale.mjs')
const {
  initiativeModifier, maybeMountAttackPrompt, mountedAttackBonus, mountedChargeWeapon, mountedNote,
  onUpdateActorForMount
} = await import('../mounted.mjs')

const status = (id, mount) => ({ statuses: new Set([id]), flags: { dcc: { mount } }, update: vi.fn() })
const horse = { uuid: 'Actor.horse', name: 'Dobbin', type: 'NPC', system: { attributes: { init: { value: '-1' }, hp: { max: 20 } } } }
const rider = (mount, ...effects) => ({
  uuid: 'Actor.rider',
  name: 'Knight',
  type: 'Player',
  effects: [status('mounted', mount), ...effects],
  getFlag: () => undefined,
  system: { attributes: { init: { value: '+2' } }, abilities: { agl: { value: 10 } } }
})
const weapon = (name, system = {}) => ({
  name,
  system: { melee: true, damageWeapon: '1d8', damage: '1d8+2', ...system },
  clone: vi.fn(changes => ({ name, changes }))
})

const originalActors = game.actors
let posted
beforeEach(() => {
  posted = vi.spyOn(ChatMessage, 'create').mockResolvedValue({})
  vi.spyOn(game.settings, 'get').mockImplementation((scope, key) => key === 'mountSpookPrompt')
  foundry.utils.fromUuidSync = vi.fn(uuid => uuid === horse.uuid ? horse : null)
})
afterEach(() => {
  game.actors = originalActors
  vi.restoreAllMocks()
})

test('+1 on melee attacks against an unmounted target only', async () => {
  const mounted = rider()
  const onFoot = { effects: [] }
  expect(mountedAttackBonus(mounted, true, onFoot)).toBe(1)
  expect(mountedAttackBonus(mounted, false, onFoot)).toBe(0)
  expect(mountedAttackBonus(mounted, true, rider())).toBe(0)
  expect(mountedAttackBonus(mounted, true, undefined)).toBe(0)
  expect(mountedAttackBonus(onFoot, true, onFoot)).toBe(0)

  const actor = new DCCActor()
  actor.effects = mounted.effects
  const sword = { name: 'Longsword', system: { actionDie: '1d20', toHit: '+1', critRange: 20, melee: true } }
  const { libResult } = await actor.rollToHit(sword, { targets: { size: 1, first: () => ({ actor: onFoot }) } })
  expect(libResult.bonuses.find(b => b.id === 'maneuver:mounted')?.effect.value).toBe(1)
})

test('a mounted charge doubles the damage die of a lance or spear', () => {
  const charger = rider(undefined, status('charging'))
  expect(mountedChargeWeapon(charger, weapon('Lance')).changes).toEqual({ 'system.doubleIfMounted': true })
  expect(mountedChargeWeapon({ ...charger, type: 'NPC' }, weapon('Spear')).changes).toEqual({ 'system.damage': '(1d8)*2+2' })

  for (const [actor, item] of [
    [rider(), weapon('Lance')],
    [{ effects: [status('charging')] }, weapon('Lance')],
    [charger, weapon('Longsword')],
    [charger, weapon('Spear', { melee: false })],
    [charger, weapon('Lance', { doubleIfMounted: true })],
    [charger, weapon('Lance', { config: { damageOverride: '3d6' } })]
  ]) {
    expect(mountedChargeWeapon(actor, item)).toBe(item)
  }
})

test('the attack card notes the doubled damage, and the bonus when nothing is targeted', () => {
  const charger = rider(undefined, status('charging'))
  const localize = vi.spyOn(game.i18n, 'localize')
  const format = vi.spyOn(game.i18n, 'format')
  mountedNote(charger, weapon('Lance'), false)
  expect(localize).toHaveBeenCalledWith('DCC.MountedChargeNote')
  expect(format).toHaveBeenCalledWith('DCC.MountedNoTargetNote', { bonus: '+1' })
  expect(mountedNote(rider(), weapon('Longsword'), true)).toBeNull()
})

test('initiative uses the worse modifier, and the rider\'s own when the mount is unknown', () => {
  expect(initiativeModifier(rider({ uuid: horse.uuid }))).toBe(-1)
  expect(initiativeModifier(rider())).toBe(2)
  expect(initiativeModifier(rider({ uuid: 'Actor.deleted' }))).toBe(2)
})

test('a wound spooks a riding horse every time, a warhorse only the first time below half', async () => {
  const wound = (before, after) => onUpdateActorForMount(horse, { system: { attributes: { hp: { value: after } } } }, { [HP_BEFORE_OPTION]: before })
  const knight = rider({ uuid: horse.uuid, name: 'Dobbin', warhorse: false })
  game.actors = [knight]
  await wound(20, 19)
  expect(posted).toHaveBeenCalledTimes(1)
  await wound(19, 20) // healed
  await wound(5, 0) // down
  expect(posted).toHaveBeenCalledTimes(1)

  const mount = knight.effects[0].flags.dcc.mount
  mount.warhorse = true
  await wound(15, 10)
  expect(posted).toHaveBeenCalledTimes(1)
  await wound(10, 9)
  expect(posted).toHaveBeenCalledTimes(2)
  expect(knight.effects[0].update).toHaveBeenCalledWith({ 'flags.dcc.mount.halfHPChecked': true })
  mount.halfHPChecked = true
  await wound(12, 5)
  expect(posted).toHaveBeenCalledTimes(2)
})

test('an attack by a mount prompts its rider unless it is a warhorse', async () => {
  const knight = rider({ uuid: horse.uuid, warhorse: true })
  game.actors = [knight]
  await maybeMountAttackPrompt(horse)
  expect(posted).not.toHaveBeenCalled()
  knight.effects[0].flags.dcc.mount.warhorse = false
  await maybeMountAttackPrompt(horse)
  expect(posted).toHaveBeenCalledTimes(1)
})
