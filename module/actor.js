/* global Actor, ChatMessage, CONFIG, CONST, game, ui, foundry */
// noinspection JSUnresolvedReference

import { logAbilityChange } from './ability-score-log.js'
import DCCActorLevelChange from './actor-level-change.js'
import { ActiveEffectsMixin } from './actor/active-effects-mixin.mjs'
import { DerivedStatsMixin } from './actor/derived-stats-mixin.mjs'
import { xpProgress } from './actor/xp-progress.mjs'
import { RollDataMixin } from './actor/roll-data-mixin.mjs'
import { RollsSpellMixin } from './actor/rolls-spell-mixin.mjs'
import { RollsWeaponMixin } from './actor/rolls-weapon-mixin.mjs'
import { RollsCheckMixin } from './actor/rolls-check-mixin.mjs'
import { RollsSkillMixin } from './actor/rolls-skill-mixin.mjs'
import { getHealingFromRest, increaseDisapprovalRange, parseActionDice } from './vendor/dcc-core-lib/index.js'
import { levelZeroSheetUpdate } from './level-zero-sheet.mjs'
import { strayElfDetectSecretDoorsReset } from './stray-elf-detect-secret-doors.mjs'
import { resolveDisapprovalRoll } from './adapter/disapproval.mjs'
import { disapprovalDieFaces } from './adapter/disapproval-traits.mjs'
import { multipleActionDiceEnabled } from './action-dice-tracker.mjs'
import { isRollCancellation, rollOrNullOnCancel } from './roll-cancellation.mjs'
import { getClassTrait } from './extension-api.mjs'

// noinspection JSUnusedGlobalSymbols
/**
 * Extend the base Actor entity by defining a custom roll data structure.
 * @extends {Actor}
 */
class DCCActor extends RollsSkillMixin(RollsCheckMixin(RollsWeaponMixin(RollsSpellMixin(RollDataMixin(DerivedStatsMixin(ActiveEffectsMixin(Actor))))))) {
  /**
   * Canonical lowercase class identifier for this actor, or `null` if
   * `system.details.sheetClass` is empty. Use this for class dispatch
   * (e.g. `actor.classId === 'halfling'`) instead of comparing the
   * raw `sheetClass` field, which stores the capitalized sheet label
   * and may shift form when the lib's `Character.classId` projection
   * lands in a later phase.
   * @returns {string | null}
   */
  get classId () {
    const sheetClass = this.system?.details?.sheetClass
    return typeof sheetClass === 'string' && sheetClass.length > 0
      ? sheetClass.toLowerCase()
      : null
  }

  /** @override */
  async _preCreate (data, options, user) {
    const allowed = await super._preCreate(data, options, user)
    if (allowed === false) return false
    // Pregens and adventure actors exported while the elf schema mixin
    // shipped carry the elf's Heightened Senses whatever their class
    // (#1000); imports skip the world migration, so reset them here.
    if (this.type === 'Player') {
      const reset = strayElfDetectSecretDoorsReset(
        this._source.system?.skills?.detectSecretDoors,
        this._source.system?.details?.sheetClass
      )
      if (reset) this.updateSource({ 'system.skills.detectSecretDoors': reset })
      const levelZeroSheet = levelZeroSheetUpdate(this._source)
      if (levelZeroSheet) this.updateSource(levelZeroSheet)
    }
  }

