// recipe.js — fetches one recipe markdown file and renders it.
//
// Phase 3: servings scaling. Timers are phase 4.

import { parseRecipe, inline, esc, plain } from './parse.js';
import { parseQuantity, formatQuantity } from './quantity.js';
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
      <p><a class="back" href="./index.html">All recipes</a></p>
    </div>`;
}

function minutes(n) {
  if (!n) return null;
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

function renderMeta(meta) {
  const total = (meta.prep_minutes || 0) + (meta.cook_minutes || 0);
  const rows = [
    ['Serves', meta.servings ? `${meta.servings} ${meta.yield_noun || 'servings'}` : null],
    ['Prep', minutes(meta.prep_minutes)],
    ['Cook', minutes(meta.cook_minutes)],
    ['Total', minutes(total)],
  ].filter(([, v]) => v);

  return `<dl class="meta">${rows
    .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
    .join('')}</dl>`;
}

/** The scaler only makes sense when the file says what it currently yields. */
function renderScaler(meta) {
  if (!meta.servings) return '';
  const noun = esc(meta.yield_noun || 'servings');
  return `
    <div class="scaler">
      <div class="stepper">
        <button type="button" class="stepper-btn" data-delta="-1" aria-label="Fewer ${noun}">−</button>
        <span class="stepper-value">
          <output id="servings-out" aria-live="polite">${meta.servings}</output>
          <span class="stepper-noun">${noun}</span>
        </span>
        <button type="button" class="stepper-btn" data-delta="1" aria-label="More ${noun}">+</button>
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
 * The ingredient list as plain text, for pasting into a notes app at the shop.
 *
 * Built from state, not from the DOM, for two reasons: the rendered quantity
 * and item sit in separate elements with no space between them, and the markup
 * would come along with the text. It copies the servings currently on screen —
 * scaling the recipe and then shopping for the unscaled amounts is exactly the
 * mistake this is meant to prevent.
 */
