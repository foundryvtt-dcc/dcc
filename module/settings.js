/* global CONFIG, canvas, game, Hooks */

import { DCCEnhancedCombatSettings, DCCTableSettings, DCCActionDiceSettings } from './settings-menus.mjs'
import { DCCPdfTemplateSettings } from './actor-sheet/pdf/template-settings.mjs'
import { PDF_TEMPLATE_FOLDER_SETTING, PDF_TEMPLATE_INDEX_SETTING, scanPdfTemplates } from './actor-sheet/pdf/template-folder.mjs'

export const pubConstants = {
  name: 'dcc',
  dccLogoPath: 'systems/dcc/styles/images/dcc-rpg-logo-red.webp',
  langRoot: 'DCC',
  templates: 'systems/dcc/templates/',
  title: 'DCC'
}

/**
 * Settings that must exist before the `ready` hook. Called from the `init`
 * hook (module/init-hook.mjs) because their values are read before `ready`:
 *
 * - `enableFleetingLuck` gates the Fleeting Luck tool in the DCC sidebar
 *   tab, which first renders during `Game#initializeUI`, before `ready`.
 * - `enableDeathClock` gates the Death Clock tool in the same tab (and the
 *   death-clock automation itself).
 * - The multiple-action-dice settings gate `DCCActor#prepareDerivedData`,
 *   which runs for existing world actors during `setup` — registering them
 *   at `ready` meant the action-dice list was never derived on world load
 *   and sheet chips/pips only appeared after an actor update re-prepared
 *   the actor.
 * - `ownedTokenVision` is read by `DCCToken#_isVisionSource` during the
 *   first canvas draw, which `Game#setupGame` kicks off *before* firing
 *   `ready` — a `ready`-registered setting could still be unregistered
 *   when the initial vision sources are computed.
 * - `movementRuler` only sits here to list beside `ownedTokenVision`.
 * - The chat-card settings (`emoteRolls`, the enhanced attack card group,
 *   `automateDamageFumblesCrits`, `layOnHandsHealButton`,
 *   `turnUnholyRolls`, `spellFumbleRolls`) decide how a `renderChatMessageHTML` handler draws a
 *   card. The chat log starts rendering existing messages during
 *   `Game#initializeUI`, so cards drawn before `ready` ignored them.
 *
 * Registration order is display order in the settings window, so the visible
 * settings here list above the ones registered at `ready`.
 */
