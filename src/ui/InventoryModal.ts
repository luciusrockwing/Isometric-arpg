import {
  computeDerivedStats,
  EQUIP_SLOT_ORDER,
  isItemEquipped,
  ITEM_CATALOG,
} from '../sim/inventory';
import { equipItemAndSync, stowSlotAndSync, useSunflaskInInventory } from '../sim/simulation';
import type { EquipSlot, ItemDef, SimWorld } from '../sim/types';

function formatBonuses(item: ItemDef): string[] {
  const b = item.bonuses;
  const lines: string[] = [];
  if (b.quickCutBonus) lines.push(`+${b.quickCutBonus} Quick Cut damage`);
  if (b.heavyStrikeBonus) lines.push(`+${b.heavyStrikeBonus} Heavy Strike damage`);
  if (b.maxHpBonus) lines.push(`+${b.maxHpBonus} maximum vitality`);
  if (b.staminaRegenBonus) lines.push(`+${b.staminaRegenBonus} stamina recovery per second`);
  if (b.armorReduction) lines.push(`${Math.round(b.armorReduction * 100)}% physical armor reduction`);
  if (b.blockMitigation) lines.push(`${Math.round(b.blockMitigation * 100)}% guard mitigation`);
  return lines;
}

export class InventoryModal {
  public readonly el: HTMLElement;
  private readonly modalCard: HTMLElement;
  private readonly equipGridEl: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly satchelSlotsEl: HTMLElement;
  private readonly satchelTabsEl: HTMLElement;
  private readonly essenceEl: HTMLElement;
  private readonly inspectEl: HTMLElement;
  private worldRef: SimWorld | null = null;
  private onChanged: () => void;
  private onClose: () => void;

  constructor(sliceMode: 'round' | 'stretch', onChanged: () => void, onClose: () => void) {
    this.onChanged = onChanged;
    this.onClose = onClose;

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.style.display = 'none';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Inventory');

    this.el.innerHTML = `
      <div class="ornate-modal ornate-modal-wide" data-slice-mode="${sliceMode}">
        <img class="modal-medallion" src="/assets/ui/frame-medallion.png" alt="" />
        <div class="modal-header">
          <div class="modal-kicker">Wayfarer Belongings</div>
          <h2 class="modal-title">Inventory</h2>
        </div>
        <div class="modal-scroll-body">
          <div class="inv-grid">
            <div class="inv-col">
              <div class="inv-section-heading">
                <span>Equipment</span>
                <span class="inv-section-sub">Knight Kit</span>
              </div>
              <div class="equip-grid" data-role="equip-grid"></div>
              <div class="stats-table" data-role="stats-table"></div>
            </div>
            <div class="inv-col">
              <div class="inv-section-heading">
                <span>Satchel</span>
                <span class="inv-section-sub">20 Slots</span>
              </div>
              <div class="satchel-tabs" data-role="satchel-tabs">
                <button type="button" class="satchel-tab active" data-filter="all">All Items</button>
                <button type="button" class="satchel-tab" data-filter="equipment">Equipment</button>
                <button type="button" class="satchel-tab" data-filter="supplies">Supplies</button>
              </div>
              <div class="satchel-slots" data-role="satchel-slots"></div>
              <div class="inv-essence-bar" data-role="inv-essence">700 ESSENCE</div>
            </div>
            <div class="inv-inspect" data-role="inspect-pane"></div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="fantasy-btn" data-action="close-inv">Return to the Weald · I</button>
        </div>
      </div>
    `;

    this.modalCard = this.el.querySelector('.ornate-modal')!;
    this.equipGridEl = this.el.querySelector('[data-role="equip-grid"]')!;
    this.statsEl = this.el.querySelector('[data-role="stats-table"]')!;
    this.satchelSlotsEl = this.el.querySelector('[data-role="satchel-slots"]')!;
    this.satchelTabsEl = this.el.querySelector('[data-role="satchel-tabs"]')!;
    this.essenceEl = this.el.querySelector('[data-role="inv-essence"]')!;
    this.inspectEl = this.el.querySelector('[data-role="inspect-pane"]')!;

    this.satchelTabsEl.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((tab) => {
      tab.addEventListener('click', () => {
        if (!this.worldRef) return;
        this.worldRef.inventory.filter = tab.dataset.filter as 'all' | 'equipment' | 'supplies';
        this.render(this.worldRef);
      });
    });

    this.el.querySelector('[data-action="close-inv"]')!.addEventListener('click', () => this.onClose());
  }

  public setSliceMode(mode: 'round' | 'stretch'): void {
    this.modalCard.dataset.sliceMode = mode;
  }

  public setVisible(visible: boolean, world?: SimWorld): void {
    this.el.style.display = visible ? 'flex' : 'none';
    if (visible && world) {
      this.render(world);
    }
  }

