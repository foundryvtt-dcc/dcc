import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import { PDFDict, PDFDocument, PDFName, PDFString } from '../vendor/pdf-lib/pdf-lib.esm.min.mjs'
import { fillCharacterPdf, readPdfTemplate, writePdfFields } from '../actor-sheet/pdf/filler.mjs'
import { canExportCharacterPdf, canExportFunnelPdf } from '../actor-sheet/pdf/browser.mjs'
import { registerPdfSheetProfile } from '../actor-sheet/pdf/profiles.mjs'

async function sheet (names, setup) {
  const doc = await PDFDocument.create()
  const page = doc.addPage()
  const form = doc.getForm()
  for (const [i, name] of names.entries()) {
    form.createTextField(name).addToPage(page, { x: 25, y: 25 + i * 32, width: 200, height: 27 })
  }
  setup?.(form, page)
  return doc.save()
}

const actor = {
  name: 'Fenn',
  classId: 'warrior',
  system: { details: { level: { value: 1 } }, attributes: { hp: { value: 3, max: 7 } } }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('recognized blank single template fills shared but not class fields on a module profile mismatch', async () => {
  registerPdfSheetProfile({
    id: 'pdf-test-class',
    classId: 'pdf-test-class',
    signature: { all: ['Module Signature'] },
    fields: { Name: values => values.identity.name, Optional: () => 'Unavailable', Attack: () => '+1d10+10' },
    classFields: { Mutations: () => 'Foreign data' },
    portraitField: 'Portrait'
  })
  const source = await sheet(['Module Signature', 'Name', 'Mutations'], (form, page) => {
    form.createButton('Portrait').addToPage('', page, { x: 25, y: 150, width: 80, height: 80 })
    const attack = form.createTextField('Attack')
    attack.addToPage(page, { x: 25, y: 120, width: 55, height: 22 })
    attack.setFontSize(14)
  })
  const warnMismatch = vi.fn()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const portrait = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64')
  const { bytes, portraitFailed } = await fillCharacterPdf(source, actor, { warnMismatch, loadPortrait: () => portrait })
  const form = (await PDFDocument.load(bytes)).getForm()
  expect(form.getTextField('Name').getText()).toBe('Fenn')
  expect(form.getTextField('Attack').getText()).toMatch(/…$/)
  expect(form.getTextField('Mutations').getText()).toBeUndefined()
  expect(form.getButton('Portrait').acroField.getWidgets()[0].getAppearances().normal.dict.lookup(PDFName.of('Resources'), PDFDict).has(PDFName.of('XObject'))).toBe(true)
  expect(portraitFailed).toBe(false)
  expect(warnMismatch).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledWith(expect.any(String), ['Optional'])
  await expect(fillCharacterPdf(bytes, actor)).rejects.toMatchObject({ key: 'DCC.PdfTemplateNotBlank' })
  const portraitOnly = await PDFDocument.load(bytes)
  portraitOnly.getForm().getTextField('Name').setText(undefined)
  await expect(fillCharacterPdf(await portraitOnly.save(), actor)).rejects.toMatchObject({ key: 'DCC.PdfTemplateNotBlank' })
})

test('preserves long Warrior attack formulas in the official-size fields', async () => {
  vi.stubGlobal('CONFIG', { DCC: { critRanges: { 1: '19-20' } } })
  const doc = await PDFDocument.create()
  const page = doc.addPage()
  const form = doc.getForm()
  for (const [name, width, height] of [['Crit Range', 200, 27], ['M Attack', 55, 22], ['M Damage', 54, 24]]) {
    const field = form.createTextField(name)
    field.addToPage(page, { x: 25, y: 25, width, height })
    if (name !== 'Crit Range') field.setFontSize(14)
  }
  const source = await doc.save()
  const warrior = {
    ...actor,
    system: {
      ...actor.system,
      details: { ...actor.system.details, critRange: 1, attackDamageBonus: { melee: { value: '+1d10+3' } }, attackHitBonus: { melee: { value: '+1d10+10' } } }
    }
  }
  const { bytes } = await fillCharacterPdf(source, warrior)
  const filledForm = (await PDFDocument.load(bytes)).getForm()
  expect(filledForm.getTextField('M Attack').getText()).toBe('+1d10+10')
  expect(filledForm.getTextField('M Damage').getText()).toBe('+1d10+3')
})

test('rejects unknown and ambiguous templates', async () => {
  await expect(fillCharacterPdf(await sheet(['Name']), actor)).rejects.toMatchObject({ key: 'DCC.PdfUnsupportedTemplate' })
  await expect(fillCharacterPdf(await sheet(['SP21', 'Crit Range']), actor)).rejects.toMatchObject({ key: 'DCC.PdfUnsupportedTemplate' })
})

test('rejects a name inherited as the reset value of an otherwise blank form', async () => {
  const source = await sheet(['Max HP', 'Action Dice', 'Group.Name'], form => {
    const group = form.getTextField('Group.Name').acroField.getParent()
    group.dict.set(PDFName.of('DV'), PDFString.of('Previous actor'))
  })
  await expect(fillCharacterPdf(source, actor)).rejects.toMatchObject({ key: 'DCC.PdfTemplateNotBlank' })
})

test('uses the Latin font for Polish and asks the fallback loader for otherwise missing glyphs', async () => {
  const fetchStub = vi.fn(async url => ({
    ok: true,
    arrayBuffer: async () => new Uint8Array(await readFile(fileURLToPath(url))).buffer
  }))
  vi.stubGlobal('fetch', fetchStub)
  const fontsOf = async (bytes) => {
    const form = (await PDFDocument.load(bytes)).getForm()
    const fonts = form.acroForm.dict.lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
    return { form, fonts }
  }

  const polish = await writePdfFields(await readPdfTemplate(await sheet(['Name'])), new Map([['Name', 'Łukasz']]))
  const latinPdf = await fontsOf(polish.bytes)
  expect(latinPdf.form.getTextField('Name').getText()).toBe('Łukasz')
  expect(latinPdf.form.getTextField('Name').acroField.getDefaultAppearance()).toContain('/DCCPDFSansLatin-Regular')
  expect(latinPdf.fonts.has(PDFName.of('DCCPDFSansLatin-Regular'))).toBe(true)
  expect(fetchStub.mock.calls.map(([url]) => url.pathname.split('/').at(-1))).toEqual(['NotoSans-Regular.ttf'])

  const chineseTemplate = await readPdfTemplate(await sheet(['Chinese']))
  const loadFallbackFont = vi.fn(async () => null)
  const chinese = await writePdfFields(chineseTemplate, new Map([['Chinese', '李雷']]), { loadFallbackFont })
  const chinesePdf = await fontsOf(chinese.bytes)
  expect(chinesePdf.form.getTextField('Chinese').getText()).toBe('李雷')
  expect(chinese.invisible).toEqual(['Chinese'])
  expect(loadFallbackFont).toHaveBeenCalledOnce()
})

test('only an owner or Judge can export a PC', () => {
  expect(canExportCharacterPdf({ type: 'Player', isOwner: true }, { isGM: false })).toBe(true)
  expect(canExportCharacterPdf({ type: 'Player', isOwner: false }, { isGM: false })).toBe(false)
  expect(canExportCharacterPdf({ type: 'Player', isOwner: false }, { isGM: true })).toBe(true)
  expect(canExportCharacterPdf({ type: 'NPC', isOwner: true }, { isGM: true })).toBe(false)
  expect(canExportFunnelPdf({ type: 'Party' }, { isGM: true })).toBe(true)
  expect(canExportFunnelPdf({ type: 'Party' }, { isGM: false })).toBe(false)
  expect(canExportFunnelPdf({ type: 'Player' }, { isGM: true })).toBe(false)
})
