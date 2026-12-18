import { getQuestCompletedCount } from '../sim/simulation';
import type { SimWorld } from '../sim/types';

export class EndModal {
  public readonly el: HTMLElement;
  private readonly modalCard: HTMLElement;
  private readonly kickerEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly footerEl: HTMLElement;
  private onContinueExploring: () => void;
  private onRestart: () => void;

  constructor(sliceMode: 'round' | 'stretch', onContinueExploring: () => void, onRestart: () => void) {
    this.onContinueExploring = onContinueExploring;
    this.onRestart = onRestart;

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.style.display = 'none';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Chapter Outcome');

    this.el.innerHTML = `
      <div class="ornate-modal ornate-modal-narrow" data-slice-mode="${sliceMode}">
        <img class="modal-medallion" src="/assets/ui/frame-medallion.png" alt="" />
        <div class="modal-header">
          <div class="modal-kicker" data-role="end-kicker">Chapter Complete</div>
          <h2 class="modal-title" data-role="end-title">The Weald Awakens</h2>
        </div>
        <div class="modal-scroll-body" data-role="end-body"></div>
        <div class="modal-footer" data-role="end-footer"></div>
      </div>
    `;

    this.modalCard = this.el.querySelector('.ornate-modal')!;
    this.kickerEl = this.el.querySelector('[data-role="end-kicker"]')!;
    this.titleEl = this.el.querySelector('[data-role="end-title"]')!;
    this.bodyEl = this.el.querySelector('[data-role="end-body"]')!;
    this.footerEl = this.el.querySelector('[data-role="end-footer"]')!;
  }

  public setSliceMode(mode: 'round' | 'stretch'): void {
    this.modalCard.dataset.sliceMode = mode;
  }

  public setVisible(visible: boolean, world?: SimWorld): void {
    this.el.style.display = visible ? 'flex' : 'none';
    if (!visible || !world) return;

    const isVictory = world.mode === 'victory';
    this.kickerEl.textContent = isVictory ? 'Chapter I Complete' : 'Fallen in the Courtyard';
    this.titleEl.textContent = isVictory ? 'The Weald Awakens' : 'Ash Returns to Stone';

    const mins = Math.floor(world.stats.elapsedTime / 60);
    const secs = Math.floor(world.stats.elapsedTime % 60);
    const timeFormatted = `${mins}:${secs.toString().padStart(2, '0')}`;

    if (isVictory) {
      this.bodyEl.innerHTML = `
        <p class="end-summary">
          The Horned Sentinel lies silent, Pilgrim's Rest burns bright, and the Fallen Sun Crest rests in your satchel.
        </p>
        <div class="stats-table end-stats">
          <div class="stat-row"><span>Objectives Completed</span><strong>${getQuestCompletedCount(world)} / 3</strong></div>
          <div class="stat-row"><span>Essence Gathered</span><strong>${world.inventory.essence}</strong></div>
          <div class="stat-row"><span>Clear Time</span><strong>${timeFormatted}</strong></div>
          <div class="stat-row"><span>Parries Landed</span><strong>${world.stats.parriesLanded}</strong></div>
          <div class="stat-row"><span>Damage Taken</span><strong>${world.stats.damageTaken}</strong></div>
        </div>
      `;
      this.footerEl.innerHTML = `
        <button type="button" class="fantasy-btn" data-action="explore">Continue Exploring</button>
        <button type="button" class="fantasy-btn fantasy-btn-primary" data-start="true">Begin Anew</button>
      `;
      this.footerEl.querySelector('[data-action="explore"]')?.addEventListener('click', () => {
        this.onContinueExploring();
      });
      this.footerEl.querySelector('[data-start="true"]')?.addEventListener('click', () => {
        this.onRestart();
      });
    } else {
      this.bodyEl.innerHTML = `
        <p class="end-summary">
          The Sentinel broke your guard, and dawnlight still lingers along the pilgrim road.
        </p>
        <div class="stats-table end-stats">
          <div class="stat-row"><span>Sentinel Vitality Remaining</span><strong>${Math.round(world.boss.hp)} / ${world.boss.maxHp}</strong></div>
          <div class="stat-row"><span>Objectives Completed</span><strong>${getQuestCompletedCount(world)} / 3</strong></div>
          <div class="stat-row"><span>Essence Held</span><strong>${world.inventory.essence}</strong></div>
        </div>
      `;
      this.footerEl.innerHTML = `
        <button type="button" class="fantasy-btn fantasy-btn-primary" data-start="true">Rise at Courtyard</button>
      `;
      this.footerEl.querySelector('[data-start="true"]')?.addEventListener('click', () => {
        this.onRestart();
      });
    }
  }
}
