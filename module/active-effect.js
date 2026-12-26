/* global ActiveEffect, foundry */

/**
 * Custom ActiveEffect class for DCC system
 *
 * Changes are applied by `DCCActor#applyActiveEffects`
 * (`module/actor/active-effects-mixin.mjs`), which replaces core's
 * implementation: equipped-item gating, signed-string values and dice-chain
 * bumps all live there. This class carries the @-reference resolver that it
 * uses.
 */
export default class DCCActiveEffect extends ActiveEffect {
  /**
   * Resolve @-variable references in an effect value string
   * Replaces @path.to.property with the actual value from the actor's data
   * Uses @-path syntax similar to Foundry roll formulas, but resolves against
   * the actor object directly (not roll data), so paths must include the system. prefix
   * A reference can be multiplied by a whole number: `5 * @path` (Wild child's
   * birth augur is 5' of speed per point)
   * @param {Actor} actor - The actor to resolve values from
   * @param {*} value - The raw effect value (may contain @references if string)
   * @returns {*} - Strings get references replaced by numbers; non-strings pass through unchanged
   */
  static resolveValue (actor, value) {
    if (!actor || typeof value !== 'string' || !value.includes('@')) return value
    const result = value.replace(/@([a-zA-Z0-9_.]+)/g, (match, path) => {
      try {
        const resolved = foundry.utils.getProperty(actor, path)
        if (resolved === undefined || resolved === null) {
          console.warn(`DCC | Active Effect @-reference '${match}' resolved to undefined on actor '${actor.name ?? 'unknown'}'`)
          return '0'
        }
        const num = Number(resolved)
        if (isNaN(num)) {
          console.warn(`DCC | Active Effect @-reference '${match}' resolved to non-numeric value '${resolved}' on actor '${actor.name ?? 'unknown'}'`)
          return '0'
        }
        return String(num)
      } catch {
        console.warn(`DCC | Active Effect @-reference '${match}' failed to resolve on actor '${actor.name ?? 'unknown'}'`)
        return '0'
      }
    })
    const product = result.match(/^\s*([+-]?\d+)\s*\*\s*([+-]?\d+)\s*$/)
    return product ? String(parseInt(product[1]) * parseInt(product[2])) : result
  }
}
