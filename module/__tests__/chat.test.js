/* global game, Hooks */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../__mocks__/foundry.js'

vi.mock('../utilities.js', async (importOriginal) => {
  const actual = await importOriginal()
  // getTableFromPath → null keeps the fire-and-forget inline deed render from
  // reaching `document` in this node-env test (the DOM path is covered E2E).
  return { ...actual, getCritTableResult: vi.fn(), getTableFromPath: vi.fn(async () => null) }
})

vi.mock('../apply-damage-dialog.js', () => ({
  default: vi.fn(function (options) {
    this.options = options
    this.render = vi.fn()
  })
}))

const { lookupCriticalRoll, buildMightyDeedPrompt, attachMightyDeedListeners, addChatMessageContextOptions, emoteAbilityRoll, emoteAttackRoll, emoteSavingThrowRoll, addSecretDcVerdict } = await import('../chat.js')
const { getCritTableResult } = await import('../utilities.js')
const { registerTableLoadingHooks } = await import('../table-loading.mjs')
const { default: ApplyDamageDialog } = await import('../apply-damage-dialog.js')

/**
 * Minimal stand-in for the rendered chat message HTML element.
 * Mirrors the two queries lookupCriticalRoll performs: finding an
 * existing .crit-result container and finding .message-content.
 */
function makeHtml (initialContent = '') {
  const messageContent = { innerHTML: initialContent }
  return {
    messageContent,
    querySelector (selector) {
      if (selector === '.message-content') return messageContent
      if (selector === '.crit-result') {
        return messageContent.innerHTML.includes('crit-result') ? {} : null
      }
      return null
    }
  }
}

function makeCritMessage () {
  return {
    rolls: [{ total: 6 }],
    isContentVisible: true,
    flavor: 'Crit Die',
    getFlag: () => undefined,
    system: {
      critResult: 'Foe dazed by ferocious attack',
      critRollTotal: 6,
      critTableName: 'II'
    }
  }
}

describe('lookupCriticalRoll', () => {
  beforeEach(() => {
    getCritTableResult.mockReset()
  })

  it('appends a navigable crit result using the stored system data', async () => {
    const html = makeHtml('<span>roll</span>')

    await lookupCriticalRoll(makeCritMessage(), html)

    expect(html.messageContent.innerHTML).toContain('Foe dazed by ferocious attack')
    expect(html.messageContent.innerHTML.match(/crit-result/g)).toHaveLength(1)
  })

  it('does not append a second result when one is already rendered (#744)', async () => {
    const html = makeHtml('<span>roll</span>')

    // First render (e.g. emoteCritRoll already embedded the crit result)
    await lookupCriticalRoll(makeCritMessage(), html)
    const renderedOnce = html.messageContent.innerHTML

    // Second pass over the same HTML must be a no-op
    await lookupCriticalRoll(makeCritMessage(), html)

    expect(html.messageContent.innerHTML).toBe(renderedOnce)
    expect(html.messageContent.innerHTML.match(/crit-result/g)).toHaveLength(1)
  })

  it('looks up the crit table when no stored result is present', async () => {
    getCritTableResult.mockResolvedValue({ description: 'Mighty blow to the skull' })
    const message = makeCritMessage()
    message.system = { critTableName: 'II' }
    const html = makeHtml('<span>roll</span>')

    await lookupCriticalRoll(message, html)

    expect(getCritTableResult).toHaveBeenCalledWith(message.rolls[0], expect.stringContaining('II'))
    expect(html.messageContent.innerHTML).toContain('Mighty blow to the skull')
    expect(html.messageContent.innerHTML.match(/crit-result/g)).toHaveLength(1)
  })

  it('appends the manual-lookup hint when the crit table has no result', async () => {
    getCritTableResult.mockResolvedValue(null)
    const message = makeCritMessage()
    message.system = { critTableName: 'II' }
    const html = makeHtml('<span>roll</span>')

    await lookupCriticalRoll(message, html)

    expect(html.messageContent.innerHTML).toContain('crit-lookup-hint')
    expect(html.messageContent.innerHTML).not.toContain('crit-result')
  })

  it('waits for dcc.ready before looking up a card the chat log renders during world load', async () => {
    getCritTableResult.mockResolvedValue({ description: 'Mighty blow to the skull' })
    vi.stubGlobal('Hooks', { on: vi.fn(), once: vi.fn() })
    registerTableLoadingHooks()
    const fireReady = Hooks.once.mock.calls.find(([hook]) => hook === 'dcc.ready')[1]
    vi.unstubAllGlobals()
    const message = makeCritMessage()
    message.system = { critTableName: 'II' }
    const html = makeHtml('<span>roll</span>')

    const lookup = lookupCriticalRoll(message, html)
    await new Promise(resolve => setTimeout(resolve))
    expect(getCritTableResult).not.toHaveBeenCalled()

    fireReady()
    await lookup
    expect(html.messageContent.innerHTML).toContain('Mighty blow to the skull')
  })

  it('skips attack rolls flagged isToHit', async () => {
    const message = makeCritMessage()
    message.getFlag = (scope, flag) => flag === 'isToHit'
    const html = makeHtml('<span>roll</span>')

    await lookupCriticalRoll(message, html)

    expect(html.messageContent.innerHTML).toBe('<span>roll</span>')
  })
})

