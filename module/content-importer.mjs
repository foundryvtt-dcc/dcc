/* global console, foundry, game, ui */

/**
 * Importing a content module's compendium packs into the world: the import
 * itself, and the dialog where the GM picks which packs to import.
 *
 * See docs/dev/CONTENT_MODULES.md.
 */

import { pubConstants } from './settings.js'
import { resolvePackId } from './utilities.js'

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api

/**
 * Import one pack. An Adventure unpacks its contents into the world; any other
 * pack's documents are copied into a folder.
 * @param {CompendiumCollection} pack
 * @param {boolean} enableNotes  Passed on to the system's own `importAdventure` listener,
 *                               which turns Map Notes on unless told not to
 * @returns {Promise<boolean>}  False if the GM declined to overwrite an adventure
 */
async function importPack (pack, enableNotes) {
  if (pack.documentName !== 'Adventure') {
    await pack.importAll()
    return true
  }
  let imported = false
  for (const adventure of await pack.getDocuments()) {
    const { created, updated } = await adventure.import({ dcc: { enableNotes } }) ?? {}
    if (Object.keys(created ?? {}).length || Object.keys(updated ?? {}).length) imported = true
  }
  return imported
}

/**
 * Import packs one after another, and tell the GM how it went. A pack that
 * fails is reported and doesn't stop the rest.
 * @param {string[]} packIds
 * @param {object} [options]
 * @param {boolean} [options.enableNotes=true]  Turn on the GM's Map Notes display if an
 *                                              adventure or scenes were imported
 * @returns {Promise<{imported: string[], failed: string[]}>}  Pack ids. A pack the GM
 *                                                             declined is in neither.
 */
export async function importPacks (packIds, { enableNotes = true } = {}) {
  const imported = []
  const failed = []
  let hasScenes = false

  for (const packId of packIds) {
    const pack = game.packs.get(packId)
    if (!pack) {
      ui.notifications.error(game.i18n.format('DCC.ContentWelcomePackNotFound', { pack: packId }))
      failed.push(packId)
      continue
    }
    try {
      if (!await importPack(pack, enableNotes)) continue
      imported.push(packId)
      hasScenes ||= ['Adventure', 'Scene'].includes(pack.documentName)
    } catch (err) {
      console.error(`DCC | Failed to import ${packId}`, err)
      ui.notifications.error(game.i18n.format('DCC.ContentImportFailed', { pack: pack.title, error: err.message }), { permanent: true })
      failed.push(packId)
    }
  }

  // Adventures place their area keys as map notes, which are hidden until this is on
  if (hasScenes && enableNotes) {
    await game.settings.set('core', 'notesDisplayToggle', true)
  }
  if (imported.length) {
    const packs = imported.map(packId => game.packs.get(packId).title).join(', ')
    ui.notifications.success(game.i18n.format('DCC.ContentImportDone', { packs }))
  }
  return { imported, failed }
}

/**
 * Show a button as busy while an import runs, so it can't be clicked twice.
 * @param {HTMLButtonElement} button
 * @param {Function} task
 * @returns {Promise<*>}  What the task returned
 */
export async function whileBusy (button, task) {
  const content = [...button.childNodes]
  const icon = document.createElement('i')
  icon.className = 'fas fa-spinner fa-spin'
  button.disabled = true
  button.replaceChildren(icon, game.i18n.localize('DCC.ContentImportBusy'))
  try {
    return await task()
  } finally {
    button.replaceChildren(...content)
    button.disabled = false
  }
}

/**
 * Lets the GM pick which of a content module's packs to import.
 */
export class ContentImporter extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {object} config
   * @param {string} config.moduleId
   * @param {Object<string, boolean>} config.packs  Pack names, each with whether it starts checked
   * @param {boolean} [config.enableNotes]          See `importPacks`
   */
  constructor ({ moduleId, packs, enableNotes }) {
    super({ id: `${moduleId}-content-importer` })
    this._moduleId = moduleId
    this._packs = packs
    this._enableNotes = enableNotes
  }

  /** @inheritDoc */
  static DEFAULT_OPTIONS = {
    classes: ['dcc', 'content-importer'],
    tag: 'form',
    position: {
      width: 600,
      height: 'auto'
    },
    window: {
      resizable: true,
      minimizable: false
    },
    form: {
      handler: ContentImporter.#onSubmit
    },
    actions: {
      checkAll: ContentImporter.#onCheckAll,
      uncheckAll: ContentImporter.#onUncheckAll
    }
  }

  static PARTS = {
    content: {
      template: `${pubConstants.templates}dialog-content-importer.html`,
      scrollable: ['.content-importer-packs']
    }
  }

  /** @inheritDoc */
  get title () {
    return game.i18n.format('DCC.ContentImporterTitle', { module: game.modules.get(this._moduleId).title })
  }

  /** The packs to offer, grouped by document type in the order the module lists them. */
  async _prepareContext () {
    const groups = new Map()
    for (const [name, checked] of Object.entries(this._packs)) {
      const packId = resolvePackId(this._moduleId, name)
      const pack = game.packs.get(packId)
      if (!pack) {
        console.warn(`DCC | ${this._moduleId}: compendium pack ${packId} was not found, so it can't be imported`)
        continue
      }
      if (!groups.has(pack.documentName)) {
        groups.set(pack.documentName, { label: pack.documentClass.metadata.labelPlural, packs: [] })
      }
      groups.get(pack.documentName).packs.push({ id: packId, title: pack.title, checked })
    }
    return { groups: [...groups.values()] }
  }

  /** @returns {HTMLInputElement[]} */
  get #checkboxes () {
    return [...this.element.querySelectorAll('input[name="packs"]')]
  }

  /** @this {ContentImporter} */
  static #onCheckAll () {
    for (const checkbox of this.#checkboxes) checkbox.checked = true
  }

  /** @this {ContentImporter} */
  static #onUncheckAll () {
    for (const checkbox of this.#checkboxes) checkbox.checked = false
  }

  /**
   * Import the checked packs. The dialog closes once they are all in; after a
   * failure it stays open with only what still needs importing checked.
   * @this {ContentImporter}
   */
  static async #onSubmit () {
    const packIds = this.#checkboxes.filter(checkbox => checkbox.checked).map(checkbox => checkbox.value)
    if (!packIds.length) {
      ui.notifications.warn('DCC.ContentImporterNothingChecked', { localize: true })
      return
    }
    const button = this.element.querySelector('button[type="submit"]')
    const { imported, failed } = await whileBusy(button, () => importPacks(packIds, { enableNotes: this._enableNotes }))
    if (!this.rendered) return // closed while the import ran
    if (imported.length === packIds.length) return this.close()
    for (const checkbox of this.#checkboxes) checkbox.checked = failed.includes(checkbox.value)
  }
}
