/* global CONFIG, game, Hooks, Roll, ChatMessage, ui, foundry */

import { ensurePlus, getCritTableResult, getCritTableLink, getFumbleTableResult, getNPCFumbleTableResult, getFumbleTableNameFromCritTableName, findRollTableByName, getTableRowsForTotal, addDamageFlavorToRolls, substituteDeedDieResult } from '../utilities.js'
import {
  makeAttackRoll as libMakeAttackRoll,
  rollDamage as libRollDamage,
  rollCritical as libRollCritical,
  rollFumble as libRollFumble,
  getMonsterFumbleDie,
  adjustThreatRange as libAdjustThreatRange,
  applyTwoWeaponHandRules
} from '../vendor/dcc-core-lib/index.js'
import { qolHandlingCombat } from '../integrations.mjs'
import { highestPcTargetLuckMod } from '../combat-targeting.mjs'
import { applyAutomatedCardDamage, attackHitsTarget, DAMAGE_INLINE_FLAVOR } from '../auto-apply-damage.mjs'
import { maybeFriendlyFire } from '../friendly-fire.mjs'
import { rollGrapple } from '../grapple.mjs'
import { buildAttackInput, hookTermsToBonuses, normalizeLibDie, parseDeedAttackBonus } from '../adapter/attack-input.mjs'
import { buildDamageInput, buildPassthroughDamageResult, parseDamageFormula, parseMultiTypeFormula, parseWeaponMagicBonus, peelTrailingFlavor } from '../adapter/damage-input.mjs'
import { buildCriticalInput, buildFumbleInput } from '../adapter/crit-fumble-input.mjs'
import { logDispatch, warnIfDivergent, withRollErrorBoundary } from '../adapter/debug.mjs'
import { isRollCancellation, rollOrNullOnCancel } from '../roll-cancellation.mjs'
import { buildLuckBurnTerm } from '../luck-burn.mjs'
import { luckyWeaponBonus } from '../lucky-weapon.mjs'
import { chargeAttackBonus, chargeNote } from '../charge.mjs'
import { chargeSpeed, maybeMountAttackPrompt, mountedAttackBonus, mountedChargeWeapon, mountedNote } from '../mounted.mjs'
import { buildDamageBreakdown } from './damage-breakdown.mjs'
import { planActionDie, slotRollFormula, spendPlannedActionDie, formatActionDiceChatLine, noEligibleActionDieWarning, twoWeaponRoleForWeapon, actionDicePresetsFromPlan, reconcilePlannedActionDie } from '../action-dice-tracker.mjs'
import DiceChain from '../dice-chain.js'
import { twoWeaponRules } from '../two-weapon-rules.mjs'
import { isHalflingTwoWeaponAttack, twoWeaponPairContext, findTwoWeaponPartner, resolveTwoWeaponFumble, twoWeaponFumbleNote, settleTwoWeaponPartner } from '../two-weapon-fumble.mjs'

const { TextEditor } = foundry.applications.ux

/**
 * Weapon-attack dispatch mixin for {@link DCCActor}.
 *
 * Phase 7 actor.js shrinkage (continued): the weapon attack/damage/crit/
 * fumble dispatch layer — the public `rollWeaponAttack` + `rollCritical`
 * wrappers plus their private dispatchers (`_rollWeaponAttackDispatch`,
 * `rollToHit`, `_rollDamage`, `_buildLibDamageResult`,
 * `_structureDamageInput`, `_rollCritical`, `_rollFumble`) — was lifted
 * out of `module/actor.js` into this mixin. `DCCActor` composes it into
 * its `extends` chain so every method stays an instance method with
 * byte-identical behavior and `this` semantics (`this.getActionDice` /
 * `this.getRollData` / `this.classId` resolve up the prototype chain to
 * the mixin or class that defines them).
 *
 * Public surface: `actor.rollWeaponAttack()`, `actor.rollCritical()` and
 * `actor.rollAttackBonus()` are the documented entry points; the rest are
 * internal. Self-contained: depends only on the attack/damage adapter
 * imports above and the Foundry globals.
 *
 * @param {typeof import('foundry').Actor} Base - the class to extend.
 * @returns {typeof Base} a subclass carrying the weapon-attack dispatchers.
 */
