/* global console, foundry, fromUuid, game */

/**
 * Tools for people who maintain content modules, run by a GM from the browser
 * console. They live here so that a module of compendium packs needs no
 * JavaScript of its own.
 *
 * See docs/dev/CONTENT_MODULES.md.
 */

/** `@UUID[...]` and the older `@Compendium[...]` links, without a trailing `#heading` */
const LINK_PATTERN = /@(UUID|Compendium)\[([^\]#]+)(?:#[^\]]*)?\]/g

/** Every string in a document's data, however deep, with the key it is under. */
function * strings (value, key = '') {
  if (typeof value === 'string') yield { key, text: value }
  else if (value && typeof value === 'object') {
    for (const [childKey, child] of Object.entries(value)) yield * strings(child, childKey)
  }
}

/** The links in a document's data: in its text, and from the rows of a roll table. */
function * linksIn (data) {
  for (const { key, text } of strings(data)) {
    if (key === 'documentUuid' && text) yield { link: text, uuid: text }
    for (const [link, kind, target] of text.matchAll(LINK_PATTERN)) {
      yield { link, target, uuid: kind === 'UUID' ? target : null }
    }
  }
}

/** Does an old-style `@Compendium[package.pack.document]` link lead anywhere? Its document may be an id or a name. */
async function compendiumLinkResolves (target) {
  const [packageId, packName, ...rest] = target.split('.')
  const pack = game.packs.get(`${packageId}.${packName}`)
  if (!pack) return false
  const wanted = rest.join('.')
  const index = await pack.getIndex()
  // A document type may sit before the id, as in a uuid
  return index.some(entry => entry._id === rest.at(-1) || entry.name === wanted)
}

/** Does this uuid point at a document that an Adventure brings along itself? */
function isInAdventure (uuid, adventureIds) {
  return !uuid.startsWith('Compendium.') &&
    uuid.split('.').filter((part, index) => index % 2).every(id => adventureIds.has(id))
}

/** The ids of everything inside an Adventure. */
function idsIn (data, ids = new Set()) {
  if (data && typeof data === 'object') {
    if (typeof data._id === 'string') ids.add(data._id)
    for (const child of Object.values(data)) idsIn(child, ids)
  }
  return ids
}

/**
 * Find links that lead nowhere in a package's compendium packs. Links to a
 * package that isn't installed and active count as broken, so turn on what the
 * module links to first.
 *
 *   await game.dcc.checkForBrokenLinks('dcc-core-book')
 *
 * @param {string} [packageId]  Check only this module's (or the system's) packs. All packs if left out.
 * @returns {Promise<{pack: string, document: string, link: string}[]>}  Also shown as a table in the console
 */
export async function checkForBrokenLinks (packageId) {
  const packs = game.packs.filter(pack => !packageId || pack.metadata.packageName === packageId)
  const resolved = new Map()
  const broken = []

  const resolves = async ({ uuid, target }, relative) => {
    if (!uuid) return compendiumLinkResolves(target)
    // Relative links mean something else in each document
    if (uuid.startsWith('.')) return !!await fromUuid(uuid, { relative })
    if (!resolved.has(uuid)) resolved.set(uuid, !!await fromUuid(uuid))
    return resolved.get(uuid)
  }

  for (const pack of packs) {
    for (const doc of await pack.getDocuments()) {
      const isAdventure = pack.documentName === 'Adventure'
      const adventureIds = isAdventure ? idsIn(doc.toObject()) : null
      // Each page of a journal is a document of its own, which its relative links start from
      const sources = pack.documentName === 'JournalEntry' ? [...doc.pages] : [doc]
      for (const source of sources) {
        for (const found of linksIn(source.toObject())) {
          if (isAdventure && found.uuid && isInAdventure(found.uuid, adventureIds)) continue
          let ok = false
          try {
            ok = await resolves(found, source)
          } catch (err) {
            console.warn(`DCC | Could not look up ${found.link}`, err)
          }
          if (!ok) {
            const name = source === doc ? doc.name : `${doc.name}: ${source.name}`
            broken.push({ pack: pack.collection, document: name, link: found.link })
          }
        }
      }
    }
  }

  console.log(`DCC | Checked the links in ${packs.length} packs: ${broken.length} broken`)
  if (broken.length) console.table(broken)
  return broken
}

/** `key=value` lines, as a level item stores them. */
function levelDataLines (values = {}) {
  return Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join('')
}

/**
 * Create the level items of one or more classes from JSON charts, in a new
 * Items folder per class, ready to be dragged into a module's level data pack.
 * The charts are `assets/json/<class>-combined-chart.json` in the module:
 *
 *   { "1": {
 *     "level_info": { "system.details.attackBonus": "+0" },
 *     "titles": { "lawful": "...", "neutral": "...", "chaotic": "..." },
 *     "skills": { "lawful": { "system.class.backstab": "+1" } }
 *   } }
 *
 *   await game.dcc.createClassLevelItems('dcc-core-book', ['cleric', 'thief'])
 *
 * @param {string} moduleId
 * @param {string|string[]} classNames  Lowercase, as in the charts' file names
 * @param {object} [options]
 * @param {string} [options.img]  Icon for the items
 * @returns {Promise<Item[]>}  The created items
 */
export async function createClassLevelItems (moduleId, classNames, { img } = {}) {
  const created = []
  for (const className of [classNames].flat()) {
    const chart = await foundry.utils.fetchJsonWithTimeout(`modules/${moduleId}/assets/json/${className}-combined-chart.json`)
    const folder = await foundry.documents.Folder.implementation.create({
      name: `${className.charAt(0).toUpperCase()}${className.slice(1)} Level Items`,
      type: 'Item'
    })
    const forAlignment = ({ titles, skills }, alignment) => levelDataLines({
      ...(titles?.[alignment] ? { 'system.details.title.value': titles[alignment] } : {}),
      ...skills?.[alignment]
    })
    created.push(...await foundry.documents.Item.implementation.createDocuments(Object.entries(chart).map(([level, data]) => ({
      name: `${className}-${level}`,
      type: 'level',
      folder: folder.id,
      ...(img ? { img } : {}),
      system: {
        class: className,
        level,
        levelData: levelDataLines(data.level_info),
        levelDataLawful: forAlignment(data, 'lawful'),
        levelDataNeutral: forAlignment(data, 'neutral'),
        levelDataChaotic: forAlignment(data, 'chaotic')
      }
    }))))
  }
  return created
}
