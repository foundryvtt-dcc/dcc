/**
 * Unit coverage for module/turn-unholy.mjs (#973): reading the Hit Dice
 * columns from a table result, the card record, and the follow-up roll.
 */

/* global ChatMessage, game */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const {
  adjustedTurnUnholyColumns,
  parseTurnUnholyColumns,
  buildTurnUnholyFlag,
  onRenderChatMessageHTMLForTurnUnholy,
  rollTurnUnholy
} = await import('../turn-unholy.mjs')

/** A result in the shape of the core book's Turn Unholy table (made-up values). */
const result = rows => [{
  description: `<table><tbody>${rows.map(([hd, effect]) => `<tr><th>${hd}</th><td>${effect}</td></tr>`).join('')}</tbody></table>`
}]

const RESULT = result([
  ['Turn Range', "30'"],
  ['Holy Smite', '[[/roll 1d3]], 30\''],
  ['1 HD', 'K[[/roll 1d6]]+CL (no save)'],
  ['2 HD', 'T[[/roll 1d8]]+CL, D[[/roll 1d4]] (no save)'],
  ['3-4 HD', 'T[[/roll 1d4]]<br />'],
  ['5-6 HD', 'T1'],
  ['7-8 HD', 'NE']
])

const COLUMNS = [
  { min: 1, max: 1, kills: true, count: '1d6+CL', damage: '', save: false },
  { min: 2, max: 2, kills: false, count: '1d8+CL', damage: '1d4', save: false },
  { min: 3, max: 4, kills: false, count: '1d4', damage: '', save: true },
  { min: 5, max: 6, kills: false, count: '1', damage: '', save: true }
]

const originals = {}
let messages

/** A chat message stand-in carrying `flags.dcc`. */
const chatMessage = (id, flags) => ({
  id,
  isContentVisible: true,
  speaker: { alias: 'Cleric' },
  whisper: ['gm'],
  blind: true,
  author: { id: 'player' },
  getFlag: (_scope, key) => flags[key]
})

const card = target => chatMessage('card', { turnUnholy: { level: 3, dc: 19, columns: COLUMNS, target } })

beforeEach(() => {
  for (const key of ['game', 'Roll', 'ChatMessage', 'document']) originals[key] = globalThis[key]
  messages = []
  globalThis.game = {
    settings: { get: vi.fn(() => true) },
    i18n: { localize: key => key, format: (key, data) => `${key} ${JSON.stringify(data)}` },
    messages,
    user: { isGM: true }
  }
  globalThis.Roll = class {
    constructor (formula) { this.formula = formula }
    async evaluate () { this.total = 7 }
    async render () { return `<div>${this.formula}</div>` }
  }
  globalThis.ChatMessage = {
    create: vi.fn(async data => {
      messages.push(chatMessage('count', data.flags.dcc))
      return data
    })
  }
})

afterEach(() => {
  Object.assign(globalThis, originals)
})

