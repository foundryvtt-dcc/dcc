/**
 * Unit coverage for the console tools for content module maintainers: which
 * links count as broken, and the level items built from a class chart.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest'
import { checkForBrokenLinks, createClassLevelItems } from '../content-tools.mjs'

const doc = (name, data) => ({ name, ...data, toObject: () => data })

function pack (collection, documentName, documents, index = []) {
  return {
    collection,
    documentName,
    metadata: { packageName: collection.split('.')[0] },
    getDocuments: async () => documents,
    getIndex: async () => index
  }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'table').mockImplementation(() => {})
})

describe('checkForBrokenLinks', () => {
  function stubPacks (...packs) {
    globalThis.game = {
      packs: { filter: test => packs.filter(test), get: id => packs.find(pack => pack.collection === id) }
    }
    globalThis.fromUuid = vi.fn(async (uuid, { relative } = {}) =>
      uuid === 'Compendium.book.items.Item.good' || (uuid === '.page2' && relative) ? {} : null)
  }

  test('reports dead links in text, journal pages and table rows, and only those', async () => {
    const page = doc('Page 1', {
      text: { content: '@UUID[Compendium.book.items.Item.good#heading]{A} @UUID[.page2] @UUID[Compendium.book.items.Item.gone]{B}' }
    })
    stubPacks(
      pack('book.text', 'JournalEntry', [{ name: 'Chapter', pages: [page] }]),
      pack('book.items', 'Item', [doc('Sword', { system: { description: '@Compendium[book.items.Old Name] @Compendium[book.items.Lost]' } })],
        [{ _id: 'good', name: 'Old Name' }]),
      pack('book.tables', 'RollTable', [doc('Loot', { results: [{ documentUuid: 'Compendium.gone.items.Item.x' }, { documentUuid: null }] })]),
      pack('other.text', 'Item', [doc('Elsewhere', { text: '@UUID[Item.gone]' })])
    )

    expect(await checkForBrokenLinks('book')).toEqual([
      { pack: 'book.text', document: 'Chapter: Page 1', link: '@UUID[Compendium.book.items.Item.gone]' },
      { pack: 'book.items', document: 'Sword', link: '@Compendium[book.items.Lost]' },
      { pack: 'book.tables', document: 'Loot', link: 'Compendium.gone.items.Item.x' }
    ])
  })

  test("an adventure's links to its own contents work before it is imported", async () => {
    stubPacks(pack('book.adventure', 'Adventure', [doc('Adventure', {
      actors: [{ _id: 'ogre' }],
      journal: [{ _id: 'j', pages: [{ _id: 'p', text: '@UUID[Actor.ogre] @UUID[JournalEntry.j.JournalEntryPage.p] @UUID[Actor.gone]' }] }]
    })]))

    expect((await checkForBrokenLinks()).map(({ link }) => link)).toEqual(['@UUID[Actor.gone]'])
  })
})

test('createClassLevelItems turns a chart into level items', async () => {
  const fetchJsonWithTimeout = vi.fn(async () => ({
    1: {
      level_info: { 'system.details.attackBonus': '+0', 'system.attributes.hitDice.value': '1d6' },
      titles: { lawful: 'Bravo' },
      skills: { lawful: { 'system.class.backstab': '+1' } }
    }
  }))
  globalThis.foundry = {
    utils: { fetchJsonWithTimeout },
    documents: {
      Folder: { implementation: { create: async () => ({ id: 'folder' }) } },
      Item: { implementation: { createDocuments: async data => data } }
    }
  }

  const items = await createClassLevelItems('book', 'thief')

  expect(fetchJsonWithTimeout).toHaveBeenCalledWith('modules/book/assets/json/thief-combined-chart.json')
  expect(items).toEqual([{
    name: 'thief-1',
    type: 'level',
    folder: 'folder',
    system: {
      class: 'thief',
      level: '1',
      levelData: 'system.details.attackBonus=+0\nsystem.attributes.hitDice.value=1d6\n',
      levelDataLawful: 'system.details.title.value=Bravo\nsystem.class.backstab=+1\n',
      levelDataNeutral: '',
      levelDataChaotic: ''
    }
  }])
})
