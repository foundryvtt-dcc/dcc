/* global CONFIG */

import { describe, expect, it } from 'vitest'
import '../__mocks__/foundry.js'
import DiceChain from '../dice-chain.js'

describe('DiceChain', () => {
  describe('bumpDie', () => {
    it('moves dice up the chain with positive modifier', () => {
      expect(DiceChain.bumpDie('1d20', 1)).toBe('1d24')
      expect(DiceChain.bumpDie('1d20', 2)).toBe('1d30')
      expect(DiceChain.bumpDie('1d8', 1)).toBe('1d10')
      expect(DiceChain.bumpDie('1d4', 1)).toBe('1d5')
    })

    it('moves dice down the chain with negative modifier', () => {
      expect(DiceChain.bumpDie('1d20', -1)).toBe('1d16')
      expect(DiceChain.bumpDie('1d20', -2)).toBe('1d14')
      expect(DiceChain.bumpDie('1d8', -1)).toBe('1d7')
      expect(DiceChain.bumpDie('1d6', -1)).toBe('1d5')
    })

    it('handles edges of the dice chain', () => {
      // At top of chain, can not go higher
      expect(DiceChain.bumpDie('1d30', 1)).toBe('1d30')
      // At bottom of chain, can not go lower
      expect(DiceChain.bumpDie('1d3', -1)).toBe('1d3')
    })

    it('handles expressions with modifiers', () => {
      expect(DiceChain.bumpDie('1d20+5', 1)).toBe('1d24+5')
      expect(DiceChain.bumpDie('1d16-2', -1)).toBe('1d14-2')
    })

    it('preserves the number of dice', () => {
      expect(DiceChain.bumpDie('2d6', 1)).toBe('2d7')
      expect(DiceChain.bumpDie('3d8', -1)).toBe('3d7')
    })

    it('returns original expression for invalid input', () => {
      expect(DiceChain.bumpDie('invalid', 1)).toBe('invalid')
      expect(DiceChain.bumpDie('5', 1)).toBe('5')
    })

    it('handles zero modifier', () => {
      expect(DiceChain.bumpDie('1d20', 0)).toBe('1d20')
    })

    // The lib reads an expression from its first character and wants a number
    // of steps; system callers pass a signed die and steps typed into a form (#987)
    it('bumps a die that sits behind a sign, keeping the sign', () => {
      expect(DiceChain.bumpDie('+1d6', 1)).toBe('+1d7')
    })

    it('accepts the step count as a string', () => {
      expect(DiceChain.bumpDie('1d20', '-1')).toBe('1d16')
    })

    it('leaves a die that is not on the chain, or has no count, as written', () => {
      expect(DiceChain.bumpDie('1d9', 1)).toBe('1d9')
      expect(DiceChain.bumpDie('d8', 1)).toBe('d8')
    })

    it('follows CONFIG.DCC.DICE_CHAIN', () => {
      const chain = CONFIG.DCC.DICE_CHAIN
      CONFIG.DCC.DICE_CHAIN = [...chain, 100]
      try {
        expect(DiceChain.bumpDie('1d30', 1)).toBe('1d100')
      } finally {
        CONFIG.DCC.DICE_CHAIN = chain
      }
    })
  })

  describe('getPrimaryDie', () => {
    it('reads the first die, with or without a count', () => {
      expect(DiceChain.getPrimaryDie('1d14+2')).toBe('d14')
      expect(DiceChain.getPrimaryDie('d8')).toBe('d8')
    })

    // A deed die is stored signed ('+1d3'); Foundry's parser, which this read
    // used to go through, dropped the sign and accepted 'D'
    it('reads a signed or upper-case die', () => {
      expect(DiceChain.getPrimaryDie('+1d3')).toBe('d3')
      expect(DiceChain.rankDiceExpression('1D8')).toBe(5)
    })

    it('defaults to d20 when the expression has no die', () => {
      expect(DiceChain.getPrimaryDie('5')).toBe('d20')
    })
  })

  describe('rankDiceExpression', () => {
    it('ranks a die by its place on the chain', () => {
      expect(DiceChain.rankDiceExpression('1d4')).toBe(1)
      expect(DiceChain.rankDiceExpression('d8')).toBe(5)
    })

    // The lib ranks an unreadable expression as a d20 and an off-chain die as
    // -1; the armor fumble-die pick needs both to lose to any real die.
    it('ranks an empty expression or an off-chain die 0', () => {
      expect(DiceChain.rankDiceExpression('')).toBe(0)
      expect(DiceChain.rankDiceExpression('1d9')).toBe(0)
      expect(DiceChain.rankDiceExpression('2+1d6')).toBe(0)
    })
  })

  describe('countDice and bumpDieCount', () => {
    it('counts the dice in the first die term', () => {
      expect(DiceChain.countDice('2d20+5')).toBe(2)
      expect(DiceChain.countDice('5')).toBe(0)
    })

    it('adds and removes dice within the limits', () => {
      expect(DiceChain.bumpDieCount('1d20', 1)).toBe('2d20')
      expect(DiceChain.bumpDieCount('2d20', 2, 3)).toBe('3d20')
      expect(DiceChain.bumpDieCount('1d20', -1)).toBe('1d20')
      expect(DiceChain.bumpDieCount('1d20', 'x')).toBe('1d20')
    })
  })

  describe('calculateCritAdjustment', () => {
    it('calculates adjustment for die size increases', () => {
      expect(DiceChain.calculateCritAdjustment('1d20', '1d24')).toBe(4)
      expect(DiceChain.calculateCritAdjustment('1d20', '1d16')).toBe(-4)
      expect(DiceChain.calculateCritAdjustment('1d20', '1d20')).toBe(0)
    })

    it('handles complex formulas', () => {
      expect(DiceChain.calculateCritAdjustment('1d20+5', '1d24+5')).toBe(4)
      expect(DiceChain.calculateCritAdjustment('2d16+3', '2d20+3')).toBe(4)
    })

    it('returns 0 for invalid formulas', () => {
      expect(DiceChain.calculateCritAdjustment('invalid', '1d20')).toBe(0)
      expect(DiceChain.calculateCritAdjustment('1d20', 'invalid')).toBe(0)
    })
  })

  describe('calculateProportionalCritRange', () => {
    it('calculates proportional crit range for normal 20 crit', () => {
      // Normal d20: crit on 20 (1 number)
      // On d24: should crit on 24 (1 number)
      expect(DiceChain.calculateProportionalCritRange(20, 20, 24)).toBe(24)

      // On d16: should crit on 16 (1 number)
      expect(DiceChain.calculateProportionalCritRange(20, 20, 16)).toBe(16)
    })

    it('calculates proportional crit range for warrior 18-20 crit', () => {
      // Warrior d20: crit on 18-20 (3 numbers)
      // On d24: should crit on 22-24 (3 numbers)
      expect(DiceChain.calculateProportionalCritRange(18, 20, 24)).toBe(22)

      // On d16: should crit on 14-16 (3 numbers)
      expect(DiceChain.calculateProportionalCritRange(18, 20, 16)).toBe(14)
    })

    it('calculates proportional crit range for extended crit ranges', () => {
      // Hypothetical 16-20 crit range (5 numbers)
      // On d24: should crit on 20-24 (5 numbers)
      expect(DiceChain.calculateProportionalCritRange(16, 20, 24)).toBe(20)

      // On d30: should crit on 26-30 (5 numbers)
      expect(DiceChain.calculateProportionalCritRange(16, 20, 30)).toBe(26)
    })

    it('handles edge cases correctly', () => {
      // Crit on everything (crit range 1 = crit on 1-20, 20 numbers)
      // On d24: should crit on 1-24 (24 numbers), but constrained to 5-24 (20 numbers)
      expect(DiceChain.calculateProportionalCritRange(1, 20, 24)).toBe(5)

      // Only crit on max (same as normal)
      expect(DiceChain.calculateProportionalCritRange(20, 20, 20)).toBe(20)
    })
  })
})
