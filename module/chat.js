/* global canvas, foundry, game, ui, document, console, ChatMessage */
// noinspection DuplicatedCode

import { getCritTableResult, getFumbleTableResult, getNPCFumbleTableResult, getTableFromPath, addDamageFlavorToRolls, wantsModifierDialog, PC_FUMBLE_TABLE_NAME } from './utilities.js'
import ApplyDamageDialog from './apply-damage-dialog.js'
import { burnLuckAfterRoll, burnLuckForAlly, luckBurnAllyBurners, luckBurnMessageActor } from './luck-burn.mjs'
import { checkPenaltyNoteHtml } from './adapter/chat-renderer.mjs'
import { secretDcTagHtml } from './journal-enrichers.mjs'
import { messageDealsSubdualDamage } from './subdual-damage.mjs'
import { whenLookupTablesReady } from './table-loading.mjs'

const { TextEditor } = foundry.applications.ux

/**
 * Highlight critical success or failure on d20 rolls
 * @param message
 * @param html
 */
export const highlightCriticalSuccessFailure = function (message, html) {
  if (!message.rolls || !message.isContentVisible) return

  // Highlight rolls where the first part is a d20 roll
  const rolls = message.rolls
  rolls.forEach((roll) => {
    if (!roll.dice.length) return
    const d = roll.dice[0]

    // Ensure it is a d20 roll or a custom roll
    const rollData = d.options.dcc
    const needsHighlight = ((d.faces === 20) && (d.results.length === 1)) || rollData
    if (!needsHighlight) return

    // Default highlight settings for a d20
    let upperThreshold = 20
    let lowerThreshold = 1

    let upperClass = 'critical'
    let lowerClass = 'fumble'

    // Apply DCC specific highlighting settings
    if (rollData) {
      // Highlight max result on any die if requested
      if (rollData.highlightMax) {
        upperThreshold = d.faces
        // Otherwise apply upper threshold if provided
      } else if (rollData.upperThreshold) {
        upperThreshold = rollData.upperThreshold
      }

      // Apply a lower threshold if provided
      if (rollData.lowerThreshold) {
        lowerThreshold = rollData.lowerThreshold
      }

      // Swap class for rolls above or below the threshold if rolling under
      if (rollData.rollUnder) {
        upperClass = 'fumble'
        lowerClass = 'critical'
      }
    }

    // Apply highlights
    const diceTotal = html.querySelector('.dice-total')
    if (diceTotal) {
      if (d.total >= upperThreshold) {
        diceTotal.classList.add(upperClass)
      } else if (d.total <= lowerThreshold) {
        diceTotal.classList.add(lowerClass)
      }
    }
  })
}

/* -------------------------------------------- */

/**
 * This function is used to hook into the Chat Log context menu to add additional options to each message
 * These options make it easy to conveniently apply damage to controlled tokens based on the value of a Roll
 *
 * @param {Application} html    The ChatLog application (unused; the hook fires
 *                              once at its first render, not per message)
 * @param {Array} options       The Array of Context Menu options
 *
 * @return {Array}              The extended options Array including new context choices
 */
export const addChatMessageContextOptions = function (html, options) {
  const canApply = function (li) {
    if (canvas.tokens.controlled.length === 0) return false
    return !!(li.querySelector('.damage-applyable') || li.querySelector('.dice-total'))
  }

  options.push(
    {
      label: 'DCC.ChatContextDamage',
      icon: 'fas fa-user-minus',
      visible: canApply,
      onClick: (event, li) => applyChatCardDamage(li, 1, event)
    }
  )
  options.push(
    {
      label: 'DCC.ChatContextHealing',
      icon: 'fas fa-user-plus',
      visible: canApply,
      onClick: (event, li) => applyChatCardDamage(li, -1, event)
    }
  )
  // Burn Luck after seeing the roll (#963)
  const cardMessage = (li) => game.messages.get(li.closest('[data-message-id]')?.dataset.messageId)
  options.push(
    {
      label: 'DCC.ChatContextBurnLuck',
      icon: 'fas fa-clover',
      visible: (li) => !!luckBurnMessageActor(cardMessage(li)),
      onClick: (event, li) => burnLuckAfterRoll(cardMessage(li)).catch(err => {
        console.error('[DCC] Burn Luck failed', err)
        ui.notifications.error(game.i18n.localize('DCC.LuckBurnApplyFailed'))
      })
    },
    // Burn your halfling's Luck on an ally's roll (#1063)
    {
      label: 'DCC.ChatContextBurnLuckForAlly',
      icon: 'fas fa-clover',
      visible: (li) => luckBurnAllyBurners(cardMessage(li)).length > 0,
      onClick: (event, li) => burnLuckForAlly(cardMessage(li)).catch(err => {
        console.error('[DCC] Burn Luck for ally failed', err)
        ui.notifications.error(game.i18n.localize('DCC.LuckBurnApplyFailed'))
      })
    }
  )
  return options
}

