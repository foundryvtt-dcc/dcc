/**
 * Unit coverage for module/spell-fumble.mjs (#965): which rolls a fumbled
 * wizard / elf spell card offers, and what the corruption roll records.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('../adapter/spell-input.mjs', () => ({
  loadPatronTaintTable: vi.fn(async () => null)
}))

const {
  rowCallsForD6,
  corruptionTierReferral,
  corruptionTierFormula,
  buildSpellFumbleFlag,
  spellFumbleHtml,
  rollSpellFumble,
  rollCorruptionTier
} = await import('../spell-fumble.mjs')

/** A RollTable stub: one row per [low, high, text]. */
const tableStub = (name, formula, rows) => ({
  name,
  formula,
  results: rows.map(([low, high, description]) => ({ range: [low, high], description })),
  getResultsForRoll (total) {
    return this.results.filter(r => total >= r.range[0] && total <= r.range[1])
  }
})

const TABLES = {
  'Chill Touch Misfire': tableStub('Chill Touch Misfire', '1d3', [[1, 3, 'The caster is chilled.']]),
  'Chill Touch Corruption': tableStub('Chill Touch Corruption', '1d8', [[1, 4, 'The caster\'s hands turn blue.'], [5, 8, 'minor corruption']]),
  'Table 5-3: Minor Corruption': tableStub('Table 5-3: Minor Corruption', '1d10', [[1, 1], [2, 9], [10, 10]].map(([a, b]) => [a, b, `Minor row ${a}`]))
}

let saved
let actor
let created
let nextDie

beforeEach(() => {
  saved = { game: globalThis.game, fromUuid: globalThis.fromUuid, Roll: globalThis.Roll, ChatMessage: globalThis.ChatMessage, foundry: globalThis.foundry, CONFIG: globalThis.CONFIG }
  globalThis.foundry = { applications: { ux: { TextEditor: { enrichHTML: async text => text } } } }
  globalThis.CONFIG = { sounds: { dice: 'dice' } }
  created = []
  nextDie = 1
  actor = {
    uuid: 'Actor.wiz',
    name: 'Zed',
    type: 'Player',
    isOwner: true,
    documentName: 'Actor',
    system: { abilities: { lck: { mod: 1 } }, class: { corruption: '<p>Old</p>', patron: '' } },
    update: vi.fn(async function (data) { actor.system.class.corruption = data['system.class.corruption'] })
  }
  globalThis.game = {
    settings: { get: vi.fn((scope, key) => key === 'spellFumbleRolls' ? true : '') },
    i18n: { localize: key => key, format: (key, data) => `${key} ${JSON.stringify(data)}` },
    packs: { get: () => null },
    tables: { getName: name => TABLES[name] ?? null, find: fn => Object.values(TABLES).find(fn) }
  }
  globalThis.fromUuid = vi.fn(async uuid => uuid === 'Actor.wiz' ? actor : null)
  // The die shows `nextDie`; the formula's flat modifiers are added on top.
  globalThis.Roll = class {
    constructor (formula) { this.formula = formula }
    async evaluate () {
      const mods = [...this.formula.matchAll(/([+-]\d+)/g)].reduce((sum, m) => sum + parseInt(m[1]), 0)
      this.total = nextDie + mods
      return this
    }

    async render () { return `<div class="roll">${this.formula}=${this.total}</div>` }
  }
  globalThis.ChatMessage = {
    getSpeaker: () => ({ alias: 'Zed' }),
    create: vi.fn(async data => { created.push(data); return data })
  }
})

afterEach(() => {
  Object.assign(globalThis, saved)
})

const spell = { name: 'Chill Touch', uuid: 'Actor.wiz.Item.ct', system: { level: 2 } }
let cardCount = 0
// Each card gets its own id: once-only rolls are remembered per card.
const card = record => ({ id: `m${++cardCount}`, getFlag: () => record })

