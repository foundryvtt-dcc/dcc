/* global ChatMessage, Roll, foundry, game */

/**
 * Renders dcc-core-lib result objects into Foundry ChatMessages.
 *
 * The lib produces pure data (`SkillCheckResult` — see
 * dcc-core-lib/types/skills.d.ts). Foundry's chat pipeline wants a
 * `Roll` object + flags + flavor. This module bridges the two,
 * preserving the flag contract that downstream modules
 * (dcc-qol, token-action-hud-dcc) parse.
 *
 * Covers Phase 1-2 flows: ability check, save, skill, spell check,
 * disapproval roll, mercurial effect. Initiative has no renderer
 * here — Foundry's `Combat#rollInitiative` posts the init chat with
 * the `flags.core.initiativeRoll` the `emoteInitiativeRoll` handler
 * gates on; bypassing that would break the emote integration (see
 * `_getInitiativeRollViaAdapter`'s Path-A rationale in `actor.js`).
 */

import { formatMercurialDescriptionHTML } from '../utilities.js'
import { applyOpposedCheckFlag } from '../opposed-check.mjs'
import { buildSpellFumbleFlag } from '../spell-fumble.mjs'

/**
 * Build the shared `dcc.libResult` flag payload from a lib result.
 *
 * The ability / save / skill / spell renderers all persist the lib's
 * core roll outcome (`die`, `natural`, `total`, `formula`, `critical`,
 * `fumble`, `modifiers`) onto the ChatMessage as `flags.dcc.libResult`
 * for downstream consumers (dcc-qol, token-action-hud-dcc). Those four
 * payloads were byte-identical apart from the result-id field
 * (`skillId` for checks vs `spellId` for spell checks) and the three
 * spell-only extras (`tier`, `spellLost`, `corruptionTriggered`). This
 * helper owns the shared core; callers pass their type-specific fields
 * via `extras`.
 *
 * Key order in the returned object differs from the pre-extraction
 * literals (the core fields now precede the spread `extras`), but the
 * flag is consumed by key name — not position — so the on-message
 * contract is unchanged.
 *
 * @param {Object} result - The lib's SkillCheckResult / SpellCheckResult.
 * @param {Object} [extras] - Type-specific fields merged onto the core
 *   payload, e.g. `{ skillId }` for checks or `{ spellId, tier,
 *   spellLost, corruptionTriggered }` for spell checks.
 * @returns {Object} The `dcc.libResult` flag payload.
 */
export function buildLibResultFlag (result, extras = {}) {
  return {
    die: result.die,
    natural: result.natural,
    total: result.total,
    formula: result.formula,
    critical: result.critical,
    fumble: result.fumble,
    modifiers: result.modifiers,
    ...extras
  }
}

/**
 * Apply the FleetingLuck flag update in place, if the luck-tracking
 * class is available. The ability / save / skill / spell renderers all
 * carried this identical guarded block (Phase 7 session 10 extraction).
 * Guarded because test mocks may not expose `game.dcc.FleetingLuck`,
 * and a no-op when `foundryRoll` is absent — both conditions match the
 * pre-extraction inline behavior. Mutates `flags`.
 *
 * @param {Object} flags - The ChatMessage flags object to mutate.
 * @param {Roll} [foundryRoll] - The evaluated Foundry Roll; no-op when
 *   absent.
 */
/**
 * `Roll#toMessage` options for a renderer. A `messageMode` in the call
 * options (e.g. `'blind'` from the roll dialog's Judge-only checkbox,
 * #1141) overrides the core roll-mode setting; without one Foundry uses
 * the setting.
 * @param {Object} [options] - The roll's call options
 * @returns {{create: false, messageMode?: string}}
 */
function toMessageOptions (options = {}) {
  return options.messageMode ? { create: false, messageMode: options.messageMode } : { create: false }
}

export function applyFleetingLuck (flags, foundryRoll) {
  if (game.dcc?.FleetingLuck?.updateFlags && foundryRoll) {
    game.dcc.FleetingLuck.updateFlags(flags, foundryRoll)
  }
}

/**
 * Minimal HTML escape for values interpolated into the breakdown markup.
 * Origin labels and ids can originate from user-authored content (e.g.
 * an equipment item's name), so escape before injecting into chat HTML.
 */
