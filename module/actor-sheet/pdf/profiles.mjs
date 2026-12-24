/* global CONFIG, game */

import { alignmentRelation } from '../../lay-on-hands-heal.mjs'
import { ensurePlus } from '../../utilities.js'

const profiles = new Map()
const isName = (value) => typeof value === 'string' && value.trim().length > 0
const isRecord = (value) => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))
const classIdOf = (value) => typeof value === 'string' ? value.trim().toLowerCase() : null

function copyFieldNames (names, label, required) {
  if (!Array.isArray(names) || (required && names.length === 0) || ![...names].every(isName) || new Set(names).size !== names.length) {
    throw new TypeError(`PDF profile ${label} must be an array of distinct nonempty field names`)
  }
  return Object.freeze([...names])
}

function copyFields (fields, label) {
  if (!isRecord(fields) || Reflect.ownKeys(fields).some((key) => !isName(key) || typeof fields[key] !== 'function')) {
    throw new TypeError(`PDF profile ${label} must be a record of field functions`)
  }
  return Object.freeze({ ...fields })
}

/** Register a form signature and its exact PDF field names. Field functions receive (values, actor). */
export function registerPdfSheetProfile (descriptor) {
  if (!isRecord(descriptor)) throw new TypeError('PDF profile descriptor must be a record')
  const { id, classId, signature, fields, classFields = {}, portraitField, label } = descriptor
  if (!isName(id) || !isName(classId) || !isRecord(signature)) throw new TypeError('Invalid PDF profile id, classId, or signature')
  if (portraitField !== undefined && !isName(portraitField)) throw new TypeError('Invalid PDF profile portrait field')
  if (label !== undefined && !isName(label)) throw new TypeError('Invalid PDF profile label')
  if (profiles.has(id)) throw new Error(`Duplicate PDF profile id: ${id}`)
  const all = copyFieldNames(signature.all, 'signature.all', true)
  const none = copyFieldNames(signature.none === undefined ? [] : signature.none, 'signature.none', false)
  if (all.some((name) => none.includes(name))) throw new Error(`Overlapping PDF profile signature fields: ${id}`)
  const sameNames = (a, b) => a.length === b.length && a.every((name) => b.includes(name))
  for (const profile of profiles.values()) {
    if (sameNames(all, profile.signature.all) && sameNames(none, profile.signature.none)) {
      throw new Error(`Duplicate PDF profile signature: ${id}`)
    }
  }
  const core = copyFields(fields, 'fields')
  const extra = copyFields(classFields, 'classFields')
  if (Object.keys(core).some((name) => Object.hasOwn(extra, name)) ||
    (portraitField !== undefined && (Object.hasOwn(core, portraitField) || Object.hasOwn(extra, portraitField)))) {
    throw new Error(`Overlapping PDF profile field mappings: ${id}`)
  }
  profiles.set(id, Object.freeze({
    id,
    classId: classIdOf(classId),
    signature: Object.freeze({ all, none }),
    fields: core,
    classFields: extra,
    ...(portraitField === undefined ? {} : { portraitField }),
    ...(label === undefined ? {} : { label })
  }))
}

/** Display name for a profile id: its localized label, or the id when the profile has none or is unknown. */
export function pdfSheetProfileLabel (id) {
  const label = profiles.get(id)?.label
  return label ? game.i18n.localize(label) : id
}

/** Do not guess if the form has no known signature or matches several. */
export function detectPdfSheetProfile (fieldNames) {
  const names = new Set(fieldNames)
  let match = null
  for (const profile of profiles.values()) {
    if (!profile.signature.all.every((name) => names.has(name)) || profile.signature.none.some((name) => names.has(name))) continue
    if (match) return null
    match = profile
  }
  return match
}

export function matchesPdfClass (profile, values) {
  return profile.classId === 'zero-level' ? values.stats?.level === 0 : profile.classId === classIdOf(values.identity?.classId)
}

