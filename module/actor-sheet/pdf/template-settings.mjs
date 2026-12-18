/* global foundry, game, ui */

import { getPdfTemplateIndex, PDF_TEMPLATE_FOLDER_SETTING, scanPdfTemplates } from './template-folder.mjs'

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api

/** Settings menu showing the selected template folder, its scan result, and a rescan action. */
export class DCCPdfTemplateSettings extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: 'dcc-pdf-template-settings',
    classes: ['dcc-settings-menu'],
    tag: 'form',
    position: { width: 560, height: 'auto' },
    window: {
      title: 'DCC.PdfTemplateSettingsTitle',
      icon: 'fa-solid fa-file-pdf',
      resizable: false
    },
    actions: {
      chooseFolder: DCCPdfTemplateSettings.#chooseFolder,
      rescan: DCCPdfTemplateSettings.#rescan
    }
  }

  static PARTS = {
    body: {
      template: 'systems/dcc/templates/dialog-pdf-templates.html'
    }
  }

  async _prepareContext () {
    const folder = game.settings.get('dcc', PDF_TEMPLATE_FOLDER_SETTING) || ''
    const index = getPdfTemplateIndex()
    return {
      folder,
      templates: Object.entries(index.templates).map(([id, path]) => ({ id, path })),
      font: index.font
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

  static async #rescan () {
    await scanPdfTemplates()
    await this.render()
  }
}