/* -------------------------------------------- */

/**
 * Apply rolled dice damage to the token or tokens which are currently controlled.
 * This allows for damage to be scaled by a multiplier to account for healing, critical hits, or resistance
 *
 * Ctrl/cmd-clicking the context menu entry (XOR the "Show Roll Modifier by
 * Default" setting) opens a dialog to adjust the final amount — and optionally
 * record a post-roll Luck spend — before it is applied (#401).
 *
 * @param {HTMLElement} roll    The chat entry which contains the roll data
 * @param {Number} multiplier   A damage multiplier to apply to the rolled damage.
 * @param {Event} [event]       The triggering click event
 * @return {Promise}
 */
function applyChatCardDamage (roll, multiplier, event) {
  const damageApplyable = roll.querySelector('.damage-applyable')

  // Check if this is an attack roll message - if so, only use damage-applyable to avoid
  // accidentally applying the attack roll as damage when damage hasn't been rolled yet
  const messageId = roll.closest('[data-message-id]')?.dataset.messageId
  const message = messageId ? game.messages.get(messageId) : null
  const isAttackRoll = message?.getFlag('dcc', 'isToHit')

  let amount
  if (damageApplyable) {
    amount = damageApplyable.getAttribute('data-damage')
  } else if (!isAttackRoll) {
    // Only fall back to dice-total for non-attack rolls (e.g., standalone damage rolls)
    const diceTotal = roll.querySelector('.dice-total')
    amount = diceTotal?.textContent
  }

  if (!amount) {
    ui.notifications.warn(game.i18n.localize('DCC.ApplyDamageNoRoll'))
    return Promise.resolve()
  }

  const targets = canvas.tokens.controlled.map(t => t.actor)
  // Subdual damage is tracked apart from hit points (#966); healing never is.
  const subdual = multiplier > 0 && messageDealsSubdualDamage(message)

  if (wantsModifierDialog(event)) {
    // The roller (the damage message's speaker) is who a post-roll Luck spend
    // would come from; fall back to the user's character for speakerless
    // rolls. Only offer actors this user can update — a spend against an
    // unowned actor would just be rejected at apply time.
    const speakerActor = (message?.speaker ? ChatMessage.getSpeakerActor(message.speaker) : null) ?? game.user?.character ?? null
    const luckActor = speakerActor?.isOwner ? speakerActor : null
    new ApplyDamageDialog({ amount: Number(amount), multiplier, targets, luckActor, subdual }).render(true)
    return Promise.resolve()
  }

  return Promise.all(targets.map(a => a.applyDamage(amount, multiplier, { subdual })))
}

/**
 * Enforce minimum 1 damage on damage rolls rendered in chat
 * Handles inline rolls (e.g. [[/r 1d4-2 # Damage]]) that can't use post-roll clamping
 * @param message
 * @param html
 */
export const enforceMinimumDamage = function (message, html) {
  if (!message.rolls?.length || !message.isContentVisible) return
  if (!message.flavor?.includes(game.i18n.localize('DCC.Damage'))) return

  const roll = message.rolls[0]
  if (roll.total < 1) {
    roll._total = 1
    // Update the rendered roll display in the chat HTML
    const rollTotal = html.querySelector('.dice-total')
    if (rollTotal) {
      rollTotal.textContent = '1'
    }
    // Update damage-applyable elements
    html.querySelectorAll('.damage-applyable').forEach(el => {
      if (el.dataset.damage !== undefined) {
        el.dataset.damage = '1'
      }
    })
  }
}

/**
 * Show the Judge the verdict of a check rolled against a secret DC (#1169).
 *
 * The roll's flavor is shared by every client, so a secret-DC card carries
 * no DC and no Success / Failure. Each GM client adds them here instead,
 * as a note under the roll. Luck burned on the card afterwards counts: a
 * burn posts its own follow-up card (`luckBurnFor` / `luckBurnBonus`,
 * module/luck-burn.mjs) rather than changing this one, so those bonuses
 * are added to the total here, and `refreshSecretDcVerdict` re-renders
 * this card when one arrives.
 *
 * The DC is hidden from the cards, not from the data: it rides on the
 * message flags, which every client receives.
 *
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export const addSecretDcVerdict = function (message, html) {
  if (!game.user.isGM) return
  const dc = message.getFlag('dcc', 'secretDc')
  const rolled = message.rolls?.[0]?.total
  if (!Number.isFinite(dc) || !Number.isFinite(rolled)) return
  const messageContent = html.querySelector('.message-content')
  if (!messageContent) return
  const burned = (game.messages?.contents ?? [])
    .filter(m => m.getFlag?.('dcc', 'luckBurnFor') === message.id)
    .reduce((sum, m) => sum + (Number(m.getFlag('dcc', 'luckBurnBonus')) || 0), 0)
  const total = rolled + burned
  const verdict = game.i18n.localize(total >= dc ? 'DCC.SaveSuccess' : 'DCC.SaveFailure')
  messageContent.insertAdjacentHTML('beforeend', `<p class="dcc-secret-dc-note">${secretDcTagHtml(dc, verdict)}</p>`)
}

/**
 * `createChatMessage` handler: when Luck is burned on a secret-DC card, the
 * burn lands as a new card, so re-render the original on GM clients for its
 * verdict note to pick the bonus up (#1169).
 * @param {ChatMessage} message  The message just created
 */
