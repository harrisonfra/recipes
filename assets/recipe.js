// recipe.js — fetches one recipe markdown file and renders it.
//
// The page is a recipe card: what it makes, what goes in it, and the way in
// to cook mode. Cook mode itself is a layer over the top — one step a screen,
// read from across the counter — and the page underneath keeps its state.

import { parseRecipe, inline, esc, plain } from './parse.js';
import { parseQuantity, formatQuantity, shoppingName } from './quantity.js';
import {
  timerStore,
  detectDurations,
  parseTimerAnnotation,
  formatDurationLabel,
  formatRemaining,
  formatElapsed,
  setWakeLockHold,
} from './timers.js';

const app = document.getElementById('app');

const state = {
  recipe: null,
  ingredients: [], // flat list of { groupName, parsed }
  servings: null,
  original: null,
  doneSteps: new Set(),
};

/* Line icons, inlined so they inherit currentColor and never wait on a font.
   These are our own constants, never user text — safe to set as innerHTML. */
const ICON = {
  info:
    '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.5">' +
    '<circle cx="10" cy="10" r="7.4"/><path d="M10 9.2v4.6" stroke-linecap="round"/>' +
    '<circle cx="10" cy="6.4" r="0.85" fill="currentColor" stroke="none"/></svg>',
  close:
    '<svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round"><path d="M5.6 5.6l8.8 8.8M14.4 5.6l-8.8 8.8"/></svg>',
  prev:
    '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" ' +
    'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12.2 4.6 6.8 10l5.4 5.4"/></svg>',
  next:
    '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" ' +
    'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7.8 4.6 13.2 10l-5.4 5.4"/></svg>',
  play: '<svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor"><path d="M6.6 4.3 15.4 10l-8.8 5.7Z"/></svg>',
  stop: '<svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor"><rect x="4.5" y="4.5" width="11" height="11" rx="2"/></svg>',
  check:
    '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 10.4 8.4 14.2 15.4 6"/></svg>',
  back:
    '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 5 6.5 10l5 5"/></svg>',
};

/** Slugs are filenames. Validate before building a fetch path. */
function getSlug() {
  const slug = new URLSearchParams(location.search).get('r');
  if (!slug) return null;
  return /^[a-z0-9][a-z0-9-]*$/.test(slug) ? slug : null;
}

const storageKey = (slug) => `servings:${slug}`;

function loadServings(slug, fallback) {
  try {
    const saved = Number(localStorage.getItem(storageKey(slug)));
    return Number.isInteger(saved) && saved > 0 ? saved : fallback;
  } catch {
    return fallback; // private browsing, storage disabled
  }
}

function saveServings(slug, servings) {
  try {
    if (servings === state.original) localStorage.removeItem(storageKey(slug));
    else localStorage.setItem(storageKey(slug), String(servings));
  } catch {
    /* not worth surfacing */
  }
}

function fail(title, detail) {
  app.innerHTML = `
    <div class="state">
      <h1 class="state-title">${esc(title)}</h1>
      <p class="state-detail">${esc(detail)}</p>
      <p><a class="back" href="./index.html">${ICON.back}All recipes</a></p>
    </div>`;
}

function minutes(n) {
  if (!n) return null;
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/** Two initials, for a recipe that has no picture of its own. */
function initials(title) {
  const words = String(title || '?').split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0].slice(0, 2))
    .toUpperCase();
}

function thumb(meta) {
  const mark = esc(initials(meta.title || meta.slug));
  const img = meta.image
    ? `<img src="${esc(meta.image)}" alt="" referrerpolicy="no-referrer">`
    : '';
  return `<span class="thumb" aria-hidden="true">${mark}${img}</span>`;
}

/** Drop a broken hotlinked image so the initials underneath it show through. */
function wireThumbs(root = document) {
  for (const img of root.querySelectorAll('.thumb img')) {
    img.addEventListener('error', () => img.remove());
  }
}

