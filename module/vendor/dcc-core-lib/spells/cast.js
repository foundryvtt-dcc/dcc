/**
 * Spell Casting Core
 *
 * Pure functions for casting spells and determining results.
 * Handles spell checks, result determination, and integration
 * with the table lookup system.
 */
import { totalSpellburn } from "../types/spells.js";
import { buildFormula, evaluateRoll } from "../dice/roll.js";
import { lookupTiered, determineTier } from "../tables/lookup.js";
// =============================================================================
// Spell Check Modifier Building
// =============================================================================
/**
 * Build the modifier list for a spell check.
 * Combines ability modifier, caster level, luck burn, spellburn, and situational modifiers.
 */
export function buildSpellCheckModifiers(input) {
    const modifiers = [];
    // Ability modifier
    if (input.abilityModifier !== 0) {
        const abilityName = getAbilityDisplayName(input.casterProfile.spellCheckAbility);
        modifiers.push({
            source: input.casterProfile.spellCheckAbility,
            value: input.abilityModifier,
            label: abilityName,
        });
    }
    // Caster level
    if (input.casterLevel > 0) {
        modifiers.push({
            source: "level",
            value: input.casterLevel,
            label: `Caster Level ${String(input.casterLevel)}`,
        });
    }
    // Luck burn
    if (input.luckBurn && input.luckBurn > 0) {
        const multiplier = input.luckMultiplier ?? 1;
        const luckValue = input.luckBurn * multiplier;
        modifiers.push({
            source: "luck",
            value: luckValue,
            label: multiplier === 1
                ? `Luck (${String(input.luckBurn)} burned)`
                : `Luck (${String(input.luckBurn)} × ${String(multiplier)})`,
        });
    }
    // Spellburn
    if (input.spellburn && input.casterProfile.canSpellburn) {
        const burnTotal = totalSpellburn(input.spellburn);
        if (burnTotal > 0) {
            modifiers.push({
                source: "spellburn",
                value: burnTotal,
                label: `Spellburn (${String(burnTotal)})`,
            });
        }
    }
    // Situational modifiers
    if (input.situationalModifiers) {
        for (const mod of input.situationalModifiers) {
            modifiers.push(mod);
        }
    }
    return modifiers;
}
/**
 * Get display name for an ability
 */
function getAbilityDisplayName(abilityId) {
    const names = {
        str: "Strength",
        agl: "Agility",
        sta: "Stamina",
        per: "Personality",
        int: "Intelligence",
        lck: "Luck",
    };
    return names[abilityId] ?? abilityId.toUpperCase();
}
// =============================================================================
// Spell Result Determination
// =============================================================================
/**
 * Find a spell result entry from inline results
 */
export function findInlineResult(results, roll) {
    for (const entry of results) {
        const max = entry.max ?? entry.min;
        if (roll >= entry.min && roll <= max) {
            return entry;
        }
    }
    return undefined;
}
/**
 * Minimum spell check total to succeed, by spell level (DCC RAW: 10 + 2 × level)
 */
export const SPELL_CHECK_THRESHOLDS = {
    1: 12,
    2: 14,
    3: 16,
    4: 18,
    5: 20,
};
/**
 * Get the minimum spell check threshold for a spell level
 */
export function getSpellCheckThreshold(spellLevel) {
    return SPELL_CHECK_THRESHOLDS[spellLevel] ?? 12 + (spellLevel - 1) * 2;
}
/**
 * Check if a spell check succeeded (met minimum threshold)
 */
export function didSpellCheckSucceed(total, spellLevel) {
    const threshold = getSpellCheckThreshold(spellLevel);
    return total >= threshold;
}
/**
 * Determine the spell result from a check total.
 * Uses inline results if available, otherwise falls back to table lookup.
 *
 * Without inline results or a table, the default tiers apply the spell-level
 * threshold: a total below `getSpellCheckThreshold(spell.level)` is a failure.
 * A missing or invalid level is treated as level 1.
 */
