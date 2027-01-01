/* global game, ui, document */

/**
 * Opposed checks on roll-request cards (#1170).
 *
 * The request card names two sides and carries a roll link for each. A roll
 * made from one of those links is tagged with the request it answers
 * (`flags.dcc.opposedCheck`), and every client compares the two totals when
 * it renders the request card. Nothing is written back to the card: players
 * could not update the Judge's message, and reading the results from the
 * chat log means a reroll, Luck burned afterwards or a deleted result all
 * count without extra bookkeeping.
 *
 * Tier (docs/dev/RULES_AUTOMATION.md): Note. The card says who rolled higher
 * and leaves ties and consequences to the Judge.
 *
 * Secrecy: a client only shows a total its user can read. When one side was
 * rolled blind, players see that it was rolled and nothing more. The same
 * goes for a roll with Luck burned on it that they can't see.
 */

/** The last card refresh, so two results landing together render in order. */
let refreshing = Promise.resolve()

/** Message fields whose change can alter what the request card shows. */
const RESULT_FIELDS = ['rolls', 'whisper', 'blind']

/**
 * The opposed check a clicked roll link answers, or null for any other link.
 * @param {HTMLElement} anchor  The clicked roll link
 * @returns {{request: string, side: number}|null}
 */
export function opposedCheckRef (anchor) {
  const request = anchor.closest?.('[data-message-id]')?.dataset.messageId
  const sides = request && game.messages?.get(request)?.getFlag('dcc', 'opposed')?.sides
  const side = sides ? sides.findIndex(({ actorUuid }) => actorUuid === anchor.dataset.actorUuid) : -1
  return side < 0 ? null : { request, side }
}

/**
 * Tag a check's message flags with the opposed check it answers.
 * @param {Object} flags    The message flags being built (mutated)
 * @param {Object} options  Roll options carrying `opposedCheck`
 */
export function applyOpposedCheckFlag (flags, options = {}) {
  if (options.opposedCheck) flags['dcc.opposedCheck'] = options.opposedCheck
}

/**
 * Where an opposed check stands, as far as this user can see. Each side's
 * latest roll counts, plus any Luck burned on that roll's card.
 *
 * @param {ChatMessage} message  The request card
 * @returns {{sides: Array<{name: string, rolled: boolean, total: number|null}>,
 *            complete: boolean, winner: string|null, isPrivate: boolean}|null}
 *   null when the message is not an opposed request. `total` is null for a
 *   side that has not rolled or whose roll this user can't read; `complete`
 *   means both totals are readable, and `winner` is then null on a tie.
 */
export function opposedCheckState (message) {
  const opposed = message.getFlag('dcc', 'opposed')
  if (opposed?.sides?.length !== 2) return null
  const messages = game.messages?.contents ?? []

  const results = opposed.sides.map((_, index) => messages.findLast(m => {
    const ref = m.getFlag?.('dcc', 'opposedCheck')
    return ref?.request === message.id && ref.side === index
  }))
  const burns = results.map(result =>
    result ? messages.filter(m => m.getFlag?.('dcc', 'luckBurnFor') === result.id) : [])
  const sides = opposed.sides.map(({ name }, index) => {
    const result = results[index]
    const rolled = result?.rolls?.[0]?.total
    const readable = [result, ...burns[index]].every(m => m?.isContentVisible)
    if (!readable || !Number.isFinite(rolled)) return { name, rolled: !!result, total: null }
    const burned = burns[index].reduce((sum, m) => sum + (Number(m.getFlag('dcc', 'luckBurnBonus')) || 0), 0)
    return { name, rolled: true, total: rolled + burned }
  })

  const [a, b] = sides
  const complete = a.total !== null && b.total !== null
  const winner = !complete || a.total === b.total ? null : (a.total > b.total ? a : b).name
  return { sides, complete, winner, isPrivate: [...results, ...burns.flat()].some(m => m?.whisper?.length > 0) }
}

/**
 * Add the totals and the outcome to an opposed request card. Runs on every
 * client at render, so it builds nodes with `textContent`: names are free text.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function renderOpposedCheck (message, html) {
  const state = opposedCheckState(message)
  const card = state && html.querySelector('.dcc-roll-request')
  if (!card) return

  // The Judge's "request this roll" icon would post a request that isn't
  // tied to this check, leaving its side empty
  for (const icon of card.querySelectorAll('[data-action="dccRequest"]')) icon.remove()

  const rows = card.querySelectorAll('.dcc-roll-request-row')
  state.sides.forEach(({ rolled, total }, index) => {
    if (!rolled || !rows[index]) return
    const cell = document.createElement('span')
    cell.className = 'dcc-opposed-total'
    if (total === null) {
      const label = game.i18n.localize('DCC.OpposedCheckHidden')
      cell.append(hiddenIcon())
      cell.dataset.tooltip = label
      cell.setAttribute('aria-label', label)
    } else {
      cell.textContent = total
    }
    rows[index].append(cell)
  })

  if (!state.complete) return
  const outcome = document.createElement('p')
  outcome.className = 'dcc-opposed-outcome'
  if (state.isPrivate) {
    outcome.append(hiddenIcon())
    outcome.dataset.tooltip = game.i18n.localize('DCC.OpposedCheckPrivateTooltip')
  }
  outcome.append(state.winner === null
    ? game.i18n.localize('DCC.OpposedCheckTie')
    : game.i18n.format('DCC.OpposedCheckWinner', { name: state.winner }))
  card.append(outcome)
}

/** The crossed-out eye that marks something not everyone sees. */
function hiddenIcon () {
  const icon = document.createElement('i')
  icon.className = 'fa-solid fa-eye-slash'
  icon.inert = true
  return icon
}

/**
 * Re-render the request card a message counts toward: a roll made for an
 * opposed check, or Luck burned on one. Does nothing for any other message.
 * @param {ChatMessage} message  The message created, changed or deleted
 */
export async function refreshOpposedCheck (message) {
  const burnedOn = message.getFlag?.('dcc', 'luckBurnFor')
  const result = burnedOn ? game.messages?.get(burnedOn) : message
  const requestId = result?.getFlag?.('dcc', 'opposedCheck')?.request
  if (!requestId) return
  // With Dice So Nice, wait for the dice to land
  await game.dice3d?.waitFor3DAnimationByMessageID?.(message.id)
  refreshing = refreshing.catch(() => {}).then(() => {
    const request = game.messages?.get(requestId)
    return request && ui.chat?.updateMessage?.(request)
  })
  await refreshing
}

/**
 * Whether a message update can change an opposed check's totals or who may
 * see them (for example the Judge revealing a blind roll).
 * @param {Object} changes  The `updateChatMessage` change data
 * @returns {boolean}
 */
export function affectsOpposedCheck (changes) {
  return RESULT_FIELDS.some(field => field in changes)
}