function escapeHtml (value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * The multiple-action-dice "Action N of M" line as an HTML fragment, or `''`
 * when the line is empty (the off-path). The text is escaped — it is i18n-built
 * today, but escaping keeps this seam consistent with the Handlebars-escaped
 * attack-card templates and removes any injection surface if a die label ever
 * carries markup. Shared by every renderer so the four call sites stay in sync.
 */
export function actionDiceLineHtml (line) {
  return line ? `<div class="dcc-action-dice-line">${escapeHtml(line)}</div>` : ''
}

/**
 * The armor check penalty note as an HTML fragment, or `''` when there is
 * no note (#951). Plain text that names the penalty, e.g. "With check
 * penalty (-2): 11", rather than roll styling, since the alternative total
 * is not a roll. Shared by the renderers (card mode) and the emote
 * handlers in module/chat.js.
 *
 * @param {{penalty: number, total: number}|null|undefined} checkPenalty
 * @returns {string}
 */
export function checkPenaltyNoteHtml (checkPenalty) {
  if (!checkPenalty) return ''
  const penalty = signedNumber(checkPenalty.penalty)
  const total = Number(checkPenalty.total)
  if (penalty === null || !Number.isFinite(total)) return ''
  const text = game.i18n.format('DCC.CheckPenaltyNote', { penalty, total })
  return `<p class="dcc-check-penalty-note">${escapeHtml(text)}</p>`
}

/**
 * Format a number as a signed string for the breakdown (`+3`, `-1`,
 * `+0`). Returns `null` for a non-finite input so the caller can skip
 * the row rather than render `+NaN`.
 */
function signedNumber (value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return num >= 0 ? `+${num}` : `${num}`
}

/**
 * Resolve a human-readable label for a tagged-union modifier's origin.
 * Prefers the lib-supplied `origin.label`; the lib documents a
 * renderer-synthesized `category: id` fallback when `label` is absent
 * (see dcc-core-lib/types/dice.d.ts ModifierOrigin).
 */
function resolveOriginLabel (origin) {
  if (!origin) return null
  if (origin.label) return origin.label
  if (origin.category && origin.id) return `${origin.category}: ${origin.id}`
  return origin.id || origin.category || null
}

/**
 * Normalize one modifier — either a tagged-union `RollModifier`
 * (ability / save / skill results) or a flat `LegacyRollModifier`
 * (spell results) — into a `{ label, value }` display row, or `null`
 * if it should not appear in the breakdown.
 *
 * Tagged-union handling: `applied === false` rows are dropped (the
 * evaluator marks modifiers that did not contribute). Only the variants
 * that have a natural "term under the formula" reading are rendered —
 * `add` / `display` (signed numeric) and `add-dice` (a `+1d3`-style
 * dice term). `set-die` / `bump-die` / `multiply` / `threat-shift`
 * reshape the die or threat range rather than adding a flat term, so
 * the simple breakdown skips them. `display` modifiers are
 * informational (e.g. a 0-value armor check penalty) and always render.
 *
 * @param {Object} mod - A RollModifier or LegacyRollModifier.
 * @returns {{label: string, value: string}|null}
 */
function modifierToDisplayRow (mod) {
  if (!mod || typeof mod !== 'object') return null

  // Tagged-union RollModifier — discriminated by `kind`.
  if (typeof mod.kind === 'string') {
    if (mod.applied === false) return null
    const label = resolveOriginLabel(mod.origin)
    if (!label) return null
    switch (mod.kind) {
      case 'add':
      case 'display': {
        const value = signedNumber(mod.value)
        return value === null ? null : { label, value }
      }
      case 'add-dice':
        return mod.dice ? { label, value: /^[+-]/.test(mod.dice) ? mod.dice : `+${mod.dice}` } : null
      default:
        return null
    }
  }

  // LegacyRollModifier — flat `{ source, value, label? }`.
  const label = mod.label || mod.source
  if (!label) return null
  const value = signedNumber(mod.value)
  return value === null ? null : { label, value }
}

/**
 * Build the per-modifier breakdown HTML that lists each contributing
 * modifier as `<label> <signed value>` under the rolled formula. The
 * lib captures rich per-modifier metadata on every check / save / spell
 * result and the adapter persists it as `flags.dcc.libResult.modifiers`,
 * but nothing rendered it — Foundry's native term tooltip is also
 * unlabelled because the adapter builds the Roll from the lib's flat
 * formula string. This restores the labelled-term UX the legacy
 * `roll-modifier.js` path surfaced (PR #720 resilience item).
 *
 * Pure — the localized heading is passed in by the caller (the four
 * renderers already hold `game.i18n`), keeping this helper free of
 * Foundry globals and unit-testable in isolation, mirroring
 * `buildLibResultFlag`.
 *
 * @param {Array} modifiers - `result.modifiers`; a `RollModifier[]`
 *   (ability / save / skill) or `LegacyRollModifier[]` (spell).
 * @param {string} [heading] - Localized breakdown heading; omitted from
 *   the markup when falsy.
 * @returns {string} The breakdown `<div>` HTML, or `''` when there is
 *   nothing displayable.
 */
export function buildModifierBreakdownHtml (modifiers, heading = '') {
  if (!Array.isArray(modifiers) || modifiers.length === 0) return ''

  const rows = []
  for (const mod of modifiers) {
    const row = modifierToDisplayRow(mod)
    if (row) rows.push(row)
  }
  if (rows.length === 0) return ''

  const headingHtml = heading
    ? `<span class="dcc-modifier-breakdown-heading">${escapeHtml(heading)}</span>`
    : ''
  const items = rows
    .map(r =>
      `<li class="dcc-modifier-row"><span class="dcc-modifier-label">${escapeHtml(r.label)}</span><span class="dcc-modifier-value">${escapeHtml(r.value)}</span></li>`
    )
    .join('')

  return `<div class="dcc-modifier-breakdown">${headingHtml}<ul class="dcc-modifier-list">${items}</ul></div>`
}

/**
 * Build the DC success/failure flavor suffix shared by the saving-throw,
 * ability-check, and skill-check renderers (roll requests #855 pass a DC
 * through checks and skills; saves have rendered it since #794).
 *
 * `options.dc` opts in; `options.showDc` additionally shows the DC value
 * itself (a GM may want a hidden threshold). `options.secretDc` (#1169)
 * drops the suffix altogether: the verdict would give the DC away, so it
 * is shown to the Judge only, from the flag {@link applySecretDcFlag} sets.
 *
 * @param {number} total - The evaluated roll total to classify.
 * @param {Object} options - Roll options carrying `dc` / `showDc`.
 * @returns {string} e.g. ' (DC 10) — Success', ' — Failure', or '' when
 *   no valid DC was supplied.
 */
export function dcResultSuffix (total, options = {}) {
  if (options.dc === undefined || options.secretDc) return ''
  const dc = parseInt(options.dc)
  if (!Number.isFinite(dc)) return ''
  const resultLabel = total >= dc
    ? game.i18n.localize('DCC.SaveSuccess')
    : game.i18n.localize('DCC.SaveFailure')
  if (options.showDc) {
    return ` (${game.i18n.format('DCC.SaveDC', { dc })}) — ${resultLabel}`
  }
  return ` — ${resultLabel}`
}

/**
 * Record a secret DC (#1169) on a check's message flags. The card itself
 * shows neither the DC nor the verdict; the Judge's client reads this
 * flag at render and adds both (`addSecretDcVerdict` in module/chat.js).
 *
 * @param {Object} flags - The message flags being built (mutated).
 * @param {Object} options - Roll options carrying `dc` / `secretDc`.
 */
export function applySecretDcFlag (flags, options = {}) {
  if (!options.secretDc) return
  const dc = parseInt(options.dc)
  if (Number.isFinite(dc)) flags['dcc.secretDc'] = dc
}

/**
 * Render an ability-check result as a Foundry ChatMessage.
 *
 * @param {Object} params
 * @param {Object} params.actor - The DCCActor that rolled
 * @param {string} params.abilityId - e.g. 'str', 'agl'
 * @param {string} params.abilityLabel - Localized label e.g. 'Strength'
 * @param {Object} params.result - The lib's SkillCheckResult
 * @param {Roll} params.foundryRoll - The Foundry Roll instance that
 *   produced the dice. Attached to the ChatMessage for DSN / breakdown.
 * @param {{penalty: number, total: number}} [params.checkPenalty] - The
 *   armor check penalty note data (str/agl, #951). Stored on the
 *   `dcc.checkPenalty` flag and rendered as a "With check penalty (−X): Y"
 *   note (card body here, `emoteAbilityRoll` in emote mode). The penalty
 *   is informational — it is NOT in the roll.
 * @param {string} [params.actionDiceChatLine] - Multiple-action-dice
 *   "Action N of M" line (Phase 3). Empty on the off-path (setting off /
 *   not in combat), in which case the content is byte-identical to before;
 *   when present it rides under the rolled formula + breakdown.
 * @param {Object} [params.options] - Original call options. Supports
 *   `dc` / `showDc` for the DC success/failure suffix (roll requests
 *   #855), matching the saving-throw renderer, and `messageMode` to
 *   override the core roll-mode setting (#1141).
 * @returns {Promise<ChatMessage>} The created ChatMessage.
 */
export async function renderAbilityCheck ({
  actor,
  abilityId,
  abilityLabel,
  result,
  foundryRoll,
  checkPenalty = null,
  actionDiceChatLine = '',
  options = {}
}) {
  const flavor = `${abilityLabel} ${game.i18n.localize('DCC.Check')}` +
    dcResultSuffix(foundryRoll.total, options)

  // Lib structured result goes into flags (arbitrary JSON) rather than
  // system (which is schema-constrained and will drop unknown fields).
  const flags = {
    'dcc.RollType': 'AbilityCheck',
    'dcc.Ability': abilityId,
    'dcc.isAbilityCheck': true,
    'dcc.libResult': buildLibResultFlag(result, { skillId: result.skillId })
  }

  if (abilityId === 'str' || abilityId === 'agl') {
    flags.checkPenaltyCouldApply = true
  }
  if (checkPenalty) {
    flags['dcc.checkPenalty'] = checkPenalty
  }

  applySecretDcFlag(flags, options)
  applyOpposedCheckFlag(flags, options)
  applyFleetingLuck(flags, foundryRoll)

  const toMessageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
    flags,
    system: {
      // Messages before #951 carried the penalty alt-total as a bare
      // rolls[1]; it now rides on the `dcc.checkPenalty` flag instead.
      checkPenaltyRollIndex: null
    }
  }

  const breakdownHtml = buildModifierBreakdownHtml(
    result.modifiers,
    game.i18n.localize('DCC.ModifierBreakdown')
  )
  const actionDiceHtml = actionDiceLineHtml(actionDiceChatLine)
  const penaltyHtml = checkPenaltyNoteHtml(checkPenalty)
  // Manual render when a breakdown, the multiple-action-dice line, or the
  // check penalty note needs to ride under the rolled formula; off-path (none
  // present) leaves `content` unset so `toMessage` builds the default body
  // byte-identically.
  if (breakdownHtml || actionDiceHtml || penaltyHtml) {
    const rollHTML = await foundryRoll.render()
    toMessageData.content = `${rollHTML}${breakdownHtml}${actionDiceHtml}${penaltyHtml}`
  }

  const messageData = await foundryRoll.toMessage(toMessageData, toMessageOptions(options))

  return ChatMessage.create(messageData)
}

