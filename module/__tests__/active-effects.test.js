/**
 * Tests for Active Effects functionality
 */

import { expect, test, describe, vi, afterEach } from 'vitest'
import '../__mocks__/foundry.js'
import DCCActor from '../actor'
import DCCActiveEffect from '../active-effect'

/**
 * Create an NPC actor with default mock data
 * @returns {DCCActor}
 */
function createNPC () {
  const actor = new DCCActor()
  actor.type = 'NPC'
  actor.isNPC = true
  actor.isPC = false
  return actor
}

/**
 * Create a PC actor with default mock data
 * @returns {DCCActor}
 */
function createPC () {
  const actor = new DCCActor()
  actor.type = 'Player'
  actor.isPC = true
  actor.isNPC = false
  return actor
}

/**
 * Apply the NPC save bonus logic (mirrors prepareDerivedData)
 * @param {DCCActor} actor
 */
function applyNPCSaveBonuses (actor) {
  if (!actor.overrides) actor.overrides = {}
  const saves = actor.system.saves
  for (const saveId of ['ref', 'frt', 'wil']) {
    const otherBonus = parseInt(saves[saveId].otherBonus || 0)
    if (otherBonus !== 0) {
      const baseValue = parseInt(saves[saveId].value || 0)
      saves[saveId].value = baseValue + otherBonus
      actor.overrides[`system.saves.${saveId}.value`] = saves[saveId].value
    }
  }
}

/**
 * Apply the NPC init bonus logic (mirrors prepareDerivedData)
 * @param {DCCActor} actor
 */
function applyNPCInitBonus (actor) {
  if (!actor.overrides) actor.overrides = {}
  const initOtherMod = parseInt(actor.system.attributes.init.otherMod || 0)
  if (initOtherMod !== 0) {
    const baseInit = parseInt(actor.system.attributes.init.value || 0)
    actor.system.attributes.init.value = baseInit + initOtherMod
    actor.overrides['system.attributes.init.value'] = actor.system.attributes.init.value
  }
}

/**
 * Apply the NPC AC bonus logic (mirrors prepareDerivedData when computeAC is disabled)
 * @param {DCCActor} actor
 */
function applyNPCACBonus (actor) {
  if (!actor.overrides) actor.overrides = {}
  if (actor.isNPC && !actor.system.config.computeAC) {
    const acOtherMod = parseInt(actor.system.attributes.ac.otherMod || 0)
    if (acOtherMod !== 0) {
      const baseAC = parseInt(actor.system.attributes.ac.value || 10)
      actor.system.attributes.ac.value = baseAC + acOtherMod
      actor.overrides['system.attributes.ac.value'] = actor.system.attributes.ac.value
    }
  }
}

/**
 * Build NPC attack roll terms for a weapon (mirrors rollToHit logic)
 * @param {DCCActor} actor
 * @param {object} weapon
 * @returns {Array}
 */
function buildNPCAttackTerms (actor, weapon) {
  const terms = []
  if (actor.isNPC) {
    const isMelee = weapon.system?.melee !== false
    const attackAdjustment = isMelee
      ? parseInt(actor.system.details.attackHitBonus?.melee?.adjustment) || 0
      : parseInt(actor.system.details.attackHitBonus?.missile?.adjustment) || 0
    if (attackAdjustment !== 0) {
      terms.push({
        type: 'Modifier',
        label: isMelee ? 'MeleeAttackAdjustment' : 'MissileAttackAdjustment',
        formula: attackAdjustment
      })
    }
  }
  return terms
}

/**
 * Apply NPC damage adjustment to a formula (mirrors rollWeaponAttack logic)
 * @param {DCCActor} actor
 * @param {object} weapon
 * @param {string} formula
 * @returns {string}
 */
function applyNPCDamageAdjustment (actor, weapon, formula) {
  if (actor.isNPC) {
    const isMeleeWeapon = weapon.system?.melee !== false
    const damageAdjustment = isMeleeWeapon
      ? parseInt(actor.system.details.attackDamageBonus?.melee?.adjustment) || 0
      : parseInt(actor.system.details.attackDamageBonus?.missile?.adjustment) || 0
    if (damageAdjustment !== 0) {
      formula = `${formula}${damageAdjustment >= 0 ? '+' : ''}${damageAdjustment}`
    }
  }
  return formula
}

/**
 * Set up a PC actor with attack bonus structures for testing
 * @param {object} options
 * @param {number} options.strValue
 * @param {number} options.strMod
 * @param {number} options.aglValue
 * @param {number} options.aglMod
 * @returns {DCCActor}
 */
function createPCWithAttackSetup ({ strValue = 10, strMod = 0, aglValue = 10, aglMod = 0 } = {}) {
  const actor = createPC()
  actor.system.abilities.str.value = strValue
  actor.system.abilities.str.mod = strMod
  actor.system.abilities.agl.value = aglValue
  actor.system.abilities.agl.mod = aglMod
  actor.system.details.attackBonus = '+0'
  actor.system.details.attackHitBonus = {
    melee: { value: '+0', adjustment: '+0' },
    missile: { value: '+0', adjustment: '+0' }
  }
  actor.system.details.attackDamageBonus = {
    melee: { value: '+0', adjustment: '+0' },
    missile: { value: '+0', adjustment: '+0' }
  }
  return actor
}

