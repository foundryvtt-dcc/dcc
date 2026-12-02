/* global ChatMessage, foundry, game, uiNotificationsErrorMock */
/**
 * Luck burn in the Roll Modifier dialog (#963): the helper in
 * module/luck-burn.mjs and the dialog's LuckBurn term.
 *
 * Mocks for Foundry Classes/Functions are found in __mocks__/foundry.js
 **/

import { beforeEach, describe, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import { logAbilityChange } from '../ability-score-log.js'
import * as luckBurn from '../luck-burn.mjs'

// The Luck write itself (log entry, announcement) is covered in
// ability-score-log.test.js; here we only check what the term hands it.
vi.mock('../ability-score-log.js', async (importOriginal) => ({
  ...(await importOriginal()),
  logAbilityChange: vi.fn()
}))

const { buildLuckBurnTerm, luckBurnDescriptor, luckBurnFormula } = luckBurn
globalThis.__luckBurn = luckBurn
const { RollModifierDialog } = await import('../roll-modifier.js')
const proto = RollModifierDialog.prototype

function makeActor (classId, lck = 12) {
  return foundry.utils.mergeObject({
    name: 'Burner',
    type: 'Player',
    classId,
    system: { abilities: { lck: { value: lck } }, class: { luckDie: '1d4' } }
  }, {})
}

beforeEach(() => {
  vi.mocked(logAbilityChange).mockClear()
})

describe('luckBurnDescriptor', () => {
  test('a warrior burns +1 per point, a halfling +2, a thief rolls their luck die', () => {
    expect(luckBurnDescriptor(makeActor('warrior'))).toEqual({ lck: 12, luckDie: null, multiplier: 1 })
    expect(luckBurnDescriptor(makeActor('halfling'))).toEqual({ lck: 12, luckDie: null, multiplier: 2 })
    expect(luckBurnDescriptor(makeActor('thief'))).toEqual({ lck: 12, luckDie: 'd4', multiplier: 1 })
  })

  test('NPCs and PCs with no Luck left get no term', () => {
    expect(luckBurnDescriptor({ ...makeActor('warrior'), type: 'NPC' })).toBeNull()
    expect(buildLuckBurnTerm(makeActor('warrior', 0))).toBeNull()
  })
})

test('luckBurnFormula', () => {
  expect(luckBurnFormula(0, { multiplier: 2 })).toBe('+0')
  expect(luckBurnFormula(3, { multiplier: 2 })).toBe('+6')
  expect(luckBurnFormula(2, { luckDie: 'd3' })).toBe('+2d3')
})

describe('LuckBurn dialog term', () => {
  // A dialog `this` with a fake DOM holding the term's bonus and Luck fields.
  function openDialog (actor) {
    const t = { options: {}, _state: 1, getTermByIndex: proto.getTermByIndex }
    t._terms = t.terms = proto._constructTermsFromArray.call(t, [
      { type: 'Die', formula: '1d20' },
      buildLuckBurnTerm(actor, { source: 'Longsword' })
    ])
    const fields = {
      '#term-0': { value: '1d20' },
      '#term-1': { value: '+0' },
      '#luck-burn-lck-1': { value: '' }
    }
    t.element = { querySelector: (selector) => fields[selector] ?? null }
    const click = (mod) => RollModifierDialog.DEFAULT_OPTIONS.actions.modifyLuckBurn.call(
      t, { preventDefault () {} }, { dataset: { term: '1', mod } })
    return { t, fields, click }
  }

  beforeEach(() => {
    globalThis.foundry.applications.api.ApplicationV2.RENDER_STATES = { NONE: 0 }
    globalThis.Roll = class {
      constructor (formula) { this.formula = String(formula); this.options = {} }
      async evaluate () { this.total = 5; return this }
    }
  })

  test('opening spends nothing; submitting a 2-point halfling burn adds +4 and spends 2 Luck', async () => {
    const { t, fields, click } = openDialog(makeActor('halfling'))
    proto._constructRoll.call(t)
    expect(logAbilityChange).not.toHaveBeenCalled()

    await click('+1')
    await click('+1')
    expect(fields['#term-1'].value).toBe('+4')
    expect(fields['#luck-burn-lck-1'].value).toBe(10)

    const roll = proto._constructRoll.call(t)
    expect(roll.formula).toBe(`1d20+4[${game.i18n.localize('DCC.RollModifierLuckBurnTerm')}]`)
    expect(logAbilityChange).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Burner' }),
      { ability: 'lck', change: -2, type: 'luckSpend', source: 'Longsword' },
      { announce: true }
    )
  })

  test('a thief rolls the luck dice on submit, and a double submit spends once', async () => {
    const { t, click } = openDialog(makeActor('thief'))
    await click('+1')
    await click('+1')
    t._resolve = vi.fn()
    t.close = vi.fn()
    t._constructRoll = proto._constructRoll
    t._chosenMessageMode = proto._chosenMessageMode
    Object.defineProperty(t, 'roll', { get () { return this._roll } })
    const submit = RollModifierDialog.DEFAULT_OPTIONS.form.handler
    const event = { preventDefault () {} }
    await Promise.all([submit.call(t, event), submit.call(t, event)])
    expect(t._resolve).toHaveBeenCalledTimes(1)
    expect(t._resolve.mock.calls[0][0].formula)
      .toBe(`1d20+5[${game.i18n.localize('DCC.RollModifierLuckBurnTerm')} 2d4]`)
    expect(logAbilityChange).toHaveBeenCalledTimes(1)
  })

  test('the burn cannot go below 0 or above the Luck score', async () => {
    const { t, fields, click } = openDialog(makeActor('warrior', 1))
    await click('-1')
    expect(fields['#term-1'].value).toBe('+0')
    await click('+1')
    await click('+1')
    expect(fields['#term-1'].value).toBe('+1')
    expect(t.terms[1].points).toBe(1)
  })
})

