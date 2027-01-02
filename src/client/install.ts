/**
 * Keshat PWA install logic — pure detection + beforeinstallprompt capture.
 *
 * DOM-light like navigation.ts: detectors accept either a plain
 * environment snapshot or a window-like object, so tests need no jsdom
 * and main.ts just passes `window`. The coordinator owns the UI (banner /
 * iOS guide sheet); this module decides whether to show it and runs the
 * native prompt when there is one.
 *
 * Platform facts this encodes:
 * - Chromium (Android/desktop) fires `beforeinstallprompt` when the app
 *   is installable; the deferred event is single-use.
 * - iOS/iPadOS Safari never fires it — install is manual
 *   (Share → Add to Home Screen), so iOS needs a guide instead.
 * - Already-installed apps run standalone: `display-mode: standalone`
 *   (Chromium) or `navigator.standalone` (iOS). Never prompt there.
 * - Desktop is excluded from install prompts by product decision:
 *   Keshat pushes install on phones/tablets only.
 */

export interface InstallEnv {
  userAgent: string;
  /** navigator.platform, e.g. 'iPhone', 'MacIntel', 'Win32'. */
  platform?: string;
  maxTouchPoints?: number;
  innerWidth?: number;
  /** matchMedia('(pointer: coarse)').matches */
  coarsePointer?: boolean;
  /** matchMedia('(display-mode: standalone)').matches */
  standaloneDisplay?: boolean;
  /** iOS-only navigator.standalone. */
  navigatorStandalone?: boolean;
}

export interface InstallWindowLike {
  navigator: {
    userAgent: string;
    platform?: string;
    maxTouchPoints?: number;
    standalone?: boolean;
  };
  innerWidth?: number;
  matchMedia?: (query: string) => { matches: boolean };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addEventListener(type: string, listener: (event: any) => void): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  removeEventListener(type: string, listener: (event: any) => void): void;
}

const isWindowLike = (v: InstallEnv | InstallWindowLike): v is InstallWindowLike =>
  typeof (v as InstallWindowLike).navigator === 'object'
  && (v as InstallWindowLike).navigator !== null;

/** Normalise a window-like object (or pass an env snapshot through). */
export function installEnvFrom(input: InstallEnv | InstallWindowLike): InstallEnv {
  if (!isWindowLike(input)) return input;
  const match = (query: string): boolean => {
    try { return Boolean(input.matchMedia?.(query).matches); } catch { return false; }
  };
  return {
    userAgent: input.navigator.userAgent ?? '',
    platform: input.navigator.platform,
    maxTouchPoints: input.navigator.maxTouchPoints,
    innerWidth: input.innerWidth,
    coarsePointer: match('(pointer: coarse)'),
    standaloneDisplay: match('(display-mode: standalone)'),
    navigatorStandalone: input.navigator.standalone === true,
  };
}

/* ------------------------------------------------------------------ */
/* Pure detection                                                      */
/* ------------------------------------------------------------------ */

export type InstallPlatform = 'ios' | 'android' | 'desktop' | 'other';

/**
 * iPhone/iPod/iPad, including iPadOS 13+ which masquerades as a Mac
 * (MacIntel platform + multi-touch gives it away).
 */
export function isIOS(input: InstallEnv | InstallWindowLike): boolean {
  const env = installEnvFrom(input);
  if (/iPhone|iPad|iPod/i.test(env.userAgent)) return true;
  if (/iPhone|iPad|iPod/i.test(env.platform ?? '')) return true;
  return env.platform === 'MacIntel' && (env.maxTouchPoints ?? 0) > 1;
}

export function isAndroid(input: InstallEnv | InstallWindowLike): boolean {
  return /Android/i.test(installEnvFrom(input).userAgent);
}

const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile|Tablet|Silk|Kindle|PlayBook|BlackBerry|webOS|Opera Mini|IEMobile/i;
const DESKTOP_UA = /Windows NT|Macintosh|CrOS|X11|Linux x86_64|Linux i686/i;