describe('NPC Active Effects - Save Bonuses', () => {
  test('NPC saves include otherBonus when prepareDerivedData runs', () => {
    const actor = createNPC()
    actor.system.saves.frt.value = 3
    actor.system.saves.ref.value = 2
    actor.system.saves.wil.value = 1
    actor.system.saves.frt.otherBonus = 2
    actor.system.saves.ref.otherBonus = 1
    actor.system.saves.wil.otherBonus = 0

    applyNPCSaveBonuses(actor)

    expect(actor.system.saves.frt.value).toEqual(5) // 3 + 2
    expect(actor.system.saves.ref.value).toEqual(3) // 2 + 1
    expect(actor.system.saves.wil.value).toEqual(1) // 1 + 0 (unchanged)
  })

  test('NPC saves handle zero otherBonus correctly', () => {
    const actor = createNPC()
    actor.system.saves.ref.value = 4
    actor.system.saves.frt.value = 2
    actor.system.saves.wil.value = 3
    actor.system.saves.ref.otherBonus = 0
    actor.system.saves.frt.otherBonus = 0
    actor.system.saves.wil.otherBonus = 0

    applyNPCSaveBonuses(actor)

    expect(actor.system.saves.ref.value).toEqual(4)
    expect(actor.system.saves.frt.value).toEqual(2)
    expect(actor.system.saves.wil.value).toEqual(3)
  })

  test('NPC saves handle negative otherBonus', () => {
    const actor = createNPC()
    actor.system.saves.ref.value = 5
    actor.system.saves.frt.value = 3
    actor.system.saves.wil.value = 4
    actor.system.saves.ref.otherBonus = -2
    actor.system.saves.frt.otherBonus = 0
    actor.system.saves.wil.otherBonus = -1

    applyNPCSaveBonuses(actor)

    expect(actor.system.saves.ref.value).toEqual(3) // 5 - 2
    expect(actor.system.saves.frt.value).toEqual(3) // unchanged
    expect(actor.system.saves.wil.value).toEqual(3) // 4 - 1
  })

  test('NPC saves handle missing otherBonus gracefully', () => {
    const actor = createNPC()
    actor.system.saves.ref.value = 2
    actor.system.saves.frt.value = 3
    actor.system.saves.wil.value = 1
    // Don't set otherBonus - should default to 0

    applyNPCSaveBonuses(actor)

    expect(actor.system.saves.ref.value).toEqual(2)
    expect(actor.system.saves.frt.value).toEqual(3)
    expect(actor.system.saves.wil.value).toEqual(1)
  })
})

// Note: DCCActor#applyActiveEffects handles:
// 1. Equipped status filtering for item effects
// 2. Signed string numeric operations for thief skills
// These are tested via integration in the actual Foundry environment
// since they require the full ActiveEffect document class infrastructure