/**
 * Render a roll-under ability check (Luck checks) as a Foundry
 * ChatMessage.
 *
 * Roll-under is a naked d20 compared against the ability score — no
 * modifiers and no crit/fumble classification — so it does NOT carry
 * the `dcc.libResult` modifier breakdown the standard renderers emit,
 * and (matching the legacy path) it does NOT apply Fleeting Luck: a
 * natural 1 is a *success* under roll-under and a natural 20 a failure,
 * so the standard nat-20/nat-1 luck flags would be inverted. Instead it
 * tags the rolled die with `options.dcc.rollUnder` + thresholds so
 * `highlightCriticalSuccessFailure` (module/chat.js) swaps the
 * success/failure highlight classes (roll ≤ score = success).
 *
 * The flavor carries an explicit " — Success" / " — Failure" suffix from
 * the lib's `result.success` (roll ≤ score), matching the DC suffix
 * convention the ability/save/skill renderers use via `dcResultSuffix` —
 * roll-under has no DC (the target IS the Luck score), so the outcome is
 * always known and always shown.
 *
 * @param {Object} params
 * @param {Object} params.actor - The DCCActor that rolled.
 * @param {string} params.abilityId - The ability id (always 'lck' in
 *   practice — roll-under is Luck-only).
 * @param {string} params.abilityLabel - Localized label e.g. 'Luck'.
 * @param {Object} params.result - The lib's luck-check result
 *   (`{ roll, target, success, label }`). `target` is the score the
 *   lib classified against; the highlight thresholds derive from it so
 *   highlight and success stay consistent.
 * @param {Roll} params.foundryRoll - The evaluated Foundry Roll (1d20).
 * @param {string} [params.actionDiceChatLine] - Multiple-action-dice
 *   "Action N of M" line (Phase 3). Empty off-path ⇒ byte-identical content.
 * @returns {Promise<ChatMessage>} The created ChatMessage.
 */