/** Resolve the built-in or registered profile that belongs to an actor's class and level. */
export function pdfProfileForActor (actor) {
  const classId = classIdOf(actor?.classId) ?? classIdOf(actor?.system?.details?.sheetClass)
  if (classId && classId !== 'zero-level') {
    for (const profile of profiles.values()) {
      if (profile.classId === classId) return profile
    }
  }
  if (actor?.system?.details?.level?.value === 0) {
    for (const profile of profiles.values()) {
      if (profile.classId === 'zero-level') return profile
    }
  }
  return null
}

const printable = (value) => value == null ? null : String(value).trim() || null
const field = (path, format = printable) => {
  const keys = path.split('.')
  return (values) => format(keys.reduce((result, key) => result?.[key], values))
}
const compactCombatReaders = new WeakSet()
const combatField = (path) => {
  const read = field(path)
  compactCombatReaders.add(read)
  return read
}
export const usesCompactCombatText = (reader) => compactCombatReaders.has(reader)

const signed = (value) => printable(ensurePlus(value))
const alignmentText = (value) => {
  const id = printable(value)?.charAt(0).toLowerCase()
  const label = id && CONFIG.DCC.alignments[id]
  return label ? game.i18n.localize(label) : printable(value)
}
const relativeAlignments = (relation) => ({ identity }) => printable(Object.keys(CONFIG.DCC.alignments)
  .filter((id) => alignmentRelation(identity?.alignment, id) === relation)
  .map(alignmentText).join(', '))

function splitWords (value, limit) {
  const text = printable(value)?.replace(/\s+/g, ' ')
  if (!text || text.length <= limit) return [text ?? null, null]
  // shortcut: approximate the first box width in characters; the filler checks actual font metrics.
  const cut = text.lastIndexOf(' ', limit)
  if (cut > 0) return [text.slice(0, cut), text.slice(cut + 1)]
  const characters = Array.from(text)
  return [characters.slice(0, limit).join(''), characters.slice(limit).join('') || null]
}

export function itemLineParts ({ name, quantity, containerName, damage, damageIsMeleeOnly, acBonus, coinAmount }) {
  if (!name) return null
  const count = quantity != null && Number(quantity) !== 1 ? ` ×${quantity}` : ''
  const printableDamage = printable(damage)?.replace(/(?<=[\d)\]])\+0(?=\[[^\]]*\]$|$)/, '') ?? null
  const label = printableDamage && damageIsMeleeOnly ? game.i18n.localize('DCC.PdfMeleeShort') : null
  const detail = printableDamage ?? printable(coinAmount) ?? signed(printable(acBonus))
  const keepSuffix = detail ? ` (${label ? `${label}: ` : ''}${detail})` : ''
  const bareSuffix = label ? ` (${detail})` : ''
  const optionalSuffix = containerName ? ` [${containerName}]` : ''
  return { text: `${name}${count}${keepSuffix}`, keepSuffix, bareSuffix, optionalSuffix }
}

export function itemLine (item) {
  const parts = itemLineParts(item)
  return parts ? parts.text + parts.optionalSuffix : null
}
export const itemList = (items = []) => printable(items.map(itemLine).filter(Boolean).join('\n'))

export const currencyAmount = (id, amount) => `${Number(amount)} ${game.i18n.localize(`DCC.CurrencyShort${id.toUpperCase()}`)}`

function resolvedCoinAmounts (item, currency) {
  const amounts = Object.entries(currency).map(([id]) => [id, item.value?.[id] ?? 0])
  return amounts.every(([, amount]) => Number.isInteger(Number(amount))) ? amounts : null
}

export const resolvedCoins = (item, currency) => item.isCoins ? resolvedCoinAmounts(item, currency) : null

export const coinAmount = (amounts) => amounts.filter(([, amount]) => Number(amount) !== 0)
  .map(([id, amount]) => currencyAmount(id, amount)).join(', ')

function treasureText ({ treasure }) {
  if (!treasure) return null
  const coins = Object.keys(treasure.currency)
  const total = Object.fromEntries(coins.map((id) => [id, Number(treasure.currency[id]) || 0]))
  const lines = []
  const containedCoins = []
  for (const item of treasure.items) {
    const amounts = resolvedCoins(item, treasure.currency)
    if (amounts) {
      for (const [id, amount] of amounts) total[id] += Number(amount)
      if (item.containerName) containedCoins.push(itemLine(item))
    } else {
      lines.push(itemLine(item))
    }
  }
  const funds = coins.filter((id) => total[id] !== 0)
    .map((id) => currencyAmount(id, total[id])).join(', ')
  return printable([funds, ...lines, ...containedCoins].filter(Boolean).join('\n'))
}

