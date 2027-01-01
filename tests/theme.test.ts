import { describe, expect, it } from 'vitest';
// @ts-ignore - node:fs types unavailable (@types/node not required)
import { readFileSync } from 'node:fs';

const read = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8') as string;

describe('light/dark theme (AI Studio dc009b0 integration)', () => {
  it('defaults to dark, validates stored theme, applies data-theme + meta', () => {
    const main = read('../src/client/main.ts');
    expect(main).toContain("theme: 'dark'");
    expect(main).toContain("if (merged.theme !== 'light' && merged.theme !== 'dark') merged.theme = 'dark';");
    expect(main).toContain('document.documentElement.dataset.theme = theme;');
    expect(main).toContain("segButtons('theme'");
  });

  it('boot script resolves theme before paint (no flash)', () => {
    const html = read('../index.html');
    expect(html).toContain("localStorage.getItem('majlis-chess-settings-v1')");
    expect(html).toContain("document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark';");
    expect(html).toContain('html[data-theme="light"]');
  });

  it('light palette is warm paper with high-contrast ink; board unchanged', () => {
    const css = read('../src/client/styles.css');
    expect(css).toContain(':root[data-theme="light"]');
    expect(css).toContain('--bg: #f5f2eb;');
    expect(css).toContain('--ink: #221e19;');
    // Andalus squares are theme-independent
    expect(css).toContain('.board.style-andalus .sq.light { background: #f0dcba; }');
    expect(css).toContain('.board.style-andalus .sq.dark { background: #a9714a; }');
  });

  it('i18n has appearance strings in Arabic and English', () => {
    const i18n = read('../src/client/i18n.ts');
    expect(i18n).toContain("appearance: 'المظهر'");
    expect(i18n).toContain("appearance: 'Appearance'");
  });
});
