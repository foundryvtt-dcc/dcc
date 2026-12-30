import { CHARGING_STATUS } from './charge.mjs'
import { MOUNTED_STATUS } from './mounted.mjs'
import { getChargeModifiers, getMountedCombatBonuses } from './vendor/dcc-core-lib/index.js'

export const defineStatusIcons = function () {
  window.CONFIG.statusEffects = window.CONFIG.statusEffects.concat([
    {
      id: 'armor-seized',
      name: 'DCC.StatusArmorSeized',
      img: 'systems/dcc/styles/images/game-icons-net/kevlar-vest.svg'
    },
    {
      id: 'battle-rage',
      name: 'DCC.StatusBattleRage',
      img: 'systems/dcc/styles/images/game-icons-net/enrage.svg'
    },
    {
      // Charge (#973): the attack bonus is added per roll, see charge.mjs
      id: CHARGING_STATUS,
      name: 'DCC.StatusCharging',
      img: 'systems/dcc/styles/images/game-icons-net/sprint.svg',
      system: { changes: [{ key: 'system.attributes.ac.otherMod', type: 'add', value: String(getChargeModifiers(0).acPenalty) }] }
    },
    {
      id: 'disarmed',
      name: 'DCC.StatusDisarmed',
      img: 'systems/dcc/styles/images/game-icons-net/drop-weapon.svg'
    },
    {
      id: 'dying',
      name: 'DCC.StatusDying',
      img: 'icons/svg/blood.svg'
    },
    {
      id: 'grip-disrupted',
      name: 'DCC.StatusGripDisrupted',
      img: 'systems/dcc/styles/images/game-icons-net/catch.svg'
    },
    {
      id: 'groggy',
      name: 'DCC.StatusGroggy',
      img: 'icons/svg/daze.svg'
    },
    {
      id: 'kneecapped',
      name: 'DCC.StatusKneecapped',
      img: 'systems/dcc/styles/images/game-icons-net/knee-cap.svg'
    },
    {
      // Mounted combat (#973): the other rules are applied per roll, see mounted.mjs
      id: MOUNTED_STATUS,
      name: 'DCC.StatusMounted',
      img: 'systems/dcc/styles/images/game-icons-net/cavalry.svg',
      system: { changes: [{ key: 'system.attributes.ac.otherMod', type: 'add', value: String(getMountedCombatBonuses().acBonus) }] }
    },
    {
      id: 'off-balance',
      name: 'DCC.StatusOffBalance',
      img: 'systems/dcc/styles/images/game-icons-net/knockout.svg'
    },
    {
      id: 'stumbling',
      name: 'DCC.StatusStumbling',
      img: 'systems/dcc/styles/images/game-icons-net/knockout.svg'
    },
    {
      id: 'turtled',
      name: 'DCC.StatusTurtled',
      img: 'systems/dcc/styles/images/game-icons-net/turtle-shell.svg'
    },
    {
      id: 'weapon-tangled-armor',
      name: 'DCC.StatusWeaponTangledArmor',
      img: 'systems/dcc/styles/images/game-icons-net/kevlar-vest.svg'
    },
    {
      id: 'weapon-damaged',
      name: 'DCC.StatusWeaponDamaged',
      img: 'systems/dcc/styles/images/game-icons-net/broken-arrow.svg'
    }
  ])
}
