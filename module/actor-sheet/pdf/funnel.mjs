import { ensurePlus } from '../../utilities.js'
import { collectPdfValues } from './collect.mjs'
import { assertBlankPdf, PdfExportError, readPdfTemplate, writePdfFields } from './filler.mjs'
import { coinAmount, itemLineParts, itemList, resolvedCoins } from './profiles.mjs'

const slotsPerPage = 4
const weaponFields = [
  ['Weapons1', 'Weapon12', 'Weapon13', 'Weapon14'],
  ['Weapons2', 'Weapon22', 'Weapon23', 'Weapon24'],
  ['Weapons3', 'Weapon32', 'Weapon33', 'Weapon34']
]

// Exact field names of the official 4-up sheet, in slot order.
const textFields = [
  [['Name', 'Name2', 'Name3', 'Name4'], ({ identity }) => identity.name],
  [['Occupation', 'Occupation2', 'Occupation3', 'Occupation4'], ({ identity }) => identity.occupation],
  [['Speed', 'Speed2', 'Speed3', 'Speed4'], ({ stats }) => stats.speed],
  [['Initiative', 'Init2', 'Init3', 'Init4'], ({ stats }) => stats.initiative],
  [['XP', 'XP2', 'XP3', 'XP4'], ({ stats }) => stats.xp],
  [['AC', 'AC2', 'AC3', 'AC4'], ({ stats }) => stats.ac],
  [['HP', 'HP2', 'HP3', 'HP4'], ({ stats }) => stats.hp.max],
  [['Reflex', 'Reflex2', 'Reflex3', 'Reflex4'], ({ stats }) => ensurePlus(stats.saves.ref)],
  [['Fortitude', 'Fort2', 'Fort3', 'Fort4'], ({ stats }) => ensurePlus(stats.saves.frt)],
  [['Will', 'Will2', 'Will3', 'Will4'], ({ stats }) => ensurePlus(stats.saves.wil)],
  [['STR', 'STR2', 'STR3', 'STR4'], ({ stats }) => stats.abilities.str.value],
  [['STRmod', 'STRmod2', 'STRmod3', 'STRmod4'], ({ stats }) => ensurePlus(stats.abilities.str.mod)],
  [['AGI', 'AGI2', 'AGI3', 'AGI4'], ({ stats }) => stats.abilities.agl.value],
  [['AGImod', 'AGImod2', 'AGImod3', 'AGImod4'], ({ stats }) => ensurePlus(stats.abilities.agl.mod)],
  [['STA', 'STA2', 'STA3', 'STA4'], ({ stats }) => stats.abilities.sta.value],
  [['STAmod', 'STAmod2', 'STAmod3', 'STAmod4'], ({ stats }) => ensurePlus(stats.abilities.sta.mod)],
  [['PER', 'PER2', 'PER3', 'PER4'], ({ stats }) => stats.abilities.per.value],
  [['PERmod', 'PERmod2', 'PERmod3', 'PERmod4'], ({ stats }) => ensurePlus(stats.abilities.per.mod)],
  [['INT', 'INT2', 'INT3', 'INT4'], ({ stats }) => stats.abilities.int.value],
  [['INTmod', 'INTmod2', 'INTmod3', 'INTmod4'], ({ stats }) => ensurePlus(stats.abilities.int.mod)],
  [['LUCK', 'LUCK2', 'LUCK3', 'LUCK4'], ({ stats }) => stats.abilities.lck.value],
  [['LUCKmod', 'LUCKmod2', 'LUCKmod3', 'LUCKmod4'], ({ stats }) => ensurePlus(stats.abilities.lck.mod)],
  ...weaponFields.map((names, index) => [names, ({ equipment }) => itemLineParts(equipment.weapons[index] ?? {})]),
  [['Equipment', 'Equipment2', 'Equipment3', 'Equipment4'], ({ equipment, treasure }) => itemList([
    // The sheet has no treasure box. The character's own money goes first, so it is never the text that gets cut off.
    { name: coinAmount(Object.entries(treasure.currency)) },
    ...equipment.items,
    ...equipment.weapons.slice(weaponFields.length),
    ...treasure.items.map(item => {
      const amounts = resolvedCoins(item, treasure.currency)
      const detail = amounts && coinAmount(amounts)
      return detail ? { ...item, coinAmount: detail } : item
    })
  ])],
  [['Notes', 'Notes2', 'Notes3', 'Notes4'], ({ notes }) => notes]
]

