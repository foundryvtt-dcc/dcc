/* global game */

import { describe, expect, test } from 'vitest'
import '../__mocks__/foundry.js'
import { collectPdfValues } from '../actor-sheet/pdf/collect.mjs'
import { detectPdfSheetProfile, matchesPdfClass, pdfSheetProfileLabel, registerPdfSheetProfile } from '../actor-sheet/pdf/profiles.mjs'
import fieldNames from './fixtures/pdf-field-names.json'

const profileFor = (id) => detectPdfSheetProfile(fieldNames[id])

function render (fields, names, values) {
  return Object.fromEntries(names.map((name) => [name, fields[name](values)]))
}

describe('PDF sheet profiles', () => {
  test.each(Object.entries(fieldNames))('covers the exact field names and detects the %s template', (id, names) => {
    const profile = detectPdfSheetProfile(new Set(names))
    expect(profile?.id).toBe(id)
    const mapped = [...Object.keys(profile.fields), ...Object.keys(profile.classFields)]
    if (profile.portraitField) mapped.push(profile.portraitField)
    expect(mapped.sort()).toEqual(names)
    expect(profile.portraitField).toBe(id === 'zero-level' ? undefined : 'Character Portrait')
  })

  test('does not guess at unknown or ambiguous forms', () => {
    expect(detectPdfSheetProfile(['unrelated'])).toBeNull()
    expect(detectPdfSheetProfile(['SP21', 'L Weapon'])).toBeNull()
  })

  test('names profiles by their localized label, or by id without one', () => {
    const localize = game.i18n.localize
    game.i18n.localize = (key) => `[${key}]`
    try {
      registerPdfSheetProfile({ id: 'test-unlabelled', classId: 'bard', signature: { all: ['Bard Only'] }, fields: {} })
      expect(pdfSheetProfileLabel('wizard')).toBe('[DCC.Wizard]')
      expect(pdfSheetProfileLabel('zero-level')).toBe('[DCC.PdfSheetZeroLevel]')
      expect(pdfSheetProfileLabel('test-unlabelled')).toBe('test-unlabelled')
    } finally {
      game.i18n.localize = localize
    }
  })

  test('gates extras by canonical class or numeric level zero', () => {
    const zero = profileFor('zero-level')
    expect(matchesPdfClass(zero, { stats: { level: 0 } })).toBe(true)
    expect(matchesPdfClass(zero, { stats: { level: '0' } })).toBe(false)
    const thief = profileFor('thief')
    expect(matchesPdfClass(thief, { identity: { classId: 'thief' } })).toBe(true)
    expect(matchesPdfClass(thief, { identity: { classId: 'warrior' } })).toBe(false)
  })

  test('validates registration and snapshots the descriptor and its entries', () => {
    const write = () => 'Name'
    const descriptor = {
      id: 'test-pdf',
      classId: 'warrior',
      signature: { all: ['Test PDF', 'Test Name'], none: ['Unrelated'] },
      fields: { 'Test Name': write },
      classFields: { 'Test Notes': write }
    }
    expect(() => registerPdfSheetProfile({ ...descriptor, signature: { all: ['Test PDF'], none: ['Test PDF'] } })).toThrow(/overlap/i)
    expect(() => registerPdfSheetProfile({ ...descriptor, fields: { 'Test Name': 'not a function' } })).toThrow(/functions/i)
    expect(() => registerPdfSheetProfile({ ...descriptor, portraitField: 'Test Notes' })).toThrow(/overlap/i)
    expect(() => registerPdfSheetProfile({ ...descriptor, label: '' })).toThrow(/label/i)
    registerPdfSheetProfile(descriptor)
    expect(() => registerPdfSheetProfile(descriptor)).toThrow(/duplicate.*id/i)
    expect(() => registerPdfSheetProfile({
      ...descriptor,
      id: 'test-pdf-duplicate',
      signature: { all: ['Test Name', 'Test PDF'], none: ['Unrelated'] }
    })).toThrow(/duplicate.*signature/i)
    descriptor.signature.all.push('Changed')
    descriptor.signature.none.push('Test Name')
    descriptor.fields['Test Name'] = () => null
    delete descriptor.classFields['Test Notes']
    const profile = detectPdfSheetProfile(['Test PDF', 'Test Name'])
    expect(profile.fields['Test Name']).toBe(write)
    expect(profile.classFields['Test Notes']).toBe(write)
    expect([profile, profile.signature, profile.signature.all, profile.signature.none, profile.fields, profile.classFields]
      .every(Object.isFrozen)).toBe(true)
  })
})