describe('Active Effect Methods - String to Number Conversion', () => {
  test('_applyAddEffect correctly handles string values like "+0"', () => {
    const actor = new DCCActor()
    actor.system.details.attackHitBonus = {
      melee: { value: '+0', adjustment: '+0' },
      missile: { value: '+0', adjustment: '+0' }
    }
    const overrides = {}

    actor._applyAddEffect('system.details.attackHitBonus.melee.adjustment', '-20', overrides)

    // The result should be -20 (numeric addition), not '+0-20' (string concatenation)
    expect(actor.system.details.attackHitBonus.melee.adjustment).toEqual(-20)
    expect(overrides['system.details.attackHitBonus.melee.adjustment']).toEqual(-20)
  })

  test('_applyAddEffect handles positive additions to string values', () => {
    const actor = new DCCActor()
    actor.system.details.attackHitBonus = {
      melee: { value: '+0', adjustment: '+0' },
      missile: { value: '+0', adjustment: '+0' }
    }
    const overrides = {}

    actor._applyAddEffect('system.details.attackHitBonus.melee.adjustment', '5', overrides)

    expect(actor.system.details.attackHitBonus.melee.adjustment).toEqual(5)
    expect(overrides['system.details.attackHitBonus.melee.adjustment']).toEqual(5)
  })

  test('_applyAddEffect handles additions to non-zero string values', () => {
    const actor = new DCCActor()
    actor.system.details.attackHitBonus = {
      melee: { value: '+0', adjustment: '+2' },
      missile: { value: '+0', adjustment: '+0' }
    }
    const overrides = {}

    actor._applyAddEffect('system.details.attackHitBonus.melee.adjustment', '3', overrides)

    // +2 + 3 = 5
    expect(actor.system.details.attackHitBonus.melee.adjustment).toEqual(5)
    expect(overrides['system.details.attackHitBonus.melee.adjustment']).toEqual(5)
  })

  test('_applyAddEffect handles numeric current values', () => {
    const actor = new DCCActor()
    actor.system.attributes.hp.value = 10
    const overrides = {}

    actor._applyAddEffect('system.attributes.hp.value', '-5', overrides)

    expect(actor.system.attributes.hp.value).toEqual(5)
    expect(overrides['system.attributes.hp.value']).toEqual(5)
  })

  test('_applyAddEffect treats null current values as zero', () => {
    const actor = new DCCActor()
    const overrides = {}

    actor._applyAddEffect('system.nonexistent.property', '5', overrides)

    expect(overrides['system.nonexistent.property']).toEqual(5)
  })

  test('_applyAddEffect returns early for non-numeric delta values', () => {
    const actor = new DCCActor()
    actor.system.attributes.hp.value = 10
    const overrides = {}

    actor._applyAddEffect('system.attributes.hp.value', 'not-a-number', overrides)

    expect(actor.system.attributes.hp.value).toEqual(10)
    expect(overrides).toEqual({})
  })

  test('_applyMultiplyEffect correctly handles string values', () => {
    const actor = new DCCActor()
    actor.system.details.attackHitBonus = {
      melee: { value: '+2', adjustment: '+0' },
      missile: { value: '+0', adjustment: '+0' }
    }
    const overrides = {}

    actor._applyMultiplyEffect('system.details.attackHitBonus.melee.value', '2', overrides)

    // +2 * 2 = 4
    expect(actor.system.details.attackHitBonus.melee.value).toEqual(4)
    expect(overrides['system.details.attackHitBonus.melee.value']).toEqual(4)
  })

  test('_applyMultiplyEffect handles numeric values', () => {
    const actor = new DCCActor()
    actor.system.attributes.hp.value = 10
    const overrides = {}

    actor._applyMultiplyEffect('system.attributes.hp.value', '1.5', overrides)

    expect(actor.system.attributes.hp.value).toEqual(15)
    expect(overrides['system.attributes.hp.value']).toEqual(15)
  })

  test('_applyUpgradeEffect correctly handles string values', () => {
    const actor = new DCCActor()
    actor.system.details.attackHitBonus = {
      melee: { value: '+2', adjustment: '+0' },
      missile: { value: '+0', adjustment: '+0' }
    }
    const overrides = {}

    // Upgrade from 2 to 5 (should take the higher value)
    actor._applyUpgradeEffect('system.details.attackHitBonus.melee.value', '5', overrides)

    expect(actor.system.details.attackHitBonus.melee.value).toEqual(5)
    expect(overrides['system.details.attackHitBonus.melee.value']).toEqual(5)
  })

  test('_applyUpgradeEffect keeps current value if higher', () => {
    const actor = new DCCActor()
    actor.system.attributes.hp.value = 10
    const overrides = {}

    actor._applyUpgradeEffect('system.attributes.hp.value', '5', overrides)

    expect(actor.system.attributes.hp.value).toEqual(10)
    expect(overrides['system.attributes.hp.value']).toEqual(10)
  })

  test('_applyDowngradeEffect correctly handles string values', () => {
    const actor = new DCCActor()
    actor.system.details.attackHitBonus = {
      melee: { value: '+5', adjustment: '+0' },
      missile: { value: '+0', adjustment: '+0' }
    }
    const overrides = {}

    // Downgrade from 5 to 2 (should take the lower value)
    actor._applyDowngradeEffect('system.details.attackHitBonus.melee.value', '2', overrides)

    expect(actor.system.details.attackHitBonus.melee.value).toEqual(2)
    expect(overrides['system.details.attackHitBonus.melee.value']).toEqual(2)
  })

  test('_applyDowngradeEffect keeps current value if lower', () => {
    const actor = new DCCActor()
    actor.system.attributes.hp.value = 5
    const overrides = {}

    actor._applyDowngradeEffect('system.attributes.hp.value', '10', overrides)

    expect(actor.system.attributes.hp.value).toEqual(5)
    expect(overrides['system.attributes.hp.value']).toEqual(5)
  })

  test('_applyOverrideEffect sets numeric values', () => {
    const actor = new DCCActor()
    actor.system.attributes.hp.value = 10
    const overrides = {}

    actor._applyOverrideEffect('system.attributes.hp.value', '25', overrides)

    expect(actor.system.attributes.hp.value).toEqual(25)
    expect(overrides['system.attributes.hp.value']).toEqual(25)
  })

  test('_applyOverrideEffect preserves string values when non-numeric', () => {
    const actor = new DCCActor()
    actor.system.details.alignment = 'l'
    const overrides = {}

    actor._applyOverrideEffect('system.details.alignment', 'c', overrides)

    expect(actor.system.details.alignment).toEqual('c')
    expect(overrides['system.details.alignment']).toEqual('c')
  })
})

