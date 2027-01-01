/* global ChatMessage, Roll, console, document, game, ui */

/**
 * Turn Unholy: roll how many creatures are turned, from the result card
 * (#973, core rulebook p. 96-97 and Table 4-4).
 *
 * Offer tier (docs/dev/RULES_AUTOMATION.md). The table result lists an effect
 * for each Hit Dice column, e.g. "T1d4+CL" for 1 HD. The card offers a button
 * for each column that has an effect. With one token targeted, the GM sees the
 * column for its Hit Dice first, naming it; players don't, since that would
 * give away the creature's Hit Dice. Clicking a button rolls that column's
 * dice and posts how many creatures it affects, their damage, and the Will
 * save. Nothing is applied to any token: which creatures are unholy, in range
 * and next in line is the judge's call.
 *
 * The effects are read from the active Turn Unholy table (the `turnUnholyTable`
 * setting can replace it). A result that can't be read leaves the card as it
 * was, and so does the `turnUnholyRolls` setting being off.
 *
 * The follow-up message records the card it was rolled from, so a card is
 * rolled once, and deleting the follow-up lets it be rolled again.
 */

import { canApplyCardDamage } from './auto-apply-damage.mjs'
import { subjectHitDice } from './lay-on-hands-heal.mjs'
import { resolveHDExpression } from './vendor/dcc-core-lib/index.js'

/** Cards being rolled right now (double-click guard). */
const cardsRolling = new Set()

/** The `max` of an open-ended column ("12+ HD"); flags can't hold Infinity. */
const NO_MAX = 999

/** A whole cell: the count, then optional damage, then an optional "(no save)". */
const EFFECT = /^([TK])\s*((?:\d*d)?\d+(?:\s*\+\s*(?:CL|\d+))*)(?:\s*,\s*D\s*(\d*d\d+(?:\s*\+\s*\d+)?))?\s*(\(no save\))?$/i

/**
 * Read one cell of the table: "T1", "T1d3+CL", "T1d8+CL, D1d4 (no save)",
 * "K2d6+CL (no save)". T turns, K kills, D is damage on top of turning.
 * @param {string} text - the cell's text, without markup
 * @returns {{kills: boolean, count: string, damage: string, save: boolean}|null}
 *   null when any part of the cell can't be read
 */
function parseEffect (text) {
  const effect = text.match(EFFECT)
  if (!effect) return null
  const kills = effect[1].toUpperCase() === 'K'
  return {
    kills,
    count: effect[2].replace(/\s/g, '').toLowerCase().replaceAll('cl', 'CL'),
    damage: (effect[3] ?? '').replace(/\s/g, '').toLowerCase(),
    save: !kills && !effect[4]
  }
}

/**
 * Read the Hit Dice columns with an effect from a Turn Unholy table result:
 * an HTML table with a row per column, its Hit Dice ("1 HD", "3-4 HD",
 * "12+ HD") and then its effect, or "NE" for none. Rows that don't start with
 * a number (Turn Range, Holy Smite) are skipped.
 * @param {TableResult[]|TableResult|null} tableResult
 * @returns {Array<{min: number, max: number, kills: boolean, count: string, damage: string, save: boolean}>|null}
 *   empty when no column has an effect; null when there are no Hit Dice rows,
 *   or one can't be read, so that a table in another format is never misread
 */
export function parseTurnUnholyColumns (tableResult) {
  const result = Array.isArray(tableResult) ? tableResult[0] : tableResult
  const html = String(result?.description ?? result?.text ?? '')
  const columns = []
  let found = false
  for (const [, row] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const [label = '', cell = ''] = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(([, text]) =>
      text.replace(/\[\[\/r(?:oll)?\s+([^\]]*)\]\]/gi, '$1').replace(/<[^>]*>|&nbsp;/g, ' ').trim())
    if (!/^\d/.test(label)) continue
    const hitDice = label.match(/^(\d+)(?:\s*[-–]\s*(\d+)|\s*(\+))?(?:\s*HD)?$/i)
    if (!hitDice) return null
    found = true
    if (/^(NE|[-–—])?$/i.test(cell)) continue
    const effect = parseEffect(cell)
    if (!effect) return null
    const min = Number(hitDice[1])
    columns.push({ min, max: hitDice[3] ? NO_MAX : Number(hitDice[2] ?? min), ...effect })
  }
  return found ? columns : null
}

