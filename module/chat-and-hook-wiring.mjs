/* global foundry, game, Hooks, ui, CONST, console */

/**
 * Chat- and hook-wiring surface extracted from `module/dcc.js`.
 *
 * `Hooks.on` / `Hooks.once` handlers covering:
 *   - `hotbarDrop` — macro creation when a rollable is dropped on the hotbar
 *   - `renderChatMessageHTML` — chat decorations (crit/fail highlight, minimum-damage
 *     enforcement, spell-result HTML, data-item-id, emote rolls, crit/fumble lookups,
 *     and TableResult navigation)
 *   - `preCreateChatMessage` — record conditional Active Effect notes on roll cards (#964)
 *   - `getChatMessageContextOptions` — context-menu options on chat cards
 *   - `getCompendiumContextOptions` — hide "Import All" for non-world-document packs
 *     (our `dcc-effects` ActiveEffect compendium)
 *   - `renderActorDirectory` — parser quick-import bridge
 *   - `renderActiveEffectConfig` — attribute-key autocomplete datalist (#904)
 *   - `preCreateActor` / `preCreateItem` — default-image assignment + Player
 *     prototype-token actor-link
 *   - `applyActiveEffect` — DiceChain bump for a Custom change written as "+1d"
 *   - `preUpdateActor` — sync prototype-token texture when the actor image
 *     changes; record NPC pre-update HP for the half-HP morale prompt (#972)
 *   - `updateCombat` — Active Effect duration expiry on round advance, composed
 *     with the sheet-chip refresh on round/active changes (issue #834)
 *   - `deleteCombat` / `updateCombatant` / `createCombatant` / `deleteCombatant`
 *     — refresh open actor sheets whose action-dice chips mirror the tracker
 *     pips (multiple-action-dice feature, gated)
 *   - `combatTurn` / `combatRound` — auto-reset action-die pips at the start of
 *     a combatant's turn (multiple-action-dice feature, gated)
 *   - `renderCombatTracker` — inject per-combatant action-die pips (gated)
 *   - `getCombatTrackerContextOptions` / `getCombatContextOptions` — morale
 *     check entries on the combatant and encounter menus (#972)
 *   - `item-piles-ready` — one-shot Item Piles module integration
 *   - `getProseMirrorMenuDropDowns` — sidebar-style menu in the rich-text editor
 *
 * Handlers are exported individually so the unit tests can invoke them as plain
 * functions; the `CHAT_AND_HOOK_WIRING_HOOKS` dispatch table + the
 * `registerChatAndHookWiring()` entry-point mirror the
 * `module/settings-table-hooks.mjs` / `module/table-loading.mjs` pattern.
 */

import { abilityLogPreUpdateActor } from './ability-score-log.js'
import * as chat from './chat.js'
import parser from './parser.js'
import EntityImages from './entity-images.js'
import SpellResult from './spell-result.js'
import TableResult from './table-result.js'
import { setupItemPilesForDCC } from './item-piles-support.js'
import FleetingLuck from './fleeting-luck.js'
import { createDCCMacro } from './macros.mjs'
import { onModifyAttackRollTerms } from './weapon-range.mjs'
import { onDeleteCombatForCharge, onUpdateCombatForCharge, renderManeuverNotes } from './charge.mjs'
import { onRenderChatMessageHTMLForMount, onUpdateActorForMount } from './mounted.mjs'
import { onRenderChatMessageHTMLForWithdrawal } from './withdrawal.mjs'
import { onRenderChatMessageHTMLForHazards, onUpdateCombatForBurning } from './hazards.mjs'
import { onCombatTurnForActionDice, onCombatRoundForActionDice, onRenderCombatTrackerForActionDice, onUpdateCombatantForActionDice, onCombatLifecycleForActionDice, onDeleteCombatForActionDice, onCombatantLifecycleForActionDice } from './action-dice-tracker.mjs'
import { onUpdateActorForDeath } from './auto-dead-status.mjs'
import { onRenderChatMessageHTMLForDeathClock, onRenderCombatTrackerForDeathClock, onUpdateActorForDeathClock, onUpdateCombatForDeathClock } from './death-clock.mjs'
import { shouldRenderEnhancedAttackCard, renderEnhancedAttackCard } from './chat/enhanced-attack-card.mjs'
import { attachManualDamageAutoApply } from './auto-apply-damage.mjs'
import { onRenderChatMessageHTMLForLayOnHands } from './lay-on-hands-heal.mjs'
import { onRenderChatMessageHTMLForTurnUnholy, refreshTurnUnholyCard } from './turn-unholy.mjs'
import { affectsOpposedCheck, refreshOpposedCheck, renderOpposedCheck } from './opposed-check.mjs'
import { onRenderChatMessageHTMLForSpellFumble } from './spell-fumble.mjs'
import { onPreCreateChatMessageForRollNotes, renderRollNotes } from './effect-roll-notes.mjs'
import { onRenderActiveEffectConfig } from './active-effect-key-autocomplete.mjs'
import {
  onGetCombatContextOptions,
  onGetCombatTrackerContextOptions,
  onPreUpdateActorForMorale,
  onRenderChatMessageHTMLForMorale,
  onUpdateActorForMorale
} from './morale.mjs'

