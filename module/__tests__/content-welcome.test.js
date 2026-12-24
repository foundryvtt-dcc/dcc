/* global game, ui */

/**
 * Unit coverage for the content-module welcome service: which modules get a
 * welcome, when the GM sees it, and what its Import Content button does.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest'

const importers = vi.hoisted(() => {
  // content-importer.mjs reads its base classes from Foundry when it loads
  globalThis.foundry = { applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base } } }
  return []
})
vi.mock('../settings.js', () => ({
  pubConstants: { name: 'dcc', langRoot: 'DCC', dccLogoPath: 'systems/dcc/logo.webp' }
}))
vi.mock('../welcomeDialog.js', () => {
  const instances = []
  class WelcomeDialog {
    constructor (welcome) { this.welcome = welcome; this.render = vi.fn(); instances.push(this) }
  }
  return { default: WelcomeDialog, __instances: instances }
})

vi.mock('../content-importer.mjs', async (importOriginal) => ({
  ...await importOriginal(),
  ContentImporter: class ContentImporter {
    constructor (config) { this.config = config; importers.push(this) }
    async render () {}
  }
}))

const { __instances: dialogs } = await import('../welcomeDialog.js')
const { importPacks } = await import('../content-importer.mjs')
const { importContent, registerContentWelcome, showContentWelcomes } = await import('../content-welcome.mjs')

const ADVENTURE_WELCOME = { langRoot: 'DCC.Adventure.Welcome', import: { adventures: 'adventure-pack' } }

function module (id, welcome, extra = {}) {
  return { id, title: `Title of ${id}`, version: '1.0.0', active: true, flags: welcome ? { dcc: { welcome } } : {}, ...extra }
}

function stubGame ({ modules = [], isGM = true, showWelcomeDialog = true } = {}) {
  const byId = new Map(modules.map(m => [m.id, m]))
  globalThis.game = {
    modules: Object.assign(modules, { get: id => byId.get(id) }),
    user: { isGM, getFlag: vi.fn(), setFlag: vi.fn() },
    settings: { register: vi.fn(), get: vi.fn().mockReturnValue(showWelcomeDialog), set: vi.fn() },
    packs: { get: vi.fn() },
    i18n: { format: (key, data) => `${key} ${data.pack ?? data.packs}` }
  }
  globalThis.ui = { notifications: { error: vi.fn(), success: vi.fn() } }
}

beforeEach(() => {
  dialogs.length = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('showContentWelcomes', () => {
  test('shows a welcome for each active module that declares one in its manifest', () => {
    stubGame({
      modules: [
        module('adventure', ADVENTURE_WELCOME),
        module('inactive', ADVENTURE_WELCOME, { active: false }),
        module('no-welcome'),
        module('no-lang-root', { import: { adventures: 'pack' } })
      ]
    })
    showContentWelcomes()

    expect(game.settings.register).toHaveBeenCalledTimes(1)
    expect(game.settings.register).toHaveBeenCalledWith('adventure', 'showWelcomeDialog', expect.objectContaining({ scope: 'world', default: true }))
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].welcome).toMatchObject({
      id: 'adventure',
      langRoot: 'DCC.Adventure.Welcome',
      title: 'Title of adventure',
      logo: 'systems/dcc/logo.webp',
      onImport: expect.any(Function)
    })
    expect(dialogs[0].render).toHaveBeenCalledWith(true)
  })

  test('registers the setting but shows nothing to a player, or to a GM who turned it off', () => {
    stubGame({ modules: [module('adventure', ADVENTURE_WELCOME)], isGM: false })
    showContentWelcomes()
    expect(game.settings.register).toHaveBeenCalledTimes(1)
    expect(dialogs).toHaveLength(0)

    stubGame({ modules: [module('adventure', ADVENTURE_WELCOME)], showWelcomeDialog: false })
    showContentWelcomes()
    expect(dialogs).toHaveLength(0)
  })

  test('showOnUpdate shows a turned-off welcome once after the module version changes', () => {
    stubGame({ modules: [module('book', { langRoot: 'DCC.Book.Welcome', showOnUpdate: true })], showWelcomeDialog: false })
    game.user.getFlag.mockReturnValue('0.9.0')
    showContentWelcomes()
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].welcome.onImport).toBeUndefined()
    expect(game.user.setFlag).toHaveBeenCalledWith('book', 'lastSeenVersion', '1.0.0')

    dialogs.length = 0
    game.user.getFlag.mockReturnValue('1.0.0')
    showContentWelcomes()
    expect(dialogs).toHaveLength(0)
  })

  test('a welcome registered from code wins over the manifest and can import with a function', async () => {
    const customImport = vi.fn()
    stubGame({ modules: [module('book', ADVENTURE_WELCOME)] })
    registerContentWelcome('book', { langRoot: 'DCC.Book.Welcome', import: customImport })
    showContentWelcomes()

    expect(dialogs[0].welcome.langRoot).toBe('DCC.Book.Welcome')
    await dialogs[0].welcome.onImport()
    expect(customImport).toHaveBeenCalledTimes(1)
    expect(game.packs.get).not.toHaveBeenCalled()
  })
})

describe('importContent', () => {
  const imports = () => vi.fn().mockResolvedValue({ created: { Actor: [{}] }, updated: {} })
  const pack = (title, documents, extra = {}) => ({ title, documentName: 'Adventure', getDocuments: async () => documents, ...extra })

  test('imports every adventure in the named packs, says so and turns on map notes', async () => {
    stubGame()
    const adventures = [{ import: imports() }, { import: imports() }]
    game.packs.get.mockImplementation(id => id === 'missing.pack' ? undefined : pack('Adventure Pack', adventures))

    expect(await importContent('adventure', { adventures: 'adventure-pack' })).toBe(true)
    expect(game.packs.get).toHaveBeenCalledWith('adventure.adventure-pack')
    expect(adventures[0].import).toHaveBeenCalledTimes(1)
    expect(adventures[1].import).toHaveBeenCalledTimes(1)
    expect(ui.notifications.success).toHaveBeenCalledWith('DCC.ContentImportDone Adventure Pack')
    expect(game.settings.set).toHaveBeenCalledWith('core', 'notesDisplayToggle', true)

    expect(await importContent('adventure', { adventures: ['adventure-pack', 'missing.pack'] })).toBe(false)
    expect(ui.notifications.error).toHaveBeenCalledWith('DCC.ContentWelcomePackNotFound missing.pack')
  })

  test('leaves map notes alone when enableNotes is false', async () => {
    stubGame()
    const adventure = { import: imports() }
    game.packs.get.mockReturnValue(pack('Adventure Pack', [adventure]))
    await importContent('adventure', { adventures: 'adventure-pack', enableNotes: false })
    // The option stops the system's importAdventure listener too
    expect(adventure.import).toHaveBeenCalledWith({ dcc: { enableNotes: false } })
    expect(game.settings.set).not.toHaveBeenCalled()
  })

  test('claims no success when the GM declines to overwrite, and reports a failure without stopping', async () => {
    stubGame()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const packs = {
      'book.declined': pack('Declined', [{ import: vi.fn().mockResolvedValue({ created: [], updated: [] }) }]),
      'book.broken': pack('Broken', [{ import: vi.fn().mockRejectedValue(new Error('duplicate _id')) }]),
      'book.items': pack('Items', [], { documentName: 'Item', importAll: vi.fn() })
    }
    game.packs.get.mockImplementation(id => packs[id])

    expect(await importPacks(Object.keys(packs))).toEqual({ imported: ['book.items'], failed: ['book.broken'] })
    expect(packs['book.items'].importAll).toHaveBeenCalledTimes(1)
    expect(ui.notifications.success).toHaveBeenCalledWith('DCC.ContentImportDone Items')
    expect(ui.notifications.error).toHaveBeenCalledWith('DCC.ContentImportFailed Broken', { permanent: true })
    expect(game.settings.set).not.toHaveBeenCalled()
  })

  test('opens the pack chooser when the module lists packs', async () => {
    stubGame()
    const packs = { creatures: true, armor: false }
    expect(await importContent('book', { packs })).toBe(false)
    expect(importers[0].config).toEqual({ moduleId: 'book', packs, enableNotes: undefined })
    expect(game.packs.get).not.toHaveBeenCalled()
  })
})