describe('buildMightyDeedPrompt', () => {
  it('returns empty string when the message has no deed tables', () => {
    expect(buildMightyDeedPrompt({ system: {} })).toBe('')
    expect(buildMightyDeedPrompt({ system: { deedTables: [] } })).toBe('')
    expect(buildMightyDeedPrompt(undefined)).toBe('')
  })

  it('renders a self-describing picker with a "Choose Deed" placeholder and an option per table', () => {
    const message = {
      system: {
        deedDieRollResult: 4,
        deedTables: [
          { name: 'Deeds of Arms', path: 'world.deeds-of-arms' },
          { name: 'Deeds II', path: 'dcc.tables.Deeds II' }
        ]
      }
    }

    const html = buildMightyDeedPrompt(message)

    // The deed roll travels on the container so the lookup is self-contained
    expect(html).toContain('data-deed-roll="4"')
    expect(html).toContain('class="deed-table-prompt"')
    // Picking a table is a lookup, not a roll — no button
    expect(html).not.toContain('roll-deed-table')
    expect(html).not.toContain('<button')
    // Nothing pre-selected: a disabled placeholder leads the list
    expect(html).toContain('<option value="" disabled selected>')
    // The select carries an accessible name and a form-field name (issue #820)
    expect(html).toContain('name="deed-table"')
    expect(html).toContain('aria-label=')
    // One <option> per configured table, carrying its lookup path
    expect(html).toContain('<option value="world.deeds-of-arms">Deeds of Arms</option>')
    expect(html).toContain('<option value="dcc.tables.Deeds II">Deeds II</option>')
  })
})

describe('attachMightyDeedListeners', () => {
  // Minimal DOM stand-ins. The prompt holds a <select> whose value starts on
  // the empty placeholder; getTableFromPath is mocked to null so the
  // fire-and-forget inline render bails before touching `document`.
  function makeSelect (options = []) {
    return {
      value: '',
      disabled: false,
      options,
      changeListeners: 0,
      addEventListener (type) { if (type === 'change') this.changeListeners++ }
    }
  }

  function makePrompt (select) {
    return {
      dataset: {},
      nextElementSibling: null,
      getAttribute: (name) => (name === 'data-deed-roll' ? '4' : null),
      querySelector: (sel) => (sel === '.deed-table-select' ? select : null)
    }
  }

  function makeCard (prompts) {
    return {
      querySelectorAll: (sel) => (sel === '.deed-table-prompt' ? prompts : [])
    }
  }

  it('wires a change listener and marks the prompt when the user may edit', () => {
    const select = makeSelect([{ value: 'world.t' }])
    const prompt = makePrompt(select)
    const message = { isAuthor: true, getFlag: () => undefined }

    attachMightyDeedListeners(message, makeCard([prompt]))

    expect(select.changeListeners).toBe(1)
    expect(select.disabled).toBe(false)
    expect(prompt.dataset.deedListenerAttached).toBe('true')
  })

  it('disables the picker for a viewer who is neither author nor GM', () => {
    const select = makeSelect()
    const prompt = makePrompt(select)
    const message = { isAuthor: false, getFlag: () => undefined }

    attachMightyDeedListeners(message, makeCard([prompt]))

    expect(select.disabled).toBe(true)
    expect(select.changeListeners).toBe(0)
  })

  it('reflects a persisted table choice onto the picker', () => {
    const select = makeSelect([{ value: 'world.t' }, { value: 'world.u' }])
    const prompt = makePrompt(select)
    const message = { isAuthor: true, getFlag: (scope, key) => (key === 'deedSelectedTable' ? 'world.u' : undefined) }

    attachMightyDeedListeners(message, makeCard([prompt]))

    expect(select.value).toBe('world.u')
  })

  it('is idempotent — a second call does not double-bind the same prompt (#319)', () => {
    const select = makeSelect([{ value: 'world.t' }])
    const prompt = makePrompt(select)
    const card = makeCard([prompt])
    const message = { isAuthor: true, getFlag: () => undefined }

    // Both the system render hook and a card-replacing module (dcc-qol) may
    // call this on the same DOM; the guard must prevent double-wiring.
    attachMightyDeedListeners(message, card)
    attachMightyDeedListeners(message, card)

    expect(select.changeListeners).toBe(1)
  })
})