describe('burning Luck after the roll', () => {
  const card = (actor, flags) => ({
    id: 'msg1',
    isContentVisible: true,
    flavor: 'Fortitude Save',
    rolls: [{ total: 13 }],
    speaker: { actor: 'a1' },
    getFlag: (_scope, key) => flags[key]
  })

  beforeEach(() => {
    ChatMessage.create = vi.fn(async data => data)
  })

  test('is offered on an owned PC check card, not on other cards or unowned actors', () => {
    const actor = { ...makeActor('warrior'), isOwner: true }
    ChatMessage.getSpeakerActor = vi.fn(() => actor)
    const { luckBurnMessageActor } = globalThis.__luckBurn
    expect(luckBurnMessageActor(card(actor, { RollType: 'SavingThrow' }))).toBe(actor)
    expect(luckBurnMessageActor(card(actor, { isToHit: true }))).toBe(actor)
    expect(luckBurnMessageActor(card(actor, { RollType: 'HitDice' }))).toBeNull()
    actor.isOwner = false
    expect(luckBurnMessageActor(card(actor, { RollType: 'SavingThrow' }))).toBeNull()
  })

  test('spends the Luck once and posts the new total', async () => {
    const actor = { ...makeActor('halfling'), isOwner: true }
    ChatMessage.getSpeakerActor = vi.fn(() => actor)
    // Stand in for the dialog: the player burns 2 points and submits
    game.dcc.DCCRoll = {
      createRoll: vi.fn(async ([term]) => {
        term.points = 2
        term.bonus = 4
        term.callback('+4', term)
        await term.pending
        return {}
      })
    }
    const format = vi.spyOn(game.i18n, 'format')
    await globalThis.__luckBurn.burnLuckAfterRoll(card(actor, { RollType: 'SavingThrow' }))
    expect(logAbilityChange).toHaveBeenCalledTimes(1)
    expect(logAbilityChange).toHaveBeenCalledWith(actor,
      { ability: 'lck', change: -2, type: 'luckSpend', source: 'Fortitude Save' }, { announce: false })
    expect(ChatMessage.create).toHaveBeenCalledTimes(1)
    expect(format).toHaveBeenCalledWith('DCC.LuckBurnAfterRoll',
      { name: 'Burner', roll: 'Fortitude Save', points: 2, bonus: '+4', before: 13, after: 17 })
    format.mockRestore()
  })

  test('a failed follow-up card reports the Luck as already spent instead of rejecting (#1116)', async () => {
    const actor = { ...makeActor('halfling'), isOwner: true }
    ChatMessage.getSpeakerActor = vi.fn(() => actor)
    game.dcc.DCCRoll = {
      createRoll: vi.fn(async ([term]) => {
        term.points = 2
        term.bonus = 4
        term.callback('+4', term)
        await term.pending
        return {}
      })
    }
    // A rejected create, then one a preCreate hook cancelled (resolves undefined)
    ChatMessage.create = vi.fn().mockRejectedValueOnce(new Error('no card')).mockResolvedValueOnce(undefined)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    uiNotificationsErrorMock.mockClear()

    for (const calls of [1, 2]) {
      // Rejecting would reach the caller's "adjust Luck manually" message
      await expect(globalThis.__luckBurn.burnLuckAfterRoll(card(actor, { RollType: 'SavingThrow' }))).resolves.toBeUndefined()
      expect(uiNotificationsErrorMock).toHaveBeenCalledTimes(calls)
    }
    expect(logAbilityChange).toHaveBeenCalledTimes(2)
    expect(uiNotificationsErrorMock).toHaveBeenLastCalledWith('DCC.LuckBurnCardFailed',
      { format: { name: 'Burner', points: '2', bonus: '+4' }, permanent: true, console: false })
    consoleError.mockRestore()
  })
})

