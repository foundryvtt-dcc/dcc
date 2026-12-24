import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import spanish from '../../lang/es.json'
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from '../vendor/pdf-lib/pdf-lib.esm.min.mjs'
import { fillFunnelPdf, getFunnelActors } from '../actor-sheet/pdf/funnel.mjs'
import fieldNames from './fixtures/pdf-funnel-field-names.json'

async function sheet (names, setup) {
  const doc = await PDFDocument.create()
  const page = doc.addPage([1800, 1000])
  const form = doc.getForm()
  for (const [i, name] of names.entries()) {
    const equipment = name.startsWith('Equipment')
    const weapon = name.startsWith('Weapon')
    const options = { x: 5 + i % 6 * 300, y: 5 + Math.floor(i / 6) * 45, width: weapon ? 106 : 250, height: weapon ? 14 : equipment ? 180 : 36 }
    if (/^(Law|Neutral|Chaos)[234]?$/.test(name)) form.createCheckBox(name).addToPage(page, options)
    else {
      const field = form.createTextField(name)
      if (equipment) field.enableMultiline()
      field.addToPage(page, options)
      field.setFontSize(weapon ? 12.24 : 10)
      if (name === 'Name') field.addToPage(page, { ...options, x: 5, y: 950 })
    }
  }
  await setup?.(doc, form, page)
  return doc.save()
}

const player = (name, alignment) => ({ name, type: 'Player', system: { details: { level: { value: 0 }, alignment } } })
let source
beforeAll(async () => {
  source = await sheet(fieldNames, async (doc, form) => {
    const font = await doc.embedFont(StandardFonts.TimesRoman)
    form.acroForm.dict.set(PDFName.of('DR'), doc.context.obj({ Font: { TemplateFont: font.ref } }))
    form.acroForm.dict.set(PDFName.of('DA'), PDFString.of('/TemplateFont 9 Tf'))
    form.acroForm.dict.set(PDFName.of('Q'), PDFNumber.of(1))
  })
})

afterEach(() => vi.unstubAllGlobals())

test('selects extant level-zero Player members in saved party order and refuses an empty export', async () => {
  const first = player('First', 'l')
  const second = player('Second', 'c')
  const actors = new Map([
    ['first', first],
    ['second', second],
    ['npc', { ...player('NPC'), type: 'NPC' }],
    ['veteran', { type: 'Player', system: { details: { level: { value: 1 } } } }]
  ])
  const members = ['second', 'npc', 'missing', 'veteran', 'first'].map(id => ({ id }))
  expect(getFunnelActors(members, actors)).toEqual([second, first])
  await expect(fillFunnelPdf(source, [])).rejects.toMatchObject({ key: 'DCC.PdfFunnelEmpty' })
})

