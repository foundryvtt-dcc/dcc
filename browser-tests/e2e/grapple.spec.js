/* eslint-disable no-undef -- Browser globals used in page.evaluate */
const { expect, createSessionTest } = require('./fixtures')

/**
 * Grapple (module/grapple.mjs, #973) from the sheet link to the chat card.
 * Unit tests cover the numbers; this covers what needs live Foundry: the
 * sheet action, the token size guess, reading the DialogV2 form, and real
 * Roll totals agreeing with the lib's verdict.
 */
const test = createSessionTest()

test('the sheet Grapple link opens the dialog and posts one opposed-roll card', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const waitFor = async (check) => {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const value = check()
        if (value) return value
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return null
    }

    if (!game.canvas?.ready || !game.canvas?.scene) {
      const scene = await Scene.create({ name: 'DCC Grapple Probe', width: 4000, height: 3000, grid: { type: 1, size: 100, distance: 5, units: 'ft' } })
      await scene.view()
      await waitFor(() => game.canvas.ready && !game.canvas.loading && game.canvas.scene?.id === scene.id)
    }
    const scene = game.canvas.scene
    const ogre = await Actor.create({
      name: 'DCC Grapple Ogre',
      type: 'NPC',
      system: { attributes: { hitDice: { value: '4d8+4' } } },
      items: [{ name: 'Slam', type: 'weapon', system: { toHit: '+5', damage: '1d6', melee: true, equipped: true } }]
    })
    const hero = await Actor.create({ name: 'DCC Grapple Hero', type: 'Player', system: { abilities: { str: { value: 16 } }, details: { attackBonus: '+1d3' } } })
    const tokens = await scene.createEmbeddedDocuments('Token', [
      { name: 'Ogre', actorId: ogre.id, actorLink: true, x: 1000, y: 1000, width: 2, height: 2 },
      { name: 'Hero', actorId: hero.id, actorLink: true, x: 1200, y: 1000, width: 1, height: 1 }
    ])

    try {
      const heroToken = await waitFor(() => game.canvas.tokens.get(tokens[1].id))
      heroToken.setTarget(true, { releaseOthers: true })
      await waitFor(() => game.canvas.tokens.get(tokens[0].id))

      await ogre.sheet.render(true)
      const link = await waitFor(() => ogre.sheet.element?.querySelector('[data-action="rollGrappleCheck"]'))
      const before = game.messages.size
      link.click()

      const dialog = await waitFor(() => document.querySelector('.dcc-grapple-dialog form') ?? document.querySelector('form.dcc-grapple-dialog'))
      const guessedSize = dialog?.elements.sizeMultiple.value
      dialog.elements.defenderModifier.value = '2'
      dialog.querySelector('button[data-action="ok"]').click()

      const message = await waitFor(() => game.messages.contents.slice(before).find(m => m.getFlag('dcc', 'isGrappleCheck')))
      const lib = message?.getFlag('dcc', 'libResult')
      return {
        guessedSize,
        totals: message?.rolls.map(r => r.total),
        diceCounts: message?.rolls.map(r => r.dice.length),
        libTotals: [lib?.attackerTotal, lib?.defenderTotal],
        attackerModifiers: lib?.modifiers.map(m => m.value),
        defenderModifiers: lib?.defenderModifiers.map(m => m.value)
      }
    } finally {
      game.canvas.tokens.get(tokens[1].id)?.setTarget(false, { releaseOthers: true })
      await ogre.sheet.close()
      await scene.deleteEmbeddedDocuments('Token', tokens.map(t => t.id))
      await ogre.delete()
      await hero.delete()
    }
  })

  expect(result.guessedSize).toBe('2')
  expect(result.diceCounts).toEqual([1, 2])
  expect(result.totals).toEqual(result.libTotals)
  expect(result.attackerModifiers).toEqual([5, 4, 4]) // attack, hit dice, size
  expect(result.defenderModifiers).toEqual([0, 2, 2]) // attack, Strength, situational
})
