/**
 * Unit coverage for opposed checks on roll-request cards (#1170): which
 * result a click answers, and how the two totals compare. The card markup and
 * the dialog need a DOM and are covered by
 * `browser-tests/e2e/roll-request.spec.js`.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'

import { affectsOpposedCheck, applyOpposedCheckFlag, opposedCheckRef, opposedCheckState, refreshOpposedCheck } from '../opposed-check.mjs'

const doc = (id, flags, data = {}) =>
  ({ id, isContentVisible: true, whisper: [], getFlag: (_scope, key) => flags[key], ...data })

const request = doc('req', {
  opposed: { sides: [{ name: 'Torvald', actorUuid: 'Actor.a' }, { name: 'Ogre', actorUuid: 'Scene.s.Token.o' }] }
})
const result = (id, side, total, data = {}) =>
  doc(id, { opposedCheck: { request: 'req', side } }, { rolls: [{ total }], ...data })
const burn = (id, bonus) => doc(`burn-${id}-${bonus}`, { luckBurnFor: id, luckBurnBonus: bonus })

let originalGame, originalUi

function setMessages (...messages) {
  const contents = [request, ...messages]
  globalThis.game.messages = { contents, get: id => contents.find(m => m.id === id) }
}

beforeEach(() => {
  originalGame = globalThis.game
  originalUi = globalThis.ui
  globalThis.game = {}
  globalThis.ui = { chat: { updateMessage: vi.fn() } }
})

afterEach(() => {
  globalThis.game = originalGame
  globalThis.ui = originalUi
})

describe('opposedCheckRef', () => {
  const anchor = (messageId, actorUuid) =>
    ({ dataset: { actorUuid }, closest: () => messageId ? { dataset: { messageId } } : null })

  test('names the request and the side whose link was clicked', () => {
    setMessages(doc('plain', { rollRequest: true }))
    expect(opposedCheckRef(anchor('req', 'Scene.s.Token.o'))).toEqual({ request: 'req', side: 1 })
    expect(opposedCheckRef(anchor('plain', 'Actor.a'))).toBeNull()
    expect(opposedCheckRef(anchor(null, 'Actor.a'))).toBeNull()
  })

  test('the reference rides on the result as a flag, and only when there is one', () => {
    const flags = {}
    applyOpposedCheckFlag(flags, {})
    expect(flags).toEqual({})
    applyOpposedCheckFlag(flags, { opposedCheck: { request: 'req', side: 1 } })
    expect(flags).toEqual({ 'dcc.opposedCheck': { request: 'req', side: 1 } })
  })
})

describe('opposedCheckState', () => {
  test('null for a message that is not an opposed request', () => {
    setMessages()
    expect(opposedCheckState(doc('plain', {}))).toBeNull()
  })

  test('no outcome until both sides have rolled', () => {
    setMessages(result('r1', 0, 15))
    const state = opposedCheckState(request)
    expect(state.sides).toEqual([
      { name: 'Torvald', rolled: true, total: 15 },
      { name: 'Ogre', rolled: false, total: null }
    ])
    expect(state.complete).toBe(false)
    expect(state.winner).toBeNull()
  })

  test('the higher total wins and equal totals tie', () => {
    setMessages(result('r1', 0, 15), result('r2', 1, 12))
    expect(opposedCheckState(request)).toMatchObject({ complete: true, winner: 'Torvald', isPrivate: false })
    setMessages(result('r1', 0, 12), result('r2', 1, 12))
    expect(opposedCheckState(request)).toMatchObject({ complete: true, winner: null })
  })

  test('the latest roll counts, plus Luck burned on that roll only', () => {
    setMessages(result('r1', 0, 18), burn('r1', 5), result('r2', 1, 12), result('r3', 0, 10))
    expect(opposedCheckState(request)).toMatchObject({ winner: 'Ogre', sides: [{ total: 10 }, { total: 12 }] })
    setMessages(result('r2', 1, 12), result('r3', 0, 10), burn('r3', 1), burn('r3', 2))
    expect(opposedCheckState(request)).toMatchObject({ winner: 'Torvald', sides: [{ total: 13 }, { total: 12 }] })
  })

  test('a roll this user cannot read gives away neither its total nor the outcome', () => {
    const blind = { whisper: ['gm'], isContentVisible: false }
    setMessages(result('r1', 0, 15), result('r2', 1, 12, blind))
    expect(opposedCheckState(request)).toMatchObject({
      complete: false, winner: null, sides: [{ total: 15 }, { rolled: true, total: null }]
    })
    // The Judge reads it, and is told that others may not
    setMessages(result('r1', 0, 15), result('r2', 1, 12, { ...blind, isContentVisible: true }))
    expect(opposedCheckState(request)).toMatchObject({ complete: true, winner: 'Torvald', isPrivate: true })
  })

  test('Luck burned out of sight hides the total it changed', () => {
    const hidden = { ...burn('r1', 5), whisper: ['gm'], isContentVisible: false }
    setMessages(result('r1', 0, 10), hidden, result('r2', 1, 12))
    expect(opposedCheckState(request)).toMatchObject({ complete: false, sides: [{ total: null }, { total: 12 }] })
    setMessages(result('r1', 0, 10), { ...hidden, isContentVisible: true }, result('r2', 1, 12))
    expect(opposedCheckState(request)).toMatchObject({ winner: 'Torvald', isPrivate: true })
  })
})

describe('refreshOpposedCheck', () => {
  test('re-renders the request card for a result or a burn on one, and nothing else', async () => {
    const roll = result('r1', 0, 15)
    const luck = burn('r1', 2)
    setMessages(roll, luck)
    await refreshOpposedCheck(doc('chat', {}))
    expect(globalThis.ui.chat.updateMessage).not.toHaveBeenCalled()
    await refreshOpposedCheck(roll)
    await refreshOpposedCheck(luck)
    expect(globalThis.ui.chat.updateMessage.mock.calls).toEqual([[request], [request]])
  })

  test('only changes to the roll or its audience matter', () => {
    expect(affectsOpposedCheck({ whisper: [], blind: false })).toBe(true)
    expect(affectsOpposedCheck({ flags: {} })).toBe(false)
  })
})
