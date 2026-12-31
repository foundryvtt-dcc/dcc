/* eslint-disable no-undef -- Browser globals used in page.evaluate */
const { expect, createSessionTest } = require('./fixtures')

/**
 * Withdrawal (module/withdrawal.mjs), falling and catching fire
 * (module/hazards.mjs), #973, from the sheet links to the card buttons. Unit
 * tests cover the rules; this covers what needs live Foundry: the dialogs,
 * tokens found on the canvas, an attack on a token nobody targeted, core's
 * burning status, the turn-start card and the damage reaching the actor.
 */
const test = createSessionTest()

test('withdraw, fall and burn from the sheet', async ({ page }) => {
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
    const newMessage = async (action, find) => {
      const before = new Set(game.messages.map(m => m.id))
      await action()
      return waitFor(() => game.messages.find(m => !before.has(m.id) && find(m)))
    }
    const press = async (message, action) => (await message.renderHTML()).querySelector(`[data-action="${action}"]`).click()

    if (!game.canvas?.ready || !game.canvas?.scene) {
      const probe = await Scene.create({ name: 'DCC Hazard Probe', width: 4000, height: 3000, grid: { type: 1, size: 100, distance: 5, units: 'ft' } })
      await probe.view()
      await waitFor(() => game.canvas.ready && !game.canvas.loading && game.canvas.scene?.id === probe.id)
    }
    const scene = game.canvas.scene
    const previousAutoApply = game.settings.get('dcc', 'autoApplyDamage')
    await game.settings.set('dcc', 'autoApplyDamage', false)
    const hero = await Actor.create({ name: 'DCC Hazard Hero', type: 'Player', system: { attributes: { hp: { value: 100, max: 100 } } } })
    const orc = await Actor.create({
      name: 'DCC Hazard Orc',
      type: 'NPC',
      items: [{ name: 'Axe', type: 'weapon', system: { damage: '1d6', toHit: '+1', melee: true, equipped: true } }]
    })
    const size = scene.grid.size
    const tokens = await scene.createEmbeddedDocuments('Token', [
      await hero.getTokenDocument({ x: size * 5, y: size * 5, actorLink: true, disposition: 1 }),
      await orc.getTokenDocument({ x: size * 6, y: size * 5, disposition: -1 })
    ])
    let combat
    try {
      await waitFor(() => tokens.every(token => token.object))
      await hero.sheet.render(true)
      const link = action => waitFor(() => hero.sheet.element?.querySelector(`[data-action="${action}"]`))
      const submit = async (values) => {
        const form = await waitFor(() => document.querySelector('.dcc-hazard-dialog form'))
        for (const [name, value] of Object.entries(values)) form.elements[name].value = value
        form.querySelector('button[data-action="ok"]').click()
        await waitFor(() => !document.querySelector('.dcc-hazard-dialog'))
      }

      // Withdraw: the adjacent orc attacks without anyone targeting the hero
      const withdrawLink = await link('withdraw')
      const withdrawal = await newMessage(() => withdrawLink.click(), m => m.getFlag('dcc', 'withdrawal'))
      const attack = await newMessage(() => press(withdrawal, 'rollFreeAttack'), m => m.getFlag('dcc', 'freeAttack'))
      const taken = (await withdrawal.renderHTML()).querySelector('[data-action="rollFreeAttack"]').disabled

      // Fall: the button applies the card's damage once
      const fallLink = await link('rollFall')
      const fall = await newMessage(async () => { fallLink.click(); await submit({ distance: 30 }) }, m => m.getFlag('dcc', 'hazard'))
      await press(fall, 'hazard-damage')
      await waitFor(() => hero.system.attributes.hp.value < 100)
      const fallApplied = 100 - hero.system.attributes.hp.value === fall.rolls[0].total

      // Fire: in combat, the card comes with the hero's turn
      combat = await Combat.create({ scene: scene.id })
      await combat.createEmbeddedDocuments('Combatant', [{ tokenId: tokens[0].id, sceneId: scene.id, actorId: hero.id, initiative: 10 }])
      const burnLink = await link('toggleBurning')
      burnLink.click()
      await submit({ damage: '1d4', dc: 1 })
      await waitFor(() => hero.effects.some(e => e.flags.dcc?.fire))
      const burning = await newMessage(() => combat.startCombat(), m => m.getFlag('dcc', 'burning'))
      const burned = await newMessage(() => press(burning, 'burningDamage'), m => m.getFlag('dcc', 'burningRound') === burning.id)
      const nextTurn = await newMessage(() => combat.nextRound(), m => m.getFlag('dcc', 'burning'))
      await press(nextTurn, 'burningExtinguish')
      const out = !!await waitFor(() => !hero.effects.some(e => e.statuses.has('burning')))

      return {
        opponents: withdrawal.getFlag('dcc', 'withdrawal').opponents.map(o => o.name),
        attacker: attack.speaker.token === tokens[1].id,
        target: attack.getFlag('dcc', 'targetUuid') === hero.uuid,
        taken,
        fallFormula: fall.rolls[0].formula,
        fallApplied,
        burnFormula: burned.rolls[0].formula,
        out
      }
    } finally {
      await hero.sheet.close()
      await combat?.delete()
      await scene.deleteEmbeddedDocuments('Token', tokens.map(t => t.id))
      await hero.delete()
      await orc.delete()
      await game.settings.set('dcc', 'autoApplyDamage', previousAutoApply)
    }
  })

  expect(result).toEqual({
    opponents: [expect.stringContaining('DCC Hazard Orc')],
    attacker: true,
    target: true,
    taken: true,
    fallFormula: '3d6',
    fallApplied: true,
    burnFormula: '1d4',
    out: true
  })
})
