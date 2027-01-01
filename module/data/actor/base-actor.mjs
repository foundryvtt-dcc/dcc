/* global foundry, Hooks */
/**
 * Base data model for all DCC actors
 * Contains the common template fields shared by all actor types
 */
import { AbilityField, CurrencyField, DiceField, SaveField, isValidDiceNotation, migrateFieldsToInteger } from '../fields/_module.mjs'
import { EXTRA_MOVEMENT_MODES, migrateSpeed } from '../../movement-speeds.mjs'

const { SchemaField, StringField, NumberField, ArrayField, HTMLField } = foundry.data.fields

/**
 * Base actor data with common fields
 * Maps to template.json "common" template
 */
export class BaseActorData extends foundry.abstract.TypeDataModel {
  /**
   * Migrate source data to handle legacy formats
   * @param {object} source - Raw source data
   * @returns {object} - Migrated data
   */
  static migrateData (source) {
    // Convert string ability values to numbers if needed
    if (source.abilities) {
      for (const key of ['str', 'agl', 'sta', 'per', 'int', 'lck']) {
        if (source.abilities[key]) {
          migrateFieldsToInteger(source.abilities[key], ['value', 'max'], 10)
        }
      }
    }

    // Convert string HP values to numbers if needed
    migrateFieldsToInteger(source.attributes?.hp, ['value', 'min', 'max', 'temp', 'tempmax', 'subdual'], 0)

    // Fix invalid dice notation in attributes
    // hitDice.value might be just a number like "1" for zero-level
    if (source.attributes?.hitDice?.value) {
      if (!isValidDiceNotation(source.attributes.hitDice.value)) {
        // If it's just a number, convert to 1d4 (zero-level default)
        source.attributes.hitDice.value = '1d4'
      }
    }

    // Fix invalid critical die notation
    if (source.attributes?.critical?.die) {
      if (!isValidDiceNotation(source.attributes.critical.die)) {
        source.attributes.critical.die = '1d4'
      }
    }

    // Fix invalid fumble die notation
    if (source.attributes?.fumble?.die) {
      if (!isValidDiceNotation(source.attributes.fumble.die)) {
        source.attributes.fumble.die = '1d4'
      }
    }

    // Fix invalid init die notation
    if (source.attributes?.init?.die) {
      if (!isValidDiceNotation(source.attributes.init.die)) {
        source.attributes.init.die = '1d20'
      }
    }

    // Convert numeric speed values to strings if needed (speed can include units like "30'")
    if (source.attributes?.speed) {
      for (const key of ['value', 'base', ...EXTRA_MOVEMENT_MODES]) {
        if (source.attributes.speed[key] !== undefined && typeof source.attributes.speed[key] === 'number') {
          source.attributes.speed[key] = String(source.attributes.speed[key])
        }
      }
      migrateSpeed(source.attributes.speed)
    }

    // Convert string level value to number if needed
    if (source.details?.level && typeof source.details.level.value === 'string') {
      source.details.level.value = parseInt(source.details.level.value) || 0
    }

    // Migrate flat occupation string to nested { value } structure
    if (source.details && typeof source.details.occupation === 'string') {
      source.details.occupation = { value: source.details.occupation }
    }

    // Migrate flat title string to nested { value } structure
    if (source.details && typeof source.details.title === 'string') {
      source.details.title = { value: source.details.title }
    }

    // Parse birthAugurLuckMod from birthAugur string if not already set
    if (source.details?.birthAugur && !source.details.birthAugurLuckMod) {
      // Match patterns like "(+2)", "(-1)", "(+0)" at the end of the string
      const match = source.details.birthAugur.match(/\(([+-]?\d+)\)\s*$/)
      if (match) {
        source.details.birthAugurLuckMod = parseInt(match[1]) || 0
      }
    }

    // Convert currency values to integers if needed
    migrateFieldsToInteger(source.currency, ['pp', 'ep', 'gp', 'sp', 'cp'], 0)

    // Convert AC fields from strings to integers if needed
    migrateFieldsToInteger(source.attributes?.ac, ['value', 'checkPenalty', 'otherMod', 'speedPenalty'], { value: 10 })

    // Convert init.otherMod from string to integer if needed
    migrateFieldsToInteger(source.attributes?.init, ['otherMod'], 0)

    // Convert speed.otherMod from string to integer if needed
    migrateFieldsToInteger(source.attributes?.speed, ['otherMod'], 0)

    // Convert XP fields from strings to integers if needed
    migrateFieldsToInteger(source.details?.xp, ['value', 'min', 'max'], { max: 10 })

    // Convert save values from strings to integers if needed
    if (source.saves) {
      for (const save of ['frt', 'ref', 'wil']) {
        migrateFieldsToInteger(source.saves[save], ['value'], 0)
      }
    }

    return super.migrateData(source)
  }