export async function renderAbilityCheckRollUnder ({
  actor,
  abilityId,
  abilityLabel,
  result,
  foundryRoll,
  actionDiceChatLine = ''
}) {
  const resultLabel = game.i18n.localize(result.success ? 'DCC.SaveSuccess' : 'DCC.SaveFailure')
  const flavor = `${abilityLabel} ${game.i18n.localize('DCC.CheckRollUnder')} — ${resultLabel}`

  // Tag the rolled die so the chat highlight hook treats it as
  // roll-under: ≤ target highlights as success (critical class),
  // ≥ target+1 as failure (fumble class).
  const primaryTerm = foundryRoll.terms?.[0]
  if (primaryTerm) {
    primaryTerm.options = primaryTerm.options ?? {}
    primaryTerm.options.dcc = {
      rollUnder: true,
      lowerThreshold: result.target,
      upperThreshold: result.target + 1
    }
  }

  const flags = {
    'dcc.RollType': 'AbilityCheckRollUnder',
    'dcc.Ability': abilityId,
    'dcc.isAbilityCheck': true
  }

  const toMessageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
    flags,
    system: {
      checkPenaltyRollIndex: null
    }
  }

  // Multiple action dice (Phase 3): append the "Action N of M" line under the
  // rolled formula when present; off-path (empty) leaves content unset so
  // `toMessage` builds the default body byte-identically.
  if (actionDiceChatLine) {
    const rollHTML = await foundryRoll.render()
    toMessageData.content = `${rollHTML}${actionDiceLineHtml(actionDiceChatLine)}`
  }

  const messageData = await foundryRoll.toMessage(toMessageData, { create: false })

  return ChatMessage.create(messageData)
}

/**
 * Render a saving-throw result as a Foundry ChatMessage.
 *
 * @param {Object} params
 * @param {Object} params.actor - The DCCActor that rolled
 * @param {string} params.saveId - Foundry save id ('frt' / 'ref' / 'wil').
 *   Stored on the flag as-is so downstream consumers see the same
 *   shape the legacy path emitted.
 * @param {string} params.saveLabel - Localized label e.g. 'Fortitude'
 * @param {Object} params.result - The lib's SkillCheckResult
 * @param {Roll} params.foundryRoll - The Foundry Roll instance.
 * @param {{penalty: number, total: number}} [params.checkPenalty] - The
 *   armor check penalty note data (Reflex only, #951). Stored on the
 *   `dcc.checkPenalty` flag and rendered as a "With check penalty (−X): Y"
 *   note; informational, NOT in the roll.
 * @param {Object} [params.options] - Original call options. Supports
 *   `dc` / `showDc` for the DC suffix the legacy path rendered, and
 *   `messageMode` to override the core roll-mode setting (#1141).
 * @returns {Promise<ChatMessage>} The created ChatMessage.
 */
export async function renderSavingThrow ({
  actor,
  saveId,
  saveLabel,
  result,
  foundryRoll,
  checkPenalty = null,
  options = {}
}) {
  const flavor = `${saveLabel} ${game.i18n.localize('DCC.Save')}` +
    dcResultSuffix(foundryRoll.total, options)

  const flags = {
    'dcc.RollType': 'SavingThrow',
    'dcc.Save': saveId,
    'dcc.isSave': true,
    'dcc.libResult': buildLibResultFlag(result, { skillId: result.skillId })
  }
  if (checkPenalty) {
    flags['dcc.checkPenalty'] = checkPenalty
  }

  applySecretDcFlag(flags, options)
  applyOpposedCheckFlag(flags, options)
  applyFleetingLuck(flags, foundryRoll)

  const toMessageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
    flags
  }

  const breakdownHtml = buildModifierBreakdownHtml(
    result.modifiers,
    game.i18n.localize('DCC.ModifierBreakdown')
  )
  const penaltyHtml = checkPenaltyNoteHtml(checkPenalty)
  if (breakdownHtml || penaltyHtml) {
    const rollHTML = await foundryRoll.render()
    toMessageData.content = `${rollHTML}${breakdownHtml}${penaltyHtml}`
  }

  const messageData = await foundryRoll.toMessage(toMessageData, toMessageOptions(options))

  return ChatMessage.create(messageData)
}

