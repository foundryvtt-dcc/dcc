/**
 * Apply the legacy GM-testing roll mutations to a Foundry Roll:
 *   - `options.forceCrit` (shift-click) forces a natural 20 — unless the
 *     rolled natural is already a 1 (you can't force-crit a fumble).
 *   - `options.forceFumble` (ctrl/meta+shift-click) forces a natural 1.
 *     Unconditional (a forced fumble always lands on 1); the `!== 1` guard
 *     just avoids a redundant no-op mutation.
 *
 * `fillRollOptions` makes the two flags mutually exclusive (shift =>
 * forceCrit, ctrl/meta+shift => forceFumble), but forceCrit is evaluated
 * first defensively. Mutates the Roll so chat shows the forced natural and
 * returns that value so the adapter feeds the same number to the lib's
 * roller closure. Mirrors `processSpellCheck`'s legacy force-crit /
 * force-fumble mutations so both code paths produce identical chat output.
 *
 * When neither flag applies, returns the natural unchanged.
 *
 * Shared by the skill-check and spell-check dispatchers (see
 * `actor.js` skill block + `actor/rolls-spell-mixin.mjs`), so it lives
 * here as a free function rather than inside either mixin.
 *
 * @param {Roll} foundryRoll - The evaluated Foundry Roll.
 * @param {number} natural - The pre-mutation natural die result.
 * @param {Object} options - Spell-check options bag. Reads `forceCrit` / `forceFumble`.
 * @returns {number} The natural value the lib should classify against.
 */
export function applyForceCritToFoundryRoll (foundryRoll, natural, options) {
  const count = rolledDiceCount(foundryRoll.dice?.[0])
  if (natural === count) return natural
  if (options?.forceCrit) {
    // Land on the rolled die's own max face, not a literal 20 — a smaller
    // action die (multiple-action-dice slot, spells-only die) can't roll a
    // 20, and the faces-aware crit detection keys off the die max. Matches
    // the forceCrit rule in processSpellCheck and the design doc.
    return setEveryDie(foundryRoll, natural, foundryRoll.dice?.[0]?.faces || 20, count)
  }
  if (options?.forceFumble) {
    return setEveryDie(foundryRoll, natural, 1, count)
  }
  return natural
}

/**
 * How many dice of a Foundry die term count toward its total: 2 for `2d12`,
 * 1 for `1d20` and for `2d20kh` (the dropped die is inactive).
 *
 * @param {Die} [die]
 * @returns {number}
 */
export function rolledDiceCount (die) {
  return die?.results?.filter?.(result => result.active !== false).length || 1
}

/**
 * Put every counted die of the roll's first term on `face`.
 * @private
 */
function setEveryDie (foundryRoll, natural, face, count) {
  const term = foundryRoll.terms[0]
  for (const result of term.results) {
    if (result.active !== false) result.result = face
  }
  const total = face * count
  term._total = total
  foundryRoll._total += total - natural
  return total
}