/**
 * Create a macro when a rollable is dropped on the hotbar.
 */
export function onHotbarDrop (bar, data, slot) {
  return createDCCMacro(data, slot)
}

/**
 * Render-time flag writes already issued per message document. A setFlag is a
 * message update, which re-renders the card and re-enters this hook *before*
 * the write lands — so a fresh card fires several redundant updates, and that
 * update/re-render cascade tears down any context menu open on the card.
 * Tracking issued writes (not just persisted values) breaks the cascade.
 */
const canPopoutWriteIssued = new WeakSet()
const emoteRollWriteIssued = new WeakSet()

/**
 * Decorate rolled chat messages: crit/fail highlight, minimum-damage clamp,
 * spell-result HTML, data-item-id forwarding, optional emote-roll rewrites,
 * crit/fumble result lookups, and TableResult navigation.
 */
export async function onRenderChatMessageHTML (message, html, data) {
  if (!message.isRoll || !message.isContentVisible || !message.rolls.length) return

  if (game.user.isGM && message.getFlag('core', 'canPopout') !== true && !canPopoutWriteIssued.has(message)) {
    canPopoutWriteIssued.add(message)
    Promise.resolve(message.setFlag('core', 'canPopout', true))
      .catch(err => {
        // Un-issue so a later render can retry after a transient failure
        canPopoutWriteIssued.delete(message)
        console.warn('DCC | canPopout flag write failed', err)
      })
  }

  // Enhanced attack card (client setting) — renders in place of the plain card
  // and is mutually exclusive with the emote rewrite for attacks. When it
  // renders we still run crit/fail highlight, TableResult navigation, and the
  // Mighty Deed listeners against the new content, then bail before the emote /
  // lookup pipeline below (which would re-render or double-process the card).
  if (shouldRenderEnhancedAttackCard(message)) {
    const rendered = await renderEnhancedAttackCard(message, html)
    if (rendered) {
      chat.highlightCriticalSuccessFailure(message, html, data)
      chat.enforceMinimumDamage(message, html)
      TableResult.processChatMessage(message, html, data)
      chat.attachMightyDeedListeners(message, html)
      return
    }
  }

  chat.highlightCriticalSuccessFailure(message, html, data)
  chat.enforceMinimumDamage(message, html)
  SpellResult.processChatMessage(message, html, data)
  // Plain / emote attack card: apply a manual inline damage roll (#992).
  attachManualDamageAutoApply(message, html)

  // Add data-item-id for modules that want to use it
  const itemId = message.getFlag('dcc', 'ItemId')
  if (itemId !== undefined) {
    const messageContent = html.querySelector('.message-content')
    if (messageContent) {
      messageContent.setAttribute('data-item-id', itemId)
    }
  }

  let emoteRolls = false
  try {
    emoteRolls = game.settings.get('dcc', 'emoteRolls')
  } catch {
    if (message.getFlag('dcc', 'emoteRoll') === true) {
      emoteRolls = true
    }
  }

  let automateDamageFumblesCrits
  try {
    automateDamageFumblesCrits = game.settings.get('dcc', 'automateDamageFumblesCrits')
  } catch {
    automateDamageFumblesCrits = false
  }

  if (emoteRolls === true) {
    if (game.user.isGM && message.getFlag('dcc', 'emoteRoll') !== true && !emoteRollWriteIssued.has(message)) {
      emoteRollWriteIssued.add(message)
      Promise.resolve(message.setFlag('dcc', 'emoteRoll', true))
        .catch(err => {
          emoteRollWriteIssued.delete(message)
          console.warn('DCC | emoteRoll flag write failed', err)
        })
    }
    chat.emoteAbilityRoll(message, html, data)
    chat.emoteApplyDamageRoll(message, html, data)
    chat.emoteAttackRoll(message, html, data)
    chat.emoteCritRoll(message, html, data)
    chat.emoteFumbleRoll(message, html, data)
    chat.emoteDamageRoll(message, html, data)
    chat.emoteInitiativeRoll(message, html, data)
    chat.emoteSavingThrowRoll(message, html, data)
    chat.emoteSkillCheckRoll(message, html, data)
  }

  // Judge-only verdict for a secret DC (#1169), after any emote rewrite
  chat.addSecretDcVerdict(message, html)

  // Show spell check pass/fail result for non-emote messages (emote path handles this in emoteSkillCheckRoll)
  if (emoteRolls === false) {
    const spellResult = message.getFlag('dcc', 'spellResult')
    if (spellResult) {
      const messageContent = html.querySelector('.message-content')
      if (messageContent) {
        messageContent.innerHTML += spellResult
      }
    }
  }

  if (emoteRolls === false || (emoteRolls === true && automateDamageFumblesCrits === false)) {
    // Await these async functions so the DOM is modified before we attach event listeners
    await chat.lookupCriticalRoll(message, html)
    await chat.lookupFumbleRoll(message, html, data)
  }

  // Process table result navigation AFTER emote/lookup functions have modified the HTML
  // This ensures event listeners are attached to the final DOM elements
  TableResult.processChatMessage(message, html, data)

  // Attach Mighty Deed table prompt listeners after the emote functions have modified the HTML (issue #319)
  chat.attachMightyDeedListeners(message, html)
}