describe('Active Effects - Skill StringField Paths', () => {
  // Birth augur presets (e.g. Fox's Cunning, Born under the Loom, Righteous
  // Heart) target thief/cleric skill paths that are StringField in the data
  // model. These tests guard against regressions in how _applyAddEffect
  // handles those paths — a Number is written to the in-memory actor, which
  // Handlebars and .toString() call-sites downstream handle correctly.

  test('_applyAddEffect on thief skill StringField ("+0")', () => {
    const actor = new DCCActor()
    actor.system.skills = { findTrap: { value: '+0' } }
    const overrides = {}

    actor._applyAddEffect('system.skills.findTrap.value', '+1', overrides)

    expect(actor.system.skills.findTrap.value).toEqual(1)
    expect(overrides['system.skills.findTrap.value']).toEqual(1)
  })

  test('_applyAddEffect on thief skill with non-zero base value', () => {
    const actor = new DCCActor()
    actor.system.skills = { disableTrap: { value: '+3' } }
    const overrides = {}

    actor._applyAddEffect('system.skills.disableTrap.value', '+2', overrides)

    expect(actor.system.skills.disableTrap.value).toEqual(5)
    expect(overrides['system.skills.disableTrap.value']).toEqual(5)
  })

  test('_applyAddEffect on cleric skill NumberField (turnUnholy)', () => {
    const actor = new DCCActor()
    actor.system.skills = { turnUnholy: { value: 0 } }
    const overrides = {}

    actor._applyAddEffect('system.skills.turnUnholy.value', '1', overrides)

    expect(actor.system.skills.turnUnholy.value).toEqual(1)
    expect(overrides['system.skills.turnUnholy.value']).toEqual(1)
  })

  test('_applyAddEffect with negative delta on skill value', () => {
    const actor = new DCCActor()
    actor.system.skills = { sneakSilently: { value: '+1' } }
    const overrides = {}

    actor._applyAddEffect('system.skills.sneakSilently.value', '-2', overrides)

    expect(actor.system.skills.sneakSilently.value).toEqual(-1)
    expect(overrides['system.skills.sneakSilently.value']).toEqual(-1)
  })
})

describe('Active Effects - Skill otherMod modifier (#714)', () => {
  // Skill AEs must target the derived-only `otherMod` field, never the
  // editable `value` base. Applying to otherMod leaves the base untouched,
  // so the runaway-accumulation bug (effect overlaying the editable value,
  // which the sheet then re-persists) cannot occur.

  test('_applyAddEffect on skill otherMod leaves the base value untouched', () => {
    const actor = new DCCActor()
    actor.system.skills = { pickLock: { value: '0', otherMod: 0 } }
    const overrides = {}

    actor._applyAddEffect('system.skills.pickLock.otherMod', '3', overrides)

    expect(actor.system.skills.pickLock.otherMod).toEqual(3)
    expect(actor.system.skills.pickLock.value).toEqual('0') // base untouched
    expect(overrides['system.skills.pickLock.otherMod']).toEqual(3)
    expect(overrides['system.skills.pickLock.value']).toBeUndefined()
  })

  test('repeated otherMod application does not accumulate the base', () => {
    // Each data-prep cycle resets otherMod from source (0) before re-applying,
    // so the derived otherMod is always the single effect delta and the
    // editable base never grows.
    const actor = new DCCActor()
    actor.system.skills = { findTrap: { value: '+2', otherMod: 0 } }

    for (let i = 0; i < 5; i++) {
      actor.system.skills.findTrap.otherMod = 0 // simulate source reset per prep
      actor._applyAddEffect('system.skills.findTrap.otherMod', '1', {})
    }

    expect(actor.system.skills.findTrap.otherMod).toEqual(1)
    expect(actor.system.skills.findTrap.value).toEqual('+2')
  })
})

describe('Active Effects - Attack Bonus Adjustments', () => {
  test('Melee attack adjustment affects computed melee attack bonus', () => {
    const actor = createPCWithAttackSetup({ strValue: 14, strMod: 1 })
    const overrides = {}

    actor._applyAddEffect('system.details.attackHitBonus.melee.adjustment', '2', overrides)
    actor.computeMeleeAndMissileAttackAndDamage()

    // Base attack (+0) + STR (+1) + adjustment (+2) = +3
    expect(actor.system.details.attackHitBonus.melee.value).toEqual('+3')
  })

  test('Missile attack adjustment affects computed missile attack bonus', () => {
    const actor = createPCWithAttackSetup({ aglValue: 16, aglMod: 2 })
    const overrides = {}

    actor._applyAddEffect('system.details.attackHitBonus.missile.adjustment', '-1', overrides)
    actor.computeMeleeAndMissileAttackAndDamage()

    // Base attack (+0) + AGL (+2) + adjustment (-1) = +1
    expect(actor.system.details.attackHitBonus.missile.value).toEqual('+1')
  })

  test('Damage adjustment affects computed melee damage bonus', () => {
    const actor = createPCWithAttackSetup({ strValue: 14, strMod: 1 })
    const overrides = {}

    actor._applyAddEffect('system.details.attackDamageBonus.melee.adjustment', '3', overrides)
    actor.computeMeleeAndMissileAttackAndDamage()

    // STR (+1) + adjustment (+3) = +4
    expect(actor.system.details.attackDamageBonus.melee.value).toEqual('+4')
  })
})