function shoppingList() {
  const meta = state.recipe.meta;
  const factor = state.original ? state.servings / state.original : 1;
  const title = plain(meta.title || 'Recipe');
  const head = state.original
    ? `${title} — ${state.servings} ${meta.yield_noun || 'servings'}`
    : title;

  const lines = [head, ''];
  let lastGroup;

  for (const entry of state.ingredients) {
    if (entry.groupName !== lastGroup) {
      lastGroup = entry.groupName;
      if (entry.groupName) {
        if (lines[lines.length - 1] !== '') lines.push('');
        lines.push(`${plain(entry.groupName)}:`);
      }
    }
    const { parsed } = entry;
    const text = parsed.fixed
      ? plain(parsed.raw)
      : `${formatQuantity(parsed, factor)} ${plain(parsed.item)}`.trim();
    lines.push(`- ${text}`);
  }

  // Worth carrying: at the shop you want the list, at home you want the recipe.
  lines.push('', location.href);
  return lines.join('\n');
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

function renderSteps(steps, slug) {
  if (!steps.length) return '';
  return `<ol class="steps">${steps
    .map((s) => {
      const chips = stepTimers(s)
        .map(
          (t, i) => `
          <button type="button" class="timer-chip"
                  data-key="${esc(`${slug}:${s.index}:${i}`)}"
                  data-ms="${t.ms}"
                  data-label="${esc(t.label)}">
            <span class="timer-icon" aria-hidden="true">⏱</span>
            <span class="timer-text">${esc(t.label)}</span>
          </button>`
        )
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

  document.getElementById('ing-list').innerHTML = renderIngredients();
  document.querySelector('.panel-ings')?.classList.toggle('is-scaled', scaled);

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

function toggleStep(index) {
  if (state.doneSteps.has(index)) state.doneSteps.delete(index);
  else state.doneSteps.add(index);
  saveDoneSteps(state.recipe.meta.slug, state.doneSteps);
  paintSteps();
}

// --------------------------------------------------------------------------
// cook mode
// --------------------------------------------------------------------------

const COOK_KEY = 'cookmode';

function setCookMode(on, { persist = true } = {}) {
  document.body.classList.toggle('cook-mode', on);
  const button = document.getElementById('cook-toggle');
  if (button) {
    button.setAttribute('aria-pressed', String(on));
    button.textContent = on ? 'Exit cook mode' : 'Cook mode';
  }
  setWakeLockHold(on);
  if (persist) {
    try {
      if (on) localStorage.setItem(COOK_KEY, '1');
      else localStorage.removeItem(COOK_KEY);
    } catch {
      /* storage disabled */
    }
  }
}

function cookModeWasOn() {
  try {
    return localStorage.getItem(COOK_KEY) === '1';
  } catch {
    return false;
  }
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

/** Repaint chips and the sticky bar from the current timer state. */
function paintTimers(list) {
  const now = Date.now();

  for (const chip of document.querySelectorAll('.timer-chip')) {
    const timer = list.find((t) => t.key === chip.dataset.key);
    const text = chip.querySelector('.timer-text');
    chip.classList.toggle('is-running', timer?.state === 'running');
    chip.classList.toggle('is-done', timer?.state === 'done');

    if (!timer) {
      text.textContent = chip.dataset.label;
      chip.setAttribute('aria-label', `Start a ${chip.dataset.label} timer`);
    } else if (timer.state === 'running') {
      text.textContent = formatRemaining(timer.endsAt - now);
      chip.setAttribute('aria-label', `Stop the ${timer.label} timer`);
    } else {
      text.textContent = 'Done';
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
function wireSteps(recipe) {
  document.querySelector('.steps')?.addEventListener('click', (event) => {
    const check = event.target.closest('.step-check');
    if (check) {
      toggleStep(Number(check.dataset.check));
      return;
    }

    const chip = event.target.closest('.timer-chip');
    if (!chip) return;

    const existing = timerStore.find(chip.dataset.key);
    if (existing) {
      timerStore.remove(existing.id);
      return;
    }

    timerStore.start({
      key: chip.dataset.key,
      label: chip.dataset.label,
      ms: Number(chip.dataset.ms),
      slug: recipe.meta.slug,
      recipeTitle: recipe.meta.title,
    });
  });

  document.getElementById('reset-steps')?.addEventListener('click', () => {
    state.doneSteps.clear();
    saveDoneSteps(recipe.meta.slug, state.doneSteps);
    paintSteps();
  });

  document.getElementById('cook-toggle')?.addEventListener('click', () => {
    setCookMode(!document.body.classList.contains('cook-mode'));
  });

  timerStore.subscribe(paintTimers);
  timerStore.init();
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

  app.innerHTML = `
    <article class="recipe">
      <header class="head">
        <div class="toolbar">
          <a class="back" href="./index.html">All recipes</a>
          <button type="button" class="chip" id="cook-toggle" aria-pressed="false">Cook mode</button>
        </div>
        <h1 class="title">${esc(meta.title || 'Untitled')}</h1>
        ${recipe.description ? `<p class="desc">${inline(recipe.description)}</p>` : ''}
        ${tags ? `<div class="tags">${tags}</div>` : ''}
        ${renderMeta(meta)}
      </header>

      <section class="panel panel-ings">
        <h2 class="sec-head">
          Ingredients
          <span class="badge" id="scale-badge" hidden></span>
          <button type="button" class="badge-btn copy" id="copy-ings"
                  aria-live="polite">Copy list</button>
        </h2>
        ${renderScaler(meta)}
        <div id="ing-list"></div>
      </section>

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
    </article>`;

  if (state.original) {
    applyScale();
    wireScaler();
  } else {
    document.getElementById('ing-list').innerHTML = renderIngredients();
  }

  paintSteps();
  wireSteps(recipe);
  wireCopy();
  if (cookModeWasOn()) setCookMode(true, { persist: false });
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