test('fills four slots on one page with prepared data, quantities, and only known alignments', async () => {
  vi.stubGlobal('game', { i18n: { localize: key => spanish[key] } })
  const first = player('First', 'l')
  first.items = [
    { type: 'weapon', name: 'Two-handed sword', system: { damage: '1d10+2', container: 'chest' } },
    { type: 'weapon', name: 'Long ornate lance', system: { damage: '(1d8)*2+1d6+3[subdual]', melee: true, thrown: true } },
    { id: 'chest', type: 'container', name: 'An exceptionally long container name', system: {} }
  ]
  const second = player('Second', 'not-an-alignment')
  Object.assign(second.system.details, { occupation: { value: 'Ropemaker' }, xp: { value: 0 }, notes: { value: 'Spare torch' } })
  second.system.attributes = { hp: { value: 1, max: 4 }, speed: { value: 30 }, init: { value: '+2' }, ac: { value: 11 } }
  second.system.abilities = { agl: { value: 9, effectiveValue: 13, mod: 1 } }
  second.system.saves = { ref: { value: 2 }, frt: { value: 0 }, wil: { value: -1 } }
  second.system.currency = { pp: 0, gp: null, sp: 2, cp: 27 }
  second.items = [
    { type: 'armor', name: 'Shield', system: { quantity: 1, equipped: true, acBonus: '+1' } },
    { id: 'sling', type: 'weapon', name: 'Sling', system: { quantity: 1, damage: '1d4' } },
    { id: 'dagger', type: 'weapon', name: 'Dagger', system: { quantity: 2, damage: '1d4+2', container: 'pouch' } },
    { type: 'weapon', name: 'Ceremonial spear with an exceptionally long name', system: { quantity: 1, damage: '1d4+1d6+3', melee: true, thrown: true, container: 'bag' } },
    { type: 'weapon', name: 'Loose spear', system: { quantity: 1, damage: '1d6+0' } },
    { type: 'weapon', name: 'Spare bow', system: { quantity: 1, damage: '1d6', container: 'bag' } },
    { id: 'pouch', type: 'container', name: 'Pouch', system: { container: 'bag' } },
    { id: 'bag', type: 'container', name: 'Bag', system: {} },
    { id: 'rope', type: 'equipment', name: 'Rope', system: { quantity: 2, container: 'pouch' } },
    { type: 'treasure', name: 'Gem', system: { container: 'bag' } },
    { type: 'treasure', name: 'Loose gem', system: {} },
    { type: 'treasure', name: 'Coin purse', system: { isCoins: true, value: { pp: '0', ep: '0', gp: '3', sp: '0', cp: '0' }, container: 'bag' } },
    { type: 'treasure', name: 'Mixed purse', system: { isCoins: true, value: { pp: '0', ep: '0', gp: '3', sp: '1d6', cp: '0' } } },
    { type: 'treasure', name: 'Empty purse', system: { isCoins: true, value: { pp: '0', ep: '0', gp: '0', sp: '0', cp: '0' } } }
  ]
  const result = await fillFunnelPdf(source, [first, second, player('Third', 'n'), player('Fourth', 'c')])
  const doc = await PDFDocument.load(result.bytes)
  const form = doc.getForm()
  expect(doc.getPageCount()).toBe(1)
  expect(form.getFields().map(field => field.getName()).sort()).toEqual(fieldNames.map(name => `page1.${name}`))
  const expected = {
    Name: 'First',
    Name2: 'Second',
    Name3: 'Third',
    Name4: 'Fourth',
    Occupation2: 'Ropemaker',
    XP2: '0',
    HP2: '4',
    Speed2: '30',
    Init2: '+2',
    AC2: '11',
    AGI2: '13',
    AGImod2: '+1',
    Reflex2: '+2',
    Fort2: '+0',
    Will2: '-1',
    Equipment2: `2 ${spanish['DCC.CurrencyShortSP']}, 27 ${spanish['DCC.CurrencyShortCP']}\nShield (+1)\nPouch [Bag]\nBag\nRope ×2 [Pouch]\nLoose spear (1d6)\nSpare bow (1d6) [Bag]\nGem [Bag]\nLoose gem\nCoin purse (3 ${spanish['DCC.CurrencyShortGP']}) [Bag]\nMixed purse\nEmpty purse`,
    Weapons1: 'Two-handed sword (1d10+2)',
    Weapon12: 'Sling (1d4)',
    Weapon22: 'Dagger ×2 (1d4+2) [Pouch]',
    Notes2: 'Spare torch'
  }
  for (const [name, value] of Object.entries(expected)) expect(form.getTextField(`page1.${name}`).getText()).toBe(value)
  expect(form.getTextField('page1.Weapon32').getText()).toMatch(/^Cer.*… \(C\. a C\.: 1d4\+1d6\+3\)$/)
  expect(form.getTextField('page1.Weapons2').getText()).toMatch(/\(\(1d8\)\*2\+1d6\+3\[subdual\]\)$/)
  for (const name of ['Law', 'Neutral3', 'Chaos4']) expect(form.getCheckBox(`page1.${name}`).isChecked()).toBe(true)
  for (const name of ['Law2', 'Neutral2', 'Chaos2']) expect(form.getCheckBox(`page1.${name}`).isChecked()).toBe(false)
})

