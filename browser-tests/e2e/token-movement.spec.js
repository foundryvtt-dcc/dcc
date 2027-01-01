/* eslint-disable no-undef -- Browser globals used in page.evaluate */
const { expect, createSessionTest } = require('./fixtures')

/**
 * Movement speeds on tokens (module/token-movement.mjs, #1056). Unit tests
 * cover the color rules; this covers what needs live Foundry: old speed text
 * sorted on load and shown on the sheet, the movement actions core offers,
 * and the colors core's ruler asks for along a real path in combat.
 */
const test = createSessionTest()

test('sorts speed text, limits flying, and colors the ruler in combat', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const waitFor = async check => {
      const deadline = Date.now() + 15000
      while (Date.now() < deadline) {
        const value = check()
        if (value) return value
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return null
    }
    const scene = await Scene.create({ name: 'DCC Movement Probe', width: 4000, height: 3000, grid: { type: 1, size: 100, distance: 5, units: 'ft' } })
    const created = [scene]
    try {
      await waitFor(() => !game.canvas.loading)
      await scene.view()
      await waitFor(() => game.canvas.ready && !game.canvas.loading && game.canvas.scene?.id === scene.id)
      const makeActor = async (name, value) => {
        const actor = await Actor.create({ name, type: 'NPC', system: { attributes: { speed: { value } } } })
        created.unshift(actor)
        return actor
      }
      const walker = await makeActor('DCC Movement Walker', "20'")
      const both = await makeActor('DCC Movement Both', "20', 40' flying")
      const flyer = await makeActor('DCC Movement Flyer', "fly 30' (can hover)")
      const [token] = await scene.createEmbeddedDocuments('Token', [await both.getTokenDocument({ x: 500, y: 500, actorLink: true })])
      const canFly = actor => CONFIG.Token.movement.actions.fly.canSelect(actor.prototypeToken)

      await both.sheet.render(true)
      const flyInput = await waitFor(() => both.sheet.element?.querySelector('[name="system.attributes.speed.fly"]'))
      const sheet = { fly: flyInput?.value, swim: !!both.sheet.element.querySelector('[name="system.attributes.speed.swim"]') }
      await both.sheet.close()

      const combat = await Combat.create({ scene: scene.id })
      created.unshift(combat)
      await combat.createEmbeddedDocuments('Combatant', [{ tokenId: token.id, sceneId: scene.id, actorId: both.id }])
      await combat.activate()
      await combat.startCombat()

      const placeable = await waitFor(() => token.object)
      const ruler = placeable.ruler
      const colors = new Map()
      const original = ruler._getSegmentStyle
      ruler._getSegmentStyle = function (waypoint) {
        const style = original.call(this, waypoint)
        colors.set(waypoint.measurement.cost, style.color)
        return style
      }
      placeable.control()
      await token.move([{ x: 900, y: 500, action: 'walk' }, { x: 1300, y: 500, action: 'fly' }, { x: 2100, y: 500, action: 'fly' }])
      await waitFor(() => colors.has(80))

      return {
        speed: both.toObject().system.attributes.speed,
        flyerSpeed: flyer.toObject().system.attributes.speed,
        canFly: [walker, both, flyer].map(canFly),
        flyerAction: (await flyer.getTokenDocument()).movementAction,
        sheet,
        rulerColors: Object.fromEntries(colors)
      }
    } finally {
      for (const document of created) await document.delete()
    }
  })

  expect(result.speed).toMatchObject({ value: "20'", fly: "40'" })
  expect(result.flyerSpeed).toMatchObject({ value: "0'", fly: "30'", special: 'fly: can hover' })
  expect(result.canFly).toEqual([false, true, true])
  expect(result.flyerAction).toBe('fly')
  expect(result.sheet).toEqual({ fly: "40'", swim: false })
  // 20' walked is a full move; 20' flown adds half of one, 60' one and a half
  expect(result.rulerColors).toMatchObject({ 20: 0x33BB44, 40: 0xE8B923, 80: 0xDD3333 })
})
