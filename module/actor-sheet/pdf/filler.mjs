import { collectPdfValues } from './collect.mjs'
import { detectPdfSheetProfile, matchesPdfClass, usesCompactCombatText } from './profiles.mjs'

export class PdfExportError extends Error {
  constructor (key, cause) {
    super(key, { cause })
    this.key = key
  }
}

export async function readPdfTemplate (bytes) {
  const pdf = await import('../../vendor/pdf-lib/pdf-lib.esm.min.mjs')
  try {
    const doc = await pdf.PDFDocument.load(bytes, { updateMetadata: false })
    const acroForm = doc.catalog.getAcroForm()
    if (!acroForm || acroForm.dict.has(pdf.PDFName.of('XFA'))) throw new PdfExportError('DCC.PdfUnsupportedTemplate')
    const form = doc.getForm()
    return { pdf, doc, form, fields: new Map(form.getFields().map(field => [field.getName(), field])) }
  } catch (error) {
    if (error instanceof PdfExportError) throw error
    throw new PdfExportError('DCC.PdfUnreadableTemplate', error)
  }
}

// Three distributed forms have sample text in /V, not /DV. Match the exact
// revisions and overwrite these particular fields even when actor data is absent.
const distributedPresets = {
  '1005953:549355756': ['F', 'Init', 'Weapons'],
  '1030974:1210778266': ['S'],
  '1166377:3993596290': ['L']
}

export function presetFields (bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  // This fingerprint is only a revision check: every allowed field is replaced.
  let hash = 2166136261
  for (const byte of data) hash = Math.imul(hash ^ byte, 16777619)
  return distributedPresets[`${data.length}:${hash >>> 0}`] ?? []
}

export function assertBlankPdf ({ pdf, doc, fields }, presets = []) {
  const richText = pdf.PDFName.of('RV')
  const current = pdf.PDFName.of('V')
  const fallback = pdf.PDFName.of('DV')
  const selected = entry => {
    if (!entry || entry === pdf.PDFName.of('Off')) return false
    if (entry instanceof pdf.PDFArray) return entry.size() > 0
    return entry.decodeText?.() !== ''
  }
  for (const field of fields.values()) {
    const { acroField } = field
    const inherited = key => doc.context.lookup(acroField.getInheritableAttribute(key))
    if (field instanceof pdf.PDFTextField) {
      // Rich-format fields may throw in getText() with no /V, even when blank.
      const rich = inherited(richText)
      const hasText = acroField.getValue()?.decodeText() && !presets.includes(field.getName())
      if (hasText || inherited(fallback)?.decodeText?.() || rich?.decodeText?.().replace(/<[^>]*>/g, '').trim()) {
        throw new PdfExportError('DCC.PdfTemplateNotBlank')
      }
    } else if (field instanceof pdf.PDFCheckBox || field instanceof pdf.PDFRadioGroup ||
      field instanceof pdf.PDFDropdown || field instanceof pdf.PDFOptionList) {
      if (selected(inherited(current)) || selected(inherited(fallback))) {
        throw new PdfExportError('DCC.PdfTemplateNotBlank')
      }
    }
  }
}

const fontCommand = /\/[^\s]+\s+([-+]?\d*\.?\d+)\s+Tf\b/g

function appearanceSize (entry) {
  const appearance = entry.getDefaultAppearance() ?? ''
  return Number([...appearance.matchAll(fontCommand)].at(-1)?.[1]) || 0
}