/** Times only. What it serves is the scaler's job, right above this. */
function renderMeta(meta) {
  const total = (meta.prep_minutes || 0) + (meta.cook_minutes || 0);
  const rows = [
    ['Prep', minutes(meta.prep_minutes)],
    ['Cook', minutes(meta.cook_minutes)],
    ['Total', minutes(total)],
  ].filter(([, v]) => v);

  if (!rows.length) return '';
  return `<dl class="meta">${rows
    .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
    .join('')}</dl>`;
}

/** The scaler only makes sense when the file says what it currently yields. */
function renderScaler(meta) {
  if (!meta.servings) return '';
  const noun = meta.yield_noun || 'servings';
  const label = noun.charAt(0).toUpperCase() + noun.slice(1);
  return `
    <div class="scaler">
      <span class="scaler-label">${esc(label)}</span>
      <div class="stepper">
        <button type="button" class="stepper-btn" data-delta="-1" aria-label="Fewer ${esc(noun)}">−</button>
        <span class="stepper-value">
          <output id="servings-out" aria-live="polite">${meta.servings}</output>
        </span>
        <button type="button" class="stepper-btn" data-delta="1" aria-label="More ${esc(noun)}">+</button>
      </div>
      <div class="quick">
        <button type="button" class="chip" data-factor="0.5">×½</button>
        <button type="button" class="chip" data-factor="2">×2</button>
        <button type="button" class="chip reset" data-reset hidden>Reset</button>
      </div>
    </div>`;
}

function renderIngredients() {
  // A recipe with no `servings` in its frontmatter has no scale to speak of.
  const factor = state.original ? state.servings / state.original : 1;
  let lastGroup;
  const parts = [];

  for (const entry of state.ingredients) {
    if (entry.groupName !== lastGroup) {
      if (lastGroup !== undefined) parts.push('</ul>');
      if (entry.groupName) parts.push(`<h3 class="group">${esc(entry.groupName)}</h3>`);
      parts.push('<ul class="ings">');
      lastGroup = entry.groupName;
    }

    const { parsed } = entry;
    if (parsed.fixed) {
      parts.push(`<li class="ing fixed"><span class="item">${inline(parsed.raw)}</span></li>`);
    } else {
      const qty = formatQuantity(parsed, factor);
      parts.push(
        `<li class="ing"><span class="qty">${esc(qty)}</span>` +
          `<span class="item">${inline(parsed.item)}</span></li>`
      );
    }
  }
  if (lastGroup !== undefined) parts.push('</ul>');
  return parts.join('');
}

/**
 * The ingredient list as plain text: names only, one per line.
 *
 * Amounts are deliberately left behind. A shopping list is read while walking
 * round a shop, where the only question is what goes in the basket; the
 * quantities matter back in the kitchen, where the recipe already is. One name
 * per line rather than a comma-separated run, because a notes app turns lines
 * into a checklist you can tick off.
 *
 * Built from state rather than the DOM: quantity and item sit in separate
 * elements with no space between them, and the markup would come along too.
 */
function shoppingList() {
  const seen = new Set();
  const names = [];

  for (const entry of state.ingredients) {
    const { parsed } = entry;
    const name = shoppingName(plain(parsed.fixed ? parsed.raw : parsed.item));
    const key = name.toLowerCase();
    // "butter, divided" and "butter" are one line on the list, not two.
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }

  return names.join('\n');
}

/**
 * Two paths, because the async clipboard API is unavailable on insecure
 * origins and on older iOS. Neither is awaited before the write, which would
 * break the user-gesture requirement Safari enforces.
 */
async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the selection method */
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

let copyRevert = null;

function wireCopy() {
  const btn = document.getElementById('copy-ings');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const ok = await copyText(shoppingList());
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    btn.classList.toggle('is-done', ok);
    clearTimeout(copyRevert);
    copyRevert = setTimeout(() => {
      btn.textContent = 'Copy list';
      btn.classList.remove('is-done');
    }, 2000);
  });
}

/**
 * Timers offered on a step: the explicit annotation if there is one, otherwise
 * whatever durations the prose mentions. Capped so a chatty step does not turn
 * into a wall of buttons.
 */
function stepTimers(step) {
  if ('notimer' in step.annotations) return [];

  const explicit = parseTimerAnnotation(step.annotations.timer);
  if (explicit) return [{ ms: explicit, label: formatDurationLabel(explicit) }];

  return detectDurations(step.raw).slice(0, 3);
}

