import { describe, test, expect, vi, beforeEach } from 'vitest'
import '../__mocks__/foundry.js'
import { applyImportedBirthAugur, birthAugurText, setBirthAugur } from '../birth-augur.mjs'

// applyImportedBirthAugur parses a luck mod + augur name out of free text and
// applies a matching compendium ActiveEffect — with four silent guard returns where a
// regex regression or a renamed pack would drop the effect unnoticed.

// A fake compendium pack: index of { name, _id } + getDocument returning a doc whose
// toObject() carries an _id the function must strip before create.
const makePack = (names) => ({
  index: names.map((name, i) => ({ name, _id: `e${i}` })),
  getDocument: vi.fn(async (id) => ({
    toObject: () => ({ _id: id, name: 'Effect', changes: [{ key: 'system.x', value: '1' }] })
  }))
})

let actor
beforeEach(() => {
  actor = { update: vi.fn(async () => {}), createEmbeddedDocuments: vi.fn(async () => {}) }
  globalThis.CONFIG = globalThis.CONFIG || {}
  globalThis.CONFIG.DCC = { ...(globalThis.CONFIG.DCC || {}), birthAugurEffectsPack: 'dcc.augurs' }
  globalThis.game = globalThis.game || {}
  globalThis.game.packs = { get: vi.fn(() => makePack(['Harsh winter', 'Bountiful harvest'])) }
})

describe('applyImportedBirthAugur', () => {
  test('sets the luck mod and applies the matching effect (id stripped)', async () => {
    await applyImportedBirthAugur(actor, 'Harsh winter (All attack rolls) (+2)')

    expect(actor.update).toHaveBeenCalledWith({ 'system.details.birthAugurLuckMod': 2 })
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1)
    const [docType, [effectData]] = actor.createEmbeddedDocuments.mock.calls[0]
    expect(docType).toBe('ActiveEffect')
    expect(effectData._id).toBeUndefined() // stripped before create
    expect(effectData.changes).toBeDefined()
  })

  test('parses a negative luck mod', async () => {
    await applyImportedBirthAugur(actor, 'Unlucky (Saving throws) (-1)')
    expect(actor.update).toHaveBeenCalledWith({ 'system.details.birthAugurLuckMod': -1 })
  })

  test('does not write a luck mod when no trailing (+N) is present', async () => {
    await applyImportedBirthAugur(actor, 'Harsh winter (All attack rolls)')
    expect(actor.update).not.toHaveBeenCalled()
    // augur name still resolves + applies the effect
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1)
  })

  test('no-ops on an empty augur name (text starting with a parenthetical)', async () => {
    await applyImportedBirthAugur(actor, '(+2)')
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled()
  })

  test('returns quietly when the compendium pack is missing', async () => {
    globalThis.game.packs.get = vi.fn(() => undefined)
    await applyImportedBirthAugur(actor, 'Harsh winter (+2)')
    expect(actor.update).toHaveBeenCalled() // luck mod still written before the pack lookup
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled()
  })

  test('returns quietly when no index entry starts with the augur name', async () => {
    globalThis.game.packs.get = vi.fn(() => makePack(['Some other augur']))
    await applyImportedBirthAugur(actor, 'Harsh winter (+2)')
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled()
  })

  test('matches case-insensitively via startsWith (augur name is a prefix of the effect name)', async () => {
    globalThis.game.packs.get = vi.fn(() => makePack(['Harsh Winter, the All-attack Augur']))
    await applyImportedBirthAugur(actor, 'harsh winter (+0)')
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1)
  })
})

describe('applyImportedBirthAugur speed', () => {
  test('the imported speed stays what the stat block says', async () => {
    globalThis.game.packs.get = vi.fn(() => ({
      index: [{ name: 'Wild child: Speed', _id: 'e0' }],
      getDocument: async () => ({
        toObject: () => ({ _id: 'e0', system: { changes: [{ key: 'system.attributes.speed.otherMod', value: '5 * @system.details.birthAugurLuckMod', type: 'add' }] } })
      })
    }))
    actor.system = { details: { birthAugurLuckMod: 2 }, attributes: { speed: { base: '40' } } }

    await applyImportedBirthAugur(actor, "Wild child (Speed, each +1 = +5' speed) (+2)")

    expect(actor.update).toHaveBeenLastCalledWith({ 'system.attributes.speed.base': '30' })
  })
})

describe('setBirthAugur', () => {
  beforeEach(() => {
    const pack = { ...makePack(['Harsh winter: All attack rolls', 'The bull: Melee attack rolls']), getIndex: vi.fn() }
    globalThis.game.packs.get = vi.fn(() => pack)
    actor.deleteEmbeddedDocuments = vi.fn(async () => {})
    actor.createEmbeddedDocuments = vi.fn(async () => [{ id: 'new' }])
    actor.effects = [
      { id: 'dragged', name: 'The bull: Melee attack rolls', flags: {} },
      { id: 'flagged', name: 'Renamed', flags: { dcc: { birthAugur: true } } },
      { id: 'curse', name: 'Curse', flags: {} },
      { id: 'new', name: 'Harsh winter: All attack rolls', flags: { dcc: { birthAugur: true } } }
    ]
  })

  test('writes the sheet fields and replaces only the old augur effects', async () => {
    await setBirthAugur(actor, 'e0', -1)

    expect(actor.update).toHaveBeenCalledWith({
      'system.details.birthAugur': 'Harsh winter (All attack rolls) (-1)',
      'system.details.birthAugurLuckMod': -1
    })
    expect(actor.createEmbeddedDocuments.mock.calls[0][1][0].flags.dcc.birthAugur).toBe(true)
    expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledWith('ActiveEffect', ['dragged', 'flagged'])
  })

  test('no augur clears the fields and the effects', async () => {
    await setBirthAugur(actor, null, 2)

    expect(actor.update).toHaveBeenCalledWith({ 'system.details.birthAugur': '', 'system.details.birthAugurLuckMod': 0 })
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled()
    expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledWith('ActiveEffect', ['dragged', 'flagged', 'new'])
  })

  test('the sheet text finds its own entry again, with or without "The"', async () => {
    const { findBirthAugurEntry } = await import('../birth-augur.mjs')
    const index = [{ name: 'The bull: Melee attack rolls' }, { name: 'Fox\u2019s cunning: Find/disable traps' }]
    expect(findBirthAugurEntry(index, birthAugurText(index[0].name, 1))).toBe(index[0])
    expect(findBirthAugurEntry(index, 'Bull (Melee attack rolls) (+1)')).toBe(index[0])
    expect(findBirthAugurEntry(index, "Fox's cunning (Find/disable traps) (+1)")).toBe(index[1])
  })
})