function fieldLayout (field, font, maxSize = Infinity) {
  const { acroField } = field
  const multiline = field.isMultiline()
  const lineHeight = font.heightAtSize(1) * 1.2
  const ascent = font.heightAtSize(1, { descender: false })
  const descent = Math.max(0, font.heightAtSize(1) - ascent)
  const minimumRow = multiline ? lineHeight + descent : ascent + 2 * descent
  const fallback = appearanceSize(acroField) || 11
  const widgets = acroField.getWidgets().map(widget => {
    const rect = widget.getRectangle()
    const rotate = (widget.getAppearanceCharacteristics()?.getRotation() ?? 0) % 180 !== 0
    const inset = 2 * (1 + (widget.getBorderStyle()?.getWidth() ?? 0))
    const height = (rotate ? rect.width : rect.height) - inset
    const size = Math.max(1, Math.min(appearanceSize(widget) || fallback, height / minimumRow, maxSize))
    return {
      widget,
      size,
      width: ((rotate ? rect.height : rect.width) - inset) / size,
      rows: Math.max(1, Math.floor((height / size - descent) / lineHeight + 1e-6))
    }
  })
  return {
    widgets,
    width: Math.min(...widgets.map(widget => widget.width)),
    rows: multiline ? Math.min(...widgets.map(widget => widget.rows)) : 1,
    multiline,
    maxLength: field.getMaxLength() ?? Infinity
  }
}

function measureText (text, font, layout, display) {
  const widthOf = value => font.widthOfTextAtSize(display(value), 1)
  const oneLine = text.replace(/\s*\n\s*/g, ' ')
  if (!layout.multiline) return widthOf(oneLine) <= layout.width ? oneLine : null

  const rows = []
  for (const line of text.split('\n')) {
    let row = ''
    // Break at words where possible, at a character boundary for long words or unspaced scripts.
    for (const token of line.match(/\S+|\s+/gu) ?? []) {
      if (widthOf(row + token) <= layout.width) {
        row += token
      } else {
        if (row.trimEnd()) rows.push(row.trimEnd())
        row = ''
        if (!token.trim()) continue
        for (const character of token) {
          if (row && widthOf(row + character) > layout.width) {
            rows.push(row)
            row = ''
          }
          if (widthOf(character) > layout.width || rows.length >= layout.rows) return null
          row += character
        }
      }
      if (rows.length >= layout.rows) return null
    }
    rows.push(row.trimEnd())
    if (rows.length > layout.rows) return null
  }
  return rows.join('\n')
}

const normalizeText = text => text.replace(/\r\n?/g, '\n').replace(/\t/g, ' ')
const fullText = value => typeof value === 'string' ? value : value.text + (value.optionalSuffix ?? '')

function tryFitText (text, font, layout, display) {
  if (text.length > layout.maxLength) return null
  const wrapped = measureText(text, font, layout, display)
  return wrapped !== null && wrapped.length <= layout.maxLength ? wrapped : null
}

function fitText (text, font, layout, display, suffix = '') {
  const normalized = normalizeText(text)
  const fit = value => tryFitText(value, font, layout, display)
  const full = fit(normalized + suffix)
  if (full !== null) return full
  const characters = Array.from(normalized.slice(0, layout.maxLength))
  let first = 0
  let last = characters.length
  let clipped = fit('…' + suffix) ?? fit(suffix.trimStart()) ?? ''
  while (first <= last) {
    const midpoint = Math.floor((first + last) / 2)
    const candidate = fit(characters.slice(0, midpoint).join('').trimEnd() + '…' + suffix)
    if (candidate === null) last = midpoint - 1
    else {
      clipped = candidate
      first = midpoint + 1
    }
  }
  return clipped
}

function fitCompactText (value, field, font, layout, display) {
  const compact = fieldLayout(field, font, 8)
  // Keep the full label where readable, then drop the container before shortening the weapon name.
  for (const candidate of value.optionalSuffix ? [fullText(value), value.text] : [value.text]) {
    const normalized = normalizeText(candidate)
    for (const target of [layout, compact]) {
      const fitted = tryFitText(normalized, font, target, display)
      if (fitted !== null) return [fitted, target]
    }
  }
  const suffix = [value.keepSuffix, value.bareSuffix].filter(Boolean).map(normalizeText)
    .find(text => tryFitText(text.trimStart(), font, compact, display) !== null)
  if (suffix) {
    return [fitText(value.text.slice(0, -value.keepSuffix.length), font, compact, display, suffix), compact]
  }
  return [fitText(value.text, font, compact, display), compact]
}

function fontResources ({ pdf, doc, form }) {
  const dictionary = (parent, name) => {
    const key = pdf.PDFName.of(name)
    let dictionary = parent.lookupMaybe(key, pdf.PDFDict)
    if (!dictionary) {
      dictionary = doc.context.obj({})
      parent.set(key, dictionary)
    }
    return dictionary
  }
  return dictionary(dictionary(form.acroForm.dict, 'DR'), 'Font')
}