/* The same button in both places. The key is what ties a chip to a timer, so
   the page copy and the cook-mode copy of a step share one running clock. */
function timerChip(timer, i, stepIndex, slug) {
  return `
    <button type="button" class="timer-chip"
            data-key="${esc(`${slug}:${stepIndex}:${i}`)}"
            data-ms="${timer.ms}"
            data-label="${esc(timer.label)}">
      <span class="timer-icon" aria-hidden="true">${ICON.play}</span>
      <span class="timer-text">${esc(timer.label)}</span>
    </button>`;
}

function renderSteps(steps, slug) {
  if (!steps.length) return '';
  return `<ol class="steps">${steps
    .map((s) => {
      const chips = stepTimers(s)
        .map((t, i) => timerChip(t, i, s.index, slug))
        .join('');

      return `
      <li class="step" data-step="${s.index}">
        <button type="button" class="step-check" data-check="${s.index}"
                aria-pressed="false" aria-label="Mark step ${s.index + 1} done">
          <span class="step-n">${s.index + 1}</span>
          <span class="step-tick" aria-hidden="true">✓</span>
        </button>
        <div class="step-body">
          ${s.title ? `<h3 class="step-title">${esc(s.title)}</h3>` : ''}
          <p class="step-text">${inline(s.body)}</p>
          ${chips ? `<div class="timer-row">${chips}</div>` : ''}
        </div>
      </li>`;
    })
    .join('')}</ol>`;
}

/** Repaint only what the servings control affects. */
function applyScale() {
  const scaled = state.servings !== state.original;
  const list = renderIngredients();

  document.getElementById('ing-list').innerHTML = list;
  // The details sheet carries its own copy, for looking an amount up mid-step.
  const sheetList = document.getElementById('sheet-ings');
  if (sheetList) sheetList.innerHTML = list;

  for (const panel of document.querySelectorAll('.panel-ings')) {
    panel.classList.toggle('is-scaled', scaled);
  }

  const out = document.getElementById('servings-out');
  if (out) out.textContent = String(state.servings);

  const badge = document.getElementById('scale-badge');
  if (badge) {
    badge.hidden = !scaled;
    badge.textContent = `scaled from ${state.original}`;
  }

  const reset = document.querySelector('[data-reset]');
  if (reset) reset.hidden = !scaled;
}

function setServings(next) {
  const clamped = Math.max(1, Math.min(999, Math.round(next)));
  if (clamped === state.servings) return;
  state.servings = clamped;
  saveServings(state.recipe.meta.slug, clamped);
  applyScale();
}

// --------------------------------------------------------------------------
// step progress
// --------------------------------------------------------------------------

const stepsKey = (slug) => `steps:${slug}`;

function loadDoneSteps(slug) {
  try {
    const saved = JSON.parse(localStorage.getItem(stepsKey(slug)) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter(Number.isInteger) : []);
  } catch {
    return new Set();
  }
}

function saveDoneSteps(slug, done) {
  try {
    if (done.size) localStorage.setItem(stepsKey(slug), JSON.stringify([...done]));
    else localStorage.removeItem(stepsKey(slug));
  } catch {
    /* storage disabled */
  }
}

function paintSteps() {
  for (const li of document.querySelectorAll('.step')) {
    const index = Number(li.dataset.step);
    const done = state.doneSteps.has(index);
    li.classList.toggle('is-done', done);
    const button = li.querySelector('.step-check');
    button.setAttribute('aria-pressed', String(done));
    button.setAttribute(
      'aria-label',
      `Mark step ${index + 1} ${done ? 'not done' : 'done'}`
    );
  }
  const reset = document.getElementById('reset-steps');
  if (reset) reset.hidden = state.doneSteps.size === 0;
}

function markDone(index, done) {
  if (done) state.doneSteps.add(index);
  else state.doneSteps.delete(index);
  saveDoneSteps(state.recipe.meta.slug, state.doneSteps);
  paintSteps();
}