export function determineSpellResult(total, spell, resultTable) {
    // Try inline results first
    if (spell.results && spell.results.length > 0) {
        const entry = findInlineResult(spell.results, total);
        if (entry) {
            return {
                tier: entry.tier,
                entry,
                text: entry.text,
            };
        }
    }
    // Fall back to table lookup
    if (resultTable) {
        const result = lookupTiered(resultTable, total);
        if (result) {
            return {
                tier: result.tier,
                entry: result.entry,
                text: result.text,
            };
        }
        // If no exact entry, try to at least determine tier
        const tier = determineTier(resultTable, total);
        if (tier) {
            return { tier };
        }
    }
    // Default tiers based on DCC spell check conventions
    if (total <= 1) {
        return { tier: "lost" };
    }
    const level = Number.isFinite(spell.level) && spell.level >= 1 ? spell.level : 1;
    if (!didSpellCheckSucceed(total, level)) {
        return { tier: "failure" };
    }
    if (total <= 13) {
        return { tier: "success-minor" };
    }
    if (total <= 17) {
        return { tier: "success" };
    }
    if (total <= 23) {
        return { tier: "success-major" };
    }
    return { tier: "success-critical" };
}
/**
 * Does this caster lose the spell for the day on a failed spell check?
 * See `CasterProfile.losesSpellOnFailure`.
 */
export function losesSpellOnFailure(profile) {
    return profile.losesSpellOnFailure ?? !profile.usesDisapproval;
}
/**
 * Check if a result indicates the spell is lost.
 *
 * An entry's explicit `lost` flag always wins. Otherwise, with a caster
 * profile, DCC RAW applies: a wizard or elf loses the spell on any failed
 * check (`failure` or `lost` tier), and a cleric keeps it (a failed cleric
 * check raises disapproval instead). Without a profile, only the `lost`
 * tier counts.
 */
export function isSpellLostResult(entry, tier, profile) {
    // Check explicit lost flag
    if (entry && "lost" in entry && entry.lost) {
        return true;
    }
    if (profile) {
        return losesSpellOnFailure(profile) && (tier === "failure" || tier === "lost");
    }
    return tier === "lost";
}
/**
 * Check if a result triggers corruption
 */
export function triggersCorruption(entry, natural, profile) {
    // Must be a caster type that uses corruption
    if (!profile.usesCorruption) {
        return false;
    }
    // Check explicit corruption flag on entry
    if (entry && "corruption" in entry && entry.corruption) {
        return true;
    }
    // Natural 1 always triggers corruption check for wizards/elves
    if (natural === 1) {
        return true;
    }
    return false;
}
// =============================================================================
// Disapproval Handling
// =============================================================================
/**
 * Check if a spell check triggers disapproval (clerics only)
 */
export function checkDisapproval(natural, disapprovalRange) {
    return natural <= disapprovalRange;
}
/**
 * Calculate the disapproval-range increase this cast causes.
 *
 * DCC RAW (core rulebook, cleric magic): every failed spell check widens the
 * disapproval range by one, and a natural roll inside the range is an
 * automatic failure. So a natural inside the range (natural 1 included)
 * is a failed check and raises the range by exactly 1.
 *
 * Only in-range naturals are counted here. A check that fails on its total
 * (outside the range) also raises the range under RAW, but whether a total
 * fails depends on the spell's result table, so that increase is left to
 * the caller.
 *
 * Returns 0 when the profile sets `disapprovalIncreasesOnFailure: false`.
 *
 * @param natural - The natural spell-check roll
 * @param profile - The caster profile
 * @param disapprovalRange - Current disapproval range. When omitted, only a
 *   natural 1 counts (the range is always at least 1).
 */
export function calculateDisapprovalIncrease(natural, profile, disapprovalRange = 1) {
    if (!profile.usesDisapproval ||
        profile.disapprovalIncreasesOnFailure === false ||
        natural === undefined) {
        return 0;
    }
    return natural <= Math.max(1, disapprovalRange) ? 1 : 0;
}
// =============================================================================
// Critical / Fumble Detection
// =============================================================================
/**
 * Is this spell check a fumble? That is the lowest roll the dice can make:
 * a natural 1 on one die, a 2 on two dice.
 *
 * @param natural - The dice total before modifiers
 * @param count - How many dice were rolled
 */
export function isSpellCheckFumble(natural, count = 1) {
    return natural === count;
}
/**
 * Is this spell check a critical? That is the highest roll the dice can
 * make: a natural 20 on 1d20, a 24 on 2d12.
 *
 * @param natural - The dice total before modifiers
 * @param faces - The number of faces on each die
 * @param count - How many dice were rolled
 */