export const refreshSecretDcVerdict = function (message) {
  if (!game.user.isGM) return
  const original = game.messages?.get(message.getFlag?.('dcc', 'luckBurnFor'))
  if (original?.getFlag('dcc', 'secretDc') === undefined) return
  ui.chat?.updateMessage?.(original)
}

/**
 * The armor check penalty note data for an ability check or save message
 * (#951): the `dcc.checkPenalty` flag, or for messages created before #951,
 * derived from the bare alt-total roll they carried at
 * `system.checkPenaltyRollIndex`.
 * @param {ChatMessage} message
 * @returns {{penalty: number, total: number}|null}
 */
function getCheckPenaltyNoteData (message) {
  const flagged = message.getFlag('dcc', 'checkPenalty')
  if (flagged) return flagged
  const index = message.system?.checkPenaltyRollIndex
  if (index === null || index === undefined) return null
  const altRoll = message.rolls?.[index]
  const mainRoll = message.rolls?.[0]
  if (!altRoll || !mainRoll) return null
  return { penalty: altRoll.total - mainRoll.total, total: altRoll.total }
}

/**
 * Change attack rolls into emotes
 * @param message
 * @param html
 * @param data
 */
export const emoteAbilityRoll = function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.getFlag('dcc', 'isAbilityCheck')) return

  const checkPenaltyNote = checkPenaltyNoteHtml(getCheckPenaltyNoteData(message))

  const abilityRollEmote = game.i18n.format(
    'DCC.RolledAbilityEmote',
    {
      actorName: data.alias,
      abilityInlineRollHTML: message.rolls[0].toAnchor().outerHTML,
      abilityName: message.flavor
    }
  ) + checkPenaltyNote

  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = abilityRollEmote
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Change attack rolls into emotes
 * @param message
 * @param html
 * @param data
 */
export const emoteApplyDamageRoll = function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.getFlag('dcc', 'isApplyDamage')) return

  message.content = message.content.replace('T', 't') // Lowercase message

  const applyDamageEmote = game.i18n.format(
    'DCC.ApplyDamageEmote',
    {
      targetName: data.alias,
      damageInline: message.content
    }
  )
  message.rolls = []
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = applyDamageEmote
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Change attack rolls into emotes
 * @param message
 * @param html
 */
