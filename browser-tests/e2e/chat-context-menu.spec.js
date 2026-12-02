/* eslint-disable no-undef -- Browser globals used in page.evaluate */
const { expect, createSessionTest } = require('./fixtures')

/**
 * Apply Damage / Apply Healing via the chat-card context menu (issue #828).
 *
 * The entries were migrated to the v14 ContextMenuEntry shape (label /
 * class-name icon / visible / onClick), so these tests drive the real menu:
 * right-click a damage-roll chat card and assert that core localizes the
 * `label` keys, that `visible` gates on a controlled token, and that clicking
 * Apply Damage actually deducts the rolled amount from the controlled actor.
 */
const test = createSessionTest()

/**
 * Create a controllable token with known HP and post a fixed damage roll.
 * With `withRoller`, a PC actor is created first and made the damage
 * message's speaker at creation time — updating the speaker afterwards
 * re-renders the card asynchronously, which can close an already-open
 * context menu mid-test.
 */
async function setupDamageCard (page, { withRoller = false } = {}) {
  return page.evaluate(async ({ withRoller }) => {
    if (!game.canvas?.ready || !game.canvas?.scene) {
      const scene = await Scene.create({ name: 'DCC ChatCtx Probe', width: 4000, height: 3000, grid: { type: 1, size: 100, distance: 5, units: 'ft' } })
      await scene.view()
    }
    const scene = game.canvas.scene

    const actor = await Actor.create({
      name: 'DCC ChatCtx Target',
      type: 'NPC',
      system: { attributes: { hp: { value: 20, max: 20 } } },
      prototypeToken: { actorLink: true }
    })
    const [tokenDoc] = await scene.createEmbeddedDocuments('Token', [{ name: 'T', actorId: actor.id, actorLink: true, x: 500, y: 500, width: 1, height: 1 }])
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && !game.canvas.tokens.get(tokenDoc.id)) await new Promise(resolve => setTimeout(resolve, 50))
    game.canvas.tokens.get(tokenDoc.id).control({ releaseOthers: true })

    // A roller PC whose Luck an apply-time adjustment dialog can spend
    let roller = null
    if (withRoller) {
      roller = await Actor.create({
        name: 'DCC ChatCtx Roller',
        type: 'Player',
        system: { abilities: { lck: { value: 10, max: 10 } } }
      })
    }

    // A fixed-total roll so the applied damage is deterministic
    const roll = await new Roll('1d1+4').evaluate()
    const message = await roll.toMessage({
      flavor: game.i18n.localize('DCC.Damage'),
      speaker: roller ? ChatMessage.getSpeaker({ actor: roller }) : undefined
    })

    return { actorId: actor.id, tokenId: tokenDoc.id, sceneId: scene.id, messageId: message.id, rollerId: roller?.id ?? null }
  }, { withRoller })
}

/** Expand the sidebar onto the chat tab and scroll the card into view. */
async function revealCard (page, messageId) {
  await page.evaluate(() => ui.sidebar.expand())
  await page.click('button[data-tab="chat"]')
  await page.evaluate(() => ui.chat.scrollBottom({ immediate: true }))
  const card = page.locator(`#chat .chat-message[data-message-id="${messageId}"]`)
  await expect(card).toBeVisible()
  return card
}

async function cleanupDamageCard (page, setup) {
  await page.evaluate(async ({ actorId, tokenId, sceneId, messageId }) => {
    game.canvas.tokens.releaseAll()
    await game.scenes.get(sceneId)?.deleteEmbeddedDocuments('Token', [tokenId])
    await game.actors.get(actorId)?.delete()
    await game.messages.get(messageId)?.delete()
  }, setup)
}

