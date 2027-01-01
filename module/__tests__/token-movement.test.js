/* global CONFIG, foundry, game */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import { MOVEMENT_COLORS, movementColor, registerTokenMovement } from '../token-movement.mjs'

vi.mock('../actor-level-change.js')

const makeActor = (speed = {}, actionDice = '1d20') => ({
  effects: [],
  system: { attributes: { speed: { value: "30'", fly: '', ...speed }, actionDice: { value: '1d20' } }, config: { actionDice } },
  testUserPermission: () => true
})
const makeToken = (actor, started = true) => ({ actor, document: { combatant: { combat: { started } } } })

/** A path of [action, feet] legs; returns the last waypoint. */
const path = (...legs) => legs.reduce((previous, [action, feet]) => ({
  previous, action, measurement: { cost: previous.measurement.cost + feet }
}), { previous: null, measurement: { cost: 0 } })

beforeEach(() => {
  global.canvas = { ...global.canvas, grid: { units: 'ft' } }
})

describe('movementColor', () => {
  test.each([
    ['1d20', 30, 'normal'],
    ['1d20', 35, 'actions'],
    ['1d20', 65, 'tooFar'],
    ['1d20,1d16', 90, 'actions'],
    ['1d20,1d16', 95, 'tooFar']
  ])('with %s, %i feet at speed 30 is %s', (dice, feet, color) => {
    expect(movementColor(makeToken(makeActor({}, dice)), path(['walk', feet]))).toBe(MOVEMENT_COLORS[color])
  })

  test('counts each leg against its own speed', () => {
    const token = makeToken(makeActor({ fly: '60' }))
    expect(movementColor(token, path(['walk', 15], ['fly', 30]))).toBe(MOVEMENT_COLORS.normal)
    expect(movementColor(token, path(['walk', 15], ['fly', 35]))).toBe(MOVEMENT_COLORS.actions)
  })

  test('has no color when the limit is unknown', () => {
    const actor = makeActor()
    expect(movementColor(makeToken(actor), path(['climb', 10], ['walk', 10]))).toBeNull()
    expect(movementColor(makeToken(actor, false), path(['walk', 10]))).toBeNull()
    expect(movementColor(makeToken({ ...actor, testUserPermission: () => false }), path(['walk', 10]))).toBeNull()
    global.canvas.grid.units = 'm'
    expect(movementColor(makeToken(actor), path(['walk', 10]))).toBeNull()
  })

  test('has no color with the setting off', () => {
    game.settings.get.mockReturnValueOnce(false)
    expect(movementColor(makeToken(makeActor()), path(['walk', 10]))).toBeNull()
  })

  test('a rider moves at the mount\'s speed, or an unknown one', () => {
    const rider = makeActor()
    rider.effects = [{ statuses: new Set(['mounted']), flags: { dcc: { mount: { uuid: 'Actor.horse' } } } }]
    foundry.utils.fromUuidSync = vi.fn(() => makeActor({ value: '60' }))
    expect(movementColor(makeToken(rider), path(['walk', 60]))).toBe(MOVEMENT_COLORS.normal)
    foundry.utils.fromUuidSync = vi.fn(() => null)
    expect(movementColor(makeToken(rider), path(['walk', 60]))).toBeNull()
  })
})

test('registerTokenMovement limits flying and infers the mode of a creature that cannot walk', () => {
  class CoreTokenDocument {
    _inferMovementAction () { return 'walk' }
  }
  CONFIG.Token = { documentClass: CoreTokenDocument, movement: { actions: { fly: { canSelect: token => token.coreAllows }, burrow: {}, climb: { costMultiplier: 2 } } } }
  foundry.canvas = { placeables: { tokens: { TokenRuler: class {} } } }
  registerTokenMovement()

  const { fly, burrow, climb } = CONFIG.Token.movement.actions
  const flyer = makeActor({ value: "0'", fly: "30'" })
  expect(fly.canSelect({ actor: makeActor(), coreAllows: true })).toBe(false)
  expect(fly.canSelect({ actor: flyer, coreAllows: true })).toBe(true)
  expect(fly.canSelect({ actor: flyer, coreAllows: false })).toBe(false)
  expect(burrow.canSelect({ actor: null })).toBe(true)

  // A rider can fly when the mount can
  const rider = makeActor()
  rider.effects = [{ statuses: new Set(['mounted']), flags: { dcc: { mount: { uuid: 'Actor.griffon' } } } }]
  foundry.utils.fromUuidSync = vi.fn(() => flyer)
  expect(fly.canSelect({ actor: rider, coreAllows: true })).toBe(true)

  // Core doubles climbing; a climb speed is already the distance climbed
  expect(climb.getCostFunction({ actor: makeActor() })(10)).toBe(20)
  expect(climb.getCostFunction({ actor: makeActor({ climb: "10'" }) })(10)).toBe(10)

  const { documentClass: DCCTokenDocument } = CONFIG.Token
  const infer = actor => Object.assign(new DCCTokenDocument(), { actor })._inferMovementAction()
  expect(infer(flyer)).toBe('fly')
  expect(infer(makeActor({ fly: '30' }))).toBe('walk')
})