/**
 * Localization keys for the lib's morale modifier sources. The lib labels
 * its `LegacyRollModifier` lines in English; anything unmapped keeps the
 * lib's label.
 */
const MORALE_MODIFIER_LABEL_KEYS = {
  will: 'DCC.MoraleWillSave',
  situational: 'DCC.MoraleSituational',
  employer: 'DCC.MoraleEmployerPersonality'
}

/**
 * Render a morale-check result (#972) as a Foundry ChatMessage.
 *
 * The flavor carries the DC and the outcome ("Stands firm" / "Flees"),
 * matching how saves show a DC verdict. Flags: `dcc.RollType:
 * 'MoraleCheck'`, `dcc.isMoraleCheck: true`, and `dcc.libResult` with the
 * lib's `MoraleCheckResult` fields.
 *
 * @param {Object} params
 * @param {Object} params.actor - The DCCActor that rolled.
 * @param {Object} params.result - The lib's MoraleCheckResult.
 * @param {Roll} params.foundryRoll - The evaluated Foundry Roll.
 * @param {string} [params.messageMode] - Chat message mode; defaults to the core setting.
 * @returns {Promise<ChatMessage>} The created ChatMessage.
 */
export async function renderMoraleCheck ({ actor, result, foundryRoll, messageMode }) {
  const outcomeLabel = game.i18n.localize(result.passed ? 'DCC.MoraleStandsFirm' : 'DCC.MoraleFlees')
  const flavor = `${game.i18n.localize('DCC.MoraleCheck')} (${game.i18n.format('DCC.SaveDC', { dc: result.dc })}) — ${outcomeLabel}`

  const modifiers = result.modifiers.map(mod => {
    const key = MORALE_MODIFIER_LABEL_KEYS[mod.source]
    return key ? { ...mod, label: game.i18n.localize(key) } : mod
  })

  const flags = {
    'dcc.RollType': 'MoraleCheck',
    'dcc.isMoraleCheck': true,
    'dcc.libResult': {
      natural: result.roll,
      total: result.total,
      dc: result.dc,
      passed: result.passed,
      outcome: result.outcome,
      trigger: result.trigger,
      modifiers
    }
  }

  const toMessageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
    flags
  }

  const breakdownHtml = buildModifierBreakdownHtml(
    modifiers,
    game.i18n.localize('DCC.ModifierBreakdown')
  )
  if (breakdownHtml) {
    const rollHTML = await foundryRoll.render()
    toMessageData.content = `${rollHTML}${breakdownHtml}`
  }

  const messageData = await foundryRoll.toMessage(toMessageData, messageMode ? { create: false, messageMode } : { create: false })

  return ChatMessage.create(messageData)
}

/**
 * Render a skill-check result as a Foundry ChatMessage.
 *
 * Preserves the legacy flag contract — `dcc.RollType: 'SkillCheck'`,
 * `dcc.ItemId` and `dcc.SkillId` set to the skill id (both emitted
 * regardless of whether the skill is a built-in slot or a skill
 * item, matching the pre-migration behavior), `dcc.isSkillCheck:
 * true` — plus a structured `dcc.libResult` payload. When the
 * skill is backed by an item with a description, the item body is
 * appended to the rendered roll content.
 *
 * @param {Object} params
 * @param {Object} params.actor - The DCCActor that rolled.
 * @param {string} params.skillId - The skill id (e.g. 'sneakSilently'
 *   or a skill item's name).
 * @param {string} params.skillLabel - Localized label for flavor.
 * @param {string} [params.abilityId] - Ability id if the skill rolls
 *   against one (e.g. 'int').
 * @param {string} params.abilityLabel - Parenthesized ability suffix
 *   for flavor (e.g. ' (Intelligence)' or '').
 * @param {Object} [params.skillItem] - Optional skill item document.
 *   When present and carrying a description, it is appended to the
 *   rendered chat content.
 * @param {Object} params.result - The lib's SkillCheckResult.
 * @param {Roll} params.foundryRoll - The evaluated Foundry Roll.
 * @param {string} [params.actionDiceChatLine] - Multiple-action-dice
 *   "Action N of M" line (Phase 3). Empty on the off-path (setting off /
 *   not in combat), in which case the content is byte-identical to before;
 *   when present it rides under the rolled formula + breakdown.
 * @param {Object} [params.options] - Original call options. Supports
 *   `dc` / `showDc` for the DC success/failure suffix (roll requests
 *   #855), matching the saving-throw renderer, and `messageMode` to
 *   override the core roll-mode setting (#1141).
 * @returns {Promise<ChatMessage>} The created ChatMessage.
 */
