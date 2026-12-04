/**
 * Unit coverage for the *data-driven* migration branches inside
 * `migrateActorData` / `migrateItemData` (PR #720 test-coverage gap,
 * severity ≥ 6). These branches run on every world load against actual
 * document data rather than gating on a stored version, so before this
 * suite they were only exercised when Foundry booted a real world. The
 * V14 ActiveEffect numeric-mode → string-type converter is V14-critical:
 * a missed conversion silently breaks every effect on the document.
 *
 * The two helpers are exported from `migrations.js` for testing only
 * (they are internal migration helpers, not Foundry-facing API). Globals
 * (`game` / `foundry` / `fetch`) are stubbed per-test in the same style
 * as `check-migrations.test.js`; no live Foundry boot. Each fixture is
 * shaped to exercise exactly one branch so the asserted `updateData` keys
 * stay focused.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { migrateActorData, migrateItemData } from '../migrations.js'

let originalGame
let originalFoundry
let originalFetch

/**
 * A minimal `foundry.utils` surface the migration helpers touch:
 * - `deepClone` — fallback path when an effect has no `toObject()`
 * - `isEmpty` — gates the owned-item recursion in `migrateActorData`
 * - `mergeObject` — folds a non-empty owned-item update back onto the item
 */
function stubFoundry () {
  return {
    utils: {
      deepClone: (o) => structuredClone(o),
      isEmpty: (o) => o == null || (typeof o === 'object' && Object.keys(o).length === 0),
      mergeObject: (orig, upd) => Object.assign({}, orig, upd)
    }
  }
}

/**
 * A fully-migrated ("clean") actor whose every data-driven branch is a
 * no-op: alignment set, critRange / disapproval already numeric,
 * sheetClass present (so the className → sheetClass branch is skipped),
 * no effects, no items, no `_source` speed (so the #739 seed can't fire).
 * Each test clones this and perturbs exactly one field.
 */
function cleanActor () {
  return {
    system: {
      details: { alignment: 'n', critRange: 20, sheetClass: 'Warrior' },
      class: { className: 'Warrior', disapproval: 1 }
    }
  }
}

/** Build an ActiveEffect-like object exposing `toObject()` with the given changes. */
function effectWithChanges (changes) {
  return { toObject: () => ({ changes }) }
}

beforeEach(() => {
  originalGame = globalThis.game
  originalFoundry = globalThis.foundry
  originalFetch = globalThis.fetch
  // `migrateActorData` reads the stored version for its gated fixups. Default
  // to the ceiling so the version-gated branches (e.g. the 0.50 attackHitBonus
  // split) are no-ops for the data-driven cases below; the gated suite
  // overrides this per-test.
  globalThis.game = {
    i18n: { localize: vi.fn((k) => k) },
    settings: { get: vi.fn(() => 0.71) }
  }
  globalThis.foundry = stubFoundry()
})