export function isSpellCheckCritical(natural, faces, count = 1) {
    return natural === faces * count;
}
// =============================================================================
// Main Spell Casting Function
// =============================================================================
/**
 * Cast a spell, performing the spell check and determining results.
 *
 * This is the main entry point for spell casting. It:
 * 1. Builds the modifier list
 * 2. Rolls the spell check (if mode is evaluate)
 * 3. Determines the result tier
 * 4. Handles critical/fumble detection
 * 5. Triggers events for UI integration
 *
 * Note: Corruption rolling, fumble tables, and mercurial effects
 * are handled by their respective modules - this function sets
 * the flags indicating when they should be triggered.
 */
export function castSpell(input, options = {}, events) {
    // Fire start event
    events?.onSpellCheckStart?.(input);
    // Build modifiers
    const modifiers = buildSpellCheckModifiers(input);
    // Determine die (default d20)
    const die = input.actionDie ?? "d20";
    const dieCount = Math.max(1, Math.trunc(input.actionDieCount ?? 1));
    // Build formula
    const formula = buildFormula(die, dieCount, modifiers);
    // Evaluate roll if needed
    const rollOptions = {
        mode: options.mode ?? "evaluate",
    };
    if (options.roller) {
        rollOptions.roller = options.roller;
    }
    const rollResult = evaluateRoll(formula, rollOptions);
    // Override natural if forced (for testing/GM)
    let natural = rollResult.natural;
    if (options.forceNatural !== undefined) {
        natural = options.forceNatural;
        // Recalculate total
        if (rollResult.total !== undefined && rollResult.natural !== undefined) {
            rollResult.total = rollResult.total - rollResult.natural + options.forceNatural;
        }
    }
    // Determine critical/fumble
    const fumble = natural !== undefined && isSpellCheckFumble(natural, dieCount);
    // A fumble on several dice counts as a natural 1, though it totals more
    const effectiveNatural = fumble ? 1 : natural;
    // DCC RAW (core rulebook, cleric magic): a natural roll inside the
    // disapproval range is an automatic failure, even when the total would
    // otherwise succeed. A natural roll inside the caster's
    // disapproval range is an automatic failure regardless of the total.
    // Natural 1 is already the fumble path; this covers 2..range — including
    // a would-be crit when the range has grown to swallow the die's max face.
    const disapprovalAutoFail = !fumble &&
        input.casterProfile.usesDisapproval &&
        input.disapprovalRange !== undefined &&
        natural !== undefined &&
        natural <= input.disapprovalRange;
    const critical = !disapprovalAutoFail &&
        natural !== undefined &&
        isSpellCheckCritical(natural, getDieFaces(die), dieCount);
    // Natural 1 on a spell check is a fumble. Per DCC RAW (core rulebook,
    // spell-check chapter), a fumble eliminates modifiers — the total used
    // for result-table lookup is exactly 1, not `natural + modifiers`. This
    // is what allows patron-spell entries like Bobugbubilz's Tadpole
    // Transformation "roll 1: Lost, failure, and patron taint" to fire for
    // high-modifier wizards; without this rule the +5 INT mod would push
    // the effective roll off the taint row. A disapproval-range natural is
    // forced to the failure row the same way.
    let total = rollResult.total;
    if ((fumble || disapprovalAutoFail) && total !== undefined) {
        total = 1;
    }
    // Determine result tier
    let tier;
    let resultText;
    let resultEntry;
    if (total !== undefined) {
        // Force tier if specified
        if (options.forceTier) {
            tier = options.forceTier;
        }
        else {
            const result = determineSpellResult(total, input.spell, input.resultTable);
            if (result) {
                tier = result.tier;
                resultText = result.text;
                resultEntry = result.entry;
            }
        }
    }
    // Determine if spell is lost
    const spellLost = tier !== undefined && isSpellLostResult(resultEntry, tier, input.casterProfile);
    // Check for corruption trigger
    const corruptionTriggered = !options.skipCorruption &&
        triggersCorruption(resultEntry, effectiveNatural, input.casterProfile);
    // Calculate disapproval increase
    const disapprovalIncrease = calculateDisapprovalIncrease(effectiveNatural, input.casterProfile, input.disapprovalRange);
    let newDisapprovalRange;
    if (input.casterProfile.usesDisapproval && input.disapprovalRange !== undefined) {
        newDisapprovalRange = input.disapprovalRange + disapprovalIncrease;
    }
    // Get manifestation from result if available
    let manifestation;
    if (resultEntry && "manifestation" in resultEntry) {
        manifestation = resultEntry.manifestation;
    }
    // Override with spellbook entry manifestation if set. Skipped for
    // "naked" casts (no spellbookEntry — see SpellCastInput.spellbookEntry
    // doc) — those callers don't carry a stored manifestation override.
    if (input.spellbookEntry?.manifestation) {
        manifestation = input.spellbookEntry.manifestation;
    }
    // Build result - start with required fields
    const result = {
        spellId: input.spell.id,
        die,
        formula,
        modifiers,
        critical,
        fumble,
        disapprovalAutoFail,
        spellLost,
        corruptionTriggered,
        disapprovalIncrease,
        luckBurned: input.luckBurn ?? 0,
        patronTaintChecked: false,
        patronTaintAcquired: false,
    };
    // Add optional fields only if they have values (exactOptionalPropertyTypes)
    if (natural !== undefined) {
        result.natural = natural;
    }
    if (total !== undefined) {
        result.total = total;
    }
    if (tier !== undefined) {
        result.tier = tier;
    }
    if (resultText !== undefined) {
        result.resultText = resultText;
    }
    if (resultEntry?.effect !== undefined) {
        result.effect = resultEntry.effect;
    }
    if (newDisapprovalRange !== undefined) {
        result.newDisapprovalRange = newDisapprovalRange;
    }
    if (!options.skipMercurial && input.spellbookEntry?.mercurialEffect) {
        result.mercurialEffect = input.spellbookEntry.mercurialEffect;
    }
    if (input.spellburn) {
        result.spellburnApplied = input.spellburn;
    }
    if (manifestation !== undefined) {
        result.manifestation = manifestation;
    }
    // Fire events
    events?.onSpellCheckComplete?.(result);
    if (critical) {
        events?.onCritical?.(result);
    }
    if (fumble) {
        events?.onFumble?.(result);
    }
    if (spellLost) {
        events?.onSpellLost?.(result);
    }
    if (disapprovalIncrease > 0 && newDisapprovalRange !== undefined) {
        events?.onDisapprovalIncreased?.(result, newDisapprovalRange);
    }
    if (input.spellburn && totalSpellburn(input.spellburn) > 0) {
        events?.onSpellburnApplied?.(input.spellburn);
    }
    if (!options.skipMercurial && input.spellbookEntry?.mercurialEffect) {
        events?.onMercurialEffect?.(input.spellbookEntry.mercurialEffect, result);
    }
    return result;
}
/**
 * Get the number of faces on a die
 */
