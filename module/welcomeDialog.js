/* global game, foundry */

import { whileBusy } from './content-importer.mjs'
import { pubConstants } from './settings.js'

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api
const { TextEditor } = foundry.applications.ux

/**
 * @typedef {object} WelcomeConfig
 * @property {string} id         Package id. Namespace of the `showWelcomeDialog` setting.
 * @property {string} langRoot   i18n root holding `Heading`, `Info`, `Credits` and `Copyright`
 *                               (all optional), and optionally `ImportContentLabel`.
 * @property {string} title      Window title, either text or an i18n key.
 * @property {string} logo       Logo image path.
 * @property {Function} [onImport]  Called when the Import Content button is clicked.
 *                                  Resolves to true if the content is in the world, which
 *                                  closes the dialog. There is no button without it.
 */

/** The system's own welcome. Content modules pass their own (see content-welcome.mjs). */
const SYSTEM_WELCOME = {
  id: pubConstants.name,
  langRoot: `${pubConstants.langRoot}.Welcome`,
  title: `${pubConstants.langRoot}.Welcome.Title`,
  logo: pubConstants.dccLogoPath
}

class WelcomeDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {Partial<WelcomeConfig>} [welcome]  Defaults to the system's welcome
   */
  constructor (welcome = {}) {
    const config = { ...SYSTEM_WELCOME, ...welcome }
    super({ id: `${config.id}-welcome-dialog`, window: { title: config.title } })
    this._welcome = config
  }

  /** @inheritDoc */
  static DEFAULT_OPTIONS = {
    classes: ['dcc', 'welcome-dialog'],
    tag: 'aside',
    position: {
      width: 600,
      height: 'auto'
    },
    window: {
      resizable: true,
      minimizable: false
    },
    actions: {
      importContent: this.#importContent,
      doNotShow: this.#doNotShow
    }
  }

  static PARTS = {
    content: {
      template: `${pubConstants.templates}dialog-welcome.html`,
      scrollable: ['']
    }
  }

  /* -------------------------------------------- */

  /**
   * Construct and return the data object used to render the HTML template for this form application.
   * @return {Object}
   */
  async _prepareContext (options = {}) {
    const { id, langRoot, logo, onImport } = this._welcome
    const shared = `${pubConstants.langRoot}.Welcome`

    // The package's own text. A missing or empty key renders nothing.
    const own = (key) => {
      const path = `${langRoot}.${key}`
      return game.i18n.has(path) ? game.i18n.localize(path) : ''
    }
    const enriched = (key) => TextEditor.enrichHTML(own(key))

    return {
      name: id,
      heading: await enriched('Heading'),
      info: await enriched('Info'),
      credits: await enriched('Credits'),
      copyright: await enriched('Copyright'),
      logoURL: logo,
      logoAlt: game.i18n.localize(`${shared}.LogoAlt`),
      importContentLabel: onImport
        ? (own('ImportContentLabel') || game.i18n.localize('DCC.ContentWelcomeImportContent'))
        : '',
      closeLabel: game.i18n.localize(`${shared}.CloseLabel`),
      showWelcomeDialog: game.settings.get(id, 'showWelcomeDialog'),
      showWelcomeDialogLabel: game.i18n.localize(`${shared}.ShowWelcomeDialogLabel`),
      showWelcomeDialogHint: game.i18n.localize(`${shared}.ShowWelcomeDialogHint`)
    }
  }

  /* -------------------------------------------- */

  /**
   * Handle the do not show checkbox
   * @this {WelcomeDialog}
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @returns {Promise<void>}
   */
  static async #doNotShow (event, target) {
    game.settings.set(this._welcome.id, 'showWelcomeDialog', target.checked)
  }

  /**
   * Handle the import content button
   * @this {WelcomeDialog}
   * @param {PointerEvent} event   The originating click event
   * @param {HTMLElement} target   The capturing HTML element which defined a [data-action]
   * @returns {Promise<void>}
   */
  static async #importContent (event, target) {
    if (await whileBusy(target, this._welcome.onImport) === true) await this.close()
  }
}

export default WelcomeDialog
