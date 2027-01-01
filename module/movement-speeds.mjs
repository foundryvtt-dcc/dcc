/**
 * Reading the speed text of stat blocks and sheets (issue #1056).
 *
 * `attributes.speed.value` is the walking speed; `fly`, `swim`, `climb` and
 * `burrow` hold the other modes and `special` any leftover note. All are text,
 * so "30'" and "25/50/100" survive as typed. This file has no Foundry
 * dependencies: the data model, the stat block importer, the sheets and the
 * token ruler share it.
 */

/** The modes besides walking. Named after Foundry's movement actions. */
export const EXTRA_MOVEMENT_MODES = ['fly', 'swim', 'climb', 'burrow']

const MODE_WORDS = {
  walk: 'walk|walking|land',
  fly: 'fly|flying|flies|flight',
  swim: 'swim|swimming|swims',
  climb: 'climb|climbing|climbs',
  burrow: 'burrow|burrowing|burrows|dig|digging|digs'
}
const ANY_MODE = Object.values(MODE_WORDS).join('|')
const FEET = "(?:['’′]|ft\\.?|feet)"
const SEGMENT = new RegExp(`^(?:(${ANY_MODE})\\s+)?(\\d+\\s*${FEET}?)(?:\\s*(${ANY_MODE}))?(?:\\s*\\((.*)\\))?$`, 'i')
const PLAIN_DISTANCE = new RegExp(`^(\\d+)\\s*${FEET}?$`, 'i')
// "or", "and", commas and the like, but not inside parentheses. A slash
// between digits belongs to a list of speeds such as "25/50/100".
const SEPARATOR = /\s*(?:[,;&]|\/(?!\d)|\bor\b|\band\b)\s*(?![^(]*\))/i

function modeOf (word) {
  return Object.keys(MODE_WORDS).find(mode => MODE_WORDS[mode].split('|').includes(word.toLowerCase()))
}

/**
 * Sort text such as "20', 25' flying" into one speed per mode.
 * @param {string} text
 * @returns {{value: string, fly?: string, swim?: string, climb?: string, burrow?: string, special?: string}|null}
 *   null when there is nothing to sort, or when the walking speed can't be
 *   told from the rest; the text should then stay as it is
 */
export function splitSpeedText (text) {
  const speeds = {}
  const notes = []
  const unread = []
  for (const segment of String(text ?? '').trim().split(SEPARATOR).filter(Boolean)) {
    const [, before, distance, after, note] = segment.match(SEGMENT) ?? []
    const mode = modeOf(before ?? after ?? 'walk')
    if (!distance || (before && after) || speeds[mode]) {
      unread.push(segment)
      continue
    }
    speeds[mode] = distance.trim()
    if (note) notes.push(mode === 'walk' ? note : `${mode}: ${note}`)
  }
  const { walk, ...modes } = speeds
  const sorted = Object.keys(modes).length > 0
  if (walk ? !sorted && !unread.length : !sorted || unread.length) return null
  const special = [...unread, ...notes].join(', ')
  return { value: walk ?? "0'", ...modes, ...(special && { special }) }
}

/** Does a stored speed hold anything besides nothing or zero? */
export function hasSpeed (text) {
  const trimmed = String(text ?? '').trim()
  return trimmed !== '' && parseInt(trimmed) !== 0
}

/**
 * Sort a stored speed's text into its fields, in place. Also reads `other`,
 * which the stat block importer used to write and no schema field held.
 * @param {object} speed - source data of `attributes.speed`, maybe partial
 */
export function migrateSpeed (speed) {
  const addNote = note => {
    if (note && !String(speed.special ?? '').includes(note)) {
      speed.special = [speed.special, note].filter(Boolean).join(', ')
    }
  }
  const addModes = split => {
    for (const mode of EXTRA_MOVEMENT_MODES) {
      if (!split[mode]) continue
      if (!hasSpeed(speed[mode])) speed[mode] = split[mode]
      else if (parseInt(speed[mode]) !== parseInt(split[mode])) addNote(`${mode} ${split[mode]}`)
    }
    addNote(split.special)
  }

  const fromValue = splitSpeedText(speed.value)
  if (fromValue) {
    speed.value = fromValue.value
    addModes(fromValue)
  }
  const fromBase = splitSpeedText(speed.base)
  if (fromBase) speed.base = fromBase.value

  if (typeof speed.other === 'string') {
    const other = speed.other.trim()
    const fromOther = splitSpeedText(other)
    if (fromOther) addModes(fromOther)
    else addNote(other)
  }
  delete speed.other
}

/**
 * The speed in feet for a Foundry movement action, or null when the creature
 * has none or its text isn't a single distance.
 * @param {object} speed - `system.attributes.speed`
 * @param {string} action - walk, fly, swim, climb, burrow, ...
 * @returns {number|null}
 */
export function speedForAction (speed, action) {
  const text = action === 'walk' ? speed?.value : EXTRA_MOVEMENT_MODES.includes(action) ? speed?.[action] : null
  return Number(String(text ?? '').trim().match(PLAIN_DISTANCE)?.[1]) || null
}