export async function renderSkillCheck ({
  actor,
  skillId,
  skillLabel,
  abilityId,
  abilityLabel,
  skillItem,
  result,
  foundryRoll,
  actionDiceChatLine = '',
  options = {}
}) {
  const flavor = `${skillLabel}${abilityLabel}` +
    dcResultSuffix(foundryRoll.total, options)

  const flags = {
    'dcc.RollType': 'SkillCheck',
    'dcc.ItemId': skillId,
    'dcc.SkillId': skillId,
    'dcc.isSkillCheck': true,
    'dcc.libResult': buildLibResultFlag(result, { skillId: result.skillId })
  }

  if (abilityId) {
    flags['dcc.Ability'] = abilityId
  }

  applySecretDcFlag(flags, options)
  applyOpposedCheckFlag(flags, options)
  applyFleetingLuck(flags, foundryRoll)

  const systemData = { skillId }

  const toMessageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
    flags,
    system: systemData
  }

  const breakdownHtml = buildModifierBreakdownHtml(
    result.modifiers,
    game.i18n.localize('DCC.ModifierBreakdown')
  )
  const description = skillItem?.system.description?.value || ''
  if (description) {
    systemData.skillDescription = description
  }

  const actionDiceHtml = actionDiceLineHtml(actionDiceChatLine)

  // Manual roll render when the breakdown, the skill-item description,
  // or the multiple-action-dice line needs to ride under the rolled
  // formula (matches the pre-extraction skill-description path; the
  // breakdown sits between the roll and the description, the action-dice
  // line last). Off-path (no action-dice line, no breakdown/description)
  // leaves `content` unset so `toMessage` builds the default body.
  if (breakdownHtml || description || actionDiceHtml) {
    const rollHTML = await foundryRoll.render()
    const descriptionHtml = description
      ? `<div class="skill-description">${description}</div>`
      : ''
    toMessageData.content = `${rollHTML}${breakdownHtml}${descriptionHtml}${actionDiceHtml}`
  }

  const messageData = await foundryRoll.toMessage(toMessageData, toMessageOptions(options))

  return ChatMessage.create(messageData)
}

/**
 * Render a spell-check result as a Foundry ChatMessage.
 *
 * Renders a lib `SpellCheckResult` for all currently-migrated casting
 * modes (generic / wizard / cleric / patron-bound wizard-elf) into a
 * Foundry chat message. Preserves the `dcc.RollType: 'SpellCheck'` /
 * `dcc.isSpellCheck` flag contract the legacy `processSpellCheck`
 * path emits (so downstream consumers keep working), plus a
 * structured `dcc.libResult` payload carrying the lib's spell-check
 * outcome. Side effects (spell loss, cleric disapproval, spellburn,
 * mercurial magic, patron taint) land via `createSpellEvents` in
 * `spell-events.mjs` and are not re-applied here. Patron taint is
 * RAW-aligned in the lib (D3a, 2026-04-24); this path no longer
 * runs a Foundry-side taint mechanic.
 *
 * @param {Object} params
 * @param {Object} params.actor - The DCCActor that cast.
 * @param {Object} [params.spellItem] - The spell item being cast.
 * @param {string} params.flavor - Chat flavor (typically the spell
 *   name plus the ability suffix).
 * @param {Object} params.result - The lib's SpellCheckResult
 *   (see dcc-core-lib/types/spells.d.ts).
 * @param {Roll} params.foundryRoll - The evaluated Foundry Roll.
 * @param {string} [params.actionDiceChatLine] - Multiple-action-dice
 *   "Action N of M" line (Phase 3). Empty on the off-path (setting off /
 *   not in combat) ⇒ byte-identical content; when present it rides under
 *   the rolled formula + breakdown + naked-cast verdict.
 * @param {Object} [params.rollTable] - The spell's results RollTable, when it
 *   configures one (`loadSpellResultsTable`). Present ⇒ the card is the full
 *   spell-result card carrying the drawn row; absent ⇒ the bare roll plus the
 *   naked-cast verdict, which is all this renderer used to emit (#923).
 * @returns {Promise<{message: ChatMessage, tableResult: Array|null}>} The
 *   created ChatMessage plus the row drawn from the results table (null when
 *   the spell configures none). Callers forward `tableResult` to
 *   `dcc.afterSpellCheckResult`, whose `result` field the legacy
 *   `processSpellCheck` populated with exactly that row.
 */
