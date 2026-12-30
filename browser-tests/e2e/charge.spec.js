/* eslint-disable no-undef -- Browser globals used in page.evaluate */
const { expect, createSessionTest } = require('./fixtures')

/**
 * Charge (module/charge.mjs, #973) from the sheet link to the chat card and
 * back. Unit tests cover the rule; this covers what needs live Foundry: the
 * status effect's AC change, the sheet action, the attack card's note and the
 * combat tracker ending the charge.
 */
const test = createSessionTest()

test('the sheet Charge link lowers AC and adds +2 until the next turn', async ({ page }) => {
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
    const isCharging = actor => actor.effects.some(e => e.statuses.has('charging'))

    const knight = await Actor.create({
      name: 'DCC Charge Knight',
      type: 'Player',
      items: [{ name: 'Mace', type: 'weapon', system: { damageWeapon: '1d6', melee: true, equipped: true } }]
    })
    const other = await Actor.create({ name: 'DCC Charge Bystander', type: 'NPC' })
    const combat = await Combat.create({})
    try {
      await combat.createEmbeddedDocuments('Combatant', [
        { actorId: knight.id, initiative: 20 },
        { actorId: other.id, initiative: 10 }
      ])
      await combat.activate()
      await combat.startCombat()
      const acBefore = knight.system.attributes.ac.value

      await knight.sheet.render(true)
      const link = await waitFor(() => knight.sheet.element?.querySelector('[data-action="toggleCharge"]'))
      link.click()
      await waitFor(() => isCharging(knight))
      const linkActive = !!await waitFor(() => knight.sheet.element.querySelector('[data-action="toggleCharge"].active'))
      const acCharging = knight.system.attributes.ac.value

      const before = game.messages.size
      await knight.rollWeaponAttack(knight.items.contents[0].id)
      const message = await waitFor(() => game.messages.contents.slice(before).find(m => m.getFlag('dcc', 'isToHit')))
      const lib = message.getFlag('dcc', 'libResult')
      const rendered = await message.renderHTML()

      await combat.nextTurn()
      const chargingOnOthersTurn = isCharging(knight)
      await combat.nextTurn()
      const ended = !!await waitFor(() => !isCharging(knight))

      return {
        linkActive,
        acChange: acCharging - acBefore,
        chargeBonus: lib.bonuses.find(b => b.id === 'maneuver:charge')?.effect.value,
        totalsAgree: message.rolls[0].total === lib.total,
        note: rendered.querySelector('.dcc-effect-roll-note')?.textContent,
        chargingOnOthersTurn,
        ended,
        acAfter: knight.system.attributes.ac.value - acBefore
      }
    } finally {
      await knight.sheet.close()
      await combat.delete()
      await knight.delete()
      await other.delete()
    }
  })

  expect(result).toMatchObject({
    linkActive: true,
    acChange: -2,
    chargeBonus: 2,
    totalsAgree: true,
    chargingOnOthersTurn: true,
    ended: true,
    acAfter: 0
  })
  expect(result.note).toContain("15'")
})
