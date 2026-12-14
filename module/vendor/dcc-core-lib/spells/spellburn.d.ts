/**
 * Spellburn Module
 *
 * Pure functions for wizard/elf spellburn mechanics.
 * Spellburn allows casters to temporarily sacrifice ability scores for
 * bonuses to spell checks. Strength, Agility and Stamina by default; a
 * homebrew or module class can pass its own list of burnable abilities.
 */
import type { SpellburnCommitment } from "../types/spells.js";
import type { AbilityScores } from "../types/character.js";
import type { DCCAbilityId } from "../types/system.js";
/**
 * Result of validating a spellburn commitment
 */
export interface SpellburnValidationResult {
    /** Whether the spellburn is valid */
    valid: boolean;
    /** Error messages if invalid */
    errors: string[];
    /** Warning messages (valid but potentially problematic) */
    warnings: string[];
}
/**
 * Validate that a spellburn commitment is possible given current ability scores.
 *
 * Rules:
 * - Cannot burn more than the current score (an ability may be burned all
 *   the way to 0). Per DCC RAW this is permitted and is potentially lethal:
 *   burning Stamina to 0 kills the caster.
 * - Can only burn from the caster's burnable abilities (Strength, Agility
 *   and Stamina unless `burnable` says otherwise)
 *
 * @param abilities - The caster's current ability scores
 * @param commitment - Points to burn per ability
 * @param burnable - Abilities this caster may burn. Defaults to
 *   `DEFAULT_SPELLBURN_ABILITIES`.
 */
export declare function validateSpellburn(abilities: AbilityScores, commitment: SpellburnCommitment, burnable?: readonly DCCAbilityId[]): SpellburnValidationResult;
/**
 * Get the maximum spellburn possible for each burnable ability
 *
 * @param burnable - Abilities to include. Defaults to `DEFAULT_SPELLBURN_ABILITIES`.
 */
export declare function getMaxSpellburn(abilities: AbilityScores, burnable?: readonly DCCAbilityId[]): SpellburnCommitment;
/**
 * Get total maximum spellburn across all burnable abilities
 *
 * @param burnable - Abilities to include. Defaults to `DEFAULT_SPELLBURN_ABILITIES`.
 */
export declare function getTotalMaxSpellburn(abilities: AbilityScores, burnable?: readonly DCCAbilityId[]): number;
/**
 * Apply spellburn to ability scores.
 * Returns new ability scores with reduced current values for every ability
 * in the commitment.
 *
 * Note: This function does NOT validate - call validateSpellburn first.
 */
export declare function applySpellburn(abilities: AbilityScores, commitment: SpellburnCommitment): AbilityScores;
/**
 * Recover spellburn damage (1 point per day per ability).
 * Returns new ability scores with recovered values.
 *
 * @param burnable - Abilities to recover. Defaults to `DEFAULT_SPELLBURN_ABILITIES`;
 *   pass the same list the caster burns from.
 */
export declare function recoverSpellburn(abilities: AbilityScores, pointsPerAbility?: number, burnable?: readonly DCCAbilityId[]): AbilityScores;
/**
 * Fully recover all spellburn damage.
 * Restores every burnable ability to its max value.
 *
 * @param burnable - Abilities to recover. Defaults to `DEFAULT_SPELLBURN_ABILITIES`;
 *   pass the same list the caster burns from.
 */
export declare function fullyRecoverSpellburn(abilities: AbilityScores, burnable?: readonly DCCAbilityId[]): AbilityScores;
/**
 * Get the current spellburn damage (difference between max and current)
 * for each burnable ability.
 *
 * @param burnable - Abilities to include. Defaults to `DEFAULT_SPELLBURN_ABILITIES`;
 *   pass the same list the caster burns from.
 */
export declare function getSpellburnDamage(abilities: AbilityScores, burnable?: readonly DCCAbilityId[]): SpellburnCommitment;
/**
 * Check if any spellburn damage remains on a burnable ability
 *
 * @param burnable - Abilities to check. Defaults to `DEFAULT_SPELLBURN_ABILITIES`;
 *   pass the same list the caster burns from.
 */
export declare function hasSpellburnDamage(abilities: AbilityScores, burnable?: readonly DCCAbilityId[]): boolean;
