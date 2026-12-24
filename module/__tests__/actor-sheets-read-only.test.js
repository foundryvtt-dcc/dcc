import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import '../__mocks__/foundry.js'
import DCCActorSheet from '../actor-sheet.js'
import { DCCActorSheetDwarf, DCCActorSheetGeneric } from '../actor-sheets-dcc.js'

// Foundry rejects saves to a document in a locked compendium, or by a user who
// only observes it. A first-open save there used to stop the sheet from opening.
describe('first-open class setup', () => {
  beforeEach(() => {
    vi.spyOn(DCCActorSheet.prototype, '_prepareContext').mockResolvedValue({ ready: true })
    vi.stubGlobal('CONFIG', { ...globalThis.CONFIG, DCC: { ...globalThis.CONFIG.DCC, classDefaults: { dwarf: { sheetClass: 'Dwarf' } } } })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const open = async (SheetClass, isEditable) => {
    const document = {
      items: [],
      system: { class: {}, details: { sheetClass: 'Zero-Level' } },
      update: vi.fn(isEditable ? async () => {} : async () => { throw new Error('locked compendium') })
    }
    const sheet = Object.create(SheetClass.prototype, {
      options: { value: { document } },
      isEditable: { value: isEditable }
    })
    return { context: await sheet._prepareContext({}), document }
  }

  test.each([DCCActorSheetGeneric, DCCActorSheetDwarf])('%o saves only when the actor is editable', async (SheetClass) => {
    const editable = await open(SheetClass, true)
    expect(editable.document.update).toHaveBeenCalledOnce()

    const readOnly = await open(SheetClass, false)
    expect(readOnly.context).toEqual({ ready: true })
    expect(readOnly.document.update).not.toHaveBeenCalled()
  })
})