function toggleStep(index) {
  markDone(index, !state.doneSteps.has(index));
}

// --------------------------------------------------------------------------
// cook mode
//
// A layer, not a page state: the recipe stays where it was, and closing this
// puts the cook back exactly where they left off. One step fills the screen,
// the progress rail says how much is left, and moving on ticks the step behind
// you so the page and this agree about what is done.
// --------------------------------------------------------------------------

const COOK_KEY = 'cookmode';

const cook = { open: false, index: 0 };

const cookSteps = () => state.recipe?.steps || [];

function renderCook(recipe) {
  if (!recipe.steps.length) return '';
  return `
    <div class="cook" id="cook" hidden role="dialog" aria-modal="true"
         aria-label="${esc(recipe.meta.title || 'Recipe')}, cook mode">
      <header class="cook-head">
        ${thumb(recipe.meta)}
        <span class="cook-title">${esc(recipe.meta.title || 'Recipe')}</span>
        <button type="button" class="icon-btn" data-sheet aria-label="Recipe details">${ICON.info}</button>
        <button type="button" class="icon-btn" data-exit aria-label="Exit cook mode">${ICON.close}</button>
      </header>
      <div class="cook-progress" id="cook-progress" aria-hidden="true"></div>
      <div class="cook-stage" id="cook-stage" tabindex="-1"></div>
      <footer class="cook-foot">
        <button type="button" class="round-btn" data-go="-1" aria-label="Previous step">${ICON.prev}</button>
        <span class="cook-count" id="cook-count"></span>
        <span id="cook-forward"></span>
      </footer>
    </div>`;
}

/* Only reachable from cook mode, so a recipe with no steps does not get one. */
function renderSheet(recipe) {
  if (!recipe.steps.length) return '';
  const notes = recipe.notes.length
    ? `<section class="panel">
         <h2 class="sec-head">Notes</h2>
         <ul class="notes">${recipe.notes.map((n) => `<li>${inline(n)}</li>`).join('')}</ul>
       </section>`
    : '';

  return `
    <div class="sheet-back" id="sheet-back" hidden></div>
    <section class="sheet" id="sheet" hidden role="dialog" aria-modal="true"
             aria-labelledby="sheet-title">
      <header class="sheet-head">
        <button type="button" class="icon-btn" data-sheet-close aria-label="Close details">${ICON.close}</button>
        <span class="sheet-title" id="sheet-title">Recipe details</span>
      </header>
      <div class="sheet-body">
        ${recipe.description ? `<p class="desc">${inline(recipe.description)}</p>` : ''}
        <section class="panel panel-ings">
          <h2 class="sec-head">Ingredients</h2>
          <div id="sheet-ings"></div>
        </section>
        ${notes}
      </div>
    </section>`;
}

function paintCook() {
  const steps = cookSteps();
  if (!steps.length) return;

  const i = Math.max(0, Math.min(cook.index, steps.length - 1));
  cook.index = i;
  const step = steps[i];
  const last = i === steps.length - 1;

  document.getElementById('cook-progress').innerHTML = steps
    .map((_, n) => `<span class="cook-seg${n <= i ? ' is-on' : ''}"></span>`)
    .join('');

  const slug = state.recipe.meta.slug;
  const chips = stepTimers(step)
    .map((t, n) => timerChip(t, n, step.index, slug))
    .join('');

  document.getElementById('cook-stage').innerHTML = `
    ${step.title ? `<h2 class="cook-step-title">${esc(step.title)}</h2>` : ''}
    <p class="cook-step-text${step.title ? '' : ' is-lead'}">${inline(step.body)}</p>
    ${chips ? `<div class="cook-timers">${chips}</div>` : ''}`;

  document.getElementById('cook-count').textContent = `${i + 1} of ${steps.length}`;
  document.querySelector('[data-go="-1"]').disabled = i === 0;

  // The last screen offers the way out rather than a step that is not there.
  document.getElementById('cook-forward').innerHTML = last
    ? '<button type="button" class="cook-done" data-finish>Finish</button>'
    : `<button type="button" class="round-btn" data-go="1" aria-label="Next step">${ICON.next}</button>`;

  // Chips are new elements every repaint, so give them their clock straight away.
  paintTimers(timerStore.all());
}

