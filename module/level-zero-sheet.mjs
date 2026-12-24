/**
 * Level-zero characters exported as `sheetClass: 'Zero'`, a class that no sheet
 * uses. With no sheet assigned either, Foundry opened them on the first
 * registered Player sheet, and its first-open setup turned them into Clerics.
 * Used by `DCCActor._preCreate` (compendium and adventure imports) and by the
 * 0.76 world migration (characters imported earlier).
 */

const GENERIC_SHEET = 'dcc.DCCActorSheetGeneric'
const CORE_BOOK_PREGENS = 'Compendium.dcc-core-book.dcc-core-pregens-level-zero.'

/**
 * The update that puts a level-zero character on the Generic sheet without that
 * sheet's first-open setup renaming its class, or `null` when it doesn't apply.
 * A character with any other sheet assigned is left alone.
 *
 * @param {object} source - raw actor data (`actor._source`).
 * @returns {object|null}
 */
export function levelZeroSheetUpdate (source) {
  const assigned = source?.flags?.core?.sheetClass
  if (source?.type !== 'Player' || (assigned && assigned !== GENERIC_SHEET)) return null
  if (source.system?.details?.sheetClass?.toLowerCase() !== 'zero') return null
  return {
    'flags.core.sheetClass': GENERIC_SHEET,
    'system.details.sheetClass': 'Generic'
  }
}

/**
 * The update that turns an imported DCC core book level-zero pregen back from
 * the Cleric it became when opened, or `null` when it doesn't apply. Limited to
 * actors that came from that compendium, are still level 0, never had a sheet
 * chosen for them and show no sign of play as a Cleric (a deity or a spell).
 * Choosing the Cleric sheet undoes it.
 *
 * @param {object} source - raw actor data (`actor._source`).
 * @returns {object|null}
 */
export function levelZeroClericReset (source) {
  if (source?.type !== 'Player' || source.flags?.core?.sheetClass) return null
  if (!source._stats?.compendiumSource?.startsWith(CORE_BOOK_PREGENS)) return null
  const details = source.system?.details
  if (details?.sheetClass?.toLowerCase() !== 'cleric' || Number(details.level?.value) !== 0) return null
  if (source.system.class?.deity || source.items?.some((item) => item.type === 'spell')) return null
  return {
    'flags.core.sheetClass': GENERIC_SHEET,
    'system.details.sheetClass': 'Generic',
    'system.class.className': 'Zero-Level',
    'system.class.classLink': ''
  }
}
