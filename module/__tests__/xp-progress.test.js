import { describe, test, expect, vi } from 'vitest'
import '../__mocks__/foundry.js'
import { awardXP, xpProgress } from '../actor/xp-progress.mjs'
import { getXPForNextLevel } from '../vendor/dcc-core-lib/index.js'

describe('xpProgress (#970)', () => {
  test('reports the lib threshold and flips ready once XP reaches it', () => {
    const next = getXPForNextLevel('warrior', 1)
    expect(xpProgress({ classId: 'warrior', level: 1, xp: next - 1 })).toEqual({ next, ready: false })
    expect(xpProgress({ classId: 'warrior', level: 1, xp: next })).toEqual({ next, ready: true })
  })

  test('a classless 0-level character still gets a threshold; max level gets none', () => {
    expect(xpProgress({ classId: null, level: 0, xp: 0 }).next).toBe(getXPForNextLevel('', 0))
    expect(xpProgress({ classId: 'warrior', level: 10, xp: 99999 })).toEqual({ next: null, ready: false })
  })
})

describe('awardXP (#970)', () => {
  test('adds the award to player characters only, never below zero', async () => {
    const actor = (type, xp) => ({ type, system: { details: { xp: { value: xp } } }, update: vi.fn() })
    const pc = actor('Player', 5)
    const npc = actor('NPC', 0)
    // Listed twice, awarded once
    expect(await awardXP([pc, npc, undefined, pc], 3)).toEqual([pc])
    expect(pc.update).toHaveBeenCalledTimes(1)
    expect(pc.update).toHaveBeenCalledWith({ 'system.details.xp.value': 8 })
    expect(npc.update).not.toHaveBeenCalled()
    await awardXP([pc], -20)
    expect(pc.update).toHaveBeenLastCalledWith({ 'system.details.xp.value': 0 })
  })
})
