/* eslint-disable no-undef -- Browser globals (game, Actor, Item, CONFIG, etc.) used in page.evaluate callbacks */
const { expect, createSessionTest, closeWelcomeDialogs, openActorSheet, waitForAppSettled, significantConsoleErrors, FOUNDRY_URL } = require('./fixtures')

/**
 * Active Effects E2E tests (the V14 ActiveEffect V2 layer).
 *
 * Covers effect CRUD + application, dice-chain effects, equipped-item effects,
 * effect transfer from items, and the DCC Effects compendium — end-to-end
 * against a live Foundry. Sheet-tab navigation + status icons live in
 * sheet-ui.spec.js.
 *
 * Setup: see docs/dev/TESTING.md#browser-tests-playwright. TL;DR:
 *   nvm use 24 && npx @foundryvtt/foundryvtt-cli launch --world=v14
 *   cd browser-tests/e2e && npm test -- active-effects.spec.js
 */

// Module-scoped console-error capture (cleared in beforeEach, asserted in
// afterEach). The listener is attached for this file's tests only.
const consoleErrors = []
const test = createSessionTest({
  onConsole: msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) }
})

test.describe('DCC Active Effects', () => {
  test.beforeAll(async () => {
    let serverUp
    try {
      const response = await fetch(`${FOUNDRY_URL}/`, { signal: AbortSignal.timeout(5000) })
      serverUp = response.ok
    } catch {
      serverUp = false
    }
    if (!serverUp) {
      throw new Error(
        `Could not connect to Foundry VTT at ${FOUNDRY_URL}.\n\n` +
        'Please start Foundry before running tests:\n' +
        '1. Run: npx @foundryvtt/foundryvtt-cli launch --world=automated_testing\n' +
        '2. Run tests again: npm test'
      )
    }
  })

  test.beforeEach(async ({ page }) => {
    // Login + system boot is handled ONCE per worker by the sessionPage
    // fixture; here we only reset captured console errors and do world-state
    // hygiene between tests.
    consoleErrors.length = 0

    await page.evaluate(async () => {
      document.querySelectorAll('#notifications .notification').forEach(n => n.remove())
      for (const app of Object.values(ui.windows)) {
        try { await app.close() } catch {}
      }
      for (const actor of game.actors.filter(a => a.name.startsWith('V14 '))) {
        try { await actor.delete() } catch {}
      }
      for (const item of game.items.filter(i => i.name.startsWith('V14 '))) {
        try { await item.delete() } catch {}
      }
    }).catch(() => {})

    // Welcome dialogs are dismissed once in the fixture; re-dismiss only if one
    // reappeared (e.g. after a setting change).
    await closeWelcomeDialogs(page)
  })

  test.afterEach(async ({ page }) => {
    // Clean up any remaining test data
    await page.evaluate(async () => {
      for (const app of Object.values(ui.windows)) {
        await app.close()
      }
      for (const actor of game.actors.filter(a => a.name.startsWith('V14 '))) {
        await actor.delete()
      }
      for (const item of game.items.filter(i => i.name.startsWith('V14 '))) {
        await item.delete()
      }
    }).catch(() => {}) // Don't fail cleanup

    const errors = significantConsoleErrors(consoleErrors)
    expect(errors, `Console errors detected: ${errors.join('\n')}`).toHaveLength(0)
  })

  // ── Birth augurs (#964) ──────────────────────────────────────────────

  test('birth augur picker applies and replaces the effect; conditional effects note the roll card (#964)', async ({ page }) => {
    const hasPack = await page.evaluate(() => !!game.packs.get(CONFIG.DCC.birthAugurEffectsPack))
    test.skip(!hasPack, 'needs the dcc-core-book module')
    await page.evaluate(() => Actor.create({ name: 'V14 Birth Augur', type: 'Player' }))
    await openActorSheet(page, 'V14 Birth Augur')

    const choose = async (label, luckMod) => {
      await page.click('.dcc.actor.sheet [data-action="chooseBirthAugur"]')
      const dialog = page.locator('dialog.application', { has: page.locator('#birth-augur-choice') })
      await dialog.locator('#birth-augur-choice').selectOption({ label })
      await dialog.locator('#birth-augur-luck').fill(String(luckMod))
      await dialog.locator('button[data-action="ok"]').click()
      await expect(dialog).toHaveCount(0)
    }
    const state = () => page.evaluate(() => {
      const actor = game.actors.getName('V14 Birth Augur')
      return {
        text: actor.system.details.birthAugur,
        effects: actor.effects.map(e => e.name),
        ac: actor.system.attributes.ac.otherMod,
        melee: Number(actor.system.details.attackHitBonus.melee.adjustment)
      }
    })

    await choose('Harsh winter: All attack rolls', 2)
    await expect.poll(state).toEqual({ text: 'Harsh winter (All attack rolls) (+2)', effects: ['Harsh winter: All attack rolls'], ac: 0, melee: 2 })
    await choose('Charmed house: Armor Class', -1)
    await expect.poll(state).toEqual({ text: 'Charmed house (Armor Class) (-1)', effects: ['Charmed house: Armor Class'], ac: -1, melee: 0 })

    const noted = await page.evaluate(async () => {
      const actor = game.actors.getName('V14 Birth Augur')
      await actor.createEmbeddedDocuments('ActiveEffect', [{
        name: 'Poison saves',
        system: { changes: [{ key: 'system.attributes.speed.otherMod', value: '5 * @system.details.birthAugurLuckMod', type: 'add' }] },
        flags: { dcc: { rollNote: { rolls: ['save.frt'], value: '@system.details.birthAugurLuckMod' } } }
      }])
      const cardText = async (save) => {
        await actor.rollSavingThrow(save)
        const message = game.messages.contents.at(-1)
        const html = await message.renderHTML()
        await new Promise(resolve => setTimeout(resolve, 0))
        const text = html.querySelector('.dcc-effect-roll-note')?.textContent ?? null
        const notes = message.getFlag('dcc', 'rollNotes') ?? null
        await message.delete()
        return { text, notes }
      }
      return { speed: actor.system.attributes.speed.otherMod, frt: await cardText('frt'), wil: await cardText('wil') }
    })
    expect(noted.speed).toBe(-5)
    expect(noted.frt.notes).toEqual([{ name: 'Poison saves', value: -1 }])
    expect(noted.frt.text).toBe('-1 if this applies: Poison saves')
    expect(noted.wil).toEqual({ text: null, notes: null })
  })

  // ── Active Effects CRUD ──────────────────────────────────────────────

  test.describe('Active Effects CRUD', () => {
    test('can create a new effect on an actor via Effects tab', async ({ page }) => {
      // Create actor via API
      await page.evaluate(async () => {
        await Actor.create({ name: 'V14 Effects Create', type: 'Player' })
      })

      // Open sheet via sidebar click
      await openActorSheet(page, 'V14 Effects Create')

      // Navigate to Effects tab
      await page.click('.dcc.actor.sheet nav [data-tab="effects"]')

      // Verify empty state
      await expect(page.locator('.effects-empty')).toBeVisible()

      // Click create effect button
      await page.click('[data-action="effectCreate"]')

      // Verify effect was created and appears in list
      await expect(page.locator('.effect-item')).toBeVisible()
      const nameText = await page.locator('.effect-name').textContent()
      expect(nameText.trim().length).toBeGreaterThan(0)
    })

    test('can toggle an effect on and off', async ({ page }) => {
      // Create actor with an effect via API
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Effects Toggle', type: 'Player' })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Toggle Test Effect',
          img: 'icons/svg/aura.svg',
          changes: [],
          disabled: false
        }])
      })

      await openActorSheet(page, 'V14 Effects Toggle')

      // Navigate to Effects tab
      await page.click('.dcc.actor.sheet nav [data-tab="effects"]')

      // Verify toggle button is in enabled state (no disabled class)
      const toggleBtn = page.locator('[data-action="effectToggle"]')
      await expect(toggleBtn).toBeVisible()
      await expect(toggleBtn).not.toHaveClass(/effect-disabled/)

      // Click toggle to disable
      await toggleBtn.click()

      // Verify it's now disabled
      await expect(page.locator('[data-action="effectToggle"]')).toHaveClass(/effect-disabled/)
      await expect(page.locator('[data-action="effectToggle"] i')).toHaveClass(/fa-eye-slash/)

      // Click toggle again to re-enable
      await page.click('[data-action="effectToggle"]')

      // Verify it's enabled again
      await expect(page.locator('[data-action="effectToggle"]')).not.toHaveClass(/effect-disabled/)
      await expect(page.locator('[data-action="effectToggle"] i')).toHaveClass(/fa-eye/)
    })

    test('can delete an effect', async ({ page }) => {
      // Create actor with an effect
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Effects Delete', type: 'Player' })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Delete Me',
          img: 'icons/svg/aura.svg',
          changes: [],
          disabled: false
        }])
      })

      await openActorSheet(page, 'V14 Effects Delete')

      // Navigate to Effects tab
      await page.click('.dcc.actor.sheet nav [data-tab="effects"]')

      // Verify effect exists
      await expect(page.locator('.effect-item')).toBeVisible()

      // Click delete button
      await page.click('[data-action="effectDelete"]')

      // Confirm deletion dialog
      await page.waitForSelector('dialog.application', { timeout: 5000 })
      await page.click('button[data-action="yes"]')

      // Verify effect is gone
      await expect(page.locator('.effect-item')).toHaveCount(0)

      // Verify empty state is shown
      await expect(page.locator('.effects-empty')).toBeVisible()
    })
  })

  // ── Active Effects Application ───────────────────────────────────────

  test.describe('Active Effects Application', () => {
    test('strength bonus effect modifies displayed ability score', async ({ page }) => {
      // Create actor with STR bonus effect
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 STR Bonus', type: 'Player' })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'STR +2',
          img: 'icons/svg/aura.svg',
          changes: [{
            key: 'system.abilities.str.value',
            value: '2',
            type: 'add'
          }],
          disabled: false
        }])
      })

      await openActorSheet(page, 'V14 STR Bonus')

      // Verify STR value is 12 (10 base + 2 from effect)
      const strValue = await page.locator('input[name="system.abilities.str.value"]').inputValue()
      expect(parseInt(strValue)).toBe(12)

      // Verify effect shows in Effects tab
      await page.click('.dcc.actor.sheet nav [data-tab="effects"]')
      await expect(page.locator('.effect-name')).toContainText('STR +2')

      // Verify the effects summary shows the change
      await expect(page.locator('.effects-summary')).toBeVisible()
      await expect(page.locator('.change-summary')).toContainText('system.abilities.str.value')
    })

    test('actor applyActiveEffects engine survives actor/active-effects-mixin.mjs extraction', async ({ page }) => {
      // Phase 7 (Appendix-A actor.js shrinkage): the Active-Effects application
      // engine (applyActiveEffects + the seven _applyXxxEffect handlers) moved out
      // of actor.js into the ActiveEffectsMixin in module/actor/active-effects-mixin.mjs;
      // DCCActor now `extends ActiveEffectsMixin(Actor)`. This probe drives the real
      // engine end-to-end on a live actor carrying one effect per change mode
      // (add / override / upgrade / downgrade / multiply) and asserts each derived
      // ability value plus the overrides-tracking map the extraction must preserve.
      const result = await page.evaluate(async () => {
        const observed = {}
        let actor
        try {
          actor = await Actor.create({ name: 'V14 AE Modes Probe', type: 'Player' })
          await actor.createEmbeddedDocuments('ActiveEffect', [
            { name: 'add', img: 'icons/svg/aura.svg', disabled: false, changes: [{ key: 'system.abilities.str.value', value: '2', type: 'add' }] },
            { name: 'override', img: 'icons/svg/aura.svg', disabled: false, changes: [{ key: 'system.abilities.agl.value', value: '15', type: 'override' }] },
            { name: 'upgrade', img: 'icons/svg/aura.svg', disabled: false, changes: [{ key: 'system.abilities.sta.value', value: '8', type: 'upgrade' }] },
            { name: 'downgrade', img: 'icons/svg/aura.svg', disabled: false, changes: [{ key: 'system.abilities.per.value', value: '7', type: 'downgrade' }] },
            { name: 'multiply', img: 'icons/svg/aura.svg', disabled: false, changes: [{ key: 'system.abilities.int.value', value: '2', type: 'multiply' }] }
          ])
          // createEmbeddedDocuments triggers a full re-prepare (reset from source +
          // applyActiveEffects); reading straight after reflects one clean application.
          observed.str = actor.system.abilities.str.value // 10 + 2
          observed.agl = actor.system.abilities.agl.value // overridden to 15
          observed.sta = actor.system.abilities.sta.value // max(10, 8) = 10
          observed.per = actor.system.abilities.per.value // min(10, 7) = 7
          observed.int = actor.system.abilities.int.value // 10 * 2 = 20
          observed.overrideKeys = Object.keys(actor.overrides || {})
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
        return observed
      })

      expect(result.str).toBe(12)
      expect(result.agl).toBe(15)
      expect(result.sta).toBe(10)
      expect(result.per).toBe(7)
      expect(result.int).toBe(20)
      // The overrides map (consumed by form submission, #714) tracks every modified field.
      expect(result.overrideKeys).toEqual(expect.arrayContaining([
        'system.abilities.str.value',
        'system.abilities.agl.value',
        'system.abilities.per.value',
        'system.abilities.int.value'
      ]))
    })

    test('skill effect modifies via otherMod and never touches the editable base (#714)', async ({ page }) => {
      // Reproduces the runaway-thief-skill bug. A skill Active Effect must land
      // on the derived-only `otherMod` field, never the editable `value` base.
      // Toggling the effect drives a full reset-from-source + re-apply (the real
      // data-prep cycle): otherMod must return to exactly the single delta — never
      // accumulate — and the base stays pristine. The effect is tracked on
      // otherMod, not value, so form submission can never re-persist the base.
      const result = await page.evaluate(async () => {
        const observed = {}
        let actor
        try {
          actor = await Actor.create({ name: 'V14 Skill otherMod Probe', type: 'Player' })
          const [effect] = await actor.createEmbeddedDocuments('ActiveEffect', [{
            name: 'Pick Lock +3',
            img: 'icons/svg/aura.svg',
            disabled: false,
            changes: [{ key: 'system.skills.pickLock.otherMod', value: '3', type: 'add' }]
          }])
          observed.otherMod = actor.system.skills.pickLock.otherMod
          observed.base = actor.system.skills.pickLock.value
          observed.source = actor._source.system.skills.pickLock.value
          observed.overrideKeys = Object.keys(actor.overrides || {})

          // Disable → re-apply skipped: otherMod reverts to source (0), base untouched.
          await effect.update({ disabled: true })
          observed.otherModDisabled = actor.system.skills.pickLock.otherMod
          observed.baseDisabled = actor.system.skills.pickLock.value
          // Re-enable → re-applies exactly +3, not +6. No accumulation across the
          // full reset+prepare cycle a real data change triggers.
          await effect.update({ disabled: false })
          observed.otherModReenabled = actor.system.skills.pickLock.otherMod
          observed.baseReenabled = actor.system.skills.pickLock.value
          observed.sourceAfter = actor._source.system.skills.pickLock.value
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
        return observed
      })

      expect(result.otherMod).toBe(3)
      expect(result.base).toBe(result.source) // effect did not overlay the base
      // Tracked on otherMod, NOT on the editable value (so a sheet save can't re-persist it).
      expect(result.overrideKeys).toContain('system.skills.pickLock.otherMod')
      expect(result.overrideKeys).not.toContain('system.skills.pickLock.value')
      // Disabling fully reverts the derived modifier — nothing residual in the base.
      expect(result.otherModDisabled).toBe(0)
      expect(result.baseDisabled).toBe(result.source)
      // Re-enabling re-applies exactly +3 (no accumulation through real prep cycles).
      expect(result.otherModReenabled).toBe(3)
      expect(result.baseReenabled).toBe(result.source)
      expect(result.sourceAfter).toBe(result.source)
    })

    test('sheet edits do not bake an ability-score effect into the base value', async ({ page }) => {
      // Regression: a -1 Luck effect on system.abilities.lck.value applied once
      // (12 -> 11), but then re-applied permanently on EVERY sheet save — editing
      // current HP, the name, notes, or the portrait dropped Luck again each time.
      // Cause: the sheet's submit data is expanded (nested) while the overrides
      // map uses flat dotted keys, so the #714 override-stripping loop never
      // matched and the displayed (effect-modified) value was persisted as the
      // new base. The strip must remove overridden keys from expanded data too.
      const actorName = 'V14 Curse Bake Probe'
      await page.evaluate(async (name) => {
        const actor = await Actor.create({
          name,
          type: 'Player',
          system: { abilities: { lck: { value: 12, max: 12 } } }
        })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Curse of Palimdybus',
          img: 'icons/svg/aura.svg',
          disabled: false,
          changes: [{ key: 'system.abilities.lck.value', value: '1', type: 'subtract' }]
        }])
      }, actorName)

      await openActorSheet(page, actorName)

      // Displayed Luck reflects one application of the curse.
      const lckInput = page.locator('input[name="system.abilities.lck.value"]')
      expect(parseInt(await lckInput.inputValue())).toBe(11)

      // Trigger two sheet saves via unrelated edits (current HP, then the name).
      const hpInput = page.locator('input[name="system.attributes.hp.value"]').first()
      await hpInput.fill('3')
      await hpInput.press('Enter')
      await page.waitForFunction(name => game.actors.find(a => a.name.startsWith(name))?._source.system.attributes.hp.value === 3, actorName, { timeout: 10000 })
      const nameInput = page.locator('.dcc.actor.sheet input[name="name"]').first()
      await nameInput.fill(actorName + ' Renamed')
      await nameInput.press('Enter')
      await page.waitForFunction(name => !!game.actors.getName(name + ' Renamed'), actorName, { timeout: 10000 })

      // The persisted base is still 12, the displayed value still 11 — the
      // effect applied exactly once and the unrelated edits went through.
      const result = await page.evaluate((name) => {
        const actor = game.actors.find(a => a.name.startsWith(name))
        return {
          sourceLck: actor._source.system.abilities.lck.value,
          derivedLck: actor.system.abilities.lck.value,
          hp: actor._source.system.attributes.hp.value
        }
      }, actorName)
      expect(result.sourceLck).toBe(12)
      expect(result.derivedLck).toBe(11)
      expect(result.hp).toBe(3)
      expect(parseInt(await lckInput.inputValue())).toBe(11)
    })

    test('ability otherMod effect shifts the effective score while the base stays editable (#801)', async ({ page }) => {
      // The supported home for "+1 Strength while equipped": an effect on the
      // effect-layer system.abilities.str.otherMod. The base input keeps the
      // hand-editable base score, the effective score (base + otherMod) shows
      // as a badge in the ability box, and the derived modifier follows the
      // effective score (12 + 1 = 13 crosses the +1 threshold).
      const actorName = 'V14 Ability OtherMod Probe'
      await page.evaluate(async (name) => {
        const actor = await Actor.create({
          name,
          type: 'Player',
          system: { abilities: { str: { value: 12, max: 12 } } }
        })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Gauntlets of Ogre Power',
          img: 'icons/svg/aura.svg',
          disabled: false,
          changes: [{ key: 'system.abilities.str.otherMod', value: '1', type: 'add' }]
        }])
      }, actorName)

      await openActorSheet(page, actorName)

      // Base input shows the unmodified base, badge shows the effective score,
      // derived modifier reflects the threshold crossing, effect icon present.
      const strInput = page.locator('input[name="system.abilities.str.value"]')
      expect(parseInt(await strInput.inputValue())).toBe(12)
      const badge = page.locator('#str .ability-effective-value')
      await expect(badge).toHaveCount(1)
      expect((await badge.textContent()).trim()).toBe('13')
      expect(parseInt(await page.locator('input[name="system.abilities.str.mod"]').inputValue())).toBe(1)
      await expect(page.locator('#str .ability-effect-icon')).toHaveCount(1)

      // The base stays hand-editable while the effect is active — the exact
      // limitation the otherMod field removes (contrast with .value targeting).
      await strInput.fill('11')
      await strInput.press('Enter')
      await page.waitForFunction(name => game.actors.find(a => a.name.startsWith(name))?._source.system.abilities.str.value === 11, actorName, { timeout: 10000 })

      const result = await page.evaluate((name) => {
        const actor = game.actors.find(a => a.name.startsWith(name))
        return {
          source: actor._source.system.abilities.str.value,
          otherMod: actor.system.abilities.str.otherMod,
          effective: actor.system.abilities.str.effectiveValue,
          mod: actor.system.abilities.str.mod,
          overrideKeys: Object.keys(actor.overrides || {})
        }
      }, actorName)
      expect(result.source).toBe(11) // the manual edit persisted
      expect(result.otherMod).toBe(1)
      expect(result.effective).toBe(12)
      expect(result.mod).toBe(0) // 11 + 1 = 12 → modifier +0
      // Tracked on otherMod, never on the editable value
      expect(result.overrideKeys).toContain('system.abilities.str.otherMod')
      expect(result.overrideKeys).not.toContain('system.abilities.str.value')

      // Disabling the effect reverts cleanly: badge gone, base untouched.
      await page.evaluate(async (name) => {
        const actor = game.actors.find(a => a.name.startsWith(name))
        await actor.effects.contents[0].update({ disabled: true })
      }, actorName)
      await expect(page.locator('#str .ability-effective-value')).toHaveCount(0)
      expect(parseInt(await strInput.inputValue())).toBe(11)
    })

    test('thief sheet surfaces the skill effect as a label modifier, base input pristine (#714)', async ({ page }) => {
      const actorName = 'V14 Thief Skill Indicator'
      await page.evaluate(async (name) => {
        const actor = await Actor.create({
          name,
          type: 'Player',
          system: { class: { className: 'Thief' }, details: { sheetClass: 'Thief' } }
        })
        // Force the Thief class sheet (no auto-assignment from sheetClass); the
        // registered id format is `<scope>.<ClassName>` but resolve it dynamically.
        const thiefSheetId = Object.keys(CONFIG.Actor.sheetClasses.Player || {})
          .find(id => /Thief$/.test(id))
        if (thiefSheetId) await actor.setFlag('core', 'sheetClass', thiefSheetId)
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Pick Lock +3',
          img: 'icons/svg/aura.svg',
          disabled: false,
          changes: [{ key: 'system.skills.pickLock.otherMod', value: '3', type: 'add' }]
        }])
      }, actorName)

      await openActorSheet(page, actorName)

      // The thief part renders the pickLock skill. The +3 effect surfaces as a
      // (+3) indicator on the label (text content is present even if the thief
      // tab is not the active one)...
      const indicator = page.locator('[data-skill="pickLock"] .skill-ae-mod')
      await expect(indicator).toHaveCount(1)
      expect((await indicator.textContent()).trim()).toContain('+3')
      // ...while the editable base value stays pristine (effect did not overlay it).
      const base = await page.locator('input[name="system.skills.pickLock.value"]').inputValue()
      expect(parseInt(base) || 0).toBe(0)
    })

    test('disabling an effect reverts the modified value', async ({ page }) => {
      // Create actor with STR bonus effect
      const actorId = await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Effect Revert', type: 'Player' })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'STR +3',
          img: 'icons/svg/aura.svg',
          changes: [{
            key: 'system.abilities.str.value',
            value: '3',
            type: 'add'
          }],
          disabled: false
        }])
        return actor.id
      })

      await openActorSheet(page, 'V14 Effect Revert')

      // Verify STR is 13 (10 + 3)
      let strValue = await page.locator('input[name="system.abilities.str.value"]').inputValue()
      expect(parseInt(strValue)).toBe(13)

      // Disable the effect via API
      await page.evaluate(async (id) => {
        const actor = game.actors.get(id)
        const effect = actor.effects.contents[0]
        await effect.update({ disabled: true })
      }, actorId)
      await expect(page.locator('input[name="system.abilities.str.value"]')).toHaveValue('10')

      // Verify STR reverted to 10
      strValue = await page.locator('input[name="system.abilities.str.value"]').inputValue()
      expect(parseInt(strValue)).toBe(10)
    })

    test('native token.* override routes to the token, not the actor (#736)', async ({ page }) => {
      // Core Foundry v14 applies token light/vision overrides via `token.*` keys.
      // Our applyActiveEffects() replaces core's, so it must strip the `token.`
      // prefix and stash the change on actor.tokenActiveEffectChanges for
      // TokenDocument#applyActiveEffects to apply — otherwise it crashes writing a
      // non-existent `token` field on the actor. This verifies the module-free,
      // core path end-to-end (the afterEach also asserts no `target is null` error).
      const result = await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Token Light', type: 'Player' })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Torch',
          img: 'icons/svg/light.svg',
          changes: [
            { key: 'token.light.dim', value: '60', mode: CONST.ACTIVE_EFFECT_MODES.OVERRIDE },
            { key: 'token.light.bright', value: '30', mode: CONST.ACTIVE_EFFECT_MODES.OVERRIDE }
          ],
          disabled: false
        }])
        actor.reset() // force a data-preparation cycle

        // A token document reads actor.tokenActiveEffectChanges and applies them.
        const token = await actor.getTokenDocument()

        return {
          stashedKeys: (actor.tokenActiveEffectChanges?.initial ?? []).map(c => c.key),
          dim: Number(token.light?.dim),
          bright: Number(token.light?.bright)
        }
      })

      // Our routing stripped the `token.` prefix and stashed the changes.
      expect(result.stashedKeys).toContain('light.dim')
      expect(result.stashedKeys).toContain('light.bright')
      // Core applied them to the token's light, the native way.
      expect(result.dim).toBe(60)
      expect(result.bright).toBe(30)
    })
  })

  // ── Dice Chain Effects ───────────────────────────────────────────────

  test.describe('Dice Chain Effects', () => {
    test('add effect on dice field bumps die up the chain', async ({ page }) => {
      // Action die default is "1d20", +1 step should give "1d24"
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Dice Chain', type: 'Player' })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Action Die Upgrade',
          img: 'icons/svg/aura.svg',
          changes: [{
            key: 'system.attributes.actionDice.value',
            value: '1',
            type: 'add'
          }],
          disabled: false
        }])
      })

      await openActorSheet(page, 'V14 Dice Chain')

      // Verify action die was bumped from 1d20 to 1d24
      const actionDie = await page.locator('input[name="system.attributes.actionDice.value"]').inputValue()
      expect(actionDie).toBe('1d24')
    })

    test('subtract effect on dice field bumps die down the chain', async ({ page }) => {
      // Action die default "1d20", -1 step should give "1d16"
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Dice Down', type: 'Player' })
        await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Action Die Downgrade',
          img: 'icons/svg/aura.svg',
          changes: [{
            key: 'system.attributes.actionDice.value',
            value: '1',
            type: 'subtract'
          }],
          disabled: false
        }])
      })

      await openActorSheet(page, 'V14 Dice Down')

      // Verify action die was bumped from 1d20 to 1d16
      const actionDie = await page.locator('input[name="system.attributes.actionDice.value"]').inputValue()
      expect(actionDie).toBe('1d16')
    })

    test('action die chain effect drives skill rolls that inherit the action die', async ({ page }) => {
      // Reported bug: an "Action Die +1d" effect bumped the sheet die to
      // 1d24, but clicking a thief skill (e.g. Pick Lock) still rolled
      // 1d20 — the skill fallback read the raw `config.actionDice`
      // authoring string, which dice-chain effects never touch. The
      // fallback must roll the effect-modified attributes.actionDice.value.
      const result = await page.evaluate(async () => {
        let actor
        try {
          actor = await Actor.create({ name: 'V14 Dice Chain Skill', type: 'Player' })
          await actor.createEmbeddedDocuments('ActiveEffect', [{
            name: 'Action Die Upgrade',
            img: 'icons/svg/aura.svg',
            changes: [{
              key: 'system.attributes.actionDice.value',
              value: '1',
              type: 'add'
            }],
            disabled: false
          }])
          const roll = await actor.rollSkillCheck('pickLock')
          return {
            sheetDie: actor.system.attributes.actionDice.value,
            formula: roll?.formula
          }
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
      })

      // The sheet die is bumped AND the skill roll actually uses it.
      expect(result.sheetDie).toBe('1d24')
      expect(result.formula).toContain('1d24')
    })

    test('action die chain effect drives weapon attack rolls', async ({ page }) => {
      // Owned weapons re-derive `system.actionDie` from the actor's
      // `attributes.actionDice.value` during the post-effect item re-prep
      // (DCCItem.prepareBaseData), so an "Action Die +1d" effect must reach
      // the prepared weapon die AND the attack roll built from it.
      const result = await page.evaluate(async () => {
        let actor
        try {
          actor = await Actor.create({ name: 'V14 Dice Chain Attack', type: 'Player' })
          await actor.createEmbeddedDocuments('Item', [{
            name: 'V14-Chain-Sword',
            type: 'weapon',
            system: {
              actionDie: '1d20',
              toHit: '+2',
              damage: '1d8',
              melee: true,
              equipped: true,
              trained: true
            }
          }])
          await actor.createEmbeddedDocuments('ActiveEffect', [{
            name: 'Action Die Upgrade',
            img: 'icons/svg/aura.svg',
            changes: [{
              key: 'system.attributes.actionDice.value',
              value: '1',
              type: 'add'
            }],
            disabled: false
          }])
          const weapon = actor.items.getName('V14-Chain-Sword')
          const preparedDie = weapon.system.actionDie
          const before = game.messages.size
          await actor.rollWeaponAttack(weapon.id)
          // The attack card's ChatMessage.create is fire-and-forget — wait for
          // the new message to land instead of racing it. Surface a timeout
          // explicitly so a late/missing card fails as "card never arrived"
          // rather than asserting against a stale message from a prior test.
          for (let i = 0; i < 40 && game.messages.size === before; i++) {
            await new Promise(resolve => setTimeout(resolve, 100))
          }
          const timedOut = game.messages.size === before
          const message = game.messages.contents[game.messages.contents.length - 1]
          return { preparedDie, timedOut, content: message?.content ?? '' }
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
      })

      // The effect reached the prepared weapon die and the rolled formula.
      expect(result.preparedDie).toBe('1d24')
      expect(result.timedOut).toBe(false)
      expect(result.content).toContain('1d24')
    })
  })

  // ── Equipped Item Effects ────────────────────────────────────────────

  test.describe('Equipped Item Effects', () => {
    test('item effect only applies when item is equipped', async ({ page }) => {
      // Create actor with armor item that has a STR +2 transfer effect
      const actorId = await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Equip Test', type: 'Player' })

        const [armor] = await actor.createEmbeddedDocuments('Item', [{
          name: 'V14 Magic Armor',
          type: 'armor',
          system: { equipped: true }
        }])

        await armor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'STR Boost',
          img: 'icons/svg/aura.svg',
          changes: [{
            key: 'system.abilities.str.value',
            value: '2',
            type: 'add'
          }],
          transfer: true,
          disabled: false
        }])

        return actor.id
      })

      await openActorSheet(page, 'V14 Equip Test')

      // STR should be 12 (10 + 2 from equipped armor effect)
      let strValue = await page.locator('input[name="system.abilities.str.value"]').inputValue()
      expect(parseInt(strValue)).toBe(12)

      // Unequip the armor via API
      await page.evaluate(async (id) => {
        const actor = game.actors.get(id)
        const armor = actor.items.getName('V14 Magic Armor')
        await armor.update({ 'system.equipped': false })
      }, actorId)
      await expect(page.locator('input[name="system.abilities.str.value"]')).toHaveValue('10')

      // STR should revert to 10
      strValue = await page.locator('input[name="system.abilities.str.value"]').inputValue()
      expect(parseInt(strValue)).toBe(10)

      // Re-equip the armor
      await page.evaluate(async (id) => {
        const actor = game.actors.get(id)
        const armor = actor.items.getName('V14 Magic Armor')
        await armor.update({ 'system.equipped': true })
      }, actorId)
      await expect(page.locator('input[name="system.abilities.str.value"]')).toHaveValue('12')

      // STR should be 12 again
      strValue = await page.locator('input[name="system.abilities.str.value"]').inputValue()
      expect(parseInt(strValue)).toBe(12)
    })
  })

  // ── Effect Transfer from Items ───────────────────────────────────────

  test.describe('Effect Transfer from Items', () => {
    test('item effect with transfer shows on item effects tab', async ({ page }) => {
      // Create actor with an item that has a transfer effect
      await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Transfer Test', type: 'Player' })

        const [weapon] = await actor.createEmbeddedDocuments('Item', [{
          name: 'V14 Magic Sword',
          type: 'weapon',
          system: { equipped: true }
        }])

        await weapon.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Sword Attack Bonus',
          img: 'icons/svg/aura.svg',
          changes: [{
            key: 'system.abilities.str.value',
            value: '1',
            type: 'add'
          }],
          transfer: true,
          disabled: false
        }])
      })

      await openActorSheet(page, 'V14 Transfer Test')

      // Verify the effect is applied (STR should be 11)
      const strValue = await page.locator('input[name="system.abilities.str.value"]').inputValue()
      expect(parseInt(strValue)).toBe(11)

      // Navigate to equipment tab
      await page.click('.dcc.actor.sheet nav [data-tab="equipment"]')

      // Open the weapon's item sheet via edit button
      const itemId = await page.evaluate(() => {
        return game.actors.getName('V14 Transfer Test').items.getName('V14 Magic Sword')?.id
      })
      await page.click(`li[data-item-id="${itemId}"] [data-action="itemEdit"]`)
      await waitForAppSettled(page, '.dcc.sheet.item')

      // Navigate to item's Effects tab
      await page.click('.dcc.sheet.item nav [data-tab="effects"]')

      // Verify effect appears on item with transfer status
      await expect(page.locator('.dcc.sheet.item .effect-item')).toBeVisible()
      await expect(page.locator('.dcc.sheet.item .effect-name')).toContainText('Sword Attack Bonus')
      await expect(page.locator('.dcc.sheet.item .effect-transfer')).toBeVisible()
    })

    test('can drop an active effect onto an item effects tab (issue #750)', async ({ page }) => {
      // Create an actor with a target item (no effects) and a source effect to drag
      const { itemId, effectUuid, effectData } = await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 AE Drop Target', type: 'Player' })

        const [weapon] = await actor.createEmbeddedDocuments('Item', [{
          name: 'V14 Drop Sword',
          type: 'weapon'
        }])

        const [effect] = await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'V14 Dragged Effect',
          img: 'icons/svg/aura.svg',
          changes: [{ key: 'system.abilities.str.value', value: '1', type: 'add' }],
          disabled: false
        }])

        await weapon.sheet.render(true)

        return { itemId: weapon.id, effectUuid: effect.uuid, effectData: effect.toObject() }
      })

      await waitForAppSettled(page, '.dcc.sheet.item')

      // Navigate to the item's Effects tab (via the sheet API to avoid pointer
      // interception from notification banners) and confirm it starts empty
      await page.evaluate((id) => {
        const item = game.items.get(id) ||
          game.actors.getName('V14 AE Drop Target')?.items.get(id)
        item.sheet.changeTab('effects', 'sheet')
      }, itemId)
      await expect(page.locator('.dcc.sheet.item .effects-empty')).toBeVisible()

      // Simulate dropping the ActiveEffect onto the item's effects tab.
      // The DragDrop handler is bound to the sheet root (.dcc.item), so the
      // native drop event bubbles up from the effects section to the handler.
      // Before issue #750's fix the handler was bound to .tab-body, which the
      // effects tab does not contain, so the drop was silently ignored.
      await page.evaluate(({ effectUuid, effectData }) => {
        const section = document.querySelector('.dcc.sheet.item section[data-tab="effects"]')
        const dataTransfer = new DataTransfer()
        dataTransfer.setData('text/plain', JSON.stringify({
          type: 'ActiveEffect',
          uuid: effectUuid,
          data: effectData
        }))
        section.dispatchEvent(new DragEvent('drop', {
          bubbles: true,
          cancelable: true,
          dataTransfer
        }))
      }, { effectUuid, effectData })

      // The effect should now exist on the item itself
      await page.waitForFunction((id) => {
        const item = game.items.get(id) ||
          game.actors.getName('V14 AE Drop Target')?.items.get(id)
        return item && item.effects.size === 1
      }, itemId, { timeout: 5000 })

      // And it should render in the item's effects list
      await expect(page.locator('.dcc.sheet.item .effect-item')).toBeVisible()
      await expect(page.locator('.dcc.sheet.item .effect-name')).toContainText('V14 Dragged Effect')
    })
  })

  // ── Effects Compendium ───────────────────────────────────────────────

  test.describe('Effects Compendium', () => {
    test('DCC Effects compendium is registered and contains effects', async ({ page }) => {
      // Verify compendium exists and has entries via API
      const packInfo = await page.evaluate(async () => {
        const pack = game.packs.get('dcc.dcc-effects')
        if (!pack) return null
        const index = await pack.getIndex()
        return {
          label: pack.metadata.label,
          type: pack.metadata.type,
          count: index.size,
          sampleNames: Array.from(index.values()).slice(0, 5).map(e => e.name)
        }
      })

      expect(packInfo).not.toBeNull()
      expect(packInfo.type).toBe('ActiveEffect')
      expect(packInfo.count).toBeGreaterThan(10)
      expect(packInfo.sampleNames.length).toBeGreaterThan(0)
    })

    test('DCC Effects compendium is visible in sidebar', async ({ page }) => {
      // Click the compendium tab
      await page.click('button[data-tab="compendium"]')

      // Find the DCC Effects compendium by data-pack attribute
      const packEntry = page.locator('[data-pack="dcc.dcc-effects"]')
      await expect(packEntry).toBeVisible()

      // Verify the pack entry shows the correct label
      await expect(packEntry).toContainText('DCC Effects')

      // Verify it's an ActiveEffect type pack
      await expect(packEntry).toHaveClass(/activeeffect/)
    })

    test('Import All is suppressed for the ActiveEffect compendium but kept for world-document packs', async ({ page }) => {
      // The getCompendiumContextOptions hook (chat-and-hook-wiring.mjs) hides
      // the "Import All" directory context-menu entry for packs whose documents
      // have no world home. Without it, "Import All" on dcc-effects crashes
      // inside CompendiumCollection.importAll (no world ActiveEffect directory →
      // `Cannot read properties of undefined (reading 'initializeTree')`).
      // Drive the REAL registered hook against the REAL game.packs + CONST.
      const result = await page.evaluate(async () => {
        // Stand-in for Foundry's Import All entry: visible everywhere but Adventure.
        const makeEntry = () => ({
          label: 'COMPENDIUM.ImportAll.Option',
          visible: (li) => game.packs.get(li?.dataset?.pack)?.documentName !== 'Adventure'
        })

        // dcc-effects (ActiveEffect — not a world document type)
        const effectsEntries = [makeEntry()]
        Hooks.callAll('getCompendiumContextOptions', {}, effectsEntries)
        const effectsVisible = effectsEntries[0].visible({ dataset: { pack: 'dcc.dcc-effects' } })

        // Find a world-document pack (Item/JournalEntry/Macro) to confirm the
        // hook leaves normal "Import All" alone.
        const worldPack = game.packs.find(p => CONST.WORLD_DOCUMENT_TYPES.includes(p.documentName))
        const worldEntries = [makeEntry()]
        Hooks.callAll('getCompendiumContextOptions', {}, worldEntries)
        const worldVisible = worldPack
          ? worldEntries[0].visible({ dataset: { pack: worldPack.collection } })
          : null

        return {
          effectsDocumentName: game.packs.get('dcc.dcc-effects')?.documentName,
          effectsImportAllInWorldTypes: CONST.WORLD_DOCUMENT_TYPES.includes('ActiveEffect'),
          effectsVisible,
          worldPackCollection: worldPack?.collection ?? null,
          worldVisible
        }
      })

      // Precondition the fix relies on: ActiveEffect is not a world document type.
      expect(result.effectsDocumentName).toBe('ActiveEffect')
      expect(result.effectsImportAllInWorldTypes).toBe(false)
      // Import All hidden for the effects pack…
      expect(result.effectsVisible).toBe(false)
      // …but untouched for a normal world-document pack.
      expect(result.worldPackCollection).not.toBeNull()
      expect(result.worldVisible).toBe(true)
    })

    test('actor-sheet AE summary builders survive actor-sheet/effects.mjs extraction', async ({ page }) => {
      // Phase 7 (Appendix-A actor-sheet.js shrinkage): the four #private AE
      // summary builders moved out of actor-sheet.js into pure free functions in
      // module/actor-sheet/effects.mjs, called from _prepareContext. This probe
      // drives the real sheet pipeline end-to-end (actor.sheet._prepareContext)
      // and asserts the effect-summary buckets — covering the actor + equipped /
      // unequipped item-transfer + disabled filtering the extraction must preserve.
      const result = await page.evaluate(async () => {
        const observed = {}
        let actor
        try {
          actor = await Actor.create({ name: 'P_SheetEffectsProbe', type: 'Player' })
          await actor.createEmbeddedDocuments('ActiveEffect', [
            { name: 'STR Boon', changes: [{ key: 'system.abilities.str.value', value: '2', type: 'add' }], disabled: false },
            { name: 'Ref Boon', changes: [{ key: 'system.saves.ref.value', value: '1', type: 'add' }], disabled: false },
            { name: 'HP Boon', changes: [{ key: 'system.attributes.hp.max', value: '5', type: 'add' }], disabled: false },
            { name: 'Off Boon', changes: [{ key: 'system.abilities.per.value', value: '9', type: 'add' }], disabled: true }
          ])
          // Equipped item with a transferring LCK effect; unequipped armor with an AGL
          // effect (only weapons and armor stop applying effects when unequipped).
          // Return order is not guaranteed — resolve by name.
          const charmItems = await actor.createEmbeddedDocuments('Item', [
            { type: 'equipment', name: 'Lucky Ring', system: { equipped: true } },
            { type: 'armor', name: 'Stowed Charm', system: { equipped: false } }
          ])
          const ring = charmItems.find(i => i.name === 'Lucky Ring')
          const stowed = charmItems.find(i => i.name === 'Stowed Charm')
          await ring.createEmbeddedDocuments('ActiveEffect', [
            { name: 'Ring LCK', transfer: true, changes: [{ key: 'system.abilities.lck.value', value: '3', type: 'add' }], disabled: false }
          ])
          await stowed.createEmbeddedDocuments('ActiveEffect', [
            { name: 'Charm AGL', transfer: true, changes: [{ key: 'system.abilities.agl.value', value: '3', type: 'add' }], disabled: false }
          ])

          const ctx = await actor.sheet._prepareContext({})
          const names = (bucket) => (bucket ?? []).map(e => e.name)
          observed.str = names(ctx.abilityEffects?.str)
          observed.lck = names(ctx.abilityEffects?.lck) // equipped item transfer -> present
          observed.agl = names(ctx.abilityEffects?.agl) // unequipped item -> excluded
          observed.per = names(ctx.abilityEffects?.per) // disabled -> excluded
          observed.ref = names(ctx.saveEffects?.ref)
          observed.hp = names(ctx.attributeEffects?.hp)
        } finally {
          if (actor) await actor.delete().catch(() => {})
        }
        return observed
      })

      expect(result.str).toEqual(['STR Boon'])
      expect(result.lck).toEqual(['Ring LCK'])
      expect(result.agl).toEqual([])
      expect(result.per).toEqual([])
      expect(result.ref).toEqual(['Ref Boon'])
      expect(result.hp).toEqual(['HP Boon'])
    })
  })

  test.describe('Effect Key Autocomplete (#904)', () => {
    test('effect config injects a datalist wired to the key input', async ({ page }) => {
      const result = await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Effect Autocomplete', type: 'Player' })
        const [effect] = await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Autocomplete Probe',
          changes: [{ key: '', value: '1', type: 'add' }]
        }])
        const sheet = effect.sheet
        try {
          await sheet.render(true)
          await new Promise(resolve => setTimeout(resolve, 500))
          const el = sheet.element
          const datalist = el.querySelector('datalist.dcc-effect-key-list')
          const input = el.querySelector('input[name="system.changes.0.key"]')
          const values = datalist ? Array.from(datalist.options).map(o => o.value) : []
          return {
            hasDatalist: !!datalist,
            datalistId: datalist?.id ?? null,
            inputList: input?.getAttribute('list') ?? null,
            hasStrOtherMod: values.includes('system.abilities.str.otherMod'),
            hasSaveBonus: values.includes('system.saves.ref.otherBonus'),
            hasActionDice: values.includes('system.attributes.actionDice.value'),
            hasHpValue: values.includes('system.attributes.hp.value'),
            hasAbilityBase: values.includes('system.abilities.str.value'),
            strLabel: datalist?.querySelector('option[value="system.abilities.str.otherMod"]')?.label ?? null
          }
        } finally {
          await sheet.close().catch(() => {})
        }
      })

      expect(result.hasDatalist).toBe(true)
      expect(result.inputList).toBe(result.datalistId)
      expect(result.hasStrOtherMod).toBe(true)
      expect(result.hasSaveBonus).toBe(true)
      expect(result.hasActionDice).toBe(true)
      // Editable base values must never be offered
      expect(result.hasHpValue).toBe(false)
      expect(result.hasAbilityBase).toBe(false)
      // Options carry human-readable labels ("Strength")
      expect(result.strLabel).toBeTruthy()
    })

    test('rows added via the add-change control pick up the datalist', async ({ page }) => {
      const result = await page.evaluate(async () => {
        const actor = await Actor.create({ name: 'V14 Effect Autocomplete Add', type: 'Player' })
        const [effect] = await actor.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Autocomplete Add Probe',
          changes: [{ key: 'system.abilities.str.otherMod', value: '1', type: 'add' }]
        }])
        const sheet = effect.sheet
        try {
          await sheet.render(true)
          await new Promise(resolve => setTimeout(resolve, 500))
          sheet.element.querySelector('[data-action="addChange"]').click()
          // Poll for the re-rendered second row carrying the list attribute
          let newInput = null
          for (let i = 0; i < 20 && !newInput?.getAttribute('list'); i++) {
            await new Promise(resolve => setTimeout(resolve, 250))
            newInput = sheet.element.querySelector('input[name="system.changes.1.key"]')
          }
          const datalist = sheet.element.querySelector('datalist.dcc-effect-key-list')
          return {
            hasNewInput: !!newInput,
            newInputList: newInput?.getAttribute('list') ?? null,
            datalistId: datalist?.id ?? null,
            datalistCount: sheet.element.querySelectorAll('datalist.dcc-effect-key-list').length
          }
        } finally {
          await sheet.close().catch(() => {})
        }
      })

      expect(result.hasNewInput).toBe(true)
      expect(result.newInputList).toBe(result.datalistId)
      expect(result.datalistCount).toBe(1)
    })

    test('NPC effects offer NPC keys only; unowned item effects fall back to the curated list', async ({ page }) => {
      const result = await page.evaluate(async () => {
        const observed = {}
        const npc = await Actor.create({ name: 'V14 Effect Autocomplete NPC', type: 'NPC' })
        const [npcEffect] = await npc.createEmbeddedDocuments('ActiveEffect', [{
          name: 'NPC Probe',
          changes: [{ key: '', value: '1', type: 'add' }]
        }])
        const npcSheet = npcEffect.sheet
        try {
          await npcSheet.render(true)
          await new Promise(resolve => setTimeout(resolve, 500))
          const npcValues = Array.from(npcSheet.element.querySelector('datalist.dcc-effect-key-list')?.options ?? []).map(o => o.value)
          observed.npcHasSave = npcValues.includes('system.saves.wil.otherBonus')
          observed.npcHasAbility = npcValues.includes('system.abilities.str.otherMod')
          observed.npcHasLuckDie = npcValues.includes('system.class.luckDie')
          observed.npcHasThiefSkill = npcValues.includes('system.skills.sneakSilently.otherMod')
        } finally {
          await npcSheet.close().catch(() => {})
        }

        const item = await Item.create({ name: 'V14 Autocomplete Charm', type: 'equipment' })
        const [itemEffect] = await item.createEmbeddedDocuments('ActiveEffect', [{
          name: 'Item Probe',
          transfer: true,
          changes: [{ key: '', value: '1', type: 'add' }]
        }])
        const itemSheet = itemEffect.sheet
        try {
          await itemSheet.render(true)
          await new Promise(resolve => setTimeout(resolve, 500))
          const itemValues = Array.from(itemSheet.element.querySelector('datalist.dcc-effect-key-list')?.options ?? []).map(o => o.value)
          observed.itemHasLuckDie = itemValues.includes('system.class.luckDie')
          observed.itemHasAbility = itemValues.includes('system.abilities.str.otherMod')
          observed.itemHasShieldBash = itemValues.includes('system.skills.shieldBash.otherMod')
        } finally {
          await itemSheet.close().catch(() => {})
        }
        return observed
      })

      expect(result.npcHasSave).toBe(true)
      expect(result.npcHasAbility).toBe(true)
      // Player-class fields don't exist on the NPC schema
      expect(result.npcHasLuckDie).toBe(false)
      expect(result.npcHasThiefSkill).toBe(false)
      // Unowned world item: curated fallback list offers everything
      expect(result.itemHasLuckDie).toBe(true)
      expect(result.itemHasAbility).toBe(true)
      expect(result.itemHasShieldBash).toBe(true)
    })
  })
})
