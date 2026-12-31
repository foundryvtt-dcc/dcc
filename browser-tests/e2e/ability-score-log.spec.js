/* eslint-disable no-undef -- Browser globals (game, Actor, ui, etc.) used in page.evaluate callbacks */
const { expect, createSessionTest, closeWindows, waitForAppSettled, FOUNDRY_URL } = require('./fixtures')

let consoleErrors = []
const test = createSessionTest({
  onConsole: msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) }
})

/**
 * E2E tests for the Ability Score Change Log
 *
 * Scenario from the design doc: enable the setting, click Str, pick
 * Spellburn, apply -3, open the log, click Heal twice, verify value +2 and
 * the row shows "healed 2/3"; a third click fully heals and dims the row.
 *
 * PREREQUISITES:
 * 1. Start Foundry: npx @foundryvtt/foundryvtt-cli launch --world=v14
 * 2. Run tests: npm test
 */

test.describe('DCC Ability Score Log E2E Tests', () => {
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
        '1. Run: npx @foundryvtt/foundryvtt-cli launch --world=v14\n' +
        '2. Run tests again: npm test'
      )
    }
  })

  test.beforeEach(async ({ page }) => {
    await closeWindows(page)

    // Remove notification banners
    await page.evaluate(() => document.querySelectorAll('#notifications .notification').forEach(n => n.remove()))

    // Clean up leftover test data and enable the setting
    await page.evaluate(async () => {
      for (const actor of game.actors.filter(a => a.name.startsWith('ASL '))) {
        await actor.delete()
      }
      await game.settings.set('dcc', 'enableAbilityScoreLog', true)
    })

    // Last, so cleanup above (and the previous test's teardown) can't fail this test
    consoleErrors = []
  })

  test.afterEach(async ({ page }) => {
    // Clean up test data and disable the setting again
    await closeWindows(page).catch(() => {})
    await page.evaluate(async () => {
      for (const actor of game.actors.filter(a => a.name.startsWith('ASL '))) {
        await actor.delete()
      }
      await game.settings.set('dcc', 'enableAbilityScoreLog', false)
    }).catch(() => {}) // Don't fail cleanup

    const significantErrors = consoleErrors.filter(err =>
      !err.includes('favicon.ico')
    )
    expect(significantErrors, `Console errors detected: ${significantErrors.join('\n')}`).toHaveLength(0)
  })

  /**
   * Create a level 2 wizard with Str 12/12 and open its sheet
   */
  async function createAndOpenActor (page) {
    await page.evaluate(async () => {
      const actor = await Actor.create({
        name: 'ASL Test Wizard',
        type: 'Player',
        system: {
          abilities: { str: { value: 12, max: 12 }, lck: { value: 10, max: 10 } },
          details: { level: { value: 2 }, sheetClass: 'Wizard' }
        },
        // Without this flag the first-registered Player sheet (Cleric)
        // renders and its class-defaults pass re-stamps the actor
        flags: { core: { sheetClass: 'dcc.DCCActorSheetWizard' } }
      })
      actor.sheet.render(true)
    })
    await waitForAppSettled(page)
  }

  test('spellburn via the edit dialog, then heal back through the log', async ({ page }) => {
    await createAndOpenActor(page)

    // The Str value input is readonly and opens the edit dialog
    const strInput = page.locator('.dcc.actor.sheet input[name="system.abilities.str.value"]')
    await expect(strInput).toHaveAttribute('readonly', '')
    await strInput.click()
    await page.waitForSelector('.dcc.ability-score-config', { timeout: 5000 })

    // Spellburn is the default reason for Str; set the new value and a note
    await expect(page.locator('.dcc.ability-score-config input[value="spellburn"]')).toBeChecked()
    await page.fill('.dcc.ability-score-config input[name="newValue"]', '9')
    await page.fill('.dcc.ability-score-config input[name="note"]', 'Invoke Patron')
    await page.click('.dcc.ability-score-config button[type="submit"]')
    await page.waitForFunction(() => game.actors.getName('ASL Test Wizard')?.system.abilityLog.length === 1, null, { timeout: 10000 })

    // One update wrote the value and the typed log entry
    const afterApply = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Test Wizard')
      return {
        value: actor.system.abilities.str.value,
        log: actor.system.abilityLog
      }
    })
    expect(afterApply.value).toBe(9)
    expect(afterApply.log).toHaveLength(1)
    expect(afterApply.log[0]).toMatchObject({
      ability: 'str',
      change: -3,
      type: 'spellburn',
      source: 'Invoke Patron',
      newValue: 9,
      healedAmount: 0
    })

    // Open the log viewer from the ability column button
    await page.click('.dcc.actor.sheet .ability-log-button')
    await page.waitForSelector('.dcc.ability-score-log', { timeout: 5000 })
    const row = page.locator('.dcc.ability-score-log .ability-log-table tbody tr')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Spellburn')
    await expect(row).toContainText('Invoke Patron')

    // Heal twice: one point per click
    await row.locator('.heal-button').click()
    await page.waitForFunction(n => game.actors.getName('ASL Test Wizard')?.system.abilityLog[0]?.healedAmount === n, 1, { timeout: 10000 })
    await page.locator('.dcc.ability-score-log .heal-button').click()
    await page.waitForFunction(n => game.actors.getName('ASL Test Wizard')?.system.abilityLog[0]?.healedAmount === n, 2, { timeout: 10000 })

    const afterTwoHeals = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Test Wizard')
      return {
        value: actor.system.abilities.str.value,
        healedAmount: actor.system.abilityLog[0].healedAmount
      }
    })
    expect(afterTwoHeals.value).toBe(11)
    expect(afterTwoHeals.healedAmount).toBe(2)
    await expect(page.locator('.dcc.ability-score-log .ability-log-table tbody tr')).toContainText('2/3')

    // Third click fully heals and dims the row
    await page.locator('.dcc.ability-score-log .heal-button').click()
    await page.waitForFunction(n => game.actors.getName('ASL Test Wizard')?.system.abilityLog[0]?.healedAmount === n, 3, { timeout: 10000 })

    const afterThirdHeal = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Test Wizard')
      return {
        value: actor.system.abilities.str.value,
        healedAmount: actor.system.abilityLog[0].healedAmount,
        logLength: actor.system.abilityLog.length
      }
    })
    expect(afterThirdHeal.value).toBe(12)
    expect(afterThirdHeal.healedAmount).toBe(3)
    expect(afterThirdHeal.logLength).toBe(1) // healing never deletes the row

    const healedRow = page.locator('.dcc.ability-score-log .ability-log-table tbody tr.healed')
    await expect(healedRow).toHaveCount(1)
    await expect(healedRow.locator('.heal-button')).toHaveCount(0)

    // Bed Rest in the Adjust Hit Points dialog heals 2 points of a new loss,
    // but leaves Luck alone even when it was logged as ability damage
    await page.evaluate(async () => {
      const actor = game.actors.getName('ASL Test Wizard')
      await game.dcc.logAbilityChange(actor, { ability: 'str', change: -3, type: 'damage' }, { announce: false })
      await game.dcc.logAbilityChange(actor, { ability: 'lck', change: -1, type: 'damage' }, { announce: false })
      const { default: HitPointsConfig } = await import('/systems/dcc/module/hit-points-config.js')
      await new HitPointsConfig({ document: actor }).render(true)
    })
    await page.locator('.dcc.hit-points-config [data-rest-type="bed-rest"]').click()
    await expect(page.locator('.dcc.hit-points-config')).toHaveCount(0)
    expect(await page.evaluate(() => {
      const { str, lck } = game.actors.getName('ASL Test Wizard').system.abilities
      return { str: str.value, lck: lck.value }
    })).toEqual({ str: 11, lck: 9 })
  })

  /**
   * Level 2 wizard with Sta 14/14 and 8/10 hit points — burning one point
   * stays inside the 13-15 (+1) band, burning two crosses into 9-12 (0)
   */
  async function createSpellburnActor (page) {
    await page.evaluate(async () => {
      const actor = await Actor.create({
        name: 'ASL Spellburn Wizard',
        type: 'Player',
        system: {
          abilities: { sta: { value: 14, max: 14 }, lck: { value: 10, max: 10 } },
          attributes: { hp: { value: 8, max: 10 } },
          class: { className: 'Wizard' },
          details: { level: { value: 2 }, sheetClass: 'Wizard' }
        },
        flags: { core: { sheetClass: 'dcc.DCCActorSheetWizard' } }
      })
      return actor.id
    })
  }

  /**
   * Open the roll modifier dialog on a naked spell check (fire and forget —
   * the roll promise doesn't settle until the dialog is submitted) and burn
   * `points` of Stamina. The term's `+1` button adds to the burn bonus, which
   * is what subtracts from the ability score.
   */
  async function openSpellburnDialog (page, points) {
    await page.evaluate(() => {
      game.actors.getName('ASL Spellburn Wizard').rollSpellCheck({ showModifierDialog: true })
    })
    await page.waitForSelector('.dcc-roll-modifier', { timeout: 10000 })
    for (let i = 0; i < points; i++) {
      // In-page click: a pointer click can hang on chat/notification overlays
      await page.evaluate(() => {
        document.querySelector('.dcc-roll-modifier button[data-action="modifySpellburn"][data-stat="sta"][data-mod="+1"]').click()
      })
    }
  }

  test('a spellburn that crosses a Stamina threshold offers and applies the HP cost (#921)', async ({ page }) => {
    await createSpellburnActor(page)

    const hpRow = page.locator('.dcc-roll-modifier .spellburn-adjust-hp-row')
    await openSpellburnDialog(page, 1)

    // Sta 14 -> 13 stays inside the +1 band, so no HP row yet. Assert it
    // EXISTS first - toBeHidden() also passes when the element is absent,
    // which is the failure mode this feature already shipped with once
    await expect(hpRow).toHaveCount(1)
    await expect(hpRow).toBeHidden()

    // Sta 13 -> 12 crosses +1 -> 0: 1 modifier step x 3 hit point rolls
    // (0-level + 2 levels) = 3 hit points (#983)
    await page.evaluate(() => {
      document.querySelector('.dcc-roll-modifier button[data-action="modifySpellburn"][data-stat="sta"][data-mod="+1"]').click()
    })
    await expect(hpRow).toBeVisible()
    await expect(hpRow).toContainText('by -3')
    await expect(hpRow.locator('input[type="checkbox"]')).toBeChecked()

    await page.evaluate(() => {
      document.querySelector('.dcc-roll-modifier button[type="submit"]').click()
    })
    await page.waitForFunction(() => game.actors.getName('ASL Spellburn Wizard')?.system.abilityLog.length === 1, null, { timeout: 10000 })

    const afterBurn = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Spellburn Wizard')
      return {
        sta: actor.system.abilities.sta.value,
        hp: actor.system.attributes.hp.value,
        hpMax: actor.system.attributes.hp.max,
        log: actor.system.abilityLog
      }
    })
    expect(afterBurn.sta).toBe(12)
    expect(afterBurn.hp).toBe(5)
    expect(afterBurn.hpMax).toBe(7)
    expect(afterBurn.log).toHaveLength(1)
    expect(afterBurn.log[0]).toMatchObject({ ability: 'sta', change: -2, type: 'spellburn', hpChange: -3 })

    // Healing the entry back through the log viewer restores the hit points
    // on the step that crosses the threshold again (12 -> 13 gives +2,
    // 13 -> 14 gives none)
    await page.evaluate(() => game.actors.getName('ASL Spellburn Wizard').sheet.render(true))
    await waitForAppSettled(page)
    await page.evaluate(() => document.querySelector('.dcc.actor.sheet .ability-log-button').click())
    await page.waitForSelector('.dcc.ability-score-log', { timeout: 5000 })

    for (let i = 1; i <= 2; i++) {
      await page.evaluate(() => document.querySelector('.dcc.ability-score-log .heal-button').click())
      await page.waitForFunction(n => game.actors.getName('ASL Spellburn Wizard')?.system.abilityLog[0]?.healedAmount === n, i, { timeout: 10000 })
    }

    const afterHeal = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Spellburn Wizard')
      return {
        sta: actor.system.abilities.sta.value,
        hp: actor.system.attributes.hp.value,
        hpMax: actor.system.attributes.hp.max,
        hpChange: actor.system.abilityLog[0].hpChange
      }
    })
    expect(afterHeal.sta).toBe(14)
    expect(afterHeal.hp).toBe(8)
    expect(afterHeal.hpMax).toBe(10)
    expect(afterHeal.hpChange).toBe(0)
  })

  test('burning Luck in the roll dialog adds the halfling bonus and logs the spend (#963)', async ({ page }) => {
    await page.evaluate(async () => {
      await Actor.create({
        name: 'ASL Luck Halfling',
        type: 'Player',
        system: {
          abilities: { lck: { value: 10, max: 10 } },
          details: { sheetClass: 'Halfling' }
        },
        flags: { core: { sheetClass: 'dcc.DCCActorSheetHalfling' } }
      })
      game.actors.getName('ASL Luck Halfling').rollSavingThrow('frt', { showModifierDialog: true })
    })
    await page.waitForSelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"]', { timeout: 10000 })
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => {
        document.querySelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"][data-mod="+1"]').click()
      })
    }
    // Good luck charm: 2 points burned buy +4
    const luckField = page.locator('.dcc-roll-modifier [id^="luck-burn-lck-"]')
    await expect(luckField).toHaveValue('8')
    await expect(page.locator('.dcc-roll-modifier input.term-field[readonly]')).toHaveValue('+4')

    await page.evaluate(() => {
      document.querySelector('.dcc-roll-modifier button[type="submit"]').click()
    })
    await page.waitForFunction(() => game.actors.getName('ASL Luck Halfling')?.system.abilities.lck.value === 8, null, { timeout: 10000 })

    const after = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Luck Halfling')
      return { log: actor.system.abilityLog }
    })
    expect(after.log).toHaveLength(1)
    expect(after.log[0]).toMatchObject({ ability: 'lck', change: -2, type: 'luckSpend' })
    // The save card's roll carries the +4 on top of the save bonus
    await expect.poll(() => page.evaluate(() => {
      const actor = game.actors.getName('ASL Luck Halfling')
      const message = game.messages.contents.findLast(m => m.speaker?.actor === actor.id && m.rolls?.length)
      const roll = message?.rolls[0]
      return roll ? roll.total - roll.dice[0].total - (parseInt(actor.system.saves.frt.value) || 0) : null
    }), { timeout: 10000 }).toBe(4)
  })

  test('a thief\'s Luck burn rolls the luck die in live Foundry (#963)', async ({ page }) => {
    await page.evaluate(async () => {
      await Actor.create({
        name: 'ASL Luck Thief',
        type: 'Player',
        system: {
          abilities: { lck: { value: 10, max: 10 } },
          class: { luckDie: '1d3' },
          details: { sheetClass: 'Thief' }
        },
        flags: { core: { sheetClass: 'dcc.DCCActorSheetThief' } }
      })
      game.actors.getName('ASL Luck Thief').rollSavingThrow('ref', { showModifierDialog: true })
    })
    await page.waitForSelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"]', { timeout: 10000 })
    await page.evaluate(() => {
      document.querySelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"][data-mod="+1"]').click()
    })
    await expect(page.locator('.dcc-roll-modifier input.term-field[readonly]')).toHaveValue('+1d3')
    await page.evaluate(() => {
      document.querySelector('.dcc-roll-modifier button[type="submit"]').click()
    })
    await page.waitForFunction(() => game.actors.getName('ASL Luck Thief')?.system.abilities.lck.value === 9, null, { timeout: 10000 })
    // One d3: the save card's roll carries 1-3 on top of the save bonus
    await page.waitForFunction(() => {
      const actor = game.actors.getName('ASL Luck Thief')
      return game.messages.contents.some(m => m.speaker?.actor === actor.id && m.rolls?.length)
    }, null, { timeout: 10000 })
    const bonus = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Luck Thief')
      const roll = game.messages.contents.findLast(m => m.speaker?.actor === actor.id && m.rolls?.length).rolls[0]
      return roll.total - roll.dice[0].total - (parseInt(actor.system.saves.ref.value) || 0)
    })
    expect(bonus).toBeGreaterThanOrEqual(1)
    expect(bonus).toBeLessThanOrEqual(3)

    // A night's rest from the log viewer recovers the logged spend (#1064)
    await page.evaluate(async () => {
      await game.actors.getName('ASL Luck Thief').sheet.render(true)
    })
    await page.waitForSelector('.dcc.actor.sheet .ability-log-button', { timeout: 10000 })
    await page.evaluate(() => document.querySelector('.dcc.actor.sheet .ability-log-button').click())
    const rest = page.locator('.dcc.ability-score-log [data-action="nightsRest"]')
    await expect(rest).toBeEnabled({ timeout: 10000 })
    await page.evaluate(() => document.querySelector('.dcc.ability-score-log [data-action="nightsRest"]').click())
    await page.waitForFunction(() => game.actors.getName('ASL Luck Thief')?.system.abilities.lck.value === 10, null, { timeout: 10000 })
    await expect(rest).toBeDisabled()
  })

  test('unchecking the spellburn HP box burns Stamina without touching hit points (#921)', async ({ page }) => {
    await createSpellburnActor(page)
    await openSpellburnDialog(page, 2)

    const hpRow = page.locator('.dcc-roll-modifier .spellburn-adjust-hp-row')
    await expect(hpRow).toBeVisible()
    await page.evaluate(() => {
      const box = document.querySelector('.dcc-roll-modifier .spellburn-adjust-hp-row input[type="checkbox"]')
      box.click()
    })
    await expect(hpRow.locator('input[type="checkbox"]')).not.toBeChecked()

    await page.evaluate(() => {
      document.querySelector('.dcc-roll-modifier button[type="submit"]').click()
    })
    await page.waitForFunction(() => game.actors.getName('ASL Spellburn Wizard')?.system.abilityLog.length === 1, null, { timeout: 10000 })

    const after = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Spellburn Wizard')
      return {
        sta: actor.system.abilities.sta.value,
        hp: actor.system.attributes.hp.value,
        hpMax: actor.system.attributes.hp.max,
        hpChange: actor.system.abilityLog[0].hpChange
      }
    })
    expect(after.sta).toBe(12)
    expect(after.hp).toBe(8)
    expect(after.hpMax).toBe(10)
    expect(after.hpChange).toBe(0)
  })

  test('a class that burns Personality gets one Per column and logs the burn (#1187)', async ({ page }) => {
    await page.evaluate(async () => {
      game.dcc.registerClassTraits('asl-sage', { spellburnAbilities: ['per'] })
      await Actor.create({
        name: 'ASL Spellburn Sage',
        type: 'Player',
        system: {
          abilities: { per: { value: 15, max: 15 } },
          class: { className: 'Wizard' },
          details: { level: { value: 2 }, sheetClass: 'ASL-Sage' }
        }
      })
    })
    try {
      await page.evaluate(() => {
        game.actors.getName('ASL Spellburn Sage').rollSpellCheck({ showModifierDialog: true })
      })
      await page.waitForSelector('.dcc-roll-modifier', { timeout: 10000 })

      const stats = await page.evaluate(() => [...new Set(
        [...document.querySelectorAll('.dcc-roll-modifier button[data-action="modifySpellburn"]')].map(b => b.dataset.stat)
      )])
      expect(stats).toEqual(['per'])
      // The class bonus reads as Level and ability columns, not "Spell Check" twice
      const labels = await page.evaluate(() =>
        [...document.querySelectorAll('.dcc-roll-modifier .term-label')].map(l => l.textContent.trim())
      )
      expect(labels).toContain('Level')
      expect(labels).not.toContain('Spell Check')
      // No Stamina column, so no hit point row either
      await expect(page.locator('.dcc-roll-modifier .spellburn-adjust-hp-row')).toHaveCount(0)

      await page.evaluate(() => {
        const plus = document.querySelector('.dcc-roll-modifier button[data-action="modifySpellburn"][data-stat="per"][data-mod="+1"]')
        plus.click()
        plus.click()
      })
      await page.evaluate(() => {
        document.querySelector('.dcc-roll-modifier button[type="submit"]').click()
      })
      await page.waitForFunction(() => game.actors.getName('ASL Spellburn Sage')?.system.abilityLog.length === 1, null, { timeout: 10000 })

      const after = await page.evaluate(() => {
        const actor = game.actors.getName('ASL Spellburn Sage')
        return { per: actor.system.abilities.per.value, log: actor.system.abilityLog }
      })
      expect(after.per).toBe(13)
      expect(after.log[0]).toMatchObject({ ability: 'per', change: -2, type: 'spellburn' })
    } finally {
      await page.evaluate(() => { delete CONFIG.DCC.classTraits['asl-sage'] })
    }
  })

  // The two tests above drive `actor.rollSpellCheck` (the adapter path). The
  // character sheet's cast button goes through `DCCItem.rollSpellCheck`, which
  // builds its OWN Spellburn term — that path shipped without the HP row and
  // no spec caught it (#921). This casts the way a player actually does.
  test('casting from the sheet button offers the HP row too (#921)', async ({ page }) => {
    await page.evaluate(async () => {
      for (const a of game.actors.filter(a => a.name.startsWith('ASL '))) await a.delete()
      const actor = await Actor.create({
        name: 'ASL Sheet Caster',
        type: 'Player',
        system: {
          abilities: { sta: { value: 16, max: 16 } },
          attributes: { hp: { value: 10, max: 10 } },
          details: { level: { value: 2 } }
        }
      })
      await actor.createEmbeddedDocuments('Item', [{
        name: 'ASL-Sheet-Spell',
        type: 'spell',
        system: {
          level: 1,
          config: { castingMode: 'wizard', inheritCheckPenalty: true },
          spellCheck: { die: '1d20', value: '+0', penalty: '-0' },
          results: { table: '', collection: '' },
          lost: false
        }
      }])
      actor.sheet.render(true)
    })
    await waitForAppSettled(page, '.dcc.actor.sheet', { timeout: 15000 })
    await page.evaluate(() => {
      const app = [...foundry.applications.instances.values()]
        .find(a => a.constructor.name?.startsWith('DCCActorSheet'))
      app?.changeTab?.('clericSpells', 'sheet')
    })

    // Meta-click the cast button — `fillRollOptions` reads ctrlKey || metaKey
    // to toggle the modifier dialog
    await page.locator('.dcc.actor.sheet [data-action="rollSpellCheck"].spell-item-button')
      .first().click({ modifiers: ['Meta'] })
    await page.waitForSelector('.dcc-roll-modifier', { timeout: 10000 })

    const hpRow = page.locator('.dcc-roll-modifier .spellburn-adjust-hp-row')
    await expect(hpRow).toHaveCount(1)
    await expect(hpRow).toBeHidden()

    // Sta 16 -> 15 crosses +2 -> +1: 1 step x 3 hit point rolls (0-level +
    // 2 levels) = 3 hit points (#983)
    await page.locator('.dcc-roll-modifier button[data-action="modifySpellburn"][data-stat="sta"][data-mod="+1"]')
      .click()
    await expect(hpRow).toBeVisible()
    await expect(hpRow).toContainText('by -3')

    await page.locator('.dcc-roll-modifier button[type="submit"]').click()
    await page.waitForFunction(() => game.actors.getName('ASL Sheet Caster')?.system.abilityLog?.length === 1, null, { timeout: 10000 })

    const after = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Sheet Caster')
      return {
        sta: actor.system.abilities.sta.value,
        hp: actor.system.attributes.hp.value,
        hpMax: actor.system.attributes.hp.max,
        log: (actor.system.abilityLog ?? []).map(e => ({
          ability: e.ability, hpChange: e.hpChange, type: e.type, source: e.source
        }))
      }
    })
    expect(after.sta).toBe(15)
    expect(after.hp).toBe(7)
    expect(after.hpMax).toBe(7)
    // #923 — the entry has to be typed and sourced to the spell, not just
    // present. A burn that writes the ability values without logging (what
    // XCC's copy of this term does) produces no chat card and no Heal
    // button, and would still satisfy an ability-value-only assertion.
    expect(after.log).toEqual([{
      ability: 'sta', hpChange: -3, type: 'spellburn', source: 'ASL-Sheet-Spell'
    }])
  })

  // #923 — the plain, no-threshold-crossing burn from the sheet's cast
  // button: the shape a player hits most often, and the one where a
  // divergent implementation is silent (values change, nothing is logged).
  test('a sheet cast logs the burn against the spell even with no HP cost (#923)', async ({ page }) => {
    await page.evaluate(async () => {
      for (const a of game.actors.filter(a => a.name.startsWith('ASL '))) await a.delete()
      const actor = await Actor.create({
        name: 'ASL Sheet Logger',
        type: 'Player',
        system: {
          abilities: { str: { value: 14, max: 14 } },
          attributes: { hp: { value: 10, max: 10 } },
          details: { level: { value: 2 } }
        }
      })
      await actor.createEmbeddedDocuments('Item', [{
        name: 'ASL-Logged-Spell',
        type: 'spell',
        system: {
          level: 1,
          config: { castingMode: 'wizard', inheritCheckPenalty: true },
          spellCheck: { die: '1d20', value: '+0', penalty: '-0' },
          results: { table: '', collection: '' },
          lost: false
        }
      }])
      actor.sheet.render(true)
    })
    await waitForAppSettled(page, '.dcc.actor.sheet', { timeout: 15000 })
    await page.evaluate(() => {
      const app = [...foundry.applications.instances.values()]
        .find(a => a.constructor.name?.startsWith('DCCActorSheet'))
      app?.changeTab?.('clericSpells', 'sheet')
    })

    await page.locator('.dcc.actor.sheet [data-action="rollSpellCheck"].spell-item-button')
      .first().click({ modifiers: ['Meta'] })
    await page.waitForSelector('.dcc-roll-modifier', { timeout: 10000 })

    // Burn 2 Strength. Str never carries an HP cost, so this isolates the
    // logging from the #921 hit point row.
    for (let i = 0; i < 2; i++) {
      await page.locator('.dcc-roll-modifier button[data-action="modifySpellburn"][data-stat="str"][data-mod="+1"]')
        .click()
    }
    await page.locator('.dcc-roll-modifier button[type="submit"]').click()
    // The log entry and the burn's chat card land separately
    await page.waitForFunction(() => game.actors.getName('ASL Sheet Logger')?.system.abilityLog?.length === 1 &&
      game.messages.contents.some(m => (m.content ?? '').includes('ASL-Logged-Spell')), null, { timeout: 10000 })

    const after = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Sheet Logger')
      return {
        str: actor.system.abilities.str.value,
        hp: actor.system.attributes.hp.value,
        log: (actor.system.abilityLog ?? []).map(e => ({
          ability: e.ability, change: e.change, type: e.type, source: e.source, hpChange: e.hpChange
        })),
        // The log entry is what gives the player a Heal button; the chat
        // card is what tells them the burn happened at all.
        burnCards: game.messages.contents
          .filter(m => (m.content ?? '').includes('ASL-Logged-Spell')).length
      }
    })
    expect(after.str).toBe(12)
    expect(after.hp).toBe(10)
    expect(after.log).toEqual([{
      ability: 'str', change: -2, type: 'spellburn', source: 'ASL-Logged-Spell', hpChange: 0
    }])
    expect(after.burnCards).toBeGreaterThan(0)
  })

  test('physical stats default to Ability Damage for non-casters (issue #860)', async ({ page }) => {
    // A Warrior cannot spellburn, so Str should preselect ability damage
    await page.evaluate(async () => {
      const actor = await Actor.create({
        name: 'ASL Test Warrior',
        type: 'Player',
        system: {
          abilities: { str: { value: 12, max: 12 } },
          details: { level: { value: 2 }, sheetClass: 'Warrior' }
        },
        flags: { core: { sheetClass: 'dcc.DCCActorSheetWarrior' } }
      })
      actor.sheet.render(true)
    })
    await waitForAppSettled(page)

    await page.evaluate(() => document.querySelector('.dcc.actor.sheet input[name="system.abilities.str.value"]').click())
    await page.waitForSelector('.dcc.ability-score-config', { timeout: 5000 })

    await expect(page.locator('.dcc.ability-score-config input[value="damage"]')).toBeChecked()
    await expect(page.locator('.dcc.ability-score-config input[value="spellburn"]')).not.toBeChecked()
  })

  test('arrow buttons step the new value up and down (issue #860)', async ({ page }) => {
    await createAndOpenActor(page)

    // Open the edit dialog for Str (current value 12)
    await page.locator('.dcc.actor.sheet input[name="system.abilities.str.value"]').click()
    await page.waitForSelector('.dcc.ability-score-config', { timeout: 5000 })

    const newValueInput = page.locator('.dcc.ability-score-config input[name="newValue"]')
    const minusButton = page.locator('.dcc.ability-score-config .value-step.minus')
    const plusButton = page.locator('.dcc.ability-score-config .value-step.plus')

    // Two clicks down: 12 → 10, and the change display + Apply state follow
    await minusButton.click()
    await minusButton.click()
    await expect(newValueInput).toHaveValue('10')
    await expect(page.locator('.dcc.ability-score-config .change-display')).toContainText('-2')
    await expect(page.locator('.dcc.ability-score-config button[type="submit"]')).toBeEnabled()

    // One click up: 10 → 11
    await plusButton.click()
    await expect(newValueInput).toHaveValue('11')
    await expect(page.locator('.dcc.ability-score-config .change-display')).toContainText('-1')

    // Stepping the arrows must not submit the form (type="button")
    await expect(page.locator('.dcc.ability-score-config')).toHaveCount(1)

    // An emptied input steps from the current value; the floor is 0
    await newValueInput.fill('')
    await minusButton.click()
    await expect(newValueInput).toHaveValue('11')
    await newValueInput.fill('0')
    await minusButton.click()
    await expect(newValueInput).toHaveValue('0')
  })

  test('a note-required reason warns on Apply instead of silently disabling it (issue #870)', async ({ page }) => {
    await createAndOpenActor(page)

    // Open the edit dialog for Luck
    await page.locator('.dcc.actor.sheet input[name="system.abilities.lck.value"]').click()
    await page.waitForSelector('.dcc.ability-score-config', { timeout: 5000 })

    await page.fill('.dcc.ability-score-config input[name="newValue"]', '13')
    await page.check('.dcc.ability-score-config input[value="otherPermanent"]')

    // Apply stays enabled and the Source/Note field is marked required
    const applyButton = page.locator('.dcc.ability-score-config button[type="submit"]')
    await expect(applyButton).toBeEnabled()
    await expect(page.locator('.dcc.ability-score-config .note-row.note-required')).toHaveCount(1)

    // Clicking Apply with an empty note warns, keeps the dialog open,
    // focuses the note field, and applies nothing
    await applyButton.click()
    await expect(page.locator('#notifications .notification.warning')).toHaveCount(1)
    await expect(page.locator('.dcc.ability-score-config')).toHaveCount(1)
    const blocked = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Test Wizard')
      return {
        value: actor.system.abilities.lck.value,
        logLength: actor.system.abilityLog.length,
        noteFocused: document.activeElement?.name === 'note'
      }
    })
    expect(blocked.value).toBe(10)
    expect(blocked.logLength).toBe(0)
    expect(blocked.noteFocused).toBe(true)

    // Clear the warning banner so it cannot intercept the next click
    await page.evaluate(() => document.querySelectorAll('#notifications .notification').forEach(n => n.remove()))

    // Enter-key implicit submission is intercepted the same way (the browser
    // dispatches a synthetic click on the default submit button)
    await page.press('.dcc.ability-score-config input[name="note"]', 'Enter')
    await expect(page.locator('#notifications .notification.warning')).toHaveCount(1)
    await expect(page.locator('.dcc.ability-score-config')).toHaveCount(1)
    await page.evaluate(() => document.querySelectorAll('#notifications .notification').forEach(n => n.remove()))

    // Filling the note lets the change apply, raising value and max together
    await page.fill('.dcc.ability-score-config input[name="note"]', 'Quest reward')
    await applyButton.click()
    await expect(page.locator('.dcc.ability-score-config')).toHaveCount(0)
    await page.waitForFunction(() => game.actors.getName('ASL Test Wizard')?.system.abilityLog.length === 1, null, { timeout: 10000 })

    const applied = await page.evaluate(() => {
      const actor = game.actors.getName('ASL Test Wizard')
      return {
        value: actor.system.abilities.lck.value,
        max: actor.system.abilities.lck.max,
        log: actor.system.abilityLog
      }
    })
    expect(applied.value).toBe(13)
    expect(applied.max).toBe(13)
    expect(applied.log).toHaveLength(1)
    expect(applied.log[0]).toMatchObject({
      ability: 'lck',
      change: 3,
      maxChange: 3,
      type: 'otherPermanent',
      source: 'Quest reward',
      newValue: 13
    })
  })

  test('clicking the ability title rolls a check without opening the edit dialog (issue #779)', async ({ page }) => {
    await createAndOpenActor(page)

    // With the log enabled the title label drops its `for=` so a click is not
    // forwarded to the readonly value input (which carries the edit action).
    const strTitle = page.locator('.dcc.actor.sheet .ability-box[data-ability="str"] label.box-title.rollable')
    await expect(strTitle).not.toHaveAttribute('for')

    const messagesBefore = await page.evaluate(() => game.messages.size)

    await strTitle.click()
    await page.waitForFunction(n => game.messages.size > n, messagesBefore, { timeout: 10000 })

    // The check rolled (a chat card was created) ...
    const messagesAfter = await page.evaluate(() => game.messages.size)
    expect(messagesAfter).toBe(messagesBefore + 1)

    // ... and the edit dialog did NOT pop open on top of the roll
    await expect(page.locator('.dcc.ability-score-config')).toHaveCount(0)
  })

  test('direct API updates are logged as manual entries, flagged updates are not', async ({ page }) => {
    await createAndOpenActor(page)

    const result = await page.evaluate(async () => {
      const actor = game.actors.getName('ASL Test Wizard')

      // Unflagged direct edit (a module or macro) gets a manual fallback entry
      await actor.update({ 'system.abilities.str.value': 10 })
      const afterDirect = actor.system.abilityLog.map(e => ({ type: e.type, change: e.change }))

      // game.dcc.logAbilityChange is exported for dependent modules
      await game.dcc.logAbilityChange(actor, {
        ability: 'str',
        change: -1,
        type: 'damage',
        source: 'E2E giant rat'
      }, { announce: false })
      const afterTyped = actor.system.abilityLog.map(e => ({ type: e.type, change: e.change }))

      return { afterDirect, afterTyped, value: actor.system.abilities.str.value }
    })

    expect(result.afterDirect).toEqual([{ type: 'manual', change: -2 }])
    expect(result.afterTyped).toEqual([
      { type: 'manual', change: -2 },
      { type: 'damage', change: -1 }
    ])
    expect(result.value).toBe(9)
  })

  test('setting off leaves the sheet unchanged', async ({ page }) => {
    await page.evaluate(async () => {
      await game.settings.set('dcc', 'enableAbilityScoreLog', false)
    })
    await createAndOpenActor(page)

    const strInput = page.locator('.dcc.actor.sheet input[name="system.abilities.str.value"]')
    await expect(strInput).not.toHaveAttribute('readonly', '')
    await expect(page.locator('.dcc.actor.sheet .ability-log-button')).toHaveCount(0)

    // Direct edits write no log entries
    const log = await page.evaluate(async () => {
      const actor = game.actors.getName('ASL Test Wizard')
      await actor.update({ 'system.abilities.str.value': 10 })
      return actor.system.abilityLog
    })
    expect(log).toHaveLength(0)
  })
})
