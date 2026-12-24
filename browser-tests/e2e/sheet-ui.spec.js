/* eslint-disable no-undef -- Browser globals (game, Actor, ui, CONFIG) used in page.evaluate callbacks */
const { readFile } = require('node:fs/promises')
const { rmSync } = require('node:fs')
const nodePath = require('node:path')
const { expect, createSessionTest, openActorSheet, waitForAppSettled, significantConsoleErrors, reloadSession } = require('./fixtures')

/**
 * Sheet UI E2E tests — the click-through layer a player actually uses:
 *   - roll smoke: open a sheet, click an ability/save control, assert a chat card
 *   - class-specific tab sets render with the expected tabs
 *   - tab navigation switches and each tab renders
 *   - DCC status effects are registered and toggleable
 *   - Player sheets export a locally selected PDF form
 *
 * `adapter-dispatch.spec.js` drives the DCCActor roll *methods* directly; this
 * spec exercises the actual sheet DOM → data-action path. Active-effect
 * behaviour lives in `active-effects.spec.js`.
 *
 * Roll smoke tests force `showRollModifierByDefault` off so a plain click rolls
 * directly (no modifier dialog). Probe actors are prefixed `SMOKE ` (rolls) or
 * `V14 ` (tab/status tests).
 *
 * Setup: see docs/dev/TESTING.md#browser-tests-playwright. TL;DR:
 *   nvm use 24 && npx @foundryvtt/foundryvtt-cli launch --world=v14
 *   cd browser-tests/e2e && npm test -- sheet-ui.spec.js
 */

const consoleErrors = []
const test = createSessionTest({
  onConsole: msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) }
})

