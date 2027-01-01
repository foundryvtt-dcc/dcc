import { describe, expect, test } from 'vitest'
import { migrateSpeed, speedForAction, splitSpeedText } from '../movement-speeds.mjs'

describe('splitSpeedText', () => {
  // Texts found in the published modules and stat blocks
  test.each([
    ["20', 25' flying", { value: "20'", fly: "25'" }],
    ['5’, fly 40’', { value: '5’', fly: '40’' }],
    ["25' or climb 25' or burrow 10'", { value: "25'", climb: "25'", burrow: "10'" }],
    ['35’ or leap 20’', { value: '35’', special: 'leap 20’' }],
    ["fly 30' (can hover)", { value: "0'", fly: "30'", special: 'fly: can hover' }],
    ["30', fly 60' (hover, or glide), teleport 20'", { value: "30'", fly: "60'", special: "teleport 20', fly: hover, or glide" }]
  ])('sorts %s', (text, expected) => {
    expect(splitSpeedText(text)).toEqual(expected)
  })

  test.each(["30'", '30', "10'-50'", '25/50/100', 'N/A', 'none', '', undefined, "20' normal, fly 40'"])('leaves %s alone', text => {
    expect(splitSpeedText(text)).toBeNull()
  })
})

describe('migrateSpeed', () => {
  test('recovers the `other` text the importer wrote', () => {
    const speed = { value: '30', other: "flight 50'" }
    migrateSpeed(speed)
    expect(speed).toEqual({ value: '30', fly: "50'" })
  })

  test('keeps unreadable `other` text as a note', () => {
    const speed = { value: '30', special: 'slow', other: 'hop 10’' }
    migrateSpeed(speed)
    expect(speed).toEqual({ value: '30', special: 'slow, hop 10’' })
  })

  test('never overwrites a speed that is already set', () => {
    const speed = { value: "30', fly 60', swim 20'", base: "30', fly 60'", fly: '40', swim: '20' }
    migrateSpeed(speed)
    expect(speed).toEqual({ value: "30'", base: "30'", fly: '40', swim: '20', special: "fly 60'" })
  })

  test('adds nothing to a partial update', () => {
    const speed = { otherMod: 5 }
    migrateSpeed(speed)
    expect(speed).toEqual({ otherMod: 5 })
  })
})

test('speedForAction reads single distances only', () => {
  const speed = { value: 25, fly: "60'", swim: '25/50', climb: '' }
  expect(['walk', 'fly', 'swim', 'climb', 'crawl'].map(action => speedForAction(speed, action))).toEqual([25, 60, null, null, null])
})