export const emoteAttackRoll = function (message, html) {
  if (!message.rolls || !message.isContentVisible || !message.getFlag('dcc', 'isToHit')) return

  let deedRollHTML = ''
  let deedTablePrompt = ''
  if (message.system.deedDieRollResult) {
    const critical = message.system.deedRollSuccess ? ' critical' : ''
    let iconClass = 'fa-dice-d4'
    if (message.system?.deedDieFormula.includes('d6') || message.system?.deedDieFormula.includes('d7')) {
      iconClass = 'fa-dice-d6'
    }
    if (message.system?.deedDieFormula.includes('d8')) {
      iconClass = 'fa-dice-d8'
    }
    if (message.system?.deedDieFormula.includes('d10')) {
      iconClass = 'fa-dice-d10'
    }
    // Get the deed die roll from the rolls array by index
    let deedDieHTML
    const deedDieRollIndex = message.system.deedDieRollIndex
    if (deedDieRollIndex !== null && deedDieRollIndex !== undefined && message.rolls[deedDieRollIndex]) {
      // If we have the roll in the rolls array, create a proper inline roll using toAnchor
      const deedDieRoll = message.rolls[deedDieRollIndex]
      deedDieHTML = `<span class="inline-roll inline-result${critical}" title="${message.system?.deedDieFormula}">${deedDieRoll.toAnchor({ classes: ['inline-dsn-hidden'] }).outerHTML}</span>`
    } else {
      // Fallback to non-clickable display if roll data is missing
      deedDieHTML = `<span class="inline-roll${critical}" title="${message.system?.deedDieFormula}"><i class="fas ${iconClass}"></i>${message.system.deedDieRollResult}</span>`
    }
    deedRollHTML = game.i18n.format('DCC.AttackRollDeedEmoteSegment', { deed: deedDieHTML })

    // Re-add the Mighty Deed table prompt, since the emote replaces the card content.
    // Kept separate from the inline deed-roll text so this block-level markup lands
    // *after* the "…for X points of damage!" sentence instead of splitting it apart.
    deedTablePrompt = buildMightyDeedPrompt(message)
    if (message.system.deedNeedsHitNote) {
      deedTablePrompt += `<p class="emote-note deed-needs-hit-note"><em>${message.system.deedNeedsHitNote}</em></p>`
    }
  }

  let crit = ''
  if (message.getFlag('dcc', 'isCrit')) {
    crit = `<p class="emote-alert critical">${message.system.critPrompt}!</p> ${message.system.critInlineRoll}`
    // Add navigable crit result if available
    if (message.system.critResult) {
      const critShiftDownTooltip = game.i18n.localize('DCC.CritShiftDown')
      const critShiftUpTooltip = game.i18n.localize('DCC.CritShiftUp')
      crit += `
        <div class="table-draw crit-result" data-table-name="${message.system.critTableName}" data-current-roll="${message.system.critRollTotal}">
          <ol class="table-results"><li class="table-result">
            <div class="result-range">
              <i class="fas fa-sort-up crit-shift-down" data-tooltip="${critShiftDownTooltip}"></i>
              <i class="fas fa-sort-down crit-shift-up" data-tooltip="${critShiftUpTooltip}"></i>
            </div>
            <div class="result-text">${message.system.critResult}</div>
          </li></ol>
        </div>`
    }
    if (message.system.critNeedsHitNote) {
      crit += `<p class="emote-note crit-needs-hit-note"><em>${message.system.critNeedsHitNote}</em></p>`
    }
  }

  let fumble = ''
  // A held halfling two-weapon fumble (#968) keeps its click-to-roll prompt.
  const fumbleHeld = message.getFlag('dcc', 'twoWeaponFumble') === 'held' && message.system.fumbleInlineRoll
  if (message.getFlag('dcc', 'isFumble') || fumbleHeld) {
    fumble = `<p class="emote-alert fumble">${message.system.fumblePrompt}!</p>${message.system.fumbleInlineRoll}`
    // Add navigable fumble result if available
    if (message.system.fumbleResult) {
      const fumbleShiftDownTooltip = game.i18n.localize('DCC.FumbleShiftDown')
      const fumbleShiftUpTooltip = game.i18n.localize('DCC.FumbleShiftUp')
      fumble += `
        <div class="table-draw fumble-result" data-table-name="${foundry.utils.escapeHTML(message.system.originalFumbleTableName ?? '')}" data-current-roll="${message.system.fumbleRollTotal}" data-is-npc="${message.system.isNPCFumble}">
          <ol class="table-results"><li class="table-result">
            <div class="result-range">
              <i class="fas fa-sort-up fumble-shift-down" data-tooltip="${fumbleShiftDownTooltip}"></i>
              <i class="fas fa-sort-down fumble-shift-up" data-tooltip="${fumbleShiftUpTooltip}"></i>
            </div>
            <div class="result-text">${message.system.fumbleResult}</div>
          </li></ol>
        </div>`
    }
  }

  let twoWeaponNote = ''
  if (message.system.twoWeaponNote) {
    twoWeaponNote = `<p class="emote-note"><em>${message.system.twoWeaponNote}</em></p>`
  }

  const damageInlineRoll = message.system.damageInlineRoll?.replaceAll('@ab', message.system.deedDieRollResult) || ''

  // Tell the same story as the enhanced card (#1016): branch on the verdict
  // stored on the message, not on this viewer's settings. A fumble or a
  // halfling two-weapon natural 1 is a miss even without a target.
  const hasTarget = !!message.getFlag('dcc', 'hasTarget')
  const missesTarget = hasTarget && message.getFlag('dcc', 'hitsTarget') === false
  const naturalMiss = !!message.getFlag('dcc', 'isFumble') || !!message.getFlag('dcc', 'twoWeaponFumble')
  let emoteKey = 'DCC.AttackRollEmote'
  if (missesTarget || (hasTarget && naturalMiss)) {
    emoteKey = 'DCC.AttackRollEmoteMiss'
  } else if (naturalMiss) {
    emoteKey = 'DCC.AttackRollEmoteMissNoTarget'
  }

  const attackEmote = game.i18n.format(emoteKey, {
    actionName: game.i18n.localize(message.getFlag('dcc', 'isBackstab') ? 'DCC.AttackRollEmoteActionBackstab' : 'DCC.AttackRollEmoteActionAttack'),
    actorName: message.alias,
    weaponName: message.system.weaponName,
    // A token name is owner-editable and lands in innerHTML below.
    targetName: foundry.utils.escapeHTML(message.getFlag('dcc', 'targetName') ?? ''),
    rollHTML: message.rolls[0].toAnchor().outerHTML,
    deedRollHTML,
    damageRollHTML: damageInlineRoll,
    deedTablePrompt,
    crit,
    fumble,
    twoWeaponNote
  })
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = attackEmote
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Build the Mighty Deed table prompt markup for an attack message.
 *
 * Returns the table-picker `<select>` shown when a warrior's/dwarf's deed die
 * succeeds and the GM has Mighty Deed tables configured. Returns an empty
 * string when there are no tables to offer.
 *
 * The deed die is rolled as part of the attack, so there is nothing left to
 * roll — picking a table is a *lookup* of the existing deed result, not a new
 * roll. {@link attachMightyDeedListeners} renders that lookup inline beneath
 * the picker (and persists the choice), so this markup carries no button.
 *
 * Exposed via `game.dcc.buildMightyDeedPrompt` so card-replacing modules
 * (e.g. dcc-qol) can render the identical prompt inside their own attack card
 * instead of having the system's version clobbered. The markup is
 * self-describing — `data-deed-roll` + the selected option carry everything
 * {@link attachMightyDeedListeners} needs.
 * @param {ChatMessage} message The attack chat message
 * @returns {string} The prompt HTML, or '' when no deed tables are available
 */
export const buildMightyDeedPrompt = function (message) {
  if (!message?.system?.deedTables?.length) { return '' }
  // Lead with a disabled "Choose Deed" placeholder so nothing is pre-selected —
  // the attacker declared their deed, so they pick it and only then see a result.
  const placeholder = `<option value="" disabled selected>${game.i18n.localize('DCC.MightyDeedChooseTable')}</option>`
  const options = placeholder + message.system.deedTables.map(t => `<option value="${t.path}">${t.name}</option>`).join('')
  return `
        <div class="deed-table-prompt" data-deed-roll="${message.system.deedDieRollResult}">
          <select class="deed-table-select" name="deed-table" aria-label="${game.i18n.localize('DCC.MightyDeedChooseTable')}" data-tooltip="${game.i18n.localize('DCC.MightyDeedTableSelectHint')}">${options}</select>
        </div>`
}

/**
 * Render the looked-up Mighty Deed result inline, just after its prompt.
 *
 * The deed die value rode in on `data-deed-roll`; this looks that value up on
 * the currently-selected table and injects (replacing any prior injection) a
 * `.deed-table-result` block beneath the picker. No new roll, no extra chat
 * message — the result lives on the attack card itself.
 * @param {HTMLElement} prompt The `.deed-table-prompt` container
 * @param {{notify?: boolean}} [opts] `notify` surfaces lookup failures to the
 *   user — true for an explicit table change, false for passive re-renders so
 *   a missing table doesn't spam every time the card redraws.
 */
const renderDeedResultInline = async function (prompt, { notify = false } = {}) {
  const deedRoll = parseInt(prompt.getAttribute('data-deed-roll'))
  const tablePath = prompt.querySelector('.deed-table-select')?.value

  // Replace, don't stack: drop a result we injected for a previous selection.
  const prior = prompt.nextElementSibling
  if (prior?.classList?.contains('deed-table-result')) { prior.remove() }

  if (!tablePath || isNaN(deedRoll)) { return }

  const table = await getTableFromPath(tablePath)
  if (!table) {
    if (notify) { ui.notifications.warn(game.i18n.format('DCC.MightyDeedTableNotFound', { table: tablePath })) }
    return
  }
  const result = table.getResultsForRoll(deedRoll)?.[0]
  if (!result) {
    if (notify) { ui.notifications.warn(game.i18n.localize('DCC.TableResultOutOfBounds')) }
    return
  }

  const resultText = await TextEditor.enrichHTML(addDamageFlavorToRolls(result.description))
  const div = document.createElement('div')
  div.className = 'table-draw deed-table-result pt-8'
  div.dataset.tableName = table.name
  div.dataset.currentRoll = String(deedRoll)
  div.innerHTML = `<ol class="table-results"><li class="table-result"><div class="result-text">${resultText}</div></li></ol>`
  prompt.insertAdjacentElement('afterend', div)
}

/**
 * Wire the Mighty Deed table prompt on attack cards: reflect the persisted
 * table choice, show its looked-up result inline, and let the attacker change
 * the table.
 *
 * Picking a deed is the attacker's call, so only the message author (or a GM)
 * may change the table; the choice is stored on the message (`dcc.deedSelectedTable`)
 * so the looked-up result is identical for every viewer and survives the card
 * re-rendering when Damage/Crit is clicked later. Everyone else sees the
 * persisted result with a disabled picker.
 *
 * Also exposed via `game.dcc.attachMightyDeedListeners` so card-replacing
 * modules can wire up the prompt after they rebuild the card content. Safe to
 * call more than once on the same DOM — already-wired prompts are skipped — so
 * the system hook and a module can both call it without double-binding.
 * @param {ChatMessage} message The attack chat message
 * @param {HTMLElement} html The rendered message element to search within
 */
export const attachMightyDeedListeners = function (message, html) {
  html.querySelectorAll('.deed-table-prompt').forEach(prompt => {
    if (prompt.dataset.deedListenerAttached) { return }
    prompt.dataset.deedListenerAttached = 'true'

    const select = prompt.querySelector('.deed-table-select')
    if (!select) { return }

    // Reflect a previously-stored choice (shared across viewers, survives
    // re-render); otherwise the first option stands as the default.
    const stored = message?.getFlag?.('dcc', 'deedSelectedTable')
    if (stored && Array.from(select.options).some(o => o.value === stored)) {
      select.value = stored
    }

    const canEdit = !!(game.user?.isGM || message?.isAuthor)
    if (canEdit) {
      select.addEventListener('change', () => {
        // Update this viewer immediately, then persist so the choice (and its
        // result) re-render the same way for everyone.
        renderDeedResultInline(prompt, { notify: true })
          .catch(err => console.error('DCC | deed result render failed', err))
        Promise.resolve(message?.setFlag?.('dcc', 'deedSelectedTable', select.value))
          .catch(err => console.error('DCC | deed table selection persist failed', err))
      })
    } else {
      select.disabled = true
    }

    // Show the lookup for the current selection on render.
    renderDeedResultInline(prompt)
      .catch(err => console.error('DCC | deed result render failed', err))
  })
}

/**
 * Change crit rolls into emotes
 * @param message
 * @param html
 * @param data
 */
export const emoteCritRoll = function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.getFlag('dcc', 'isCrit') || message.getFlag('dcc', 'isToHit')) return

  // Build navigable crit result with arrows if result is available
  let critResultHTML = '.'
  if (message.system.critResult && message.system.critRollTotal) {
    const critShiftDownTooltip = game.i18n.localize('DCC.CritShiftDown')
    const critShiftUpTooltip = game.i18n.localize('DCC.CritShiftUp')
    // Use just the table name suffix (e.g., "II") to match emoteAttackRoll format
    critResultHTML = `
      <div class="table-draw crit-result" data-table-name="${message.system.critTableName}" data-current-roll="${message.system.critRollTotal}">
        <ol class="table-results"><li class="table-result">
          <div class="result-range">
            <i class="fas fa-sort-up crit-shift-down" data-tooltip="${critShiftDownTooltip}"></i>
            <i class="fas fa-sort-down crit-shift-up" data-tooltip="${critShiftUpTooltip}"></i>
          </div>
          <div class="result-text">${message.system.critResult}</div>
        </li></ol>
      </div>`
  }

  const critRollEmote = game.i18n.format(
    'DCC.RolledCritEmote',
    {
      actorName: data.alias,
      critInlineRollHTML: message.rolls[0].toAnchor().outerHTML,
      critTableName: message.system.critTableName,
      critResult: message.system.critResult ? `:${critResultHTML}` : '.'
    }
  )

  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = critRollEmote
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Change damage rolls into emotes
 * @param message
 * @param html
 * @param data
 * @returns {Promise<void>}
 */
