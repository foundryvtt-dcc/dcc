/**
 * Item types a player can equip and unequip from the PC sheet. Every other
 * physical item type (equipment, treasure, ammunition, container, mount) has
 * an `equipped` field but no control for it, so its value must not decide
 * whether the item's effects apply (#1171).
 */
export const EQUIPPABLE_ITEM_TYPES = ['weapon', 'armor']

/**
 * Whether an owned item's transferring effects should apply to its actor.
 * `equipped` only counts where the sheet lets someone change it: a weapon or
 * armor owned by a PC (`Player`) applies only while equipped (an item with no
 * `equipped` value counts as equipped). NPC and other actor sheets have no
 * equip control, so their items always apply, as do items of any other type.
 * @param {Item} item
 * @param {Actor} [actor=item.parent] - The actor that owns the item
 * @returns {boolean}
 */
export function itemEffectsApply (item, actor = item?.parent) {
  if (!EQUIPPABLE_ITEM_TYPES.includes(item?.type)) return true
  if (actor?.type !== 'Player') return true
  return item.system?.equipped ?? true
}
