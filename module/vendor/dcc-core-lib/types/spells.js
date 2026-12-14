/**
 * Spell System Types
 *
 * Comprehensive types for DCC spell casting including:
 * - Spell definitions (external JSON data)
 * - Spellbooks (character-specific spell knowledge)
 * - Mercurial magic effects
 * - Spell casting input/output
 * - Corruption and fumble results
 */
import { DCC_ABILITY_IDS } from "./system.js";
/**
 * Standard caster profiles for DCC classes
 */
export const CASTER_PROFILES = {
    wizard: {
        type: "wizard",
        spellCheckAbility: "int",
        usesMercurial: true,
        usesCorruption: true,
        usesDisapproval: false,
        canSpellburn: true,
        lostSpellRecovery: "rest",
        losesSpellOnFailure: true,
    },
    cleric: {
        type: "cleric",
        spellCheckAbility: "per",
        usesMercurial: false,
        usesCorruption: false,
        usesDisapproval: true,
        canSpellburn: false,
        lostSpellRecovery: "prayer",
        losesSpellOnFailure: false,
    },
    elf: {
        type: "elf",
        spellCheckAbility: "int",
        usesMercurial: true,
        usesCorruption: true,
        usesDisapproval: false,
        canSpellburn: true,
        lostSpellRecovery: "rest",
        losesSpellOnFailure: true,
    },
};
/**
 * Create an empty spellbook
 */
export function createEmptySpellbook() {
    return {
        spells: [],
    };
}
// =============================================================================
// Spellburn
// =============================================================================
/**
 * The abilities a standard spellburn draws from: Strength, Agility and
 * Stamina. Callers whose class burns other abilities pass their own list
 * to the spellburn helpers instead.
 */
export const DEFAULT_SPELLBURN_ABILITIES = ["str", "agl", "sta"];
/**
 * Create an empty spellburn commitment: 0 for each burnable ability.
 *
 * @param burnable - Abilities to include. Defaults to `DEFAULT_SPELLBURN_ABILITIES`.
 */
export function createEmptySpellburn(burnable = DEFAULT_SPELLBURN_ABILITIES) {
    const commitment = {};
    for (const ability of burnable) {
        commitment[ability] = 0;
    }
    return commitment;
}
/**
 * Calculate total spellburn points across every ability in the commitment.
 * Only DCC ability IDs count: any other key on the object is ignored, the
 * same as `validateSpellburn` and `applySpellburn` ignore it.
 */
export function totalSpellburn(commitment) {
    let total = 0;
    for (const ability of DCC_ABILITY_IDS) {
        total += commitment[ability] ?? 0;
    }
    return total;
}