export async function renderSpellCheck ({
  actor,
  spellItem,
  flavor,
  result,
  foundryRoll,
  actionDiceChatLine = '',
  rollTable = null,
  usesCorruption = false
}) {
  // A spell with a results table renders through the same
  // `SpellResult.addChatMessage` the legacy `processSpellCheck` path uses, so
  // the card a player sees does not depend on which entry point cast the
  // spell. Before #923 the adapter emitted a bare roll here and the spell's
  // actual effect text never appeared — invisible while only macros reached
  // this path, and a hard blocker on routing the sheet's cast button through
  // the dispatcher.
  if (rollTable) {
    return renderSpellResultTable({ actor, spellItem, flavor, result, foundryRoll, rollTable, actionDiceChatLine, usesCorruption })
  }

  const flags = {
    'dcc.RollType': 'SpellCheck',
    'dcc.isSpellCheck': true,
    'dcc.isSkillCheck': true,
    'dcc.ItemId': spellItem?.id,
    'dcc.libResult': buildLibResultFlag(result, {
      spellId: result.spellId,
      tier: result.tier,
      spellLost: result.spellLost,
      corruptionTriggered: result.corruptionTriggered
    })
  }

  applyFleetingLuck(flags, foundryRoll)

  // Naked spell-check chat indicator. Mirrors the legacy
  // `processSpellCheck:702-710` no-table emit (the four
  // `DCC.SpellCheck*NoTable` strings) — the chat content carries a
  // pass/fail/crit/fumble HTML emote so players see a verdict without
  // a result table. Item-bound casts (with a result table) skip this
  // and let the lib's `result.resultText` surface through the
  // downstream SpellResult.addChatMessage path that the item-aware
  // dispatchers use — EXCEPT the disapproval auto-failure banner (#874),
  // which explains a forced failure row and must show on item-bound
  // casts too (a macro-invoked cleric spell reads the same as the sheet).
  // This renderer only runs when the spell has NO results table (a table sends
  // the cast to `renderSpellResultTable`), so the verdict is the only thing
  // that tells the player what happened. It used to be gated on `!spellItem`,
  // which left an item cast of a table-less spell showing the roll and a
  // modifier breakdown and nothing else at all (#923).
  const nakedHtml = buildNakedSpellResultHtml(result)

  const toMessagePayload = {
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
    flags,
    system: { spellId: spellItem?.id }
  }

  if (nakedHtml) {
    flags['dcc.spellResult'] = nakedHtml
  }

  // Manual roll render when either the breakdown or the naked-cast
  // verdict needs to ride under the rolled formula. The breakdown sits
  // between the roll and the verdict emote. Spell results carry the
  // `LegacyRollModifier` shape; `buildModifierBreakdownHtml` handles it.
  const breakdownHtml = buildModifierBreakdownHtml(
    result.modifiers,
    game.i18n.localize('DCC.ModifierBreakdown')
  )
  const actionDiceHtml = actionDiceLineHtml(actionDiceChatLine)
  if (breakdownHtml || nakedHtml || actionDiceHtml) {
    const rollHTML = await foundryRoll.render()
    toMessagePayload.content = `${rollHTML}${breakdownHtml}${nakedHtml || ''}${actionDiceHtml}`
  }

  const messageData = await foundryRoll.toMessage(toMessagePayload, { create: false })

  return { message: await ChatMessage.create(messageData), tableResult: null }
}

/**
 * Render a spell check that has a results table, mirroring the row-lookup
 * rules `processSpellCheck` applies (`module/spell-check-processor.mjs`):
 *
 *   - a fumble, or a cleric natural inside the disapproval range (#874),
 *     draws row 1 regardless of the rolled total;
 *   - a critical looks the row up at total + caster level, and the bump is
 *     pushed onto the roll so the card shows the arithmetic it used;
 *   - everything else draws on the rolled total.
 *
 * The crit/fumble/auto-fail flags come off the lib result rather than being
 * re-derived here, so the row and the lib's own classification agree.
 *
 * Manifestation and mercurial effects are read off the item by
 * `SpellResult.addChatMessage` itself and render inside this card — which is
 * why the caller skips its separate mercurial chat message on this path.
 * @private
 */
async function renderSpellResultTable ({ actor, spellItem, flavor, result, foundryRoll, rollTable, actionDiceChatLine, usesCorruption = false }) {
  const crit = !!result.critical
  const fumble = !!result.fumble
  const disapprovalFailure = !!result.disapprovalAutoFail

  let drawn
  if (fumble || disapprovalFailure) {
    drawn = rollTable.getResultsForRoll(1)
  } else if (crit) {
    const level = parseInt(actor?.system?.details?.level?.value) || 0
    drawn = rollTable.getResultsForRoll(foundryRoll.total + level)
    foundryRoll.terms.push(new foundry.dice.terms.OperatorTerm({ operator: '+' }))
    foundryRoll.terms.push(new foundry.dice.terms.NumericTerm({ number: level }))
    foundryRoll._formula += ` + ${level}`
    foundryRoll._total += level
  } else {
    drawn = rollTable.getResultsForRoll(foundryRoll.total)
  }

  // Wizard / elf natural 1: offer the misfire, corruption and patron taint
  // rolls the drawn row can call for (#965).
  const spellFumble = await buildSpellFumbleFlag(actor, spellItem, { fumble, usesCorruption, tableResult: drawn })

  const message = await game.dcc.SpellResult.addChatMessage(foundryRoll, rollTable, drawn, {
    crit,
    fumble,
    disapprovalFailure,
    item: spellItem,
    actionDiceChatLine,
    // `addChatMessage` defaults the speaker off `item.actor`; supply it
    // explicitly so an unowned/ephemeral spell item (a magic item's attached
    // spell — see `DCCItem.castSpell`) still speaks as the caster.
    messageData: {
      flavor,
      speaker: ChatMessage.getSpeaker({ actor }),
      ...(spellFumble ? { flags: { 'dcc.spellFumble': spellFumble } } : {})
    }
  })

  return { message, tableResult: drawn }
}

/**
 * Build the inline pass/fail/crit/fumble HTML for naked spell checks.
 * Mirrors the four `DCC.SpellCheck*NoTable` strings the legacy
 * `processSpellCheck` emits for item-less casts. The lib's tier
 * classification drives the verdict (tier from the default ladder
 * inside `determineSpellResult`); crit/fumble override the tier-based
 * pick.
 */
