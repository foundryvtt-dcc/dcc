/* global game, ui */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PDFDocument } from '../vendor/pdf-lib/pdf-lib.esm.min.mjs'
import funnelFieldNames from './fixtures/pdf-funnel-field-names.json'

async function makePdf (names, text) {
  const doc = await PDFDocument.create()
  const page = doc.addPage()
  const form = doc.getForm()
  for (const name of names) {
    const field = /^(Law|Neutral|Chaos)/.test(name) ? form.createCheckBox(name) : form.createTextField(name)
    if (text) field.setText(text)
    field.addToPage(page, { width: 20, height: 10 })
  }
  return new Uint8Array(await doc.save())
}

const pdfFiles = {
  'pdf-templates/a-cleric.pdf': await makePdf(['SP21']),
  'pdf-templates/b-zero.pdf': await makePdf(['Max HP', 'Action Dice']),
  'pdf-templates/c-funnel.pdf': await makePdf(funnelFieldNames),
  'pdf-templates/d-broken.pdf': new Uint8Array([1, 2, 3]),
  'pdf-templates/e-unknown.pdf': await makePdf(['Unrelated']),
  'pdf-templates/f%20filled%20wizard.pdf': await makePdf(['SP1', 'ME1'], 'Magic Missile')
}

let storedSettings
let browse
let lastPicker

