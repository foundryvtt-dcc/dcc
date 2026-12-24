/* global ui */

import { expect, test, vi } from 'vitest'

vi.hoisted(() => {
  // content-importer.mjs reads its base classes from Foundry when it loads
  const ApplicationV2 = class {}
  globalThis.foundry = { applications: { api: { ApplicationV2, HandlebarsApplicationMixin: Base => Base } } }
})
vi.mock('../settings.js', () => ({ pubConstants: { templates: 'systems/dcc/templates/' } }))

const { ContentImporter } = await import('../content-importer.mjs')

test('a pack that fails after the chooser was closed is still reported', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let failImport
  const pack = { title: 'Armor', documentName: 'Item', importAll: () => new Promise((resolve, reject) => { failImport = reject }) }
  globalThis.document = { createElement: () => ({}) }
  globalThis.game = { packs: { get: () => pack }, i18n: { localize: key => key, format: key => key } }
  globalThis.ui = { notifications: { error: vi.fn() } }

  const chooser = new ContentImporter({ moduleId: 'book', packs: { armor: true } })
  chooser.rendered = true
  chooser.element = {
    querySelectorAll: () => [{ value: 'book.armor', checked: true }],
    querySelector: () => ({ childNodes: [], replaceChildren: vi.fn() })
  }
  const running = ContentImporter.DEFAULT_OPTIONS.form.handler.call(chooser)
  chooser.rendered = false
  chooser.element = null // as Foundry leaves a closed window
  failImport(new Error('duplicate _id'))

  await expect(running).resolves.toBeUndefined()
  expect(ui.notifications.error).toHaveBeenCalledWith('DCC.ContentImportFailed', { permanent: true })
})