/** Whether the roll buttons are on in this world. */
function rollsEnabled () {
  return !!game.settings.get('dcc', 'turnUnholyRolls')
}

/**
 * Build the `flags.dcc.turnUnholy` record for a Turn Unholy card, or null to
 * leave the card as the table text only.
 * @param {Actor} cleric
 * @param {Roll} roll - the turn check; its total is the Will save DC
 * @param {TableResult[]} tableResult - the drawn result
 * @param {Iterable<Token>} [targets] - the user's targeted tokens
 * @returns {Object|null}
 */
export function buildTurnUnholyFlag (cleric, roll, tableResult, targets = game.user?.targets) {
  if (!rollsEnabled()) return null
  const columns = parseTurnUnholyColumns(tableResult)
  // A failure keeps an empty record, so moving the result up adds the buttons.
  if (!columns) return null
  const tokens = [...(targets ?? [])]
  const hitDice = tokens.length === 1 ? subjectHitDice(tokens[0].actor)?.hitDice : null
  return {
    level: parseInt(cleric.system?.details?.level?.value) || 0,
    dc: roll.total,
    columns,
    target: hitDice ? { name: tokens[0].name ?? '', hitDice } : null
  }
}

/**
 * The columns to update a card's record with after the judge moved its result
 * up or down the table, or null when the card has no record.
 * @param {ChatMessage} message
 * @param {TableResult} newResult
 * @returns {Object[]|null}
 */
export function adjustedTurnUnholyColumns (message, newResult) {
  return message?.getFlag?.('dcc', 'turnUnholy') ? (parseTurnUnholyColumns(newResult) ?? []) : null
}

/**
 * A card's record with every field that is rolled or shown checked, since the
 * card's author can edit its flags.
 * @param {ChatMessage} message
 * @returns {Object|null}
 */
function readRecord (message) {
  const record = message?.getFlag?.('dcc', 'turnUnholy')
  if (!Array.isArray(record?.columns)) return null
  const int = value => Math.trunc(Number(value)) || 0
  return {
    level: int(record.level),
    dc: int(record.dc),
    target: record.target ? { name: String(record.target.name ?? ''), hitDice: int(record.target.hitDice) } : null,
    columns: record.columns
      .filter(c => /^(\d{0,2}d)?\d{1,3}(\+(CL|\d{1,3}))*$/.test(c?.count) && /^(\d{0,2}d\d{1,3}(\+\d{1,3})?)?$/.test(c.damage))
      .map(c => ({ min: int(c.min), max: int(c.max), kills: !!c.kills, count: c.count, damage: c.damage, save: !!c.save }))
  }
}

/** "1", "3-4" or "12+", for the {hd} in the strings. */
function hitDiceLabel ({ min, max }) {
  if (max === NO_MAX) return `${min}+`
  return min === max ? `${min}` : `${min}-${max}`
}

/** Whether this card's creatures were already rolled. */
function alreadyRolled (message) {
  return game.messages.some(other => other.getFlag('dcc', 'turnUnholyCard') === message.id)
}

/**
 * Roll how many creatures one column affects, and post it with the same
 * visibility as the card.
 * @param {ChatMessage} message - the Turn Unholy card
 * @param {number} index - the column's index in the card's record
 * @returns {Promise<ChatMessage|null>} null when there is nothing to roll
 */
