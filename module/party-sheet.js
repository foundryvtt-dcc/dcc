/* global game, foundry, ui, canvas */

import { abilityScoreLogEnabled } from './ability-score-log.js'
import DCCActorSheet from './actor-sheet.js'
import { awardXP } from './actor/xp-progress.mjs'
import { handlePartyItemDrop } from './actor-sheet/drop.mjs'
import { canExportFunnelPdf, exportFunnelPdf } from './actor-sheet/pdf/browser.mjs'
import HitPointsConfig from './hit-points-config.js'
import { togglePartyTokens } from './party-token.mjs'
import { promptNightsRest, restOvernight } from './rest.mjs'

const { TextEditor } = foundry.applications.ux

/**
 * Extend the basic ActorSheet to represent a party
 * @extends {DCCActorSheet}
 */
class DCCPartySheet extends DCCActorSheet {
  /** @inheritDoc */
  static DEFAULT_OPTIONS = {
    classes: ['dcc', 'sheet', 'actor', 'party'],
    tag: 'form',
    position: {
      width: 800,
      height: 635
    },
    window: {
      resizable: true,
      controls: [{
        action: 'exportFunnelPdf',
        icon: 'fa-solid fa-file-pdf',
        label: 'DCC.PdfFunnelExport',
        visible: function () { return canExportFunnelPdf(this.actor, game.user) }
      }]
    },
    form: {
      submitOnChange: true
    },
    actor: {
      type: 'Party'
    },
    actions: {
      editMember: this.#editMember,
      removeMember: this.#removeMember,
      rollAbility: this.#rollAbility,
      rollSave: this.#rollSave,
      rollAttack: this.#rollAttack,
      rollPartyInitiative: this.#rollPartyInitiative,
      togglePartyTokens: this.#togglePartyTokens,
      exportFunnelPdf: function () { return exportFunnelPdf(this) },
      nightsRest: this.#nightsRest,
      awardXP: this.#awardXP,
      adjustHitPoints: this.#adjustHitPoints
    },
    dragDrop: [{
      dragSelector: '[data-drag="true"]',
      dropSelector: '.party',
      permissions: {
        dragstart: '_canDragStart',
        drop: '_canDragDrop'
      },
      callbacks: {
        dragstart: '_onDragStart',
        drop: '_onDrop'
      }
    }]
  }

  /** @inheritDoc */
  static PARTS = {
    tabs: {
      id: 'tabs',
      template: 'systems/dcc/templates/party-sheet-partial-tabs.html'
    },
    party: {
      id: 'party',
      template: 'systems/dcc/templates/party-sheet-partial-party.html'
    },
    notes: {
      id: 'notes',
      template: 'systems/dcc/templates/actor-partial-pc-notes.html'
    }
  }

  /** @inheritDoc */
  static TABS = {
    sheet: {
      tabs: [
        { id: 'party', group: 'sheet', label: 'DCC.Party' }
      ],
      initial: 'party'
    }
  }

  /**
   * Drop the inherited Effects tab: nothing reads a Party actor's own stats
   * and effects never propagate to members, so the tab would be inert (#1022).
   * @inheritDoc
   */
  _getTabsConfig (group) {
    const tabs = super._getTabsConfig(group)
    if (tabs) tabs.tabs = tabs.tabs.filter(tab => tab.id !== 'effects')
    return tabs
  }

  /**
   * Refuse Active Effect drops: a Party actor has no stats of its own to
   * modify, and effects do not apply to its members (#1022).
   * @inheritDoc
   */
  async _onDropActiveEffect (event, data) {
    ui.notifications.warn(game.i18n.localize('DCC.PartyNoEffectsHint'))
    return false
  }

  /** @inheritdoc */
  _getHeaderButtons () {
    const buttons = super._getHeaderButtons()

    // Remove the Config button
    return buttons.filter((button) => button.class !== 'configure-actor')
  }

  /* -------------------------------------------- */