/**
 * Phone or tablet? Explicit mobile/tablet UA wins; explicit desktop UA
 * loses even on a touch laptop or a narrow window (desktop excluded).
 * For unknown UAs, coarse touch on a ≤1024px viewport counts as mobile.
 * iPadOS-as-Mac is caught by isIOS before the desktop exclusion.
 */
export function isMobileOrTablet(input: InstallEnv | InstallWindowLike): boolean {
  const env = installEnvFrom(input);
  if (isIOS(env)) return true;
  if (MOBILE_UA.test(env.userAgent)) return true;
  if (DESKTOP_UA.test(env.userAgent)) return false;
  const touch = env.coarsePointer === true || (env.maxTouchPoints ?? 0) > 0;
  const width = env.innerWidth;
  return touch && width !== undefined && width <= 1024;
}

/** Running as an installed app (home-screen launch), not in a browser tab. */
export function isStandalone(input: InstallEnv | InstallWindowLike): boolean {
  const env = installEnvFrom(input);
  return env.standaloneDisplay === true || env.navigatorStandalone === true;
}

export function installPlatform(input: InstallEnv | InstallWindowLike): InstallPlatform {
  const env = installEnvFrom(input);
  if (isIOS(env)) return 'ios';
  if (isAndroid(env)) return 'android';
  if (!isMobileOrTablet(env)) return 'desktop';
  return 'other';
}

export interface InstallEnvironment {
  platform: InstallPlatform;
  isIOS: boolean;
  isAndroid: boolean;
  isMobileOrTablet: boolean;
  isStandalone: boolean;
}

export function detectInstallEnvironment(
  input: InstallEnv | InstallWindowLike,
): InstallEnvironment {
  const env = installEnvFrom(input);
  return {
    platform: installPlatform(env),
    isIOS: isIOS(env),
    isAndroid: isAndroid(env),
    isMobileOrTablet: isMobileOrTablet(env),
    isStandalone: isStandalone(env),
  };
}

/* ------------------------------------------------------------------ */
/* Show-the-install-UI decision                                        */
/* ------------------------------------------------------------------ */

export type InstallUiKind = 'native-prompt' | 'ios-guide' | 'none';

export interface InstallDecision {
  /** Show install UI at all? */
  show: boolean;
  kind: InstallUiKind;
  reason:
    | 'prompt-available'
    | 'ios-manual-install'
    | 'already-installed'
    | 'desktop-excluded'
    | 'prompt-unavailable'
    | 'dismissed-recently';
}

export interface InstallDecisionOptions {
  /** A deferred beforeinstallprompt event is captured and unused. */
  hasDeferredPrompt?: boolean;
  /** When the user last dismissed the prompt/banner (epoch ms). */
  dismissedAtMs?: number | null;
  /** Do not re-show within this long after a dismissal. Default 7 days. */
  dismissalCooldownMs?: number;
  nowMs?: number;
}

export const DEFAULT_DISMISSAL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Decide the install UI: native prompt when Chromium offered one, the
 * manual guide on iOS (which never offers one), nothing when already
 * installed, on desktop, while a dismissal is fresh, or on mobile
 * browsers that have not (yet) offered a prompt.
 */
export function getInstallDecision(
  input: InstallEnv | InstallWindowLike,
  options: InstallDecisionOptions = {},
): InstallDecision {
  const env = detectInstallEnvironment(input);
  if (env.isStandalone) return { show: false, kind: 'none', reason: 'already-installed' };
  if (!env.isMobileOrTablet) return { show: false, kind: 'none', reason: 'desktop-excluded' };

  const cooldown = options.dismissalCooldownMs ?? DEFAULT_DISMISSAL_COOLDOWN_MS;
  if (
    options.dismissedAtMs !== null && options.dismissedAtMs !== undefined
    && cooldown > 0
    && (options.nowMs ?? Date.now()) - options.dismissedAtMs < cooldown
  ) {
    return { show: false, kind: 'none', reason: 'dismissed-recently' };
  }

  if (options.hasDeferredPrompt) {
    return { show: true, kind: 'native-prompt', reason: 'prompt-available' };
  }
  if (env.isIOS) return { show: true, kind: 'ios-guide', reason: 'ios-manual-install' };
  return { show: false, kind: 'none', reason: 'prompt-unavailable' };
}

