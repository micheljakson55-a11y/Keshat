import { describe, expect, it } from 'vitest';
// @ts-ignore - node:fs types unavailable (@types/node not required)
import { readFileSync } from 'node:fs';
import { BRAND } from '../src/client/brand';
import {
  DEFAULT_PIECE_SET,
  PIECE_SETS,
  isPieceSetId,
  pieceSvg,
} from '../src/client/pieces';
import type { Color, PieceSymbol } from 'chess.js';

const read = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8') as string;

const TYPES: PieceSymbol[] = ['k', 'q', 'r', 'b', 'n', 'p'];
const COLORS: Color[] = ['w', 'b'];

// Stage 2 palette (brief 2027-01-02)
const PALETTE = [
  '#100D08', // bg
  '#24201A', // surface
  '#302A23', // surface-2
  '#438A61', // green
  '#509B70', // green bright
  '#F1E7D0', // ivory
  '#C7A77C', // gold
  '#A36C4C', // copper
];

describe('Stage 2 brand palette', () => {
  it('brand.ts carries the palette and theme colours', () => {
    expect(BRAND.themeColor).toBe('#100D08');
    expect(BRAND.backgroundColor).toBe('#100D08');
    expect(Object.values(BRAND.palette)).toEqual(
      expect.arrayContaining(PALETTE),
    );
  });

  it('dark theme variables use every palette hex; light theme survives', () => {
    const css = read('../src/client/styles.css');
    const dark = css.slice(
      css.indexOf(':root[data-theme="dark"]'),
      css.indexOf(':root[data-theme="light"]'),
    );
    for (const hex of PALETTE) {
      expect(dark.toUpperCase()).toContain(hex);
    }
    expect(dark).toContain('--bg: #100D08;');
    expect(dark).toContain('--surface: #24201A;');
    expect(dark).toContain('--surface-2: #302A23;');
    expect(dark).toContain('--text: #F1E7D0;');
    // Light theme still defined and untouched in spirit
    expect(css).toContain(':root[data-theme="light"]');
    expect(css).toContain('--bg: #f5f2eb;');
    expect(css).toContain('--text: #221e19;');
  });

  it('index.html boot/meta and manifest match the palette bg', () => {
    const html = read('../index.html');
    expect(html).toContain('<meta name="theme-color" content="#100D08" />');
    expect(html).toContain('background:#100D08;color:#F1E7D0');
    expect(html).not.toContain('#161512');
    const manifest = JSON.parse(read('../public/manifest.webmanifest')) as {
      theme_color: string;
      background_color: string;
      short_name: string;
    };
    expect(manifest.theme_color).toBe('#100D08');
    expect(manifest.background_color).toBe('#100D08');
    expect(manifest.short_name).toBe('كشات');
  });

  it('header centres the brand, styles the install slot, nav has 5 items', () => {
    const css = read('../src/client/styles.css');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);');
    expect(css).toMatch(/\.brand \{\s+grid-column: 2;\s+justify-self: center;/);
    expect(css).toContain('.install-btn {');
    expect(css).toContain('.install-btn[hidden]');
    expect(css).toContain('grid-template-columns: repeat(5, minmax(0, 1fr));');
    expect(css).toContain('grid-template-rows: repeat(5, 76px);');
    // Logo tile: ivory + gold ring so the black half stays readable
    expect(css).toMatch(/\.brand \.mark \{[^}]*background: var\(--ivory\);/s);
    expect(css).toMatch(/\.brand \.mark \{[^}]*border: 1\.5px solid var\(--gold\);/s);
  });

  it('component CSS exists for exp selector, avatar, lobby, modal, academy', () => {
    const css = read('../src/client/styles.css');
    for (const sel of [
      '.exp-options', '.exp-option', '.exp-option.active',
      '.default-avatar', '.default-avatar img',
      '.tables-lobby', '.tables-lobby .table-card', '.create-modal',
      '.academy', '.puzzle-card', '.puzzle-board', '.puzzle-status',
      '.puzzle-actions', '.opening-list', '.opening-item', '.opening-card',
      '.opening-name', '.opening-moves', '.opening-detail',
    ]) {
      expect(css).toContain(sel);
    }
  });
});

describe('Stage 2 default piece set', () => {
  it('default set exists, is majlis, and other sets are preserved', () => {
    expect(DEFAULT_PIECE_SET).toBe('majlis');
    expect(PIECE_SETS.map((s) => s.id)).toEqual([
      'majlis', 'andalus', 'desert', 'minimal',
    ]);
    for (const set of PIECE_SETS) expect(isPieceSetId(set.id)).toBe(true);
    expect(isPieceSetId('nope')).toBe(false);
  });

  it('all 6 pieces render as SVG in both colours, all distinct', () => {
    const seen = new Set<string>();
    for (const color of COLORS) {
      for (const type of TYPES) {
        const svg = pieceSvg(DEFAULT_PIECE_SET, color, type);
        expect(svg).toContain('<svg class="pc-svg" viewBox="0 0 100 100"');
        expect(svg).toContain(`data-piece="${color}${type}"`);
        expect(svg).toContain('</svg>');
        seen.add(svg);
      }
    }
    expect(seen.size).toBe(12);
    // Every preserved set still renders every piece too
    for (const set of PIECE_SETS) {
      for (const color of COLORS) {
        for (const type of TYPES) {
          expect(pieceSvg(set.id, color, type)).toContain('<svg');
        }
      }
    }
  });

  it('default set is ivory vs dark grey with no gold/brass outline', () => {
    const white = pieceSvg('majlis', 'w', 'k');
    const black = pieceSvg('majlis', 'b', 'k');
    expect(white).toContain('#F1E7D0');
    expect(black).toContain('#3C3C3A');
    for (const color of COLORS) {
      for (const type of TYPES) {
        const svg = pieceSvg('majlis', color, type).toLowerCase();
        expect(svg).not.toContain('#c7a77c'); // gold
        expect(svg).not.toContain('#a36c4c'); // copper
      }
    }
  });

  it('no cross anywhere: king has an orb finial, bishop a slit + ball', () => {
    const src = read('../src/client/pieces.ts');
    expect(src).toContain('NO cross anywhere');
    // No plus/cross glyph or cross-named path in any rendered piece
    for (const set of PIECE_SETS) {
      for (const color of COLORS) {
        for (const type of TYPES) {
          const svg = pieceSvg(set.id, color, type);
          expect(svg).not.toMatch(/cross|✚|✝|†/i);
        }
      }
    }
    // King: single centred orb finial above the crown
    expect(pieceSvg('majlis', 'w', 'k')).toContain('<circle cx="50" cy="15.5" r="6"');
    // Queen: five coronet orbs
    const queen = pieceSvg('majlis', 'w', 'q');
    expect(queen.match(/<circle/g)?.length).toBe(5);
    // Bishop: curved slit stroke + small top ball, widest flat base
    const bishop = pieceSvg('majlis', 'b', 'b');
    expect(bishop).toContain('stroke-width="6"');
    expect(bishop).toContain('<circle cx="50" cy="12.5" r="4.6"');
    expect(bishop).toContain('M15 90 L85 90');
    // Pawn: ball on dome
    expect(pieceSvg('majlis', 'w', 'p')).toContain('<circle cx="50" cy="30" r="12.5"');
  });
});