test.describe('Chat card Apply Damage / Apply Healing context menu', () => {
  test('right-click on a damage card shows localized entries and applies the damage', async ({ page }) => {
    const setup = await setupDamageCard(page)
    try {
      const card = await revealCard(page, setup.messageId)
      await card.click({ button: 'right' })

      // Core localizes the raw `label` i18n keys; the icon is a class name
      const applyDamage = page.locator('#context-menu li.context-item:has-text("Apply Damage")')
      await expect(applyDamage).toBeVisible()
      await expect(page.locator('#context-menu li.context-item:has-text("Apply Healing")')).toBeVisible()
      await expect(applyDamage.locator('i.fas.fa-user-minus')).toBeAttached()

      await applyDamage.click()

      // applyChatCardDamage is async (applyDamage → actor.update) — poll HP
      await expect.poll(() =>
        page.evaluate((id) => game.actors.get(id).system.attributes.hp.value, setup.actorId)
      ).toBe(15) // 20 - (1d1+4)
    } finally {
      await cleanupDamageCard(page, setup)
    }
  })

  test('ctrl-click on Apply Damage opens the adjustment dialog and applies the edited amount with a Luck spend (#401)', async ({ page }) => {
    const setup = await setupDamageCard(page, { withRoller: true })
    const rollerId = setup.rollerId
    try {
      const card = await revealCard(page, setup.messageId)
      await card.click({ button: 'right' })

      const applyDamage = page.locator('#context-menu li.context-item:has-text("Apply Damage")')
      await expect(applyDamage).toBeVisible()
      // Activate the entry with an in-page dispatch instead of a pointer
      // click: stray chat-log re-renders can detach the menu item mid-click
      // and hang the locator's actionability wait. The dispatched event still
      // runs Foundry's real menu handler; metaKey requests the dialog.
      await page.evaluate(() => {
        const item = [...document.querySelectorAll('#context-menu li.context-item')]
          .find(li => li.textContent.includes(game.i18n.localize('DCC.ChatContextDamage')))
        item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, metaKey: true }))
      })

      // The adjustment dialog opens instead of applying directly, pre-filled
      // with the card amount and offering a Luck spend from the roller
      const dialog = page.locator('.dcc.apply-damage-dialog')
      await expect(dialog).toBeVisible()
      const amount = dialog.locator('input[name="amount"]')
      await expect(amount).toHaveValue('5')
      await expect(page.evaluate((id) => game.actors.get(id).system.attributes.hp.value, setup.actorId)).resolves.toBe(20)

      // Edit the final amount (e.g. after deciding to spend 2 Luck) and record the spend
      await amount.fill('3')
      await dialog.locator('input[name="luckSpend"]').fill('2')
      await dialog.locator('button[type="submit"]').click()

      await expect.poll(() =>
        page.evaluate((id) => game.actors.get(id).system.attributes.hp.value, setup.actorId)
      ).toBe(17) // 20 - edited 3, not the rolled 5
      await expect.poll(() =>
        page.evaluate((id) => game.actors.get(id).system.abilities.lck.value, rollerId)
      ).toBe(8) // 10 - 2 Luck spent
    } finally {
      await page.evaluate(async (id) => { await game.actors.get(id)?.delete() }, rollerId)
      await cleanupDamageCard(page, setup)
    }
  })

  test('Burn Luck on a save card spends the Luck and posts the new total (#963)', async ({ page }) => {
    const setup = await page.evaluate(async () => {
      const actor = await Actor.create({
        name: 'DCC ChatCtx Luck Halfling',
        type: 'Player',
        system: { abilities: { lck: { value: 10, max: 10 } }, details: { sheetClass: 'Halfling' } },
        flags: { core: { sheetClass: 'dcc.DCCActorSheetHalfling' } }
      })
      const before = new Set(game.messages.contents.map(m => m.id))
      await actor.rollSavingThrow('ref')
      const deadline = Date.now() + 5000
      let message
      while (!message && Date.now() < deadline) {
        message = game.messages.contents.find(m => !before.has(m.id) && m.getFlag('dcc', 'RollType') === 'SavingThrow')
        if (!message) await new Promise(resolve => setTimeout(resolve, 100))
      }
      return { actorId: actor.id, messageId: message?.id, total: message?.rolls[0]?.total }
    })
    try {
      expect(setup.messageId).toBeTruthy()
      const card = await revealCard(page, setup.messageId)
      await card.click({ button: 'right' })
      // Exact: a leftover halfling in the world would add "Burn Luck for Ally"
      const burnLuck = page.locator('#context-menu li.context-item').filter({ hasText: /^\s*Burn Luck\s*$/ })
      await expect(burnLuck).toBeVisible()
      await expect(burnLuck.locator('i.fas.fa-clover')).toBeAttached()
      await page.evaluate(() => {
        const item = [...document.querySelectorAll('#context-menu li.context-item')]
          .find(li => li.textContent.trim() === game.i18n.localize('DCC.ChatContextBurnLuck'))
        item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
      })

      // The roll dialog opens with just the Luck Burn term; burn 1 (halfling: +2)
      await page.waitForSelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"]', { timeout: 10000 })
      await page.evaluate(() => {
        document.querySelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"][data-mod="+1"]').click()
        document.querySelector('.dcc-roll-modifier button[type="submit"]').click()
      })

      await expect.poll(() =>
        page.evaluate((id) => game.actors.get(id).system.abilities.lck.value, setup.actorId)
      ).toBe(9)
      await expect.poll(() => page.evaluate((id) =>
        game.messages.contents.find(m => m.getFlag('dcc', 'luckBurnFor') === id)?.content ?? '', setup.messageId)
      ).toContain(`${setup.total + 2}`)
    } finally {
      await page.evaluate(async ({ actorId, messageId }) => {
        for (const m of game.messages.contents.filter(m => m.id === messageId || m.getFlag('dcc', 'luckBurnFor') === messageId)) {
          await m.delete()
        }
        await game.actors.get(actorId)?.delete()
      }, setup)
    }
  })

  test('Burn Luck for Ally spends the chosen halfling\'s Luck at +2 and posts the ally\'s new total (#1063)', async ({ page }) => {
    const prefix = 'DCC ChatCtx Ally'
    try {
      // Two halflings, so the chooser always opens (as it would with a leftover one)
      const setup = await page.evaluate(async (prefix) => {
        const halflingData = name => ({
          name,
          type: 'Player',
          system: { abilities: { lck: { value: 10, max: 10 } }, details: { sheetClass: 'Halfling' } },
          flags: { core: { sheetClass: 'dcc.DCCActorSheetHalfling' } }
        })
        const other = await Actor.create(halflingData(`${prefix} Other ${'with a very long name '.repeat(6)}`))
        const halfling = await Actor.create(halflingData(`${prefix} Halfling <b>bold</b>`))
        const ally = await Actor.create({ name: `${prefix} Roller`, type: 'Player', system: { abilities: { lck: { value: 10, max: 10 } } } })
        const before = new Set(game.messages.contents.map(m => m.id))
        await ally.rollSavingThrow('ref')
        const deadline = Date.now() + 5000
        let message
        while (!message && Date.now() < deadline) {
          message = game.messages.contents.find(m => !before.has(m.id) && m.getFlag('dcc', 'RollType') === 'SavingThrow')
          if (!message) await new Promise(resolve => setTimeout(resolve, 100))
        }
        return { halflingId: halfling.id, otherId: other.id, allyId: ally.id, messageId: message?.id, total: message?.rolls[0]?.total }
      }, prefix)
      expect(setup.messageId).toBeTruthy()
      const card = await revealCard(page, setup.messageId)
      await card.click({ button: 'right' })
      await expect(page.locator('#context-menu li.context-item:has-text("Burn Luck for Ally")')).toBeVisible()
      await page.evaluate(() => {
        const item = [...document.querySelectorAll('#context-menu li.context-item')]
          .find(li => li.textContent.trim() === game.i18n.localize('DCC.ChatContextBurnLuckForAlly'))
        item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
      })

      // The chooser stays within its width cap however long a name is (#1117)
      const choice = page.locator(`.dialog.dcc-chooser button[data-action="${setup.halflingId}"]`)
      await expect(choice).toBeVisible()
      expect(await choice.evaluate(button =>
        button.closest('.dcc-chooser').offsetWidth <= 30 * parseFloat(getComputedStyle(document.documentElement).fontSize) + 1
      )).toBe(true)
      await choice.evaluate(button => button.click())

      await page.waitForSelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"]', { timeout: 10000 })
      await page.evaluate(() => {
        document.querySelector('.dcc-roll-modifier button[data-action="modifyLuckBurn"][data-mod="+1"]').click()
        document.querySelector('.dcc-roll-modifier button[type="submit"]').click()
      })

      await expect.poll(() =>
        page.evaluate((id) => game.actors.get(id).system.abilities.lck.value, setup.halflingId)
      ).toBe(9)
      expect(await page.evaluate(({ otherId, allyId }) =>
        [otherId, allyId].map(id => game.actors.get(id).system.abilities.lck.value), setup)).toEqual([10, 10])
      const followUp = () => page.evaluate((id) =>
        game.messages.contents.find(m => m.getFlag('dcc', 'luckBurnFor') === id)?.content ?? '', setup.messageId)
      await expect.poll(followUp).toContain(`to ${setup.total + 2}`)
      // The burner's name reaches the card escaped
      expect(await followUp()).toContain('&lt;b&gt;bold&lt;/b&gt;')
    } finally {
      await page.evaluate(async (prefix) => {
        // A failure mid-flow must not leave a dialog for later specs to find (#958)
        for (const app of foundry.applications.instances.values()) {
          if (app.element?.matches('.dcc-chooser, .dcc-roll-modifier')) await app.close()
        }
        const actors = game.actors.filter(a => a.name.startsWith(prefix))
        const actorIds = new Set(actors.map(a => a.id))
        const rollIds = new Set(game.messages.filter(m => actorIds.has(m.speaker?.actor)).map(m => m.id))
        const messages = game.messages.filter(m => rollIds.has(m.id) || rollIds.has(m.getFlag('dcc', 'luckBurnFor')))
        await ChatMessage.deleteDocuments(messages.map(m => m.id))
        await Actor.deleteDocuments(actors.map(a => a.id))
      }, prefix)
    }
  })

  test('entries are hidden when no token is controlled', async ({ page }) => {
    const setup = await setupDamageCard(page)
    try {
      await page.evaluate(() => game.canvas.tokens.releaseAll())

      const card = await revealCard(page, setup.messageId)
      await card.click({ button: 'right' })

      // The core menu opens, but both DCC entries are filtered out by `visible`
      await expect(page.locator('#context-menu')).toBeVisible()
      await expect(page.locator('#context-menu li.context-item:has-text("Apply Damage")')).toHaveCount(0)
      await expect(page.locator('#context-menu li.context-item:has-text("Apply Healing")')).toHaveCount(0)
      await page.keyboard.press('Escape')
    } finally {
      await cleanupDamageCard(page, setup)
    }
  })
})
