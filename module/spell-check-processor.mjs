/* global ChatMessage, foundry, game, Hooks, Roll */

/**
 * `processSpellCheck` extracted from `module/dcc.js`.
 *
 * Stable extension surface — `game.dcc.processSpellCheck` is published
 * via the init hook in `module/init-hook.mjs`. See `docs/dev/EXTENSION_API.md`'s
 * Stable surface table (permanent stable API, no deprecation path).
 *
 * #923 took the core spell-check path off it: `DCCItem.rollSpellCheck` is now a
 * forwarder onto `DCCActor.rollSpellCheck`, whose adapter terminals render the
 * results table themselves. Nothing in this system calls it any more — the
 * skill-table spell-check branch in `actor/rolls-skill-mixin.mjs` goes through
 * `_skillTableViaAdapter` and only mirrors the rules below in comments. It stays
 * for the sibling content modules that still call it directly (XCC's class
 * sheets, `xcc-actor-sheet.js`), so treat every rule here as live behavior for
 * them even though core no longer exercises it.
 *
 * Originally a pure (byte-identical) extraction of the inline definition;
 * since extended with the explicit `castingMode` override (issue #375).
 * Continues to read `game.dcc.SpellResult` /
 * `game.dcc.FleetingLuck` rather than importing those modules directly,
 * mirroring how `module/actor.js`'s spell-check paths already invoke
 * them; keeps the init-time `game.dcc` registration order unchanged.
 * (`actionDiceLineHtml` and the lib's `rollTriggersDisapproval` are the
 * direct imports — pure functions with no init-time side effects, so they
 * carry no ordering risk.)
 */

import { actionDiceLineHtml } from './adapter/chat-renderer.mjs'
import { isPatronSpellItem, loadPatronTaintTable } from './adapter/spell-input.mjs'
import { applyPatronTaintAcquisition, rollPatronTaintChanceCheck, rollTriggersDisapproval } from './vendor/dcc-core-lib/index.js'
import { spellCheckSucceeded } from './spell-check-success.mjs'
import { buildSpellFumbleFlag } from './spell-fumble.mjs'
import { getClassTrait } from './extension-api.mjs'
import { disapprovalIncreasesOnFailure } from './adapter/disapproval-traits.mjs'

/**
 * Roll a patron-based cast's patron taint check and persist the new chance
 *
 * The rules are the lib's: `rollPatronTaintChanceCheck` for the d100 against
 * the current chance, then `applyPatronTaintAcquisition` for the patron's
 * taint table on acquisition. The chance bookkeeping - reset to 1% on
 * acquisition, otherwise up by 1% - lives in the lib's private
 * `handlePatronTaintTriggers` (`spells/spell-check.js`), so it is mirrored
 * here. The dice are Foundry rolls, so dice-term patches and roll hooks apply.
 * @param {Actor} actor     The caster
 * @param {string} patron   The caster's patron
 * @returns {Object}        {roll, tainted, oldChance, newChance, description, manifestation}
 */
async function rollPatronTaintCheck (actor, patron) {
  const oldChance = Math.max(1, parseInt(actor.system.class?.patronTaintChance) || 1)
  const d100 = new Roll('1d100')
  await d100.evaluate()
  const check = rollPatronTaintChanceCheck(oldChance, { roller: () => d100.total })

  let manifestation = ''
  if (check.acquired) {
    const table = await loadPatronTaintTable(actor)
    const d6 = table ? new Roll('1d6') : null
    await d6?.evaluate()
    const taint = applyPatronTaintAcquisition(patron, table ?? undefined, { roller: () => d6?.total }, undefined, {})
    manifestation = taint?.description || ''
  }

  const newChance = check.acquired ? 1 : oldChance + 1
  await actor.update({ 'system.class.patronTaintChance': `${newChance}%` })

  return {
    roll: check.roll,
    tainted: check.acquired,
    oldChance,
    newChance,
    manifestation,
    description: check.acquired
      ? `<strong>${game.i18n.localize('DCC.PatronTaintChance')}!</strong>${manifestation ? ` ${manifestation}` : ''}`
      : game.i18n.localize('DCC.NoPatronTaint')
  }
}

/**
 * Render the patron taint block for a card that has no spell results table
 *
 * Mirrors the block in `chat-card-spell-result.html`, so an acquisition (which
 * resets the chance) is never silent.
 * @param {Object} patronTaint  Result of rollPatronTaintCheck
 * @returns {string}            HTML
 */