export const registerEarlySystemSettings = function () {
  game.settings.register('dcc', 'enableFleetingLuck', {
    name: 'DCC.SettingEnableFleetingLuck',
    hint: 'DCC.SettingEnableFleetingLuckHint',
    requiresReload: true,
    scope: 'world',
    type: Boolean,
    default: false,
    config: true
  })

  game.settings.register('dcc', 'automateFleetingLuck', {
    name: 'DCC.SettingAutomateFleetingLuck',
    hint: 'DCC.SettingAutomateFleetingLuckHint',
    requiresReload: true,
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  // Who a natural 20 / critical hit awards Fleeting Luck to (#1142). Read when
  // the luck is awarded, so no reload; registered here to sit beside the
  // other Fleeting Luck settings.
  game.settings.register('dcc', 'fleetingLuckCritAward', {
    name: 'DCC.SettingFleetingLuckCritAward',
    hint: 'DCC.SettingFleetingLuckCritAwardHint',
    scope: 'world',
    type: String,
    choices: {
      roller: 'DCC.SettingFleetingLuckCritAwardRoller',
      all: 'DCC.SettingFleetingLuckCritAwardAll'
    },
    default: 'roller',
    config: true
  })

  /**
   * Death Clock (issue #843): auto-start the DCC death & dying countdown
   * when a Player drops to 0 HP — (level) rounds to be healed, dead status
   * on expiry, 0-level PCs dead immediately. Off by default. Registered
   * early because the DCC sidebar tab reads it when the Death Clock tool
   * gates itself during `Game#initializeUI`, before `ready`; reload
   * required so the sidebar tool list stays in sync with the setting.
   */
  game.settings.register('dcc', 'enableDeathClock', {
    name: 'DCC.SettingEnableDeathClock',
    hint: 'DCC.SettingEnableDeathClockHint',
    requiresReload: true,
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Multiple action dice — the master switch for the per-round action-die
   * budget feature (sheet chips, combat-tracker pips, auto-spend). Default
   * OFF: when off the system runs today's single-action-die code paths
   * verbatim. See docs/dev/MULTIPLE_ACTION_DICE_DESIGN.md.
   */
  game.settings.register('dcc', 'multipleActionDice', {
    name: 'DCC.SettingMultipleActionDice',
    hint: 'DCC.SettingMultipleActionDiceHint',
    requiresReload: true,
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Multiple action dice — sub-options. These only have effect when the master
   * `multipleActionDice` setting above is on; each gate ANDs the master with its
   * own switch (see module/action-dice-tracker.mjs). Phase 2 of the feature.
   */
  game.settings.register('dcc', 'trackActionDiceInCombat', {
    name: 'DCC.SettingTrackActionDiceInCombat',
    hint: 'DCC.SettingTrackActionDiceInCombatHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  game.settings.register('dcc', 'autoResetActionDice', {
    name: 'DCC.SettingAutoResetActionDice',
    hint: 'DCC.SettingAutoResetActionDiceHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  game.settings.register('dcc', 'hideSingleActionDiePips', {
    name: 'DCC.SettingHideSingleActionDiePips',
    hint: 'DCC.SettingHideSingleActionDiePipsHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Vision from all owned tokens (issue #872): while on, every token a
   * player owns keeps providing vision even while a single token is
   * controlled, so a party of funnel characters that splits up stays
   * visible and selectable. Read by `DCCToken#_isVisionSource`
   * (module/token-vision.mjs). No reload needed — the onChange refresh
   * re-initializes vision sources on every client.
   */
  game.settings.register('dcc', 'ownedTokenVision', {
    name: 'DCC.SettingOwnedTokenVision',
    hint: 'DCC.SettingOwnedTokenVisionHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true,
    onChange: () => {
      if (canvas?.ready) canvas.perception.update({ initializeVision: true })
    }
  })

  /**
   * Color the drag ruler by how far the token can move this round (#1056).
   * Read by `DCCTokenRuler` (module/token-movement.mjs) each time it draws.
   */
  game.settings.register('dcc', 'movementRuler', {
    name: 'DCC.SettingMovementRuler',
    hint: 'DCC.SettingMovementRulerHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  // Chat-card settings: the chat log can render existing messages before
  // `ready`, and those cards are not rendered again afterwards.

  /**
   * Convert roll cards in the chat to narrative emotes rather than data-style cards
   */
  game.settings.register('dcc', 'emoteRolls', {
    name: 'DCC.SettingEmoteRolls',
    hint: 'DCC.SettingEmoteRollsHint',
    scope: 'client',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Enhanced attack chat cards (DCC QoL integration): a redesigned attack card
   * with a hit/miss banner versus the selected target, the weapon image/name
   * (click to toggle its description), separate Roll Damage / Crit / Fumble
   * buttons, and a weapon-properties footer. Off by default; client-scoped like
   * `emoteRolls` (presentation is a per-player choice). Mutually exclusive with
   * the emote-roll rewrite for attacks — when this is on, the attack card's
   * emote path is skipped. Inert while the dcc-qol module is active.
   */
  game.settings.register('dcc', 'enhancedAttackCards', {
    name: 'DCC.SettingEnhancedAttackCards',
    hint: 'DCC.SettingEnhancedAttackCardsHint',
    scope: 'client',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Layout for the enhanced attack card: the full card (complete dice
   * breakdown, full-width buttons) or a compact card (inline die total,
   * condensed buttons). Only meaningful when `enhancedAttackCards` is on.
   */
  game.settings.register('dcc', 'attackCardFormat', {
    name: 'DCC.SettingAttackCardFormat',
    hint: 'DCC.SettingAttackCardFormatHint',
    scope: 'client',
    type: String,
    choices: { full: 'DCC.AttackCardFormatFull', compact: 'DCC.AttackCardFormatCompact' },
    default: 'full',
    config: false
  })

  /**
   * Show the hit/miss banner versus the selected target on the enhanced attack
   * card. Only meaningful when `enhancedAttackCards` is on.
   */
  game.settings.register('dcc', 'showHitMissOnCard', {
    name: 'DCC.SettingShowHitMissOnCard',
    hint: 'DCC.SettingShowHitMissOnCardHint',
    scope: 'client',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Automatically roll damage, fumbles, and crits for attacks.
   *
   * World-scoped: automation governs shared chat-card content (whether a card
   * carries a resolved damage/crit/fumble roll or a manual Roll button) and
   * whether players can roll their own damage, so it is a table-wide decision
   * the GM owns — not a per-client preference. A client scope let a player's
   * default (automatic) override a GM's manual choice and made enhanced cards
   * render inconsistently between viewers (issue #783).
   */
  game.settings.register('dcc', 'automateDamageFumblesCrits', {
    name: 'DCC.SettingAutomateDamageFumblesCrits',
    hint: 'DCC.SettingAutomateDamageFumblesCritsHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Offer a "Heal <target>" button on a Lay on Hands card when a token was
   * targeted (#966). Offer tier: nothing is healed until someone clicks.
   * Off: the card shows the table result only.
   */
  game.settings.register('dcc', 'layOnHandsHealButton', {
    name: 'DCC.SettingLayOnHandsHealButton',
    hint: 'DCC.SettingLayOnHandsHealButtonHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Offer to roll how many creatures a Turn Unholy result affects (#973).
   * Offer tier: nothing rolls until someone clicks. Off: the card shows the
   * table result only.
   */
  game.settings.register('dcc', 'turnUnholyRolls', {
    name: 'DCC.SettingTurnUnholyRolls',
    hint: 'DCC.SettingTurnUnholyRollsHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Offer the misfire, corruption and patron taint rolls on a wizard / elf
   * spell card after a natural 1 (#965). Offer tier: nothing rolls until
   * someone clicks. Off: the card shows the table result only.
   */
  game.settings.register('dcc', 'spellFumbleRolls', {
    name: 'DCC.SettingSpellFumbleRolls',
    hint: 'DCC.SettingSpellFumbleRollsHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })
}

export const registerSystemSettings = async function () {
  /**
   * Settings submenus. Menus always render above loose settings in the
   * configuration window, mirroring how core groups its own settings.
   * The settings they present are registered below with `config: false`
   * so they only appear inside their submenu.
   */
  game.settings.registerMenu('dcc', 'enhancedCombatMenu', {
    name: 'DCC.SettingsMenuEnhancedCombat',
    label: 'DCC.SettingsMenuEnhancedCombat',
    hint: 'DCC.SettingsMenuEnhancedCombatHint',
    icon: 'fa-solid fa-swords',
    type: DCCEnhancedCombatSettings,
    restricted: false
  })

  game.settings.registerMenu('dcc', 'tableSettingsMenu', {
    name: 'DCC.SettingsMenuTables',
    label: 'DCC.SettingsMenuTables',
    hint: 'DCC.SettingsMenuTablesHint',
    icon: 'fa-solid fa-table-list',
    type: DCCTableSettings,
    restricted: true
  })

  game.settings.registerMenu('dcc', 'actionDiceMenu', {
    name: 'DCC.SettingsMenuActionDice',
    label: 'DCC.SettingsMenuActionDice',
    hint: 'DCC.SettingsMenuActionDiceHint',
    icon: 'fa-solid fa-dice',
    type: DCCActionDiceSettings,
    restricted: true
  })

  game.settings.register('dcc', PDF_TEMPLATE_FOLDER_SETTING, {
    name: 'DCC.SettingPdfTemplateFolder',
    hint: 'DCC.SettingPdfTemplateFolderHint',
    scope: 'world',
    config: false,
    type: String,
    default: '',
    onChange: (value, _options, userId) => {
      // Every connected Judge receives this change; only the one who made it scans.
      if (!game.user?.isGM || (userId && userId !== game.user.id)) return
      scanPdfTemplates(value).catch(error => console.error('DCC PDF export: template folder scan failed:', error))
    }
  })

  game.settings.register('dcc', PDF_TEMPLATE_INDEX_SETTING, {
    name: 'DCC.SettingPdfTemplateIndex',
    scope: 'world',
    config: false,
    type: Object,
    default: { folder: '', templates: {}, font: null }
  })

  game.settings.registerMenu('dcc', 'pdfTemplateRescanMenu', {
    name: 'DCC.SettingPdfTemplateRescan',
    label: 'DCC.SettingPdfTemplateRescanLabel',
    hint: 'DCC.SettingPdfTemplateRescanHint',
    icon: 'fa-solid fa-file-pdf',
    type: DCCPdfTemplateSettings,
    restricted: true
  })

  /**
   * Track the last system version to which the world was migrated
   */
  game.settings.register('dcc', 'systemMigrationVersion', {
    name: 'System Migration Version',
    scope: 'world',
    config: false,
    type: Number,
    default: 0
  })

  /**
   * Active variant. Phase 6 session 5 added the variant-registry
   * extension surface (`game.dcc.registerVariant`); this setting
   * selects which registered variant is live. Choices are built
   * from `CONFIG.DCC.variants` at registration time (variants register
   * at `init`, settings register at `ready`, so the registry is fully
   * populated). Default `'dcc'` is always registered by
   * `module/built-in-variant.mjs`.
   */
  const variantChoices = {}
  for (const v of Object.values(CONFIG?.DCC?.variants || { dcc: { id: 'dcc', label: 'DCC.VariantDCC' } })) {
    variantChoices[v.id] = v.label
  }
  game.settings.register('dcc', 'activeVariant', {
    name: 'DCC.SettingActiveVariant',
    hint: 'DCC.SettingActiveVariantHint',
    scope: 'world',
    config: true,
    type: String,
    choices: variantChoices,
    default: 'dcc',
    requiresReload: true
  })

  /**
   * Automatic or Manual Table Configuration
   */
  game.settings.register('dcc', 'manualCompendiumConfiguration', {
    name: 'DCC.SettingManualCompendiumConfiguration',
    hint: 'DCC.SettingManualCompendiumConfigurationHint',
    scope: 'world',
    config: false,
    requiresReload: true,
    type: Boolean,
    default: false
  })

  /**
   * Gather a list of available compendium packs with RollTables
   */
  const tableCompendiumNames = { '': 'Automatic' }
  const tableCompendiums = []
  try {
    game.packs.forEach(function (pack) {
      if (pack.documentName === 'RollTable') {
        tableCompendiums.push(pack)
        tableCompendiumNames[pack.metadata.id] = pack.metadata.label
      }
    })
  } catch (e) { }

  /**
   * Gather a list of available RollTables from compendium packs
   */
  const rollTables = { '': 'Automatic' }
  try {
    for (const pack of tableCompendiums) {
      pack.index.forEach(function (value) {
        rollTables[`${pack.metadata.id}.${value.name}`] = pack.metadata.label + ': ' + value.name
      })
    }
  } catch (e) { }

  /**
   * Compendium to look in for crit tables
   */
  game.settings.register('dcc', 'critsCompendium', {
    name: 'DCC.SettingCriticalHitsCompendium',
    hint: 'DCC.SettingCriticalHitsCompendiumHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: tableCompendiumNames,
    onChange: value => {
      Hooks.callAll('dcc.registerCriticalHitsPack', value, true)
    }
  })

  /**
   * Compendium to look in for magic side effect tables
   */
  game.settings.register('dcc', 'spellSideEffectsCompendium', {
    name: 'DCC.SettingSpellSideEffectsCompendium',
    hint: 'DCC.SettingSpellSideEffectsCompendiumHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: tableCompendiumNames,
    onChange: value => {
      Hooks.callAll('dcc.registerSpellSideEffectsPack', value, true)
    }
  })

  /**
   * Table to use for fumbles
   */
  game.settings.register('dcc', 'fumbleTable', {
    name: 'DCC.SettingFumbleTable',
    hint: 'DCC.SettingFumbleTableHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: rollTables,
    onChange: value => {
      Hooks.callAll('dcc.setFumbleTable', value, true)
    }
  })

  /**
   * Compendium to look in for disapproval tables
   */
  game.settings.register('dcc', 'disapprovalCompendium', {
    name: 'DCC.SettingDisapprovalTablesCompendium',
    hint: 'DCC.SettingDisapprovalTablesCompendiumHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: tableCompendiumNames,
    onChange: value => {
      Hooks.callAll('dcc.registerDisapprovalPack', value, true)
    }
  })

  /**
   * Enable the Mighty Deed table prompt on attack cards (issue #319).
   * On by default (#962) — it only offers a dropdown, and with no deed
   * tables in the world it offers nothing. When disabled the attack card
   * never offers the deed table dropdown.
   */
  game.settings.register('dcc', 'mightyDeedsEnabled', {
    name: 'DCC.SettingMightyDeedsEnabled',
    hint: 'DCC.SettingMightyDeedsEnabledHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  // Note: the multiple-action-dice settings are registered in
  // registerEarlySystemSettings — actor data preparation reads them
  // before `ready`.

  /**
   * Compendium to look in for Mighty Deed tables
   */
  game.settings.register('dcc', 'mightyDeedsCompendium', {
    name: 'DCC.SettingMightyDeedsTablesCompendium',
    hint: 'DCC.SettingMightyDeedsTablesCompendiumHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: tableCompendiumNames,
    onChange: value => {
      Hooks.callAll('dcc.registerMightyDeedsPack', value, true)
    }
  })

  /**
   * Table to use for turn unholy
   */
  game.settings.register('dcc', 'turnUnholyTable', {
    name: 'DCC.SettingTurnUnholyTable',
    hint: 'DCC.SettingTurnUnholyTableHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: rollTables,
    onChange: value => {
      Hooks.callAll('dcc.setTurnUnholyTable', value, true)
    }
  })

  /**
   * Table to use for lay on hands
   */
  game.settings.register('dcc', 'layOnHandsTable', {
    name: 'DCC.SettingLayOnHandsTable',
    hint: 'DCC.SettingLayOnHandsTableHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: rollTables,
    onChange: value => {
      Hooks.callAll('dcc.setLayOnHandsTable', value, true)
    }
  })

  /**
   * Table to use for divine aid
   */
  game.settings.register('dcc', 'divineAidTable', {
    name: 'DCC.SettingDivineAidTable',
    hint: 'DCC.SettingDivineAidTableHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: rollTables,
    onChange: value => {
      Hooks.callAll('dcc.setDivineAidTable', value, true)
    }
  })

  /**
   * Table to use for mercurial magic
   */
  game.settings.register('dcc', 'mercurialMagicTable', {
    name: 'DCC.SettingMercurialMagicTable',
    hint: 'DCC.SettingMercurialMagicTableHint',
    scope: 'world',
    config: false,
    default: '',
    type: String,
    choices: rollTables,
    onChange: value => {
      Hooks.callAll('dcc.setMercurialMagicTable', value, true)
    }
  })

  /**
   * Prompt for item deletion
   */
  game.settings.register('dcc', 'promptForItemDeletion', {
    name: 'DCC.SettingDeleteItem',
    hint: 'DCC.SettingDeleteItemHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Enable automation of Cleric Disapproval
   */
  game.settings.register('dcc', 'automateClericDisapproval', {
    name: 'DCC.SettingAutomateClericDisapproval',
    hint: 'DCC.SettingAutomateClericDisapprovalHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Add the lucky weapon modifier to attack rolls with the chosen kind of
   * weapon (#971). Off: the class tab fields are a reminder only.
   */
  game.settings.register('dcc', 'automateLuckyWeapon', {
    name: 'DCC.SettingAutomateLuckyWeapon',
    hint: 'DCC.SettingAutomateLuckyWeaponHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Track subdual damage separately from hit point damage (#966). Off:
   * subdual damage comes off hit points like any other damage.
   */
  game.settings.register('dcc', 'trackSubdualDamage', {
    name: 'DCC.SettingTrackSubdualDamage',
    hint: 'DCC.SettingTrackSubdualDamageHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Enable automation of Wizard/Elf spell loss
   */
  game.settings.register('dcc', 'automateWizardSpellLoss', {
    name: 'DCC.SettingAutomateWizardSpellLoss',
    hint: 'DCC.SettingAutomateWizardSpellLossHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Allow showing the Roll Modifier dialog by default
   */
  game.settings.register('dcc', 'showRollModifierByDefault', {
    name: 'DCC.SettingShowRollModifierByDefault',
    hint: 'DCC.SettingShowRollModifierByDefaultHint',
    scope: 'client',
    type: Boolean,
    default: false,
    config: true
  })

  // Note: the Fleeting Luck settings are registered in
  // registerEarlySystemSettings — the DCC sidebar tab reads the enable
  // toggle before `ready`.

  /**
   * Track ability score changes in a per-actor log with reasons and recovery
   */
  game.settings.register('dcc', 'enableAbilityScoreLog', {
    name: 'DCC.SettingEnableAbilityScoreLog',
    hint: 'DCC.SettingEnableAbilityScoreLogHint',
    scope: 'world',
    type: Boolean,
    default: false,
    config: true
  })

  /**
   * Check weapon is equipped if not UI warning display appears and prevent rolls
   */
  game.settings.register('dcc', 'checkWeaponEquipment', {
    name: 'DCC.SettingWeaponEquipmentCheck',
    hint: 'DCC.SettingWeaponEquipmentCheckHint',
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Check missile-weapon range and apply RAW penalties (rulebook p. 96):
   * medium range -2, long range -1d, beyond long range a confirmation dialog.
   * Off by default; inert while the dcc-qol module is active (it drives this).
   */
  game.settings.register('dcc', 'checkWeaponRange', {
    name: 'DCC.SettingCheckWeaponRange',
    hint: 'DCC.SettingCheckWeaponRangeHint',
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Apply the firing-into-melee -1 penalty (rulebook p. 96) when a ranged
   * attack targets a creature engaged in melee with one of the attacker's
   * allies. Off by default; inert while the dcc-qol module is active.
   */
  game.settings.register('dcc', 'firingIntoMeleePenalty', {
    name: 'DCC.SettingFiringIntoMelee',
    hint: 'DCC.SettingFiringIntoMeleeHint',
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Automate the RAW rule that a targeted PC's Luck modifier alters an incoming
   * monster critical hit (positive Luck lowers the monster's roll, negative
   * raises it). On by default (#962); inert while the dcc-qol module is active.
   */
  game.settings.register('dcc', 'playerLuckVsMonsterCrits', {
    name: 'DCC.SettingPlayerLuckVsMonsterCrits',
    hint: 'DCC.SettingPlayerLuckVsMonsterCritsHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Optional Monster Fumbles rule (DCC Yearbook #8): when a monster fumbles
   * against PC(s), step its fumble die along the dice chain by the highest
   * targeted PC's Luck (base 1d10). Off by default; inert while dcc-qol is active.
   */
  game.settings.register('dcc', 'monsterFumbles', {
    name: 'DCC.SettingMonsterFumbles',
    hint: 'DCC.SettingMonsterFumblesHint',
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Automate friendly fire (DCC core rulebook p. 96): when a missile attack
   * into melee misses, a 50% chance the stray shot is directed at a random
   * ally engaged with the target, who is then attacked normally. Off by
   * default; inert while the dcc-qol module is active.
   */
  game.settings.register('dcc', 'automateFriendlyFire', {
    name: 'DCC.SettingAutomateFriendlyFire',
    hint: 'DCC.SettingAutomateFriendlyFireHint',
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Automatically apply a hit's rolled damage to the targeted token (via the
   * GM). Off by default; inert while the dcc-qol module is active.
   */
  game.settings.register('dcc', 'autoApplyDamage', {
    name: 'DCC.SettingAutoApplyDamage',
    hint: 'DCC.SettingAutoApplyDamageHint',
    scope: 'world',
    type: Boolean,
    default: false,
    config: false
  })

  /**
   * Automatically apply the "dead" status to an NPC that drops to 0 HP. On by
   * default (#962); inert while the dcc-qol module is active.
   */
  game.settings.register('dcc', 'autoApplyDeadStatus', {
    name: 'DCC.SettingAutoApplyDeadStatus',
    hint: 'DCC.SettingAutoApplyDeadStatusHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Whisper the GM a "Roll morale" prompt when damage takes an NPC to half
   * its hit points or below (#972). Offer tier: nothing rolls until the GM
   * clicks.
   */
  game.settings.register('dcc', 'moraleHalfHpPrompt', {
    name: 'DCC.SettingMoraleHalfHpPrompt',
    hint: 'DCC.SettingMoraleHalfHpPromptHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Post a card with a check to stay mounted when a mount is spooked (#973).
   * Offer tier: nothing rolls until someone clicks.
   */
  game.settings.register('dcc', 'mountSpookPrompt', {
    name: 'DCC.SettingMountSpookPrompt',
    hint: 'DCC.SettingMountSpookPromptHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Buttons on the card for a burning creature's turn (#973). Offer tier: with
   * it off the card is a note.
   */
  game.settings.register('dcc', 'burningPrompt', {
    name: 'DCC.SettingBurningPrompt',
    hint: 'DCC.SettingBurningPromptHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: false
  })

  /**
   * Disable icon filter in dark theme
   */
  game.settings.register('dcc', 'disableDarkThemeIconFilter', {
    name: 'DCC.SettingDisableDarkThemeIconFilter',
    hint: 'DCC.SettingDisableDarkThemeIconFilterHint',
    scope: 'client',
    type: Boolean,
    default: false,
    config: true,
    requiresReload: true
  })

  /**
   * Chat cards use app theme instead of UI theme
   */
  game.settings.register('dcc', 'chatCardsUseAppTheme', {
    name: 'DCC.SettingChatCardsUseAppTheme',
    hint: 'DCC.SettingChatCardsUseAppThemeHint',
    scope: 'client',
    type: Boolean,
    default: true,
    config: true,
    requiresReload: true
  })

  /**
   * Enable strict critical hit rules (proportional crit range for different die sizes)
   */
  game.settings.register('dcc', 'strictCriticalHits', {
    name: 'DCC.SettingStrictCriticalHits',
    hint: 'DCC.SettingStrictCriticalHitsHint',
    scope: 'world',
    type: Boolean,
    default: true,
    config: true
  })

  /**
   * Coin weight - how many coins equal one pound for encumbrance
   */
  game.settings.register('dcc', 'coinWeight', {
    name: 'DCC.SettingCoinWeight',
    hint: 'DCC.SettingCoinWeightHint',
    scope: 'world',
    type: Number,
    default: 10,
    config: true
  })

  /**
   * Last used Importer Type
   */
  game.settings.register('dcc', 'lastImporterType', {
    scope: 'world',
    type: String,
    default: 'NPC',
    config: false
  })

  /**
   * Last used Importer Folder ID
   */
  game.settings.register('dcc', 'lastImporterFolderId', {
    scope: 'world',
    type: String,
    default: '',
    config: false
  })

  // Show Welcome Dialog
  game.settings.register(pubConstants.name, 'showWelcomeDialog', {
    name: `${pubConstants.langRoot}.Settings.ShowWelcomeDialog`,
    hint: `${pubConstants.langRoot}.Settings.ShowWelcomeDialogHint`,
    scope: 'world',
    config: true,
    default: true,
    type: Boolean
  })
}
