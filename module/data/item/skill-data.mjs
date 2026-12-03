/* global foundry */
/**
 * Data model for skill items
 */
import { BaseItemData } from './base-item.mjs'
import { DiceField } from '../fields/_module.mjs'
import { migrateSkillDie } from './skill-migration.mjs'

const { SchemaField, StringField, BooleanField } = foundry.data.fields

export class SkillData extends BaseItemData {
  /**
   * Migrate source data to handle legacy formats
   * @param {object} source - Raw source data
   * @returns {object} - Migrated data
   */
  static migrateData (source) {
    // Ensure config exists
    if (!source.config) {
      source.config = {}
    }

    const dieMigration = migrateSkillDie(source.die)
    if (dieMigration) {
      console.log(`DCC | Migrated skill die from "${source.die}" to "${dieMigration.die}" (useLevel: ${dieMigration.useLevel})`)
      source.die = dieMigration.die
      source.config.useLevel = dieMigration.useLevel
    }

    return super.migrateData(source)
  }

  static defineSchema () {
    return {
      ...super.defineSchema(),
      config: new SchemaField({
        useSummary: new BooleanField({ initial: true }),
        useAbility: new BooleanField({ initial: true }),
        useDie: new BooleanField({ initial: true }),
        useLevel: new BooleanField({ initial: false }),
        useValue: new BooleanField({ initial: true }),
        showLastResult: new BooleanField({ initial: true }),
        applyCheckPenalty: new BooleanField({ initial: false }),
        // Casting mode for spell-like skills: 'generic' (no failure
        // automation), 'wizard' (spell loss), or 'cleric' (disapproval).
        // Plain StringField (no choices) to match SpellData, so variant
        // modules can introduce custom modes handled via hooks
        castingMode: new StringField({ initial: 'generic' })
      }),
      ability: new StringField({ initial: '' }),
      die: new DiceField({ initial: '1d20' }),
      value: new StringField({ initial: '' }),
      // Whether the character is trained in this skill (#969). An untrained
      // skill rolls 1d10 in place of its own die or the action die.
      trained: new BooleanField({ initial: true }),
      lastResult: new StringField({ initial: '0' }),
      // Set by loseSpell when a wizard casting mode skill fails its check,
      // mirroring SpellData
      lost: new BooleanField({ initial: false })
    }
  }
}