describe('NPC Active Effects - Initiative', () => {
  test('NPC initiative includes otherMod when prepareDerivedData runs', () => {
    const actor = createNPC()
    actor.system.attributes.init.value = 2
    actor.system.attributes.init.otherMod = 3

    applyNPCInitBonus(actor)

    expect(actor.system.attributes.init.value).toEqual(5) // 2 + 3
  })

  test('NPC initiative handles negative otherMod', () => {
    const actor = createNPC()
    actor.system.attributes.init.value = 4
    actor.system.attributes.init.otherMod = -2

    applyNPCInitBonus(actor)

    expect(actor.system.attributes.init.value).toEqual(2) // 4 - 2
  })

  test('NPC initiative handles zero otherMod correctly', () => {
    const actor = createNPC()
    actor.system.attributes.init.value = 3
    actor.system.attributes.init.otherMod = 0

    applyNPCInitBonus(actor)

    expect(actor.system.attributes.init.value).toEqual(3)
  })

  test('NPC initiative handles missing otherMod gracefully', () => {
    const actor = createNPC()
    actor.system.attributes.init.value = 5
    // Don't set otherMod

    applyNPCInitBonus(actor)

    expect(actor.system.attributes.init.value).toEqual(5)
  })
})

describe('NPC Active Effects - AC', () => {
  test('NPC AC includes otherMod when computeAC is disabled', () => {
    const actor = createNPC()
    actor.system.attributes.ac.value = 14
    actor.system.attributes.ac.otherMod = 2
    actor.system.config.computeAC = false

    applyNPCACBonus(actor)

    expect(actor.system.attributes.ac.value).toEqual(16) // 14 + 2
  })

  test('NPC AC handles negative otherMod', () => {
    const actor = createNPC()
    actor.system.attributes.ac.value = 12
    actor.system.attributes.ac.otherMod = -3
    actor.system.config.computeAC = false

    applyNPCACBonus(actor)

    expect(actor.system.attributes.ac.value).toEqual(9) // 12 - 3
  })

  test('NPC AC does not apply otherMod when computeAC is enabled', () => {
    const actor = createNPC()
    actor.system.attributes.ac.value = 14
    actor.system.attributes.ac.otherMod = 2
    actor.system.config.computeAC = true

    applyNPCACBonus(actor)

    // Value should remain unchanged (computeAC would handle it separately)
    expect(actor.system.attributes.ac.value).toEqual(14)
  })

  test('NPC AC handles zero otherMod correctly', () => {
    const actor = createNPC()
    actor.system.attributes.ac.value = 15
    actor.system.attributes.ac.otherMod = 0
    actor.system.config.computeAC = false

    applyNPCACBonus(actor)

    expect(actor.system.attributes.ac.value).toEqual(15)
  })
})

describe('NPC Active Effects - Attack Roll Adjustments', () => {
  test('NPC melee attack includes adjustment in roll terms', () => {
    const actor = createNPC()
    actor.system.details.attackHitBonus = {
      melee: { value: '+0', adjustment: 2 },
      missile: { value: '+0', adjustment: 0 }
    }

    const terms = buildNPCAttackTerms(actor, { system: { melee: true } })

    expect(terms.length).toEqual(1)
    expect(terms[0].formula).toEqual(2)
    expect(terms[0].label).toEqual('MeleeAttackAdjustment')
  })

  test('NPC missile attack includes adjustment in roll terms', () => {
    const actor = createNPC()
    actor.system.details.attackHitBonus = {
      melee: { value: '+0', adjustment: 0 },
      missile: { value: '+0', adjustment: -1 }
    }

    const terms = buildNPCAttackTerms(actor, { system: { melee: false } })

    expect(terms.length).toEqual(1)
    expect(terms[0].formula).toEqual(-1)
    expect(terms[0].label).toEqual('MissileAttackAdjustment')
  })

  test('NPC attack does not add term when adjustment is zero', () => {
    const actor = createNPC()
    actor.system.details.attackHitBonus = {
      melee: { value: '+0', adjustment: 0 },
      missile: { value: '+0', adjustment: 0 }
    }

    const terms = buildNPCAttackTerms(actor, { system: { melee: true } })

    expect(terms.length).toEqual(0)
  })

  test('PC attack does not add adjustment term (already computed)', () => {
    const actor = createPC()
    actor.system.details.attackHitBonus = {
      melee: { value: '+3', adjustment: 2 },
      missile: { value: '+0', adjustment: 0 }
    }

    // buildNPCAttackTerms checks actor.isNPC, so PCs get no terms
    const terms = buildNPCAttackTerms(actor, { system: { melee: true } })

    expect(terms.length).toEqual(0)
  })
})