  /** @override */
  prepareBaseData () {
    super.prepareBaseData()

    this.isNPC = (this.type === 'NPC')
    this.isPC = (this.type === 'Player')

    // Ensure HP values are numbers
    if (this.system.attributes?.hp) {
      if (this.system.attributes.hp.max !== undefined) {
        this.system.attributes.hp.max = Number(this.system.attributes.hp.max) || 0
      }
      if (this.system.attributes.hp.value !== undefined) {
        this.system.attributes.hp.value = Number(this.system.attributes.hp.value) || 0
      }
    }

    // Ability modifiers
    this.computeAbilityModifiers()

    // Get configuration data
    const config = this._getConfig()
    const data = this.system

    // Set NPC computations to manual
    if (this.isNPC) {
      this.system.config.computeAC = false
      this.system.config.computeSpeed = false
      this.system.config.computeCheckPenalty = false
      this.system.config.computeMeleeAndMissileAttackAndDamage = false
    }

    // Cap level if required
    if (config.maxLevel) {
      data.details.level.value = Math.max(0, Math.min(data.details.level.value, parseInt(config.maxLevel)))
    }

    // Determine the correct fumble die and check penalty to use based on armor
    let fumbleDieRank = 0
    let fumbleDie = '1d4'
    let checkPenalty = 0
    if (this.itemTypes?.armor) {
      for (const armorItem of this.itemTypes.armor) {
        if (armorItem.system.equipped) {
          try {
            checkPenalty += parseInt(armorItem.system.checkPenalty || 0)
            const expression = armorItem.system.fumbleDie
            const rank = game.dcc.DiceChain.rankDiceExpression(expression)
            if (rank > fumbleDieRank) {
              fumbleDieRank = rank
              fumbleDie = expression
            }
          } catch (err) {
            // Ignore bad fumble die expressions
          }
        }
      }
    }
    data.attributes.fumble = foundry.utils.mergeObject(
      data.attributes.fumble || {},
      { die: fumbleDie }
    )
    if (data.config.computeCheckPenalty) {
      data.attributes.ac.checkPenalty = checkPenalty
    }

    // Compute derived values in prepareBaseData so items can access them during their preparation.
    // These will be called again in prepareDerivedData to update with any active effect
    // modifications to ability modifiers.
    if (config.computeMeleeAndMissileAttackAndDamage) {
      this.computeMeleeAndMissileAttackAndDamage()
    }

    // Compute spell check for PCs so spell items can inherit it
    if (this.isPC) {
      this.computeSpellCheck()
    }

    // Compute initiative for PCs so weapon items can access it
    if (this.isPC && config.computeInitiative) {
      this.computeInitiative(config)
    }
  }

  /**
   * Compute the displayed Speed from its component parts.
   *
   * Kept as a pure static so the arithmetic is unit-testable without a full
   * actor prepare cycle (see __tests__/speed-compute.test.js).
   *
   * value = base + manual modifier + armor penalty + active-effect delta,
   * where the active-effect delta is the difference between the post-effect
   * in-memory value and the persisted (`_source`) value. Deriving the delta
   * from `_source` — rather than from baseSpeed — is what lets Config edits to
   * Base Speed reach the sheet (#739); the previous implementation used
   * `currentValue - baseSpeed`, which cancelled baseSpeed entirely.
   *
   * @param {object} parts
   * @param {number|string} parts.base          Configured base speed
   * @param {number|string} parts.otherMod      Manual flat modifier
   * @param {number|string} parts.armorPenalty  Summed armor speed penalty
   * @param {number|string} parts.currentValue  In-memory (post-effect) value
   * @param {number|string} parts.sourceValue   Persisted (pre-effect) value
   * @returns {number} The computed speed value
   */
  static computeSpeedValue ({ base, otherMod, armorPenalty, currentValue, sourceValue } = {}) {
    const baseSpeed = parseInt(base) || 0
    const mod = parseInt(otherMod) || 0
    const penalty = parseInt(armorPenalty) || 0
    const current = parseInt(currentValue)
    const source = parseInt(sourceValue)
    const aeModifier = (isNaN(current) || isNaN(source)) ? 0 : current - source
    return baseSpeed + mod + penalty + aeModifier
  }

  /**
   * Apply class traits that set skill values (#998): the elf's (or any
   * class with `detectSecretDoorsBonus`) Detect Secret Doors bonus.
   */
  applyClassSkillTraits () {
    const detectSecretDoorsBonus = getClassTrait(this, 'detectSecretDoorsBonus')
    if (detectSecretDoorsBonus && this.system.skills?.detectSecretDoors) {
      this.system.skills.detectSecretDoors.value = detectSecretDoorsBonus
    }
  }