  /** @inheritDoc */
  async _prepareContext (options) {
    const context = await super._prepareContext(options)
    context.canManagePartyTokens = !!game.user.isGM

    // Prepare party-specific data
    this.#preparePartyMembers(context)

    // Format Notes HTML
    context.notesHTML = await TextEditor.enrichHTML(this.actor.system.details.notes.value, {
      relativeTo: this.document,
      secrets: this.document.isOwner
    })

    return context
  }

  static async #togglePartyTokens () {
    return togglePartyTokens({
      party: this.actor,
      scene: canvas.scene,
      levelId: canvas.level?.id,
      selection: [...(canvas.tokens?.controlled ?? [])]
    })
  }

  static async #nightsRest () {
    if (!game.user.isGM) return []
    const choice = await promptNightsRest(game.i18n.localize('DCC.PartyNightsRestHint'))
    if (!choice) return []
    return this.nightsRest(choice)
  }

  /**
   * GM "Award XP" (#970): ask for an amount and add it to every player
   * character in the party
   * @this {DCCPartySheet}
   * @returns {Promise<Array<Object>>} The actors that received the award
   */
  static async #awardXP () {
    if (!game.user.isGM) return []
    const label = game.i18n.localize('DCC.PartyAwardXPAmount')
    const amount = await foundry.applications.api.DialogV2.prompt({
      window: { title: game.i18n.localize('DCC.PartyAwardXP') },
      position: { width: 380 },
      content: `<p>${game.i18n.localize('DCC.PartyAwardXPHint')}</p>` +
        `<div class="form-group stacked"><label for="party-award-xp">${label}</label>` +
        '<div class="form-fields"><input id="party-award-xp" type="number" name="xp" step="1" value="1" autofocus></div></div>',
      ok: {
        label: game.i18n.localize('DCC.PartyAwardXP'),
        // Whole XP only, so the notice reports what was actually awarded
        callback: (event, button) => Math.trunc(button.form.elements.xp.valueAsNumber) || 0
      },
      rejectClose: false
    })
    if (!amount) return []
    const awarded = await awardXP(this.members.map(member => game.actors.get(member.id)), amount)
    if (awarded.length) {
      const list = game.i18n.getListFormatter({ type: 'conjunction' })
      ui.notifications.info(game.i18n.format('DCC.PartyAwardXPDone', {
        xp: amount,
        names: list.format(awarded.map(actor => actor.name))
      }))
    } else {
      ui.notifications.info(game.i18n.localize('DCC.PartyAwardXPNone'))
    }
    return awarded
  }

  /**
   * GM "Night's Rest" for the whole party (#1064, #967): every player
   * character in the party regains lost spells, resets disapproval, and
   * recovers a night's worth of logged ability loss and Luck. Without the
   * Ability Score Log there's no record of what was lost, so ability and
   * Luck recovery are skipped and the GM is told.
   *
   * @param {Object} [options]
   * @param {boolean} [options.naturalHealing=false]  Also heal a night's hit points
   * @return {Promise<Array<Object>>} One result per member that recovered something
   */
  async nightsRest ({ naturalHealing = false } = {}) {
    if (!game.user.isGM) return []
    // A double-click would interleave two passes over the party and split
    // the results across two notifications; ignore the second click
    if (this._nightsRestRunning) return []
    this._nightsRestRunning = true
    try {
      const actors = this.members.map(member => game.actors.get(member.id)).filter(actor => actor?.type === 'Player')
      const results = await restPartyMembers(actors, { naturalHealing })
      if (!abilityScoreLogEnabled()) {
        ui.notifications.warn(game.i18n.localize('DCC.PartyNightsRestLogDisabled'))
      }
      return results
    } finally {
      this._nightsRestRunning = false
    }
  }

  /**
   * Organize and classify the actors in the party
   *
   * @param {Object} context   The context data
   * @return {undefined}
   * @private
   */
  #preparePartyMembers (context) {
    context.partyMembers = []
    for (const member of this.members) {
      const actor = game.actors.get(member.id)

      if (actor) {
        const melee = []
        const ranged = []
        for (const i of actor.items) {
          if (i.type === 'weapon') {
            if (i.system.melee) {
              melee.push(i)
            } else {
              ranged.push(i)
            }
          }
        }

        const memberData = foundry.utils.mergeObject(
          foundry.utils.deepClone(member),
          {
            actor,
            melee,
            ranged,
            isNPC: actor.type === 'NPC'
          }
        )

        // Ensure activeMelee and activeRanged are set if valid
        if (!memberData.activeMelee && melee.length > 0) {
          memberData.activeMelee = melee[0].id
        }
        if (!memberData.activeRanged && ranged.length > 0) {
          memberData.activeRanged = ranged[0].id
        }

        // Are melee and ranged weapons valid?
        memberData.hasMelee = !!memberData.hasMelee
        memberData.hasRanged = !!memberData.hasRanged

        context.partyMembers.push(memberData)
      }
    }
  }

  /**
   * Getter for the members of the party
   *
   * @return {Array}
   */
  get members () {
    const partyFlag = this.actor.getFlag('dcc', 'partyMembers')
    if (!partyFlag || !(partyFlag instanceof Array)) {
      return []
    }
    return partyFlag
  }

  /**
   * Setter for the members of the party
   *
   * @param members {Array} List of party members
   */
  set members (members) {
    if (members instanceof Array) {
      const validMembers = []
      for (const member of members) {
        try {
          const actor = game.actors.get(member.id)
          if (actor) {
            validMembers.push(member)
          }
        } catch { }
      }
      this.actor.setFlag('dcc', 'partyMembers', validMembers)
    }
  }

  /**
   * Check a member is eligible to join the party
   *
   * @param {string} actorId   Uuid of the actor to add
   * @return {undefined}
   */
  async _validateMember (actorId) {
    const actorRef = foundry.utils.parseUuid(actorId)
    const actor = await game.actors.get(actorRef.id)

    // Actor must be valid
    if (!actor) { return false }

    // Cannot add a Party Sheet to a Party
    return actor.type !== 'Party'
  }

  /**
   * Add a member to the party
   *
   * @param {string} actorId   Uuid of the actor to add
   * @return {undefined}
   */
  _addMember (actorId) {
    const members = this.members

    members.push({
      id: foundry.utils.parseUuid(actorId).id
    })

    this.members = members

    this.render(false)
  }

  /**
   * Update a member of the party
   *
   * @param {string} actorId   Id of the actor to edit
   * @param {Object} updates   Dictionary of updates
   * @return {undefined}
   */
  _updateMember (actorId, updates) {
    const members = this.members

    const index = members.findIndex(m => m.id === actorId)
    if (index >= 0) {
      members[index] = foundry.utils.mergeObject(members[index], updates)
    }

    this.members = members

    this.render(false)
  }

  /**
   * Remove a member from the party
   *
   * @param {string} actorId   Id of the actor to remove
   * @return {undefined}
   */
  _removeMember (actorId) {
    const members = this.members

    const index = members.findIndex(m => m.id === actorId)
    if (index >= 0) {
      members.splice(index, 1)
    }

    this.members = members

    this.render(false)
  }

  /* -------------------------------------------- */

  /**
   * Open the party member's sheet for editing
   * @this {DCCPartySheet}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @private
   */
  static async #editMember (event, target) {
    event.preventDefault()
    const actorId = target.closest('[data-actor-id]')?.dataset.actorId
    if (actorId) {
      const actor = game.actors.get(actorId)
      if (actor) {
        actor.sheet.render(true)
      }
    }
  }

  /**
   * Prompt to remove a member
   * @this {DCCPartySheet}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @private
   */
  static async #removeMember (event, target) {
    event.preventDefault()
    const actorId = target.closest('[data-actor-id]')?.dataset.actorId
    if (!actorId) return

    const removeMemberFn = (context) => {
      context._removeMember(actorId)
      const item = target.closest('.character-row')
      if (item) {
        item.style.transition = 'height 0.2s ease-out'
        item.style.height = '0px'
        item.style.overflow = 'hidden'
        setTimeout(() => {
          item.remove()
          context.render(false)
        }, 200)
      }
    }

    if (game.settings.get('dcc', 'promptForItemDeletion')) {
      await foundry.applications.api.DialogV2.confirm({
        window: { title: 'DCC.PartyDeletePrompt' },
        content: `<p>${game.i18n.localize('DCC.PartyDeleteExplain')}</p>`,
        yes: {
          icon: 'fas fa-check',
          label: game.i18n.localize('DCC.Yes'),
          callback: () => removeMemberFn(this)
        },
        no: {
          icon: 'fas fa-times',
          label: game.i18n.localize('DCC.No')
        }
      })
    } else {
      removeMemberFn(this)
    }
  }

  /**
   * Roll an ability check for a party member
   * @this {DCCPartySheet}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @private
   */
  static async #rollAbility (event, target) {
    event.preventDefault()
    const actorId = target.closest('[data-actor-id]')?.dataset.actorId
    const abilityId = target.dataset.ability
    if (actorId && abilityId) {
      const options = DCCActorSheet.fillRollOptions?.(event) || {}
      const actor = game.actors.get(actorId)
      if (actor) {
        actor.rollAbilityCheck(abilityId, options)
      }
    }
  }

  /**
   * Roll a saving throw for a party member
   * @this {DCCPartySheet}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @private
   */
  static async #rollSave (event, target) {
    event.preventDefault()
    const actorId = target.closest('[data-actor-id]')?.dataset.actorId
    const saveId = target.dataset.save
    if (actorId && saveId) {
      const options = DCCActorSheet.fillRollOptions?.(event) || {}
      const actor = game.actors.get(actorId)
      if (actor) {
        actor.rollSavingThrow(saveId, options)
      }
    }
  }

  /**
   * Roll initiative for the party
   * @this {DCCPartySheet}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @private
   */
  static async #rollPartyInitiative (event, target) {
    event.preventDefault()
    await this.rollPartyInitiative()
  }

  /**
   * Roll initiative for the party actor and add its token to the combat
   * tracker, using the best member's initiative formula.
   *
   * "Best" is the highest derived initiative bonus
   * (`system.attributes.init.value` bakes in the Agility mod, init otherMod,
   * and warrior class level — what that member would roll themselves), with
   * ties broken on raw Agility score. The formula comes from that member's
   * `getInitiativeRoll()` so weapon init-die overrides (two-handed d16,
   * custom init die) carry over from their equipped weapon.
   *
   * @return {Promise<undefined>}
   */
  async rollPartyInitiative () {
    const memberActors = this.members.map(member => game.actors.get(member.id)).filter(actor => actor)
    if (memberActors.length === 0) {
      ui.notifications.warn(game.i18n.localize('DCC.PartyNoMembersWarning'))
      return
    }

    const combatant = game.combat?.combatants.find(c => c.actor?.id === this.actor.id)
    if (combatant && combatant.initiative !== null) {
      ui.notifications.warn(game.i18n.localize('DCC.AlreadyHasInitiative'))
      return
    }

    // `createCombatants` silently does nothing without a token in the viewed scene
    const tokens = this.actor.getActiveTokens()
    if (tokens.length === 0) {
      ui.notifications.warn(game.i18n.localize('DCC.PartyNoTokenWarning'))
      return
    }

    let best = null
    for (const actor of memberActors) {
      const init = parseInt(actor.system.attributes?.init?.value) || 0
      const agility = parseInt(actor.system.abilities?.agl?.value) || 0
      if (!best || init > best.init || (init === best.init && agility > best.agility)) {
        best = { actor, init, agility }
      }
    }

    const formula = best.actor.getInitiativeRoll()?.formula || null
    const initOptions = { createCombatants: true, initiativeOptions: { formula } }

    // Roll through each token's actor: core's Actor#rollInitiative only rolls
    // combatants whose actor IS the caller, and an unlinked party token (from
    // a party created before #789 linked them by default) has a synthetic
    // token actor. Linked tokens resolve to the world actor, deduped here.
    const tokenActors = [...new Set(tokens.map(token => token.actor).filter(actor => actor))]
    for (const tokenActor of tokenActors) {
      await tokenActor.rollInitiative(initOptions)
    }
  }

  /**
   * Roll an attack for a party member
   * @this {DCCPartySheet}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @private
   */
  static async #rollAttack (event, target) {
    event.preventDefault()
    const actorId = target.closest('[data-actor-id]')?.dataset.actorId
    const weaponId = target.nextElementSibling?.value
    if (actorId && weaponId) {
      const options = DCCActorSheet.fillRollOptions?.(event) || {}
      const actor = game.actors.get(actorId)
      if (actor) {
        actor.rollWeaponAttack(weaponId, options)
      }
    }
  }

  /**
   * Open the hit points adjustment dialog for a party member
   * @this {DCCPartySheet}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @private
   */
  static async #adjustHitPoints (event, target) {
    event.preventDefault()
    const actorId = target.closest('[data-actor-id]')?.dataset.actorId
    if (actorId) {
      const actor = game.actors.get(actorId)
      if (actor) {
        new HitPointsConfig({
          document: actor,
          position: {
            top: event.clientY - 50,
            left: event.clientX - 140
          },
          callback: () => this.render(false)
        }).render(true)
      }
    }
  }

  /**
   * Check if drag start is allowed
   * @param {string} selector
   * @returns {boolean}
   */
  _canDragStart (selector) {
    return this.document.isOwner && this.isEditable
  }

  /**
   * Check if drag/drop is allowed
   * @param {string} selector
   * @returns {boolean}
   */
  _canDragDrop (selector) {
    return this.document.isOwner && this.isEditable
  }

  /** @override */
  _onDragStart (event) {
    const li = event.currentTarget

    // Check if element is draggable
    if (!li.dataset.drag) return

    let dragData = null

    // Use data-drag-action for specific drag types
    const dragAction = li.dataset.dragAction

    // Get actor ID from the element data
    const actorId = li.closest('[data-actor-id]')?.dataset.actorId || this.actor.id
    const classes = event.target.classList

    switch (dragAction) {
      case 'ability': {
        const abilityId = DCCActorSheet.findDataset(event.currentTarget, 'ability')
        const labelFor = event.target.getAttribute('for') || ''
        const rollUnder = (labelFor === 'system.abilities.lck.value') || classes.contains('luck-roll-under')
        dragData = {
          type: 'Ability',
          actorId,
          data: {
            abilityId,
            rollUnder
          }
        }
      }
        break

      case 'save': {
        const saveId = DCCActorSheet.findDataset(event.currentTarget, 'save')
        dragData = {
          type: 'Save',
          actorId,
          data: saveId
        }
      }
        break

      case 'weapon': {
        const itemId = DCCActorSheet.findDataset(event.currentTarget, 'itemId')
        const actor = game.actors.get(actorId)
        if (actor) {
          const weapon = actor.items.get(itemId)
          if (weapon) {
            dragData = Object.assign(
              weapon.toDragData(),
              {
                dccType: 'Weapon',
                actorId,
                data: weapon,
                dccData: {
                  weapon,
                  backstab: classes.contains('backstab-button')
                }
              }
            )
          }
        }
      }
        break
    }

    if (dragData) {
      const actor = game.actors.get(actorId)
      if (actor && actor.isToken) dragData.tokenId = actor.token.id
      event.dataTransfer.setData('text/plain', JSON.stringify(dragData))
    }
  }

  /**
   * Handle a drop on the party sheet.
   *
   * Items route to a member row or are rejected (the party sheet has no
   * inventory). Everything else delegates to the base sheet. The party sheet
   * does not override `_onDropItem`: the inherited transfer-delete runs after
   * `super._onDrop`, so an item must be handled here to keep a rejected drop
   * from deleting the source item.
   * @override
   */
  async _onDrop (event) {
    this._clearDragHighlight()

    const data = foundry.applications.ux.TextEditor.getDragEventData(event)
    if (!data) return false

    const result = await handlePartyItemDrop(this.actor, event, data)
    if (result !== undefined) return result

    return super._onDrop(event)
  }

  /**
   * Highlight the member row under the pointer while dragging.
   *
   * Every Foundry drag writes only `text/plain`, so the payload type is not
   * readable during `dragover`; the highlight is therefore shown for any drag
   * over a row. Member rows are valid drop targets either way.
   * @override
   */
  _onDragOver (event) {
    const row = event.target.closest('.character-row')
    for (const other of this.element?.querySelectorAll('.character-row.drag-over') ?? []) {
      if (other !== row) other.classList.remove('drag-over')
    }
    if (row) row.classList.add('drag-over')
  }

  /**
   * Clear the highlight once the pointer leaves the drop zone. `dragleave`
   * also fires for descendant elements, so ignore leaves that stay inside.
   * @override
   */
  _onDragLeave (event) {
    if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return
    this._clearDragHighlight()
  }

  /**
   * Remove the drag-over highlight from every member row. Deliberately not a
   * `#private` method so the fake-`this` unit tests can stub it (private
   * methods cannot be invoked on a plain object).
   */
  _clearDragHighlight () {
    for (const row of this.element?.querySelectorAll('.character-row.drag-over') ?? []) {
      row.classList.remove('drag-over')
    }
  }

  /** @override */
  async _onDropActor (event, data) {
    super._onDropActor(event, data)

    if (!this.actor.isOwner) return false

    if (!await this._validateMember(data.uuid)) return false

    this._addMember(data.uuid)

    return true
  }

  /** @override */
  _processFormData (event, form, formData) {
    // Extract the raw form data object BEFORE validation strips out items
    const expanded = foundry.utils.expandObject(formData.object)

    // Handle weapon updates for party members
    if (expanded.weaponUpdates) {
      // Store for later processing
      this._pendingMemberUpdates = {}

      for (const [actorId, weaponUpdates] of Object.entries(expanded.weaponUpdates)) {
        const memberUpdates = {}
        if (weaponUpdates.melee) {
          memberUpdates.activeMelee = weaponUpdates.melee
        }
        if (weaponUpdates.ranged) {
          memberUpdates.activeRanged = weaponUpdates.ranged
        }

        if (Object.keys(memberUpdates).length > 0) {
          this._pendingMemberUpdates[actorId] = memberUpdates
        }
      }
    }

    // Call parent with modified formData
    return super._processFormData(event, form, formData)
  }

  /** @override */
  async _processSubmitData (event, form, formData) {
    // Process the actor data normally
    const result = await super._processSubmitData(event, form, formData)

    // Now handle any pending member updates
    if (this._pendingMemberUpdates) {
      for (const [actorId, memberUpdates] of Object.entries(this._pendingMemberUpdates)) {
        this._updateMember(actorId, memberUpdates)
      }
      delete this._pendingMemberUpdates // Clean up
    }

    return result
  }
}