export const RollsWeaponMixin = (Base) => class extends Base {
  /**
   * Roll the attack bonus on its own (the Attack Bonus hotbar macro) and
   * remember its deed die for @ab and useDeed skills (#1041). Returns the
   * whole bonus rolled, die plus flat part. A flat bonus has nothing to roll,
   * so it is only returned; dice that aren't a deed die are rolled but not
   * remembered.
   * @param {Object} options     Roll options
   * @returns {Promise<{rolled: boolean, roll?: Roll, formula?: string, attackBonus: number}|undefined>}
   *   undefined if the roll dialog is cancelled
   */
  async rollAttackBonus (options = {}) {
    const attackBonus = String(this.system.details.attackBonus || '+0')
    if (!/d\d/.test(attackBonus)) {
      const flatBonus = parseInt(attackBonus) || 0
      ui.notifications.info(game.i18n.format('DCC.AttackBonusNoDeedDie', { name: this.name, bonus: ensurePlus(flatBonus) }))
      return { rolled: false, attackBonus: flatBonus }
    }

    const flavor = game.i18n.localize('DCC.AttackBonus')
    options.title = flavor

    // Split a deed die from its flat part so the die can be colored on its own
    const deed = parseDeedAttackBonus(attackBonus)
    const terms = deed
      ? [
          { type: 'Die', label: game.i18n.localize('DCC.DeedDie'), formula: `1${deed.deedDie}` },
          { type: 'Modifier', label: game.i18n.localize('DCC.AttackBonus'), formula: ensurePlus(deed.attackBonus) }
        ]
      : [{ type: 'Die', label: flavor, formula: attackBonus }]

    const roll = await rollOrNullOnCancel(game.dcc.DCCRoll.createRoll(terms, this.getRollData(), options))
    if (!roll) return

    await roll.evaluate()
    if (deed && roll.dice.length > 0) {
      roll.dice[0].options.dcc = { lowerThreshold: 2, upperThreshold: 3 }
    }

    // Only a deed die is remembered; other dice aren't a deed roll
    if (deed) await this.rememberDeedDie(roll.dice[0]?.total ?? 0)

    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flavor,
      flags: {
        'dcc.RollType': 'AttackBonus'
      }
    })
    return {
      rolled: true,
      roll,
      formula: game.dcc.DCCRoll.cleanFormula(roll.terms),
      attackBonus: roll.total
    }
  }

  /**
   * Grapple the targeted token, or try to break free of it (#973). See
   * `module/grapple.mjs`.
   * @param {Object} options     `target` / `token` override the user's target and the actor's token
   * @returns {Promise<ChatMessage|null>}
   */
  async rollGrapple (options = {}) {
    return rollGrapple(this, options)
  }

  /**
   * Roll a weapon's attack, damage, and handle any crits
   * @param {string} weaponId    The weapon name or slot id (e.g. "m1", "r1")
   * @param {Object} options     Options which configure how attacks are rolled E.g. Backstab
   * @param {Token} [options.target]       attack this token instead of the user's targets
   * @param {Object} [options.freeAttack]  a free attack on a withdrawing creature (`module/withdrawal.mjs`)
   */
  async rollWeaponAttack (weaponId, options = {}) {
    return withRollErrorBoundary('rollWeaponAttack', game.i18n.localize('DCC.Attack'), () => {
      return this._rollWeaponAttackDispatch(weaponId, options)
    })
  }

  /**
   * Internal weapon-attack dispatch body. Extracted from
   * `rollWeaponAttack` so the public method is a thin
   * `withRollErrorBoundary` wrapper while the (long) attack / damage /
   * crit / fumble orchestration stays at one indent level.
   * @private
   */
  async _rollWeaponAttackDispatch (weaponId, options = {}) {
    const automateDamageFumblesCrits = game.settings.get('dcc', 'automateDamageFumblesCrits')
    const messageMode = game.settings.get('core', 'messageMode')

    // First try and find the item by id
    let weapon = this.items.find(i => i.id === weaponId)

    // If weapon is not found, give up and show a warning
    if (!weapon) {
      return ui.notifications.warn(game.i18n.format('DCC.WeaponNotFound', { id: weaponId }))
    }

    // Thrown attack from a versatile melee weapon's shadow row (#595):
    // dispatch on a temporary missile-side clone so the whole downstream
    // path — missile attack/damage bonuses in `DCCItem.prepareBaseData`,
    // `buildAttackInput`'s attackType, and the range-penalty hook — sees a
    // ranged weapon. `keepId` keeps re-invokes (e.g. the out-of-range
    // confirm dialog) resolving the real item.
    if (options.thrown && weapon.system?.melee) {
      weapon = weapon.clone({
        name: game.i18n.format('DCC.WeaponThrownName', { weapon: weapon.name }),
        'system.melee': false
      }, { keepId: true })
    }

    // Warn if weapon is not equipped
    if (!weapon.system?.equipped && game.settings.get('dcc', 'checkWeaponEquipment') && this.isPC) return ui.notifications.warn(game.i18n.localize('DCC.WeaponWarningUnequipped'))

    // Mounted combat (#973): the card note, then the doubled damage of a
    // mounted charge, as a temporary clone like the thrown weapon above
    // `options.target` attacks that token instead of the user's targets, e.g.
    // a free attack on a withdrawing creature (#973)
    const targets = options.target ? new Set([options.target]) : game.user.targets
    const mountedCardNote = mountedNote(this, weapon, !!targets?.size)
    weapon = mountedChargeWeapon(this, weapon)

    // Accumulate all rolls for sending to the chat message
    const rolls = []

    // Multiple action dice (Phase 3) — when enabled and this actor is in
    // combat, default the action die to the next unspent eligible slot and
    // spend it after the roll. `planActionDie` returns null on the off-path
    // (setting off / not in combat / no budget), leaving today's behavior.
    // A stale `_actionDieFormula` from a reused options object is cleared
    // first; only an extra die (slot index > 0) overrides the weapon's die,
    // so the first action of the round stays byte-identical to today.
    //
    // Two-weapon fighting (#834): the weapon's role makes a primary+off-hand
    // pair consume ONE die (the companion half plans as a free spend). And
    // because the extra-die override replaces `weapon.system.actionDie` —
    // where the two-weapon dice-chain penalty lives — the penalty is
    // re-applied to the chosen slot's die so a pair fought on the second
    // action die still swings at its penalized size.
    delete options._actionDieFormula
    delete options._actionDicePresets
    const twoWeaponPenalty = parseInt(weapon.system?.twoWeaponDicePenalty) || 0
    // A free attack spends no action die.
    let actionDicePlan = options.freeAttack ? null : planActionDie(this, 'attack', { twoWeaponRole: twoWeaponRoleForWeapon(weapon) })
    if (actionDicePlan?.choice && actionDicePlan.choice.index > 0) {
      let formula = slotRollFormula(actionDicePlan.choice.slot)
      if (twoWeaponPenalty !== 0) {
        formula = DiceChain.bumpDie(formula, twoWeaponPenalty)
      }
      options._actionDieFormula = formula
    }
    // Slot-aware presets for the roll-modifier dialog (issue #834 §3): each
    // eligible slot, labeled with its ready/spent state, so the player can
    // choose which action die this attack uses. The free half of a two-weapon
    // pair rides its pair's already-spent slot, so it gets no choice.
    if (actionDicePlan && !actionDicePlan.twoWeaponCompanion) {
      const slotPresets = actionDicePresetsFromPlan(actionDicePlan, { twoWeaponPenalty })
      if (slotPresets) options._actionDicePresets = slotPresets
    }
    // Soft spells-only filter (Phase 4 / D1a): if the only action dice left are
    // restricted to other uses (a wizard's spells-only die can't make a weapon
    // attack), warn — but never block. The roll proceeds on the default die and
    // the chat line reads "no eligible action die".
    const noEligibleWarning = noEligibleActionDieWarning(actionDicePlan, 'attack')
    if (noEligibleWarning) ui.notifications.warn(noEligibleWarning)

    // Attack roll
    options.targets = targets // Add targets set to options
    const attackRollResult = await this.rollToHit(weapon, options)
    if (!attackRollResult) return // <-- if the attack roll is cancelled, return

    // The player may have overridden the auto-picked action die in the roll
    // dialog (issue #834 §3) — re-point the plan at the slot whose die was
    // actually rolled before spending, so the spend follows their choice.
    // The roll's default die (the planned override, else the weapon's own —
    // possibly untrained/override-bumped — die) is passed so a roll that
    // simply used the default is never mistaken for a choice.
    const defaultActionDieFaces = parseInt(String(options._actionDieFormula || weapon.system?.actionDie || '').match(/d(\d+)/)?.[1] || '') || null
    actionDicePlan = reconcilePlannedActionDie(actionDicePlan, attackRollResult.roll?.dice?.[0]?.faces, { twoWeaponPenalty, defaultFaces: defaultActionDieFaces })

    // Spend the planned die (the tracker pip flips on the flag update) and
    // build the "Action N of M" chat line. Null plan ⇒ off-path, no line.
    const actionDiceChatLine = formatActionDiceChatLine(await spendPlannedActionDie(actionDicePlan))

    if (attackRollResult.naturalCrit) {
      options.naturalCrit = true
    }
    foundry.utils.mergeObject(attackRollResult.roll.options, { 'dcc.isAttackRoll': true })
    const attackRollHTML = await attackRollResult.roll.render()
    rolls.push(attackRollResult.roll)

    // Damage roll - use modified formula from roll modifier dialog if available
    let damageRollFormula = attackRollResult.weaponDamageFormula || weapon.system.damage
    if (attackRollResult.deedDieRollResult) {
      // e.g. "1d8+d4" -> "1d8+4"; also handles "+1d4" from the roll modifier dialog.
      // The formula leads with the weapon die unless a damage override replaced it.
      const weaponDie = weapon.system?.config?.damageOverride ? '' : weapon.system?.damageWeapon
      damageRollFormula = substituteDeedDieResult(damageRollFormula, attackRollResult.deedDieFormula, attackRollResult.deedDieRollResult, weaponDie)

      if (damageRollFormula.includes('@ab')) {
        // This does not handle very high level characters that might have a deed die and a deed die modifier
        // But since @ab really should only be for NPCs, we don't have a way of splitting out such a mod from a strength mod
        // So when building NPCs, ensure that @ab really only accounts for the deed die, not a deed die mod, you can add that to the damage formula
        damageRollFormula = damageRollFormula.replaceAll('@ab', attackRollResult.deedDieRollResult)
      }
    }
    if (options.backstab && weapon.system?.backstabDamage) {
      if (!weapon.system?.damageWeapon || weapon.system.damageWeapon.trim() === '') {
        // No weapon damage component to replace, use backstab damage directly
        damageRollFormula = weapon.system.backstabDamage
      } else {
        // Replace the weapon damage component with backstab damage
        damageRollFormula = damageRollFormula.replace(weapon.system.damageWeapon, weapon.system.backstabDamage)
      }
    }

    // Add damage bonus adjustment for NPCs (from Active Effects)
    // For PCs, this is already incorporated via computeMeleeAndMissileAttackAndDamage()
    let npcDamageAdjustment = 0
    if (this.isNPC && damageRollFormula) {
      const isMeleeWeapon = weapon.system?.melee !== false
      npcDamageAdjustment = isMeleeWeapon
        ? parseInt(this.system.details.attackDamageBonus?.melee?.adjustment) || 0
        : parseInt(this.system.details.attackDamageBonus?.missile?.adjustment) || 0
      if (npcDamageAdjustment !== 0) {
        damageRollFormula = `${damageRollFormula}${npcDamageAdjustment >= 0 ? '+' : ''}${npcDamageAdjustment}`
      }
    }

    let damageRoll, damageInlineRoll, damagePrompt, libDamageResult
    let libCritResult, libFumbleResult
    if (automateDamageFumblesCrits && damageRollFormula) {
      const damageDispatch = await this._rollDamage(weapon, damageRollFormula, { ...options, npcDamageAdjustment })
      damageRoll = damageDispatch.damageRoll
      damageInlineRoll = damageDispatch.damageInlineRoll
      damagePrompt = damageDispatch.damagePrompt
      libDamageResult = damageDispatch.libDamageResult
      rolls.push(damageRoll)
    } else if (damageRollFormula) {
      damageInlineRoll = await TextEditor.enrichHTML(`[[/r ${damageRollFormula} # ${DAMAGE_INLINE_FLAVOR}]]`)
      damagePrompt = game.i18n.localize('DCC.RollDamage')
    }

    // Deed roll
    const deedDieRoll = attackRollResult.deedDieRoll
    const deedDieFormula = attackRollResult.deedDieFormula
    const deedDieRollResult = attackRollResult.deedDieRollResult
    // A deed needs a 3+ on the deed die AND a hit (#1018), decided in rollToHit.
    const deedRollSuccess = !!attackRollResult.deedSucceed

    // On a successful deed, offer a prompt to look up the deed die result on a Mighty Deed table (issue #319).
    // Gated on the `mightyDeedsEnabled` world setting so a GM can turn the prompt off.
    let deedTables = []
    if (deedRollSuccess && game.settings.get('dcc', 'mightyDeedsEnabled')) {
      deedTables = Object.values(CONFIG.DCC.mightyDeedsTables || {})
        .sort((a, b) => a.name.localeCompare(b.name))
    }

    // Crit roll
    let critRollFormula = ''
    let critInlineRoll = ''
    let critPrompt = game.i18n.localize('DCC.RollCritical')
    let critRoll
    const critTableName = weapon.system?.critTable || this.system.attributes.critical?.table || ''
    let critResult = '' // Separate storage for navigable result
    let critTableLookupHint = '' // Set when no crit table is available (look-it-up prompt)
    let critRollTotal = null
    const luckMod = ensurePlus(this.system.abilities.lck.mod)
    const defenderLuckMod = this._defenderLuckMod(options.targets)
    if (attackRollResult.crit) {
      const critDispatch = await this._rollCritical(weapon, {
        automate: automateDamageFumblesCrits,
        luckMod,
        defenderLuckMod,
        critTableName
      })
      critRollFormula = critDispatch.critRollFormula
      critInlineRoll = critDispatch.critInlineRoll
      critPrompt = critDispatch.critPrompt
      critRoll = critDispatch.critRoll
      critResult = critDispatch.critResult
      critTableLookupHint = critDispatch.critTableLookupHint
      critRollTotal = critDispatch.critRollTotal
      libCritResult = critDispatch.libCritResult
      if (critRoll) rolls.push(critRoll)
    }

    // Fumble roll
    let fumbleRollFormula = ''
    let fumbleInlineRoll = ''
    let fumblePrompt = ''
    let useNPCFumbles = true // even if core compendium isn't installed, still show correct fumble table in flavor text
    try {
      useNPCFumbles = game.settings.get('dcc-core-book', 'registerNPCFumbleTables') ?? true
    } catch {
      // Module not installed, use default (true)
    }
    let fumbleTableName = (this.isPC || !useNPCFumbles) ? 'Table 4-2: Fumbles' : getFumbleTableNameFromCritTableName(critTableName)
    let originalFumbleTableName = fumbleTableName // Preserve for navigation

    let fumbleRoll
    let fumbleResult = '' // Separate storage for navigable result
    let fumbleRollTotal = null
    let isNPCFumble = false
    const inverseLuckMod = ensurePlus((parseInt(this.system.abilities.lck.mod) * -1).toString())
    // Optional Monster Fumbles rule (DCC Yearbook #8): a monster fumbling
    // against PC(s) steps its fumble die by the highest targeted PC's Luck.
    // null (rule off / no PC target / dcc-qol active) leaves the flat NPC die.
    const monsterFumbleLuckMod = (this.isNPC && !qolHandlingCombat() && game.settings.get('dcc', 'monsterFumbles'))
      ? highestPcTargetLuckMod(options.targets)
      : null
    // Halfling two-weapon fighting (#968): a natural 1 only fumbles when both
    // hands roll one. Pair with the other hand's card this round when combat
    // says which it is; otherwise hold the fumble behind a click-to-roll prompt.
    const halflingTwoWeapon = isHalflingTwoWeaponAttack(this, weapon)
    const pairContext = halflingTwoWeapon ? twoWeaponPairContext(this, weapon) : null
    const pairPartner = findTwoWeaponPartner(pairContext)
    const { state: twoWeaponFumbleState, partnerState } = halflingTwoWeapon
      ? resolveTwoWeaponFumble(!!attackRollResult.fumble, pairPartner)
      : { state: null, partnerState: null }
    const fumbleHeld = twoWeaponFumbleState === 'held'
    const isFumble = !!attackRollResult.fumble && (!halflingTwoWeapon || twoWeaponFumbleState === 'confirmed')
    if (isFumble || fumbleHeld) {
      const fumbleDispatch = await this._rollFumble(weapon, {
        automate: automateDamageFumblesCrits && !fumbleHeld,
        luckMod,
        inverseLuckMod,
        useNPCFumbles,
        monsterFumbleLuckMod,
        fumbleTableName,
        originalFumbleTableName,
        fumbleTableOverride: weapon.system?.config?.fumbleTableOverride?.trim()
      })
      fumbleRollFormula = fumbleDispatch.fumbleRollFormula
      fumbleInlineRoll = fumbleDispatch.fumbleInlineRoll
      fumblePrompt = fumbleDispatch.fumblePrompt
      fumbleRoll = fumbleDispatch.fumbleRoll
      fumbleResult = fumbleDispatch.fumbleResult
      fumbleRollTotal = fumbleDispatch.fumbleRollTotal
      fumbleTableName = fumbleDispatch.fumbleTableName
      originalFumbleTableName = fumbleDispatch.originalFumbleTableName
      isNPCFumble = fumbleDispatch.isNPCFumble
      libFumbleResult = fumbleDispatch.libFumbleResult
      if (fumbleRoll) rolls.push(fumbleRoll)
      if (fumbleHeld) fumblePrompt = game.i18n.localize('DCC.HalflingTwoWeaponFumbleOffer')
    }

    const flags = {
      'dcc.isToHit': true,
      // Record the automation decision made here, at creation time, so viewers
      // render the card from what actually happened rather than re-deriving it
      // from their own setting (issue #783). The enhanced attack card reads this
      // to choose Roll buttons vs. resolved results consistently for everyone.
      'dcc.automated': automateDamageFumblesCrits,
      'dcc.isBackstab': options.backstab,
      'dcc.isFumble': isFumble,
      'dcc.isCrit': attackRollResult.crit,
      'dcc.isNaturalCrit': attackRollResult.naturalCrit,
      'dcc.critNeedsHit': !!attackRollResult.critNeedsHit,
      'dcc.isMelee': weapon.system?.melee
    }
    // Subdual weapon: its damage is tracked apart from hit points (#966)
    if (weapon.system?.subdual) flags['dcc.subdual'] = true
    const chargeCardNote = chargeNote(this, chargeSpeed(this))
    if (chargeCardNote) flags['dcc.chargeNote'] = chargeCardNote
    if (mountedCardNote) flags['dcc.mountedNote'] = mountedCardNote
    if (options.freeAttack) {
      const { messageId, opponent, name } = options.freeAttack
      flags['dcc.freeAttack'] = { messageId, opponent }
      flags['dcc.withdrawalNote'] = game.i18n.format('DCC.WithdrawAttackNote', { name })
    }
    // Hit/miss vs the selected target, computed here while the targets are in
    // hand (they're stripped from system data before create). Read back by the
    // enhanced attack card's hit/miss banner.
    // A target whose AC can't be read gets no verdict, so the card falls back
    // to its no-target wording — matching the unconfirmed-crit note (#978).
    const primaryTarget = options.targets?.first?.()
    const primaryTargetActor = primaryTarget?.actor
    const hitsTarget = primaryTargetActor ? attackHitsTarget(attackRollResult, primaryTargetActor) : undefined
    if (hitsTarget !== undefined) {
      flags['dcc.hasTarget'] = true
      flags['dcc.hitsTarget'] = hitsTarget
      flags['dcc.targetName'] = primaryTarget?.name ?? primaryTargetActor.name ?? ''
      // Lets a later manual damage roll find the target to auto-apply to (#992).
      if (primaryTargetActor.uuid) flags['dcc.targetUuid'] = primaryTargetActor.uuid
    }
    if (attackRollResult.libResult) {
      flags['dcc.libResult'] = attackRollResult.libResult
    }
    if (libDamageResult) {
      flags['dcc.libDamageResult'] = libDamageResult
    }
    if (libCritResult) {
      flags['dcc.libCritResult'] = libCritResult
    }
    if (libFumbleResult) {
      flags['dcc.libFumbleResult'] = libFumbleResult
    }
    if (pairContext) {
      flags['dcc.twoWeaponPair'] = { ...pairContext, fumbled: !!attackRollResult.fumble, pairedWith: pairPartner?.id ?? null }
    }
    if (twoWeaponFumbleState) {
      flags['dcc.twoWeaponFumble'] = twoWeaponFumbleState
    }
    game.dcc.FleetingLuck.updateFlags(flags, attackRollResult.roll)

    // Speaker object for the chat cards
    const speaker = ChatMessage.getSpeaker({ actor: this })

    const twoWeaponNote = twoWeaponFumbleNote(twoWeaponFumbleState)

    const messageData = {
      user: game.user.id,
      speaker,
      flavor: game.i18n.format(options.backstab ? 'DCC.BackstabRoll' : 'DCC.AttackRoll', { weapon: weapon.name }),
      flags,
      rolls,
      system: {
        actorId: this.id,
        attackRollHTML,
        damageInlineRoll,
        damagePrompt,
        damageRoll,
        damageRollFormula,
        critInlineRoll,
        critPrompt,
        critRoll,
        critRollFormula,
        critResult,
        critTableLookupHint,
        critRollTotal,
        critNeedsHitNote: attackRollResult.critNeedsHit ? game.i18n.localize('DCC.CritNeedsHitNote') : '',
        deedNeedsHitNote: attackRollResult.deedNeedsHit ? game.i18n.localize('DCC.DeedNeedsHitNote') : '',
        ...(attackRollResult.crit ? { critTableName } : {}),
        critDieOverride: weapon.system?.config?.critDieOverride,
        critTableOverride: weapon.system?.config?.critTableOverride,
        deedDieFormula,
        deedDieRoll,
        deedDieRollResult,
        deedRollSuccess,
        deedTables,
        fumbleInlineRoll,
        fumblePrompt,
        fumbleRoll,
        fumbleRollFormula,
        fumbleResult,
        fumbleRollTotal,
        fumbleTableName,
        originalFumbleTableName,
        isNPCFumble,
        hitsAc: attackRollResult.hitsAc,
        targets,
        weaponId,
        weaponName: weapon.name,
        twoWeaponNote,
        actionDiceChatLine
      }
    }

    // noinspection JSValidateJSDoc
    /**
     * A hook event that fires after an attack has been rolled but before chat message is sent
     * @function dcc.rollWeaponAttack
     * @memberof hookEvents
     * @param {object} messageData                     Data to send to the chat card
     * @param {object} data
     */
    await Hooks.callAll('dcc.rollWeaponAttack', rolls, messageData)

    // Remove non-serializable objects before creating the ChatMessage
    // In Foundry v14, system data goes through TypeDataModel validation which can't handle
    // Roll objects or Sets with circular references. This is safe for v13 as well.
    delete messageData.system.targets
    delete messageData.system.damageRoll
    delete messageData.system.critRoll
    delete messageData.system.fumbleRoll
    delete messageData.system.deedDieRoll

    const renderAttackCard = message => foundry.applications.handlebars.renderTemplate('systems/dcc/templates/chat-card-attack-result.html', { message })
    messageData.content = await renderAttackCard(messageData)

    // Output the results
    ChatMessage.applyMode(messageData, messageMode)
    const messageCreated = ChatMessage.create(messageData)

    // Pair the other hand's card with this one (#968). Fire-and-forget,
    // like the create itself; it logs its own errors.
    if (pairPartner) {
      messageCreated?.then?.(message => settleTwoWeaponPartner(pairPartner, message?.id, partnerState, system => renderAttackCard({ system })))
    }

    // Auto-apply the card's damage roll to a hit target once the card exists
    // (setting-gated; the GM reads target and amount from the card, #994).
    // Fire-and-forget — it swallows its own errors.
    messageCreated?.then?.(message => applyAutomatedCardDamage(message))

    // Friendly fire: a missed missile shot into melee may stray into an ally
    // (setting-gated). Fire-and-forget — it swallows its own errors.
    maybeFriendlyFire(this, options, attackRollResult, weapon)

    // An untrained mount that attacks may throw its rider (#973); same terms.
    maybeMountAttackPrompt(this)
  }

  /**
   * Roll a weapon attack through the lib's `makeAttackRoll`. Foundry's
   * `DCCRoll.createRoll` owns the chat render + the `dcc.modifyAttackRollTerms`
   * hook contract verbatim; after the Roll evaluates, the natural d20
   * (and deed die when present) feed the lib via a sequenced roller so
   * the lib owns the classification + `appliedModifiers` list that
   * downstream chat flags surface as `dcc.libResult`.
   *
   * D1 (Phase 3 session 15) retired the `_rollToHitLegacy` branch —
   * the Phase 3 gate (`_canRouteAttackViaAdapter`) had already reached
   * exhaustiveness at A7 (session 14), and the legacy body became dead
   * code. This is the single path now.
   *
   * @param {Object} weapon      The weapon object being used for the roll
   * @param {Object} options     Options which configure how attacks are rolled E.g. Backstab
   * @return {Object|null}       Object representing the results of the attack
   *                             roll, or `null` if the user cancelled the
   *                             roll-modifier dialog
   */
  async rollToHit (weapon, options = {}) {
    logDispatch('rollWeaponAttack', 'adapter', { weapon: weapon?.name || 'unknown' })

    const toHit = (weapon.system?.toHit ?? '').replaceAll('@ab', this.system.details.attackBonus)
    // Hoisted: `getActionDice` runs a regex/split + a side-effecting implicit
    // `config.actionDice` migration write, so compute the preset list once and
    // reuse it for all three consumers — `die` (the [0] formula), the
    // action-die term `presets`, and `buildAttackInput` (passed the [0]
    // formula below) — rather than calling it three times.
    //
    // `forAction: 'attack'` applies the soft spells-only filter (Phase 4): a
    // wizard's spells-only die is dropped from the preset list so the dialog
    // never offers it for an attack. Slot 0 is always unrestricted, so the
    // `[0].formula` default die is unaffected; off-path (master off / no derived
    // list) the filter is a no-op and the presets are byte-identical.
    let actionDicePresets = this.getActionDice({ includeUntrained: true, forAction: 'attack' })
    const actorActionDice = actionDicePresets[0].formula
    // Slot-aware presets from the live multiple-action-dice plan (issue #834
    // §3) replace the config-derived list: same dice, but labeled with slot
    // number + ready/spent state and carrying the two-weapon penalty, so the
    // dialog is a real action-die *chooser*. The untrained override stays.
    if (options._actionDicePresets?.length) {
      actionDicePresets = [
        ...options._actionDicePresets,
        { label: game.i18n.localize('DCC.Untrained'), formula: '1d10' }
      ]
    }
    // `_actionDieFormula` is the multiple-action-dice next-unspent override
    // (Phase 3), set by `_rollWeaponAttackDispatch` only for an extra die; it
    // is absent on the off-path so `die` resolves exactly as today.
    //
    // Owned weapons re-derive `system.actionDie` from the actor's
    // `attributes.actionDice.value` in `DCCItem.prepareBaseData` (post-AE
    // re-prep), so Dice Chain effects on the Action Die already reach the
    // weapon die. The actor-side fallback below fires only for weapons with
    // a blank die (e.g. synthetic weapon objects from modules); it prefers
    // the same sheet/AE-affected value, with the `config.actionDice` preset
    // as the last resort — mirroring the skill-check fallback (#813).
    let die = weapon.system?.actionDie || this.system.attributes.actionDice.value || actorActionDice
    if (options._actionDieFormula) die = options._actionDieFormula
    let critRange = parseInt(weapon.system?.critRange || this.system.details.critRange || 20)

    if (!Roll.validate(toHit)) {
      return { rolled: false, formula: toHit }
    }

    const terms = [
      {
        type: 'Die',
        label: game.i18n.localize('DCC.ActionDie'),
        formula: die,
        presets: actionDicePresets
      },
      {
        type: 'Compound',
        dieLabel: game.i18n.localize('DCC.DeedDie'),
        modifierLabel: game.i18n.localize('DCC.ToHit'),
        formula: toHit
      }
    ]

    // Session 9: thief backstab — push the Table 1-9 bonus term
    // identically to the legacy path, then surface the bonus to the
    // lib via `attackInput.bonuses` below so `libResult.total` matches
    // the Foundry Roll total.
    const backstabBonus = options.backstab
      ? (parseInt(this.system?.class?.backstab || '0') || 0)
      : 0
    if (options.backstab) {
      terms.push({
        type: 'Modifier',
        label: game.i18n.localize('DCC.Backstab'),
        presets: [],
        formula: backstabBonus
      })
    }

    // Lucky weapon (#971): the 1st-level Luck modifier with the chosen
    // kind of weapon, surfaced to the lib below like the backstab bonus
    const luckyBonus = luckyWeaponBonus(this, weapon)
    if (luckyBonus !== 0) {
      terms.push({
        type: 'Modifier',
        label: game.i18n.localize('DCC.LuckyWeapon'),
        formula: luckyBonus
      })
    }

    // Charge (#973), surfaced to the lib below like the lucky weapon
    const chargeBonus = chargeAttackBonus(this, weapon.system?.melee !== false)
    if (chargeBonus !== 0) {
      terms.push({
        type: 'Modifier',
        label: game.i18n.localize('DCC.Charge'),
        formula: chargeBonus
      })
    }

    // Mounted against an unmounted target (#973)
    const mountedBonus = mountedAttackBonus(this, weapon.system?.melee !== false, options.targets?.first?.()?.actor)
    if (mountedBonus !== 0) {
      terms.push({
        type: 'Modifier',
        label: game.i18n.localize('DCC.StatusMounted'),
        formula: mountedBonus
      })
    }

    if (this.isNPC) {
      const isMelee = weapon.system?.melee !== false
      const attackAdjustment = isMelee
        ? parseInt(this.system.details.attackHitBonus?.melee?.adjustment) || 0
        : parseInt(this.system.details.attackHitBonus?.missile?.adjustment) || 0
      if (attackAdjustment !== 0) {
        terms.push({
          type: 'Modifier',
          label: game.i18n.localize(isMelee ? 'DCC.MeleeAttackAdjustment' : 'DCC.MissileAttackAdjustment'),
          formula: attackAdjustment
        })
      }
    }

    // Situational attack bonus (issue #791): when the modifier dialog is
    // shown, always offer a flat, editable "+0" bonus term so any attacker
    // has a clear place to add a one-off bonus (e.g. +2). This matters most
    // for warriors/dwarves, whose to-hit is a deed die with no flat
    // component — without this their dialog only exposes die rows and there
    // is nowhere to type a separate attack bonus. Gated on the dialog being
    // shown so normal (non-dialog) attacks are byte-identical; the entered
    // value flows through the Foundry roll total, which is authoritative for
    // the "hits AC" result shown on the chat card.
    if (options.showModifierDialog) {
      terms.push({
        type: 'Modifier',
        label: game.i18n.localize('DCC.Bonus'),
        formula: '+0'
      })
      // Luck burn (#963), like the bonus above, is a dialog-only term whose
      // flat value lands in the authoritative Foundry roll total.
      const luckBurnTerm = buildLuckBurnTerm(this, { source: weapon.name })
      if (luckBurnTerm) terms.push(luckBurnTerm)
    }

    const termsLengthBefore = terms.length
    const proceed = Hooks.call('dcc.modifyAttackRollTerms', terms, this, weapon, options)
    if (!proceed) return
    const hookAddedTerms = terms.slice(termsLengthBefore)

    const rollOptions = Object.assign({ title: game.i18n.localize('DCC.ToHit') }, options)

    // Session 13 (A6): when the modifier dialog is shown, pass the
    // damage terms through so the user can modify both attack and
    // damage in one dialog. Legacy parity — same shape, same fields.
    // `modifiedDamageFormula` lands on `attackRoll.options` after the
    // dialog resolves; the `modifiedDamageFormula` read below picks it
    // up identically to legacy.
    if (options.showModifierDialog && weapon.system?.damage) {
      rollOptions.damageTerms = [
        {
          type: 'Compound',
          dieLabel: game.i18n.localize('DCC.DamageDie'),
          modifierLabel: game.i18n.localize('DCC.DamageModifier'),
          formula: weapon.system.damage
        }
      ]
    }

    // Cancelling the modifier dialog rejects with a `RollCancelledError`
    // (issue #867). That is the user backing out, not a failure: return
    // `null` so the caller's `if (!attackRollResult) return` bail runs and
    // no chat card is posted. Left unhandled it would unwind all the way to
    // `rollWeaponAttack`'s error boundary, which is where the spurious "The
    // Attack roll failed unexpectedly" notification came from.
    let attackRoll
    try {
      attackRoll = await game.dcc.DCCRoll.createRoll(terms, Object.assign({ critical: critRange }, this.getRollData()), rollOptions)
    } catch (err) {
      if (isRollCancellation(err)) return null
      throw err
    }
    await attackRoll.evaluate()

    const d20RollResult = attackRoll.dice[0].total

    const attackInput = buildAttackInput(this, weapon, actorActionDice)
    // The lib owns crit-range scaling (#977). Hand it the weapon's
    // d20-relative threat range unchanged plus the die Foundry actually
    // rolled — which differs from `die` when the multiple-action-dice
    // override picked an extra die, the roll dialog changed it, or a
    // `dcc.modifyAttackRollTerms` hook bumped `terms[0]` (dcc-qol / the
    // long-range penalty, d20 → d16). Scaling here as well double-scaled
    // the range: crit 20 on a long-range d16 came out as 12–16.
    const rolledFaces = attackRoll.dice[0].faces || parseInt(attackRoll.dice[0].formula?.match(/d(\d+)/)?.[1] || '')
    attackInput.actionDie = rolledFaces ? `d${rolledFaces}` : normalizeLibDie(options._actionDieFormula || terms[0]?.formula || die)
    const actionDieFaces = parseInt(attackInput.actionDie.slice(1))
    // Strict crits (the default) keep the lib's "top N faces" scaling. With
    // them off the range keeps its number — crit 20 on a d24 is 20–24 —
    // capped at the rolled die's max face so a smaller die can still crit.
    if (!game.settings.get('dcc', 'strictCriticalHits')) {
      critRange = Math.min(critRange, actionDieFaces)
      attackInput.threatRangeIsNatural = true
    }
    attackInput.threatRange = critRange
    // Two-weapon hands (Table 4-3, #996): the lib's per-hand rules are
    // applied to the result below; mirror them in the die highlight. Player
    // only, like the two-weapon die in DCCItem.prepareBaseData.
    const twoWeapon = this.type === 'Player' ? twoWeaponRules(this, weapon) : null
    let upperThreshold = attackInput.threatRangeIsNatural ? critRange : libAdjustThreatRange(critRange, actionDieFaces)
    if (twoWeapon && !twoWeapon.canCrit) upperThreshold = actionDieFaces + 1
    else if (twoWeapon?.critOnMaxOnly) upperThreshold = actionDieFaces
    attackRoll.dice[0].options.dcc = { upperThreshold }
    const bonuses = []
    if (options.backstab) {
      attackInput.isBackstab = true
      if (backstabBonus !== 0) {
        bonuses.push({
          id: 'class:backstab',
          label: game.i18n.localize('DCC.Backstab'),
          source: { type: 'class', id: 'thief' },
          category: 'inherent',
          effect: { type: 'modifier', value: backstabBonus }
        })
      }
    }
    if (luckyBonus !== 0) {
      bonuses.push({
        id: 'class:lucky-weapon',
        label: game.i18n.localize('DCC.LuckyWeapon'),
        source: { type: 'class', id: this.classId },
        category: 'inherent',
        effect: { type: 'modifier', value: luckyBonus }
      })
    }
    if (chargeBonus !== 0) {
      bonuses.push({
        id: 'maneuver:charge',
        label: game.i18n.localize('DCC.Charge'),
        source: { type: 'other', name: 'charge' },
        category: 'circumstance',
        effect: { type: 'modifier', value: chargeBonus }
      })
    }
    if (mountedBonus !== 0) {
      bonuses.push({
        id: 'maneuver:mounted',
        label: game.i18n.localize('DCC.StatusMounted'),
        source: { type: 'other', name: 'mounted' },
        category: 'circumstance',
        effect: { type: 'modifier', value: mountedBonus }
      })
    }
    const hookBonuses = hookTermsToBonuses(hookAddedTerms)
    if (hookBonuses.length > 0) bonuses.push(...hookBonuses)
    if (bonuses.length > 0) attackInput.bonuses = bonuses

    // Session 10 (A3): warrior / dwarf deed die. Foundry's Roll already
    // evaluated both the action die (`dice[0]`) and the deed die
    // (`dice[1]`); build a roller closure that hands those naturals to
    // the lib in order — `evaluateRoll` consumes the first call (action
    // die), `rollDeedDie` consumes the second.
    let deedDieRoll
    let deedDieFormula = ''
    let deedDieRollResult = ''
    const naturals = [d20RollResult]
    if (attackInput.deedDie) {
      // Gate said deedDie applies; the Foundry Roll's Compound term
      // must have produced a second dice entry. If it didn't (parser
      // regression, hook removed the deed term, lib formula change),
      // failing loud beats silently failing every deed forever.
      if (attackRoll.dice.length <= 1) {
        throw new Error(`[DCC adapter] deed-die expected on attackRoll.dice[1] but only ${attackRoll.dice.length} dice term(s) present (weapon=${weapon?.name})`)
      }
      const deedTotal = attackRoll.dice[1].total
      naturals.push(deedTotal)
      attackRoll.dice[1].options.dcc = { lowerThreshold: 2, upperThreshold: 3 }
      deedDieRollResult = deedTotal
      deedDieFormula = attackRoll.dice[1].formula
      if (!String(this.system.details.attackBonus).startsWith('+1')) {
        deedDieFormula = deedDieFormula.replace(/^1/, '')
      }
      deedDieRoll = Roll.fromTerms([attackRoll.dice[1]])
      deedDieRoll._total = deedTotal
      deedDieRoll._evaluated = true
    }
    // Throw on over-consumption rather than silently feeding 0 — a future
    // lib that adds a third internal roll would otherwise silently get a
    // nat-1 (deterministic fumble) and `warnIfDivergent` might miss it
    // if the totals coincidentally agree.
    const makeSequencedRoller = () => {
      let rollerIdx = 0
      return () => {
        if (rollerIdx >= naturals.length) {
          throw new Error(`[DCC adapter] sequencedRoller exhausted: lib requested ${rollerIdx + 1} rolls, ${naturals.length} natural(s) available (weapon=${weapon?.name})`)
        }
        return naturals[rollerIdx++]
      }
    }
    let libResult = libMakeAttackRoll(attackInput, makeSequencedRoller())

    // `hookTermsToBonuses` silently drops dice-bearing hook terms
    // (documented in `attack-input.mjs`), so divergence here is
    // expected when a hook injects a bonus die (e.g. dcc-qol's
    // stressful-range `-1d2`). Warn so the case is visible rather
    // than hidden in chat flags — and so a genuine lib-version
    // regression shows up immediately.
    warnIfDivergent('rollToHit', attackRoll.total, libResult.total, { weapon: weapon?.name })

    // Hit vs the primary target's AC (#978). The lib only lets a threat-range
    // roll or a backstab crit when the attack hits, and it can only judge
    // that with `targetAC`. The Foundry total is authoritative — it carries
    // roll-dialog edits and dice-bearing hook terms the lib never sees — so
    // any gap is folded in as a bonus before the lib compares against AC.
    const targetAC = parseInt(options.targets?.first?.()?.actor?.system?.attributes?.ac?.value)
    if (Number.isFinite(targetAC)) {
      const gap = attackRoll.total - libResult.total
      if (gap !== 0) {
        attackInput.bonuses = [...(attackInput.bonuses || []), {
          id: 'roll:unmodeled',
          label: game.i18n.localize('DCC.Bonus'),
          source: { type: 'other', name: 'roll' },
          category: 'circumstance',
          effect: { type: 'modifier', value: gap }
        }]
      }
      attackInput.targetAC = targetAC
      libResult = libMakeAttackRoll(attackInput, makeSequencedRoller())
    }
    if (twoWeapon) applyTwoWeaponHandRules(libResult, twoWeapon.config, twoWeapon.hand, attackInput.targetAC)

    const fumble = libResult.isFumble
    const crit = !fumble && libResult.isCriticalThreat
    // A natural max on the die always hits, whatever the AC — except the
    // Agl 16-17 two-weapon primary, whose max must still beat AC.
    const autoHit = d20RollResult === actionDieFaces && !twoWeapon?.noAutoHit
    // With no target AC the lib can't confirm a threat-range or backstab
    // crit, so the crit still rolls but the card notes that it only counts
    // if the attack hits.
    const critNeedsHit = crit && libResult.isHit === undefined && !autoHit
    // A backstab hit auto-crits, but only a roll in the threat range is a
    // natural crit — `dcc.isNaturalCrit` drives Fleeting Luck, which must
    // not be awarded for backstab auto-crits (#530, #938) or for a crit
    // that isn't confirmed yet (#978).
    const naturalCrit = crit && libResult.critSource !== 'backstab-auto' && !critNeedsHit
    // A Mighty Deed needs a 3+ on the deed die AND a hit (#1018). The lib
    // folds the hit verdict into `deedSuccess`; like a crit, a deed with no
    // target AC still shows but carries a note that it needs the attack to hit.
    const deedSucceed = !!libResult.deedSuccess
    const deedNeedsHit = deedSucceed && libResult.isHit === undefined && !autoHit

    const modifiedDamageFormula = attackRoll.options?.modifiedDamageFormula

    // Remember the deed die for @ab/@mab/@mad/@rab/@rad and useDeed skills (#1041)
    if (deedDieRollResult !== '') {
      await this.rememberDeedDie(deedDieRollResult)
    }

    return {
      d20RollResult,
      deedDieFormula,
      deedDieRollResult,
      deedDieRoll,
      deedSucceed,
      deedNeedsHit,
      autoHit,
      crit,
      critNeedsHit,
      formula: game.dcc.DCCRoll.cleanFormula(attackRoll.terms),
      fumble,
      hitsAc: attackRoll.total,
      hitsTarget: libResult.isHit,
      naturalCrit,
      roll: attackRoll,
      rolled: true,
      weaponDamageFormula: modifiedDamageFormula || weapon.system?.damage || weapon.damage,
      libResult: {
        die: attackInput.actionDie,
        natural: d20RollResult,
        total: libResult.total,
        totalBonus: libResult.totalBonus,
        isHit: libResult.isHit,
        isCriticalThreat: libResult.isCriticalThreat,
        critSource: libResult.critSource,
        isFumble: libResult.isFumble,
        modifiers: libResult.appliedModifiers,
        bonuses: attackInput.bonuses || [],
        deedDie: attackInput.deedDie,
        deedNatural: libResult.deedRoll?.natural,
        deedSuccess: libResult.deedSuccess,
        isTwoWeaponPrimary: !!weapon.system?.twoWeaponPrimary,
        isTwoWeaponSecondary: !!weapon.system?.twoWeaponSecondary
      }
    }
  }

  /**
   * Damage-roll route. Single path after Phase 3 session 19 (D2 damage
   * retirement): the gate is exhaustive thanks to multi-type /
   * dice-bearing / cursed support plus passthrough fallback for
   * unparseable formulas.
   *
   * Rendering branches on whether the formula has per-term flavors
   * (`1d6[fire]+1d6[cold]`):
   *   - Per-term flavor → native `new Roll` so Foundry preserves the
   *     per-term labels in the chat breakdown (matches legacy's
   *     `hasPerTermFlavors` branch).
   *   - Otherwise → `DCCRoll.createRoll` with a Compound term, peeling
   *     any single trailing `[flavor]` off the formula.
   *
   * After evaluation, `_buildLibDamageResult` structures the input for
   * the lib (multi-type split, dice-bearing magic-bonus strip, cursed
   * flat negative, or simple flat) or falls back to a lossless
   * passthrough. Foundry remains authoritative for the displayed total
   * + chat anchor — `libDamageResult` only populates `dcc.libDamageResult`
   * on chat flags. Both the lib and Foundry apply the DCC min-1 damage
   * floor, so `libDamageResult.total` already matches the displayed
   * total (the lib leaves `baseDamage` / `modifierDamage` raw, so they
   * won't sum to a floored `total`).
   *
   * @param {Object} weapon
   * @param {string} damageRollFormula
   * @param {Object} options
   * @private
   */
  async _rollDamage (weapon, damageRollFormula, options = {}) {
    logDispatch('rollDamage', 'adapter', { weapon: weapon?.name || 'unknown' })

    const hasPerTermFlavors = /\d+d\d+\[/.test(damageRollFormula)

    let damageRoll
    if (hasPerTermFlavors) {
      damageRoll = new Roll(damageRollFormula, this.getRollData())
      await damageRoll.evaluate()
    } else {
      const { formula: peeledFormula, flavor } = peelTrailingFlavor(damageRollFormula)
      damageRoll = game.dcc.DCCRoll.createRoll([
        {
          type: 'Compound',
          dieLabel: game.i18n.localize('DCC.Damage'),
          flavor,
          formula: peeledFormula
        }
      ])
      await damageRoll.evaluate()
    }
    foundry.utils.mergeObject(damageRoll.options, { 'dcc.isDamageRoll': true })
    // Lets the apply-damage paths track it apart from hit points (#966)
    if (weapon?.system?.subdual) foundry.utils.mergeObject(damageRoll.options, { 'dcc.subdual': true })
    if (damageRoll.total < 1) {
      damageRoll._total = 1
    }

    const libDamageResult = this._buildLibDamageResult(weapon, damageRollFormula, damageRoll, options)

    let damageInlineRoll = damageRoll.toAnchor({
      classes: ['damage-applyable', 'inline-dsn-hidden'],
      dataset: { damage: damageRoll.total }
    }).outerHTML

    const damageBreakdown = buildDamageBreakdown(damageRoll)
    if (damageBreakdown) {
      damageInlineRoll += ` <span class="damage-breakdown">(${damageBreakdown})</span>`
    }

    return {
      damageRoll,
      damageInlineRoll,
      damagePrompt: game.i18n.localize('DCC.Damage'),
      libDamageResult
    }
  }

  /**
   * Build a lib-native `libDamageResult` from a Foundry-evaluated
   * damage Roll. Routes the raw formula + weapon through the
   * appropriate structurer (multi-type, dice-bearing magic, simple
   * flat) and feeds a sequenced-natural roller into the lib's
   * `rollDamage`. Falls back to a passthrough shape when no
   * structurer can digest the inputs.
   *
   * @private
   */
  _buildLibDamageResult (weapon, damageRollFormula, damageRoll, options) {
    const structured = this._structureDamageInput(weapon, damageRollFormula, options)
    if (!structured) return buildPassthroughDamageResult(damageRoll)

    // Sequence the naturals from Foundry's evaluated dice so the lib's
    // evaluateRoll calls (one per extraDamageDice term, plus the base)
    // line up with what Foundry rolled. For single-die formulas,
    // `naturals` has one entry and the closure returns it once.
    const naturals = damageRoll.dice.map(d => d?.total ?? 0)
    let idx = 0
    const sequencedRoller = () => naturals[idx++] ?? 0

    const libResult = libRollDamage(structured, sequencedRoller)

    // Both sides apply the DCC min-1 damage floor: Foundry clamps
    // `damageRoll.total` at 1 above, and the lib clamps its own `total`
    // (`combat/damage.js`: `Math.max(1, baseDamage + modifierDamage)`).
    // So `libResult.total` already matches the displayed total — the
    // `Math.max(1, …)` here is belt-and-suspenders against a future lib
    // that drops its floor. Note the lib leaves `baseDamage` /
    // `modifierDamage` raw, so on a floored hit they won't sum to the
    // clamped `total`; that is the lib's deliberate shape.
    warnIfDivergent('rollDamage', damageRoll.total, Math.max(1, libResult.total), { weapon: weapon?.name })

    return {
      damageDie: libResult.roll.formula,
      natural: naturals[0] ?? null,
      baseDamage: libResult.baseDamage,
      modifierDamage: libResult.modifierDamage,
      total: libResult.total,
      breakdown: libResult.breakdown
    }
  }

  /**
   * Choose a parsing strategy for a Foundry damage formula + weapon and
   * return a lib `DamageInput`, or `null` when no strategy applies and
   * the caller should fall back to the passthrough shape.
   *
   * Strategies tried in order:
   *   1. Multi-type per-term flavor formula (`1d6[fire]+1d6[cold]`) →
   *      `parseMultiTypeFormula` splits into base + extras. The base
   *      term's flavor is dropped (lib breakdown hardcodes
   *      `source: 'weapon'`); Foundry's chat render preserves it.
   *   2. Simple formula + dice-bearing magic bonus (`damageWeaponBonus:
   *      '+1d4'`) → strip the suffix item.js appended, parse the base
   *      via `parseDamageFormula`, feed the dice as `extraDamageDice[]`.
   *   3. Simple formula + flat magic bonus (positive = magic, negative
   *      = cursed) → `parseDamageFormula` + `buildDamageInput` with
   *      `magicBonus`.
   *   4. Simple formula, non-magical → same as 3 with `magicBonus: 0`.
   *
   * @private
   */
  _structureDamageInput (weapon, damageRollFormula, options) {
    if (/\d+d\d+\[/.test(damageRollFormula)) {
      const parsed = parseMultiTypeFormula(damageRollFormula)
      if (!parsed) return null
      const input = {
        damageDie: parsed.base.die,
        diceCount: parsed.base.diceCount,
        strengthModifier: parsed.modifier || 0
      }
      if (parsed.extras.length > 0) {
        input.extraDamageDice = parsed.extras.map(e => {
          const entry = { count: e.count, die: e.die }
          if (e.flavor !== undefined) {
            entry.flavor = e.flavor
            entry.source = e.flavor
          }
          return entry
        })
      }
      return input
    }

    const { formula: peeledFormula } = peelTrailingFlavor(damageRollFormula)

    const magic = parseWeaponMagicBonus(weapon)
    let baseFormula = peeledFormula
    let extraFromMagic = null
    let flatMagicBonus = 0

    if (magic === null) return null
    if (magic.kind === 'dice') {
      // item.js concatenates the raw damageWeaponBonus onto the derived
      // damage formula verbatim for dice-bearing bonuses. Strip that
      // exact suffix so the remaining formula parses via parseDamageFormula.
      const raw = weapon.system.damageWeaponBonus.trim()
      const suffix = /^[+-]/.test(raw) ? raw : `+${raw}`
      if (peeledFormula.endsWith(suffix)) {
        baseFormula = peeledFormula.slice(0, peeledFormula.length - suffix.length)
      } else if (peeledFormula.endsWith(raw)) {
        baseFormula = peeledFormula.slice(0, peeledFormula.length - raw.length)
      }
      const entry = { count: magic.count, die: magic.die, source: 'magic' }
      if (magic.flavor !== undefined) {
        entry.flavor = magic.flavor
        entry.source = magic.flavor
      }
      extraFromMagic = entry
    } else if (magic.kind === 'flat') {
      flatMagicBonus = magic.value
    }

    const parsed = parseDamageFormula(baseFormula)
    if (!parsed) return null

    const input = buildDamageInput(parsed, {
      npcDamageAdjustment: options.npcDamageAdjustment,
      magicBonus: flatMagicBonus
    })
    if (extraFromMagic) {
      input.extraDamageDice = [extraFromMagic]
    }
    return input
  }

  /**
   * Crit-finisher route. Builds the Foundry Roll (when `automate` is on),
   * feeds the natural die into the lib's `rollCritical`, and returns the
   * chat-ready shape for `rollWeaponAttack` to stitch into the message.
   *
   * With `automate` off, no Roll is evaluated — the caller renders an
   * inline `[[/r ...]]` template the user clicks to roll manually. No
   * `libCritResult` is produced in that mode (nothing rolled to feed the
   * lib). Otherwise the lib owns classification + total that surface as
   * `dcc.libCritResult` on the chat flags.
   *
   * D2 (Phase 3 session 16) retired the `_rollCriticalLegacy` branch
   * when the crit gate went exhaustive — the `!automate` path was the
   * only remaining non-adapter case and it had no lib work to do, so it
   * folded into this body directly.
   *
   * @param {Object} weapon
   * @param {{automate: boolean, luckMod: string, critTableName: string}} ctx
   * @private
   */
  async _rollCritical (weapon, ctx) {
    logDispatch('rollCritical', 'adapter', { weapon: weapon?.name || 'unknown' })

    const { automate, luckMod, defenderLuckMod = 0, critTableName } = ctx
    const critDie = weapon.system?.critDie || this.system.attributes.critical?.die || '1d10'
    // A defending PC's Luck is subtracted from the monster's crit roll (RAW):
    // +Luck lowers the result, -Luck raises it.
    const defenderLuckTerm = defenderLuckMod ? ensurePlus((-defenderLuckMod).toString(), false) : ''
    const baseCritFormula = `${critDie}${luckMod}${defenderLuckTerm}`
    // Extra crit adjustment from Active Effects (#1079, e.g. Warrior's Arm),
    // flavored so chat shows where the term comes from.
    const critAdjustment = parseInt(this.system.attributes.critical?.otherMod) || 0
    const critAdjustmentLabel = game.i18n.localize('DCC.CritAdjustment')
    const critAdjustmentFormula = critAdjustment ? ensurePlus(critAdjustment.toString()) : ''
    const critRollFormula = critAdjustment
      ? `${baseCritFormula}${critAdjustmentFormula}[${critAdjustmentLabel}]`
      : baseCritFormula
    const criticalText = game.i18n.localize('DCC.Critical')
    const critTableText = game.i18n.localize('DCC.CritTable')
    const critTableDisplayText = `${critTableText} ${critTableName}`
    const critTableLink = await getCritTableLink(critTableName, critTableDisplayText)

    if (!automate) {
      const critInlineRoll = await TextEditor.enrichHTML(`[[/r ${critRollFormula} # ${criticalText} (${critTableDisplayText})]] <span style="white-space:nowrap">(${critTableLink})</span>`)
      return {
        critRollFormula,
        critInlineRoll,
        critPrompt: game.i18n.localize('DCC.RollCritical'),
        critRoll: undefined,
        critResult: '',
        critTableLookupHint: '',
        critRollTotal: null
      }
    }

    const critPrompt = criticalText
    const critTerms = [
      {
        type: 'Compound',
        dieLabel: criticalText,
        formula: baseCritFormula
      }
    ]
    if (critAdjustment) {
      critTerms.push({
        type: 'Modifier',
        label: critAdjustmentLabel,
        formula: critAdjustmentFormula,
        flavor: critAdjustmentLabel
      })
    }
    const critRoll = game.dcc.DCCRoll.createRoll(critTerms)
    await critRoll.evaluate()
    foundry.utils.mergeObject(critRoll.options, { 'dcc.isCritRoll': true })
    const critRollTotal = critRoll.total

    const naturalCrit = critRoll.dice[0]?.total ?? critRoll.total
    const critInput = buildCriticalInput({
      critDie,
      luckModifier: parseInt(this.system.abilities.lck.mod) || 0,
      defenderLuckModifier: defenderLuckMod,
      critAdjustment,
      critTableName
    })
    const libResult = libRollCritical(critInput, () => naturalCrit)

    warnIfDivergent('rollCritical', critRoll.total, libResult.total, { weapon: weapon?.name })

    let critResult = ''
    let critTableLookupHint = ''
    const critResultObj = await getCritTableResult(critRoll, `Crit Table ${critTableName}`)
    if (critResultObj) {
      critResult = await TextEditor.enrichHTML(addDamageFlavorToRolls(critResultObj.description))
    } else {
      // No crit table available (e.g. the core book module is disabled).
      // Don't fail silently and don't complain about the missing module —
      // the rolled total is shown in the crit anchor above; just point the
      // user at the table to look up by hand in their physical rulebook.
      critTableLookupHint = game.i18n.format('DCC.CritTableLookupHint', { table: critTableDisplayText })
    }
    const critResultPrompt = game.i18n.localize('DCC.CritResult')
    const critRollAnchor = critRoll.toAnchor({ classes: ['inline-dsn-hidden'], dataset: { damage: critRoll.total } }).outerHTML
    const critInlineRoll = await TextEditor.enrichHTML(`${critResultPrompt} ${critRollAnchor} <span style="white-space:nowrap">(${critTableLink})</span>`)

    return {
      critRollFormula,
      critInlineRoll,
      critPrompt,
      critRoll,
      critResult,
      critTableLookupHint,
      critRollTotal,
      libCritResult: {
        critDie: libResult.roll.formula,
        natural: naturalCrit,
        total: libResult.total,
        critTable: libResult.critTable,
        modifiers: libResult.roll.modifiers
      }
    }
  }

  /**
   * Fumble-finisher route. Builds the Foundry Roll (when `automate` is
   * on), feeds the natural die into the lib's `rollFumble`, and returns
   * the chat-ready shape for `rollWeaponAttack` to stitch into the
   * message.
   *
   * With `automate` off, no Roll is evaluated — the caller renders an
   * inline `[[/r ...]]` template the user clicks to roll manually. No
   * `libFumbleResult` is produced in that mode. Otherwise the lib owns
   * the result that surfaces as `dcc.libFumbleResult` on the chat flags.
   *
   * D2 (Phase 3 session 16) retired the `_rollFumbleLegacy` branch when
   * the fumble gate went exhaustive — same rationale as the crit route
   * above.
   *
   * @param {Object} weapon
   * @param {Object} ctx
   * @private
   */
  async _rollFumble (weapon, ctx) {
    logDispatch('rollFumble', 'adapter', { weapon: weapon?.name || 'unknown' })

    const { automate, inverseLuckMod, useNPCFumbles, monsterFumbleLuckMod = null, fumbleTableOverride } = ctx
    let fumbleTableName = ctx.fumbleTableName
    let originalFumbleTableName = ctx.originalFumbleTableName
    // A weapon's fumble table override (#1110) changes only the table: the
    // fumble die, Luck and fumble adjustments stay as they are. A name that
    // matches no table is ignored, so the fumble uses the normal table.
    const overrideTable = fumbleTableOverride ? await findRollTableByName(fumbleTableOverride) : null
    if (overrideTable) {
      fumbleTableName = originalFumbleTableName = fumbleTableOverride
    } else if (fumbleTableOverride) {
      console.warn(`DCC | Fumble table override "${fumbleTableOverride}" on ${weapon?.name} not found, using the normal fumble table`)
    }
    // NPC fumble die: flat 1d10, or — under the optional Monster Fumbles rule
    // (Yearbook #8) — stepped along the dice chain by the targeted PC's Luck.
    const npcFumbleDie = monsterFumbleLuckMod !== null ? getMonsterFumbleDie(monsterFumbleLuckMod) : '1d10'
    // The NPC fumble tables ignore the roller's Luck, so they also ignore the
    // fumble adjustment and the Luck passed to the lib below.
    const npcFumbleTable = this.isNPC && useNPCFumbles
    // Extra fumble adjustment from Active Effects (#1079, e.g. The Broken
    // Star). Luck-style sign: positive = better, so it is subtracted.
    const fumbleAdjustment = npcFumbleTable ? 0 : (parseInt(this.system.attributes.fumble?.otherMod) || 0)
    const fumbleAdjustmentLabel = game.i18n.localize('DCC.FumbleAdjustment')
    const fumbleAdjustmentFormula = fumbleAdjustment ? ensurePlus((-fumbleAdjustment).toString()) : ''
    const baseFumbleFormula = npcFumbleTable ? npcFumbleDie : `${this.system.attributes.fumble.die}${inverseLuckMod}`
    const fumbleRollFormula = fumbleAdjustment
      ? `${baseFumbleFormula}${fumbleAdjustmentFormula}[${fumbleAdjustmentLabel}]`
      : baseFumbleFormula

    if (!automate) {
      const fumbleInlineRoll = await TextEditor.enrichHTML(`[[/r ${fumbleRollFormula} # Fumble (${fumbleTableName})]] (${fumbleTableName})`)
      return {
        fumbleRollFormula,
        fumbleInlineRoll,
        fumblePrompt: game.i18n.localize('DCC.RollFumble'),
        fumbleRoll: undefined,
        fumbleResult: '',
        fumbleRollTotal: null,
        fumbleTableName,
        originalFumbleTableName,
        isNPCFumble: false
      }
    }

    const fumblePrompt = game.i18n.localize('DCC.Fumble')
    const fumbleTerms = [
      {
        type: 'Compound',
        dieLabel: fumblePrompt,
        formula: baseFumbleFormula
      }
    ]
    if (fumbleAdjustment) {
      fumbleTerms.push({
        type: 'Modifier',
        label: fumbleAdjustmentLabel,
        formula: fumbleAdjustmentFormula,
        flavor: fumbleAdjustmentLabel
      })
    }
    const fumbleRoll = game.dcc.DCCRoll.createRoll(fumbleTerms)
    await fumbleRoll.evaluate()
    foundry.utils.mergeObject(fumbleRoll.options, { 'dcc.isFumbleRoll': true })
    const fumbleRollTotal = fumbleRoll.total

    const naturalFumble = fumbleRoll.dice[0]?.total ?? fumbleRoll.total
    const fumbleDie = npcFumbleTable ? npcFumbleDie : this.system.attributes.fumble.die
    const fumbleInput = buildFumbleInput({
      fumbleDie,
      luckModifier: npcFumbleTable ? 0 : (parseInt(this.system.abilities.lck.mod) || 0),
      fumbleAdjustment
    })
    const libResult = libRollFumble(fumbleInput, () => naturalFumble)

    // The lib floors a fumble at 0; the table lookup reads the lowest row.
    warnIfDivergent('rollFumble', Math.max(0, fumbleRoll.total), libResult.total, { weapon: weapon?.name })

    let isNPCFumble = false
    let fumbleResultObj
    if (overrideTable) {
      // A total past either end of a custom table reads its end row. One in a
      // gap has no result: keep the table's name on the card and say so.
      fumbleResultObj = getTableRowsForTotal(overrideTable, fumbleRoll.total)[0] ||
        { parent: overrideTable, description: game.i18n.format('DCC.FumbleNoResult', { total: fumbleRoll.total }) }
    } else if (this.isPC || !useNPCFumbles) {
      fumbleResultObj = await getFumbleTableResult(fumbleRoll)
    } else {
      isNPCFumble = true
      fumbleResultObj = await getNPCFumbleTableResult(fumbleRoll, originalFumbleTableName)
    }
    let fumbleResult = ''
    if (fumbleResultObj) {
      fumbleTableName = `${fumbleResultObj?.parent?.link}:<br>`.replace('Fumble Table ', '').replace('Crit/', '')
      fumbleResult = await TextEditor.enrichHTML(addDamageFlavorToRolls(fumbleResultObj.description))
    }
    const onPrep = game.i18n.localize('DCC.on')
    const fumbleRollAnchor = fumbleRoll.toAnchor({ classes: ['inline-dsn-hidden'], dataset: { damage: fumbleRoll.total } }).outerHTML
    const fumbleInlineRoll = await TextEditor.enrichHTML(`${fumbleRollAnchor} ${onPrep} ${fumbleTableName}`)

    return {
      fumbleRollFormula,
      fumbleInlineRoll,
      fumblePrompt,
      fumbleRoll,
      fumbleResult,
      fumbleRollTotal,
      fumbleTableName,
      originalFumbleTableName,
      isNPCFumble,
      libFumbleResult: {
        fumbleDie: libResult.fumbleDie,
        natural: naturalFumble,
        total: libResult.total,
        modifiers: libResult.roll.modifiers
      }
    }
  }

  /**
   * The defending PC's Luck modifier against this monster's critical hit, which
   * always alters the crit (RAW). Only when this actor is an NPC, the rule's
   * automation is on, and dcc-qol isn't driving combat.
   *
   * @param {Iterable<{actor?: object}>} targets - the targeted tokens
   * @returns {number} the highest targeted PC's Luck modifier, or 0
   * @private
   */
  _defenderLuckMod (targets) {
    if (!this.isNPC || qolHandlingCombat() || !game.settings.get('dcc', 'playerLuckVsMonsterCrits')) return 0
    return highestPcTargetLuckMod(targets) ?? 0
  }

  /**
   * Roll a Critical Hit
   * Called from sheet and macros
   * @param {Object} options     Options which configure how attacks are rolled E.g. Backstab
   */
  async rollCritical (options = {}) {
    // Construct the terms
    const terms = [
      {
        type: 'Die',
        formula: options.critDieOverride || this.system.attributes.critical?.die || '1d10'
      },
      {
        type: 'Modifier',
        label: game.i18n.localize('DCC.AbilityLck'),
        formula: ensurePlus(this.system.abilities.lck.mod)
      }
    ]
    const defenderLuckMod = this._defenderLuckMod(game.user.targets)
    if (defenderLuckMod) {
      const defenderLuckLabel = game.i18n.localize('DCC.TargetLuck')
      terms.push({
        type: 'Modifier',
        label: defenderLuckLabel,
        formula: ensurePlus((-defenderLuckMod).toString()),
        flavor: defenderLuckLabel
      })
    }
    // Extra crit adjustment from Active Effects (#1079, e.g. Warrior's Arm)
    const critAdjustment = parseInt(this.system.attributes.critical?.otherMod) || 0
    if (critAdjustment) {
      const critAdjustmentLabel = game.i18n.localize('DCC.CritAdjustment')
      terms.push({
        type: 'Modifier',
        label: critAdjustmentLabel,
        formula: ensurePlus(critAdjustment.toString()),
        flavor: critAdjustmentLabel
      })
    }

    const critRoll = await rollOrNullOnCancel(game.dcc.DCCRoll.createRoll(terms, this.getRollData(), options))
    if (!critRoll) return // Dialog cancelled — post no crit card
    await critRoll.evaluate()
    const critRollFormula = critRoll.formula
    const critPrompt = game.i18n.localize('DCC.Critical')

    const critTableName = this.system.attributes.critical?.table
    const critResultObj = await getCritTableResult(critRoll, `Crit Table ${critTableName}`)
    let critResult = ''
    if (critResultObj) {
      critResult = await TextEditor.enrichHTML(addDamageFlavorToRolls(critResultObj.description))
    }

    foundry.utils.mergeObject(critRoll.options, { 'dcc.isCritRoll': true })

    // Speaker object for the chat cards
    const speaker = ChatMessage.getSpeaker({ actor: this })

    const messageData = {
      user: game.user.id,
      speaker,
      flavor: game.i18n.format('DCC.CritDie'),
      flags: {
        'dcc.isCrit': true,
        'dcc.isNaturalCrit': true
      },
      rolls: [critRoll],
      system: {
        actorId: this.id,
        critPrompt,
        critResult,
        critRollFormula,
        critRollTotal: critRoll.total,
        critTableName,
        critInlineRoll: critResult
      }
    }

    // Note: critRoll is already in rolls array, no need to include in system data
    // Roll objects in system data can cause issues with Foundry v14's TypeDataModel
    ChatMessage.create(messageData)
  }
}