describe('burning Luck for an ally (#1063)', () => {
  const card = (speakerActor, flags) => ({
    id: 'msg1',
    isContentVisible: true,
    flavor: 'Reflex Save',
    speaker: { actor: speakerActor.id },
    rolls: [{ total: 11, formula: '1d20' }],
    getFlag: (_scope, key) => flags[key]
  })
  const pc = (id, classId, overrides = {}) => ({ ...makeActor(classId), id, name: id, isOwner: true, ...overrides })
  const stubDialog = (points, bonus) => {
    game.dcc.DCCRoll = {
      createRoll: vi.fn(async ([term], _data, options) => {
        expect(term.multiplier).toBe(2)
        term.points = points
        term.bonus = bonus
        term.callback(`+${bonus}`, term)
        await term.pending
        return { options }
      })
    }
  }

  beforeEach(() => {
    ChatMessage.create = vi.fn(async data => data)
  })

  test('offers only owned PCs with the trait and Luck left, never the roller, and only on PC cards', () => {
    const { luckBurnAllyBurners } = globalThis.__luckBurn
    const ally = pc('ally', 'warrior')
    const halfling = pc('halfling', 'halfling')
    const rollingHalfling = pc('rolling', 'halfling')
    game.actors = {
      contents: [
        ally,
        halfling,
        rollingHalfling,
        pc('unowned', 'halfling', { isOwner: false }),
        pc('broke', 'halfling', makeActor('halfling', 0))
      ]
    }
    ChatMessage.getSpeakerActor = vi.fn(() => ally)
    expect(luckBurnAllyBurners(card(ally, { RollType: 'SavingThrow' }))).toEqual([halfling, rollingHalfling])
    expect(luckBurnAllyBurners(card(ally, { RollType: 'HitDice' }))).toEqual([])

    ChatMessage.getSpeakerActor = vi.fn(() => rollingHalfling)
    expect(luckBurnAllyBurners(card(rollingHalfling, { isToHit: true }))).toEqual([halfling])

    const npc = pc('npc', 'warrior', { type: 'NPC' })
    ChatMessage.getSpeakerActor = vi.fn(() => npc)
    expect(luckBurnAllyBurners(card(npc, { RollType: 'SavingThrow' }))).toEqual([])
  })

  test('neither burn entry is offered on a private roll this user cannot read', () => {
    const { luckBurnAllyBurners, luckBurnMessageActor } = globalThis.__luckBurn
    const ally = pc('Mira', 'warrior')
    const halfling = pc('Bilbo', 'halfling')
    game.actors = { contents: [ally, halfling] }
    ChatMessage.getSpeakerActor = vi.fn(() => ally)
    const hidden = { ...card(ally, { isToHit: true }), isContentVisible: false }
    expect(luckBurnAllyBurners(hidden)).toEqual([])
    expect(luckBurnMessageActor(hidden)).toBeNull()
  })

  test('the follow-up card stays as private as the roll it follows', async () => {
    const ally = pc('Mira', 'warrior')
    game.actors = { contents: [ally, pc('Bilbo', 'halfling')] }
    ChatMessage.getSpeakerActor = vi.fn(() => ally)
    stubDialog(1, 2)
    await globalThis.__luckBurn.burnLuckForAlly({ ...card(ally, { RollType: 'SavingThrow' }), whisper: ['gm1'], blind: true })
    expect(ChatMessage.create.mock.calls[0][0]).toMatchObject({ whisper: ['gm1'], blind: true })
  })

  test('spends the burner\'s Luck at their rate and posts the ally\'s new total as the burner', async () => {
    // Names with markup reach the card escaped
    const ally = pc('Mira', 'warrior', { name: 'Mira <b>' })
    const halfling = pc('Bilbo', 'halfling', { name: 'Bilbo & Co' })
    game.actors = { contents: [ally, halfling] }
    ChatMessage.getSpeakerActor = vi.fn(() => ally)
    stubDialog(1, 2)
    const getSpeaker = vi.spyOn(ChatMessage, 'getSpeaker')
    const format = vi.spyOn(game.i18n, 'format')

    await globalThis.__luckBurn.burnLuckForAlly(card(ally, { RollType: 'SavingThrow' }))

    expect(logAbilityChange).toHaveBeenCalledTimes(1)
    expect(logAbilityChange).toHaveBeenCalledWith(halfling,
      { ability: 'lck', change: -1, type: 'luckSpend', source: 'LuckBurnForAllySource' }, { announce: false })
    expect(format).toHaveBeenCalledWith('DCC.LuckBurnForAllySource', { ally: 'Mira <b>', roll: 'Reflex Save' })
    expect(getSpeaker).toHaveBeenCalledWith({ actor: halfling })
    expect(format).toHaveBeenCalledWith('DCC.LuckBurnForAlly',
      { ally: 'Mira &lt;b&gt;', name: 'Bilbo &amp; Co', roll: 'Reflex Save', points: 1, bonus: '+2', before: 11, after: 13 })
    expect(ChatMessage.create.mock.calls[0][0].flags.dcc).toEqual({ RollType: 'LuckBurn', luckBurnFor: 'msg1', luckBurnBonus: 2 })
    format.mockRestore()
    getSpeaker.mockRestore()
  })

  test('asks whose Luck when several PCs qualify, and spends nothing if the chooser is closed', async () => {
    const ally = pc('Mira', 'warrior')
    const first = pc('Bilbo', 'halfling')
    const second = pc('Rosie', 'halfling')
    game.actors = { contents: [ally, first, second] }
    ChatMessage.getSpeakerActor = vi.fn(() => ally)
    stubDialog(1, 2)
    const wait = vi.fn().mockResolvedValueOnce('Rosie').mockResolvedValueOnce(null)
    foundry.applications.api.DialogV2 = { wait }

    await globalThis.__luckBurn.burnLuckForAlly(card(ally, { RollType: 'SavingThrow' }))
    expect(wait.mock.calls[0][0].buttons.map(b => b.label)).toEqual(['Bilbo', 'Rosie'])
    expect(wait.mock.calls[0][0].classes).toContain('dcc-chooser')
    expect(vi.mocked(logAbilityChange).mock.calls[0][0]).toBe(second)

    vi.mocked(logAbilityChange).mockClear()
    await globalThis.__luckBurn.burnLuckForAlly(card(ally, { RollType: 'SavingThrow' }))
    expect(logAbilityChange).not.toHaveBeenCalled()
  })

  test('spends nothing if the ally is deleted while the chooser is open (#1116)', async () => {
    const ally = pc('Mira', 'warrior')
    game.actors = { contents: [ally, pc('Bilbo', 'halfling'), pc('Rosie', 'halfling')] }
    ChatMessage.getSpeakerActor = vi.fn(() => ally)
    stubDialog(1, 2)
    foundry.applications.api.DialogV2 = {
      wait: vi.fn(async () => {
        ChatMessage.getSpeakerActor = vi.fn(() => undefined)
        return 'Rosie'
      })
    }

    await globalThis.__luckBurn.burnLuckForAlly(card(ally, { RollType: 'SavingThrow' }))
    expect(game.dcc.DCCRoll.createRoll).not.toHaveBeenCalled()
    expect(logAbilityChange).not.toHaveBeenCalled()
  })
})