describe('reading the result rows', () => {
  test('a row calls for the Luck d6 only when it names one', () => {
    expect(rowCallsForD6('Lost, failure, and worse! Roll 1d6 modified by Luck: (0 or less) ...')).toBe(true)
    expect(rowCallsForD6('Wurf mit 1W6 ...')).toBe(true)
    expect(rowCallsForD6('Lost. Failure. Takes 2d6 damage for 1d60 rounds.')).toBe(false)
  })

  test('a corruption row refers on only when it links a table or is just the tier phrase', () => {
    expect(corruptionTierReferral('major corruption;')).toBe('major')
    expect(corruptionTierReferral('minor')).toBe('minor')
    expect(corruptionTierReferral('@UUID[Compendium.x.RollTable.y]{Table 5-5: Greater Corruption}')).toBe('greater')
    expect(corruptionTierReferral('The caster grows scales; this counts as a minor corruption for later effects.')).toBe(null)
  })

  test('the tier roll is d10 minus spell level plus Luck', () => {
    expect(corruptionTierFormula({ spellLevel: 2 }, actor)).toBe('1d10-2+1')
    const augur = { ...actor, system: { ...actor.system, details: { corruptionOtherMod: -1 } } }
    expect(corruptionTierFormula({ spellLevel: 2 }, augur)).toBe('1d10-2+1-1')
  })
})

describe('the card offer', () => {
  const fumbled = { fumble: true, usesCorruption: true, tableResult: [{ description: 'Roll 1d6 modified by Luck' }] }

  test('a wizard natural 1 offers the rolls the spell has tables for', async () => {
    const record = await buildSpellFumbleFlag(actor, spell, fumbled)
    expect(record).toMatchObject({ actorUuid: 'Actor.wiz', spellLevel: 2, luck: true, misfire: true, corruption: true, patronTaint: false })
    const html = spellFumbleHtml(record, actor)
    expect(html).toContain('data-roll="luck"')
    expect(html).toContain('1d6+1')
    expect(html).not.toContain('data-roll="patronTaint"')
  })

  test('no offer for a cleric cast, a non-fumble, a spell without tables, or the setting off', async () => {
    expect(await buildSpellFumbleFlag(actor, spell, { ...fumbled, usesCorruption: false })).toBe(null)
    expect(await buildSpellFumbleFlag(actor, spell, { ...fumbled, fumble: false })).toBe(null)
    expect(await buildSpellFumbleFlag(actor, { ...spell, name: 'Invisibility' }, fumbled)).toBe(null)
    globalThis.game.settings.get = vi.fn(() => false)
    expect(await buildSpellFumbleFlag(actor, spell, fumbled)).toBe(null)
  })
})

describe('rolling corruption', () => {
  const record = { actorUuid: 'Actor.wiz', itemUuid: null, spellName: 'Chill Touch', spellLevel: 2, corruption: true }

  test('a specific result is appended to the caster\'s Corruption field', async () => {
    nextDie = 2
    await rollSpellFumble(card(record), 'corruption')
    expect(actor.system.class.corruption).toBe('<p>Old</p><p>The caster\'s hands turn blue. <em>(Chill Touch)</em></p>')
    expect(created[0].flags['dcc.corruptionTier']).toBeUndefined()
  })

  test('the corruption roll is made once per card', async () => {
    nextDie = 2
    const message = card(record)
    await rollSpellFumble(message, 'corruption')
    expect(await rollSpellFumble(message, 'corruption')).toBe(null)
    expect(actor.update).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(1)
  })

  test('a tier referral records nothing and hands on to the tier table, which clamps a low roll', async () => {
    nextDie = 6
    await rollSpellFumble(card(record), 'corruption')
    expect(actor.update).not.toHaveBeenCalled()
    const tierRecord = created[0].flags['dcc.corruptionTier']
    expect(tierRecord).toMatchObject({ tier: 'minor', spellLevel: 2 })

    // d10 shows 1: 1 - 2 + 1 = 0, below the table, so the lowest row applies.
    nextDie = 1
    await rollCorruptionTier(card(tierRecord))
    expect(actor.system.class.corruption).toContain('Minor row 1 <em>(Chill Touch)</em>')
  })

  test('a user who does not own the caster cannot roll', async () => {
    actor.isOwner = false
    expect(await rollSpellFumble(card(record), 'corruption')).toBe(null)
    expect(created).toHaveLength(0)
  })
})