/**
 * `createChatMessage` — a Luck burn card refreshes the Judge-only verdict on
 * the secret-DC card it was burned on (#1169), and a roll or burn that counts
 * toward an opposed check refreshes its request card (#1170), and a Turn
 * Unholy count turns off its card's buttons (#973).
 */
export function onCreateChatMessage (message) {
  chat.refreshSecretDcVerdict(message)
  refreshTurnUnholyCard(message)
  return refreshOpposedCheck(message)
}

/**
 * `updateChatMessage` — a result that was revealed, hidden or changed updates
 * the opposed check it counts toward (#1170).
 */
export function onUpdateChatMessage (message, changes) {
  if (affectsOpposedCheck(changes)) return refreshOpposedCheck(message)
}

/**
 * `deleteChatMessage` — a deleted result no longer counts toward its opposed
 * check (#1170), and a deleted Turn Unholy count can be rolled again (#973).
 */
export function onDeleteChatMessage (message) {
  refreshTurnUnholyCard(message)
  return refreshOpposedCheck(message)
}

/**
 * Context-menu options on chat cards — delegates to `chat.addChatMessageContextOptions`.
 */
export function onGetChatMessageContextOptions (html, options) {
  return chat.addChatMessageContextOptions(html, options)
}

/**
 * Hide the "Import All" entry from a compendium's sidebar context menu for
 * packs whose documents have no world home — most importantly our
 * `dcc-effects` ActiveEffect compendium.
 *
 * Foundry guards the *single-entry* "Import Entry" option with
 * `CONST.WORLD_DOCUMENT_TYPES.includes(documentName)` (so it is already hidden
 * for ActiveEffect packs), but the directory-level "Import All" option is only
 * guarded against Adventure packs (`documentName !== "Adventure"`). For an
 * ActiveEffect pack that leaves "Import All" available, and invoking it throws
 * `Cannot read properties of undefined (reading 'initializeTree')` deep inside
 * `CompendiumCollection.importAll` → `Folder.create` — there is no world-level
 * ActiveEffect directory to import into. Effects are meant to be dragged from
 * the compendium straight onto an actor or item, not imported into the world.
 *
 * This wraps the option's `visible` predicate to additionally suppress it
 * whenever the pack's `documentName` is not a world document type, mirroring
 * Foundry's own single-import guard so the directory and entry menus agree.
 */
