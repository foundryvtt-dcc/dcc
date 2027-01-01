/* global CONFIG, canvas, foundry, game */

/**
 * Movement speeds on tokens (issue #1056): which movement actions a token
 * offers, and how far the drag ruler says it can go this round.
 *
 * Tier (docs/dev/RULES_AUTOMATION.md): Note. The ruler only colors the path
 * and never stops a move. It stays uncolored whenever the speed is unknown:
 * out of combat, on a scene not measured in feet, or for a movement mode the
 * creature has no speed for (the book gives no number for, say, a climb
 * without a climb speed).
 */

import DCCActor from './actor.js'
import { mover } from './mounted.mjs'
import { EXTRA_MOVEMENT_MODES, hasSpeed, speedForAction } from './movement-speeds.mjs'
import { parseActionDice } from './vendor/dcc-core-lib/index.js'

/** Modes nobody can use without a speed. Anyone can try to climb or swim. */
const SPEED_ONLY_ACTIONS = ['fly', 'burrow']

export const MOVEMENT_COLORS = {
  normal: 0x33BB44,
  actions: 0xE8B923,
  tooFar: 0xDD3333
}

/** The number of action dice, each of which can be traded for another move. */
function actionCount (actor) {
  const authoring = DCCActor.selectActionDiceAuthoring({
    config: actor.system.config?.actionDice,
    value: actor.system.attributes.actionDice?.value
  })
  return parseActionDice(authoring).length
}

/**
 * The part of a round's normal movement used up to this waypoint: 1 is a full
 * move, 2 a move and an action. Each leg counts against the speed of its own
 * movement mode.
 * @param {object} speed - `system.attributes.speed`
 * @param {object} waypoint - a TokenRulerWaypoint
 * @returns {number|null} null when a leg's mode has no known speed
 */
export function movesUsed (speed, waypoint) {
  let used = 0
  for (let point = waypoint; point?.previous; point = point.previous) {
    const cost = point.measurement.cost - point.previous.measurement.cost
    if (cost === 0) continue
    const feet = speedForAction(speed, point.action)
    if (!feet) return null
    used += cost / feet
  }
  return used
}

/**
 * The ruler color at a waypoint, or null to leave Foundry's color.
 * @param {Token} token
 * @param {object} waypoint - a TokenRulerWaypoint
 * @returns {number|null}
 */
export function movementColor (token, waypoint) {
  if (waypoint.unreachable || !game.settings.get('dcc', 'movementRuler')) return null
  if (!token.document.combatant?.combat?.started) return null
  if (!/^(?:ft\.?|feet|foot|['’′])$/i.test(canvas.grid.units?.trim() ?? '')) return null
  // A player shouldn't learn a monster's speed from the color of its path
  if (!token.actor?.testUserPermission(game.user, 'OBSERVER')) return null
  const actor = mover(token.actor)
  const used = actor && movesUsed(actor.system.attributes.speed, waypoint)
  if (used === null) return null
  // Tolerate rounding from adding up fractions
  const within = moves => used <= moves + 1e-6
  if (within(1)) return MOVEMENT_COLORS.normal
  return within(1 + actionCount(actor)) ? MOVEMENT_COLORS.actions : MOVEMENT_COLORS.tooFar
}

/** Offer flying and burrowing only to creatures with that speed. */
function limitMovementActions () {
  for (const action of SPEED_ONLY_ACTIONS) {
    const config = CONFIG.Token.movement?.actions?.[action]
    if (!config) continue
    const original = config.canSelect ?? true
    config.canSelect = token => {
      const speed = token.actor?.system?.attributes?.speed
      if (speed && !hasSpeed(speed[action])) return false
      return typeof original === 'function' ? original(token) : original
    }
  }
}

/** Runs at `init` (module/init-hook.mjs), before core normalizes the actions. */
export function registerTokenMovement () {
  limitMovementActions()

  CONFIG.Token.documentClass = class DCCTokenDocument extends CONFIG.Token.documentClass {
    /** A creature that can't walk moves by its first other mode. @override */
    _inferMovementAction () {
      const speed = this.actor?.system?.attributes?.speed
      if (speed && !hasSpeed(speed.value)) {
        const mode = EXTRA_MOVEMENT_MODES.find(mode => hasSpeed(speed[mode]))
        if (mode) return mode
      }
      return super._inferMovementAction()
    }
  }

  CONFIG.Token.rulerClass = class DCCTokenRuler extends foundry.canvas.placeables.tokens.TokenRuler {
    /** @override */
    _getSegmentStyle (waypoint) {
      return this.#colored(super._getSegmentStyle(waypoint), waypoint)
    }

    /** @override */
    _getGridHighlightStyle (waypoint, offset) {
      return this.#colored(super._getGridHighlightStyle(waypoint, offset), waypoint)
    }

    #colored (style, waypoint) {
      const color = movementColor(this.token, waypoint)
      return color === null ? style : { ...style, color }
    }
  }
}