  static defineSchema () {
    const schema = {
      // Abilities
      abilities: new SchemaField({
        str: new AbilityField({ label: 'DCC.AbilityStr' }),
        agl: new AbilityField({ label: 'DCC.AbilityAgl' }),
        sta: new AbilityField({ label: 'DCC.AbilitySta' }),
        per: new AbilityField({ label: 'DCC.AbilityPer' }),
        int: new AbilityField({ label: 'DCC.AbilityInt' }),
        lck: new AbilityField({ label: 'DCC.AbilityLck' })
      }),

      // Ability change log - tracks spellburn, luck spend, damage, recovery, etc.
      abilityLog: new ArrayField(new SchemaField({
        id: new StringField({ required: true }), // foundry.utils.randomID(), targets entries for heal/delete
        timestamp: new NumberField({ integer: true }), // Unix timestamp
        ability: new StringField(), // str, agl, sta, per, int, lck
        change: new NumberField({ integer: true }), // positive = gain, negative = loss
        maxChange: new NumberField({ integer: true, initial: 0 }), // nonzero when a gain also raised max
        type: new StringField(), // key into CONFIG.DCC.abilityLogTypes
        source: new StringField(), // spell name, monster, etc.
        newValue: new NumberField({ integer: true }), // value after change
        hpChange: new NumberField({ integer: true, initial: 0 }), // HP adjustment applied alongside (Stamina modifier threshold crossings)
        healedAmount: new NumberField({ integer: true, min: 0, initial: 0 }), // points healed back so far (0..|change|)
        healedTimestamp: new NumberField({ integer: true, nullable: true, initial: null }) // most recent heal
      }), { initial: [] }),

      // Attributes
      attributes: new SchemaField({
        ac: new SchemaField({
          value: new NumberField({ initial: 10, integer: true }),
          checkPenalty: new NumberField({ initial: 0, integer: true }),
          otherMod: new NumberField({ initial: 0, integer: true }),
          speedPenalty: new NumberField({ initial: 0, integer: true })
        }),
        actionDice: new SchemaField({
          value: new DiceField({ initial: '1d20' }),
          options: new ArrayField(new SchemaField({
            value: new StringField({ initial: '1d20' }),
            label: new StringField({ initial: '1d20' })
          }), {
            initial: [{ value: '1d20', label: '1d20' }]
          })
        }),
        critical: new SchemaField({
          die: new DiceField({ initial: '1d4' }),
          table: new StringField({ initial: 'I' }),
          // Active Effect target: extra adjustment to crit rolls, on top of
          // Luck (e.g. the Warrior's Arm birth augur). Positive = better.
          otherMod: new NumberField({ initial: 0, integer: true })
        }),
        fumble: new SchemaField({
          die: new DiceField({ initial: '1d4' }),
          // Active Effect target: extra adjustment to fumble rolls, on top of
          // Luck (e.g. The Broken Star birth augur). Luck-style sign:
          // positive = better, so it is subtracted from the fumble roll.
          otherMod: new NumberField({ initial: 0, integer: true })
        }),
        hitDice: new SchemaField({
          value: new DiceField({ initial: '1d4' })
        }),
        hp: new SchemaField({
          value: new NumberField({ initial: 10, integer: true }),
          min: new NumberField({ initial: 0, integer: true }),
          max: new NumberField({ initial: 10, integer: true }),
          temp: new NumberField({ initial: 0, integer: true }),
          tempmax: new NumberField({ initial: 0, integer: true }),
          // Active Effect target: added to the hit points of each level
          // gained (e.g. the Bountiful harvest birth augur).
          levelOtherMod: new NumberField({ initial: 0, integer: true }),
          // Active Effect target: added to Lay on Hands healing, given by a
          // cleric or received by anyone else (Survived the plague).
          healingOtherMod: new NumberField({ initial: 0, integer: true }),
          // Subdual damage taken, tracked apart from `value` (#966): it
          // never lowers hit points, and once it reaches them the creature
          // is knocked out instead of killed.
          subdual: new NumberField({ initial: 0, integer: true, min: 0 })
        }),
        init: new SchemaField({
          die: new DiceField({ initial: '1d20' }),
          otherMod: new NumberField({ initial: 0, integer: true }),
          value: new StringField({ initial: '+0' })
        }),
        initDice: new SchemaField({
          value: new DiceField({ initial: '1d20' }),
          options: new ArrayField(new SchemaField({
            value: new StringField({ initial: '1d20' }),
            label: new StringField({ initial: '1d20' })
          }), {
            initial: [
              { value: '1d20', label: '1d20' },
              { value: '1d16', label: '1d16' }
            ]
          })
        }),
        speed: new SchemaField({
          value: new StringField({ initial: '30' }), // Walking speed. Can include units like "30'" or "25/50/100"
          base: new StringField({ initial: '30' }), // Can include units
          otherMod: new NumberField({ initial: 0, integer: true }), // Manual flat modifier (e.g. lucky roll, class feature)
          special: new StringField({ initial: '' }),
          swim: new StringField({ initial: '' }), // Can include units
          fly: new StringField({ initial: '' }), // Can include units
          climb: new StringField({ initial: '' }), // Can include units
          burrow: new StringField({ initial: '' }) // Can include units
        }),
        special: new SchemaField({
          value: new StringField({ initial: '' })
        })
      }),

      // Details
      details: new SchemaField({
        alignment: new StringField({ initial: 'l' }),
        attackBonus: new StringField({ initial: '+0' }),
        attackHitBonus: new SchemaField({
          melee: new SchemaField({
            value: new StringField({ initial: '+0' }),
            adjustment: new StringField({ initial: '+0' })
          }),
          missile: new SchemaField({
            value: new StringField({ initial: '+0' }),
            adjustment: new StringField({ initial: '+0' })
          })
        }),
        attackDamageBonus: new SchemaField({
          melee: new SchemaField({
            value: new StringField({ initial: '+0' }),
            adjustment: new StringField({ initial: '+0' })
          }),
          missile: new SchemaField({
            value: new StringField({ initial: '+0' }),
            adjustment: new StringField({ initial: '+0' })
          })
        }),
        birthAugur: new StringField({ initial: '' }),
        // Last rolled deed die (die only), read by @ab and useDeed skills, and
        // the combat and round it was rolled in, if any (#1041)
        lastRolledAttackBonus: new NumberField({ initial: 0, integer: true }),
        lastRolledAttackBonusCombat: new StringField({ initial: '' }),
        lastRolledAttackBonusRound: new NumberField({ initial: 0, integer: true }),
        birthAugurLuckMod: new NumberField({ initial: 0, integer: true }),
        // Active Effect targets: every skill check (Born under the loom), and
        // the minor / major / greater corruption rolls (Unholy house).
        skillCheckOtherMod: new NumberField({ initial: 0, integer: true }),
        corruptionOtherMod: new NumberField({ initial: 0, integer: true }),
        critRange: new NumberField({ initial: 20, integer: true, min: 1 }),
        sheetClass: new StringField({ initial: '' }),
        languages: new StringField({ initial: '' }),
        level: new SchemaField({
          value: new NumberField({ initial: 0, integer: true, min: 0 })
        }),
        occupation: new SchemaField({
          value: new StringField({ initial: '' })
        }),
        notes: new SchemaField({
          value: new HTMLField({ initial: '' })
        }),
        title: new SchemaField({
          value: new StringField({ initial: '' })
        }),
        xp: new SchemaField({
          value: new NumberField({ initial: 0, integer: true, min: 0 }),
          min: new NumberField({ initial: 0, integer: true }),
          max: new NumberField({ initial: 10, integer: true })
        })
      }),

      // Saves
      saves: new SchemaField({
        frt: new SaveField({
          label: 'DCC.SavesFortitude',
          abbreviation: 'DCC.SavesFortitudeAbbr'
        }),
        ref: new SaveField({
          label: 'DCC.SavesReflex',
          abbreviation: 'DCC.SavesReflexAbbr'
        }),
        wil: new SaveField({
          label: 'DCC.SavesWill',
          abbreviation: 'DCC.SavesWillAbbr'
        })
      }),

      // Currency
      currency: new CurrencyField()
    }

    /**
     * Allow modules to extend the base actor schema by adding fields to existing SchemaFields
     * or adding entirely new top-level fields. This hook runs for all actor types.
     *
     * @example
     * // In your module's init hook:
     * Hooks.on('dcc.defineBaseActorSchema', (schema) => {
     *   // Add a new field to details
     *   schema.details.fields.sheetClass = new foundry.data.fields.StringField({ initial: '' })
     * })
     */
    Hooks.callAll('dcc.defineBaseActorSchema', schema)

    return schema
  }
}