export const emoteDamageRoll = function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.flavor.includes(game.i18n.localize('DCC.Damage'))) return

  const damageRoll = message.rolls[0]

  const damageRollEmote = game.i18n.format(
    'DCC.RolledDamageEmote',
    {
      actorName: data.alias,
      damageInlineRollHTML: damageRoll.toAnchor({ classes: ['damage-applyable'], dataset: { damage: damageRoll.total } }).outerHTML
    }
  )
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = damageRollEmote
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Which table a fumble roll message draws from: the stored table name, or
 * for a click-to-roll fumble the table named in its flavor
 * (`Fumble (<table>)`). NPC tables are named `Fumble Table X` or
 * `Crit/Fumble Table EL`; any other name is the default PC table or a
 * weapon's fumble table override (#1110), which `getFumbleTableResult`
 * draws from with a fallback to the PC table.
 * @param message
 * @returns {{tableName: string, isNPC: boolean}}
 */
export function fumbleTableForMessage (message) {
  let tableName = message.system?.fumbleTableName
  if (!tableName && message.flavor) {
    const match = message.flavor.match(/\((Fumble Table [A-Z0-9\s]+|Crit\/Fumble Table EL)\)/) ||
      message.flavor.match(/^[^(]*\((.+)\)\s*$/)
    tableName = match?.[1]
  }
  if (!tableName || tableName === PC_FUMBLE_TABLE_NAME || tableName === `(${PC_FUMBLE_TABLE_NAME}).`) {
    return { tableName: PC_FUMBLE_TABLE_NAME, isNPC: false }
  }
  return { tableName, isNPC: /^(Fumble Table |Crit\/Fumble Table )/.test(tableName) }
}

/**
 * Change fumble rolls into emotes
 * @param message
 * @param html
 * @param data
 * @returns {Promise<void>}
 */
export const emoteFumbleRoll = async function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.flavor.includes(game.i18n.localize('DCC.Fumble'))) return
  if (game.settings.get('dcc', 'emoteRolls') === false) return

  await whenLookupTablesReady()
  let fumbleResult
  const { tableName, isNPC } = fumbleTableForMessage(message)
  if (isNPC) {
    fumbleResult = await getNPCFumbleTableResult(message.rolls[0], tableName)
  } else {
    fumbleResult = await getFumbleTableResult(message.rolls[0], tableName)
  }

  let fumbleText
  if (fumbleResult && typeof fumbleResult === 'object' && fumbleResult.description) {
    fumbleText = await TextEditor.enrichHTML(addDamageFlavorToRolls(fumbleResult.description))
  } else if (typeof fumbleResult === 'string') {
    fumbleText = fumbleResult
  } else {
    // No fumble table available or no result found
    fumbleText = game.i18n.localize('DCC.FumbleTableUnavailable')
  }

  const rollHTML = await message.rolls[0].render()
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = `${rollHTML}<br>${fumbleText}`
  }
}

