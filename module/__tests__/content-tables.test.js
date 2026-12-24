/* global game, Hooks */

/**
 * Unit coverage for the tables and level data content modules declare in their
 * manifest: the settings they get, which hooks they reach, and when.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest'

const { CONTENT_TABLE_KINDS, registerContentTableSettings, registerContentTables } = await import('../content-tables.mjs')
const { SETTINGS_TABLE_HOOKS } = await import('../settings-table-hooks.mjs')

const BOOK_TABLES = {
  levelData: { pack: 'levels', setting: 'registerLevelDataPack' },
  criticalHits: { pack: 'crits', setting: 'registerCriticalHits' },
  fumble: { pack: 'crits', table: 'Table 4-2: Fumbles' },
  disapproval: [{ pack: 'disapproval' }, { pack: 'other.disapproval' }],
  npcFumbles: { setting: 'registerNPCFumbleTables' }
}

function stubGame ({ tables, active = true, off = [], missingPacks = [] }) {
  globalThis.game = {
    modules: [{ id: 'book', active, flags: { dcc: { tables } } }, { id: 'no-flags', active: true }],
    settings: { register: vi.fn(), get: vi.fn((id, key) => !off.includes(key)) },
    packs: { get: id => missingPacks.includes(id) ? undefined : {} }
  }
}

beforeEach(() => {
  globalThis.Hooks = { callAll: vi.fn() }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

test('every kind of table reaches a hook the system listens to', () => {
  for (const { hook } of Object.values(CONTENT_TABLE_KINDS)) {
    if (hook) expect(SETTINGS_TABLE_HOOKS).toHaveProperty([hook])
  }
})

describe('registerContentTableSettings', () => {
  test("registers settings under the module's own keys, and only level data this early", () => {
    stubGame({ tables: BOOK_TABLES })
    registerContentTableSettings()

    expect(game.settings.register.mock.calls.map(([id, key]) => `${id}.${key}`))
      .toEqual(['book.registerLevelDataPack', 'book.registerCriticalHits', 'book.registerNPCFumbleTables'])
    expect(game.settings.register).toHaveBeenCalledWith('book', 'registerCriticalHits', expect.objectContaining({
      name: 'DCC.SettingCriticalHitsCompendium', scope: 'world', config: true, default: true
    }))
    expect(Hooks.callAll.mock.calls).toEqual([['dcc.registerLevelDataPack', 'book.levels']])
  })

  test('keeps level data back when its setting is off, and ignores inactive modules', () => {
    stubGame({ tables: BOOK_TABLES, off: ['registerLevelDataPack'] })
    registerContentTableSettings()
    expect(Hooks.callAll).not.toHaveBeenCalled()

    stubGame({ tables: BOOK_TABLES, active: false })
    registerContentTableSettings()
    expect(game.settings.register).not.toHaveBeenCalled()
  })
})

describe('registerContentTables', () => {
  test('registers packs and tables, but not level data again', () => {
    stubGame({ tables: BOOK_TABLES })
    registerContentTables()
    expect(Hooks.callAll.mock.calls).toEqual([
      ['dcc.registerCriticalHitsPack', 'book.crits'],
      ['dcc.setFumbleTable', 'book.crits.Table 4-2: Fumbles'],
      ['dcc.registerDisapprovalPack', 'book.disapproval'],
      ['dcc.registerDisapprovalPack', 'other.disapproval']
    ])
  })

  test('skips what is turned off, missing or malformed', () => {
    stubGame({
      tables: { ...BOOK_TABLES, turnUnholy: { pack: 'crits' }, nonsense: { pack: 'crits' }, divineAid: null },
      off: ['registerCriticalHits'],
      missingPacks: ['other.disapproval']
    })
    registerContentTables()
    expect(Hooks.callAll.mock.calls).toEqual([
      ['dcc.setFumbleTable', 'book.crits.Table 4-2: Fumbles'],
      ['dcc.registerDisapprovalPack', 'book.disapproval']
    ])
    expect(console.warn).toHaveBeenCalledTimes(4)
  })
})
