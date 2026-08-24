// timers.js — duration detection and the timer engine.
//
// The load-bearing decision: a timer stores an absolute `endsAt` timestamp and
// every render derives the remaining time from `endsAt - Date.now()`. Nothing
// counts down. That is what makes a timer survive a sleeping phone, a
// throttled background tab, and a full page reload.

const STORAGE_KEY = 'timers:v1';
const TICK_MS = 250;

// A digit is required, so "350°F" and "a few minutes" never match, while
// "2-3 minutes", "about 1 minute" and "30 seconds" do.
const DURATION = /\b(?:about\s+|around\s+|roughly\s+)?(\d+)(?:\s*(?:[-–—]|to)\s*(\d+))?\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/gi;

const UNIT_MS = { s: 1000, m: 60000, h: 3600000 };

function unitKey(word) {
  const w = word.toLowerCase();
  if (w.startsWith('s')) return 's';
  if (w.startsWith('h')) return 'h';
  return 'm';
}

function shortUnit(key, plural) {
  const names = { s: 'sec', m: 'min', h: 'hr' };
  return names[key] + (plural && key !== 'm' ? 's' : '');
}

/**
 * Every duration mentioned in a step.
 *
 * A range offers the upper bound -- the cook can always stop early, but a
 * timer that fires too soon is just noise.
 */
export function detectDurations(text) {
  const found = [];
  DURATION.lastIndex = 0;

  for (const m of String(text).matchAll(DURATION)) {
    const key = unitKey(m[3]);
    const low = Number(m[1]);
    const high = m[2] ? Number(m[2]) : null;
    const value = high ?? low;
    if (!value) continue;

    found.push({
      ms: value * UNIT_MS[key],
      label: high ? `${low}–${high} ${shortUnit(key, true)}` : `${low} ${shortUnit(key, low !== 1)}`,
    });
  }
  return found;
}

/** `<!-- timer: 3m -->`, also accepting `90s`, `1h30m`, or a bare `45`. */
export function parseTimerAnnotation(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;

  if (/^\d+$/.test(text)) return Number(text) * UNIT_MS.m;

  let total = 0;
  let matched = false;
  for (const m of text.matchAll(/(\d+)\s*(h|hr|hours?|m|min|minutes?|s|sec|seconds?)/g)) {
    total += Number(m[1]) * UNIT_MS[unitKey(m[2])];
    matched = true;
  }
  return matched && total > 0 ? total : null;
}

/** A human label for a duration that came from an annotation, not from prose. */
export function formatDurationLabel(ms) {
  const totalMinutes = Math.round(ms / 60000);
  if (ms < 60000) return `${Math.round(ms / 1000)} secs`;
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m ? `${h} hr ${m} min` : `${h} hr${h === 1 ? '' : 's'}`;
}