function cookGo(delta) {
  const steps = cookSteps();
  const to = cook.index + delta;
  if (to < 0 || to >= steps.length) return;

  // Moving on is what marks a step done — the same tick the page shows.
  if (delta > 0) markDone(steps[cook.index].index, true);

  cook.index = to;
  paintCook();
  document.getElementById('cook-stage').focus({ preventScroll: true });
}

function openCook({ persist = true } = {}) {
  const steps = cookSteps();
  const el = document.getElementById('cook');
  if (!el || !steps.length) return;

  // Pick up where the ticks say you left off.
  const next = steps.findIndex((s) => !state.doneSteps.has(s.index));
  cook.index = next === -1 ? 0 : next;
  cook.open = true;

  el.hidden = false;
  document.body.classList.add('cook-open');
  setWakeLockHold(true);
  paintCook();
  document.getElementById('cook-stage').focus({ preventScroll: true });

  if (persist) {
    try {
      localStorage.setItem(COOK_KEY, '1');
    } catch {
      /* storage disabled */
    }
  }
}

function closeCook() {
  const el = document.getElementById('cook');
  cook.open = false;
  if (el) el.hidden = true;
  closeSheet();
  document.body.classList.remove('cook-open');
  setWakeLockHold(false);
  try {
    localStorage.removeItem(COOK_KEY);
  } catch {
    /* storage disabled */
  }
  document.getElementById('start-cooking')?.focus({ preventScroll: true });
}

function cookModeWasOn() {
  try {
    return localStorage.getItem(COOK_KEY) === '1';
  } catch {
    return false;
  }
}

function openSheet() {
  const sheet = document.getElementById('sheet');
  if (!sheet) return;
  document.getElementById('sheet-back').hidden = false;
  sheet.hidden = false;
  document.body.classList.add('cook-open');
  sheet.querySelector('[data-sheet-close]').focus({ preventScroll: true });
}

function closeSheet() {
  const sheet = document.getElementById('sheet');
  if (!sheet || sheet.hidden) return;
  sheet.hidden = true;
  document.getElementById('sheet-back').hidden = true;
  if (!cook.open) document.body.classList.remove('cook-open');
  document.querySelector('#cook [data-sheet]')?.focus({ preventScroll: true });
}

const sheetIsOpen = () => document.getElementById('sheet')?.hidden === false;

/** Arrow keys page through, Escape backs out one layer at a time. */
function wireCookKeys() {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (sheetIsOpen()) closeSheet();
      else if (cook.open) closeCook();
      return;
    }
    if (!cook.open || sheetIsOpen() || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowRight') cookGo(1);
    else if (event.key === 'ArrowLeft') cookGo(-1);
  });
}

/** A flick sideways is how a phone expects to turn a page. */
function wireCookSwipe() {
  const stage = document.getElementById('cook-stage');
  if (!stage) return;
  let x0 = null;
  let y0 = null;

  stage.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 1) return;
      x0 = event.touches[0].clientX;
      y0 = event.touches[0].clientY;
    },
    { passive: true }
  );

  stage.addEventListener(
    'touchend',
    (event) => {
      if (x0 === null) return;
      const dx = event.changedTouches[0].clientX - x0;
      const dy = event.changedTouches[0].clientY - y0;
      x0 = null;
      // Clearly sideways, and clearly deliberate — otherwise it was a scroll.
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      cookGo(dx < 0 ? 1 : -1);
    },
    { passive: true }
  );
}

// --------------------------------------------------------------------------
// timers
// --------------------------------------------------------------------------

function timerBar() {
  let bar = document.getElementById('timer-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'timer-bar';
    bar.className = 'timer-bar';
    bar.hidden = true;
    bar.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (button?.dataset.dismiss) timerStore.remove(button.dataset.dismiss);
    });
    document.body.appendChild(bar);
  }
  return bar;
}