export function onGetCompendiumContextOptions (directory, entries) {
  const importAll = entries.find(entry => entry.label === 'COMPENDIUM.ImportAll.Option')
  if (!importAll) return

  const originalVisible = importAll.visible
  importAll.visible = (li) => {
    const pack = game.packs.get(li?.dataset?.pack)
    // No world directory exists for non-world document types (e.g. ActiveEffect),
    // so "Import All" would crash — suppress it for those packs.
    if (pack && !CONST.WORLD_DOCUMENT_TYPES.includes(pack.documentName)) return false
    // Otherwise defer to Foundry's original predicate (or default-visible).
    if (typeof originalVisible === 'function') return originalVisible(li)
    return originalVisible ?? true
  }
}

/**
 * Award Fleeting Luck option on the Players list context menu — delegates to
 * `FleetingLuck.addUserContextOptions`. The v14 Players application collects
 * `getUserContextOptions` exactly once at its first render, which happens
 * before the `ready` hook — so this must be wired here (import time), not
 * from `FleetingLuck.init` (issue #826).
 */
export function onGetUserContextOptions (app, options) {
  FleetingLuck.addUserContextOptions(app, options)
}

/**
 * Quick-import bridge for the actor directory — delegates to `parser.onRenderActorDirectory`.
 */
export function onRenderActorDirectory (app, html) {
  parser.onRenderActorDirectory(app, html)
}

/**
 * Set the DCC default image + Player/Party prototype-token actor-link on
 * newly-created actors (GM-only, brand-new actors only — not duplicates
 * or imports). Item Pile actors are skipped for the actor-link flag.
 */
export function onPreCreateActor (document, data, options) {
  // Assign an appropriate DCC actor image if not set
  if (game.user.isGM && !data.img) {
    const img = EntityImages.imageForActor(document.type)
    if (img) {
      document.updateSource({ img })
    }
  }

  // Set Player and Party actor prototype tokens to Link Actor Data by default
  // Only for brand-new actors (not duplicates or imports). A Party token must
  // be linked for Actor#rollInitiative to roll for it (#789).
  if (!options.keepId && ['Player', 'Party'].includes(document.type) && !document.name.includes('Item Pile')) {
    document.updateSource({ 'prototypeToken.actorLink': true })
  }
  // The creation payload, unlike document._source, does not contain schema
  // defaults. Imported/duplicated actors carry their own prototype settings.
  if (!options.keepId && document.type === 'Party') {
    const defaults = {}
    if (!Object.hasOwn(data, 'prototypeToken.bar1.attribute') && !Object.hasOwn(data.prototypeToken?.bar1 ?? {}, 'attribute')) {
      defaults['prototypeToken.bar1.attribute'] = 'aggregate.hp'
    }
    if (!Object.hasOwn(data, 'prototypeToken.displayBars') && !Object.hasOwn(data.prototypeToken ?? {}, 'displayBars')) {
      defaults['prototypeToken.displayBars'] = CONST.TOKEN_DISPLAY_MODES.HOVER
    }
    if (Object.keys(defaults).length) document.updateSource(defaults)
  }
}

/**
 * Set the DCC default image on newly-created items (GM-only, only when
 * no image is provided in the creation payload).
 */
export function onPreCreateItem (document, data, options) {
  if (!game.user.isGM || data.img) { return }

  // Assign an appropriate DCC item image
  const img = EntityImages.imageForItem(document.type)
  if (img) {
    document.updateSource({ img })
  }
}

/**
 * Dice-chain bump for a Custom change written as a step count and a "d"
 * ("+1d", "-2d"): the older way to author one, from before the Dice Chain
 * change type. Reached through the `applyActiveEffect` hook, which fires only
 * for Custom changes, so it never runs for a change the actor has already
 * bumped itself (#987).
 *
 * The whole value has to be the step count. Matching a die anywhere in the
 * value also caught formula fragments that modules pass through Custom changes
 * ("+1d3"), and bumped the die in whatever the target already held.
 */
