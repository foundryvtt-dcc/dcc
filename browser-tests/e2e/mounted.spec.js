/* eslint-disable no-undef -- Browser globals used in page.evaluate */
const { expect, createSessionTest } = require('./fixtures')

/**
 * Mounted combat (module/mounted.mjs, #973) from the sheet link to the check
 * to stay mounted. Unit tests cover the rules; this covers what needs live
 * Foundry: the dialog, the status effect's AC change, the doubled damage of a
 * temporary weapon copy, initiative through the mount's uuid, and the cards.
 */
const test = createSessionTest()

test('mount up, charge with a lance, and roll to stay mounted when the horse is hurt', async ({ page }) => {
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
    const isMounted = actor => actor.effects.some(e => e.statuses.has('mounted'))
    const newMessage = async (action, find) => {
      const before = game.messages.size
      await action()
      return waitFor(() => game.messages.contents.slice(before).find(find))
    }

    if (!game.canvas?.ready || !game.canvas?.scene) {
      const probe = await Scene.create({ name: 'DCC Mounted Probe', width: 4000, height: 3000, grid: { type: 1, size: 100, distance: 5, units: 'ft' } })
      await probe.view()
      await waitFor(() => game.canvas.ready && !game.canvas.loading && game.canvas.scene?.id === probe.id)
    }
    const scene = game.canvas.scene
    const previousPrompt = game.settings.get('dcc', 'mountSpookPrompt')
    await game.settings.set('dcc', 'mountSpookPrompt', true)
    const knight = await Actor.create({
      name: 'DCC Mounted Knight',
      type: 'Player',
      items: [{ name: 'Lance', type: 'weapon', system: { damageWeapon: '1d12', melee: true, equipped: true } }]
    })
    const horse = await Actor.create({
      name: 'DCC Warhorse',
      type: 'NPC',
      system: { attributes: { init: { value: '-3' }, hp: { value: 20, max: 20 }, speed: { value: "60'" } } }
    })
    const tokens = await scene.createEmbeddedDocuments('Token', [
      await knight.getTokenDocument({ x: 500, y: 500, actorLink: true }),
      await horse.getTokenDocument({ x: 500, y: 500 })
    ])
    try {
      const mountActor = tokens[1].actor
      await waitFor(() => tokens[1].object)
      const acBefore = knight.system.attributes.ac.value

      await knight.sheet.render(true)
      const link = await waitFor(() => knight.sheet.element?.querySelector('[data-action="toggleMounted"]'))
      link.click()
      const form = await waitFor(() => document.querySelector('.dcc-mount-dialog form'))
      form.elements.mount.value = mountActor.uuid
      form.elements.mount.dispatchEvent(new Event('change', { bubbles: true }))
      const warhorseGuessed = form.elements.warhorse.checked
      form.querySelector('button[data-action="ok"]').click()
      await waitFor(() => knight.effects.some(e => e.flags.dcc?.mount?.uuid))
      const acMounted = knight.system.attributes.ac.value
      const initiative = (await knight.getInitiativeRoll()).formula

      await knight.toggleStatusEffect('charging', { active: true })
      let damage
      Hooks.once('dcc.rollWeaponAttack', (rolls, data) => { damage = data.system.damageRollFormula })
      const attack = await newMessage(
        () => knight.rollWeaponAttack(knight.items.contents[0].id),
        m => m.getFlag('dcc', 'isToHit'))
      const attackHtml = await attack.renderHTML()

      const spooked = await newMessage(
        () => mountActor.update({ 'system.attributes.hp.value': 9 }),
        m => m.getFlag('dcc', 'mountSpooked'))
      const spookedHtml = await spooked.renderHTML()
      const check = await newMessage(
        () => spookedHtml.querySelector('[data-action="rollStayMounted"]').click(),
        m => m.getFlag('dcc', 'RollType') === 'StayMounted')
      const verdict = check.getFlag('dcc', 'libResult')

      knight.sheet.element.querySelector('[data-action="toggleMounted"]').click()
      const dismounted = !!await waitFor(() => !isMounted(knight))

      return {
        warhorseGuessed,
        acChange: acMounted - acBefore,
        initiative,
        damage,
        notes: [...attackHtml.querySelectorAll('.dcc-effect-roll-note')].map(el => el.textContent).join(' '),
        checkAgrees: verdict.roll === check.rolls[0].total && verdict.stayedMounted === (check.rolls[0].total >= 10),
        die: verdict.dieUsed,
        dismounted
      }
    } finally {
      await knight.sheet.close()
      await scene.deleteEmbeddedDocuments('Token', tokens.map(t => t.id))
      await knight.delete()
      await horse.delete()
      await game.settings.set('dcc', 'mountSpookPrompt', previousPrompt)
    }
  })

  expect(result).toMatchObject({ warhorseGuessed: true, acChange: 1, checkAgrees: true, die: '1d10', dismounted: true })
  expect(result.initiative).toMatch(/-\s*3/)
  expect(result.damage).toContain('(1d12)*2')
  expect(result.notes).toContain("30'")
  expect(result.notes).toContain('doubled')
})
