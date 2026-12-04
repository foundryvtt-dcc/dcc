/**
 * Item types a player can equip and unequip from the sheet. Every other
 * physical item type (equipment, treasure, ammunition, container, mount) has
 * an `equipped` field but no control for it, so its value must not decide
 * whether the item's effects apply (#1171).
 */
export const EQUIPPABLE_ITEM_TYPES = ['weapon', 'armor']

/**
 * Whether an owned item's transferring effects should apply to its actor.
 * Weapons and armor apply only while equipped (an item with no `equipped`
 * value counts as equipped); any other item type always applies.
 * @param {Item} item
 * @returns {boolean}
 */
export function itemEffectsApply (item) {
  if (!EQUIPPABLE_ITEM_TYPES.includes(item?.type)) return true
  return item.system?.equipped ?? true
}