afterEach(() => {
  globalThis.game = originalGame
  globalThis.foundry = originalFoundry
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('migrateActorData — no-op baseline', () => {
  test('a fully-migrated actor produces an empty updateData', async () => {
    expect(await migrateActorData(cleanActor())).toEqual({})
  })
})

// Version-gated fixup (issue #774): worlds at/below 0.50 predate the
// melee/missile attackHitBonus split, so their per-mode bonus must be seeded
// from the legacy flat attackBonus. Worlds in the (0.22, 0.66) band reach this
// branch because the data-model floor is now 0.22, not 0.66.
describe('migrateActorData — attackHitBonus from legacy attackBonus (<=0.50)', () => {
  test('seeds melee/missile attackHitBonus from attackBonus for a pre-0.50 world', async () => {
    globalThis.game.settings.get = vi.fn(() => 0.34)
    const actor = cleanActor()
    actor.system.details.attackBonus = '+3'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.attackHitBonus.melee.value': '+3',
      'system.details.attackHitBonus.missile.value': '+3'
    })
  })

  test('fires at the 0.50 boundary', async () => {
    globalThis.game.settings.get = vi.fn(() => 0.50)
    const actor = cleanActor()
    actor.system.details.attackBonus = '+1'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.attackHitBonus.melee.value': '+1',
      'system.details.attackHitBonus.missile.value': '+1'
    })
  })

  test('is a no-op for a post-0.50 world even when attackBonus is present', async () => {
    globalThis.game.settings.get = vi.fn(() => 0.67)
    const actor = cleanActor()
    actor.system.details.attackBonus = '+3'
    expect(await migrateActorData(actor)).toEqual({})
  })

  test('is a no-op when attackBonus is absent (nothing to copy)', async () => {
    globalThis.game.settings.get = vi.fn(() => 0.34)
    const actor = cleanActor()
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateActorData — luckyRoll → birthAugur', () => {
  test('copies a legacy luckyRoll into birthAugur', async () => {
    const actor = cleanActor()
    actor.system.details.luckyRoll = 'Born on the battlefield'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.birthAugur': 'Born on the battlefield'
    })
  })

  test('a falsy luckyRoll is left alone', async () => {
    const actor = cleanActor()
    actor.system.details.luckyRoll = ''
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateActorData — default alignment', () => {
  test('seeds lawful when alignment is missing', async () => {
    const actor = cleanActor()
    delete actor.system.details.alignment
    expect(await migrateActorData(actor)).toEqual({
      'system.details.alignment': 'l'
    })
  })

  test('an existing alignment is preserved', async () => {
    const actor = cleanActor()
    actor.system.details.alignment = 'c'
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateActorData — critRange string → number', () => {
  test('parses a numeric string', async () => {
    const actor = cleanActor()
    actor.system.details.critRange = '18'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.critRange': 18
    })
  })

  test('falls back to 20 for an unparseable string', async () => {
    const actor = cleanActor()
    actor.system.details.critRange = 'not-a-number'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.critRange': 20
    })
  })

  test('a numeric critRange is left alone', async () => {
    const actor = cleanActor()
    actor.system.details.critRange = 18
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateActorData — disapproval string → number', () => {
  test('parses a numeric string', async () => {
    const actor = cleanActor()
    actor.system.class.disapproval = '5'
    expect(await migrateActorData(actor)).toEqual({
      'system.class.disapproval': 5
    })
  })

  test('falls back to 1 for an unparseable string', async () => {
    const actor = cleanActor()
    actor.system.class.disapproval = 'broken'
    expect(await migrateActorData(actor)).toEqual({
      'system.class.disapproval': 1
    })
  })
})