export function onApplyActiveEffect (actor, change) {
  const { key, value } = change
  let update = null
  // We're only interested in strings (dice expressions)
  const current = foundry.utils.getProperty(actor, key) ?? null
  if (typeof current === 'string' && typeof value === 'string') {
    const match = value.trim().match(/^([+-]?\d+)d$/i)
    if (match) {
      update = game.dcc.DiceChain.bumpDie(current, parseInt(match[1]))
      foundry.utils.setProperty(actor, key, update)
    }
  }
  return update
}

/**
 * Sync prototype-token texture with the actor image when the actor image
 * changes — only for clients that initiated the change and only when the
 * current token texture is empty or one of the known default images.
 */
export async function onPreUpdateActor (actor, changes, options, userId) {
  // Only process if this client initiated the change
  if (userId !== game.user.id) return

  // Check if the actor image is being changed
  if (!changes.img) return

  // Get the current prototype token texture
  const currentTokenImg = actor.prototypeToken?.texture?.src || ''

  // Define default images that should be replaced
  const defaultImages = [
    'icons/svg/mystery-man.svg',
    EntityImages.imageForActor(actor.type),
    EntityImages.imageForActor('default')
  ]

  // Only update token if it's using a default image or is empty
  if (!currentTokenImg || defaultImages.includes(currentTokenImg)) {
    // Update the prototype token image to match the new actor image
    changes['prototypeToken.texture.src'] = changes.img
  }
}

/**
 * Round-advance Active Effect expiry. GM-only. Walks every actor with
 * effects, removes effects whose duration has elapsed (round-based via
 * startRound + rounds; time-based via Foundry's `effect.isExpired`), and
 * surfaces a notification with the expired effect names.
 */
/**
 * `updateCombat` runs two independent concerns: the sheet-chip refresh on
 * round/active changes (all clients — the chips mirror the tracker pips,
 * issue #834 §2) and the GM-only Active Effect expiry below.
 */
export async function onUpdateCombatComposed (combat, changed, options, userId) {
  onCombatLifecycleForActionDice(combat, changed)
  // Death clock ticks before the generic effect expiry so a dying PC's
  // round advance resolves (dead status + announcement) in one pass.
  await onUpdateCombatForDeathClock(combat, changed)
  await onUpdateCombatForCharge(combat, changed, options)
  await onUpdateCombatForBurning(combat, changed, options)
  return onUpdateCombat(combat, changed, options, userId)
}

/** `deleteCombat` refreshes the action-dice pips and ends any charge (#973). */
export async function onDeleteCombatComposed (combat) {
  onDeleteCombatForActionDice(combat)
  return onDeleteCombatForCharge(combat)
}

/**
 * `updateActor` runs four independent HP concerns: the NPC auto-dead
 * status (auto-dead-status.mjs), the Player death clock (death-clock.mjs,
 * issue #843), the NPC half-HP morale prompt (morale.mjs, issue #972) and the
 * spooked-mount prompt (mounted.mjs, issue #973).
 */
export async function onUpdateActorComposed (actor, changes, options, userId) {
  await onUpdateActorForDeath(actor, changes, options, userId)
  await onUpdateActorForMorale(actor, changes, options)
  await onUpdateActorForMount(actor, changes, options)
  return onUpdateActorForDeathClock(actor, changes)
}

/**
 * `renderCombatTracker` decorates combatant rows with the action-dice pips
 * and the death-clock countdown badges.
 */
export function onRenderCombatTrackerComposed (app, html) {
  onRenderCombatTrackerForActionDice(app, html)
  onRenderCombatTrackerForDeathClock(app, html)
}

/**
 * `renderChatMessageHTML` runs the roll-card pipeline (which bails early on
 * non-roll messages) and the button wiring on plain announcement cards: the
 * death-clock Roll the Body buttons, the half-HP Roll morale button, the
 * stay-mounted check, the Lay on Hands heal offer, the Turn Unholy rolls, and
 * the natural-1 spell fumble rolls. Conditional
 * Active Effect notes, and the withdrawal, falling and burning buttons (#973),
 * go last, under whatever content the card ended up with. The totals on an
 * opposed roll request (#1170) go on a card that is not a roll itself.
 */