function getDieFaces(die) {
    return parseInt(die.slice(1), 10);
}
// =============================================================================
// Utility Functions
// =============================================================================
/**
 * Get the default caster profile for a class
 */
export function getCasterProfile(classId) {
    const profiles = {
        wizard: {
            type: "wizard",
            spellCheckAbility: "int",
            usesMercurial: true,
            usesCorruption: true,
            usesDisapproval: false,
            canSpellburn: true,
            lostSpellRecovery: "rest",
        },
        cleric: {
            type: "cleric",
            spellCheckAbility: "per",
            usesMercurial: false,
            usesCorruption: false,
            usesDisapproval: true,
            canSpellburn: false,
            lostSpellRecovery: "prayer",
        },
        elf: {
            type: "elf",
            spellCheckAbility: "int",
            usesMercurial: true,
            usesCorruption: true,
            usesDisapproval: false,
            canSpellburn: true,
            lostSpellRecovery: "rest",
        },
    };
    return profiles[classId];
}
/**
 * Check if a result is a success (any success tier)
 */
export function isSuccess(tier) {
    if (!tier)
        return false;
    return tier.startsWith("success");
}
/**
 * Check if a result is a failure (failure or lost)
 */
export function isFailure(tier) {
    if (!tier)
        return true;
    return tier === "failure" || tier === "lost";
}
/**
 * Calculate the total modifier sum from a spell check modifiers list
 */
export function getSpellCheckTotalModifier(modifiers) {
    return modifiers.reduce((sum, mod) => sum + mod.value, 0);
}
