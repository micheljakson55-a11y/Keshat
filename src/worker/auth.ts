/**
 * Identity helpers: display-name/country validation, opaque session tokens
 * (SHA-256 hashed at rest), join codes, and Google ID-token verification.
 *
 * Nothing here trusts client input: names are stripped of control/bidi
 * characters and capped, countries must be ISO alpha-2, and Google tokens
 * are verified against Google's JWKS with RS256 via WebCrypto — never faked.
 */

export const MAX_NAME_CHARS = 40;

// Control chars + bidi overrides/isolates (display-spoofing vectors).
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/**
 * Sanitize a display name: strip control/bidi chars, collapse whitespace,
 * cap at 40 chars (code points, so Arabic/emoji are not split). Returns
 * null when nothing usable remains.
 */
export function sanitizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return [...cleaned].slice(0, MAX_NAME_CHARS).join('').trim() || null;
}

/**
 * Validate a country code's shape: ISO 3166-1 alpha-2 (case-insensitive,
 * stored upper), or ''/null/undefined meaning "no flag".
 * Returns { ok, country }. NOTE: shape validation only — client-supplied
 * countries are never trusted for the stored flag (see countryFromCf).
 */
export function sanitizeCountry(
  raw: unknown,
): { ok: true; country: string | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, country: null };
  if (typeof raw !== 'string') return { ok: false };
  const upper = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return { ok: false };
  return { ok: true, country: upper };
}

/**
 * Automatic country from Cloudflare's request.cf.country — the ONLY source
 * trusted for a user's flag. Returns the upper-case ISO alpha-2 code, or
 * null when cf is absent/invalid or reports a non-country value
 * ('XX' = unknown, 'T1' = Tor exit node). A null result means "keep
 * whatever is stored", never "clear the flag".
 */
export function countryFromCf(cf: unknown): string | null {
  if (!cf || typeof cf !== 'object') return null;
  const raw = (cf as { country?: unknown }).country;
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return null;
  if (upper === 'XX' || upper === 'T1') return null;
  return upper;
}

/* ------------------------------------------------------------------ */
/* Tokens & codes                                                      */
/* ------------------------------------------------------------------ */

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Opaque session token: 256 bits of crypto entropy, shown to client once. */
export function generateToken(): string {
  return `ksh_${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

/** SHA-256 hex — the only form of a token ever stored. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Unambiguous alphabet: no 0/O, 1/I/L — codes get read aloud / typed from chat.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Short human join code, e.g. "K7QX2M" (6 chars ≈ 30 bits of entropy). */
export function generateTableCode(length = 6): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** Random seat choice for seat:'random' / quickmatch host. */
export function randomSeat(): 'white' | 'black' {
  return crypto.getRandomValues(new Uint8Array(1))[0] % 2 === 0 ? 'white' : 'black';
}

/* ------------------------------------------------------------------ */
/* Google ID token verification                                        */
/* ------------------------------------------------------------------ */

export interface GoogleProfile {
  sub: string;
  email: string | null;
  name: string | null;
  picture: string | null;
}

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

interface JwksCache {
  keys: Map<string, JsonWebKey>;
  expiresAt: number;
}
let jwksCache: JwksCache | null = null;

function base64UrlDecode(segment: string): Uint8Array {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function fetchJwks(
  fetchFn: typeof fetch,
  forceRefresh: boolean,
): Promise<Map<string, JsonWebKey>> {
  const now = Date.now();
  if (!forceRefresh && jwksCache && jwksCache.expiresAt > now) return jwksCache.keys;
  const response = await fetchFn(GOOGLE_JWKS_URL);
  if (!response.ok) throw new Error(`JWKS fetch failed: ${response.status}`);
  const body = (await response.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const keys = new Map<string, JsonWebKey>();
  for (const key of body.keys ?? []) {
    if (key.kid) keys.set(key.kid, key);
  }
  // Honour Cache-Control max-age when present; default 1h. Only cache the
  // real Google fetch — an injected fetchFn (tests) must not poison it.
  if (fetchFn === fetch) {
    const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '');
    jwksCache = { keys, expiresAt: now + (maxAge ? Number(maxAge[1]) * 1000 : 3_600_000) };
  }
  return keys;
}

/**
 * Verify a Google ID token (JWT) properly:
 *  - alg must be RS256, kid must resolve in Google's JWKS (one forced
 *    refresh on unknown kid, for key rotation)
 *  - RSASSA-PKCS1-v1_5 / SHA-256 signature via WebCrypto
 *  - iss ∈ Google issuers, aud == our client id, exp in the future,
 *    iat not implausibly in the future, sub present
 * Returns the profile, or null for any verification failure.
 */
export async function verifyGoogleIdToken(
  credential: string,
  clientId: string,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<GoogleProfile | null> {
  try {
    const parts = credential.split('.');
    if (parts.length !== 3) return null;
    const [headerSeg, payloadSeg, signatureSeg] = parts as [string, string, string];
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerSeg))) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;

    let keys = await fetchJwks(fetchFn, false);
    let jwk = keys.get(header.kid);
    if (!jwk) {
      keys = await fetchJwks(fetchFn, true);
      jwk = keys.get(header.kid);
    }
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64UrlDecode(signatureSeg) as BufferSource,
      new TextEncoder().encode(`${headerSeg}.${payloadSeg}`) as BufferSource,
    );
    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadSeg))) as {
      iss?: string;
      aud?: string | string[];
      exp?: number;
      iat?: number;
      sub?: string;
      email?: string;
      name?: string;
      picture?: string;
    };
    const nowSec = Math.floor(nowMs / 1000);
    if (!payload.iss || !GOOGLE_ISSUERS.has(payload.iss)) return null;
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audiences.includes(clientId)) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;

    return {
      sub: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : null,
      name: typeof payload.name === 'string' ? payload.name : null,
      picture: typeof payload.picture === 'string' ? payload.picture : null,
    };
  } catch {
    return null;
  }
}