  /** @override */
  prepareDerivedData () {
    super.prepareDerivedData()
    if (!this.overrides) this.overrides = {}

    // Recalculate ability modifiers after Active Effects have been applied
    // This ensures effects that modify ability values (e.g. +2 to str.otherMod) are reflected in the modifiers
    this.computeAbilityModifiers()

    // Get configuration data
    const config = this._getConfig()

    // Compute melee/missile attack and damage bonuses (after effects have modified ability modifiers)
    if (config.computeMeleeAndMissileAttackAndDamage) {
      this.computeMeleeAndMissileAttackAndDamage()
    }

    // Compute spell check and saving throws for PCs (after effects have modified ability modifiers)
    if (this.isPC) {
      this.computeSpellCheck()
      if (config.computeSavingThrows) {
        this.computeSavingThrows()
      }
    }

    this.applyClassSkillTraits()

    // Next-level XP threshold and "ready to level" flag for the sheet (#970)
    if (this.isPC && this.system.details?.xp) {
      const progress = xpProgress({
        classId: this.classId,
        level: this.system.details.level?.value,
        xp: this.system.details.xp.value
      })
      this.system.details.xp.next = progress.next
      this.system.details.xp.ready = progress.ready
    }

    // For NPCs, add otherBonus to displayed save values (tracked as overrides for #714)
    if (this.isNPC) {
      const saves = this.system.saves
      for (const saveId of ['ref', 'frt', 'wil']) {
        const otherBonus = parseInt(saves[saveId].otherBonus || 0)
        if (otherBonus !== 0) {
          const baseValue = parseInt(saves[saveId].value || 0)
          saves[saveId].value = baseValue + otherBonus
          this.overrides[`system.saves.${saveId}.value`] = saves[saveId].value
        }
      }
    }

    // For NPCs, add init.otherMod to init.value (after effects are applied)
    if (this.isNPC) {
      const initOtherMod = parseInt(this.system.attributes.init.otherMod || 0)
      if (initOtherMod !== 0) {
        const baseInit = parseInt(this.system.attributes.init.value || 0)
        this.system.attributes.init.value = baseInit + initOtherMod
        this.overrides['system.attributes.init.value'] = this.system.attributes.init.value
      }
    }

    // For NPCs with computeAC disabled, add ac.otherMod to ac.value (after effects are applied)
    if (this.isNPC && !config.computeAC) {
      const acOtherMod = parseInt(this.system.attributes.ac.otherMod || 0)
      if (acOtherMod !== 0) {
        const baseAC = parseInt(this.system.attributes.ac.value || 10)
        this.system.attributes.ac.value = baseAC + acOtherMod
        this.overrides['system.attributes.ac.value'] = this.system.attributes.ac.value
      }
    }

    // Seed base speed from the persisted speed for older actors that stored no
    // base field at all (runtime safety net; the one-time migration corrects
    // actors whose base defaulted to '30'). Read from _source so a
    // schema-defaulted base does not mask a genuinely-unset value.
    if (this._source?.system?.attributes?.speed?.base === undefined ||
        this._source?.system?.attributes?.speed?.base === '') {
      this.system.attributes.speed.base = this.system.attributes.speed.value
    }

    // Compute AC if required
    if (config.computeAC || config.computeSpeed) {
      const baseACAbility = this.system.abilities[config.baseACAbility] || { mod: 0 }
      const abilityMod = baseACAbility.mod
      const acOtherMod = parseInt(this.system.attributes.ac.otherMod) || 0
      const abilityLabel = baseACAbility.label
      let armorBonus = 0
      let speedPenalty = 0
      for (const armorItem of this.itemTypes.armor) {
        if (armorItem.system.equipped) {
          armorBonus += parseInt(armorItem.system.acBonus || '0')
          speedPenalty += parseInt(armorItem.system.speed || '0')
        }
      }
      if (config.computeAC) {
        this.system.attributes.ac.baseAbility = abilityMod
        this.system.attributes.ac.baseAbilityLabel = abilityLabel
        this.system.attributes.ac.armorBonus = armorBonus
        this.system.attributes.ac.value = 10 + abilityMod + armorBonus + acOtherMod
      }
      if (config.computeSpeed) {
        this.system.attributes.ac.speedPenalty = speedPenalty
        this.system.attributes.speed.value = DCCActor.computeSpeedValue({
          base: this.system.attributes.speed.base,
          otherMod: this.system.attributes.speed.otherMod,
          armorPenalty: speedPenalty,
          currentValue: this.system.attributes.speed.value,
          sourceValue: this._source?.system?.attributes?.speed?.value
        })
      }
    }

    // Compute Initiative if required
    if (this.isPC && config.computeInitiative) {
      this.computeInitiative(config)
    }

    // Derive the structured action-dice list (multiple-action-dice feature).
    // Gated behind the master setting so that when off the system is
    // byte-for-byte on today's behavior — nothing reads `.list` and the
    // single-die path (attributes.actionDice.value) is untouched. The
    // authoring comma string in `config.actionDice` stays the source of
    // truth (it retains every die; attributes.actionDice.value keeps only
    // the first). See docs/dev/MULTIPLE_ACTION_DICE_DESIGN.md §5, §11.
    const actionDiceList = DCCActor.deriveActionDiceList({
      enabled: multipleActionDiceEnabled(),
      authoring: DCCActor.selectActionDiceAuthoring({
        config: config.actionDice,
        value: this.system.attributes.actionDice.value
      }),
      className: this.classId
    })
    if (actionDiceList) {
      this.system.attributes.actionDice.list = actionDiceList
    }

    // Re-prepare embedded items so they can see active effect modifications
    // Items initially prepare before applyActiveEffects runs, so they need
    // to re-read actor values that may have been modified by effects
    for (const item of this.items) {
      item.prepareData()
    }
  }