export async function onRenderChatMessageHTMLComposed (message, html, data) {
  onRenderChatMessageHTMLForDeathClock(message, html)
  onRenderChatMessageHTMLForMorale(message, html)
  onRenderChatMessageHTMLForMount(message, html)
  onRenderChatMessageHTMLForLayOnHands(message, html)
  onRenderChatMessageHTMLForTurnUnholy(message, html)
  onRenderChatMessageHTMLForSpellFumble(message, html)
  await onRenderChatMessageHTML(message, html, data)
  renderRollNotes(message, html)
  renderManeuverNotes(message, html)
  onRenderChatMessageHTMLForWithdrawal(message, html)
  onRenderChatMessageHTMLForHazards(message, html)
  renderOpposedCheck(message, html)
}

export async function onUpdateCombat (combat, changed, options, userId) {
  // Only process on the GM's client to avoid duplicates
  if (!game.user.isGM) return

  // Only process when round changes
  if (!('round' in changed)) return

  console.log(`DCC | Combat advanced to round ${combat.round}, checking for expired Active Effects...`)

  // Check all actors for expired effects
  for (const actor of game.actors) {
    if (actor.effects.size === 0) continue

    const expiredEffects = []

    for (const effect of actor.effects) {
      // Skip effects with no duration
      if (!effect.duration) continue

      // For round-based effects
      if (effect.duration.rounds && effect.duration.startRound !== undefined) {
        const startRound = effect.duration.startRound
        const durationRounds = effect.duration.rounds
        const endRound = startRound + durationRounds

        console.log(`DCC | Effect "${effect.name}": start=${startRound}, duration=${durationRounds}, end=${endRound}, current=${combat.round}`)

        if (combat.round >= endRound) {
          expiredEffects.push(effect.id)
          console.log(`DCC | Effect "${effect.name}" on ${actor.name} has expired (round ${combat.round} >= ${endRound})`)
        }
      } else if (effect.duration.seconds && effect.isExpired) {
        // For time-based effects, use Foundry's built-in expiration check
        expiredEffects.push(effect.id)
        console.log(`DCC | Time-based effect "${effect.name}" on ${actor.name} has expired`)
      }
    }

    // Remove expired effects
    if (expiredEffects.length > 0) {
      // Get effect names before deletion
      const effectNames = expiredEffects.map(id => {
        const effect = actor.effects.get(id)
        return effect?.name || 'Unknown'
      }).join(', ')

      await actor.deleteEmbeddedDocuments('ActiveEffect', expiredEffects)

      // Notify about expired effects
      ui.notifications.info(game.i18n.format('DCC.EffectsExpired', {
        actor: actor.name,
        effects: effectNames
      }))
    }
  }
}

/**
 * One-shot Item Piles module integration — delegates to `setupItemPilesForDCC`.
 */
export function onItemPilesReady () {
  return setupItemPilesForDCC()
}

/**
 * Custom ProseMirror menu dropdown for the sidebar style — appends a
 * `dcc-custom` entry to the `format` group with a `sidebar` toggle that
 * adds/removes the `sidebar` class on the current paragraph node.
 */
