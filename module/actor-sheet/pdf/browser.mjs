/* global game, ui, foundry, Image */

import { fillCharacterPdf, PdfExportError } from './filler.mjs'
import { fillFunnelPdf, getFunnelActors } from './funnel.mjs'
import { getFallbackFontPath, getFunnelPdfTemplatePath, getPdfTemplatePathForActor, storedTemplateUrl } from './template-folder.mjs'

const exporting = new WeakSet()
const templatesUrl = 'https://goodman-games.com/dcc-rpg-character-sheets'

export function canExportCharacterPdf (actor, user) {
  return actor?.type === 'Player' && !!(user?.isGM || actor.isOwner)
}

function pickPdf () {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.pdf,application/pdf'
  input.hidden = true
  document.body.append(input)
  return new Promise(resolve => {
    const finish = file => {
      input.remove()
      resolve(file)
    }
    input.addEventListener('change', () => finish(input.files[0]), { once: true })
    input.addEventListener('cancel', () => finish(), { once: true })
    input.click()
  })
}

async function portraitPng (src) {
  if (!src) return undefined
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.src = src
  await image.decode()
  const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('DCC PDF export: could not encode portrait')
  return blob.arrayBuffer()
}

function warn (key) {
  ui.notifications.warn(game.i18n.localize(key))
}

async function loadFallbackFont () {
  const path = getFallbackFontPath()
  if (!path) return null
  const response = await fetch(storedTemplateUrl(path), { cache: 'no-cache' })
  if (!response.ok) throw new Error(`Fallback font HTTP ${response.status}`)
  return response.arrayBuffer()
}

function confirmPdfDialog ({ titleKey, headingKey, bodyKey, confirmKey, confirmIcon, showTemplateLink = false }) {
  const i18n = key => game.i18n.localize(key)
  const link = showTemplateLink
    ? `<p><a href="${templatesUrl}" target="_blank" rel="noopener noreferrer">${i18n('DCC.PdfExportTemplateLink')}</a></p>`
    : ''
  return foundry.applications.api.DialogV2.confirm({
    window: { title: i18n(titleKey) },
    position: { width: 420 },
    content: `<p><strong>${i18n(headingKey)}</strong></p><p>${i18n(bodyKey)}</p>${link}`,
    yes: {
      icon: confirmIcon,
      label: i18n(confirmKey),
      default: true
    },
    no: {
      icon: 'fa-solid fa-xmark',
      label: i18n('COMMON.Cancel'),
      default: false
    },
    rejectClose: false
  })
}

async function downloadPdf (sheet, canExport, suffix, { automaticPath, fill }) {
  if (!canExport() || exporting.has(sheet)) return
  exporting.add(sheet)
  try {
    let result
    if (automaticPath) {
      let bytes
      try {
        const response = await fetch(storedTemplateUrl(automaticPath))
        if (!response.ok) throw new Error(`Template HTTP ${response.status}`)
        bytes = await response.arrayBuffer()
      } catch (error) {
        console.warn('DCC PDF export: stored template unavailable, falling back to the file picker:', error)
        warn('DCC.PdfTemplateFetchFailed')
      }
      if (bytes) {
        try {
          result = await fill(bytes)
        } catch (error) {
          // The template loaded; say what was wrong with it before falling back.
          console.warn('DCC PDF export: stored template could not be filled, falling back to the file picker:', error)
          warn(error instanceof PdfExportError ? error.key : 'DCC.PdfTemplateFillFailed')
        }
      }
    }
    if (!canExport()) return
    if (!result) {
      const choose = await confirmPdfDialog({
        titleKey: 'DCC.PdfExportDialogTitle',
        headingKey: 'DCC.PdfExportStep1Title',
        bodyKey: 'DCC.PdfExportStep1Body',
        confirmKey: 'DCC.PdfExportChooseTemplate',
        confirmIcon: 'fa-solid fa-folder-open',
        showTemplateLink: true
      })
      if (!choose || !canExport()) return
      const file = await pickPdf()
      if (!file || !canExport()) return
      result = await fill(await file.arrayBuffer())
    }
    if (!canExport()) return
    const save = await confirmPdfDialog({
      titleKey: 'DCC.PdfExportDialogTitle',
      headingKey: 'DCC.PdfExportStep2Title',
      bodyKey: 'DCC.PdfExportStep2Body',
      confirmKey: 'DCC.PdfExportSave',
      confirmIcon: 'fa-solid fa-download'
    })
    if (!save || !canExport()) return
    if (result.invisible.length) warn('DCC.PdfUnsupportedGlyphs')
    if (result.portraitFailed) warn('DCC.PdfPortraitFailed')
    const filename = Array.from(sheet.actor.name ?? '', character => {
      return character.codePointAt(0) < 32 || /[<>:"/\\|?*]/.test(character) ? '_' : character
    }).join('').replace(/[ .]+$/g, '') || 'character'
    foundry.utils.saveDataToFile(result.bytes, 'application/pdf', `${filename}${suffix}.pdf`)
  } catch (error) {
    if (!(error instanceof PdfExportError)) console.error('DCC PDF export failed:', error)
    ui.notifications.error(game.i18n.localize(error instanceof PdfExportError ? error.key : 'DCC.PdfFailed'))
  } finally {
    exporting.delete(sheet)
  }
}

export function exportCharacterPdf (sheet) {
  const actor = sheet.actor
  return downloadPdf(sheet, () => canExportCharacterPdf(actor, game.user), '', {
    automaticPath: getPdfTemplatePathForActor(actor),
    fill: bytes => fillCharacterPdf(bytes, actor, {
      loadPortrait: () => portraitPng(actor.img),
      warnMismatch: () => warn('DCC.PdfClassMismatch'),
      loadFallbackFont
    })
  })
}

export function canExportFunnelPdf (actor, user) {
  return actor?.type === 'Party' && !!user?.isGM
}

export function exportFunnelPdf (sheet) {
  const canExport = () => canExportFunnelPdf(sheet.actor, game.user)
  if (!canExport() || exporting.has(sheet)) return
  const actors = getFunnelActors(sheet.members, game.actors)
  if (!actors.length) return warn('DCC.PdfFunnelEmpty')
  return downloadPdf(sheet, canExport, '-funnel', {
    automaticPath: getFunnelPdfTemplatePath(),
    fill: bytes => fillFunnelPdf(bytes, actors, { loadFallbackFont })
  })
}