/**
 * Change saving throw rolls into emotes
 * @param message
 * @param html
 * @param data
 * @returns {Promise<void>}
 */
export const emoteSavingThrowRoll = function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.getFlag('dcc', 'isSave')) return

  const saveRollEmote = game.i18n.format(
    'DCC.RolledSavingThrowEmote',
    {
      actorName: data.alias,
      type: message.flavor,
      saveInlineRollHTML: message.rolls[0].toAnchor('Roll Save').outerHTML
    }
  ) + checkPenaltyNoteHtml(getCheckPenaltyNoteData(message))
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = saveRollEmote
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Change initiative rolls into emotes
 * @param message
 * @param html
 * @param data
 * @returns {Promise<void>}
 */
export const emoteInitiativeRoll = function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.getFlag('core', 'initiativeRoll')) return

  const initiativeRollEmote = game.i18n.format(
    'DCC.RolledInitiativeEmote',
    {
      actorName: data.alias,
      initiativeInlineRollHTML: message.rolls[0].toAnchor().outerHTML
    }
  )
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = initiativeRollEmote
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Change skill check rolls into emotes
 * @param message
 * @param html
 * @param data
 * @returns {Promise<void>}
 */
export const emoteSkillCheckRoll = function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.getFlag('dcc', 'isSkillCheck')) return

  const skillCheckRoll = message.rolls[0]

  const skillCheckRollEmote = game.i18n.format(
    'DCC.RolledSkillCheckEmote',
    {
      actorName: data.alias,
      skillCheckInlineRollHTML: skillCheckRoll.toAnchor({ classes: ['damage-applyable'], dataset: { damage: skillCheckRoll.total } }).outerHTML,
      skillName: message.flavor
    }
  )
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    messageContent.innerHTML = skillCheckRollEmote
    // Append spell check result (pass/fail) after the emote if present
    const spellResult = message.getFlag('dcc', 'spellResult')
    if (spellResult) {
      messageContent.innerHTML += spellResult
    }
  }
  const header = html.querySelector('header')
  if (header) {
    header.remove()
  }
}