export function onGetProseMirrorMenuDropDowns (menu, items) {
  if ('format' in items) {
    items.format.entries.push({
      action: 'dcc-custom',
      title: 'DCC.CustomStyles',
      active: (state) => {
        const { $from } = state.selection
        const preserveAttrs = $from.parent.attrs._preserve || {}
        return preserveAttrs.class?.includes('sidebar') || false
      },
      children: [
        {
          action: 'sidebar',
          title: 'DCC.SidebarText',
          node: menu.schema.nodes.paragraph,
          active: (state) => {
            const { $from } = state.selection
            const preserveAttrs = $from.parent.attrs._preserve || {}
            return preserveAttrs.class?.includes('sidebar') || false
          },
          cmd: () => {
            const { state, dispatch } = menu.view
            const { $from } = state.selection
            const currentNode = $from.parent
            const preserveAttrs = currentNode.attrs._preserve || {}
            const hasSidebarClass = preserveAttrs.class?.includes('sidebar')

            let newClass
            if (hasSidebarClass) {
              // Remove sidebar class
              newClass = preserveAttrs.class.split(' ').filter(c => c !== 'sidebar').join(' ') || null
            } else {
              // Add sidebar class
              newClass = preserveAttrs.class ? `${preserveAttrs.class} sidebar` : 'sidebar'
            }

            const newPreserve = { ...preserveAttrs }
            if (newClass) newPreserve.class = newClass
            else delete newPreserve.class

            return foundry.prosemirror.commands.setBlockType(menu.schema.nodes.paragraph, {
              ...currentNode.attrs,
              _preserve: newPreserve
            })(state, dispatch)
          }
        }
      ]
    })
  }
}

export const CHAT_AND_HOOK_WIRING_HOOKS = Object.freeze({
  'dcc.modifyAttackRollTerms': { handler: onModifyAttackRollTerms, once: false },
  hotbarDrop: { handler: onHotbarDrop, once: false },
  renderChatMessageHTML: { handler: onRenderChatMessageHTMLComposed, once: false },
  preCreateChatMessage: { handler: onPreCreateChatMessageForRollNotes, once: false },
  createChatMessage: { handler: onCreateChatMessage, once: false },
  updateChatMessage: { handler: onUpdateChatMessage, once: false },
  deleteChatMessage: { handler: onDeleteChatMessage, once: false },
  getChatMessageContextOptions: { handler: onGetChatMessageContextOptions, once: false },
  getCompendiumContextOptions: { handler: onGetCompendiumContextOptions, once: false },
  getUserContextOptions: { handler: onGetUserContextOptions, once: false },
  renderActorDirectory: { handler: onRenderActorDirectory, once: false },
  renderActiveEffectConfig: { handler: onRenderActiveEffectConfig, once: false },
  preCreateActor: { handler: onPreCreateActor, once: false },
  preCreateItem: { handler: onPreCreateItem, once: false },
  applyActiveEffect: { handler: onApplyActiveEffect, once: false },
  preUpdateActor: { handler: onPreUpdateActor, once: false },
  updateActor: { handler: onUpdateActorComposed, once: false },
  updateCombat: { handler: onUpdateCombatComposed, once: false },
  deleteCombat: { handler: onDeleteCombatComposed, once: false },
  updateCombatant: { handler: onUpdateCombatantForActionDice, once: false },
  createCombatant: { handler: onCombatantLifecycleForActionDice, once: false },
  deleteCombatant: { handler: onCombatantLifecycleForActionDice, once: false },
  combatTurn: { handler: onCombatTurnForActionDice, once: false },
  combatRound: { handler: onCombatRoundForActionDice, once: false },
  renderCombatTracker: { handler: onRenderCombatTrackerComposed, once: false },
  getCombatTrackerContextOptions: { handler: onGetCombatTrackerContextOptions, once: false },
  getCombatContextOptions: { handler: onGetCombatContextOptions, once: false },
  'item-piles-ready': { handler: onItemPilesReady, once: true },
  getProseMirrorMenuDropDowns: { handler: onGetProseMirrorMenuDropDowns, once: false }
})

export function registerChatAndHookWiring () {
  for (const [hookName, { handler, once }] of Object.entries(CHAT_AND_HOOK_WIRING_HOOKS)) {
    if (once) Hooks.once(hookName, handler)
    else Hooks.on(hookName, handler)
  }

  // Registered outside the dispatch table because `preUpdateActor` already
  // carries the prototype-token-sync handler there (one handler per hook
  // name in the table). Fallback logger for the Ability Score Log: records
  // direct ability value edits (macros, modules, GM bar edits) as 'manual'
  // entries unless the update carries the dcc.abilityLogged flag.
  Hooks.on('preUpdateActor', abilityLogPreUpdateActor)
  // Same reason: records an NPC's pre-update HP for the half-HP morale
  // prompt (morale.mjs, #972).
  Hooks.on('preUpdateActor', onPreUpdateActorForMorale)
}