describe('reading the table', () => {
  test('columns come from the Hit Dice rows; no-effect rows are left out', () => {
    expect(parseTurnUnholyColumns(RESULT)).toEqual(COLUMNS)
    expect(parseTurnUnholyColumns([{ description: '<p>The judge decides.</p>' }])).toBeNull()
    expect(parseTurnUnholyColumns(null)).toBeNull()
  })

  test('a custom cell is read whole or not at all', () => {
    expect(parseTurnUnholyColumns(result([['12+ HD', 'T1d4+CL+2, D1d4+1']])))
      .toEqual([{ min: 12, max: 999, kills: false, count: '1d4+CL+2', damage: '1d4+1', save: true }])
    for (const cell of ['T1d4 (range 30)', 'T1d4*2', 'Flees']) {
      expect(parseTurnUnholyColumns(result([['1 HD', 'T1'], ['2 HD', cell]])), cell).toBeNull()
    }
  })

  test('a failure moved up the table gains its columns', () => {
    const failure = result([['1 HD', 'NE'], ['2 HD', 'NE']])
    const turnUnholy = buildTurnUnholyFlag({ system: {} }, { total: 11 }, failure, [])
    expect(turnUnholy.columns).toEqual([])
    expect(adjustedTurnUnholyColumns(chatMessage('card', { turnUnholy }), RESULT[0])).toEqual(COLUMNS)
    expect(adjustedTurnUnholyColumns(chatMessage('card', {}), RESULT[0])).toBeNull()
  })

  test('the record holds the level, the save DC and a single target', () => {
    const cleric = { system: { details: { level: { value: 3 } } } }
    const token = { name: 'Ghoul', actor: { type: 'NPC', system: { attributes: { hitDice: { value: '2d6' } } } } }
    expect(buildTurnUnholyFlag(cleric, { total: 19 }, RESULT, [token]))
      .toEqual({ level: 3, dc: 19, columns: COLUMNS, target: { name: 'Ghoul', hitDice: 2 } })
    expect(buildTurnUnholyFlag(cleric, { total: 19 }, RESULT, [token, token]).target).toBeNull()

    game.settings.get.mockReturnValue(false)
    expect(buildTurnUnholyFlag(cleric, { total: 19 }, RESULT, [token])).toBeNull()
  })
})

describe('rolling a column', () => {
  test('posts the count, damage and no-save note once, as private as the card', async () => {
    await rollTurnUnholy(card(), 1)
    const posted = ChatMessage.create.mock.calls[0][0]
    expect(posted.rolls.map(roll => roll.formula)).toEqual(['1d8+3', '1d4'])
    expect(posted.content).toContain('DCC.TurnUnholyTurned {"count":7,"hd":"2"}')
    expect(posted.content).toContain('DCC.TurnUnholyDamage {"damage":7}')
    expect(posted.content).toContain('DCC.TurnUnholyNoSave')
    expect(posted).toMatchObject({ whisper: ['gm'], blind: true })

    expect(await rollTurnUnholy(card(), 2)).toBeNull()
    messages.length = 0
    await rollTurnUnholy(card(), 2)
    expect(ChatMessage.create.mock.calls[1][0].content).toContain('[[/save wil 19]]')
  })

  test("the GM's roll on a player's private card stays readable by that player", async () => {
    await rollTurnUnholy({ ...card(), blind: false, author: { id: 'player' } }, 1)
    expect(ChatMessage.create.mock.calls[0][0].whisper).toEqual(['gm', 'player'])
  })

  test('killed creatures get no save and do not flee', async () => {
    await rollTurnUnholy(card(), 0)
    const { content } = ChatMessage.create.mock.calls[0][0]
    expect(content).toContain('DCC.TurnUnholyKilled')
    expect(content).not.toMatch(/Save|Flee/)
  })
})

describe('the card buttons', () => {
  /** Render the card and return its section's children. */
  function render (message) {
    const element = () => ({
      children: [],
      dataset: {},
      addEventListener () {},
      append (child) { this.children.push(child) },
      prepend (child) { this.children.unshift(child) },
      querySelector: () => null
    })
    globalThis.document = { createElement: element }
    const content = element()
    onRenderChatMessageHTMLForTurnUnholy(message, { querySelector: () => content })
    return content.children[0].children
  }

  test("the GM sees the target's column first; players never see its Hit Dice", () => {
    const ghoul = { name: 'Ghoul', hitDice: 3 }
    expect(render(card(ghoul))[0]).toMatchObject({
      className: 'primary', textContent: 'DCC.TurnUnholyTurnTarget {"hd":"3-4","formula":"1d4","target":"Ghoul"}'
    })
    expect(render(card({ name: 'Lich', hitDice: 10 }))[0].textContent).toBe('DCC.TurnUnholyNoEffect {"target":"Lich","hd":10}')

    game.user = { isGM: false }
    const seen = render(card(ghoul))
    expect(seen).toHaveLength(4)
    expect(seen.map(button => button.textContent).join()).not.toContain('Ghoul')
  })
})