  /**
   * Derive the structured action-dice list for the multiple-action-dice
   * feature, or `null` when the feature is off. Pure so the off ⇒ no-list
   * guarantee and the wizard spells-only inference are directly unit-testable
   * without a full actor prepare cycle (mirrors {@link computeSpeedValue}).
   * @param {object} params
   * @param {boolean} params.enabled   The master setting state.
   * @param {string}  params.authoring The action-dice authoring string.
   * @param {string|null} params.className Canonical class id for use inference.
   * @returns {import('./vendor/dcc-core-lib/types/combat.js').ActionDieSlot[]|null}
   */
  static deriveActionDiceList ({ enabled, authoring, className } = {}) {
    if (!enabled) return null
    return parseActionDice(authoring || '', { className })
  }

  /**
   * Pick the action-dice authoring string from the two persisted fields.
   *
   * `config.actionDice` is the source of truth — except when it still sits
   * at its `'1d20'` schema default (or is blank) while
   * `attributes.actionDice.value` names a different expression. Pack and
   * legacy NPCs were authored with the full stat-block form (`Act 2d20` ⇒
   * `value: '2d20'`) long before `config` existed, so a schema-defaulted
   * config alongside a richer value is drift, not a choice — the mirror
   * image of the migration's config→value adoption rule (#739). Reading it
   * here (not just in a migration) also covers locked compendium actors
   * that migrations never touch (issue #834: NPC chips/pips).
   * @param {object} params
   * @param {string} [params.config] - `system.config.actionDice`
   * @param {string} [params.value]  - `system.attributes.actionDice.value`
   * @returns {string} the authoring expression to parse
   */
  static selectActionDiceAuthoring ({ config, value } = {}) {
    const configStr = String(config ?? '').trim()
    const valueStr = String(value ?? '').trim()
    if (!configStr) return valueStr
    if (configStr === '1d20' && valueStr && valueStr !== configStr) return valueStr
    return configStr
  }

  /**
   * Get per actor configuration
   *
   * @return {Object}       Configuration data
   */
  _getConfig () {
    let defaultConfig = {
      attackBonusMode: 'flat',
      actionDice: '1d20',
      maxLevel: '',
      computeAC: false,
      computeMeleeAndMissileAttackAndDamage: true,
      computeSpeed: false,
      baseACAbility: 'agl',
      sortInventory: true,
      removeEmptyItems: true,
      showSpells: false,
      showSkills: false,
      showBackstab: false
    }

    // Merge any existing data with defaults to implicitly migrate missing config fields
    defaultConfig = Object.assign(defaultConfig, this.system.config)
    this.system.config = defaultConfig

    return defaultConfig
  }

  /**
   * Level Change
   */
  levelChange () {
    new DCCActorLevelChange({ document: this }).render(true)
  }

  /**
   * Set the action die. Action Dice hotbar macros call this, so the name and
   * signature are part of the macro surface (#1121).
   * @param {string} die  The die expression, e.g. "1d16"
   * @returns {Promise<DCCActor|undefined>}
   */
  async setActionDice (die) {
    if (typeof die !== 'string' || !die.trim()) return
    return this.update({ 'system.attributes.actionDice.value': die.trim() })
  }

