/* global game */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'

const { engagedOpponents, rollFreeAttack } = await import('../withdrawal.mjs')

const original = { canvas: game.canvas, user: game.user, messages: game.messages, fromUuid: global.fromUuid }
const token = (name, x, disposition, extra = {}) => ({
  name, uuid: `Token.${name}`, x, y: 0, width: 1, height: 1, disposition, hidden: false, actor: { type: 'NPC', effects: [] }, ...extra
})

beforeEach(() => { game.user = { ...original.user, targets: new Set() } })
afterEach(() => {
  Object.assign(game, { canvas: original.canvas, user: original.user, messages: original.messages })
  global.fromUuid = original.fromUuid
})

test('opponents are adjacent enemies plus targets, without hidden, neutral or defeated tokens', () => {
  const hero = token('hero', 500, 1)
  const orc = token('orc', 600, -1)
  const pikeman = token('pikeman', 900, -1)
  const dead = token('dead', 600, -1, { actor: { type: 'NPC', effects: [{ statuses: new Set(['dead']) }] } })
  const others = [token('far', 800, -1), token('ally', 400, 1), token('bystander', 400, 0), token('lurker', 400, -1, { hidden: true }), dead]
  game.canvas = {
    dimensions: { size: 100, distance: 5 },
    tokens: { placeables: [hero, orc, pikeman, ...others].map(document => ({ document })) }
  }
  game.user.targets = new Set([{ document: pikeman }, { document: orc }])
  expect(engagedOpponents(hero, hero.actor)).toEqual([orc, pikeman])
})

test('a free attack is rolled once against the withdrawing token', async () => {
  const placeable = {}
  const orc = token('orc', 600, -1)
  orc.actor.items = [
    { id: 'bow', type: 'weapon', system: { melee: false } },
    { id: 'axe', type: 'weapon', system: { melee: true } }
  ]
  orc.actor.rollWeaponAttack = vi.fn()
  const documents = { 'Token.orc': orc, 'Token.hero': { object: placeable } }
  global.fromUuid = async uuid => documents[uuid]
  const flag = { uuid: 'Token.hero', name: 'Hero', opponents: [{ uuid: 'Token.orc', name: 'orc' }] }
  const message = { id: 'card', getFlag: () => flag }

  game.messages = []
  await rollFreeAttack(message, 'Token.orc')
  const [weaponId, options] = orc.actor.rollWeaponAttack.mock.calls[0]
  expect(weaponId).toBe('axe')
  expect(options.target).toBe(placeable)

  game.messages = [{ getFlag: () => options.freeAttack }]
  await rollFreeAttack(message, 'Token.orc')
  expect(orc.actor.rollWeaponAttack).toHaveBeenCalledTimes(1)
})