const alignments = [
  [['Law', 'Law2', 'Law3', 'Law4'], 'l'],
  [['Neutral', 'Neutral2', 'Neutral3', 'Neutral4'], 'n'],
  [['Chaos', 'Chaos2', 'Chaos3', 'Chaos4'], 'c']
]

export function isFunnelPdfTemplate ({ pdf, doc, form, fields }) {
  const matches = (groups, Type) => groups.every(([names]) => names.every(name => fields.get(name) instanceof Type))
  return doc.getPageCount() === 1 && form.getFields().length === slotsPerPage * (textFields.length + alignments.length) &&
    matches(textFields, pdf.PDFTextField) && matches(alignments, pdf.PDFCheckBox)
}

export function getFunnelActors (members, actors) {
  return members.map(member => actors.get(member.id))
    .filter(actor => actor?.type === 'Player' && actor.system?.details?.level?.value === 0)
}

export async function fillFunnelPdf (bytes, actors, options = {}) {
  if (!actors.length) throw new PdfExportError('DCC.PdfFunnelEmpty')
  const template = await readPdfTemplate(bytes).catch(error => {
    if (error instanceof PdfExportError && error.key === 'DCC.PdfUnsupportedTemplate') {
      throw new PdfExportError('DCC.PdfFunnelUnsupported', error)
    }
    throw error
  })
  const { pdf, doc: source, form: sourceForm } = template
  if (!isFunnelPdfTemplate(template)) {
    throw new PdfExportError('DCC.PdfFunnelUnsupported')
  }
  assertBlankPdf(template)

  const doc = await pdf.PDFDocument.create()
  const form = doc.getForm()
  const roots = sourceForm.acroForm.getFields()
  const values = new Map()
  for (let offset = 0; offset < actors.length; offset += slotsPerPage) {
    // One copier per sheet keeps its widgets, fields, and page back-references together.
    const copier = pdf.PDFObjectCopier.for(source.context, doc.context)
    const ref = copier.copy(source.getPage(0).ref)
    doc.addPage(pdf.PDFPage.of(doc.context.lookup(ref, pdf.PDFPageLeaf), ref, doc))
    if (offset === 0) {
      for (const resource of ['DR', 'DA', 'Q']) {
        const key = pdf.PDFName.of(resource)
        const entry = sourceForm.acroForm.dict.get(key)
        if (entry) form.acroForm.dict.set(key, copier.copy(entry))
      }
    }

    const name = `page${doc.getPageCount()}`
    const group = pdf.PDFAcroNonTerminal.create(doc.context)
    group.setPartialName(name)
    for (const [, root] of roots) {
      const child = copier.copy(root)
      doc.context.lookup(child, pdf.PDFDict).set(pdf.PDFName.of('Parent'), group.ref)
      group.addField(child)
    }
    form.acroForm.addField(group.ref)

    for (const [slot, actor] of actors.slice(offset, offset + slotsPerPage).entries()) {
      const data = collectPdfValues(actor)
      for (const [names, read] of textFields) {
        const value = read(data)
        values.set(`${name}.${names[slot]}`, value && typeof value === 'object' ? value : String(value ?? '').trim() || null)
      }
      for (const [names, alignment] of alignments) {
        values.set(`${name}.${names[slot]}`, data.identity.alignment === alignment)
      }
    }
  }
  const targetFields = new Map(form.getFields().map(field => [field.getName(), field]))
  return writePdfFields({ pdf, doc, form, fields: targetFields }, values, options)
}