describe('NPC Active Effects - Damage Roll Adjustments', () => {
  test('NPC melee damage includes adjustment in formula', () => {
    const actor = createNPC()
    actor.system.details.attackDamageBonus = {
      melee: { value: '+0', adjustment: 3 },
      missile: { value: '+0', adjustment: 0 }
    }

    const result = applyNPCDamageAdjustment(actor, { system: { melee: true } }, '1d6+2')

    expect(result).toEqual('1d6+2+3')
  })

  test('NPC missile damage includes adjustment in formula', () => {
    const actor = createNPC()
    actor.system.details.attackDamageBonus = {
      melee: { value: '+0', adjustment: 0 },
      missile: { value: '+0', adjustment: 2 }
    }

    const result = applyNPCDamageAdjustment(actor, { system: { melee: false } }, '1d8')

    expect(result).toEqual('1d8+2')
  })

  test('NPC damage handles negative adjustment', () => {
    const actor = createNPC()
    actor.system.details.attackDamageBonus = {
      melee: { value: '+0', adjustment: -2 },
      missile: { value: '+0', adjustment: 0 }
    }

    const result = applyNPCDamageAdjustment(actor, { system: { melee: true } }, '1d6+1')

    expect(result).toEqual('1d6+1-2')
  })

  test('NPC damage does not modify formula when adjustment is zero', () => {
    const actor = createNPC()
    actor.system.details.attackDamageBonus = {
      melee: { value: '+0', adjustment: 0 },
      missile: { value: '+0', adjustment: 0 }
    }

    const result = applyNPCDamageAdjustment(actor, { system: { melee: true } }, '1d6+2')

    expect(result).toEqual('1d6+2')
  })

  test('PC damage does not add adjustment (already computed)', () => {
    const actor = createPC()
    actor.system.details.attackDamageBonus = {
      melee: { value: '+4', adjustment: 3 },
      missile: { value: '+0', adjustment: 0 }
    }

    // applyNPCDamageAdjustment checks actor.isNPC, so PCs get no modification
    const result = applyNPCDamageAdjustment(actor, { system: { melee: true } }, '1d6+4')

    expect(result).toEqual('1d6+4')
  })
})

describe('Active Effects - @-Variable Resolution', () => {
  test('resolveValue replaces @path with actor data value', () => {
    const actor = new DCCActor()
    actor.system.abilities.lck.value = 16
    actor.system.abilities.lck.mod = 2

    const result = DCCActiveEffect.resolveValue(actor, '@system.abilities.lck.mod')
    expect(result).toEqual('2')
  })

  test('resolveValue multiplies a reference by a whole number', () => {
    const actor = new DCCActor()
    actor.system.details.birthAugurLuckMod = -2
    expect(DCCActiveEffect.resolveValue(actor, '5 * @system.details.birthAugurLuckMod')).toEqual('-10')
  })

  test('resolveValue returns plain numbers unchanged', () => {
    const actor = new DCCActor()
    expect(DCCActiveEffect.resolveValue(actor, '5')).toEqual('5')
    expect(DCCActiveEffect.resolveValue(actor, '-2')).toEqual('-2')
    expect(DCCActiveEffect.resolveValue(actor, '+3')).toEqual('+3')
  })

  test('resolveValue returns non-string values unchanged', () => {
    const actor = new DCCActor()
    expect(DCCActiveEffect.resolveValue(actor, 5)).toEqual(5)
    expect(DCCActiveEffect.resolveValue(actor, null)).toEqual(null)
    expect(DCCActiveEffect.resolveValue(actor, undefined)).toEqual(undefined)
  })

  test('resolveValue handles undefined paths by returning 0', () => {
    const actor = new DCCActor()
    const result = DCCActiveEffect.resolveValue(actor, '@system.nonexistent.path')
    expect(result).toEqual('0')
  })

  test('resolveValue handles negative modifier values', () => {
    const actor = new DCCActor()
    actor.system.abilities.str.mod = -2

    const result = DCCActiveEffect.resolveValue(actor, '@system.abilities.str.mod')
    expect(result).toEqual('-2')
  })

  test('resolveValue handles zero values', () => {
    const actor = new DCCActor()
    actor.system.abilities.str.mod = 0

    const result = DCCActiveEffect.resolveValue(actor, '@system.abilities.str.mod')
    expect(result).toEqual('0')
  })

  test('resolveValue handles string values on actor by returning 0', () => {
    const actor = new DCCActor()
    actor.system.details.alignment = 'l'

    const result = DCCActiveEffect.resolveValue(actor, '@system.details.alignment')
    expect(result).toEqual('0')
  })

  test('melee attack adjustment works with @-variable reference', () => {
    const actor = createPCWithAttackSetup({ strValue: 14, strMod: 1 })
    actor.system.abilities.lck.value = 16
    actor.system.abilities.lck.mod = 2

    // Resolve the @-variable and apply as an add effect
    const resolvedValue = DCCActiveEffect.resolveValue(actor, '@system.abilities.lck.mod')
    const overrides = {}
    actor._applyAddEffect('system.details.attackHitBonus.melee.adjustment', resolvedValue, overrides)

    actor.computeMeleeAndMissileAttackAndDamage()

    // Base attack (+0) + STR (+1) + luck adjustment (+2) = +3
    expect(actor.system.details.attackHitBonus.melee.value).toEqual('+3')
  })

  test('applyActiveEffects resolves @-variable in effect changes end-to-end', () => {
    const actor = createPCWithAttackSetup({ strValue: 14, strMod: 1 })
    actor.system.abilities.lck.value = 16
    actor.system.abilities.lck.mod = 2

    // Add a mock effect with an @-variable value to the actor's effects collection
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'system.details.attackHitBonus.melee.adjustment', mode: 2, value: '@system.abilities.lck.mod' }
      ]
    }
    actor.effects = new global.Collection([['luck-effect', mockEffect]])

    actor.applyActiveEffects()
    actor.computeMeleeAndMissileAttackAndDamage()

    // Base attack (+0) + STR (+1) + luck adjustment (+2) = +3
    expect(actor.system.details.attackHitBonus.melee.value).toEqual('+3')
  })
})

