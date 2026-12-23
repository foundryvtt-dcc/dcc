const value = (object, path) => path.split('.').reduce((result, key) => result?.[key], object) ?? null

const text = (html) => {
  if (html == null) return null
  if (!globalThis.document?.createElement) return /<[^>]*>/.test(html) ? null : String(html).trim()
  // Template content stays inert, including images and other remote resources.
  const template = document.createElement('template')
  template.innerHTML = String(html)
  const { content } = template
  content.querySelectorAll('script, style, .secret, [data-secret="true"]').forEach(node => node.remove())
  content.querySelectorAll('br, p, div, li, tr, h1, h2, h3, h4, h5, h6').forEach(node => node.after('\n'))
  return content.textContent.trim()
}

const itemRow = (item, containerNames) => ({
  name: item.name ?? null,
  category: item.type,
  quantity: value(item.system, 'quantity'),
  equipped: value(item.system, 'equipped'),
  weight: value(item.system, 'weight'),
  description: text(value(item.system, 'description.value')),
  containerName: containerNames.get(item.system?.container) ?? null,
  ...(item.type === 'weapon' && {
    damage: value(item.system, 'damage'),
    ...(value(item.system, 'melee') && value(item.system, 'thrown') && { damageIsMeleeOnly: true })
  }),
  ...(item.type === 'armor' && { acBonus: value(item.system, 'acBonus') })
})

const attackBonusPaths = Object.entries({
  meleeAttack: 'attackHitBonus.melee',
  missileAttack: 'attackHitBonus.missile',
  meleeDamage: 'attackDamageBonus.melee',
  missileDamage: 'attackDamageBonus.missile'
})
const attackBonuses = (details, property) => Object.fromEntries(attackBonusPaths.map(([key, path]) => [key, value(details, `${path}.${property}`)]))

/** Collect printable actor values without modifying the actor or its items. */
export function collectPdfValues (actor) {
  const system = actor?.system ?? {}
  const abilities = Object.fromEntries(['str', 'agl', 'sta', 'int', 'per', 'lck'].map((key) => [key, {
    value: value(system.abilities, `${key}.effectiveValue`) ?? value(system.abilities, `${key}.value`),
    mod: value(system.abilities, `${key}.mod`)
  }]))
  const items = [...(actor?.items ?? [])]
  const containerNames = new Map(items.filter(({ id, type }) => id && type === 'container').map(({ id, name }) => [id, name]))
  const spells = items.filter((item) => item.type === 'spell')
    .map((item, index) => ({
      level: value(item.system, 'level'),
      sourceOrder: index,
      name: item.name ?? null,
      patron: value(item.system, 'associatedPatron'),
      spellCheck: value(item.system, 'spellCheck.value'),
      description: text(value(item.system, 'description.value')),
      mercurialSummary: text(value(item.system, 'mercurialEffect.summary'))
    }))
    .sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || a.sourceOrder - b.sourceOrder)
    .map(({ sourceOrder, ...spell }) => spell)
  const rows = (types) => items.filter(item => types.includes(item.type)).map(item => itemRow(item, containerNames))
    .sort((a, b) => Number(!!b.equipped) - Number(!!a.equipped))
  const currency = Object.fromEntries(['pp', 'ep', 'gp', 'sp', 'cp'].map((coin) => [coin, value(system.currency, coin)]))
  const notes = text(value(system, 'details.notes.value') ?? value(system, 'details.notes'))

  return {
    identity: {
      name: actor?.name ?? null,
      title: value(system, 'details.title.value'),
      occupation: value(system, 'details.occupation.value'),
      className: value(system, 'class.className'),
      classId: actor?.classId ?? value(system, 'details.sheetClass'),
      alignment: value(system, 'details.alignment')
    },
    stats: {
      level: value(system, 'details.level.value'),
      xp: value(system, 'details.xp.value'),
      speed: value(system, 'attributes.speed.value'),
      ac: value(system, 'attributes.ac.value'),
      hp: { value: value(system, 'attributes.hp.value'), max: value(system, 'attributes.hp.max') },
      abilities,
      saves: Object.fromEntries(['ref', 'frt', 'wil'].map((key) => [key, value(system.saves, `${key}.value`)])),
      actionDice: value(system, 'attributes.actionDice.value'),
      initiative: value(system, 'attributes.init.value'),
      attackBonus: value(system, 'details.attackBonus'),
      critical: {
        die: value(system, 'attributes.critical.die'), table: value(system, 'attributes.critical.table')
      },
      birthAugur: value(system, 'details.birthAugur'),
      languages: value(system, 'details.languages'),
      adjustments: attackBonuses(system.details, 'adjustment'),
      attackBonuses: attackBonuses(system.details, 'value')
    },
    class: {
      deity: value(system, 'class.deity'),
      baseSpellCheck: value(system, 'class.spellCheck'),
      familiar: value(system, 'class.familiar'),
      patron: value(system, 'class.patron'),
      corruption: text(value(system, 'class.corruption')),
      critRange: value(system, 'details.critRange'),
      luckDie: value(system, 'class.luckDie'),
      luckyWeapon: value(system, 'class.luckyWeapon'),
      backstab: value(system, 'class.backstab')
    },
    skills: {
      thief: Object.fromEntries(['sneakSilently', 'hideInShadows', 'pickPockets', 'climbSheerSurfaces', 'pickLock', 'findTrap', 'disableTrap', 'forgeDocument', 'disguiseSelf', 'readLanguages', 'handlePoison'].map((key) => [key, value(system.skills, `${key}.value`)]).concat([
        ['castSpellFromScroll', value(system.skills, 'castSpellFromScroll.die')]
      ])),
      actor: rows(['skill']),
      halfling: { sneakAndHide: value(system.skills, 'sneakAndHide.value') }
    },
    spells,
    equipment: { weapons: rows(['weapon']), items: rows(['armor', 'equipment', 'ammunition', 'mount', 'container']) },
    treasure: {
      currency,
      items: items.filter((item) => item.type === 'treasure').map((item) => ({ ...itemRow(item, containerNames), value: value(item.system, 'value'), isCoins: value(item.system, 'isCoins') }))
    },
    notes
  }
}