/** mm:ss, or h:mm:ss once there is an hour on the clock. */
export function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatElapsed(ms) {
  const mins = Math.round(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs} hr${hrs === 1 ? '' : 's'} ago`;
}

// --------------------------------------------------------------------------
// audio
// --------------------------------------------------------------------------

let audioContext = null;

/**
 * Must be called from inside a user gesture. Safari will not let an
 * AudioContext start otherwise, and a timer that cannot make noise is
 * not much of a timer.
 */
export function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioContext) audioContext = new Ctx();
    if (audioContext.state === 'suspended') audioContext.resume();

    // A silent buffer is what actually satisfies iOS.
    const buffer = audioContext.createBuffer(1, 1, 22050);
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContext.destination);
    source.start(0);
  } catch {
    /* no audio available; the visual alarm still fires */
  }
}

function beep() {
  if (!audioContext) return;
  try {
    if (audioContext.state === 'suspended') audioContext.resume();
    const now = audioContext.currentTime;
    // Three short tones rather than one long one -- easier to hear over a fan.
    for (let i = 0; i < 3; i += 1) {
      const at = now + i * 0.28;
      const osc = audioContext.createOscillator();
      const gain = audioContext.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
      osc.connect(gain).connect(audioContext.destination);
      osc.start(at);
      osc.stop(at + 0.24);
    }
  } catch {
    /* ignore */
  }
}

// --------------------------------------------------------------------------
// screen wake lock
// --------------------------------------------------------------------------

let wakeLock = null;
let manualHold = false;

/** Hold the screen awake regardless of timers — used by cook mode. */
export function setWakeLockHold(on) {
  manualHold = Boolean(on);
  syncSideEffects();
}

async function acquireWakeLock() {
  if (wakeLock || !('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {
    /* denied, or the tab is not visible */
  }
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

// --------------------------------------------------------------------------
// title flashing
// --------------------------------------------------------------------------

let flashTimer = null;
let baseTitle = '';

function startFlashing() {
  if (flashTimer) return;
  baseTitle = document.title;
  let on = false;
  flashTimer = setInterval(() => {
    on = !on;
    document.title = on ? '⏰ Timer done' : baseTitle;
  }, 1000);
}

function stopFlashing() {
  if (!flashTimer) return;
  clearInterval(flashTimer);
  flashTimer = null;
  document.title = baseTitle;
}

// --------------------------------------------------------------------------
// notifications
// --------------------------------------------------------------------------

/** Asked on the first timer start, never on page load. */
function requestNotifications() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}

function notify(timer) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!document.hidden) return;
  try {
    new Notification('Timer done', { body: timer.label, tag: timer.id });
  } catch {
    /* some browsers require a service worker; the beep still fired */
  }
}

// --------------------------------------------------------------------------
// the engine
// --------------------------------------------------------------------------

const listeners = new Set();
let timers = [];
let ticker = null;

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((t) => t && typeof t.endsAt === 'number' && t.id);
  } catch {
    return [];
  }
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(timers));
  } catch {
    /* storage disabled */
  }
}

function emit() {
  for (const fn of listeners) fn(timers);
}

function anyRunning() {
  return timers.some((t) => t.state === 'running');
}

function syncSideEffects() {
  // Cook mode holds the lock too, so the screen does not sleep between steps.
  if (anyRunning() || manualHold) acquireWakeLock();
  else releaseWakeLock();

  if (anyRunning()) {
    if (!ticker) ticker = setInterval(tick, TICK_MS);
  } else if (ticker && !timers.length) {
    clearInterval(ticker);
    ticker = null;
  }
  if (timers.some((t) => t.state === 'done')) startFlashing();
  else stopFlashing();
}

function tick() {
  const now = Date.now();
  let changed = false;

  for (const timer of timers) {
    if (timer.state === 'running' && now >= timer.endsAt) {
      timer.state = 'done';
      timer.firedAt = now;
      changed = true;
      beep();
      notify(timer);
    }
  }

  if (changed) {
    save();
    syncSideEffects();
  }
  emit(); // countdowns need repainting every tick regardless
}

export const timerStore = {
  all: () => timers,

  /** Timer attached to a given step key, if any. */
  find(key) {
    return timers.find((t) => t.key === key) || null;
  },

  start({ key, label, ms, recipeTitle, slug }) {
    unlockAudio();
    requestNotifications();

    timers = timers.filter((t) => t.key !== key);
    timers.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      key,
      slug,
      recipeTitle,
      label,
      durationMs: ms,
      endsAt: Date.now() + ms,
      state: 'running',
    });

    save();
    syncSideEffects();
    emit();
  },

  remove(id) {
    timers = timers.filter((t) => t.id !== id);
    save();
    syncSideEffects();
    emit();
  },

  removeByKey(key) {
    const timer = timers.find((t) => t.key === key);
    if (timer) this.remove(timer.id);
  },

  clearFinished() {
    timers = timers.filter((t) => t.state !== 'done');
    save();
    syncSideEffects();
    emit();
  },

  subscribe(fn) {
    listeners.add(fn);
    fn(timers);
    return () => listeners.delete(fn);
  },

  /**
   * Rehydrate. A timer whose end passed while the page was closed is shown as
   * finished rather than dropped -- silently losing it is worse than a stale
   * card the cook can dismiss.
   */
  init() {
    const now = Date.now();
    timers = load().map((t) =>
      t.state === 'running' && now >= t.endsAt ? { ...t, state: 'done', firedAt: t.endsAt } : t
    );
    save();
    syncSideEffects();
    emit();
  },
};

// Re-acquire the lock when the cook comes back to the tab.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (anyRunning() || manualHold)) acquireWakeLock();
});
