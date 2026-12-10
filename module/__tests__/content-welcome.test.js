/* global game, ui */

/**
 * Unit coverage for the content-module welcome service: which modules get a
 * welcome, when the GM sees it, and what its Import Content button does.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest'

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

const { __instances: dialogs } = await import('../welcomeDialog.js')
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
    i18n: { format: (key, data) => `${key} ${data.pack}` }
  }
  globalThis.ui = { notifications: { error: vi.fn() } }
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
  test('imports every adventure in the named packs, then turns on map notes', async () => {
    stubGame()
    const adventures = [{ import: vi.fn() }, { import: vi.fn() }]
    game.packs.get.mockImplementation(id => id === 'missing.pack' ? undefined : { getDocuments: async () => adventures })

    await importContent('adventure', { adventures: ['adventure-pack', 'missing.pack'] })

    expect(game.packs.get).toHaveBeenCalledWith('adventure.adventure-pack')
    expect(adventures[0].import).toHaveBeenCalledTimes(1)
    expect(adventures[1].import).toHaveBeenCalledTimes(1)
    expect(ui.notifications.error).toHaveBeenCalledWith('DCC.ContentWelcomePackNotFound missing.pack')
    expect(game.settings.set).toHaveBeenCalledWith('core', 'notesDisplayToggle', true)
  })

  test('leaves map notes alone when enableNotes is false', async () => {
    stubGame()
    game.packs.get.mockReturnValue({ getDocuments: async () => [] })
    await importContent('adventure', { adventures: 'adventure-pack', enableNotes: false })
    expect(game.settings.set).not.toHaveBeenCalled()
  })
})