test('preserves independent editable fields and page-linked widgets across sheet copies', async () => {
  const { bytes } = await fillFunnelPdf(source, [player('First', 'l'), player('Second'), player('Third'), player('Fourth'), player('Fifth', 'n')])
  const doc = await PDFDocument.load(bytes)
  const form = doc.getForm()
  expect(doc.getPageCount()).toBe(2)
  expect(form.getFields()).toHaveLength(2 * fieldNames.length)
  expect(form.getTextField('page2.Name').getText()).toBe('Fifth')
  expect(form.getCheckBox('page2.Neutral').isChecked()).toBe(true)
  expect(form.getTextField('page2.Name2').getText()).toBeUndefined()
  expect(form.getCheckBox('page2.Law2').isChecked()).toBe(false)

  const parent = form.acroForm.dict
  const fonts = parent.lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
  expect(fonts.lookup(PDFName.of('TemplateFont'), PDFDict).get(PDFName.of('BaseFont'))).toBe(PDFName.of('Times-Roman'))
  expect(parent.lookup(PDFName.of('DA'), PDFString).decodeText()).toBe('/TemplateFont 9 Tf')
  expect(parent.lookup(PDFName.of('Q'), PDFNumber).asNumber()).toBe(1)
  for (const [index, page] of doc.getPages().entries()) {
    const prefix = `page${index + 1}.`
    const name = form.getTextField(`${prefix}Name`).acroField
    expect(name.getWidgets().map(widget => widget.P())).toEqual([page.ref, page.ref])
    const law = form.getCheckBox(`${prefix}Law`)
    expect(law.acroField.getWidgets()[0].P()).toBe(page.ref)
    const annotations = page.node.Annots().asArray()
    for (const widgetRef of [...name.Kids().asArray(), ...law.acroField.Kids().asArray()]) expect(annotations).toContain(widgetRef)
  }

  form.getTextField('page2.Name').setText('Edited')
  form.getCheckBox('page2.Neutral').uncheck()
  form.getCheckBox('page2.Chaos').check()
  const reopened = (await PDFDocument.load(await doc.save())).getForm()
  expect(reopened.getTextField('page1.Name').getText()).toBe('First')
  expect(reopened.getTextField('page2.Name').getText()).toBe('Edited')
  expect(reopened.getCheckBox('page1.Law').isChecked()).toBe(true)
  expect(reopened.getCheckBox('page1.Chaos').isChecked()).toBe(false)
  expect(reopened.getCheckBox('page2.Neutral').isChecked()).toBe(false)
  expect(reopened.getCheckBox('page2.Chaos').isChecked()).toBe(true)
})

test('refuses single-character, extra-field, mistyped, multipage, and filled templates', async () => {
  const actors = [player('First')]
  const unsupported = { key: 'DCC.PdfFunnelUnsupported' }
  await expect(fillFunnelPdf(await sheet(['Max HP', 'Action Dice']), actors)).rejects.toMatchObject(unsupported)
  await expect(fillFunnelPdf(await sheet([...fieldNames, 'Extra']), actors)).rejects.toMatchObject(unsupported)
  const doc = await PDFDocument.load(source)
  const form = doc.getForm()
  form.getTextField('Name').setText('Old entry')
  await expect(fillFunnelPdf(await doc.save(), actors)).rejects.toMatchObject({ key: 'DCC.PdfTemplateNotBlank' })
  form.getTextField('Name').setText(undefined)
  doc.addPage()
  await expect(fillFunnelPdf(await doc.save(), actors)).rejects.toMatchObject(unsupported)
  doc.removePage(1)
  form.removeField(form.getCheckBox('Law'))
  form.createTextField('Law').addToPage(doc.getPage(0))
  await expect(fillFunnelPdf(await doc.save(), actors)).rejects.toMatchObject(unsupported)
})
