/* global Hooks */

import { DCC_ABILITY_IDS } from '../vendor/dcc-core-lib/index.js'

const SUCCESS_TIERS = ['success', 'success-minor', 'success-major', 'success-critical']

/**
 * Fire the `dcc.afterSpellCheckResult` post-result extension hook for an
 * adapter-routed spell check, mirroring the emission the legacy
 * `processSpellCheck` path does for item-bound casts (see
 * `module/spell-check-processor.mjs`).
 *
 * The Phase 0–7 refactor routes naked-actor casts (`actor.rollSpellCheck()`
 * with no spell item) and macro / generic / wizard / cleric casts through
 * the dcc-core-lib adapter rather than `processSpellCheck`, so without this
 * the seam would only fire for `DCCItem.rollSpellCheck`. This restores
 * parity so variant modules (e.g. MCC) observe every spell-check outcome
 * regardless of cast path.
 *
 * Payload keys match the `processSpellCheck` contract so a single listener
 * works for both paths. Two fields are necessarily adapter-path-specific:
 *   - `result` is `null` on the spell-check terminals: the adapter renders
 *     via `renderSpellCheck` and has no Foundry `TableResult` (the lib
 *     classifies tiers internally). The verdict lives in `crit` / `fumble` /
 *     `success` / `total`. The skill-table terminal
 *     (`_skillTableViaAdapter`) does look up a real `TableResult` and passes
 *     it as `tableResult`, matching what legacy `processSpellCheck` surfaced
 *     for Turn Unholy / Lay on Hands / Divine Aid.
 *   - `patronTaint` is `null`: the adapter routes patron taint through the
 *     lib's RAW pipeline (`onPatronTaint` in `adapter/spell-events.mjs`), so
 *     there is no Foundry-side taint object to surface here. A listener that
 *     keys off a natural 1 (the MCC patron-taint trigger) uses `naturalRoll`.
 *
 * @param {Actor} actor - The casting actor.
 * @param {Object} ctx
 * @param {Roll} ctx.foundryRoll - The evaluated Foundry Roll.
 * @param {Object} ctx.result - The lib SpellCheckResult
 *   (`total` / `natural` / `critical` / `fumble` / `tier`). The skill-table
 *   terminal has no lib result and passes an equivalently-shaped descriptor
 *   built from its own crit / fumble / threshold verdict.
 * @param {Object|null} [ctx.tableResult=null] - The Foundry `TableResult`
 *   drawn for this check, when the path drew one; surfaced as the payload's
 *   `result` key.
 * @param {Object|null} [ctx.spellItem=null] - The cast spell item, or null
 *   for a naked check.
 * @param {string} ctx.castingMode - `'wizard'` / `'cleric'` / `'elf'` /
 *   `'generic'`.
 * @param {boolean} [ctx.suppressPatronTaint=false] - Whether the caller
 *   opted out of the built-in patron-taint roll for this cast.
 * @param {number} [ctx.spellburn=0] - Total ability points burned this cast.
 * @param {boolean} [ctx.success] - The caller's `spellCheckSucceeded`
 *   verdict (threshold, fumble, disapproval auto-failure) on the Foundry
 *   total. When omitted, `success` is read from the lib tier, which can
 *   differ when the Foundry and lib totals diverge.
 * @param {string|null} [ctx.messageMode=null] - The check's chat mode when
 *   the caller overrode the core setting (`'blind'` from the roll dialog's
 *   Judge-only checkbox, #1141). Listeners that post their own chat messages
 *   should use it so they don't reveal a blind result.
 */
export function emitAfterSpellCheckResult (actor, {
  foundryRoll,
  result,
  tableResult = null,
  spellItem = null,
  castingMode,
  suppressPatronTaint = false,
  spellburn = 0,
  success,
  messageMode = null
} = {}) {
  const naturalRoll = result?.natural ?? foundryRoll?.dice?.[0]?.total ?? foundryRoll?.total

  Hooks.callAll('dcc.afterSpellCheckResult', actor, {
    roll: foundryRoll,
    item: spellItem,
    naturalRoll,
    total: result?.total ?? foundryRoll?.total,
    result: tableResult ?? null,
    crit: !!result?.critical,
    fumble: !!result?.fumble,
    // Parity with processSpellCheck's payload (#874): the lib result carries
    // `disapprovalAutoFail`; the skill-table terminal's hand-built descriptor
    // sets it from its own disapproval-failure verdict.
    disapprovalFailure: !!result?.disapprovalAutoFail,
    success: typeof success === 'boolean' ? success : !!(result?.tier && SUCCESS_TIERS.includes(result.tier)),
    castingMode,
    patronTaint: null,
    suppressPatronTaint: !!suppressPatronTaint,
    spellburn: spellburn || 0,
    messageMode
  })
}

/**
 * Sum the ability points burned this cast from a lib `input.spellburn`
 * commitment (points per ability, e.g. `{ str: 2, sta: 1 }` or, for a
 * class that burns other abilities, `{ per: 2 }`), for the `spellburn`
 * payload field. Returns 0 when no spellburn was allocated.
 *
 * @param {Object} [burn]  points burned per ability id
 * @returns {number}
 */
export function sumSpellburn (burn) {
  if (!burn || typeof burn !== 'object') return 0
  let total = 0
  for (const abilityId of DCC_ABILITY_IDS) {
    total += Number(burn[abilityId]) || 0
  }
  return total
}