/** Start, stop, or clear the timer a chip stands for. */
function toggleTimer(chip) {
  const existing = timerStore.find(chip.dataset.key);
  if (existing) {
    timerStore.remove(existing.id);
    return;
  }
  timerStore.start({
    key: chip.dataset.key,
    label: chip.dataset.label,
    ms: Number(chip.dataset.ms),
    slug: state.recipe.meta.slug,
    recipeTitle: state.recipe.meta.title,
  });
}

/** Repaint chips and the sticky bar from the current timer state. */
function paintTimers(list) {
  const now = Date.now();

  for (const chip of document.querySelectorAll('.timer-chip')) {
    const timer = list.find((t) => t.key === chip.dataset.key);
    const text = chip.querySelector('.timer-text');
    const icon = chip.querySelector('.timer-icon');
    chip.classList.toggle('is-running', timer?.state === 'running');
    chip.classList.toggle('is-done', timer?.state === 'done');

    if (!timer) {
      text.textContent = chip.dataset.label;
      icon.innerHTML = ICON.play;
      chip.setAttribute('aria-label', `Start a ${chip.dataset.label} timer`);
    } else if (timer.state === 'running') {
      text.textContent = formatRemaining(timer.endsAt - now);
      icon.innerHTML = ICON.stop;
      chip.setAttribute('aria-label', `Stop the ${timer.label} timer`);
    } else {
      text.textContent = 'Done';
      icon.innerHTML = ICON.check;
      chip.setAttribute('aria-label', `Dismiss the finished ${timer.label} timer`);
    }
  }

  const bar = timerBar();
  bar.hidden = list.length === 0;
  if (!list.length) return;

  bar.innerHTML = list
    .map((t) => {
      const done = t.state === 'done';
      const readout = done
        ? `finished ${formatElapsed(now - (t.firedAt || t.endsAt))}`
        : formatRemaining(t.endsAt - now);
      const from =
        t.slug && t.slug !== state.recipe?.meta.slug && t.recipeTitle
          ? `<span class="timer-from">${esc(t.recipeTitle)}</span>`
          : '';
      return `
        <div class="timer-card${done ? ' is-done' : ''}">
          <div class="timer-info">
            <span class="timer-label">${esc(t.label)}</span>
            ${from}
          </div>
          <span class="timer-readout">${esc(readout)}</span>
          <button type="button" class="timer-dismiss" data-dismiss="${esc(t.id)}"
                  aria-label="${done ? 'Dismiss' : 'Stop'} the ${esc(t.label)} timer">
            ${done ? 'Dismiss' : 'Stop'}
          </button>
        </div>`;
    })
    .join('');
}

/** One delegate for both step ticks and timer chips. */
function wireSteps() {
  document.querySelector('.steps')?.addEventListener('click', (event) => {
    const check = event.target.closest('.step-check');
    if (check) {
      toggleStep(Number(check.dataset.check));
      return;
    }
    const chip = event.target.closest('.timer-chip');
    if (chip) toggleTimer(chip);
  });

  document.getElementById('reset-steps')?.addEventListener('click', () => {
    state.doneSteps.clear();
    saveDoneSteps(state.recipe.meta.slug, state.doneSteps);
    paintSteps();
  });

  timerStore.subscribe(paintTimers);
  timerStore.init();
}

/** One delegate for everything inside the cook layer. */
function wireCook() {
  document.getElementById('cook')?.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;

    if (button.dataset.go) cookGo(Number(button.dataset.go));
    else if ('finish' in button.dataset) {
      markDone(cookSteps()[cook.index].index, true);
      closeCook();
    } else if ('exit' in button.dataset) closeCook();
    else if ('sheet' in button.dataset) openSheet();
    else if (button.classList.contains('timer-chip')) toggleTimer(button);
  });

  document.getElementById('sheet')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-sheet-close]')) closeSheet();
  });
  document.getElementById('sheet-back')?.addEventListener('click', closeSheet);

  document.getElementById('start-cooking')?.addEventListener('click', () => openCook());

  wireCookKeys();
  wireCookSwipe();
}

function wireScaler() {
  const scaler = document.querySelector('.scaler');
  if (!scaler) return;

  scaler.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;

    if (button.dataset.delta) setServings(state.servings + Number(button.dataset.delta));
    else if (button.dataset.factor) setServings(state.servings * Number(button.dataset.factor));
    else if ('reset' in button.dataset) setServings(state.original);
  });
}