describe('migrateActorData — sheetClass from className', () => {
  test('quick check 1: an English/internal class key maps to itself', async () => {
    const actor = cleanActor()
    delete actor.system.details.sheetClass
    actor.system.class.className = 'Wizard'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.sheetClass': 'Wizard'
    })
    // The locale lookup is never consulted for an English key.
    expect(globalThis.game.i18n.localize).not.toHaveBeenCalled()
  })

  test('quick check 2: a localized class name resolves to its internal key', async () => {
    // Only DCC.Cleric localizes to the stored className → only Cleric matches.
    globalThis.game.i18n.localize = vi.fn((key) =>
      key === 'DCC.Cleric' ? 'Kleriker' : key
    )
    const actor = cleanActor()
    delete actor.system.details.sheetClass
    actor.system.class.className = 'Kleriker'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.sheetClass': 'Cleric'
    })
  })

  test('edge case: an unknown third-party class falls back to its own name', async () => {
    // Force the buildClassNameLookup path: not an English key, no locale
    // match. Stub fetch so the lang-file loads add no extra mappings, so
    // the lookup contains only the English keys and the third-party name
    // falls through to itself.
    globalThis.fetch = vi.fn(async () => ({ json: async () => ({}) }))
    const actor = cleanActor()
    delete actor.system.details.sheetClass
    actor.system.class.className = 'Necromancer'
    expect(await migrateActorData(actor)).toEqual({
      'system.details.sheetClass': 'Necromancer'
    })
  })

  test('an actor that already has sheetClass is not re-derived', async () => {
    const actor = cleanActor()
    actor.system.details.sheetClass = 'Thief'
    actor.system.class.className = 'Wizard'
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateActorData — V14 ActiveEffect numeric mode → string type', () => {
  test.each([
    [0, 'custom'],
    [1, 'multiply'],
    [2, 'add'],
    [3, 'downgrade'],
    [4, 'upgrade'],
    [5, 'override']
  ])('converts numeric mode %i to type "%s" and deletes mode', async (mode, type) => {
    const actor = cleanActor()
    actor.effects = [effectWithChanges([{ key: 'system.abilities.str.value', mode, value: '2' }])]

    const updateData = await migrateActorData(actor)

    expect(updateData.effects).toHaveLength(1)
    const change = updateData.effects[0].changes[0]
    expect(change.type).toBe(type)
    expect(change).not.toHaveProperty('mode')
    // The non-mode fields are carried through untouched.
    expect(change.key).toBe('system.abilities.str.value')
    expect(change.value).toBe('2')
  })

  test('an unknown numeric mode falls back to "add"', async () => {
    const actor = cleanActor()
    actor.effects = [effectWithChanges([{ key: 'k', mode: 99, value: '1' }])]

    const updateData = await migrateActorData(actor)

    expect(updateData.effects[0].changes[0].type).toBe('add')
    expect(updateData.effects[0].changes[0]).not.toHaveProperty('mode')
  })

  test('a change already carrying a string type is left untouched (no effects update)', async () => {
    const actor = cleanActor()
    actor.effects = [effectWithChanges([{ key: 'k', type: 'add', value: '1' }])]

    expect(await migrateActorData(actor)).toEqual({})
  })

  test('a numeric mode is NOT converted when a type already coexists', async () => {
    // The guard requires `change.type === undefined`; a change that somehow
    // carries both is left alone rather than double-converted.
    const actor = cleanActor()
    actor.effects = [effectWithChanges([{ key: 'k', mode: 2, type: 'override', value: '1' }])]

    expect(await migrateActorData(actor)).toEqual({})
  })

  test('falls back to deepClone for an effect lacking toObject()', async () => {
    const actor = cleanActor()
    // Plain effect object (no toObject) → migration deepClones it.
    actor.effects = [{ changes: [{ key: 'k', mode: 5, value: '1' }] }]

    const updateData = await migrateActorData(actor)

    expect(updateData.effects[0].changes[0].type).toBe('override')
  })
})