test.describe('DCC Sheet UI', () => {
  test.beforeEach(async ({ page }) => {
    // World hygiene + force direct rolls (no roll-modifier dialog) so a plain
    // click on a roll control produces a chat card deterministically. Probe
    // actors/items are prefixed `SMOKE ` (rolls) or `V14 ` (tab/status tests).
    await page.evaluate(async () => {
      for (const app of Object.values(ui.windows)) { try { await app.close() } catch {} }
      document.querySelectorAll('#notifications .notification').forEach(n => n.remove())
      for (const a of game.actors.filter(a => /^(SMOKE|V14) /.test(a.name))) { try { await a.delete() } catch {} }
      for (const i of game.items.filter(i => /^(SMOKE|V14) /.test(i.name))) { try { await i.delete() } catch {} }
      try { await game.settings.set('dcc', 'showRollModifierByDefault', false) } catch {}
    }).catch(() => {})
    consoleErrors.length = 0
  })

  test.afterEach(async ({ page }) => {
    await page.evaluate(async () => {
      for (const app of Object.values(ui.windows)) { try { await app.close() } catch {} }
      for (const a of game.actors.filter(a => /^(SMOKE|V14) /.test(a.name))) { try { await a.delete() } catch {} }
      for (const i of game.items.filter(i => /^(SMOKE|V14) /.test(i.name))) { try { await i.delete() } catch {} }
    }).catch(() => {})
    const errors = significantConsoleErrors(consoleErrors)
    expect(errors, `Console errors detected: ${errors.join('\n')}`).toHaveLength(0)
  })

  /** Create a Player, open its sheet, and wait for the body to render. */
  async function openSmokeSheet (page, name) {
    await page.evaluate(async (n) => {
      await Actor.create({
        name: n,
        type: 'Player',
        system: {
          abilities: {
            str: { value: 14 },
            agl: { value: 12 },
            sta: { value: 13 },
            per: { value: 10 },
            int: { value: 11 },
            lck: { value: 9 }
          }
        }
      })
    }, name)
    await page.click('button[data-tab="actors"]')
    await page.waitForSelector('#actors.active', { timeout: 5000 })
    await page.click(`.entry-name:has-text("${name}")`)
    await waitForAppSettled(page)
  }

  async function openSheetControls (page) {
    await page.locator('.dcc.actor.sheet .window-header [data-action="toggleControls"]').last().click()
    const menu = page.locator('#context-menu')
    await expect(menu).toBeVisible()
    return menu
  }

  /** Click a roll control and assert a new chat message carrying a roll appears. */
  async function clickRollAndExpectChat (page, selector, label) {
    const before = await page.evaluate(() => game.messages.size)
    await page.locator(selector).first().click()
    await page.waitForFunction(
      n => game.messages.size > n,
      before,
      { timeout: 10000 }
    )
    const last = await page.evaluate(() => {
      const m = game.messages.contents[game.messages.size - 1]
      return {
        hasRolls: (m?.rolls?.length ?? 0) > 0,
        contentLen: (m?.content ?? '').length,
        flavor: m?.flavor ?? ''
      }
    })
    expect(
      last.hasRolls || last.contentLen > 0,
      `${label}: expected a chat card with roll content (flavor="${last.flavor}")`
    ).toBeTruthy()
  }

  test('ability check from the sheet posts a chat card', async ({ page }) => {
    await openSmokeSheet(page, 'SMOKE Ability')
    await clickRollAndExpectChat(
      page,
      '.dcc.actor.sheet .ability-box[data-ability="str"] [data-action="rollAbilityCheck"]',
      'Strength check'
    )
  })

  test('saving throw from the sheet posts a chat card', async ({ page }) => {
    await openSmokeSheet(page, 'SMOKE Save')
    await clickRollAndExpectChat(
      page,
      '.dcc.actor.sheet .saving-throw-box[data-save="ref"] [data-action="rollSavingThrow"]',
      'Reflex save'
    )
  })

  test('morale from the NPC sheet posts a morale card (#972)', async ({ page }) => {
    await page.evaluate(() => Actor.create({ name: 'SMOKE Morale', type: 'NPC', system: { saves: { wil: { value: 2 } } } }))
    await openActorSheet(page, 'SMOKE Morale')
    await expect(page.locator('.dcc.actor.sheet .morale-modifier')).toHaveValue('+2')
    await clickRollAndExpectChat(page, '.dcc.actor.sheet [data-action="rollMoraleCheck"]', 'Morale check')
    const { lib, rollTotal } = await page.evaluate(() => {
      const message = game.messages.contents.at(-1)
      return { lib: message.flags.dcc.libResult, rollTotal: message.rolls[0].total }
    })
    expect(lib.total).toBe(lib.natural + 2)
    expect(rollTotal).toBe(lib.total)
    expect(lib.dc).toBe(11)
  })

  test('a blank NPC save shows as blank, survives an edit and rolls as +0', async ({ page }) => {
    await page.evaluate(() => Actor.create({ name: 'SMOKE Blank Save', type: 'NPC', system: { saves: { frt: { value: 3 }, wil: { value: null } } } }))
    await openActorSheet(page, 'SMOKE Blank Save')
    const sheet = page.locator('.dcc.actor.sheet')
    const willSave = sheet.locator('input[name="system.saves.wil.value"]')
    await expect(willSave).toHaveValue('')
    await expect(sheet.locator('.morale-modifier')).toHaveValue('')
    await expect(sheet.locator('input[name="system.saves.frt.value"]')).toHaveValue('+3')

    // Any edit submits the whole form, blank save included
    await sheet.locator('input[name="system.saves.frt.value"]').fill('4')
    await sheet.locator('input[name="system.saves.frt.value"]').press('Tab')
    await expect.poll(() => page.evaluate(() => {
      const { frt, wil } = game.actors.getName('SMOKE Blank Save').system.saves
      return [frt.value, wil.value]
    })).toEqual([4, null])
    await expect(willSave).toHaveValue('')

    await clickRollAndExpectChat(page, '.dcc.actor.sheet .saving-throw-box[data-save="wil"] [data-action="rollSavingThrow"]', 'Will save')
    const { lib, rollTotal } = await page.evaluate(() => {
      const message = game.messages.contents.at(-1)
      return { lib: message.flags.dcc.libResult, rollTotal: message.rolls[0].total }
    })
    expect(rollTotal).toBe(lib.natural)
  })

  test('NPC sheet controls do not offer PDF export (#937)', async ({ page }) => {
    await page.evaluate(() => Actor.create({ name: 'V14 PDF NPC', type: 'NPC' }))
    await openActorSheet(page, 'V14 PDF NPC')
    const menu = await openSheetControls(page)
    try {
      await expect(menu.getByText('Export to PDF', { exact: true })).toHaveCount(0)
    } finally {
      await page.evaluate(() => ui.context?.close({ animate: false }))
    }
  })

  test('Player PDF export can be retried after cancelling and downloads a filled form (#937)', async ({ page }) => {
    // Reloads the session and loads the PDF bundles: about 10x slower on the self-hosted CI runner.
    test.slow()
    const { PDFDocument } = await import('../../module/vendor/pdf-lib/pdf-lib.esm.min.mjs')
    const name = 'V14 PDF Export'
    const fields = { 'Character Name': name, HP: '4', 'Max HP': '7', 'Action Dice': '1d20', Level: '0', Notes2: 'Visible text' }
    const template = await PDFDocument.create()
    const templatePage = template.addPage()
    const form = template.getForm()
    for (const [index, field] of Object.keys(fields).entries()) {
      form.createTextField(field).addToPage(templatePage, { x: 20, y: 30 + index * 30, width: 200, height: 20 })
    }

    const assets = []
    const recordPdfAsset = request => {
      const path = new URL(request.url()).pathname
      if (path.includes('/systems/dcc/module/vendor/pdf-lib/')) assets.push(path.split('/').at(-1))
    }
    const openExportGuide = async () => {
      const menu = await openSheetControls(page)
      await menu.getByText('Export to PDF', { exact: true }).click()
      await expect(menu).toHaveCount(0)
      const guide = page.locator('dialog.application')
      await expect(guide).toContainText('Step 1 of 2: Choose a blank template')
      await expect(guide.locator('a')).toHaveAttribute('href', 'https://goodman-games.com/dcc-rpg-character-sheets')
      return guide
    }
    const chooseTemplate = async () => {
      const guide = await openExportGuide()
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        guide.locator('button[data-action="yes"]').click()
      ])
      await expect(guide).toHaveCount(0)
      return chooser
    }
    const confirmSave = async () => {
      const guide = page.locator('dialog.application')
      await expect(guide).toContainText('Step 2 of 2: Save the finished PDF')
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        guide.locator('button[data-action="yes"]').click()
      ])
      await expect(guide).toHaveCount(0)
      return download
    }

    page.on('request', recordPdfAsset)
    try {
      await reloadSession(page)
      await page.evaluate(async actorName => {
        ui.notifications.clear()
        await Actor.create({
          name: actorName,
          type: 'Player',
          flags: { core: { sheetClass: 'dcc.DCCActorSheetGeneric' } },
          system: {
            attributes: { hp: { value: 4, max: 7 } },
            details: { notes: { value: '<p>Visible text</p><section class="secret"><p>Hidden text</p></section>' } }
          }
        })
      }, name)
      await openActorSheet(page, name)
      expect(assets, 'PDF assets before export').toEqual([])

      const dismissedGuide = await openExportGuide()
      await dismissedGuide.locator('button[data-action="no"]').click()
      await expect(dismissedGuide).toHaveCount(0)
      expect(assets, 'Cancelled guide loads no PDF assets').toEqual([])

      const cancelled = await chooseTemplate()
      await cancelled.element().dispatchEvent('cancel', { bubbles: true })
      const retry = await chooseTemplate()
      expect(assets, 'PDF assets before choosing a template').toEqual([])

      const buffer = Buffer.from(await template.save())
      await retry.setFiles({ name: 'test-sheet.pdf', mimeType: 'application/pdf', buffer })
      const cancelledSave = page.locator('dialog.application')
      await expect(cancelledSave).toContainText('Step 2 of 2: Save the finished PDF')
      await cancelledSave.locator('button[data-action="no"]').click()
      await expect(cancelledSave).toHaveCount(0)

      const retrySave = await chooseTemplate()
      await retrySave.setFiles({ name: 'test-sheet.pdf', mimeType: 'application/pdf', buffer })
      const download = await confirmSave()
      expect(download.suggestedFilename()).toBe(`${name}.pdf`)
      const filled = (await PDFDocument.load(await readFile(await download.path()))).getForm()
      for (const [field, value] of Object.entries(fields)) {
        expect(filled.getTextField(field).getText(), field).toBe(value)
      }
      expect(assets, 'ASCII export should not load fontkit or a TTF').toEqual(['pdf-lib.esm.min.mjs'])

      const polishName = 'Łukasz'
      await page.evaluate(async ({ actorName, unicodeName }) => {
        const actor = game.actors.getName(actorName)
        await actor.update({ name: unicodeName })
        await actor.sheet.render(true)
      }, { actorName: name, unicodeName: polishName })
      const polishRetry = await chooseTemplate()
      await polishRetry.setFiles({ name: 'test-sheet.pdf', mimeType: 'application/pdf', buffer })
      const polishDownload = await confirmSave()
      expect(polishDownload.suggestedFilename()).toBe(`${polishName}.pdf`)
      const polishFilled = (await PDFDocument.load(await readFile(await polishDownload.path()))).getForm()
      expect(polishFilled.getTextField('Character Name').getText()).toBe(polishName)
      expect(assets, 'Polish export should load only the bundled Latin font').toEqual([
        'pdf-lib.esm.min.mjs', 'fontkit.esm.min.mjs', 'NotoSans-Regular.ttf'
      ])
    } finally {
      page.off('request', recordPdfAsset)
    }
  })

  test('stored PDF template folder exports directly without the template picker (#937)', async ({ page }) => {
    // Reloads the session and loads the PDF bundles: about 10x slower on the self-hosted CI runner.
    test.slow()
    const { PDFDocument } = await import('../../module/vendor/pdf-lib/pdf-lib.esm.min.mjs')
    const name = 'V14 Folder PDF Export'
    const folder = 'dcc-pdf-template-e2e'
    const diskFolder = nodePath.resolve(__dirname, '../..', '.foundry-server', 'Data', folder)
    const template = await PDFDocument.create()
    const templatePage = template.addPage()
    const form = template.getForm()
    for (const [index, field] of ['Character Name', 'HP', 'Max HP', 'Action Dice', 'Level'].entries()) {
      form.createTextField(field).addToPage(templatePage, { x: 20, y: 30 + index * 30, width: 200, height: 20 })
    }
    const templateBytes = Array.from(await template.save())

    try {
      await reloadSession(page)
      const uploaded = await page.evaluate(async ({ folder, bytes }) => {
        const picker = foundry.applications.apps.FilePicker.implementation
        try { await picker.createDirectory('data', folder) } catch { /* directory already exists */ }
        const file = new File([new Uint8Array(bytes)], 'zero-level.pdf', { type: 'application/pdf' })
        const response = await picker.upload('data', folder, file, {}, { notify: false })
        return response?.path ?? null
      }, { folder, bytes: templateBytes })
      expect(uploaded).toContain('zero-level.pdf')

      await page.evaluate(async ({ folder, name }) => {
        await Actor.create({
          name,
          type: 'Player',
          flags: { core: { sheetClass: 'dcc.DCCActorSheetGeneric' } },
          system: { attributes: { hp: { value: 4, max: 7 } } }
        })
        await game.settings.set('dcc', 'pdfTemplateFolder', folder)
      }, { folder, name })
      await expect.poll(() => page.evaluate(() => game.settings.get('dcc', 'pdfTemplateIndex').templates['zero-level']))
        .toBe(`${folder}/zero-level.pdf`)

      await openActorSheet(page, name)
      await page.evaluate(() => document.querySelectorAll('#notifications .notification').forEach(node => node.remove()))
      const menu = await openSheetControls(page)
      await menu.getByText('Export to PDF', { exact: true }).click()
      const saveGuide = page.locator('dialog.application')
      await expect(saveGuide).toContainText('Step 2 of 2: Save the finished PDF')
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        saveGuide.locator('button[data-action="yes"]').click()
      ])
      await expect(saveGuide).toHaveCount(0)
      expect(download.suggestedFilename()).toBe(`${name}.pdf`)
      const filled = (await PDFDocument.load(await readFile(await download.path()))).getForm()
      expect(filled.getTextField('Character Name').getText()).toBe(name)
      expect(filled.getTextField('Max HP').getText()).toBe('7')

      await page.evaluate(async folder => {
        const picker = foundry.applications.apps.FilePicker.implementation
        await picker.upload('data', folder, new File([new Uint8Array([1, 2, 3])], 'invalid.pdf', { type: 'application/pdf' }), {}, { notify: false })
        const index = game.settings.get('dcc', 'pdfTemplateIndex')
        await game.settings.set('dcc', 'pdfTemplateIndex', {
          ...index,
          templates: { ...index.templates, 'zero-level': `${folder}/invalid.pdf` }
        })
        document.querySelectorAll('#notifications .notification').forEach(node => node.remove())
      }, folder)
      const fallbackMenu = await openSheetControls(page)
      await fallbackMenu.getByText('Export to PDF', { exact: true }).click()
      const fallbackGuide = page.locator('dialog.application')
      await expect(fallbackGuide).toContainText('Step 1 of 2: Choose a blank template')
      // The stored file loaded but is not a usable PDF: the warning says so.
      await expect(page.locator('#notifications')).toContainText('could not be read')
      await fallbackGuide.locator('button[data-action="no"]').click()
      await expect(fallbackGuide).toHaveCount(0)
    } finally {
      await page.evaluate(async () => game.settings.set('dcc', 'pdfTemplateFolder', '')).catch(() => {})
      await expect.poll(() => page.evaluate(() => game.settings.get('dcc', 'pdfTemplateIndex').folder)).toBe('').catch(() => {})
      rmSync(diskFolder, { recursive: true, force: true })
    }
  })

  // ── Class-Specific Sheet Tabs ────────────────────────────────────────

  test.describe('Class-Specific Sheet Tabs', () => {
    const classConfigs = [
      {
        sheetClass: 'dcc.DCCActorSheetCleric',
        name: 'Cleric',
        expectedTabs: ['character', 'equipment', 'cleric', 'clericSpells', 'effects', 'notes']
      },
      {
        sheetClass: 'dcc.DCCActorSheetWarrior',
        name: 'Warrior',
        expectedTabs: ['character', 'equipment', 'warrior', 'effects', 'notes']
      },
      {
        sheetClass: 'dcc.DCCActorSheetWizard',
        name: 'Wizard',
        expectedTabs: ['character', 'equipment', 'wizard', 'wizardSpells', 'effects', 'notes']
      },
      {
        sheetClass: 'dcc.DCCActorSheetThief',
        name: 'Thief',
        expectedTabs: ['character', 'equipment', 'thief', 'effects', 'notes']
      },
      {
        sheetClass: 'dcc.DCCActorSheetElf',
        name: 'Elf',
        expectedTabs: ['character', 'equipment', 'elf', 'wizardSpells', 'effects', 'notes']
      },
      {
        sheetClass: 'dcc.DCCActorSheetDwarf',
        name: 'Dwarf',
        expectedTabs: ['character', 'equipment', 'dwarf', 'effects', 'notes']
      },
      {
        sheetClass: 'dcc.DCCActorSheetHalfling',
        name: 'Halfling',
        expectedTabs: ['character', 'equipment', 'halfling', 'effects', 'notes']
      }
    ]

    for (const { sheetClass, name, expectedTabs } of classConfigs) {
      test(`${name} sheet has correct tabs`, async ({ page }) => {
        // Create actor with specific sheet class
        await page.evaluate(async ({ sheetClass, name }) => {
          await Actor.create({
            name: `V14 ${name} Tabs`,
            type: 'Player',
            flags: { core: { sheetClass } }
          })
        }, { sheetClass, name })

        await openActorSheet(page, `V14 ${name} Tabs`)

        // Get all tab IDs from the main sheet navigation (the equipment tab
        // has its own subtab nav, which is not part of this contract)
        const tabIds = await page.evaluate(() => {
          const sheet = document.querySelector('.dcc.actor.sheet')
          const tabs = sheet.querySelectorAll('nav.sheet-tabs [data-tab]')
          return Array.from(tabs).map(t => t.dataset.tab)
        })

        // Verify expected tabs are present
        expect(tabIds).toEqual(expectedTabs)
      })
    }
  })

  // ── Sheet Tab Navigation ─────────────────────────────────────────────

  test.describe('Sheet Tab Navigation', () => {
    test('can switch between all tabs and each renders content', async ({ page }) => {
      // Create a Cleric actor (has many tabs)
      await page.evaluate(async () => {
        await Actor.create({
          name: 'V14 Tab Navigate',
          type: 'Player',
          flags: { core: { sheetClass: 'dcc.DCCActorSheetCleric' } }
        })
      })

      await openActorSheet(page, 'V14 Tab Navigate')

      // Character tab (default active)
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="character"]')).toHaveClass(/active/)

      // Switch to Equipment tab
      await page.click('.dcc.actor.sheet nav [data-tab="equipment"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="equipment"]')).toHaveClass(/active/)

      // Issue #820: the currency inputs carry accessible names
      for (const coin of ['pp', 'ep', 'gp', 'sp', 'cp']) {
        await expect(page.locator(`.dcc.actor.sheet input[name="system.currency.${coin}"]`))
          .toHaveAttribute('aria-label', /.+/)
      }

      // Switch to Cleric tab
      await page.click('.dcc.actor.sheet nav [data-tab="cleric"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="cleric"]')).toHaveClass(/active/)

      // Issue #820: no label on the sheet may reference a non-existent
      // form field id (rollable skill-check labels carry no `for` at all)
      const danglingFor = await page.evaluate(() => {
        const sheet = document.querySelector('.dcc.actor.sheet')
        return Array.from(sheet.querySelectorAll('label[for]'))
          .map(label => label.getAttribute('for'))
          .filter(id => !document.getElementById(id))
      })
      expect(danglingFor).toEqual([])

      // Switch to Spells tab
      await page.click('.dcc.actor.sheet nav [data-tab="clericSpells"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="clericSpells"]')).toHaveClass(/active/)

      // Switch to Effects tab
      await page.click('.dcc.actor.sheet nav [data-tab="effects"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="effects"]')).toHaveClass(/active/)

      // Switch to Notes tab
      await page.click('.dcc.actor.sheet nav [data-tab="notes"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="notes"]')).toHaveClass(/active/)

      // Switch back to Character tab and verify ability scores are visible
      await page.click('.dcc.actor.sheet nav [data-tab="character"]')
      await expect(page.locator('input[name="system.abilities.str.value"]')).toBeVisible()
    })

    test('thrown weapons render a shadow row that rolls a missile-side attack (issue #595)', async ({ page }) => {
      // A versatile dagger (melee + thrown) and a plain sword. The dagger gets
      // exactly one editable row plus a read-only shadow row; the sword and
      // the Ranged list are untouched.
      await page.evaluate(async () => {
        await Actor.create({
          name: 'V14 Thrown Probe',
          type: 'Player',
          items: [
            { type: 'weapon', name: 'V14 Probe Dagger', system: { melee: true, thrown: true, range: '10/20/30', damage: '1d4', toHit: '+1', equipped: true, quantity: 1 } },
            { type: 'weapon', name: 'V14 Probe Sword', system: { melee: true, equipped: true } }
          ]
        })
        await game.settings.set('dcc', 'showRollModifierByDefault', false)
      })

      await openActorSheet(page, 'V14 Thrown Probe')
      await page.click('.dcc.actor.sheet nav [data-tab="equipment"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="equipment"]')).toHaveClass(/active/)
      const sheet = page.locator('.dcc.actor.sheet')

      // Exactly one shadow row (the dagger's), directly in the melee list,
      // showing the auto-generated "(thrown)" name and the range bands.
      const shadowRow = sheet.locator('.weapon-shadow-row')
      await expect(shadowRow).toHaveCount(1)
      await expect(shadowRow.locator('.shadow-name')).toContainText('V14 Probe Dagger (thrown)')
      await expect(shadowRow.locator('.shadow-value').nth(2)).toHaveText('10/20/30')

      // The shadow row is display-only: no name input, no edit/delete controls
      await expect(shadowRow.locator('input')).toHaveCount(0)
      await expect(shadowRow.locator('[data-action="itemEdit"], [data-action="itemDelete"]')).toHaveCount(0)

      // No duplicate item: still exactly two weapon documents on the actor
      const weaponCount = await page.evaluate(() =>
        game.actors.getName('V14 Thrown Probe').items.filter(i => i.type === 'weapon').length)
      expect(weaponCount).toBe(2)

      // Weapon rows expose the quantity control (companion change in #595)
      const daggerRow = sheet.locator('.weapon[data-item-slot]').filter({ has: page.locator('input[value="V14 Probe Dagger"]') })
      await daggerRow.locator('[data-action="increaseQty"]').click()
      await expect.poll(async () => {
        return page.evaluate(() => game.actors.getName('V14 Thrown Probe').items.getName('V14 Probe Dagger').system.quantity)
      }, { timeout: 5000 }).toBe(2)

      // Clicking the shadow row's attack button rolls the thrown (missile)
      // attack — the chat card carries the "(thrown)" weapon name. Poll the
      // messages collection: ChatMessage.create is fire-and-forget.
      await shadowRow.locator('.weapon-button').click()
      await expect.poll(async () => {
        return page.evaluate(() => {
          const msgs = game.messages.contents.slice(-5)
          return msgs.some(m => (m.flavor || '').includes('V14 Probe Dagger (thrown)'))
        })
      }, { timeout: 10000 }).toBe(true)
    })

    test('equipment tab splits into weapons and goods subtabs (issue #816)', async ({ page }) => {
      // Actor with content on both subtabs, including an item stowed in a
      // container so the quantity arrows (issue #818) can be exercised.
      const { torchId } = await page.evaluate(async () => {
        const actor = await Actor.create({
          name: 'V14 Subtab Probe',
          type: 'Player',
          items: [{ type: 'weapon', name: 'V14 Subtab Sword', system: { melee: true } }]
        })
        const [container] = await actor.createEmbeddedDocuments('Item', [
          { type: 'container', name: 'V14 Subtab Pack', system: { capacity: { weight: 50, items: 10 } } }
        ])
        const [torch] = await actor.createEmbeddedDocuments('Item', [
          { type: 'equipment', name: 'V14 Subtab Torch', system: { weight: 1, quantity: 1, container: container.id } }
        ])
        return { torchId: torch.id }
      })

      await openActorSheet(page, 'V14 Subtab Probe')
      await page.click('.dcc.actor.sheet nav [data-tab="equipment"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="equipment"]')).toHaveClass(/active/)

      const sheet = page.locator('.dcc.actor.sheet')
      const weaponsSubtab = sheet.locator('.equipment-subtabs [data-tab="weapons"]')
      const goodsSubtab = sheet.locator('.equipment-subtabs [data-tab="goods"]')

      // Weapons & Armor is the initial subtab: weapon and armor lists
      // visible, containers hidden
      await expect(weaponsSubtab).toHaveClass(/active/)
      await expect(sheet.locator('.weapon-list').first()).toBeVisible()
      await expect(sheet.locator('.armor-list')).toBeVisible()
      await expect(sheet.locator('.container-list')).toBeHidden()

      // Switching to Goods shows containers/treasure and hides the weapons page
      await goodsSubtab.click()
      await expect(goodsSubtab).toHaveClass(/active/)
      await expect(sheet.locator('.container-list')).toBeVisible()
      await expect(sheet.locator('.item-list-currency')).toBeVisible()
      await expect(sheet.locator('.weapon-list').first()).toBeHidden()
      await expect(sheet.locator('.armor-list')).toBeHidden()

      // Containers are not a separate section — the container row renders
      // inside the Equipment list, and no Containers box exists
      await expect(sheet.locator('.item-list.container-list .container-row')).toBeVisible()
      await expect(sheet.locator('#equipment .box-title').filter({ hasText: 'Containers' })).toHaveCount(0)

      // Items inside a container have working quantity arrows (issue #818)
      const containedRow = sheet.locator(`.container-content-item[data-item-id="${torchId}"]`)
      await expect(containedRow.locator('[data-action="increaseQty"]')).toBeVisible()
      await containedRow.locator('[data-action="increaseQty"]').click()
      await expect.poll(async () => {
        return page.evaluate((id) => game.actors.getName('V14 Subtab Probe').items.get(id).system.quantity, torchId)
      }, { timeout: 5000 }).toBe(2)

      // The chosen subtab survives the re-render triggered by the item update
      await expect(goodsSubtab).toHaveClass(/active/)
      await expect(sheet.locator('.container-list')).toBeVisible()

      // The container toggle collapses and re-expands the contents row
      const contents = sheet.locator('.container-contents')
      await expect(contents).toBeVisible()
      await sheet.locator('.container-row [data-action="containerToggle"]').click()
      await expect(contents).toBeHidden()
      await sheet.locator('.container-row [data-action="containerToggle"]').click()
      await expect(contents).toBeVisible()
    })

    test('NPC equipment tab renders all sections flat without subtabs', async ({ page }) => {
      // The NPC sheet composes the same extracted partials as the PC sheet
      // but renders them on a single page with no subtab nav — a regression
      // in the shared partials or subtab CSS scoping must not blank it.
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 NPC Equipment', type: 'NPC' })
        const [pack] = await actor.createEmbeddedDocuments('Item', [
          { type: 'container', name: 'V14 NPC Sack', system: { capacity: { weight: 20, items: 5 } } }
        ])
        await actor.createEmbeddedDocuments('Item', [
          { type: 'armor', name: 'V14 NPC Hide', system: { acBonus: '+2' } },
          { type: 'equipment', name: 'V14 NPC Rations', system: { weight: 1, quantity: 2 } },
          { type: 'equipment', name: 'V14 NPC Stowed', system: { weight: 1, quantity: 1, container: pack.id } },
          { type: 'treasure', name: 'V14 NPC Loot', system: {} }
        ])
      })

      await openActorSheet(page, 'V14 NPC Equipment')
      await page.click('.dcc.actor.sheet nav [data-tab="equipment"]')
      await expect(page.locator('.dcc.actor.sheet nav [data-tab="equipment"]')).toHaveClass(/active/)

      const sheet = page.locator('.dcc.actor.sheet')
      // No subtab nav on the NPC sheet
      await expect(sheet.locator('.equipment-subtabs')).toHaveCount(0)
      // All sections render simultaneously on the single page
      await expect(sheet.locator('.armor-list')).toBeVisible()
      await expect(sheet.locator('.container-list .container-row')).toBeVisible()
      await expect(sheet.locator('.item-list-currency')).toBeVisible()
    })

    test('NPC weapon rows have an equipped checkbox that equips the weapon', async ({ page }) => {
      // Weapon effects only apply while equipped, so an NPC weapon that ends
      // up unequipped (Item Piles transfer, import) needs a control on the
      // default NPC sheet to turn it back on.
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 NPC Weapon Equip', type: 'NPC' })
        await actor.createEmbeddedDocuments('Item', [
          { type: 'weapon', name: 'V14 NPC Club', system: { melee: true, equipped: false } }
        ])
      })

      await openActorSheet(page, 'V14 NPC Weapon Equip')
      const checkbox = page.locator('.dcc.actor.sheet .npc-weapon-list .weapon input[type="checkbox"][name$=".system.equipped"]')
      await expect(checkbox).not.toBeChecked()
      await checkbox.evaluate(el => el.click())

      await expect.poll(() => page.evaluate(() =>
        game.actors.getName('V14 NPC Weapon Equip').items.getName('V14 NPC Club').system.equipped
      )).toBe(true)
    })
  })

  // ── Status Icons ─────────────────────────────────────────────────────

  test.describe('Status Icons', () => {
    test('DCC-specific status effects are registered', async ({ page }) => {
      // Check for specific known DCC status effect IDs
      const statusEffects = await page.evaluate(() => {
        const dccStatusIds = [
          'armor-seized', 'battle-rage', 'disarmed', 'grip-disrupted',
          'kneecapped', 'off-balance', 'stumbling', 'turtled',
          'weapon-tangled-armor', 'weapon-damaged'
        ]
        return CONFIG.statusEffects
          .filter(s => dccStatusIds.includes(s.id))
          .map(s => ({ id: s.id, name: s.name, img: s.img }))
      })

      // Verify DCC-specific status effects exist
      expect(statusEffects.length).toBeGreaterThan(0)

      const statusIds = statusEffects.map(s => s.id)
      expect(statusIds).toContain('armor-seized')
      expect(statusIds).toContain('battle-rage')
      expect(statusIds).toContain('disarmed')
      expect(statusIds).toContain('weapon-damaged')

      // Verify each has an image path and name
      for (const effect of statusEffects) {
        expect(effect.img).toBeTruthy()
        expect(effect.name).toBeTruthy()
      }
    })

    test('can toggle a status effect on an actor', async ({ page }) => {
      // Create actor and toggle a status effect via API
      const result = await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Status Test', type: 'Player' })

        // Check initial status - no effects with armor-seized status
        const before = actor.effects.contents.some(e => e.statuses.has('armor-seized'))

        // Toggle status on using the status ID directly
        await actor.toggleStatusEffect('armor-seized')
        const after = actor.effects.contents.some(e => e.statuses.has('armor-seized'))

        // Toggle status off
        await actor.toggleStatusEffect('armor-seized')
        const afterOff = actor.effects.contents.some(e => e.statuses.has('armor-seized'))

        return { before, after, afterOff }
      })

      expect(result.before).toBe(false)
      expect(result.after).toBe(true)
      expect(result.afterOff).toBe(false)
    })
  })

  // ── Inventory preparation ────────────────────────────────────────────
  test.describe('Inventory Preparation', () => {
    test('actor-sheet #prepareItems survives actor-sheet/items.mjs extraction', async ({ page }) => {
      // Phase 7 (Appendix-A actor-sheet.js shrinkage): #prepareItems moved out of
      // actor-sheet.js into a free function in module/actor-sheet/items.mjs, called
      // from _prepareContext. This probe drives the real sheet pipeline end-to-end
      // (actor.sheet._prepareContext) on a live actor carrying one item of each
      // major category — a melee + ranged weapon, armor, equipment, a spell with a
      // description, a skill, a container with a contained item, and a resolved
      // coin treasure — and asserts the inventory buckets, the contained-item
      // nesting, spell grouping, and the carried-weight totals the extraction must
      // preserve.
      const result = await page.evaluate(async () => {
        const observed = {}
        let actor
        try {
          actor = await Actor.create({ name: 'V14 Inventory Probe', type: 'Player' })
          // createEmbeddedDocuments does NOT guarantee the returned array
          // matches input order — positional destructuring here intermittently
          // grabbed a non-container item, linking Probe Stowed to the wrong
          // document and flaking containedCount to 0. Resolve by type instead.
          const created = await actor.createEmbeddedDocuments('Item', [
            { type: 'weapon', name: 'Probe Sword', system: { melee: true, weight: 3, quantity: 1 } },
            { type: 'weapon', name: 'Probe Bow', system: { melee: false, weight: 2, quantity: 1 } },
            { type: 'armor', name: 'Probe Mail', system: { weight: 10, quantity: 1 } },
            { type: 'equipment', name: 'Probe Torch', system: { weight: 1, quantity: 2 } },
            { type: 'spell', name: 'Probe Bolt', system: { level: 1, description: { value: 'A bolt.' } } },
            { type: 'skill', name: 'Probe Skill', system: { config: { useDie: true }, die: '1d16' } },
            { type: 'container', name: 'Probe Pack', system: { capacity: { weight: 20, items: 5 } } }
          ])
          const container = created.find(i => i.type === 'container')
          await actor.createEmbeddedDocuments('Item', [
            { type: 'equipment', name: 'Probe Stowed', system: { weight: 4, quantity: 1, container: container.id } }
          ])

          // The contained-item linkage can still lag a tick behind the awaited
          // createEmbeddedDocuments under the shared-session page; wait for the
          // container to see its stowed item before driving _prepareContext.
          const probeContainer = actor.items.get(container.id)
          for (let i = 0; i < 40 && probeContainer.contents.length < 1; i++) {
            await new Promise(resolve => setTimeout(resolve, 25))
          }

          // _prepareContext merges #prepareItems' return via foundry.utils.mergeObject,
          // which expands the dotted keys: 'equipment.weapons' -> ctx.equipment.weapons.
          // The non-dotted `spells` / `skills` stay top-level on the context.
          const ctx = await actor.sheet._prepareContext({})
          const eq = ctx.equipment ?? {}
          const names = (bucket) => (bucket ?? []).map(i => i.name)
          observed.melee = names(eq.weapons?.melee)
          observed.ranged = names(eq.weapons?.ranged)
          observed.armor = names(eq.armor)
          observed.equipment = names(eq.equipment) // contained item must NOT appear here
          observed.containers = names(eq.containers)
          observed.containerSummary = eq.containers?.[0]?.capacitySummary ?? ''
          observed.containedCount = eq.containers?.[0]?.containerContents?.length ?? 0
          observed.spellLevels = Object.keys(ctx.spells ?? {})
          observed.spellEnriched = !!ctx.spells?.['1']?.[0]?.descriptionHTML
          observed.skillDie = ctx.skills?.[0]?.displayDie ?? null
          observed.meleeWeight = eq.weights?.melee ?? null
          observed.totalWeightPositive = (eq.weights?.total ?? 0) > 0
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
        return observed
      })

      expect(result.melee).toEqual(['Probe Sword'])
      expect(result.ranged).toEqual(['Probe Bow'])
      expect(result.armor).toEqual(['Probe Mail'])
      // The contained "Probe Stowed" is nested under its container, not standalone.
      expect(result.equipment).toEqual(['Probe Torch'])
      expect(result.containers).toEqual(['Probe Pack'])
      expect(result.containerSummary).toContain('/20')
      expect(result.containerSummary).toContain('/5')
      expect(result.containedCount).toBe(1)
      expect(result.spellLevels).toEqual(['1'])
      expect(result.spellEnriched).toBe(true)
      expect(result.skillDie).toBe('1d16')
      expect(result.meleeWeight).toBe(3)
      expect(result.totalWeightPositive).toBe(true)
    })
  })

  test.describe('Context Field Preparation', () => {
    test('actor-sheet presentation fields survive actor-sheet/presentation.mjs extraction', async ({ page }) => {
      // Phase 7 (Appendix-A actor-sheet.js shrinkage): the four small context-field
      // helpers (#prepareNotes / #prepareCorruption / #prepareImage /
      // #prepareCompendiumLinks) moved out of actor-sheet.js into free functions in
      // module/actor-sheet/presentation.mjs, called from _prepareContext. This probe
      // drives the real sheet pipeline end-to-end on a live actor and asserts each
      // field the extraction must preserve: enriched notes + corruption HTML, the
      // display-image fallback, and the compendium-links config passthrough.
      const result = await page.evaluate(async () => {
        const observed = {}
        let actor
        try {
          actor = await Actor.create({
            name: 'V14 Context Probe',
            type: 'Player',
            // A real core Foundry icon (exists, so no 404 in the directory thumbnail)
            // that is neither empty nor the mystery-man placeholder — so prepareImage
            // keeps it verbatim.
            img: 'icons/svg/aura.svg',
            system: {
              details: { notes: { value: '<p>Probe notes body</p>' } },
              class: { corruption: '<p>Probe corruption body</p>' }
            }
          })

          const ctx = await actor.sheet._prepareContext({})
          observed.notesHTML = ctx.notesHTML
          observed.corruptionHTML = ctx.corruptionHTML
          observed.customImg = ctx.img
          // _prepareContext runs every value through foundry.utils.mergeObject,
          // which deep-clones a non-null object — so compare by structure, not by
          // reference, against the CONFIG.DCC source the helper reads.
          observed.compendiumLinks = ctx.compendiumLinks ?? null
          observed.configLinks = CONFIG.DCC.coreBookCompendiumLinks ?? null

          // Drop to the mystery-man placeholder to exercise the default-image fallback.
          await actor.update({ img: 'icons/svg/mystery-man.svg' })
          const ctx2 = await actor.sheet._prepareContext({})
          observed.fallbackImg = ctx2.img
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
        return observed
      })

      // Notes + corruption are TextEditor.enrichHTML output — assert the source text
      // round-trips through enrichment.
      expect(result.notesHTML).toContain('Probe notes body')
      expect(result.corruptionHTML).toContain('Probe corruption body')
      // A real custom image is kept verbatim.
      expect(result.customImg).toBe('icons/svg/aura.svg')
      // compendiumLinks is the CONFIG.DCC passthrough — structurally identical.
      expect(result.compendiumLinks).toEqual(result.configLinks)
      // The mystery-man placeholder resolves to a non-empty default that is no longer
      // the placeholder itself.
      expect(result.fallbackImg).toBeTruthy()
      expect(result.fallbackImg).not.toBe('icons/svg/mystery-man.svg')
    })
  })

  test.describe('Drag Start Data', () => {
    test('actor-sheet _onDragStart survives actor-sheet/drag-drop.mjs extraction', async ({ page }) => {
      // Phase 7 (Appendix-A actor-sheet.js shrinkage): _onDragStart's ~210-line
      // switch moved out of actor-sheet.js into the buildDragStartData free function
      // in module/actor-sheet/drag-drop.mjs; the sheet's thin _onDragStart now calls
      // it and owns the lone side effect (event.dataTransfer.setData). This probe
      // drives the real sheet method end-to-end on a live actor — synthesizing the
      // dragstart event for several drag actions and capturing the JSON payload
      // actually written to the drag event — and asserts the payloads the extraction
      // must preserve: a simple roll drag, the weapon drag (toDragData merge +
      // backstab flag), the spell-item drag's 'DCC Item' type, and the
      // non-draggable no-op.
      const result = await page.evaluate(async () => {
        const observed = {}
        let actor
        try {
          actor = await Actor.create({ name: 'V14 Drag Probe', type: 'Player' })
          // Return order is not guaranteed — resolve by type.
          const dragItems = await actor.createEmbeddedDocuments('Item', [
            { type: 'weapon', name: 'Drag Sword', system: { melee: true } },
            { type: 'spell', name: 'Drag Bolt', system: { level: 1 } }
          ])
          const weapon = dragItems.find(i => i.type === 'weapon')
          const spell = dragItems.find(i => i.type === 'spell')
          const sheet = actor.sheet

          // Synthesize a dragstart event whose setData call we capture. _onDragStart
          // reads only currentTarget.dataset, target.classList/getAttribute, and the
          // actor — no live DOM render required.
          const fire = (dataset, classes = []) => {
            let captured
            sheet._onDragStart({
              currentTarget: { dataset, parentElement: null },
              target: {
                classList: { contains: (c) => classes.includes(c) },
                getAttribute: () => null
              },
              dataTransfer: { setData: (_type, val) => { captured = val } }
            })
            return captured === undefined ? null : JSON.parse(captured)
          }

          observed.actorId = actor.id
          observed.initiative = fire({ drag: 'true', dragAction: 'initiative' })
          observed.weapon = fire({ drag: 'true', dragAction: 'weapon', itemId: weapon.id }, ['backstab-button'])
          observed.spellItem = fire({ drag: 'true', dragAction: 'item', itemId: spell.id })
          observed.nonDraggable = fire({ dragAction: 'initiative' })

          // #1121: the Action Die label is the drag source for Action Dice
          // macros, and the macro it makes sets the die when run.
          await sheet.render(true)
          const label = sheet.element.querySelector('label[for="system.attributes.actionDice.value"]')
          observed.actionDiceLabel = label ? { ...label.dataset } : null
          await sheet.close()
          await actor.update({ 'system.attributes.actionDice.value': '1d16' })
          observed.actionDice = fire({ drag: 'true', dragAction: 'actionDice' })
          const { _createDCCActionDiceMacro } = await import('../../../../../../../../systems/dcc/module/macros.mjs')
          const macro = new Macro({ type: 'script', ..._createDCCActionDiceMacro(observed.actionDice) })
          await actor.update({ 'system.attributes.actionDice.value': '1d20' })
          // The macro does not await the update it starts
          let hookId
          const updated = new Promise(resolve => {
            hookId = Hooks.on('updateActor', doc => { if (doc.id === actor.id) resolve() })
          })
          await macro.execute()
          // Give up after 5s so a broken macro fails the assertion, not the test timeout
          await Promise.race([updated, new Promise(resolve => setTimeout(resolve, 5000))])
          Hooks.off('updateActor', hookId)
          observed.actionDieAfterMacro = actor.system.attributes.actionDice.value
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
        return observed
      })

      expect(result.initiative).toMatchObject({ type: 'Initiative', actorId: result.actorId, data: {} })
      expect(result.weapon).toMatchObject({ dccType: 'Weapon', actorId: result.actorId })
      expect(result.weapon.dccData.backstab).toBe(true)
      // Spells drag as 'DCC Item' (suppresses Foundry's default macro creation).
      expect(result.spellItem.type).toBe('DCC Item')
      expect(result.spellItem.uuid).toBeTruthy()
      // A non-draggable element writes nothing to the drag event.
      expect(result.nonDraggable).toBeNull()
      expect(result.actionDiceLabel).toMatchObject({ drag: 'true', dragAction: 'actionDice' })
      expect(result.actionDice).toMatchObject({ type: 'Action Dice', actorId: result.actorId, data: { die: '1d16' } })
      expect(result.actionDieAfterMacro).toBe('1d16')
    })
  })

  test.describe('Drop Handlers', () => {
    test('actor-sheet drop handlers survive actor-sheet/drop.mjs extraction', async ({ page }) => {
      // Phase 7 (Appendix-A actor-sheet.js shrinkage): the two self-contained
      // drop-side handlers (_handleContainerDrop / _onDropActiveEffect) moved out
      // of actor-sheet.js into free functions in module/actor-sheet/drop.mjs; the
      // sheet's thin wrappers now call them with this.options.document. This probe
      // drives the real sheet methods end-to-end on a live actor — dropping an
      // item already on the actor onto a container element, and dropping an
      // ActiveEffect onto the actor — and asserts the state changes the extraction
      // must preserve: the item's container reference is set, and the dropped
      // effect is copied onto the actor with origin/transfer/img normalized.
      const result = await page.evaluate(async () => {
        const observed = {}
        let actor
        try {
          actor = await Actor.create({ name: 'V14 Drop Probe', type: 'Player' })
          // Return order is not guaranteed — resolve by type.
          const dropItems = await actor.createEmbeddedDocuments('Item', [
            { type: 'container', name: 'V14 Drop Pack', system: { capacity: { weight: 50, items: 10 } } },
            { type: 'equipment', name: 'V14 Drop Torch', system: { weight: 1, quantity: 1 } }
          ])
          const container = dropItems.find(i => i.type === 'container')
          const stowable = dropItems.find(i => i.type === 'equipment')
          const sheet = actor.sheet

          // _handleContainerDrop resolves the dropped item via fromUuid, whose
          // global index can lag a tick behind the awaited createEmbeddedDocuments
          // under the loaded shared session — flaking containerResult to false.
          // Wait for the stowable to be resolvable before driving the handler.
          for (let i = 0; i < 40 && !(await fromUuid(stowable.uuid)); i++) {
            await new Promise(resolve => setTimeout(resolve, 25))
          }

          // Container drop: synthesize an event whose target resolves to the
          // container element via closest('[data-container-id]'). The item is
          // already on the actor, so the handler just sets system.container.
          const containerEvent = {
            target: { closest: () => ({ dataset: { containerId: container.id } }) }
          }
          observed.containerResult = await sheet._handleContainerDrop(containerEvent, { type: 'Item', uuid: stowable.uuid })
          observed.containerRef = actor.items.get(stowable.id)?.system?.container ?? null
          observed.containerId = container.id

          // Non-container drop target returns undefined (caller falls through).
          observed.noContainer = await sheet._handleContainerDrop(
            { target: { closest: () => null } },
            { type: 'Item', uuid: stowable.uuid }
          )

          // ActiveEffect drop: copy an inline effect onto the actor. event is unused.
          const effectBefore = actor.effects.size
          observed.effectResult = await sheet._onDropActiveEffect({}, {
            type: 'ActiveEffect',
            data: { _id: 'sourceid', name: 'V14 Drop Effect', changes: [], transfer: true }
          })
          observed.effectAdded = actor.effects.size - effectBefore
          const created = actor.effects.find(e => e.name === 'V14 Drop Effect')
          observed.effectOrigin = created?.origin ?? null
          observed.effectTransfer = created?.transfer ?? null
          observed.effectImg = created?.img ?? null
          observed.actorUuid = actor.uuid
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
        return observed
      })

      // Container drop handled, item's container reference now points at the pack.
      expect(result.containerResult).toBe(true)
      expect(result.containerRef).toBe(result.containerId)
      // A drop not over a container returns undefined so the caller can fall through.
      expect(result.noContainer).toBeUndefined()
      // The dropped ActiveEffect is copied onto the actor with normalized fields.
      expect(result.effectAdded).toBe(1)
      expect(result.effectOrigin).toBe(result.actorUuid)
      expect(result.effectTransfer).toBe(false)
      expect(result.effectImg).toBeTruthy()
    })
  })

  // ── Item sheet: SchemaField rendering (#1050) ───────────────────────
  test.describe('Skill Item Sheet Level Cell', () => {
    test('a useLevel skill renders the owner level, not [object Object]', async ({ page }) => {
      // #1050: templates/item-sheet-skill.html rendered
      // `{{actor.system.details.level}}`, a SchemaField, so Handlebars produced
      // "[object Object]" instead of the owner's level. Pin the rendered cell so
      // the raw-field form cannot return.
      let actorId = null
      try {
        actorId = await page.evaluate(async () => {
          const actor = await Actor.create({
            name: 'DCC Skill Level',
            type: 'Player',
            system: { details: { level: { value: 3 } } }
          })
          return actor.id
        })
        await page.evaluate(async (id) => {
          const actor = game.actors.get(id)
          const [skill] = await actor.createEmbeddedDocuments('Item', [{
            name: 'DCC Level Skill',
            type: 'skill',
            system: {
              value: '+0',
              ability: 'str',
              // Only useLevel is on, so the skill tab has a single
              // `.value-display` and the assertion cannot drift to another row.
              config: { useLevel: true, useDie: false, useValue: false, useAbility: false }
            }
          }])
          await skill.sheet.render(true)
        }, actorId)

        await expect(page.locator('.dcc.sheet.item section[data-tab="skill"] .value-display')).toHaveText('3')
        await expect(page.locator('.dcc.sheet.item')).not.toContainText('[object Object]')
      } finally {
        await page.evaluate(async (id) => {
          const actor = game.actors.get(id)
          for (const item of actor?.items ?? []) {
            try { await item.sheet?.close() } catch {}
          }
          await actor?.delete().catch(() => {})
        }, actorId).catch(() => {})
      }
    })
  })
})