/** True when the iOS "Share → Add to Home Screen" guide should be offered. */
export function iosGuideNeeded(
  input: InstallEnv | InstallWindowLike,
  options: InstallDecisionOptions = {},
): boolean {
  return getInstallDecision(input, options).kind === 'ios-guide';
}

/* ------------------------------------------------------------------ */
/* beforeinstallprompt capture + prompt flow                           */
/* ------------------------------------------------------------------ */

export interface BeforeInstallPromptEventLike {
  preventDefault(): void;
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export type PromptInstallResult =
  | 'accepted'
  | 'dismissed'
  | 'unavailable'
  | 'already-installed';

export interface InstallManagerOptions {
  /** Fired whenever eligibility may have changed (prompt captured, installed, dismissed). */
  onChange?: (decision: InstallDecision) => void;
  dismissalCooldownMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

export interface InstallManager {
  environment(): InstallEnvironment;
  decision(): InstallDecision;
  /** A captured, unused beforeinstallprompt is ready. */
  canPrompt(): boolean;
  /** The app was installed during this session (appinstalled / accepted). */
  isInstalled(): boolean;
  /** Epoch ms of the last dismissal this session, or null. */
  dismissedAtMs(): number | null;
  /**
   * Run the native install prompt. The deferred event is single-use and
   * is consumed whatever the outcome; a dismissal starts the cooldown.
   * Resolves 'unavailable' when no prompt was captured (e.g. iOS — show
   * the guide instead) and 'already-installed' when standalone/installed.
   * Never rejects: prompt errors resolve as 'dismissed'.
   */
  promptInstall(): Promise<PromptInstallResult>;
  /** Record a banner dismissal without a native prompt (starts cooldown). */
  dismiss(): void;
  destroy(): void;
}

export function createInstallManager(
  win: InstallWindowLike,
  options: InstallManagerOptions = {},
): InstallManager {
  const now = options.now ?? Date.now;
  let deferred: BeforeInstallPromptEventLike | null = null;
  let installed = false;
  let dismissedAt: number | null = null;
  let destroyed = false;

  const decision = (): InstallDecision => getInstallDecision(win, {
    hasDeferredPrompt: deferred !== null && !installed,
    dismissedAtMs: dismissedAt,
    dismissalCooldownMs: options.dismissalCooldownMs,
    nowMs: now(),
  });
  const notify = (): void => {
    if (!destroyed) options.onChange?.(decision());
  };

  const onBeforeInstallPrompt = (event: BeforeInstallPromptEventLike): void => {
    // Stop Chromium's mini-infobar; we show our own UI on our terms.
    try { event.preventDefault(); } catch { /* ignore */ }
    deferred = event;
    notify();
  };
  const onAppInstalled = (): void => {
    installed = true;
    deferred = null;
    notify();
  };

  try {
    win.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    win.addEventListener('appinstalled', onAppInstalled);
  } catch { /* no events — decision() still works (iOS guide path) */ }

  return {
    environment: () => detectInstallEnvironment(win),
    decision,
    canPrompt: () => deferred !== null && !installed && !isStandalone(win),
    isInstalled: () => installed || isStandalone(win),
    dismissedAtMs: () => dismissedAt,

    async promptInstall(): Promise<PromptInstallResult> {
      if (installed || isStandalone(win)) return 'already-installed';
      const event = deferred;
      if (!event) return 'unavailable';
      deferred = null; // single-use, consumed even if prompt() throws
      try {
        await event.prompt();
        const choice = await event.userChoice;
        if (choice.outcome === 'accepted') {
          installed = true;
          notify();
          return 'accepted';
        }
        dismissedAt = now();
        notify();
        return 'dismissed';
      } catch {
        dismissedAt = now();
        notify();
        return 'dismissed';
      }
    },

    dismiss(): void {
      dismissedAt = now();
      notify();
    },

    destroy(): void {
      destroyed = true;
      try {
        win.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
        win.removeEventListener('appinstalled', onAppInstalled);
      } catch { /* ignore */ }
    },
  };
}