function buildNakedSpellResultHtml (result) {
  if (result.fumble) {
    return `<p class="emote-alert fumble">${game.i18n.localize('DCC.SpellCheckFumbleNoTable')}</p>`
  }
  // Natural roll inside the cleric's disapproval range — an automatic
  // failure per RAW even when the total would succeed (#874). The lib
  // already forced the tier to the failure row; say why.
  if (result.disapprovalAutoFail) {
    return `<p class="emote-alert fumble">${game.i18n.localize('DCC.SpellCheckDisapprovalFailure')}</p>`
  }
  if (result.critical) {
    return `<p class="emote-alert critical">${game.i18n.localize('DCC.SpellCheckCritNoTable')}</p>`
  }
  // Any tier above 'failure' / 'lost' is treated as success. The lib's
  // default tier ladder fails any total under the spell-level threshold
  // (`getSpellCheckThreshold`, 10 + 2 × level), so this is the same
  // boundary as `processSpellCheck` for every spell level (#979).
  const successTiers = ['success', 'success-minor', 'success-major', 'success-critical']
  if (result.tier && successTiers.includes(result.tier)) {
    return `<p class="emote-alert critical">${game.i18n.localize('DCC.SpellCheckSuccessNoTable')}</p>`
  }
  return `<p class="emote-alert fumble">${game.i18n.localize('DCC.SpellCheckFailureNoTable')}</p>`
}

/**
 * Render a cleric disapproval roll as a Foundry ChatMessage: the roll plus
 * the drawn Table 5-7 entry as the flavor.
 *
 * `roll` is the evaluated Foundry `Nd4 − Luck` Roll (or the class's
 * `disapprovalDie`, #1001) from
 * `DCCActor.rollDisapproval` (issue #961), posted as-is so the card and
 * Dice So Nice show the real dice. Without one, a deterministic
 * `${total}d1` Roll stands in for the lib's total.
 *
 * `disapprovalResult` is the lib's `DisapprovalResult`, or null when no
 * disapproval table is configured — the roll is then posted on its own.
 *
 * @param {Object} params
 * @param {Object} params.actor - The cleric DCCActor.
 * @param {Object|null} params.disapprovalResult - The lib's
 *   `DisapprovalResult` (from `spells/disapproval.js`).
 * @param {Roll} [params.roll] - The evaluated Foundry disapproval Roll.
 * @returns {Promise<ChatMessage>}
 */
export async function renderDisapprovalRoll ({ actor, disapprovalResult, roll, messageMode }) {
  const description = disapprovalResult?.description || ''

  let chatRoll = roll
  if (!chatRoll) {
    const total = Number(disapprovalResult?.roll) || 0
    chatRoll = new Roll(`${Math.max(1, total)}d1`)
    await chatRoll.evaluate()
  }

  const flavor = [game.i18n.localize('DCC.DisapprovalRoll'), description]
    .filter(Boolean)
    .join(' — ')

  const flags = {
    'dcc.RollType': 'Disapproval',
    'dcc.isDisapproval': true
  }
  if (disapprovalResult) {
    flags['dcc.libDisapproval'] = {
      roll: disapprovalResult.roll,
      description,
      disapprovalRange: disapprovalResult.disapprovalRange,
      ...(disapprovalResult.formula !== undefined && { formula: disapprovalResult.formula }),
      ...(disapprovalResult.matched !== undefined && { matched: disapprovalResult.matched }),
      ...(disapprovalResult.luckModifier !== undefined && { luckModifier: disapprovalResult.luckModifier })
    }
  }

  const messageData = await chatRoll.toMessage(
    {
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor,
      flags
    },
    toMessageOptions({ messageMode })
  )

  return ChatMessage.create(messageData)
}

/**
 * Render a mercurial magic effect as a Foundry ChatMessage. Mirrors
 * the session-3 `renderDisapprovalRoll` pattern — a deterministic
 * `${rollValue}d1` Roll carries the lib's rolled value through
 * Foundry's chat pipeline so DSN / highlighting work as expected.
 * Replaces the chat-card mercurial block that
 * `DCCItem.rollSpellCheck:382` threaded through
 * `game.dcc.processSpellCheck` on the legacy path.
 *
 * @param {Object} params
 * @param {Object} params.actor - The DCCActor casting.
 * @param {Object} [params.spellItem] - Spell item (used for speaker
 *   context + chat flag).
 * @param {Object} params.effect - The lib's `MercurialEffect`
 *   (see `dcc-core-lib/types/spells.d.ts`).
 * @returns {Promise<ChatMessage>}
 */
export async function renderMercurialEffect ({ actor, spellItem, effect }) {
  if (!effect) return
  const rollValue = Number(effect.rollValue) || 0
  const summary = effect.summary || ''
  const description = effect.description || ''

  // Deterministic roll mirroring the session-3 disapproval pattern.
  // `${N}d1` evaluates to `N`; callers use the flavor / content for
  // the descriptive text rather than the die formula.
  const roll = new Roll(`${Math.max(1, rollValue)}d1`)
  await roll.evaluate()

  const flavor = [game.i18n.localize('DCC.MercurialMagicRoll'), summary]
    .filter(Boolean)
    .join(' — ')

  // Expanded (roll-again) effects join sub-effect descriptions with
  // '\n\n' — each needs its own paragraph or they run together (#339)
  const content = description ? formatMercurialDescriptionHTML(description) : undefined

  const toMessageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
    flags: {
      'dcc.RollType': 'MercurialMagic',
      'dcc.isMercurial': true,
      'dcc.ItemId': spellItem?.id,
      'dcc.libMercurial': {
        rollValue,
        summary,
        description,
        displayOnCast: effect.displayOnCast !== false
      }
    }
  }
  if (content !== undefined) toMessageData.content = content

  const messageData = await roll.toMessage(toMessageData, { create: false })

  return ChatMessage.create(messageData)
}
