import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import { effectRollNotes, messageRollKinds, onPreCreateChatMessageForRollNotes } from '../effect-roll-notes.mjs'

const effect = (rollNote, extra = {}) => ({ name: 'Spider bite', flags: { dcc: { rollNote } }, ...extra })
const actorWith = (...effects) => ({
  name: 'Bob',
  system: { details: { birthAugurLuckMod: 2 } },
  allApplicableEffects: () => effects
})
const note = { rolls: ['save.frt'], value: '@system.details.birthAugurLuckMod' }

describe('messageRollKinds', () => {
  test.each([
    [{ isSave: true, Save: 'frt' }, ['save', 'save.frt']],
    [{ isToHit: true, isMelee: true }, ['attack', 'attack.melee']],
    [{ isToHit: true, isMelee: false }, ['attack', 'attack.missile']],
    [{ RollType: 'SpellCheck' }, ['spell']],
    [{ RollType: 'SpellCheck', SkillId: 'turnUnholy' }, []],
    [undefined, []]
  ])('%j', (flags, kinds) => {
    expect(messageRollKinds(flags)).toEqual(kinds)
  })
})

describe('effectRollNotes', () => {
  test('lists matching effects with their resolved value', () => {
    expect(effectRollNotes(actorWith(effect(note)), ['save', 'save.frt'])).toEqual([{ name: 'Spider bite', value: 2 }])
  })

  test('skips other rolls, disabled effects, unequipped items and zero', () => {
    const unequipped = { documentName: 'Item', type: 'weapon', system: { equipped: false } }
    const kinds = ['save', 'save.frt']
    expect(effectRollNotes(actorWith(effect(note)), ['save', 'save.wil'])).toEqual([])
    expect(effectRollNotes(actorWith(effect(note, { disabled: true })), kinds)).toEqual([])
    expect(effectRollNotes(actorWith(effect(note, { parent: unequipped })), kinds)).toEqual([])
    expect(effectRollNotes(actorWith(effect({ ...note, value: 0 })), kinds)).toEqual([])
  })
})

describe('onPreCreateChatMessageForRollNotes', () => {
  let originalChatMessage
  beforeEach(() => { originalChatMessage = globalThis.ChatMessage })
  afterEach(() => { globalThis.ChatMessage = originalChatMessage })

  test('records the notes on the message', () => {
    globalThis.ChatMessage = { getSpeakerActor: () => actorWith(effect(note)) }
    const message = { flags: { dcc: { isSave: true, Save: 'frt' } }, speaker: {}, updateSource: vi.fn() }
    onPreCreateChatMessageForRollNotes(message)
    expect(message.updateSource).toHaveBeenCalledWith({ 'flags.dcc.rollNotes': [{ name: 'Spider bite', value: 2 }] })
  })
})
