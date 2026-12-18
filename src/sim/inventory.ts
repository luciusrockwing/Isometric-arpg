import type { DerivedStats, EquipSlot, InventoryState, ItemDef } from './types';

export const ITEM_CATALOG: Record<string, ItemDef> = {
  iron_longsword: {
    id: 'iron_longsword',
    name: 'Iron Longsword',
    category: 'equipment',
    slot: 'weapon',
    rarity: 'Common',
    description: 'A weathered, well-balanced blade. The faithful tool of a wayfarer.',
    loreNote: 'Worn by the Wayfarer',
    icon: '/assets/ui/icon-sword.png',
    bonuses: {
      quickCutBonus: 18,
      heavyStrikeBonus: 34,
    },
  },
  sun_heater_shield: {
    id: 'sun_heater_shield',
    name: 'Sun-Crest Shield',
    category: 'equipment',
    slot: 'shield',
    rarity: 'Common',
    description: 'Ash-forged heater shield embossed with the faded disc of the Fallen Sun.',
    loreNote: 'Worn by the Wayfarer',
    icon: '/assets/ui/icon-shield.png',
    bonuses: {
      maxHpBonus: 15,
      blockMitigation: 0.15,
    },
  },
  iron_sallet: {
    id: 'iron_sallet',
    name: 'Wayfarer Sallet',
    category: 'equipment',
    slot: 'helm',
    rarity: 'Common',
    description: 'Steel open-visored sallet banded with tarnished brass.',
    loreNote: 'Forged in Thornwake Keep',
    icon: '/assets/ui/icon-helm.png',
    bonuses: {
      maxHpBonus: 10,
      armorReduction: 0.04,
    },
  },
  brigandine_armor: {
    id: 'brigandine_armor',
    name: 'Weald Brigandine',
    category: 'equipment',
    slot: 'armor',
    rarity: 'Common',
    description: 'Layered iron lames riveted beneath dark, rain-hardened hide.',
    loreNote: 'Worn by the Wayfarer',
    icon: '/assets/ui/icon-armor.png',
    bonuses: {
      maxHpBonus: 15,
      armorReduction: 0.12,
    },
  },
  plate_greaves: {
    id: 'plate_greaves',
    name: 'Iron Greaves',
    category: 'equipment',
    slot: 'boots',
    rarity: 'Common',
    description: 'Articulated greaves built for long marches across broken flagstone.',
    loreNote: 'Worn by the Wayfarer',
    icon: '/assets/ui/icon-boots.png',
    bonuses: {
      maxHpBonus: 5,
      staminaRegenBonus: 4,
    },
  },
  moss_cloak: {
    id: 'moss_cloak',
    name: 'Thornwake Cloak',
    category: 'equipment',
    slot: 'cloak',
    rarity: 'Common',
    description: 'Heavy moss-dyed wool mantle that sheds chill mist and ash.',
    loreNote: 'Worn by the Wayfarer',
    icon: '/assets/ui/icon-cloak.png',
    bonuses: {
      maxHpBonus: 5,
      staminaRegenBonus: 3,
    },
  },
  amber_ring: {
    id: 'amber_ring',
    name: 'Amber Signet',
    category: 'equipment',
    slot: 'ring',
    rarity: 'Relic',
    description: 'A warm resin cabochon sealed in bronze; quickens every steel strike.',
    loreNote: 'Relic of the Pilgrim Road',
    icon: '/assets/ui/icon-ring.png',
    bonuses: {
      quickCutBonus: 6,
      heavyStrikeBonus: 10,
      staminaRegenBonus: 3,
    },
  },
  fallen_sun_crest: {
    id: 'fallen_sun_crest',
    name: 'Crest of the Fallen Sun',
    category: 'equipment',
    slot: 'ring',
    rarity: 'Relic',
    description: 'Ancient sun-seal recovered from the courtyard sarcophagus.',
    loreNote: 'Sanctified Reliquary',
    icon: '/assets/ui/icon-crest.png',
    bonuses: {
      quickCutBonus: 10,
      heavyStrikeBonus: 16,
      maxHpBonus: 20,
    },
  },
  sunflask: {
    id: 'sunflask',
    name: 'Sunflask',
    category: 'supplies',
    rarity: 'Common',
    description: 'Fluted amber phial containing distilled dawnlight. Restores 45 Vitality.',
    loreNote: 'Refilled at Pilgrim’s Rest',
    icon: '/assets/ui/icon-sunflask.png',
    bonuses: {},
  },
};