export async function rollTurnUnholy (message, index) {
  const record = readRecord(message)
  const column = record?.columns[index]
  if (!column || cardsRolling.has(message.id) || alreadyRolled(message)) return null
  cardsRolling.add(message.id)
  try {
    const count = new Roll(resolveHDExpression(column.count, record.level))
    await count.evaluate()
    const data = { count: count.total, hd: hitDiceLabel(column) }
    const lines = [game.i18n.format(column.kills ? 'DCC.TurnUnholyKilled' : 'DCC.TurnUnholyTurned', data)]
    const rolls = [count]
    if (column.damage) {
      const damage = new Roll(column.damage)
      await damage.evaluate()
      rolls.push(damage)
      lines.push(game.i18n.format('DCC.TurnUnholyDamage', { damage: damage.total }))
    }
    if (!column.kills) {
      // Core and the system's enricher turn these into roll links.
      lines.push(column.save
        ? game.i18n.format('DCC.TurnUnholySave', { save: `[[/save wil ${record.dc}]]` })
        : game.i18n.localize('DCC.TurnUnholyNoSave'))
      lines.push(game.i18n.format('DCC.TurnUnholyFlee', { duration: '[[/r 3d10]]' }))
    }
    lines.push(game.i18n.localize('DCC.TurnUnholyOverflow'))
    // The card's author can read a private card that isn't blind even when not
    // on its whisper list, so put them on the follow-up's: the GM may post it.
    const whisper = [...(message.whisper ?? [])]
    const author = message.author?.id
    if (whisper.length && !message.blind && author && !whisper.includes(author)) whisper.push(author)
    const rendered = await Promise.all(rolls.map(roll => roll.render()))
    return await ChatMessage.create({
      speaker: message.speaker,
      flavor: game.i18n.localize('DCC.TurnUnholy'),
      content: lines.map(line => `<p>${line}</p>`).join('') + rendered.join(''),
      rolls,
      whisper,
      blind: message.blind,
      flags: { dcc: { RollType: 'TurnUnholyCount', turnUnholyCard: message.id } }
    })
  } finally {
    cardsRolling.delete(message.id)
  }
}

/**
 * Re-render the card a follow-up message was rolled from, so its buttons turn
 * off (or back on, when the follow-up is deleted) for everyone. Does nothing
 * for any other message.
 * @param {ChatMessage} message - the message created or deleted
 */
export function refreshTurnUnholyCard (message) {
  const card = game.messages?.get(message.getFlag?.('dcc', 'turnUnholyCard'))
  if (card) return ui.chat?.updateMessage?.(card)
}

/**
 * `renderChatMessageHTML` handler: add the roll buttons to a Turn Unholy card.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function onRenderChatMessageHTMLForTurnUnholy (message, html) {
  const record = readRecord(message)
  if (!record?.columns.length || !message.isContentVisible || !rollsEnabled()) return
  const container = html?.querySelector?.('.message-content')
  if (!container) return
  container.querySelector('.dcc-turn-unholy')?.remove()

  const section = document.createElement('div')
  section.className = 'dcc-turn-unholy'
  // Only the GM: the target's Hit Dice are not the players' to know.
  const target = game.user.isGM ? record.target : null
  const isTargets = column => !!target && target.hitDice >= column.min && target.hitDice <= column.max
  if (target && !record.columns.some(isTargets)) {
    const hint = document.createElement('p')
    hint.className = 'hint'
    hint.textContent = game.i18n.format('DCC.TurnUnholyNoEffect', { target: target.name, hd: target.hitDice })
    section.append(hint)
  }

  const disabled = !canApplyCardDamage(message, game.user) || alreadyRolled(message)
  for (const [index, column] of record.columns.entries()) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.action = 'turnUnholyRoll'
    button.disabled = disabled
    const data = { hd: hitDiceLabel(column), formula: resolveHDExpression(column.count, record.level) }
    if (isTargets(column)) {
      button.className = 'primary'
      button.textContent = game.i18n.format(column.kills ? 'DCC.TurnUnholyKillTarget' : 'DCC.TurnUnholyTurnTarget', { ...data, target: target.name })
    } else {
      button.className = 'alternate'
      button.textContent = game.i18n.format(column.kills ? 'DCC.TurnUnholyKillColumn' : 'DCC.TurnUnholyTurnColumn', data)
    }
    button.addEventListener('click', async event => {
      event.preventDefault()
      event.stopPropagation()
      const buttons = section.querySelectorAll('button')
      for (const each of buttons) each.disabled = true
      try {
        await rollTurnUnholy(message, index)
      } catch (err) {
        console.error('DCC | Turn Unholy roll failed', err)
        for (const each of buttons) each.disabled = false
      }
    })
    if (button.className === 'primary') section.prepend(button)
    else section.append(button)
  }
  container.append(section)
}