describe('addChatMessageContextOptions (chat card context menu, issue #828)', () => {
  // The v14 ContextMenu passes a plain HTMLElement to visible/onClick — these
  // stubs model `li` with just the queries the entries perform.
  const makeLi = ({ damage = null, diceTotal = null } = {}) => ({
    querySelector: (sel) => {
      if (sel === '.damage-applyable' && damage !== null) {
        return { getAttribute: (attr) => (attr === 'data-damage' ? damage : null) }
      }
      if (sel === '.dice-total' && diceTotal !== null) {
        return { textContent: diceTotal }
      }
      return null
    },
    closest: () => null
  })

  let damageEntry
  let healingEntry
  let applyDamage

  beforeEach(() => {
    applyDamage = vi.fn(async () => {})
    vi.stubGlobal('canvas', { tokens: { controlled: [{ actor: { applyDamage } }] } })
    vi.stubGlobal('game', {
      messages: { get: vi.fn() },
      i18n: { localize: (key) => key }
    })
    vi.stubGlobal('ui', { notifications: { warn: vi.fn() } })
    const options = addChatMessageContextOptions({}, [])
    damageEntry = options[0]
    healingEntry = options[1]
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('pushes two v14-shaped entries (label/visible/onClick, class-name icon)', () => {
    expect(damageEntry.label).toBe('DCC.ChatContextDamage')
    expect(healingEntry.label).toBe('DCC.ChatContextHealing')
    for (const entry of [damageEntry, healingEntry]) {
      expect(entry.icon).not.toMatch(/</) // class name string, not an <i> HTML string
      expect(typeof entry.visible).toBe('function')
      expect(typeof entry.onClick).toBe('function')
      expect(entry.name).toBeUndefined()
      expect(entry.condition).toBeUndefined()
      expect(entry.callback).toBeUndefined()
    }
  })

  it('visible when a token is controlled and the card has an applyable amount', () => {
    expect(damageEntry.visible(makeLi({ damage: '5' }))).toBe(true)
    expect(damageEntry.visible(makeLi({ diceTotal: '7' }))).toBe(true)
  })

  it('not visible when no tokens are controlled', () => {
    globalThis.canvas.tokens.controlled = []
    expect(damageEntry.visible(makeLi({ damage: '5' }))).toBe(false)
  })

  it('not visible when the card has neither a damage-applyable nor a dice total', () => {
    expect(damageEntry.visible(makeLi())).toBe(false)
  })

  it('onClick applies the damage-applyable amount to each controlled token actor', async () => {
    await damageEntry.onClick(new Event('click'), makeLi({ damage: '5' }))
    expect(applyDamage).toHaveBeenCalledWith('5', 1, { subdual: false })
  })

  it('healing onClick applies the amount with a -1 multiplier', async () => {
    await healingEntry.onClick(new Event('click'), makeLi({ damage: '3' }))
    expect(applyDamage).toHaveBeenCalledWith('3', -1, { subdual: false })
  })

  it('onClick falls back to the dice total for plain rolls', async () => {
    await damageEntry.onClick(new Event('click'), makeLi({ diceTotal: '7' }))
    expect(applyDamage).toHaveBeenCalledWith('7', 1, { subdual: false })
  })

  it('onClick warns instead of applying when no amount can be found', async () => {
    await damageEntry.onClick(new Event('click'), makeLi())
    expect(applyDamage).not.toHaveBeenCalled()
    expect(globalThis.ui.notifications.warn).toHaveBeenCalled()
  })

  describe('ctrl/cmd-click opens the adjustment dialog instead (issue #401)', () => {
    beforeEach(() => {
      ApplyDamageDialog.mockClear()
    })

    it.each([
      ['ctrlKey', { ctrlKey: true }],
      ['metaKey', { metaKey: true }]
    ])('%s-click renders the dialog with the card amount and does not apply directly', async (_, event) => {
      await damageEntry.onClick(event, makeLi({ damage: '5' }))

      expect(applyDamage).not.toHaveBeenCalled()
      expect(ApplyDamageDialog).toHaveBeenCalledTimes(1)
      const dialog = ApplyDamageDialog.mock.instances[0]
      expect(dialog.options.amount).toBe(5)
      expect(dialog.options.multiplier).toBe(1)
      expect(dialog.options.targets).toHaveLength(1)
      expect(dialog.render).toHaveBeenCalledWith(true)
    })

    it('ctrl-click on Apply Healing passes the -1 multiplier through', async () => {
      await healingEntry.onClick({ ctrlKey: true }, makeLi({ damage: '3' }))

      expect(applyDamage).not.toHaveBeenCalled()
      expect(ApplyDamageDialog.mock.instances[0].options.multiplier).toBe(-1)
    })

    it('a plain click still applies directly without a dialog', async () => {
      await damageEntry.onClick(new Event('click'), makeLi({ damage: '5' }))

      expect(applyDamage).toHaveBeenCalledWith('5', 1, { subdual: false })
      expect(ApplyDamageDialog).not.toHaveBeenCalled()
    })

    it('ctrl-click with no applyable amount still warns and opens nothing', async () => {
      await damageEntry.onClick({ ctrlKey: true }, makeLi())

      expect(ApplyDamageDialog).not.toHaveBeenCalled()
      expect(globalThis.ui.notifications.warn).toHaveBeenCalled()
    })
  })
})

describe('check penalty note in emote mode (#951)', () => {
  const NOTE = '<p class="dcc-check-penalty-note">With check penalty (-2): 8</p>'

  function makeAnchorRoll (total) {
    return { total, toAnchor: () => ({ outerHTML: `<a class="inline-roll">${total}</a>` }) }
  }

  function makeMessage ({ flags = {}, rolls = [makeAnchorRoll(10)], system = {} } = {}) {
    return {
      rolls,
      isContentVisible: true,
      flavor: 'Strength Check',
      system,
      getFlag: (scope, key) => flags[key]
    }
  }

  function makeEmoteHtml () {
    const html = makeHtml('')
    const query = html.querySelector
    html.querySelector = selector => (selector === 'header' ? null : query(selector))
    return html
  }

  it('appends the labeled note to an ability check emote from the flag', () => {
    const html = makeEmoteHtml()
    emoteAbilityRoll(
      makeMessage({ flags: { isAbilityCheck: true, checkPenalty: { penalty: -2, total: 8 } } }),
      html,
      { alias: 'Hero' }
    )
    expect(html.messageContent.innerHTML).toContain(NOTE)
    expect(html.messageContent.innerHTML).not.toContain('If check penalty applies')
  })

  it('derives the note for a pre-#951 message carrying the alt-total as rolls[1]', () => {
    const html = makeEmoteHtml()
    emoteAbilityRoll(
      makeMessage({
        flags: { isAbilityCheck: true },
        rolls: [makeAnchorRoll(10), makeAnchorRoll(8)],
        system: { checkPenaltyRollIndex: 1 }
      }),
      html,
      { alias: 'Hero' }
    )
    expect(html.messageContent.innerHTML).toContain(NOTE)
  })

  it('shows no note on an ability check without a penalty', () => {
    const html = makeEmoteHtml()
    emoteAbilityRoll(makeMessage({ flags: { isAbilityCheck: true } }), html, { alias: 'Hero' })
    expect(html.messageContent.innerHTML).not.toContain('dcc-check-penalty-note')
  })

  it('shows no note when checkPenaltyRollIndex points past the rolls (#955)', () => {
    const html = makeEmoteHtml()
    emoteAbilityRoll(
      makeMessage({ flags: { isAbilityCheck: true }, system: { checkPenaltyRollIndex: 1 } }),
      html,
      { alias: 'Hero' }
    )
    expect(html.messageContent.innerHTML).not.toContain('dcc-check-penalty-note')
  })

  it.each([
    [{ penalty: 'x', total: 8 }],
    [{ penalty: -2, total: NaN }]
  ])('shows no note for bad flag data %o (#955)', (checkPenalty) => {
    const html = makeEmoteHtml()
    emoteAbilityRoll(makeMessage({ flags: { isAbilityCheck: true, checkPenalty } }), html, { alias: 'Hero' })
    expect(html.messageContent.innerHTML).not.toContain('dcc-check-penalty-note')
  })

  it('appends the labeled note to a Reflex save emote from the flag', () => {
    const html = makeEmoteHtml()
    emoteSavingThrowRoll(
      makeMessage({ flags: { isSave: true, checkPenalty: { penalty: -2, total: 8 } } }),
      html,
      { alias: 'Hero' }
    )
    expect(html.messageContent.innerHTML).toContain(NOTE)
  })

  it('shows no note on a save without a penalty', () => {
    const html = makeEmoteHtml()
    emoteSavingThrowRoll(makeMessage({ flags: { isSave: true } }), html, { alias: 'Hero' })
    expect(html.messageContent.innerHTML).not.toContain('dcc-check-penalty-note')
  })
})

describe('secret DC verdict (#1169)', () => {
  const originalUser = game.user
  const originalMessages = game.messages
  afterEach(() => {
    game.user = originalUser
    game.messages = originalMessages
  })

  // A d20 check that came up `total` against a secret DC of 10, with
  // `burns` Luck-burn follow-up cards posted against it.
  function render ({ isGM = true, total = 12, burns = [] } = {}) {
    game.user = { ...originalUser, isGM }
    const flagged = (flags) => ({ getFlag: (_scope, key) => flags[key] })
    game.messages = { contents: burns.map(bonus => flagged({ luckBurnFor: 'check1', luckBurnBonus: bonus })) }
    const added = []
    const html = { querySelector: () => ({ insertAdjacentHTML: (_position, markup) => added.push(markup) }) }
    addSecretDcVerdict({ id: 'check1', rolls: [{ total }], ...flagged({ secretDc: 10 }) }, html)
    return added.join('')
  }

  it('shows the Judge the DC and the verdict, and players nothing', () => {
    expect(render()).toContain('dcc-secret-dc-note')
    expect(render({ total: 10 })).toContain('DC 10 — Success')
    expect(render({ total: 9 })).toContain('DC 10 — Failure')
    expect(render({ isGM: false })).toBe('')
  })

  it('counts Luck burned on the card afterwards', () => {
    expect(render({ total: 8, burns: [1] })).toContain('DC 10 — Failure')
    expect(render({ total: 8, burns: [1, 1] })).toContain('DC 10 — Success')
  })
})

describe('attack emote action verb is localized', () => {
  const KEYS = {
    'DCC.AttackRollEmote': '{actorName}: {actionName} mit {weaponName}',
    'DCC.AttackRollEmoteActionAttack': 'Angriff',
    'DCC.AttackRollEmoteActionBackstab': 'Hinterhältiger Angriff'
  }
  let saved

  beforeEach(() => {
    saved = { ...game.i18n.translations }
    Object.assign(game.i18n.translations, KEYS)
  })

  afterEach(() => {
    game.i18n.translations = saved
  })

  function makeAttackMessage (flags = {}) {
    const allFlags = { isToHit: true, ...flags }
    return {
      rolls: [{ total: 15, toAnchor: () => ({ outerHTML: '<a class="inline-roll">15</a>' }) }],
      isContentVisible: true,
      alias: 'Hero',
      system: { weaponName: 'Longsword', damageInlineRoll: '' },
      getFlag: (scope, key) => allFlags[key]
    }
  }

  it('uses the localized attack verb', () => {
    const html = makeHtml('')
    emoteAttackRoll(makeAttackMessage(), html)
    expect(html.messageContent.innerHTML).toBe('Hero: Angriff mit Longsword')
  })

  it('uses the localized backstab verb', () => {
    const html = makeHtml('')
    emoteAttackRoll(makeAttackMessage({ isBackstab: true }), html)
    expect(html.messageContent.innerHTML).toBe('Hero: Hinterhältiger Angriff mit Longsword')
  })
})

describe('attack emote deed die highlight (#989)', () => {
  let saved

  beforeEach(() => {
    saved = { ...game.i18n.translations }
    Object.assign(game.i18n.translations, {
      'DCC.AttackRollEmote': '{deedRollHTML}',
      'DCC.AttackRollDeedEmoteSegment': '{deed}'
    })
  })

  afterEach(() => {
    game.i18n.translations = saved
  })

  function emoteDeed (deedRollSuccess) {
    const html = makeHtml('')
    emoteAttackRoll({
      rolls: [{ total: 15, toAnchor: () => ({ outerHTML: '<a class="inline-roll">15</a>' }) }],
      isContentVisible: true,
      alias: 'Hero',
      system: { weaponName: 'Longsword', damageInlineRoll: '', deedDieRollResult: deedRollSuccess ? 4 : 2, deedDieFormula: '1d4', deedRollSuccess },
      getFlag: (scope, key) => key === 'isToHit'
    }, html)
    return html.messageContent.innerHTML
  }

  it('highlights a successful deed die', () => {
    expect(emoteDeed(true)).toContain('class="inline-roll critical"')
  })

  it('leaves a failed deed die plain', () => {
    expect(emoteDeed(false)).toContain('class="inline-roll"')
    expect(emoteDeed(false)).not.toContain('critical')
  })

  it('adds the needs-a-hit note for an untargeted deed (#1018)', () => {
    game.i18n.translations['DCC.AttackRollEmote'] = '{deedRollHTML}{deedTablePrompt}'
    const html = makeHtml('')
    emoteAttackRoll({
      rolls: [{ total: 15, toAnchor: () => ({ outerHTML: '<a class="inline-roll">15</a>' }) }],
      isContentVisible: true,
      alias: 'Hero',
      system: { weaponName: 'Longsword', damageInlineRoll: '', deedDieRollResult: 3, deedDieFormula: '1d4', deedRollSuccess: true, deedNeedsHitNote: 'Needs a hit' },
      getFlag: (scope, key) => key === 'isToHit'
    }, html)
    expect(html.messageContent.innerHTML).toContain('<p class="emote-note deed-needs-hit-note"><em>Needs a hit</em></p>')
  })
})

describe('attack emote follows the stored hit/miss verdict (#1016)', () => {
  let saved

  beforeEach(() => {
    saved = { ...game.i18n.translations }
    Object.assign(game.i18n.translations, {
      'DCC.AttackRollEmote': 'HIT {weaponName} for {damageRollHTML}',
      'DCC.AttackRollEmoteMiss': 'MISS {targetName} with {weaponName}',
      'DCC.AttackRollEmoteMissNoTarget': 'MISS with {weaponName}',
      'DCC.AttackRollEmoteActionAttack': 'attacks'
    })
  })

  afterEach(() => {
    game.i18n.translations = saved
  })

  function emote (flags = {}) {
    const allFlags = { isToHit: true, ...flags }
    const html = makeHtml('')
    emoteAttackRoll({
      rolls: [{ total: 5, toAnchor: () => ({ outerHTML: '<a class="inline-roll">5</a>' }) }],
      isContentVisible: true,
      alias: 'Hero',
      system: { weaponName: 'Longsword', damageInlineRoll: '<a class="inline-roll damage">3</a>' },
      getFlag: (scope, key) => allFlags[key]
    }, html)
    return html.messageContent.innerHTML
  }

  it('reads as a hit when the target is hit', () => {
    expect(emote({ hasTarget: true, hitsTarget: true, targetName: 'Goblin' })).toBe('HIT Longsword for <a class="inline-roll damage">3</a>')
  })

  it('reads as a hit when there is no target and no natural miss', () => {
    expect(emote()).toContain('HIT Longsword')
  })

  it('names the target and drops the damage roll on a targeted miss', () => {
    const out = emote({ hasTarget: true, hitsTarget: false, targetName: 'Goblin' })
    expect(out).toBe('MISS Goblin with Longsword')
    expect(out).not.toContain('damage')
  })

  it('reads as a miss on an untargeted fumble', () => {
    expect(emote({ isFumble: true })).toBe('MISS with Longsword')
  })

  it('reads as a miss on an untargeted halfling two-weapon natural 1', () => {
    expect(emote({ twoWeaponFumble: 'held' })).toBe('MISS with Longsword')
    expect(emote({ twoWeaponFumble: 'cleared' })).toBe('MISS with Longsword')
  })

  it('escapes the target name', () => {
    expect(emote({ hasTarget: true, hitsTarget: false, targetName: '<img src=x>' })).toBe('MISS &lt;img src=x&gt; with Longsword')
  })

  it('names the target on a targeted fumble', () => {
    expect(emote({ isFumble: true, hasTarget: true, hitsTarget: false, targetName: 'Goblin' })).toBe('MISS Goblin with Longsword')
  })
})