function glyphs (font) {
  const codePoints = new Set(font.getCharacterSet())
  return character => codePoints.has(character.codePointAt(0)) || /[\r\n\t]/.test(character)
}

const latinFontFile = 'NotoSans-Regular.ttf'
let fontkitPromise
let latinFontBytes

function getFontkit () {
  fontkitPromise ??= import('../../vendor/pdf-lib/fontkit.esm.min.mjs')
    .then(module => module.default)
    .catch(error => {
      fontkitPromise = undefined
      throw error
    })
  return fontkitPromise
}

function getLatinFontBytes () {
  latinFontBytes ??= fetch(new URL(`../../vendor/pdf-lib/${latinFontFile}`, import.meta.url)).then(response => {
    if (!response.ok) throw new Error(`Font HTTP ${response.status}`)
    return response.arrayBuffer()
  }).catch(error => {
    latinFontBytes = undefined
    throw error
  })
  return latinFontBytes
}

/** Values are strings, { text, optionalSuffix?, keepSuffix?, bareSuffix? }, checkbox state, or null. */
export async function writePdfFields (template, values, { portraitField, loadPortrait, loadFallbackFont } = {}) {
  const { pdf, doc, fields } = template
  const missing = []
  const invisible = []
  const writes = []
  for (const [name, value] of values) {
    const field = fields.get(name)
    const Type = typeof value === 'boolean' ? pdf.PDFCheckBox : pdf.PDFTextField
    if (!(field instanceof Type)) missing.push(name)
    else if (value !== null) writes.push([field, value])
  }
  const standard = await doc.embedFont(pdf.StandardFonts.Helvetica)
  const hasStandardGlyph = glyphs(standard)
  const resources = fontResources(template)
  const standardName = pdf.PDFName.of(standard.name)
  resources.set(standardName, standard.ref)

  const textWrites = writes.filter(([, value]) => typeof value !== 'boolean').map(([, value]) => fullText(value))
  const needsUnicodeFont = textWrites.some(text => Array.from(text).some(character => !hasStandardGlyph(character)))
  const candidates = [{ font: standard, hasGlyph: hasStandardGlyph }]
  if (needsUnicodeFont) {
    doc.registerFontkit(await getFontkit())
    const latin = await doc.embedFont(await getLatinFontBytes(), { subset: false })
    const resource = pdf.PDFName.of(latin.name)
    if (resources.has(resource)) throw new PdfExportError('DCC.PdfUnsupportedTemplate')
    resources.set(resource, latin.ref)
    const hasLatinGlyph = glyphs(latin)
    candidates.push({ font: latin, hasGlyph: hasLatinGlyph })
    const needsFallback = textWrites.some(text => Array.from(text).some(character =>
      !hasStandardGlyph(character) && !hasLatinGlyph(character)))
    if (needsFallback && loadFallbackFont) {
      try {
        const bytes = await loadFallbackFont()
        if (bytes) {
          const fallback = await doc.embedFont(bytes, { subset: false })
          const fallbackResource = pdf.PDFName.of(fallback.name)
          if (resources.has(fallbackResource)) {
            console.warn('DCC PDF export: fallback font conflicts with an existing PDF font:', fallback.name)
          } else {
            resources.set(fallbackResource, fallback.ref)
            candidates.push({ font: fallback, hasGlyph: glyphs(fallback) })
          }
        }
      } catch (error) {
        console.warn('DCC PDF export: fallback font could not be loaded:', error)
      }
    }
  }
  for (const [field, value] of writes) {
    if (typeof value === 'boolean') {
      if (value) field.check()
      else field.uncheck()
      field.defaultUpdateAppearances()
      continue
    }
    const characters = Array.from(fullText(value))
    let chosen = candidates[0]
    let fewestMissing = Infinity
    for (const candidate of candidates) {
      const missingGlyphs = characters.filter(character => !candidate.hasGlyph(character)).length
      if (missingGlyphs < fewestMissing) {
        chosen = candidate
        fewestMissing = missingGlyphs
      }
      if (missingGlyphs === 0) break
    }
    const { font, hasGlyph } = chosen
    const display = text => Array.from(text, character => hasGlyph(character) ? character : '?').join('')
    const original = fieldLayout(field, font)
    const [text, layout] = typeof value === 'string'
      ? [fitText(value, font, original, display), original]
      : fitCompactText(value, field, font, original, display)
    // A field can have several widgets, with different sizes and alignment (notably HP).
    const setFont = (entry, size) => {
      const appearance = entry.getDefaultAppearance() ?? ''
      entry.setDefaultAppearance(`${appearance.replace(fontCommand, '')} /${font.name} ${size} Tf`)
    }
    setFont(field.acroField, Math.min(11, ...layout.widgets.map(widget => widget.size)))
    for (const { widget, size } of layout.widgets) setFont(widget, size)
    const visible = display(text)
    field.setText(visible)
    const alignment = pdf.PDFName.of('Q')
    field.updateAppearances(font, (field, widget, font) => {
      const override = widget.dict.get(alignment)
      if (!override) return pdf.defaultTextFieldAppearanceProvider(field, widget, font)
      const dict = field.acroField.dict
      const previous = dict.get(alignment)
      dict.set(alignment, override)
      try {
        return pdf.defaultTextFieldAppearanceProvider(field, widget, font)
      } finally {
        if (previous) dict.set(alignment, previous)
        else dict.delete(alignment)
      }
    })
    if (visible !== text) {
      // Keep the PDF's Unicode value even when the bundled fonts cannot show a glyph.
      field.setText(text)
      invisible.push(field.getName())
    }
  }
  let portraitFailed = false
  if (portraitField) {
    const button = fields.get(portraitField)
    if (button instanceof pdf.PDFButton) {
      for (const widget of button.acroField.getWidgets()) {
        const characteristics = widget.getAppearanceCharacteristics()
        const appearances = Object.values(widget.getAppearances() ?? {})
        if (['I', 'RI', 'IX'].some(key => characteristics?.dict.has(pdf.PDFName.of(key))) || appearances.some(appearance =>
          appearance?.dict?.lookupMaybe(pdf.PDFName.of('Resources'), pdf.PDFDict)
            ?.lookupMaybe(pdf.PDFName.of('XObject'), pdf.PDFDict)?.keys().length)) {
          throw new PdfExportError('DCC.PdfTemplateNotBlank')
        }
        widget.removeRolloverAppearance()
      }
      // Don't encode a template's button caption using the standard font.
      button.updateAppearances(standard, () => [])
      if (loadPortrait) {
        try {
          const bytes = await loadPortrait()
          if (bytes) button.setImage(await doc.embedPng(bytes))
        } catch {
          portraitFailed = true
        }
      }
    } else missing.push(portraitField)
  }
  if (missing.length) console.warn('DCC PDF export: missing or incompatible fields:', missing)
  return { bytes: await doc.save({ updateFieldAppearances: false }), invisible, portraitFailed }
}

export async function fillCharacterPdf (bytes, actor, { loadPortrait, warnMismatch, loadFallbackFont } = {}) {
  const template = await readPdfTemplate(bytes)
  const profile = detectPdfSheetProfile(template.fields.keys())
  if (!profile) throw new PdfExportError('DCC.PdfUnsupportedTemplate')
  const presets = presetFields(bytes)
  assertBlankPdf(template, presets)
  const values = collectPdfValues(actor)
  const matches = matchesPdfClass(profile, values)
  if (!matches) warnMismatch?.()
  const mappings = matches ? { ...profile.fields, ...profile.classFields } : profile.fields
  const fields = new Map(Object.entries(mappings).map(([name, read]) => {
    const text = read(values, actor)
    return [name, text && usesCompactCombatText(read) ? { text } : text]
  }))
  for (const name of presets) {
    if (fields.get(name) == null) fields.set(name, '')
  }
  return writePdfFields(template, fields, { portraitField: profile.portraitField, loadPortrait, loadFallbackFont })
}
