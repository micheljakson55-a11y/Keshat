/**
 * Country flags beside player names.
 *
 * Flags are bundled SVGs from flag-icons (MIT licence, see
 * docs/LICENSES.md) — never flag emoji (Windows renders those as bare
 * letters) and never hotlinked (the PWA must work offline). Each flag is
 * a lazy chunk loaded only when a player actually shows that flag, so
 * the main bundle stays small; the service worker runtime-caches it
 * after first use.
 *
 * Country names come from Intl.DisplayNames in the UI language, so the
 * picker is fully Arabic in Arabic mode with no hand-maintained list.
 */

const flagLoaders = import.meta.glob<string>(
  '../../node_modules/flag-icons/flags/4x3/*.svg',
  { query: '?raw', import: 'default' },
);
const flagCache = new Map<string, string>();

/** Arab countries first (picker order), then the rest of the world. */
export const ARAB_COUNTRIES = [
  'SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'YE', 'IQ', 'SY', 'LB', 'JO', 'PS',
  'EG', 'LY', 'TN', 'DZ', 'MA', 'SD', 'MR', 'SO', 'DJ', 'KM',
] as const;

const ALL_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
  'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

export function isCountryCode(v: unknown): v is string {
  return typeof v === 'string' && ALL_CODES.includes(v);
}

export function countryName(code: string, lang: 'ar' | 'en'): string {
  try {
    return new Intl.DisplayNames([lang === 'ar' ? 'ar' : 'en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Picker order: Arab countries first, then the rest by localized name. */
export function pickerCountries(lang: 'ar' | 'en'): { code: string; name: string }[] {
  const arab = new Set<string>(ARAB_COUNTRIES);
  const head = ARAB_COUNTRIES.map((code) => ({ code, name: countryName(code, lang) }));
  const rest = ALL_CODES
    .filter((code) => !arab.has(code))
    .map((code) => ({ code, name: countryName(code, lang) }))
    .sort((a, b) => a.name.localeCompare(b.name, lang === 'ar' ? 'ar' : 'en'));
  return [...head, ...rest];
}

/**
 * Flag placeholder HTML for a country code ('' when none chosen).
 * Call hydrateFlags() after inserting into the DOM.
 */
export function flagHtml(code: string | null | undefined, lang: 'ar' | 'en'): string {
  if (!code || !isCountryCode(code)) return '';
  const name = countryName(code, lang);
  return `<span class="flag" data-flag="${code}" role="img" aria-label="${name}" title="${name}"></span>`;
}

/** Load and inject SVG flags into every [data-flag] placeholder. */
export function hydrateFlags(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-flag]:not([data-flag-done])').forEach((el) => {
    const code = el.dataset.flag ?? '';
    el.dataset.flagDone = '1';
    const cached = flagCache.get(code);
    if (cached) {
      el.innerHTML = cached;
      return;
    }
    const loader = flagLoaders[`../../node_modules/flag-icons/flags/4x3/${code.toLowerCase()}.svg`];
    if (!loader) return;
    void loader().then((svg) => {
      flagCache.set(code, svg);
      document.querySelectorAll<HTMLElement>(`[data-flag="${code}"]`).forEach((x) => {
        x.innerHTML = svg;
      });
    }).catch(() => { /* flag is decorative; name still shows */ });
  });
}