describe('PDF field mappings', () => {
  test('exports prepared combat bonuses and the two different HP conventions', () => {
    const values = collectPdfValues({
      name: 'Clancy',
      system: {
        details: {
          level: { value: 0 },
          xp: { value: 7 },
          critRange: 19,
          attackBonus: '+1d4+1',
          attackHitBonus: { melee: { adjustment: '+2', value: '+1d4+2' }, missile: { adjustment: '-1', value: '+1d4' } },
          attackDamageBonus: { melee: { adjustment: '+1', value: '+1d4+1' }, missile: { adjustment: '-2', value: '+1d4-1' } },
          languages: 'Common, Dwarvish, Halfling, Undercommon, Orc',
          occupation: { value: 'Ropemaker' },
          title: { value: 'Squire' }
        },
        class: { className: 'Warrior' },
        attributes: { ac: { value: 14 }, hp: { value: 0, max: 3 }, critical: { die: '1d12', table: 'III' } },
        abilities: { str: { value: 8, mod: -1 }, agl: { value: 10, effectiveValue: 12, mod: 0 } },
        saves: { ref: { value: 2 } }
      }
    })
    const warrior = profileFor('warrior')
    expect(render(warrior.fields, ['Character Name', 'Class', 'Class Title', 'Occupation', 'Level', 'XP', 'AC', 'HP', 'STR', 'ST', 'AGI', 'A', 'R', 'Attack', 'M Attack', 'M Damage', 'R Attack', 'R Damage', 'Crit Die', 'Crit Table', 'Languages 1', 'Languages 2'], values)).toEqual({
      'Character Name': 'Clancy',
      Class: 'Warrior',
      'Class Title': 'Squire',
      Occupation: 'Ropemaker',
      Level: '0',
      XP: '7',
      AC: '14',
      HP: '3',
      STR: '8',
      ST: '-1',
      AGI: '12',
      A: '+0',
      R: '2',
      Attack: '+1d4+1',
      'M Attack': '+1d4+2',
      'M Damage': '+1d4+1',
      'R Attack': '+1d4',
      'R Damage': '+1d4-1',
      'Crit Die': '1d12',
      'Crit Table': 'III',
      'Languages 1': 'Common, Dwarvish, Halfling,',
      'Languages 2': 'Undercommon, Orc'
    })
    expect(warrior.classFields['Crit Range'](values)).toBe('19+')
    expect(render(profileFor('zero-level').fields, ['HP', 'Max HP', 'Melee', 'Melee dam', 'missile attack', 'missile dam', 'Agi'], values)).toEqual({
      HP: '0', 'Max HP': '3', Melee: '+1d4+2', 'Melee dam': '+1d4+1', 'missile attack': '+1d4', 'missile dam': '+1d4-1', Agi: '12'
    })
  })

  test('prints item details and containers, without rolling or double-counting treasure', () => {
    const values = collectPdfValues({
      system: { currency: { gp: 2 } },
      items: [
        { id: 'dagger', type: 'weapon', name: 'Dagger', system: { quantity: 2, damage: '1d4+2', container: 'pouch' } },
        { id: 'dual', type: 'weapon', name: 'Thrown Dagger', system: { melee: true, thrown: true, damage: '1d4+2+0' } },
        { id: 'club', type: 'weapon', name: 'Lashed club', system: { damage: '1d6+0[subdual]' } },
        { id: 'shield', type: 'armor', name: 'Shield', system: { quantity: 1, equipped: true, acBonus: 1 } },
        { id: 'bag', type: 'container', name: 'Bag', system: {} },
        { id: 'pouch', type: 'container', name: 'Pouch', system: { container: 'bag' } },
        { type: 'equipment', name: 'Rope', system: { quantity: 1, container: 'pouch' } },
        { type: 'equipment', name: 'Torch', system: { quantity: 3, container: 'missing' } },
        { type: 'treasure', name: 'Purse', system: { isCoins: true, value: { gp: '4' }, quantity: 1 } },
        { id: 'stash', type: 'treasure', name: 'Stash', system: { isCoins: true, value: { gp: '3' }, quantity: 1, container: 'bag' } },
        { type: 'treasure', name: 'Sealed Purse', system: { isCoins: true, value: { gp: '1d6' }, quantity: 1 } }
      ]
    })
    expect(render(profileFor('dwarf').fields, ['Weapons', 'Armor', 'Equipment', 'Treasure'], values)).toEqual({
      Weapons: `Dagger ×2 (1d4+2) [Pouch]\nThrown Dagger (${game.i18n.localize('DCC.PdfMeleeShort')}: 1d4+2)\nLashed club (1d6[subdual])`, Armor: 'Shield (+1)', Equipment: 'Bag\nPouch [Bag]\nRope [Pouch]\nTorch ×3', Treasure: `9 ${game.i18n.localize('DCC.CurrencyShortGP')}\nSealed Purse\nStash [Bag]`
    })
  })

  test('derives cleric relationship labels from alignment and keeps an absent relation blank', () => {
    const fields = profileFor('cleric').classFields
    expect(render(fields, ['Same', 'Adjacent', 'Opposed'], { identity: { alignment: 'n' } })).toEqual({
      Same: game.i18n.localize('DCC.AlignmentN'),
      Adjacent: ['DCC.AlignmentL', 'DCC.AlignmentC'].map((key) => game.i18n.localize(key)).join(', '),
      Opposed: null
    })
  })

  test('uses the prepared thief dice and skills with the form’s printed prefixes', () => {
    const values = collectPdfValues({
      system: {
        class: { luckDie: '1d6', backstab: '+4' },
        skills: { castSpellFromScroll: { die: '1d14' }, pickPockets: { value: '+2' }, handlePoison: { value: '0' } }
      }
    })
    expect(render(profileFor('thief').classFields, ['Luck', 'BStab', 'Cast', 'PP', 'Poison'], values)).toEqual({
      Luck: '6', BStab: '4', Cast: '14', PP: '2', Poison: '0'
    })
  })

  test('reserves the printed elf spells for exact normalized names and leaves the daily-use count blank', () => {
    const spells = [
      { name: 'Greater Patron Bond', level: 2, spellCheck: '+1', mercurialSummary: 'An effect' },
      { name: ' PATRON   bond ', level: 1, spellCheck: '+3', mercurialSummary: 'Bond notes' },
      { name: 'invoke Patron', level: 1, spellCheck: '+4', mercurialSummary: 'Invoke notes' }
    ]
    const fields = profileFor('elf').classFields
    expect(render(fields, ['C1', 'ME1', 'C2', 'ME2', 'SP3', 'SL3', 'C3', 'ME3', 'SP4', 'T'], { spells })).toEqual({
      C1: '+3',
      ME1: 'Bond notes',
      C2: '+4',
      ME2: 'Invoke notes',
      SP3: 'Greater Patron Bond',
      SL3: '2',
      C3: '+1',
      ME3: 'An effect',
      SP4: null,
      T: null
    })
    expect(fields.C1({ spells: spells.slice(0, 1) })).toBeNull()
  })
})
