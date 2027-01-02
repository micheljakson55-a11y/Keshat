/**
 * BRAND CONFIG — single source of truth for the product name.
 * Name decided by Abdulrahman on 2027-01-01: كشات / Keshat
 * (كش = check + كشتة = gathering with friends). The majlis soul stays:
 * majlis tables and the default Majlis piece set keep their
 * names — only the product name is Keshat. Rejected: ArbChess (Arbitrum
 * memecoin), plain Shatranj (playshatranj.com, a Persian chess app, and
 * the ancient variant), كش مات (existing Arabic chess-learning site).
 * A search for كشات found no exact chess brand — that is not a legal
 * clearance. Static copies that cannot import TS live in index.html
 * (<title>, boot screen, meta) and public/manifest.webmanifest
 * (name/short_name); keep them in sync with the values here.
 * Everything in the app (header, invite text, document.title, PGN Event)
 * reads from this file via i18n.ts / main.ts.
 */
export const BRAND = {
  nameAr: 'كشات',
  nameEn: 'Keshat',
  taglineAr: 'شطرنج العرب — العب، دردش، وتحدَّ أصحابك',
  taglineEn: 'Arabic social chess — play, chat, challenge your friends',
  // Stage 2 palette (2027-01-02) — keep in sync with the dark tokens
  // in styles.css, index.html boot/meta, and manifest.webmanifest.
  themeColor: '#100D08',
  backgroundColor: '#100D08',
  palette: {
    bg: '#100D08',
    surface: '#24201A',
    surface2: '#302A23',
    green: '#438A61',
    greenBright: '#509B70',
    ivory: '#F1E7D0',
    gold: '#C7A77C',
    copper: '#A36C4C',
  },
} as const;