function render(recipe) {
  const { meta } = recipe;
  document.title = `${meta.title} — Recipes`;

  state.recipe = recipe;
  state.original = meta.servings || null;
  state.servings = meta.servings ? loadServings(meta.slug, meta.servings) : null;

  state.doneSteps = loadDoneSteps(meta.slug);

  state.ingredients = recipe.ingredientGroups.flatMap((group) =>
    group.items.map((item) => ({
      groupName: group.name,
      parsed: parseQuantity(item.raw, item.annotations),
    }))
  );

  const tags = (meta.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('');

  const attribution =
    meta.source && /^https?:\/\//i.test(meta.source)
      ? `<p class="source">From <a href="${esc(meta.source)}" rel="noopener noreferrer" target="_blank">${esc(
          meta.source_name || meta.source
        )}</a></p>`
      : '';

  const shape = [
    `${state.ingredients.length} ingredient${state.ingredients.length === 1 ? '' : 's'}`,
    recipe.steps.length ? `${recipe.steps.length} step${recipe.steps.length === 1 ? '' : 's'}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  app.innerHTML = `
    <a class="back" href="./index.html">${ICON.back}All recipes</a>

    <article class="recipe">
      <header class="head">
        <h1 class="title">${esc(meta.title || 'Untitled')}</h1>
        <p class="head-count">${esc(shape)}</p>
        ${recipe.description ? `<p class="desc">${inline(recipe.description)}</p>` : ''}
        ${renderMeta(meta)}
        ${tags ? `<div class="tags">${tags}</div>` : ''}
        ${renderScaler(meta)}
      </header>

      <section class="panel panel-ings">
        <h2 class="sec-head">
          Ingredients
          <span class="badge" id="scale-badge" hidden></span>
          <button type="button" class="badge-btn copy" id="copy-ings"
                  aria-live="polite">Copy list</button>
        </h2>
        <div id="ing-list"></div>
      </section>

      ${
        recipe.steps.length
          ? `<button type="button" class="primary" id="start-cooking">Start cooking</button>`
          : ''
      }

      <section class="panel">
        <h2 class="sec-head">
          Steps
          <button type="button" class="badge-btn" id="reset-steps" hidden>Reset</button>
        </h2>
        ${renderSteps(recipe.steps, meta.slug)}
      </section>

      ${
        recipe.notes.length
          ? `<section class="panel">
               <h2 class="sec-head">Notes</h2>
               <ul class="notes">${recipe.notes.map((n) => `<li>${inline(n)}</li>`).join('')}</ul>
             </section>`
          : ''
      }

      ${attribution}
    </article>

    ${renderCook(recipe)}
    ${renderSheet(recipe)}`;

  if (state.original) {
    applyScale();
    wireScaler();
  } else {
    const list = renderIngredients();
    document.getElementById('ing-list').innerHTML = list;
    const sheetList = document.getElementById('sheet-ings');
    if (sheetList) sheetList.innerHTML = list;
  }

  paintSteps();
  wireSteps();
  wireCook();
  wireCopy();
  wireThumbs();
  if (cookModeWasOn()) openCook({ persist: false });
}

async function main() {
  const slug = getSlug();
  if (!slug) {
    fail('No recipe selected', 'Add ?r=praline-pecans to the URL, or pick one from the index.');
    return;
  }

  let text;
  try {
    // Relative path on purpose — a leading slash breaks on GitHub Pages subpaths.
    const res = await fetch(`./recipes/${slug}.md`, { cache: 'no-cache' });
    if (!res.ok) {
      fail('Recipe not found', `No recipe file for "${slug}" (${res.status}).`);
      return;
    }
    text = await res.text();
  } catch (err) {
    fail('Could not load recipe', `${err.message}. If you opened this file directly, serve it over http instead.`);
    return;
  }

  try {
    const recipe = parseRecipe(text);
    recipe.meta.slug = slug;
    render(recipe);
  } catch (err) {
    fail('Could not read recipe file', err.message);
  }
}

main();
