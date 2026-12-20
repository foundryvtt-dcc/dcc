/* global foundry, game, ui */

import { pdfSheetProfileLabel } from './profiles.mjs'
import {
  FUNNEL_TEMPLATE_KEY, getPdfTemplateIndex, isAllowedPdfTemplateFolder, normalizePdfTemplateFolder,
  PDF_TEMPLATE_FOLDER_SETTING, scanPdfTemplates, templateFileName as fileName
} from './template-folder.mjs'

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api

const sheetLabel = id => id === FUNNEL_TEMPLATE_KEY ? game.i18n.localize('DCC.PdfSheetFunnel') : pdfSheetProfileLabel(id)

function pickTemplateFiles () {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = '.pdf,.ttf,.otf,application/pdf,font/ttf,font/otf'
  input.hidden = true
  document.body.append(input)
  return new Promise(resolve => {
    const finish = files => {
      input.remove()
      resolve(Array.from(files ?? []))
    }
    input.addEventListener('change', () => finish(input.files), { once: true })
    input.addEventListener('cancel', () => finish([]), { once: true })
    input.click()
  })
}

/** Settings menu showing the selected template folder, its scan result, and folder/upload/rescan actions. */
export class DCCPdfTemplateSettings extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: 'dcc-pdf-template-settings',
    classes: ['dcc-settings-menu', 'pdf-template-settings'],
    tag: 'form',
    position: { width: 660, height: 'auto' },
    window: {
      title: 'DCC.PdfTemplateSettingsTitle',
      icon: 'fa-solid fa-file-pdf',
      resizable: false,
      contentClasses: ['standard-form']
    },
    actions: {
      chooseFolder: DCCPdfTemplateSettings.#chooseFolder,
      uploadTemplates: DCCPdfTemplateSettings.#uploadTemplates,
      rescan: DCCPdfTemplateSettings.#rescan
    }
  }

  static PARTS = {
    body: {
      template: 'systems/dcc/templates/dialog-pdf-templates.html',
      scrollable: ['']
    },
    footer: {
      template: 'templates/generic/form-footer.hbs'
    }
  }

  async _prepareContext () {
    const folder = game.settings.get('dcc', PDF_TEMPLATE_FOLDER_SETTING) || ''
    const index = getPdfTemplateIndex()
    return {
      folder,
      templates: Object.entries(index.templates).map(([id, path]) => ({ id, label: sheetLabel(id), path, name: fileName(path) })),
      font: index.font,
      fontName: index.font ? fileName(index.font) : null,
      buttons: [
        { type: 'button', action: 'chooseFolder', icon: 'fa-solid fa-folder-open', label: 'DCC.PdfTemplateSettingsChooseFolder' },
        {
          type: 'button',
          action: 'uploadTemplates',
          icon: 'fa-solid fa-upload',
          label: 'DCC.PdfTemplateSettingsUpload',
          disabled: !folder,
          tooltip: folder ? undefined : 'DCC.PdfTemplateSettingsChooseFirst'
        },
        { type: 'button', action: 'rescan', icon: 'fa-solid fa-rotate', label: 'DCC.PdfTemplateSettingsRescan' }
      ]
    }
  }

  static async #chooseFolder () {
    const FilePicker = foundry.applications.apps.FilePicker.implementation
    const picker = new FilePicker({
      type: 'folder',
      current: game.settings.get('dcc', PDF_TEMPLATE_FOLDER_SETTING) || '',
      callback: async (path, selectedPicker) => {
        if (selectedPicker?.activeSource !== 'data') {
          ui.notifications.warn(game.i18n.localize('DCC.PdfTemplateSettingsDataOnly'))
          return
        }
        if (!isAllowedPdfTemplateFolder(path)) {
          ui.notifications.warn(game.i18n.localize('DCC.PdfTemplateSettingsProtectedFolder'))
          return
        }
        await game.settings.set('dcc', PDF_TEMPLATE_FOLDER_SETTING, path)
        await scanPdfTemplates(path)
        if (this.rendered) await this.render()
      }
    })
    await picker.render({ force: true })
  }

  static async #uploadTemplates () {
    const folder = normalizePdfTemplateFolder(game.settings.get('dcc', PDF_TEMPLATE_FOLDER_SETTING))
    if (!folder) {
      ui.notifications.warn(game.i18n.localize('DCC.PdfTemplateSettingsChooseFirst'))
      return
    }
    if (!isAllowedPdfTemplateFolder(folder)) {
      ui.notifications.warn(game.i18n.localize('DCC.PdfTemplateSettingsProtectedFolder'))
      return
    }
    const files = await pickTemplateFiles()
    if (!files.length) return
    const supported = files.filter(file => /\.(pdf|ttf|otf)$/i.test(file.name))
    if (supported.length !== files.length) {
      ui.notifications.warn(game.i18n.localize('DCC.PdfTemplateSettingsUploadUnsupported'))
    }
    if (!supported.length) return
    const FilePicker = foundry.applications.apps.FilePicker.implementation
    let existingNames = new Set()
    try {
      const listing = await FilePicker.browse('data', folder)
      existingNames = new Set((listing?.files ?? [])
        .filter(path => typeof path === 'string')
        .map(path => decodeURIComponent(path.split('/').pop()).toLowerCase()))
    } catch (error) {
      ui.notifications.error(game.i18n.format('DCC.PdfTemplateScanFailed', { error: error.message }))
      return
    }
    const duplicates = supported.filter(file => existingNames.has(file.name.toLowerCase()))
    if (duplicates.length) {
      ui.notifications.warn(game.i18n.format('DCC.PdfTemplateSettingsUploadExisting', {
        files: duplicates.map(file => file.name).join(', ')
      }))
    }
    const toUpload = supported.filter(file => !existingNames.has(file.name.toLowerCase()))
    if (!toUpload.length) return
    let uploaded = 0
    const uploadedPdfs = []
    for (const file of toUpload) {
      const response = await FilePicker.upload('data', folder, file, {}, { notify: true })
      if (!response) continue
      uploaded++
      if (/\.pdf$/i.test(file.name)) {
        uploadedPdfs.push(typeof response.path === 'string' ? response.path : `${folder}/${file.name}`)
      }
    }
    if (!uploaded) return
    const index = await scanPdfTemplates(folder)
    const selectedPaths = new Set(Object.values(index?.templates ?? {}))
    const unused = uploadedPdfs.filter(path => !selectedPaths.has(path))
    if (unused.length) {
      ui.notifications.warn(game.i18n.format('DCC.PdfTemplateSettingsUploadUnused', { files: unused.join(', ') }))
    }
    if (this.rendered) await this.render()
  }

  static async #rescan () {
    await scanPdfTemplates()
    await this.render()
  }
}