/**
 * Look up a critical hit roll in the crit table specified in the flavor
 * @param message
 * @param html
 * @returns {Promise<void>}
 */
export const lookupCriticalRoll = async function (message, html) {
  if (!message.rolls || !message.isContentVisible || message.getFlag('dcc', 'isToHit')) return

  // A navigable crit result may already be rendered (e.g. by emoteCritRoll
  // when emote rolls are enabled) — appending another would show it twice
  if (html.querySelector('.crit-result')) return

  // Only process messages that are specifically critical table rolls, not attack rolls with crits
  const hasCriticalInFlavor = message.flavor && message.flavor.includes(game.i18n.localize('DCC.Critical'))
  const hasCritTableInSystem = message.system?.critTableName

  // Only process if this is specifically a critical table roll
  if (!hasCriticalInFlavor && !hasCritTableInSystem) return

  // Try to get the table name from system data first (more reliable),
  // then fall back to parsing from flavor
  let tableName
  if (message.system?.critTableName) {
    tableName = message.system.critTableName
  } else {
    const criticalText = game.i18n.localize('DCC.Critical')
    // Parse "Critical (Crit Table II)" to get "Crit Table II"
    const match = message.flavor.match(/\(([^)]+)\)/)
    if (match && match[1]) {
      tableName = match[1]
    } else {
      tableName = message.flavor.replace(`${criticalText} (`, '').replace(')', '')
    }
  }

  // Get the localized "Crit Table" prefix
  const critTablePrefix = game.i18n.localize('DCC.CritTable')

  // If tableName already starts with the localized prefix, use it as-is, otherwise prepend it
  const fullTableName = tableName.startsWith(critTablePrefix) ? tableName : `${critTablePrefix} ${tableName}`

  const messageContent = html.querySelector('.message-content')
  if (!messageContent) return

  // Use stored result if available (from previous lookup or navigation),
  // otherwise do a fresh lookup
  let critText
  let rollTotal
  if (message.system?.critResult && message.system?.critRollTotal) {
    // Use the stored result - this preserves navigation state on re-render
    critText = message.system.critResult
    rollTotal = message.system.critRollTotal
  } else {
    // Fresh lookup using the original roll
    await whenLookupTablesReady()
    const critResult = await getCritTableResult(message.rolls[0], fullTableName)

    // Check if we got a result from the table lookup
    if (!critResult || !critResult.description) {
      // No table available (e.g. the core book module is disabled) or no
      // matching result. Don't complain about the missing module — the
      // rolled total is already shown above, so just prompt the user to
      // look the result up by hand on the named table in their rulebook.
      const lookupHint = game.i18n.format('DCC.CritTableLookupHint', { table: fullTableName })
      messageContent.innerHTML += `<br><span class="crit-lookup-hint"><em>${lookupHint}</em></span>`
      return
    }

    critText = await TextEditor.enrichHTML(addDamageFlavorToRolls(critResult.description))
    rollTotal = message.rolls[0].total
  }

  // Wrap in navigable container with data attributes for arrow navigation
  const critShiftDownTooltip = game.i18n.localize('DCC.CritShiftDown')
  const critShiftUpTooltip = game.i18n.localize('DCC.CritShiftUp')
  const navigableResult = `
    <div class="table-draw crit-result" data-table-name="${fullTableName}" data-current-roll="${rollTotal}">
      <ol class="table-results"><li class="table-result">
        <div class="result-range">
          <i class="fas fa-sort-up crit-shift-down" data-tooltip="${critShiftDownTooltip}"></i>
          <i class="fas fa-sort-down crit-shift-up" data-tooltip="${critShiftUpTooltip}"></i>
        </div>
        <div class="result-text">${critText}</div>
      </li></ol>
    </div>`
  messageContent.innerHTML += `<br>${navigableResult}`
}