const abilities = [
  ['str', ['STR', 'ST'], ['Strength', 'str mod']],
  ['agl', ['AGI', 'A'], ['Agi', 'Agi mod']],
  ['sta', ['STA', 'S'], ['sta', 'sta mod']],
  ['per', ['PER', 'P'], ['Personality', 'Per Mod']],
  ['lck', ['LUCK', 'L'], ['Luck', 'Luck Mod']],
  ['int', ['INT', 'I'], ['Int', 'Int mod']]
]
const abilityFields = (zeroLevel) => Object.fromEntries(abilities.flatMap(([id, standard, zero]) => {
  const [score, modifier] = zeroLevel ? zero : standard
  return [[score, field(`stats.abilities.${id}.value`)], [modifier, field(`stats.abilities.${id}.mod`, signed)]]
}))

const common = {
  'Character Name': field('identity.name'),
  Occupation: field('identity.occupation'),
  Class: field('identity.className'),
  Alignment: field('identity.alignment', alignmentText),
  Level: field('stats.level'),
  XP: field('stats.xp'),
  Speed: field('stats.speed'),
  AC: field('stats.ac'),
  Init: field('stats.initiative'),
  Attack: combatField('stats.attackBonus'),
  'Crit Die': field('stats.critical.die'),
  'Crit Table': field('stats.critical.table'),
  Weapons: field('equipment.weapons', itemList),
  Armor: ({ equipment }) => itemList(equipment?.items.filter(({ category }) => category === 'armor')),
  Equipment: ({ equipment }) => itemList(equipment?.items.filter(({ category }) => category !== 'armor')),
  Treasure: treasureText
}
const classCore = {
  ...common,
  ...abilityFields(false),
  'Class Title': field('identity.title'),
  HP: field('stats.hp.max'),
  R: field('stats.saves.ref'),
  F: field('stats.saves.frt'),
  W: field('stats.saves.wil'),
  'Lucky Roll': field('stats.birthAugur'),
  'Languages 1': field('stats.languages', (value) => splitWords(value, 28)[0]),
  'Languages 2': field('stats.languages', (value) => splitWords(value, 28)[1]),
  Action: field('stats.actionDice'),
  'M Attack': combatField('stats.attackBonuses.meleeAttack'),
  'M Damage': combatField('stats.attackBonuses.meleeDamage'),
  'R Attack': combatField('stats.attackBonuses.missileAttack'),
  'R Damage': combatField('stats.attackBonuses.missileDamage')
}

const portraitField = 'Character Portrait'
function registerClassProfile (classId, signature, classFields) {
  const label = `DCC.${classId.charAt(0).toUpperCase()}${classId.slice(1)}`
  registerPdfSheetProfile({ id: classId, classId, label, signature, fields: classCore, classFields, portraitField })
}

function spellFields (first, last, columns, select = (spells, row) => spells[row - first]) {
  const entries = []
  for (let row = first; row <= last; row++) {
    for (const [prefix, key] of Object.entries(columns)) {
      entries.push([`${prefix}${row}`, ({ spells = [] }) => printable(select(spells, row)?.[key])])
    }
  }
  return Object.fromEntries(entries)
}

registerClassProfile('cleric', { all: ['SP21'] }, {
  Diety: field('class.deity'),
  SC: field('class.baseSpellCheck'),
  Same: relativeAlignments('same'),
  Adjacent: relativeAlignments('adjacent'),
  Opposed: relativeAlignments('opposed'),
  ...spellFields(1, 21, { SP: 'name' })
})