/**
 * One Night's Rest pass over the given party members, reporting the outcome
 * to the GM (#1064, #967). Each member posts their own summary card.
 * @param {Array<Object>} memberActors   The party's player characters
 * @param {Object} options               Passed to `restOvernight`
 * @return {Promise<Array<Object>>}      One result per member that recovered something
 */
async function restPartyMembers (memberActors, options) {
  const results = []
  const failed = []
  for (const actor of memberActors) {
    // One member's failed update must not silently skip the rest of the party
    try {
      const result = await restOvernight(actor, options)
      if (result?.changed) results.push({ actor, ...result })
    } catch (error) {
      console.error(`[DCC] Night's Rest failed for ${actor.name}`, error)
      failed.push(actor.name)
    }
  }
  const list = game.i18n.getListFormatter({ type: 'conjunction' })
  if (results.length) {
    ui.notifications.info(game.i18n.format('DCC.PartyNightsRestDone', {
      names: list.format(results.map(result => result.actor.name))
    }))
  } else if (!failed.length) {
    ui.notifications.info(game.i18n.localize('DCC.PartyNightsRestNone'))
  }
  if (failed.length) {
    ui.notifications.error(game.i18n.format('DCC.PartyNightsRestFailed', { names: list.format(failed) }))
  }
  return results
}

export default DCCPartySheet
