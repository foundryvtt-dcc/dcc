/* global game */

/**
 * Welcome dialog and content import for content modules (adventures, source
 * books), so those modules can ship data only, with no JavaScript of their own.
 *
 * A module opts in from its manifest:
 *
 *   "flags": { "dcc": { "welcome": {
 *     "langRoot": "DCC.MyAdventure.Welcome",
 *     "import": { "adventures": "my-adventure-pack" }
 *   } } }
 *
 * A module that does run code can call `game.dcc.registerContentWelcome` during
 * `init` or `setup` instead, which also accepts a function for `import`.
 *
 * See docs/dev/CONTENT_MODULES.md.
 */

import { ContentImporter, importPacks } from './content-importer.mjs'
import { pubConstants } from './settings.js'
import { resolvePackId } from './utilities.js'
import WelcomeDialog from './welcomeDialog.js'

/**
 * @typedef {object} ContentWelcome
 * @property {string} langRoot   i18n root in the module's own language files holding
 *                               `Heading`, `Info`, `Credits` and `Copyright` (all optional)
 * @property {string} [logo]     Logo image path. Defaults to the DCC RPG logo.
 * @property {boolean} [showOnUpdate]  Also show the dialog once to each GM after the
 *                                     module's version changes, whatever the setting says
 * @property {ContentImport|Function} [import]  What the Import Content button does.
 *                                              No button without it.
 */

/**
 * @typedef {object} ContentImport
 * Pack names are a pack of this module, or a full `package.pack` id.
 * @property {string|string[]} [adventures]  Adventure pack(s) to import straight away
 * @property {Object<string, boolean>} [packs]  Packs of any type to offer in a dialog, each
 *                                              with whether it starts checked. Used instead
 *                                              of `adventures`.
 * @property {boolean} [enableNotes=true]  Turn on the GM's Map Notes display after importing
 *                                         an adventure or scenes
 */

/** Welcomes registered from code, by module id. These win over manifest flags. */
const registered = new Map()

/**
 * Register a content module's welcome from code. Call during `init` or `setup`.
 * @param {string} moduleId
 * @param {ContentWelcome} welcome
 */
export function registerContentWelcome (moduleId, welcome) {
  registered.set(moduleId, welcome)
}

/**
 * The welcomes declared by active modules, from manifest flags and from code.
 * @returns {Map<string, ContentWelcome>}  By module id
 */
export function collectContentWelcomes () {
  const welcomes = new Map()
  for (const module of game.modules) {
    if (!module.active) continue
    const welcome = registered.get(module.id) ?? module.flags?.dcc?.welcome
    if (!welcome) continue
    if (typeof welcome.langRoot !== 'string' || !welcome.langRoot) {
      console.warn(`DCC | ${module.id}: its welcome has no langRoot, so it is ignored`)
      continue
    }
    welcomes.set(module.id, welcome)
  }
  return welcomes
}

/**
 * Run a content module's import.
 * @param {string} moduleId
 * @param {ContentImport|Function} contentImport
 * @returns {Promise<boolean>}  Whether everything was imported. False when the import
 *                              carries on in its own dialog.
 */
export async function importContent (moduleId, contentImport) {
  if (typeof contentImport === 'function') {
    await contentImport()
    return false
  }

  const { adventures, packs, enableNotes } = contentImport
  if (packs) {
    await new ContentImporter({ moduleId, packs, enableNotes }).render(true)
    return false
  }

  const packIds = [adventures ?? []].flat().map(name => resolvePackId(moduleId, name))
  const { imported } = await importPacks(packIds, { enableNotes })
  return imported.length === packIds.length
}

/** Has this module's version changed since this user last loaded the world? */
function isNewVersion (module) {
  const changed = game.user.getFlag(module.id, 'lastSeenVersion') !== module.version
  if (changed) game.user.setFlag(module.id, 'lastSeenVersion', module.version)
  return changed
}

/**
 * Register each content module's `showWelcomeDialog` setting and show its
 * welcome to the GM. Called from the `ready` hook.
 */
export function showContentWelcomes () {
  for (const [moduleId, welcome] of collectContentWelcomes()) {
    const module = game.modules.get(moduleId)

    // Registered under the module's own id: it sits with that module in the
    // settings window, and a choice saved before the module dropped its own
    // script carries over.
    game.settings.register(moduleId, 'showWelcomeDialog', {
      name: `${pubConstants.langRoot}.Settings.ShowWelcomeDialog`,
      hint: `${pubConstants.langRoot}.Settings.ShowWelcomeDialogHint`,
      scope: 'world',
      config: true,
      default: true,
      type: Boolean
    })

    if (!game.user.isGM) continue
    const updated = welcome.showOnUpdate ? isNewVersion(module) : false
    if (!updated && !game.settings.get(moduleId, 'showWelcomeDialog')) continue

    new WelcomeDialog({
      id: moduleId,
      langRoot: welcome.langRoot,
      title: module.title,
      logo: welcome.logo ?? pubConstants.dccLogoPath,
      onImport: welcome.import ? () => importContent(moduleId, welcome.import) : undefined
    }).render(true)
  }
}