  public render(world: SimWorld): void {
    this.worldRef = world;
    const inv = world.inventory;
    const stats = computeDerivedStats(inv);

    this.equipGridEl.innerHTML = '';
    for (const { slot, label } of EQUIP_SLOT_ORDER) {
      const itemId = inv.equipped[slot];
      const def = itemId ? ITEM_CATALOG[itemId] : null;
      const wrap = document.createElement('div');
      wrap.className = 'equip-slot-wrap';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `slot-box${itemId && inv.selectedItemId === itemId ? ' selected' : ''}`;
      btn.setAttribute('aria-label', `${label}${def ? `: ${def.name}` : ': Empty'}`);
      if (def) {
        btn.innerHTML = `<img class="slot-icon" src="${def.icon}" alt="${def.name}" />`;
        btn.addEventListener('click', () => {
          inv.selectedItemId = def.id;
          this.render(world);
        });
      } else {
        btn.disabled = true;
      }

      const lbl = document.createElement('span');
      lbl.className = 'equip-slot-label';
      lbl.textContent = label;
      wrap.append(btn, lbl);
      this.equipGridEl.appendChild(wrap);
    }

    this.statsEl.innerHTML = `
      <div class="stat-row"><span>Vitality</span><strong>${Math.round(world.player.hp)} / ${stats.maxHp}</strong></div>
      <div class="stat-row"><span>Quick Cut</span><strong>${stats.quickCutDamage}</strong></div>
      <div class="stat-row"><span>Heavy Strike</span><strong>${stats.heavyStrikeDamage}</strong></div>
      <div class="stat-row"><span>Sunflasks</span><strong>${world.player.sunflasks} / ${world.player.maxSunflasks}</strong></div>
    `;

    this.satchelTabsEl.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.filter === inv.filter);
    });

    const filtered = inv.satchel.filter((entry) => {
      if (inv.filter === 'all') return true;
      const def = ITEM_CATALOG[entry.itemId];
      return def?.category === inv.filter;
    });

    this.satchelSlotsEl.innerHTML = '';
    for (let i = 0; i < 20; i++) {
      const entry = filtered[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slot-box';
      if (entry) {
        const def = ITEM_CATALOG[entry.itemId];
        if (def) {
          if (inv.selectedItemId === def.id && !isItemEquipped(inv, def.id)) {
            btn.classList.add('selected');
          }
          btn.setAttribute('aria-label', `Satchel: ${def.name} (${entry.qty})`);
          btn.innerHTML = `
            <img class="slot-icon" src="${def.icon}" alt="${def.name}" />
            ${entry.qty > 1 ? `<span class="satchel-qty">${entry.qty}</span>` : ''}
          `;
          btn.addEventListener('click', () => {
            inv.selectedItemId = def.id;
            this.render(world);
          });
        }
      } else {
        btn.disabled = true;
        btn.setAttribute('aria-label', 'Empty satchel slot');
      }
      this.satchelSlotsEl.appendChild(btn);
    }

    this.essenceEl.textContent = `${inv.essence} ESSENCE HELD`;

    const selected = ITEM_CATALOG[inv.selectedItemId] ?? ITEM_CATALOG.iron_longsword;
    const equippedSlot = EQUIP_SLOT_ORDER.find((s) => inv.equipped[s.slot] === selected.id)?.slot;
    const inSatchel = inv.satchel.some((s) => s.itemId === selected.id && s.qty > 0);
    const bonusLines = formatBonuses(selected);

    let actionLabel = '';
    let actionDisabled = false;
    let actionKind: 'stow' | 'equip' | 'heal' | 'none' = 'none';

    if (equippedSlot) {
      actionLabel = 'Stow Item';
      actionKind = 'stow';
    } else if (selected.category === 'equipment' && inSatchel) {
      actionLabel = 'Equip Item';
      actionKind = 'equip';
    } else if (selected.id === 'sunflask') {
      actionLabel = 'Drink Sunflask';
      actionKind = 'heal';
      actionDisabled = world.player.sunflasks <= 0 || world.player.hp >= world.player.maxHp;
    }

    this.inspectEl.innerHTML = `
      <div class="inspect-top">
        <div class="inspect-pedestal">
          <img class="inspect-icon-lg" src="${selected.icon}" alt="${selected.name}" />
        </div>
        <div class="inspect-meta">${selected.rarity} · ${selected.slot ?? selected.category}</div>
        <h3 class="inspect-name">${selected.name}</h3>
        <p class="inspect-desc">${selected.description}</p>
        ${
          bonusLines.length > 0
            ? `<ul class="inspect-bonus-list">${bonusLines.map((line) => `<li>${line}</li>`).join('')}</ul>`
            : ''
        }
        <div class="inspect-lore">${selected.loreNote}</div>
        <div class="inspect-status ${equippedSlot ? 'is-equipped' : ''}">
          ${equippedSlot ? 'Equipped' : inSatchel ? 'In Satchel' : 'Depleted'}
        </div>
      </div>
      <div class="inspect-actions">
        ${
          actionKind !== 'none'
            ? `<button type="button" class="fantasy-btn fantasy-btn-primary" style="width:100%;" data-role="inspect-action" ${actionDisabled ? 'disabled' : ''}>${actionLabel}</button>`
            : ''
        }
      </div>
    `;

    const actBtn = this.inspectEl.querySelector<HTMLButtonElement>('[data-role="inspect-action"]');
    if (actBtn) {
      actBtn.addEventListener('click', () => {
        if (actionKind === 'stow' && equippedSlot) {
          stowSlotAndSync(world, equippedSlot as EquipSlot);
        } else if (actionKind === 'equip') {
          equipItemAndSync(world, selected.id);
        } else if (actionKind === 'heal') {
          useSunflaskInInventory(world);
        }
        this.onChanged();
        this.render(world);
      });
    }
  }
}