describe('Active Effects - Overrides Tracking (#714)', () => {
  test('applyActiveEffects populates this.overrides with affected keys', () => {
    const actor = createNPC()
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'system.saves.frt.otherBonus', mode: 2, value: '-1' }
      ]
    }
    actor.effects = new global.Collection([['save-effect', mockEffect]])

    actor.applyActiveEffects()

    expect(actor.overrides).toBeDefined()
    expect(actor.overrides['system.saves.frt.otherBonus']).toEqual(-1)
  })

  test('applyActiveEffects tracks multiple overridden keys', () => {
    const actor = createNPC()
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'system.saves.frt.otherBonus', mode: 2, value: '-1' },
        { key: 'system.attributes.init.otherMod', mode: 2, value: '3' }
      ]
    }
    actor.effects = new global.Collection([['multi-effect', mockEffect]])

    actor.applyActiveEffects()

    expect(Object.keys(actor.overrides)).toContain('system.saves.frt.otherBonus')
    expect(Object.keys(actor.overrides)).toContain('system.attributes.init.otherMod')
  })

  test('NPC save derived values are tracked in overrides', () => {
    const actor = createNPC()
    actor.system.saves.frt.value = 2
    actor.system.saves.frt.otherBonus = -1

    applyNPCSaveBonuses(actor)

    expect(actor.system.saves.frt.value).toEqual(1)
    expect(actor.overrides['system.saves.frt.value']).toEqual(1)
  })

  test('NPC save overrides are not set when otherBonus is zero', () => {
    const actor = createNPC()
    actor.system.saves.frt.value = 2
    actor.system.saves.frt.otherBonus = 0

    applyNPCSaveBonuses(actor)

    expect(actor.system.saves.frt.value).toEqual(2)
    expect(actor.overrides['system.saves.frt.value']).toBeUndefined()
  })

  test('NPC init derived value is tracked in overrides', () => {
    const actor = createNPC()
    actor.system.attributes.init.value = 2
    actor.system.attributes.init.otherMod = 3

    applyNPCInitBonus(actor)

    expect(actor.system.attributes.init.value).toEqual(5)
    expect(actor.overrides['system.attributes.init.value']).toEqual(5)
  })

  test('NPC AC derived value is tracked in overrides', () => {
    const actor = createNPC()
    actor.system.attributes.ac.value = 14
    actor.system.attributes.ac.otherMod = 2
    actor.system.config.computeAC = false

    applyNPCACBonus(actor)

    expect(actor.system.attributes.ac.value).toEqual(16)
    expect(actor.overrides['system.attributes.ac.value']).toEqual(16)
  })

  test('NPC save bonus does not accumulate across multiple preparation cycles', () => {
    const actor = createNPC()
    actor.system.saves.ref.value = 3
    actor.system.saves.ref.otherBonus = -1

    // First cycle: value should become 2
    applyNPCSaveBonuses(actor)
    expect(actor.system.saves.ref.value).toEqual(2)

    // Simulate form NOT persisting the computed value (our fix)
    // by restoring the base value before next cycle
    actor.system.saves.ref.value = 3
    actor.overrides = {}

    // Second cycle: value should still be 2, not accumulated
    applyNPCSaveBonuses(actor)
    expect(actor.system.saves.ref.value).toEqual(2)
  })

  test('spellCheckOtherMod is tracked when modified by active effect', () => {
    const actor = createPC()
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'system.class.spellCheckOtherMod', mode: 2, value: '-1' }
      ]
    }
    actor.effects = new global.Collection([['spell-effect', mockEffect]])

    actor.applyActiveEffects()

    expect(actor.overrides['system.class.spellCheckOtherMod']).toBeDefined()
  })
})