describe('migrateActorData — #739 speed.base seed', () => {
  test('seeds base from the displayed value when base is the 30 default', async () => {
    const actor = cleanActor()
    actor._source = { system: { attributes: { speed: { base: '30', value: "40'" } } } }
    expect(await migrateActorData(actor)).toEqual({
      'system.attributes.speed.base': '40'
    })
  })

  test('seeds base from the displayed value when base is unset', async () => {
    const actor = cleanActor()
    actor._source = { system: { attributes: { speed: { value: '25' } } } }
    expect(await migrateActorData(actor)).toEqual({
      'system.attributes.speed.base': '25'
    })
  })

  test('a custom (non-30) base is preserved', async () => {
    const actor = cleanActor()
    actor._source = { system: { attributes: { speed: { base: '25', value: "40'" } } } }
    expect(await migrateActorData(actor)).toEqual({})
  })

  test('does not seed when the displayed value matches the base default', async () => {
    const actor = cleanActor()
    actor._source = { system: { attributes: { speed: { base: '30', value: '30' } } } }
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateActorData — action die seed from config.actionDice', () => {
  test('seeds a blank persisted value from the config string', async () => {
    const actor = cleanActor()
    actor._source = {
      system: {
        attributes: { actionDice: { value: '' } },
        config: { actionDice: '1d16' }
      }
    }
    expect(await migrateActorData(actor)).toEqual({
      'system.attributes.actionDice.value': '1d16'
    })
  })

  test('seeds an unset value and normalizes a multi-die config to the first die', async () => {
    const actor = cleanActor()
    actor._source = { system: { config: { actionDice: '1d20,1d16' } } }
    expect(await migrateActorData(actor)).toEqual({
      'system.attributes.actionDice.value': '1d20'
    })
  })

  test('normalizes an NPC multi-action config (2d20 = two d20 actions)', async () => {
    const actor = cleanActor()
    actor._source = { system: { config: { actionDice: '2d20' } } }
    expect(await migrateActorData(actor)).toEqual({
      'system.attributes.actionDice.value': '1d20'
    })
  })

  test('a value still at the 1d20 default adopts a differing config die (import drift)', async () => {
    // Actors imported before the importers set the value persisted the
    // schema default at creation — default + non-d20 config is drift.
    const actor = cleanActor()
    actor._source = {
      system: {
        attributes: { actionDice: { value: '1d20' } },
        config: { actionDice: '1d16' }
      }
    }
    expect(await migrateActorData(actor)).toEqual({
      'system.attributes.actionDice.value': '1d16'
    })
  })

  test('a value at the default with a matching config die is a no-op', async () => {
    const actor = cleanActor()
    actor._source = {
      system: {
        attributes: { actionDice: { value: '1d20' } },
        config: { actionDice: '1d20,1d16' } // first die 1d20 — no drift
      }
    }
    expect(await migrateActorData(actor)).toEqual({})
  })

  test('a non-default persisted value is preserved even when config differs', async () => {
    // A hand-edited sheet die is a real choice — never overwritten.
    const actor = cleanActor()
    actor._source = {
      system: {
        attributes: { actionDice: { value: '1d24' } },
        config: { actionDice: '1d16' }
      }
    }
    expect(await migrateActorData(actor)).toEqual({})
  })

  test('does not seed when the config is empty or carries no die', async () => {
    const actor = cleanActor()
    actor._source = {
      system: {
        attributes: { actionDice: { value: '' } },
        config: { actionDice: '' }
      }
    }
    expect(await migrateActorData(actor)).toEqual({})

    actor._source.system.config.actionDice = 'special'
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateActorData — owned item recursion', () => {
  test('folds a migrated owned item into updateData.items as an {_id, ...changes} delta', async () => {
    const actor = cleanActor()
    actor.items = [
      { _id: 'item1', effects: [effectWithChanges([{ key: 'k', mode: 2, value: '1' }])] },
      { _id: 'item2', effects: [] } // unchanged — must not appear in the update
    ]

    const updateData = await migrateActorData(actor)

    // Plain differential deltas keyed by _id — the shape Actor#update
    // persists to _source (#907 review); never merged live documents
    expect(updateData.items).toHaveLength(1)
    expect(updateData.items[0]._id).toBe('item1')
    expect(updateData.items[0].effects[0].changes[0].type).toBe('add')
  })

  test('owned items needing no migration are not included', async () => {
    const actor = cleanActor()
    actor.items = [{ _id: 'item1', effects: [] }]
    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('migrateItemData — V14 ActiveEffect numeric mode → string type', () => {
  test('converts a numeric mode to a string type and deletes mode', () => {
    const item = { effects: [effectWithChanges([{ key: 'k', mode: 4, value: '1' }])] }

    const updateData = migrateItemData(item)

    expect(updateData.effects).toHaveLength(1)
    const change = updateData.effects[0].changes[0]
    expect(change.type).toBe('upgrade')
    expect(change).not.toHaveProperty('mode')
  })

  test('an item with no effects produces an empty updateData', () => {
    expect(migrateItemData({ effects: [] })).toEqual({})
    expect(migrateItemData({})).toEqual({})
  })

  test('an item whose effect changes are already string-typed is a no-op', () => {
    const item = { effects: [effectWithChanges([{ key: 'k', type: 'add', value: '1' }])] }
    expect(migrateItemData(item)).toEqual({})
  })

  test('an unknown numeric mode falls back to "add"', () => {
    const item = { effects: [effectWithChanges([{ key: 'k', mode: 42, value: '1' }])] }
    expect(migrateItemData(item).effects[0].changes[0].type).toBe('add')
  })
})

// #1171: Item Piles used to unequip every transferred item, and only weapons
// and armor have an equip control, so effects on anything else stayed off.
describe('migrateItemData — re-equip items Item Piles left unequipped (#1171)', () => {
  test('re-equips an unequipped equipment item, leaving weapons and armor alone', () => {
    expect(migrateItemData({ type: 'equipment', _source: { system: { equipped: false } } }))
      .toEqual({ 'system.equipped': true })
    expect(migrateItemData({ type: 'armor', _source: { system: { equipped: false } } })).toEqual({})
    expect(migrateItemData({ type: 'weapon', _source: { system: { equipped: false, damageWeapon: '1d6' } } })).toEqual({})
  })

  test('does not fire once the world is migrated past 0.76', () => {
    globalThis.game.settings.get = vi.fn(() => 0.76)
    expect(migrateItemData({ type: 'equipment', _source: { system: { equipped: false } } })).toEqual({})
  })
})

// #907: persist the weapon-die split for legacy-shape weapons (`damage`
// stored with no `damageWeapon`). The runtime heuristic in item.js is gone,
// so this branch is what lets old weapons track the actor's current damage
// bonus. Only confident shapes are stamped; ambiguous formulas are left
// untouched and roll as stored.
describe('migrateItemData — legacy weapon-die split (#907)', () => {
  /** A legacy-shape weapon: `damage` persisted, no `damageWeapon`. */
  function legacyWeapon (damage, extra = {}) {
    return { type: 'weapon', system: { damage, damageWeapon: '', config: {}, ...extra } }
  }

  test('splits a bare-die formula without owner context', () => {
    expect(migrateItemData(legacyWeapon('1d4'))).toEqual({ 'system.damageWeapon': '1d4' })
  })

  test('splits die + matching melee bonus with owner context', () => {
    const updateData = migrateItemData(legacyWeapon('1d8-1'), { damageBonusMelee: '-1', damageBonusMissile: '+0' })
    expect(updateData).toEqual({ 'system.damageWeapon': '1d8' })
  })

  test('uses the missile bonus for non-melee weapons', () => {
    const updateData = migrateItemData(legacyWeapon('1d6+2', { melee: false }), { damageBonusMelee: '-1', damageBonusMissile: '+2' })
    expect(updateData).toEqual({ 'system.damageWeapon': '1d6' })
  })

  test('leaves ambiguous formulas untouched', () => {
    expect(migrateItemData(legacyWeapon('1d4+1'), { damageBonusMelee: '-1' })).toEqual({})
    expect(migrateItemData(legacyWeapon('1d8+2+@ab'), { damageBonusMelee: '+2' })).toEqual({})
    expect(migrateItemData(legacyWeapon('2d4+fire'))).toEqual({})
  })

  test('is a no-op when damageWeapon is already set or an override exists', () => {
    expect(migrateItemData({ type: 'weapon', system: { damage: '1d4', damageWeapon: '1d4', config: {} } })).toEqual({})
    expect(migrateItemData({ type: 'weapon', system: { damage: '1d4', damageWeapon: '', config: { damageOverride: '1d4' } } })).toEqual({})
    expect(migrateItemData({ type: 'weapon', system: { damage: '', damageWeapon: '', config: {} } })).toEqual({})
  })

  test('skipWeapons suppresses the split (NPC-owned weapons)', () => {
    expect(migrateItemData(legacyWeapon('1d4'), { skipWeapons: true })).toEqual({})
  })

  test('reads raw _source over prepared system data', () => {
    const item = {
      type: 'weapon',
      // Prepared data looks normalized, but the raw source is still legacy
      system: { damage: '1d4-1', damageWeapon: '1d4', config: {} },
      _source: { system: { damage: '1d4', damageWeapon: '', config: {} } }
    }
    expect(migrateItemData(item)).toEqual({ 'system.damageWeapon': '1d4' })
  })

  test('non-weapon items are never touched', () => {
    expect(migrateItemData({ type: 'equipment', system: { damage: '1d4', damageWeapon: '' } })).toEqual({})
  })
})

describe('migrateActorData — weapon context for the legacy weapon-die split (#907)', () => {
  test('a Player actor passes its damage bonuses so a matching baked-in modifier splits', async () => {
    const actor = cleanActor()
    actor.type = 'Player'
    actor.system.details.attackDamageBonus = { melee: { value: '-1' }, missile: { value: '+0' } }
    actor.items = [{ _id: 'weapon1', type: 'weapon', system: { damage: '1d8-1', damageWeapon: '', config: {} } }]

    const updateData = await migrateActorData(actor)

    expect(updateData.items).toEqual([{ _id: 'weapon1', 'system.damageWeapon': '1d8' }])
  })

  test('NPC-owned weapons are never split', async () => {
    const actor = cleanActor()
    actor.type = 'NPC'
    actor.items = [{ type: 'weapon', system: { damage: '1d4', damageWeapon: '', config: {} } }]

    expect(await migrateActorData(actor)).toEqual({})
  })

  test('an actor without bonus data still splits the unambiguous bare die', async () => {
    // Non-NPC actors missing attackDamageBonus (partial fixtures, odd
    // third-party data) pass empty bonuses — the bare-die case needs none
    const actor = cleanActor()
    actor.type = 'Player'
    actor.items = [{ _id: 'weapon1', type: 'weapon', system: { damage: '1d4', damageWeapon: '', config: {} } }]

    const updateData = await migrateActorData(actor)

    expect(updateData.items).toEqual([{ _id: 'weapon1', 'system.damageWeapon': '1d4' }])
  })

  test('a Player-owned ambiguous weapon produces no item update at all', async () => {
    const actor = cleanActor()
    actor.type = 'Player'
    actor.system.details.attackDamageBonus = { melee: { value: '-1' }, missile: { value: '+0' } }
    actor.items = [{ type: 'weapon', system: { damage: '1d8+5', damageWeapon: '', config: {} } }]

    expect(await migrateActorData(actor)).toEqual({})
  })
})

describe('Detect Secret Doors elf-default reset (#1000)', () => {
  const ELF_DETECT = { label: 'DCC.HeightenedSenses', ability: 'int', value: '+4', otherMod: 0 }
  const RESET = {
    'system.skills.detectSecretDoors.label': 'DCC.DetectSecretDoors',
    'system.skills.detectSecretDoors.ability': '',
    'system.skills.detectSecretDoors.value': '+0'
  }

  /** A Player whose raw source carries the given sheetClass + detectSecretDoors. */
  function playerWithDetect (sheetClass, detect) {
    const actor = cleanActor()
    actor.type = 'Player'
    actor.system.details.sheetClass = sheetClass
    actor._source = { system: { details: { sheetClass }, skills: { detectSecretDoors: { ...detect } } } }
    return actor
  }

  test('a non-elf Player on the untouched elf values is reset to the base default', async () => {
    expect(await migrateActorData(playerWithDetect('Warrior', ELF_DETECT))).toEqual(RESET)
  })

  test('a 0-level Player is reset', async () => {
    expect(await migrateActorData(playerWithDetect('Zero', ELF_DETECT))).toEqual(RESET)
  })

  test('a legacy dcc.DCCActorSheetWarrior sheetClass is reset', async () => {
    expect(await migrateActorData(playerWithDetect('dcc.DCCActorSheetWarrior', ELF_DETECT))).toEqual(RESET)
  })

  test('an elf keeps its Heightened Senses', async () => {
    expect(await migrateActorData(playerWithDetect('Elf', ELF_DETECT))).toEqual({})
  })

  test('a legacy elf with only className keeps its values while sheetClass is backfilled', async () => {
    const actor = playerWithDetect('', ELF_DETECT)
    actor.system.class.className = 'Elf'

    expect(await migrateActorData(actor)).toEqual({ 'system.details.sheetClass': 'Elf' })
  })

  test('homebrew classes are left alone, trait or not', async () => {
    expect(await migrateActorData(playerWithDetect('Elven-Rogue', ELF_DETECT))).toEqual({})
    expect(await migrateActorData(playerWithDetect('Anti-Cleric', ELF_DETECT))).toEqual({})
  })

  test('an edited value is left alone', async () => {
    expect(await migrateActorData(playerWithDetect('Warrior', { ...ELF_DETECT, value: '+5' }))).toEqual({})
  })

  test('a Player already on the base default is left alone', async () => {
    const actor = playerWithDetect('Warrior', { label: 'DCC.DetectSecretDoors', ability: '', value: '+0' })

    expect(await migrateActorData(actor)).toEqual({})
  })

  test('NPCs are never touched', async () => {
    const actor = playerWithDetect('Warrior', ELF_DETECT)
    actor.type = 'NPC'

    expect(await migrateActorData(actor)).toEqual({})
  })

  test('only runs for worlds below 0.73', async () => {
    globalThis.game.settings.get = vi.fn(() => 0.73)

    expect(await migrateActorData(playerWithDetect('Warrior', ELF_DETECT))).toEqual({})
  })
})