export const EQUIP_SLOT_ORDER: readonly { slot: EquipSlot; label: string }[] = [
  { slot: 'weapon', label: 'Weapon' },
  { slot: 'shield', label: 'Shield' },
  { slot: 'helm', label: 'Helm' },
  { slot: 'armor', label: 'Armor' },
  { slot: 'boots', label: 'Boots' },
  { slot: 'cloak', label: 'Cloak' },
  { slot: 'ring', label: 'Ring' },
];

export function createInitialInventory(): InventoryState {
  return {
    equipped: {
      weapon: 'iron_longsword',
      shield: 'sun_heater_shield',
      helm: 'iron_sallet',
      armor: 'brigandine_armor',
      boots: 'plate_greaves',
      cloak: 'moss_cloak',
    },
    satchel: [
      { itemId: 'iron_longsword', qty: 1 },
      { itemId: 'amber_ring', qty: 1 },
      { itemId: 'sunflask', qty: 3 },
    ],
    essence: 700,
    selectedItemId: 'iron_longsword',
    filter: 'all',
  };
}

export function computeDerivedStats(inventory: InventoryState): DerivedStats {
  let maxHp = 60;
  let quickCutDamage = 8;
  let heavyStrikeDamage = 15;
  let staminaRegenPerSec = 24;
  let armorReduction = 0;
  let blockMitigation = 0.65;

  for (const { slot } of EQUIP_SLOT_ORDER) {
    const itemId = inventory.equipped[slot];
    if (!itemId) continue;
    const def = ITEM_CATALOG[itemId];
    if (!def) continue;
    maxHp += def.bonuses.maxHpBonus ?? 0;
    quickCutDamage += def.bonuses.quickCutBonus ?? 0;
    heavyStrikeDamage += def.bonuses.heavyStrikeBonus ?? 0;
    staminaRegenPerSec += def.bonuses.staminaRegenBonus ?? 0;
    armorReduction += def.bonuses.armorReduction ?? 0;
    blockMitigation += def.bonuses.blockMitigation ?? 0;
  }

  return {
    maxHp,
    quickCutDamage,
    heavyStrikeDamage,
    staminaRegenPerSec,
    armorReduction: Math.min(0.65, armorReduction),
    blockMitigation: Math.min(0.92, blockMitigation),
  };
}

export function isItemEquipped(inventory: InventoryState, itemId: string): boolean {
  for (const { slot } of EQUIP_SLOT_ORDER) {
    if (inventory.equipped[slot] === itemId) return true;
  }
  return false;
}

export function addSatchelItem(inventory: InventoryState, itemId: string, qty = 1): void {
  const existing = inventory.satchel.find((e) => e.itemId === itemId);
  if (existing) {
    existing.qty += qty;
  } else {
    inventory.satchel.push({ itemId, qty });
  }
}

export function removeSatchelItem(inventory: InventoryState, itemId: string, qty = 1): boolean {
  const idx = inventory.satchel.findIndex((e) => e.itemId === itemId);
  if (idx === -1) return false;
  const entry = inventory.satchel[idx];
  if (entry.qty < qty) return false;
  entry.qty -= qty;
  if (entry.qty <= 0) {
    inventory.satchel.splice(idx, 1);
  }
  return true;
}

export function equipItemFromSatchel(inventory: InventoryState, itemId: string): boolean {
  const def = ITEM_CATALOG[itemId];
  if (!def || def.category !== 'equipment' || !def.slot) return false;

  // Check it exists in satchel or is not already equipped in that slot
  if (inventory.equipped[def.slot] === itemId) return false;
  const removed = removeSatchelItem(inventory, itemId, 1);
  if (!removed) return false;

  const previous = inventory.equipped[def.slot];
  if (previous) {
    addSatchelItem(inventory, previous, 1);
  }
  inventory.equipped[def.slot] = itemId;
  inventory.selectedItemId = itemId;
  return true;
}

export function stowEquippedSlot(inventory: InventoryState, slot: EquipSlot): boolean {
  const current = inventory.equipped[slot];
  if (!current) return false;
  delete inventory.equipped[slot];
  addSatchelItem(inventory, current, 1);
  inventory.selectedItemId = current;
  return true;
}