describe('Active Effects - Dice Chain change type (#987)', () => {
  const applyChange = (actor, change) => {
    actor.effects = new global.Collection([['e', { disabled: false, isSuppressed: false, changes: [change] }]])
    actor.applyActiveEffects()
  }

  test('bumps a die along the chain', () => {
    const actor = createNPC()
    actor.system.attributes.actionDice = { value: '1d20' }
    applyChange(actor, { key: 'system.attributes.actionDice.value', type: 'diceChain', value: '1' })
    expect(actor.system.attributes.actionDice.value).toBe('1d24')
    expect(actor.overrides['system.attributes.actionDice.value']).toBe('1d24')
  })

  test('leaves a target that holds no die alone', () => {
    const actor = createNPC()
    actor.system.attributes.init.otherMod = 2
    applyChange(actor, { key: 'system.attributes.init.otherMod', type: 'diceChain', value: '1' })
    expect(actor.system.attributes.init.otherMod).toBe(2)
    expect(actor.overrides).toEqual({})
  })
})

describe('Active Effects - Custom mode fires applyActiveEffect hook (#736)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('custom-mode changes re-fire the applyActiveEffect hook so token-override modules (ATL) can apply', () => {
    // ATL drives token light/torches via custom-mode changes on ATL.* keys. Our
    // applyActiveEffects() fully replaces core's, so it must re-fire this hook or
    // those overrides silently no-op (#736).
    const hookSpy = vi.spyOn(global.Hooks, 'callAll')
    const actor = createPC()
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'ATL.light.dim', type: 'custom', value: '40' }
      ]
    }
    actor.effects = new global.Collection([['torch-effect', mockEffect]])

    actor.applyActiveEffects()

    const call = hookSpy.mock.calls.find(c => c[0] === 'applyActiveEffect')
    expect(call).toBeDefined()
    // (hook, actor, change, current, delta, overrides)
    expect(call[1]).toBe(actor)
    expect(call[2].key).toEqual('ATL.light.dim')
    expect(call[2].value).toEqual('40')
    expect(call[5]).toBe(actor.overrides)
  })

  test('a property mutated by an applyActiveEffect listener is recorded in overrides', () => {
    // Emulate a module (e.g. ATL) writing to an actor-owned property from the hook.
    vi.spyOn(global.Hooks, 'callAll').mockImplementation((hook, actor, change) => {
      if (hook === 'applyActiveEffect' && change?.key === 'system.attributes.init.value') {
        global.foundry.utils.setProperty(actor, change.key, 99)
      }
      return true
    })
    const actor = createPC()
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'system.attributes.init.value', type: 'custom', value: '99' }
      ]
    }
    actor.effects = new global.Collection([['init-effect', mockEffect]])

    actor.applyActiveEffects()

    expect(actor.overrides['system.attributes.init.value']).toEqual(99)
  })
})

describe('Active Effects - native token overrides route to the token (#736)', () => {
  test('token.* changes are stripped and stashed on tokenActiveEffectChanges, not applied to the actor', () => {
    // Core Foundry v14 routes `token.*` changes (e.g. token.light.dim) to the
    // TokenDocument by stripping the prefix and stashing them on the actor's
    // tokenActiveEffectChanges; TokenDocument#applyActiveEffects applies them. Our
    // replacement must reproduce that, or these changes crash writing a `token` field
    // the actor data model doesn't own. This is the module-free, core way (vs ATL).
    const actor = createPC()
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'token.light.dim', mode: 5, type: 'override', value: '60' },
        { key: 'token.light.bright', mode: 5, type: 'override', value: '30' }
      ]
    }
    actor.effects = new global.Collection([['torch-effect', mockEffect]])

    expect(() => actor.applyActiveEffects()).not.toThrow()

    const stashed = actor.tokenActiveEffectChanges.initial
    expect(stashed).toHaveLength(2)
    expect(stashed[0].key).toEqual('light.dim')
    expect(stashed[0].value).toEqual('60')
    expect(stashed[1].key).toEqual('light.bright')
    expect(stashed[1].value).toEqual('30')
    // Each routed change keeps an effect reference for core's downstream pipeline.
    expect(stashed[0].effect).toBe(mockEffect)
    // Token changes are NOT written to the actor (no phantom `token` field).
    expect(actor.overrides['token.light.dim']).toBeUndefined()
    expect(actor.overrides['light.dim']).toBeUndefined()
  })

  test('actor-targeting changes still apply alongside token.* changes', () => {
    // A mixed effect: one token override + one real actor change. The actor change
    // must still land while the token change is routed away.
    const actor = createPC()
    actor.system.attributes.init = { value: 0 }
    const mockEffect = {
      disabled: false,
      isSuppressed: false,
      changes: [
        { key: 'token.light.dim', mode: 5, type: 'override', value: '40' },
        { key: 'system.attributes.init.value', type: 'add', value: '2' }
      ]
    }
    actor.effects = new global.Collection([['mixed-effect', mockEffect]])

    actor.applyActiveEffects()

    expect(actor.tokenActiveEffectChanges.initial).toHaveLength(1)
    expect(actor.tokenActiveEffectChanges.initial[0].key).toEqual('light.dim')
    expect(actor.overrides['system.attributes.init.value']).toEqual(2)
  })
})
