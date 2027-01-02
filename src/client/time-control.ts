/**
 * Reusable interactive TimeControlPicker component for كشات (Keshat).
 *
 * Replaces primitive `<select>` dropdowns across Play and Create Table
 * with one shared, keyboard-accessible tile grid grouped strictly by the
 * canonical backend time-control categories (`bullet` / `blitz` / `rapid` / `casual`).
 */

import type { Lang } from './i18n';

export type CanonicalTimeCategory = 'bullet' | 'blitz' | 'rapid' | 'casual';

export interface CanonicalTcPreset {
  index: number;
  minutes: number | null;
  increment: number;
  category: CanonicalTimeCategory;
}

/**
 * Exact canonical presets shared with `src/client/main.ts` TC_PRESETS and
 * validated against `src/shared/clock.ts` category thresholds.
 */
export const CANONICAL_TC_PRESETS: readonly CanonicalTcPreset[] = [
  { index: 0, minutes: 1, increment: 0, category: 'bullet' },
  { index: 1, minutes: 3, increment: 0, category: 'blitz' },
  { index: 2, minutes: 3, increment: 2, category: 'blitz' },
  { index: 3, minutes: 5, increment: 0, category: 'blitz' },
  { index: 4, minutes: 5, increment: 3, category: 'blitz' },
  { index: 5, minutes: 10, increment: 0, category: 'rapid' },
  { index: 6, minutes: 10, increment: 5, category: 'rapid' },
  { index: 7, minutes: null, increment: 0, category: 'casual' },
] as const;

const GROUP_META: ReadonlyArray<{
  id: CanonicalTimeCategory;
  ar: string;
  en: string;
  icon: string;
}> = [
  {
    id: 'bullet',
    ar: 'خاطف',
    en: 'Bullet',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 10-12h-7z"/></svg>',
  },
  {
    id: 'blitz',
    ar: 'سريع',
    en: 'Blitz',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 3h6"/></svg>',
  },
  {
    id: 'rapid',
    ar: 'كلاسيكي قصير',
    en: 'Rapid',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  },
  {
    id: 'casual',
    ar: 'بدون ساعة',
    en: 'Untimed',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8Z"/></svg>',
  },
];

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch));
}

export function isUntimedPresetIndex(index: number): boolean {
  const preset = CANONICAL_TC_PRESETS[index];
  return preset ? preset.minutes === null : false;
}

export function presetCategory(index: number): CanonicalTimeCategory {
  return CANONICAL_TC_PRESETS[index]?.category ?? 'blitz';
}

export interface TimeControlPickerOptions {
  idPrefix: string;
  selectedIndex: number;
  lang: Lang;
  label?: string;
  hideUntimedNote?: boolean;
}

export function renderTimeControlPicker(opts: TimeControlPickerOptions): string {
  const { idPrefix, selectedIndex, lang, label, hideUntimedNote } = opts;
  const untimedSelected = isUntimedPresetIndex(selectedIndex);
  const groupTitle = label ?? (lang === 'ar' ? 'الوقت' : 'Time control');
  const untimedExplain = lang === 'ar'
    ? 'الألعاب بدون ساعة ودّية دائمًا ولا تغيّر التصنيف.'
    : 'Untimed games are always casual and do not affect rating.';

  const groupsHtml = GROUP_META.map((grp) => {
    const items = CANONICAL_TC_PRESETS.filter((p) => p.category === grp.id);
    const tiles = items.map((p) => {
      const selected = p.index === selectedIndex;
      const isUntimed = p.minutes === null;
      const mainText = isUntimed ? '∞' : `${p.minutes}`;
      const subText = isUntimed
        ? (lang === 'ar' ? 'حر' : 'Casual')
        : (p.increment > 0 ? `+${p.increment}` : (lang === 'ar' ? 'د' : 'min'));
      const aria = isUntimed
        ? (lang === 'ar' ? 'بدون ساعة — ودّية' : 'Untimed — casual')
        : `${p.minutes}+${p.increment} (${lang === 'ar' ? grp.ar : grp.en})`;
      return `<button type="button" class="tc-tile${selected ? ' selected' : ''}${isUntimed ? ' untimed' : ''}" `
        + `role="radio" aria-checked="${selected}" aria-label="${escHtml(aria)}" `
        + `tabindex="${selected ? '0' : '-1'}" data-tc-index="${p.index}">`
        + `<span class="tc-main" dir="ltr">${escHtml(mainText)}</span>`
        + `<span class="tc-sub" dir="ltr">${escHtml(subText)}</span>`
        + `</button>`;
    }).join('');
    return `<div class="tc-group tc-cat-${grp.id}">`
      + `<div class="tc-group-head">${grp.icon}<span>${escHtml(lang === 'ar' ? grp.ar : grp.en)}</span></div>`
      + `<div class="tc-group-tiles">${tiles}</div>`
      + `</div>`;
  }).join('');

  return `<div class="tc-picker" id="${escHtml(idPrefix)}" role="radiogroup" aria-label="${escHtml(groupTitle)}">`
    + `<div class="tc-picker-grid">${groupsHtml}</div>`
    + (untimedSelected && !hideUntimedNote
      ? `<p class="tc-untimed-note" role="note">${escHtml(untimedExplain)}</p>`
      : '')
    + `</div>`;
}

export function bindTimeControlPicker(
  root: ParentNode,
  idPrefix: string,
  onSelect: (index: number) => void,
): void {
  const picker = root.querySelector<HTMLElement>(`#${idPrefix}`);
  if (!picker) return;
  const tiles = [...picker.querySelectorAll<HTMLButtonElement>('[data-tc-index]')];
  const activate = (index: number): void => {
    for (const tile of tiles) {
      const isSel = Number(tile.dataset.tcIndex) === index;
      tile.classList.toggle('selected', isSel);
      tile.setAttribute('aria-checked', String(isSel));
      tile.tabIndex = isSel ? 0 : -1;
    }
    onSelect(index);
  };
  tiles.forEach((btn, pos) => {
    btn.addEventListener('click', () => activate(Number(btn.dataset.tcIndex)));
    btn.addEventListener('keydown', (e) => {
      let nextPos = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextPos = (pos + 1) % tiles.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextPos = (pos - 1 + tiles.length) % tiles.length;
      else if (e.key === 'Home') nextPos = 0;
      else if (e.key === 'End') nextPos = tiles.length - 1;
      if (nextPos >= 0) {
        e.preventDefault();
        const target = tiles[nextPos]!;
        target.focus();
        activate(Number(target.dataset.tcIndex));
      }
    });
  });
}