function patronTaintHtml (patronTaint) {
  const chanceKey = patronTaint.tainted ? 'DCC.PatronTaintChanceReset' : 'DCC.PatronTaintChanceIncreased'
  return `<div class="mb-8"><strong>${game.i18n.localize('DCC.PatronTaint')}:</strong> ${patronTaint.description}` +
    ` (${game.i18n.localize('DCC.Roll')}: ${patronTaint.roll})<br/>` +
    `${game.i18n.format(chanceKey, { chance: `${patronTaint.newChance}%` })}</div>`
}

/**
 * Handle the results of a spell check cast through any mechanism.
 * Apply a roll to a table and apply spell check logic for crits and fumbles.
 * @param {Actor} actor        The actor rolling the check
 * @param {Object} spellData    Information about the spell being cast
 * @returns {Object}            Table result object
 */
export async function processSpellCheck (actor, spellData) {
  // Unpack spellData
  // - rollTable (optional): the roll table for the spell's results
  // - roll: the roll object to evaluate for the spell
  // - item (optional): the item representing the spell or spell-like skill
  // - flavor: flavor text for the spell if no table is available to provide it
  // - castingMode (optional): explicit casting mode ('generic', 'wizard', or
  //   'cleric') for the failure automation below. Takes precedence over the
  //   item's configured casting mode and the sheet-class default, so custom
  //   skills with spell-like features can opt into wizard spell loss or
  //   cleric disapproval handling (issue #375).
  const rollTable = spellData.rollTable
  const roll = spellData.roll
  const item = spellData.item
  const flavor = spellData.flavor
  const forceCrit = spellData.forceCrit || false
  const forceFumble = spellData.forceFumble || false
  // Opt-out flag: a caller can set `suppressPatronTaint: true` on the
  // spell-check call to skip DCC's built-in d100 patron-taint roll for this
  // cast — e.g. a variant module that implements its own patron mechanic and
  // reacts via the `dcc.afterSpellCheckResult` hook below. Defaults false, so
  // existing callers are unaffected.
  const suppressPatronTaint = spellData.suppressPatronTaint || false
  // Multiple-action-dice "Action N of M" line (#834), supplied by
  // `DCCItem.rollSpellCheck`. Optional and empty on the off-path, so callers
  // that never set it — including sibling content modules calling this stable
  // API — render byte-identically to before.
  const actionDiceChatLine = spellData.actionDiceChatLine || ''

  let crit = false
  let fumble = false
  let result = null

  // Make sure we evaluate the roll
  if (!roll._evaluated) {
    await roll.evaluate()
  }

  let naturalRoll = roll.dice[0].total

  // Force a critical for testing (shift-click). Lands on the die's own max face
  // rather than a literal 20, so it still registers as a crit when the action
  // die is smaller than a d20 (see the faces-aware detection below) — and never
  // writes a result the die cannot roll.
  if (forceCrit && naturalRoll !== 1) {
    const originalDieRoll = naturalRoll
    const critFace = roll.dice[0].faces || 20
    naturalRoll = critFace
    roll.terms[0].results[0].result = critFace
    roll.terms[0]._total = critFace
    roll._total += (critFace - originalDieRoll)
  }

  // Force a fumble for testing (ctrl+shift-click). Unconditional (a forced
  // fumble always lands on a natural 1) so it's deterministic; the `!== 1`
  // guard just avoids a redundant no-op mutation.
  if (forceFumble && naturalRoll !== 1) {
    const originalDieRoll = naturalRoll
    naturalRoll = 1
    roll.terms[0].results[0].result = 1
    roll.terms[0]._total = 1
    roll._total += (1 - originalDieRoll)
  }

  // Patron taint (#981): the same lib rule the adapter cast path runs. A
  // player character with a patron casting a patron spell rolls the creeping
  // chance; on acquisition the chance resets to 1% and the patron's taint
  // table is rolled, otherwise it goes up by 1%. NPCs don't track taint.
  let patronTaint = null
  if (item && actor && actor.type !== 'NPC') {
    const patron = actor.system.class?.patron
    if (!suppressPatronTaint && patron && isPatronSpellItem(item)) {
      // A taint failure (a malformed taint table, a rejected update) must not
      // take the spell result down with it
      try {
        patronTaint = await rollPatronTaintCheck(actor, patron)
      } catch (error) {
        console.error('DCC | Patron taint check failed', error)
      }
    }
  }

  // Determine casting mode early — the disapproval auto-failure below and
  // the failure automation both key off it. An explicit override from the
  // caller wins, then the item's configuration, defaulting to wizard; cleric
  // sheets fall back to cleric for item-less checks (issue #375).
  // Optional-chained: this is a stable extension API and runs before the
  // try/catch — a sibling module's item-like object without `system.config`
  // must not throw out of the call.
  let castingMode = spellData.castingMode || (item ? item.system?.config?.castingMode : 'wizard')
  if (!spellData.castingMode && !item && getClassTrait(actor, 'idolMagic') === true) {
    castingMode = 'cleric'
  }

  try {
    // Detect fumbles and crits before applying to table.
    //
    // The crit threshold follows the die actually rolled rather than a
    // hardcoded 20. The multiple-action-dice override can hand this path a
    // smaller action die (a wizard's spells-only d14), and a custom action die
    // can be any size — on either, a natural 20 is unrollable, so a hardcoded
    // 20 made a crit impossible while the natural-1 fumble got *more* likely.
    // This matches the lib's own spell-check rule
    // (`natural === getDieFaces(die)` in vendor/dcc-core-lib/spells/cast.js),
    // which the adapter-routed actor path already uses, and the crit/fumble
    // realignment docs/dev/MULTIPLE_ACTION_DICE_DESIGN.md requires of an
    // override die. Unchanged for every d20 caller.
    if (roll.dice.length > 0) {
      const dieFaces = roll.dice[0].faces || 20
      if (naturalRoll === 1) {
        fumble = true
      } else if (naturalRoll === dieFaces) {
        if (actor.type === 'Player') {
          crit = true
        }
      }
    }

    // DCC RAW (core rulebook p. 30, cleric magic): "any natural roll within
    // that range automatically fails ... even though a roll of 13 would
    // normally mean success". So a cleric whose natural roll lands inside the
    // disapproval range fails outright — the card must show the failure row,
    // not the success row the total would otherwise buy (#874). The chat
    // highlight already paints the total red for these rolls (the die's
    // `lowerThreshold` is the disapproval range); this makes the card body
    // agree with it. Natural 1 stays a fumble; a would-be crit inside the
    // range is still an automatic failure.
    const disapprovalRange = parseInt(actor.system.class?.disapproval, 10) || 1
    const disapprovalFailure = castingMode === 'cleric' && !fumble && rollTriggersDisapproval(naturalRoll, disapprovalRange)
    if (disapprovalFailure) {
      crit = false
    }

    // Apply the roll to the table if present
    if (rollTable) {
      result = rollTable.getResultsForRoll(roll.total)

      if (fumble || disapprovalFailure) {
        result = rollTable.getResultsForRoll(1)
      } else if (crit) {
        const levelValue = parseInt(actor.system.details.level.value)
        const critRoll = roll.total + levelValue
        result = rollTable.getResultsForRoll(critRoll)
        roll.terms.push(new foundry.dice.terms.OperatorTerm({ operator: '+' }))
        roll.terms.push(new foundry.dice.terms.NumericTerm({ number: levelValue }))
        roll._formula += ` + ${levelValue}`
        roll._total += levelValue
      }

      const spellResultOptions = { crit, fumble, disapprovalFailure, item, patronTaint, actionDiceChatLine }
      const messageData = {}
      // Wizard / elf natural 1: offer the misfire, corruption and patron
      // taint rolls the drawn row can call for (#965).
      const spellFumble = await buildSpellFumbleFlag(actor, item, { fumble, usesCorruption: castingMode === 'wizard', tableResult: result })
      if (spellFumble) {
        messageData.flags = { 'dcc.spellFumble': spellFumble }
      }
      if (flavor) {
        messageData.flavor = flavor
      }
      if (!item && actor) {
        messageData.speaker = ChatMessage.getSpeaker({ actor })
      }
      if (Object.keys(messageData).length) {
        spellResultOptions.messageData = messageData
      }
      await game.dcc.SpellResult.addChatMessage(roll, rollTable, result, spellResultOptions)
      // Otherwise just roll the dice
    } else {
      if (!roll._evaluated) {
        await roll.evaluate()
      }

      // Build the spell result indicator for pass/fail display
      // The fumble / disapproval branches below take precedence, so only the
      // threshold matters here.
      const noTableSuccess = spellCheckSucceeded({ total: roll.total, level: item?.system?.level })
      let spellResultHtml = ''
      if (fumble) {
        spellResultHtml = `<p class="emote-alert fumble">${game.i18n.localize('DCC.SpellCheckFumbleNoTable')}</p>`
      } else if (disapprovalFailure) {
        spellResultHtml = `<p class="emote-alert fumble">${game.i18n.localize('DCC.SpellCheckDisapprovalFailure')}</p>`
      } else if (crit) {
        spellResultHtml = `<p class="emote-alert critical">${game.i18n.localize('DCC.SpellCheckCritNoTable')}</p>`
      } else if (noTableSuccess) {
        spellResultHtml = `<p class="emote-alert critical">${game.i18n.localize('DCC.SpellCheckSuccessNoTable')}</p>`
      } else {
        spellResultHtml = `<p class="emote-alert fumble">${game.i18n.localize('DCC.SpellCheckFailureNoTable')}</p>`
      }

      // Generate flags for the roll
      const flags = {
        'dcc.RollType': 'SpellCheck',
        'dcc.isSpellCheck': true,
        'dcc.isSkillCheck': true,
        'dcc.ItemId': item?.id,
        'dcc.spellResult': spellResultHtml
      }
      game.dcc.FleetingLuck.updateFlags(flags, roll)

      // Display the roll. When a multiple-action-dice line is present it has to
      // ride under the rolled formula, which means rendering the body by hand
      // (mirrors `renderSkillCheck` in `adapter/chat-renderer.mjs`); with no
      // line `content` stays unset and `toMessage` builds its default body.
      const toMessageData = {
        speaker: ChatMessage.getSpeaker({ actor }),
        flavor,
        flags,
        system: { spellId: item?.id }
      }
      if (actionDiceChatLine || patronTaint) {
        toMessageData.content = `${await roll.render()}${actionDiceChatLine ? actionDiceLineHtml(actionDiceChatLine) : ''}${patronTaint ? patronTaintHtml(patronTaint) : ''}`
      }
      await roll.toMessage(toMessageData)
    }

    // Threshold 10 + spell level × 2; a fumble or a natural inside the
    // disapproval range fails regardless of the total (see `spellCheckSucceeded`).
    let success = spellCheckSucceeded({ total: roll.total, level: item?.system?.level, fumble, disapprovalFailure })

    // Handle spell failure based on casting mode
    if (castingMode === 'wizard') {
      // Check if automation is enabled for Wizard spells
      const automate = game.settings.get('dcc', 'automateWizardSpellLoss')

      // Check for failed casting
      if (automate && !success) {
        // Lose the spell
        await actor.loseSpell(item)
      }
    } else if (castingMode === 'cleric') {
      // Check if automation is enabled for Cleric spells
      const automate = game.settings.get('dcc', 'automateClericDisapproval')

      // Check if our natural roll was inside the disapproval range
      if (automate && rollTriggersDisapproval(naturalRoll, disapprovalRange)) {
        // Trigger disapproval
        await actor.rollDisapproval(naturalRoll, { disapprovalRange })

        // This is an automatic failure!
        success = false
      }

      // Check for a failure to cast
      if (automate && !success && disapprovalIncreasesOnFailure(actor)) {
        // Add a point of disapproval
        await actor.applyDisapproval()
      }
    }

    // Store the roll result in the item for display on the spells tab.
    // Spell-like skill items update their own lastResult in the skill-roll
    // path, so skip them here to avoid a redundant update (issue #375)
    if (item?.id && item.type !== 'skill') {
      await item.update({ 'system.lastResult': roll.total })
    }

    // Post-result extension point. Fires once per spell check after the
    // result is computed and rendered, so modules can react to the outcome
    // (e.g. a variant rolling its own patron-taint table on a natural 1).
    // Informational — listeners observe the result, they do not alter the
    // already-rendered chat message. Mirrors `dcc.modifyAttackRollTerms`'s
    // role for attacks, on the post-roll side for spell checks.
    Hooks.callAll('dcc.afterSpellCheckResult', actor, {
      roll,
      item,
      naturalRoll,
      total: roll.total,
      result,
      crit,
      fumble,
      disapprovalFailure,
      success,
      castingMode,
      patronTaint,
      suppressPatronTaint,
      spellburn: spellData.spellburn || 0
    })
  } catch (ex) {
    console.error(ex)
  }
}
