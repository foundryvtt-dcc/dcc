/* global foundry, game, ui */

import { readPdfTemplate } from './filler.mjs'
import { isFunnelPdfTemplate } from './funnel.mjs'
import { detectPdfSheetProfile, pdfProfileForActor } from './profiles.mjs'

export const PDF_TEMPLATE_FOLDER_SETTING = 'pdfTemplateFolder'
export const PDF_TEMPLATE_INDEX_SETTING = 'pdfTemplateIndex'
export const FUNNEL_TEMPLATE_KEY = 'funnel'

const emptyIndex = folder => ({ folder, templates: {}, font: null })
let scanGeneration = 0

export function normalizePdfTemplateFolder (folder) {
  return typeof folder === 'string' ? folder.trim().replace(/^\/+|\/+$/g, '') : ''
}

/** Mirror Foundry's protected-folder rules for data uploads. */
export function isAllowedPdfTemplateFolder (folder) {
  const target = normalizePdfTemplateFolder(folder)
  if (!target || ['worlds', 'systems', 'modules'].includes(target)) return false
  const [packageType, packageId] = target.split('/')
  if (packageType === 'worlds' && packageId !== game.world?.id) return false
  if (packageType === 'worlds' && packageId === game.world?.id) return true
  if (packageType === 'systems' && packageId !== (game.system?.id ?? packageId)) return false
  if (packageType === 'systems' || packageType === 'modules') {
    const pkg = packageType === 'systems'
      ? (game.system ?? game.systems?.get?.(packageId))
      : game.modules?.get?.(packageId)
    return !!pkg?.flags?.canUpload
  }
  return true
}

/** Read the validated stored template index from world settings. */
export function getPdfTemplateIndex () {
  const stored = game.settings.get('dcc', PDF_TEMPLATE_INDEX_SETTING) ?? {}
  const templates = {}
  for (const [id, path] of Object.entries(stored.templates ?? {})) {
    if (typeof id === 'string' && typeof path === 'string' && id && path) templates[id] = path
  }
  return {
    folder: typeof stored.folder === 'string' ? stored.folder : '',
    templates,
    font: typeof stored.font === 'string' && stored.font ? stored.font : null
  }
}

export function storedTemplateUrl (path) {
  return foundry.utils.getRoute(path)
}

export function getPdfTemplatePathForActor (actor) {
  const profile = pdfProfileForActor(actor)
  return profile ? getPdfTemplateIndex().templates[profile.id] ?? null : null
}

export function getFunnelPdfTemplatePath () {
  return getPdfTemplateIndex().templates[FUNNEL_TEMPLATE_KEY] ?? null
}

export function getFallbackFontPath () {
  return getPdfTemplateIndex().font
}

/** Scan the configured data-directory folder as a GM and persist its template paths. */
export async function scanPdfTemplates (folder = game.settings.get('dcc', PDF_TEMPLATE_FOLDER_SETTING)) {
  if (!game.user?.isGM) return getPdfTemplateIndex()
  const target = normalizePdfTemplateFolder(folder)
  const generation = ++scanGeneration
  if (!target) {
    const index = emptyIndex('')
    if (generation === scanGeneration) await game.settings.set('dcc', PDF_TEMPLATE_INDEX_SETTING, index)
    return generation === scanGeneration ? index : getPdfTemplateIndex()
  }
  const isCurrent = () => generation === scanGeneration &&
    normalizePdfTemplateFolder(game.settings.get('dcc', PDF_TEMPLATE_FOLDER_SETTING)) === target

  let result
  try {
    result = await foundry.applications.apps.FilePicker.implementation.browse('data', target)
  } catch (error) {
    if (!isCurrent()) return getPdfTemplateIndex()
    console.error('DCC PDF export: template folder scan failed:', error)
    ui.notifications.error(game.i18n.format('DCC.PdfTemplateScanFailed', { error: error.message }))
    const index = emptyIndex(target)
    await game.settings.set('dcc', PDF_TEMPLATE_INDEX_SETTING, index)
    return index
  }
  if (!isCurrent()) return getPdfTemplateIndex()

  const files = (Array.isArray(result?.files) ? [...result.files] : [])
    .filter(path => typeof path === 'string')
    .sort((a, b) => a.localeCompare(b, game.i18n.lang))
  const templates = {}
  for (const path of files.filter(file => /\.pdf$/i.test(file))) {
    if (!isCurrent()) return getPdfTemplateIndex()
    try {
      const response = await fetch(storedTemplateUrl(path))
      if (!response.ok) throw new Error(`PDF HTTP ${response.status}`)
      const template = await readPdfTemplate(await response.arrayBuffer())
      const profile = detectPdfSheetProfile(template.fields.keys())
      const id = profile?.id ?? (isFunnelPdfTemplate(template) ? FUNNEL_TEMPLATE_KEY : null)
      if (!id) continue
      if (templates[id]) {
        console.warn(`DCC PDF export: ignoring duplicate ${id} template:`, path)
      } else {
        templates[id] = path
      }
    } catch (error) {
      console.warn('DCC PDF export: skipping unreadable template PDF:', path, error)
    }
  }
  if (!isCurrent()) return getPdfTemplateIndex()
  const fontPaths = files.filter(file => /\.(ttf|otf)$/i.test(file))
  const index = {
    folder: result?.target || target,
    templates,
    font: fontPaths[0] ?? null
  }
  await game.settings.set('dcc', PDF_TEMPLATE_INDEX_SETTING, index)
  ui.notifications.info(game.i18n.format('DCC.PdfTemplateScanComplete', { count: Object.keys(templates).length }))
  return index
}