beforeEach(() => {
  vi.resetModules()
  storedSettings = new Map([
    ['dcc.pdfTemplateFolder', 'pdf-templates'],
    ['dcc.pdfTemplateIndex', { folder: '', templates: {}, font: null }]
  ])
  browse = vi.fn(async () => ({
    target: 'pdf-templates',
    files: [
      'pdf-templates/b-zero.pdf',
      'pdf-templates/font.otf',
      'pdf-templates/a.ttf',
      'pdf-templates/c-funnel.pdf',
      'pdf-templates/a-cleric.pdf',
      'pdf-templates/e-unknown.pdf',
      'pdf-templates/d-broken.pdf',
      'pdf-templates/f%20filled%20wizard.pdf'
    ],
    dirs: []
  }))
  class MockFilePicker {
    constructor (options) {
      this.options = options
      lastPicker = this
    }

    static browse (...args) {
      return browse(...args)
    }

    async render () {
      return this
    }
  }
  lastPicker = null
  globalThis.foundry = {
    applications: {
      api: {
        ApplicationV2: class {},
        HandlebarsApplicationMixin: Base => class extends Base {}
      },
      apps: { FilePicker: { implementation: MockFilePicker } }
    },
    utils: { getRoute: path => `/${path}` }
  }
  globalThis.game = {
    user: { isGM: true },
    i18n: { lang: 'en', localize: key => key, format: (key, data) => `${key}:${JSON.stringify(data)}` },
    settings: {
      get: (namespace, key) => storedSettings.get(`${namespace}.${key}`),
      set: vi.fn(async (namespace, key, value) => storedSettings.set(`${namespace}.${key}`, value))
    }
  }
  globalThis.ui = { notifications: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }
  globalThis.fetch = vi.fn(async url => {
    const path = String(url).replace(/^\//, '')
    if (pdfFiles[path]) return { ok: true, arrayBuffer: async () => pdfFiles[path].buffer }
    return { ok: false, status: 404 }
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('PDF template folder scan', () => {
  test('records recognized single and funnel templates plus the first fallback font', async () => {
    const {
      scanPdfTemplates, getPdfTemplateIndex, getPdfTemplatePathForActor, getFunnelPdfTemplatePath,
      getFallbackFontPath, isAllowedPdfTemplateFolder
    } = await import('../actor-sheet/pdf/template-folder.mjs')
    expect(isAllowedPdfTemplateFolder('pdf-templates')).toBe(true)
    expect(isAllowedPdfTemplateFolder('')).toBe(false)
    expect(isAllowedPdfTemplateFolder('systems/dcc')).toBe(false)
    expect(isAllowedPdfTemplateFolder('modules')).toBe(false)
    const index = await scanPdfTemplates()
    expect(browse).toHaveBeenCalledWith('data', 'pdf-templates')
    expect(index).toEqual({
      folder: 'pdf-templates',
      templates: {
        cleric: 'pdf-templates/a-cleric.pdf',
        'zero-level': 'pdf-templates/b-zero.pdf',
        funnel: 'pdf-templates/c-funnel.pdf'
      },
      font: 'pdf-templates/a.ttf'
    })
    expect(getPdfTemplateIndex()).toEqual(index)
    expect(getPdfTemplatePathForActor({ classId: 'cleric', system: { details: { level: { value: 1 } } } }))
      .toBe('pdf-templates/a-cleric.pdf')
    expect(getPdfTemplatePathForActor({ classId: null, system: { details: { level: { value: 0 } } } }))
      .toBe('pdf-templates/b-zero.pdf')
    expect(getPdfTemplatePathForActor({ classId: 'unknown', system: { details: { level: { value: 1 } } } })).toBeNull()
    expect(getFunnelPdfTemplatePath()).toBe('pdf-templates/c-funnel.pdf')
    expect(getFallbackFontPath()).toBe('pdf-templates/a.ttf')
    expect(ui.notifications.info).toHaveBeenCalledWith(expect.stringContaining('"count":3'))
    // A filled-in copy is left out (an export would refuse it) and named to the Judge.
    expect(ui.notifications.warn).toHaveBeenCalledExactlyOnceWith(
      'DCC.PdfTemplateScanNotBlank:{"files":"f filled wizard.pdf"}')
  })

  test('clears the stored index when no folder is selected', async () => {
    const { scanPdfTemplates } = await import('../actor-sheet/pdf/template-folder.mjs')
    await expect(scanPdfTemplates('')).resolves.toEqual({ folder: '', templates: {}, font: null })
    expect(browse).not.toHaveBeenCalled()
  })

  test('does not browse for non-GM users', async () => {
    const { scanPdfTemplates } = await import('../actor-sheet/pdf/template-folder.mjs')
    game.user.isGM = false
    await scanPdfTemplates()
    expect(browse).not.toHaveBeenCalled()
  })

  test('settings window folder picker only accepts Data source folders', async () => {
    const { DCCPdfTemplateSettings } = await import('../actor-sheet/pdf/template-settings.mjs')
    const context = { rendered: true, render: vi.fn(async () => {}) }
    await DCCPdfTemplateSettings.DEFAULT_OPTIONS.actions.chooseFolder.call(context)
    expect(lastPicker.options).toMatchObject({ type: 'folder', current: 'pdf-templates' })
    await lastPicker.options.callback('public-folder', { activeSource: 'public' })
    await lastPicker.options.callback('systems/dcc', { activeSource: 'data' })
    expect(storedSettings.get('dcc.pdfTemplateFolder')).toBe('pdf-templates')
    expect(ui.notifications.warn).toHaveBeenCalledTimes(2)
    browse.mockImplementationOnce(async () => ({ target: 'new-folder', files: [], dirs: [] }))
    await lastPicker.options.callback('new-folder', { activeSource: 'data' })
    expect(storedSettings.get('dcc.pdfTemplateFolder')).toBe('new-folder')
    expect(storedSettings.get('dcc.pdfTemplateIndex')).toEqual({ folder: 'new-folder', templates: {}, font: null })
    expect(context.render).toHaveBeenCalledOnce()
  })

  test('a slower earlier scan cannot overwrite a newer scan result', async () => {
    let releaseFirst
    browse
      .mockImplementationOnce(() => new Promise(resolve => {
        releaseFirst = () => resolve({ target: 'pdf-templates', files: ['pdf-templates/a-cleric.pdf'], dirs: [] })
      }))
      .mockImplementationOnce(async () => ({
        target: 'pdf-templates', files: ['pdf-templates/b-zero.pdf'], dirs: []
      }))
    const { scanPdfTemplates, getPdfTemplateIndex } = await import('../actor-sheet/pdf/template-folder.mjs')
    const firstScan = scanPdfTemplates()
    const secondScan = await scanPdfTemplates()
    expect(secondScan.templates).toEqual({ 'zero-level': 'pdf-templates/b-zero.pdf' })
    releaseFirst()
    await firstScan
    expect(getPdfTemplateIndex().templates).toEqual({ 'zero-level': 'pdf-templates/b-zero.pdf' })
  })
})