  /**
   * Roll the Luck Die
   */
  async rollLuckDie (options = {}) {
    const die = this.system.class.luckDie
    options.title = game.i18n.localize('DCC.LuckDie')
    let luckSpend = 1

    // Collate terms for the roll
    const terms = [
      {
        type: 'LuckDie',
        formula: die,
        // Raw BASE Luck by design (#801): spending luck consumes the base
        // score, so a transient otherMod bonus neither raises nor lowers
        // how many points a thief/halfling can burn here.
        lck: this.system.abilities.lck.value,
        callback: (formula) => {
          // Record the amount of luck spent when the term is resolved
          luckSpend = game.dcc.DiceChain.countDice(formula)
        }
      }
    ]

    const roll = await rollOrNullOnCancel(game.dcc.DCCRoll.createRoll(terms, this.getRollData(), options))
    if (!roll) return // Dialog cancelled — spend no luck
    const flavor = game.i18n.format('DCC.LuckSpend', { luckSpend })

    // Spend the luck (logged in the ability score log when enabled)
    await logAbilityChange(this, {
      ability: 'lck',
      change: -luckSpend,
      type: 'luckSpend',
      source: options.title
    }, { announce: true })

    // Convert the roll to a chat message
    roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flavor,
      flags: {
        'dcc.RollType': 'LuckDie'
      }
    })
  }

  /**
   * Apply damage to this actor
   *
   * Subdual damage (#966) is tracked in `system.attributes.hp.subdual` rather
   * than taken off hit points, so it can't kill: per RAW an opponent brought
   * to 0 hit points by subdual damage collapses unconscious instead. When the
   * running subdual total reaches current hit points the chat card says so.
   * With the `trackSubdualDamage` setting off, subdual damage comes off hit
   * points like any other damage.
   *
   * @param {Number} damageAmount   Damage amount to apply
   * @param {Number} multiplier     Damage multiplier
   * @param {Object} [options]
   * @param {boolean} [options.subdual=false]  The damage is subdual damage
   */
  async applyDamage (damageAmount, multiplier, { subdual = false } = {}) {
    // Calculate damage amount and current hit points
    const amount = damageAmount * multiplier
    const hp = this.system.attributes.hp.value

    if (subdual && amount > 0 && game.settings.get('dcc', 'trackSubdualDamage')) {
      return this._applySubdualDamage(amount)
    }

    let newHp = hp
    if (amount > 0) {
      // Taking damage - just subtract and allow damage to go below zero
      newHp = newHp - amount
    } else {
      // Healing - don't allow HP to be brought above MaxHP, but if it's already there assume it's intentional
      const maxHp = this.system.attributes.hp.max
      if (hp >= maxHp) {
        newHp = hp
      } else {
        newHp = Math.min(newHp - amount, maxHp)
      }
    }

    const deltaHp = newHp - hp
    const update = { 'system.attributes.hp.value': newHp }
    const announcements = []
    if (Math.abs(deltaHp) > 0) {
      const locString = (deltaHp > 0) ? 'DCC.HealDamage' : 'DCC.TakeDamage'
      announcements.push(game.i18n.format(locString, { damage: Math.abs(deltaHp) }))
    }

    // Healing also recovers subdual damage, by the full amount healed, even
    // when hit points are already at their maximum (#966)
    const subdualBefore = Number(this.system.attributes.hp.subdual) || 0
    if (amount < 0 && subdualBefore > 0) {
      const newSubdual = Math.max(0, subdualBefore + amount)
      update['system.attributes.hp.subdual'] = newSubdual
      announcements.push(game.i18n.format('DCC.HealSubdualDamage', { damage: subdualBefore - newSubdual, subdual: newSubdual }))
    }

    // Announce damage or healing results
    if (announcements.length) {
      await this._announceApplyDamage(announcements.join(' '))
    }

    return this.update(update)
  }

  /**
   * Add subdual damage to the running total, leaving hit points alone (#966)
   * @param {Number} amount   Subdual damage taken (positive)
   * @private
   */
  async _applySubdualDamage (amount) {
    const hp = Number(this.system.attributes.hp.value) || 0
    const before = Number(this.system.attributes.hp.subdual) || 0
    const subdual = before + amount
    // Knocked out the moment the total first reaches current hit points; a
    // creature already at 0 HP or below is down for other reasons.
    const knockedOut = hp > 0 && before < hp && subdual >= hp
    const locString = knockedOut ? 'DCC.TakeSubdualDamageKnockedOut' : 'DCC.TakeSubdualDamage'
    await this._announceApplyDamage(game.i18n.format(locString, { damage: amount, subdual, hp }))
    return this.update({ 'system.attributes.hp.subdual': subdual })
  }

  /**
   * Post the apply-damage emote card for this actor
   * @param {string} content   Localized damage/healing text
   * @private
   */
  async _announceApplyDamage (content) {
    const messageData = {
      user: game.user.id,
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flags: {
        'dcc.isApplyDamage': true
      },
      content,
      style: CONST.CHAT_MESSAGE_STYLES.EMOTE,
      sound: CONFIG.sounds.notification
    }
    ChatMessage.applyMode(messageData, game.settings.get('core', 'messageMode'))
    await CONFIG.ChatMessage.documentClass.create(messageData)
  }

  /**
   * Heal naturally from rest (#966)
   *
   * The lib's natural-healing rule sets the rate: one hit point per night of
   * rest while adventuring, two per day of bed rest. The healing goes through
   * `applyDamage`, so it never raises hit points past their maximum.
   * Ability score damage also heals with rest; that is left to the Ability
   * Score Log, which knows which losses are temporary.
   *
   * @param {string} restType   'active-adventure' (a night's rest) or 'bed-rest' (a day of bed rest)
   * @param {Object} [options]
   * @param {number} [options.days=1]   Nights or days of rest
   * @returns {Promise<number>}   Hit points the rest is worth (before the max HP cap)
   */
  async applyNaturalHealing (restType, { days = 1 } = {}) {
    const nights = Math.max(1, parseInt(days) || 1)
    const amount = getHealingFromRest(restType) * nights
    await this.applyDamage(amount, -1)
    return amount
  }

  /**
   * Lose a wizard spell through a casting failure
   * @param {Object} [item] - The lost spell item
   * @param {Object} [options]
   * @param {string} [options.messageMode] - Chat mode for the announcement;
   *   a blind check passes 'blind' so the loss doesn't reveal it (#1141)
   */
  async loseSpell (item, { messageMode } = {}) {
    const speaker = ChatMessage.getSpeaker({ actor: this })

    // Mark the spell as lost - if the item is known
    if (item) {
      item.update({
        'system.lost': true
      })
    }

    // Announce that the spell (or a spell) was lost
    const locString = item ? game.i18n.format('DCC.SpellLostMessageFormat', { spell: item.name }) : game.i18n.localize('DCC.SpellLostMessage')
    const messageData = {
      user: game.user.id,
      speaker,
      style: CONST.CHAT_MESSAGE_STYLES.EMOTE,
      content: locString,
      sound: CONFIG.sounds.notification
    }
    ChatMessage.applyMode(messageData, messageMode || game.settings.get('core', 'messageMode'))
    await CONFIG.ChatMessage.documentClass.create(messageData)
  }

  /**
   * Apply a point of disapproval
   * @param {Number} [amount=1] - Points to add to the disapproval range
   * @param {Object} [options]
   * @param {string} [options.messageMode] - Chat mode for the announcement;
   *   a blind check passes 'blind' so it doesn't reveal the failure (#1141)
   */
  async applyDisapproval (amount = 1, { messageMode } = {}) {
    if (this.isNPC) {
      return
    }

    const speaker = ChatMessage.getSpeaker({ actor: this })
    // Calculate new disapproval
    const newRange = increaseDisapprovalRange(Number(this.system.class.disapproval) || 1, amount)

    // Apply the new disapproval range. The update MUST be awaited: a failed
    // Divine Aid applies disapproval twice in a row (+1 for the failed check,
    // then +10 for the drain — see `_skillTableViaAdapter`). Without the await
    // the second call re-reads `system.class.disapproval` before the first
    // write has landed, both increments compute off the same base, and
    // last-write-wins silently swallows the failure point.
    await this.update({
      'system.class.disapproval': newRange
    })

    // Announce that disapproval was increased
    const messageData = {
      user: game.user.id,
      speaker,
      flags: {
        'dcc.isDisapproval': true
      },
      style: CONST.CHAT_MESSAGE_STYLES.EMOTE,
      content: game.i18n.format('DCC.DisapprovalGained', { range: newRange }),
      sound: CONFIG.sounds.notification
    }
    ChatMessage.applyMode(messageData, messageMode || game.settings.get('core', 'messageMode'))
    await CONFIG.ChatMessage.documentClass.create(messageData)
  }

  /**
   * Prompt and roll for disapproval
   *
   * The single disapproval roll for every caller (issue #961): spell casts,
   * skill-table checks, `processSpellCheck`, and the sheet button / macro.
   * Foundry rolls `(natural)d4 − Luck modifier` (the class's
   * `disapprovalDie` in place of the d4, #1001) (through the roll-modifier
   * dialog when the natural roll is unknown); the lib resolves the result
   * and table entry.
   * @param {Number} naturalRoll   Optional - the natural roll for the last spell check
   * @param {Object} [options]
   * @param {Number} [options.disapprovalRange] The range the check was made
   *   against, recorded on the card. Defaults to the actor's current range;
   *   callers that just raised it pass the pre-roll value.
   * @param {string} [options.messageMode] - Chat mode for the card; a blind
   *   check passes 'blind' (#1141). Defaults to the core setting.
   * @returns {Promise<Object|null|undefined>} The lib `DisapprovalResult`,
   *   null with no table configured, undefined when the dialog is cancelled
   *   or the roll fails
   */
  async rollDisapproval (naturalRoll, { disapprovalRange, messageMode } = {}) {
    // Generate a formula, placeholder if the natural roll is not known
    const terms = [
      {
        type: 'DisapprovalDie',
        formula: `${naturalRoll || 1}d${disapprovalDieFaces(this)}`
      },
      {
        type: 'Modifier',
        label: game.i18n.localize('DCC.LuckModifier'),
        formula: -this.system.abilities.lck.mod
      }
    ]
    const options = {}

    // Force the Roll Modifier dialog on if we don't know the formula
    if (naturalRoll === undefined) {
      options.showModifierDialog = true
    }

    // If we know the formula just roll it
    return this._onRollDisapproval(terms, options, disapprovalRange, messageMode)
  }

  /**
   * Roll disapproval
   * @private
   * @param terms
   * @param options
   * @param {Number} [disapprovalRange] Range to record on the card
   * @param {string} [messageMode] Chat mode for the card (#1141)
   */
  async _onRollDisapproval (terms, options = {}, disapprovalRange, messageMode) {
    try {
      const roll = await game.dcc.DCCRoll.createRoll(terms, this.getRollData(), options)

      if (!roll) { return }
      if (!roll._evaluated) await roll.evaluate()

      return await resolveDisapprovalRoll({ actor: this, roll, disapprovalRange, messageMode })
    } catch (err) {
      // `if (err)` used to be the cancel guard, back when the dialog
      // rejected with a bare `null` (issue #867). Closing the disapproval
      // dialog must stay silent — warning here would just relocate the
      // spurious error #867 removed.
      if (isRollCancellation(err)) { return }
      // Covers the table load and chat post too, not just a bad formula —
      // log the real cause so it isn't hidden behind the formula warning.
      console.error('DCC | rollDisapproval failed', { actor: this.name, err })
      ui.notifications.warn(game.i18n.format('DCC.DisapprovalFormulaWarning', { formula: terms[0]?.formula ?? '' }))
    }
  }

  /**
   * Override fromImport to fix legacy item IDs that are not 16 characters
   * Foundry v13 requires exactly 16-character alphanumeric IDs
   * @param {object} json - The JSON data to import
   * @returns {Promise<Document>} The created document
   */
  static async fromImport (json) {
    // Fix any item IDs that are not exactly 16 characters
    if (json.items && Array.isArray(json.items)) {
      for (const item of json.items) {
        if (item._id && (item._id.length !== 16 || !/^[a-zA-Z0-9]+$/.test(item._id))) {
          // Truncate or pad the ID to 16 characters while keeping it alphanumeric
          if (item._id.length > 16) {
            item._id = item._id.substring(0, 16)
          } else {
            // Pad with random alphanumeric characters
            const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
            while (item._id.length < 16) {
              item._id += chars.charAt(Math.floor(Math.random() * chars.length))
            }
          }
        }
      }
    }
    return super.fromImport(json)
  }
}

export default DCCActor
