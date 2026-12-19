/* global foundry, game, ui */

import { getPdfTemplateIndex, normalizePdfTemplateFolder, PDF_TEMPLATE_FOLDER_SETTING, scanPdfTemplates } from './template-folder.mjs'

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api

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
    classes: ['dcc-settings-menu'],
    tag: 'form',
    position: { width: 560, height: 'auto' },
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
      templates: Object.entries(index.templates).map(([id, path]) => ({ id, path })),
      font: index.font,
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
    const files = await pickTemplateFiles()
    if (!files.length) return
    const supported = files.filter(file => /\.(pdf|ttf|otf)$/i.test(file.name))
    if (supported.length !== files.length) {
      ui.notifications.warn(game.i18n.localize('DCC.PdfTemplateSettingsUploadUnsupported'))
    }
    if (!supported.length) return
    const FilePicker = foundry.applications.apps.FilePicker.implementation
    let uploaded = 0
    for (const file of supported) {
      const response = await FilePicker.upload('data', folder, file, {}, { notify: true })
      if (response) uploaded++
    }
    if (!uploaded) return
    await scanPdfTemplates(folder)
    if (this.rendered) await this.render()
  }

  static async #rescan () {
    await scanPdfTemplates()
    await this.render()
  }
}