const spellcaster = {
  'Base Spell': field('class.baseSpellCheck'),
  Familiar: field('class.familiar'),
  Patron: field('class.patron'),
  Corruption: field('class.corruption')
}
const spellColumns = { SP: 'name', SL: 'level', C: 'spellCheck', ME: 'mercurialSummary' }
registerClassProfile('wizard', { all: ['SP1', 'ME1'] }, {
  ...spellcaster,
  'Notes 1': field('notes', (value) => splitWords(value, 45)[0]),
  'Notes 2': field('notes', (value) => splitWords(value, 45)[1]),
  ...spellFields(1, 8, spellColumns)
})

const patronSpells = ['patron bond', 'invoke patron']
const normalizedName = ({ name }) => printable(name)?.toLowerCase().replace(/\s+/g, ' ')
registerClassProfile('elf', { all: ['ME1'], none: ['SP1'] }, {
  ...spellcaster,
  'Notes 1': field('notes'),
  ...spellFields(1, 2, { C: 'spellCheck', ME: 'mercurialSummary' }, (spells, row) =>
    spells.find((spell) => normalizedName(spell) === patronSpells[row - 1])),
  ...spellFields(3, 8, spellColumns, (spells, row) =>
    spells.filter((spell) => !patronSpells.includes(normalizedName(spell)))[row - 3]),
  T: () => null // No stored daily use count for Invoke Patron.
})

// The form prints the leading d and + alongside these boxes.
const dieSize = (value) => printable(value)?.replace(/^1?d(\d+)$/i, '$1') ?? null
const unsignedBonus = (value) => printable(value)?.replace(/^\+/, '') ?? null
registerClassProfile('thief', { all: ['BStab'] }, {
  Luck: field('class.luckDie', dieSize),
  BStab: field('class.backstab', unsignedBonus),
  Sneak: field('skills.thief.sneakSilently', unsignedBonus),
  Hide: field('skills.thief.hideInShadows', unsignedBonus),
  PP: field('skills.thief.pickPockets', unsignedBonus),
  Climb: field('skills.thief.climbSheerSurfaces', unsignedBonus),
  Lock: field('skills.thief.pickLock', unsignedBonus),
  Find: field('skills.thief.findTrap', unsignedBonus),
  Disable: field('skills.thief.disableTrap', unsignedBonus),
  Forge: field('skills.thief.forgeDocument', unsignedBonus),
  Disguise: field('skills.thief.disguiseSelf', unsignedBonus),
  Read: field('skills.thief.readLanguages', unsignedBonus),
  Poison: field('skills.thief.handlePoison', unsignedBonus),
  Cast: field('skills.thief.castSpellFromScroll', dieSize),
  Notes: field('notes')
})
registerClassProfile('warrior', { all: ['Crit Range'] }, {
  'Crit Range': field('class.critRange', (value) => CONFIG.DCC.critRanges[value] ?? printable(value)),
  'Lucky Weapon': field('class.luckyWeapon'),
  Notes: field('notes')
})
registerClassProfile('dwarf', { all: ['L Weapon'] }, { 'L Weapon': field('class.luckyWeapon'), Notes: field('notes') })
registerClassProfile('halfling', { all: ['Corruption'], none: ['Patron'] }, {
  Corruption: field('skills.halfling.sneakAndHide'),
  Notes: field('notes')
})

registerPdfSheetProfile({
  id: 'zero-level',
  classId: 'zero-level',
  label: 'DCC.PdfSheetZeroLevel',
  signature: { all: ['Max HP', 'Action Dice'] },
  fields: {
    ...common,
    ...abilityFields(true),
    Title: field('identity.title'),
    HP: field('stats.hp.value'),
    'Max HP': field('stats.hp.max'),
    'Ref save': field('stats.saves.ref'),
    'Fort save': field('stats.saves.frt'),
    'will save': field('stats.saves.wil'),
    'Lucky roll': field('stats.birthAugur'),
    Languages: field('stats.languages'),
    'Action Dice': field('stats.actionDice'),
    Melee: combatField('stats.attackBonuses.meleeAttack'),
    'Melee dam': combatField('stats.attackBonuses.meleeDamage'),
    'missile attack': combatField('stats.attackBonuses.missileAttack'),
    'missile dam': combatField('stats.attackBonuses.missileDamage'),
    Notes2: field('notes')
  }
})
