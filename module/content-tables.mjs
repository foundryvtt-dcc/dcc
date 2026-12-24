/* global console, game, Hooks */

/**
 * Roll tables and level data that content modules hand to the system from
 * their manifest, so those modules need no JavaScript of their own.
 *
 *   "flags": { "dcc": { "tables": {
 *     "criticalHits": { "pack": "my-crits", "setting": "registerCriticalHits" },
 *     "fumble": { "pack": "my-crits", "table": "Table 4-2: Fumbles" }
 *   } } }
 *
 * Each entry goes through the same public `dcc.*` hook a scripted module
 * calls, so both kinds of module can be active together.
 *
 * See docs/dev/CONTENT_MODULES.md.
 */

import { resolvePackId } from './utilities.js'

/**
 * @typedef {object} ContentTable
 * @property {string} [pack]     A pack name from this module, or a full `package.pack` id
 * @property {string} [table]    Table name in that pack, for the kinds that take one table
 * @property {string} [setting]  Key of an on/off world setting, registered under the
 *                               module's id. Always on without it.
 * @property {string} [name]     i18n key replacing the setting's standard name
 * @property {string} [hint]     i18n key replacing the setting's standard hint
 */

/**
 * What a module can register.
 * - `hook`: the hook that receives the pack or table. A kind without one only
 *   registers its setting, which the system reads where it needs it.
 * - `name` / `hint`: i18n keys of its setting. Most have the standard hint.
 * - `table`: takes one table rather than a whole pack.
 * - `early`: registers during `init`. The system reads level data in its
 *   `ready` hook, before `dcc.ready`.
 */
export const CONTENT_TABLE_KINDS = Object.freeze({
  criticalHits: { hook: 'dcc.registerCriticalHitsPack', name: 'DCC.SettingCriticalHitsCompendium' },
  disapproval: { hook: 'dcc.registerDisapprovalPack', name: 'DCC.SettingDisapprovalTablesCompendium' },
  mightyDeeds: { hook: 'dcc.registerMightyDeedsPack', name: 'DCC.SettingMightyDeedsTablesCompendium' },
  levelData: { hook: 'dcc.registerLevelDataPack', name: 'DCC.LevelData', early: true },
  fumble: { hook: 'dcc.setFumbleTable', name: 'DCC.SettingFumbleTable', table: true },
  divineAid: { hook: 'dcc.setDivineAidTable', name: 'DCC.SettingDivineAidTable', table: true },
  layOnHands: { hook: 'dcc.setLayOnHandsTable', name: 'DCC.SettingLayOnHandsTable', table: true },
  mercurialMagic: { hook: 'dcc.setMercurialMagicTable', name: 'DCC.SettingMercurialMagicTable', table: true },
  turnUnholy: { hook: 'dcc.setTurnUnholyTable', name: 'DCC.SettingTurnUnholyTable', table: true },
  npcFumbles: { name: 'DCC.ContentTables.NPCFumbles', hint: 'DCC.ContentTables.NPCFumblesHint' }
})

/** Every table entry declared by an active module, with its module id and kind. */
function * contentTables () {
  for (const module of game.modules) {
    if (!module.active) continue
    for (const [kindId, entries] of Object.entries(module.flags?.dcc?.tables ?? {})) {
      const kind = CONTENT_TABLE_KINDS[kindId]
      if (!kind) {
        console.warn(`DCC | ${module.id}: "${kindId}" is not a kind of table the system knows, so it is ignored`)
        continue
      }
      for (const entry of [entries].flat()) {
        if (!entry || (kind.hook && typeof entry.pack !== 'string') || (kind.table && !entry.table)) {
          console.warn(`DCC | ${module.id}: its "${kindId}" entry is empty or lacks its pack or table, so it is ignored`)
          continue
        }
        yield { moduleId: module.id, kind, entry }
      }
    }
  }
}

/** Hand one entry to the system, unless its setting is off. */
function registerEntry ({ moduleId, kind, entry }) {
  if (!kind.hook) return
  if (entry.setting && !game.settings.get(moduleId, entry.setting)) return
  const packId = resolvePackId(moduleId, entry.pack)
  Hooks.callAll(kind.hook, kind.table ? `${packId}.${entry.table}` : packId)
}

/**
 * Register the on/off settings, and the level data packs. Called from the
 * `init` hook.
 */
export function registerContentTableSettings () {
  for (const table of contentTables()) {
    const { moduleId, kind, entry } = table
    if (entry.setting) {
      // Under the module's own id and key, so a choice saved while the module
      // still had its own script carries over
      game.settings.register(moduleId, entry.setting, {
        name: entry.name ?? kind.name,
        hint: entry.hint ?? kind.hint ?? `DCC.ContentTables.${kind.table ? 'TableHint' : 'PackHint'}`,
        scope: 'world',
        config: true,
        default: true,
        type: Boolean,
        requiresReload: true
      })
    }
    if (kind.early) registerEntry(table)
  }
}

/**
 * Register everything but level data. Called from the `ready` hook, after the
 * system has set up its own table registries and just before `dcc.ready`.
 */
export function registerContentTables () {
  for (const table of contentTables()) {
    if (table.kind.early) continue
    const { moduleId, kind, entry } = table
    if (kind.hook && !game.packs.get(resolvePackId(moduleId, entry.pack))) {
      console.warn(`DCC | ${moduleId}: compendium pack ${resolvePackId(moduleId, entry.pack)} was not found, so its tables are not registered`)
      continue
    }
    registerEntry(table)
  }
}
