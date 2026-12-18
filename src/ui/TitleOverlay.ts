export function createTitleOverlay(onStart: () => void): {
  el: HTMLElement;
  setVisible: (visible: boolean) => void;
} {
  const el = document.createElement('section');
  el.className = 'title-overlay';
  el.setAttribute('aria-label', 'Title Screen');

  el.innerHTML = `
    <div class="title-top-kicker">Chapter I · The Sunlit Courtyard</div>
    <div class="title-hero">
      <svg width="68" height="48" viewBox="0 0 74 54" aria-hidden="true">
        <circle cx="37" cy="27" r="13" fill="none" stroke="#e0c382" stroke-width="2" />
        <circle cx="37" cy="27" r="4.5" fill="#e0c382" />
        <path d="M37 4 L37 11 M37 43 L37 50 M14 27 L21 27 M53 27 L60 27 M21 11 L26 16 M48 38 L53 43 M53 11 L48 16 M26 38 L21 43" stroke="#a88a4d" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <h1 class="title-heading">THORNWAKE</h1>
      <p class="title-sub">Cross the sunlit flagstones, defeat the Horned Sentinel, and kindle Pilgrim's Rest.</p>
      <button type="button" class="fantasy-btn fantasy-btn-primary title-cta" data-start="true">
        Begin Pilgrimage
      </button>
    </div>
    <div class="title-hints">
      Touch: Floating Left Stick Move · Right Arc Strike, Dodge, Guard, Parry & Sunflask · Keyboard: WASD Move · J/K Strike · Shift Block · Space Dodge · Q Parry · R Heal · E Interact
    </div>
  `;

  const btn = el.querySelector<HTMLButtonElement>('[data-start="true"]')!;
  btn.addEventListener('click', () => {
    btn.blur();
    onStart();
  });

  return {
    el,
    setVisible(visible: boolean) {
      el.style.display = visible ? 'flex' : 'none';
    },
  };
}