/**
 * Look up a fumble roll
 * @param message
 * @param html
 * @param data
 * @returns {Promise<void>}
 */
export const lookupFumbleRoll = async function (message, html, data) {
  if (!message.rolls || !message.isContentVisible || !message.flavor.includes(game.i18n.localize('DCC.Fumble'))) return

  const { tableName: tableToUse, isNPC: isNPCFumble } = fumbleTableForMessage(message)

  // Use stored result if available (from previous lookup or navigation),
  // otherwise do a fresh lookup
  let fumbleText
  let rollTotal
  if (message.system?.fumbleResult && message.system?.fumbleRollTotal) {
    // Use the stored result - this preserves navigation state on re-render
    fumbleText = message.system.fumbleResult
    rollTotal = message.system.fumbleRollTotal
  } else {
    // Fresh lookup using the original roll
    await whenLookupTablesReady()
    let fumbleResult
    if (isNPCFumble) {
      fumbleResult = await getNPCFumbleTableResult(message.rolls[0], tableToUse)
    } else {
      fumbleResult = await getFumbleTableResult(message.rolls[0], tableToUse)
    }

    if (fumbleResult && typeof fumbleResult === 'object' && fumbleResult.description) {
      fumbleText = await TextEditor.enrichHTML(addDamageFlavorToRolls(fumbleResult.description))
    } else if (typeof fumbleResult === 'string') {
      fumbleText = fumbleResult
    } else {
      // No fumble table available or no result found
      fumbleText = game.i18n.localize('DCC.FumbleTableUnavailable')
    }
    rollTotal = message.rolls[0].total
  }

  const rollHTML = await message.rolls[0].render()
  const messageContent = html.querySelector('.message-content')
  if (messageContent) {
    // Wrap in navigable container with data attributes for arrow navigation
    const fumbleShiftDownTooltip = game.i18n.localize('DCC.FumbleShiftDown')
    const fumbleShiftUpTooltip = game.i18n.localize('DCC.FumbleShiftUp')
    const navigableResult = `
      <div class="table-draw fumble-result" data-table-name="${foundry.utils.escapeHTML(tableToUse)}" data-current-roll="${rollTotal}" data-is-npc="${isNPCFumble}">
        <ol class="table-results"><li class="table-result">
          <div class="result-range">
            <i class="fas fa-sort-up fumble-shift-down" data-tooltip="${fumbleShiftDownTooltip}"></i>
            <i class="fas fa-sort-down fumble-shift-up" data-tooltip="${fumbleShiftUpTooltip}"></i>
          </div>
          <div class="result-text">${fumbleText}</div>
        </li></ol>
      </div>`
    messageContent.innerHTML = `${rollHTML}<br>${navigableResult}`
  }
}
