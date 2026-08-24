// index.js — the recipe index: search, tag filtering, sorting.
//
// Reads recipes/index.json, the manifest tools/reindex.py generates. The
// selection logic below is a pure function so it can be tested without a DOM.

import { esc } from './parse.js';

export const SORTS = {
  title: 'A–Z',
  time: 'Quickest first',
  added: 'Recently added',
};

export function totalMinutes(recipe) {
  const total = (recipe.prep_minutes || 0) + (recipe.cook_minutes || 0);
  return total || null;
}

function haystack(recipe) {
  return [
    recipe.title,
    recipe.description,
    recipe.source_name,
    ...(recipe.tags || []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * Filter and sort. Tags narrow (a recipe must carry all selected tags), which
 * is what you want when hunting for something specific in your own collection.
 */
export function selectRecipes(recipes, { query = '', tags = [], sort = 'title' } = {}) {
  const needle = query.trim().toLowerCase();

  const filtered = recipes.filter((recipe) => {
    if (needle && !haystack(recipe).includes(needle)) return false;
    const own = (recipe.tags || []).map((t) => t.toLowerCase());
    return tags.every((tag) => own.includes(tag.toLowerCase()));
  });

  const byTitle = (a, b) => (a.title || '').localeCompare(b.title || '');

  return filtered.sort((a, b) => {
    if (sort === 'time') {
      // Recipes with no stated time sort last rather than first.
      const ta = totalMinutes(a) ?? Infinity;
      const tb = totalMinutes(b) ?? Infinity;
      return ta - tb || byTitle(a, b);
    }
    if (sort === 'added') {
      return String(b.added || '').localeCompare(String(a.added || '')) || byTitle(a, b);
    }
    return byTitle(a, b);
  });
}

/** Every tag in the collection with how many recipes carry it. */
export function tagCounts(recipes) {
  const counts = new Map();
  for (const recipe of recipes) {
    for (const tag of recipe.tags || []) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag, count]) => ({ tag, count }));
}

// --------------------------------------------------------------------------
// page
// --------------------------------------------------------------------------

const root = document.getElementById('recipe-index');

if (root) {
  const els = {
    search: document.getElementById('search'),
    sort: document.getElementById('sort'),
    tagbar: document.getElementById('tagbar'),
    results: document.getElementById('results'),
    count: document.getElementById('count'),
  };

  const state = { recipes: [], query: '', tags: [], sort: 'title' };

  function formatTime(recipe) {
    const total = totalMinutes(recipe);
    if (!total) return null;
    if (total < 60) return `${total} min`;
    const h = Math.floor(total / 60);
    const m = total % 60;
    return m ? `${h} hr ${m} min` : `${h} hr`;
  }

  /** Two initials, for a recipe that has no picture of its own. */
  function initials(title) {
    const words = String(title || '?').split(/\s+/).filter(Boolean);
    const letters =
      words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0].slice(0, 2);
    return letters.toUpperCase();
  }

  function renderCards(list) {
    if (!list.length) {
      els.results.innerHTML = `
        <div class="state">
          <h2 class="state-title">Nothing matches that</h2>
          <p class="state-detail">Try a different word, or drop a tag.</p>
          <p><button type="button" class="chip" id="clear">Clear filters</button></p>
        </div>`;
      return;
    }

    els.results.innerHTML = `<ul class="cards">${list
      .map((recipe) => {
        const meta = [
          formatTime(recipe),
          recipe.servings ? `${recipe.servings} ${recipe.yield_noun || 'servings'}` : null,
        ]
          .filter(Boolean)
          .join(' · ');

        const title = recipe.title || recipe.slug;
        // Images are hotlinked from the source site, so any one of them can go
        // away — sometimes without ever firing an error. The initials sit under
        // the picture rather than waiting to replace it.
        const image = recipe.image
          ? `<img src="${esc(recipe.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
          : '';
        const thumb = `<span class="thumb card-thumb" aria-hidden="true">${esc(
          initials(title)
        )}${image}</span>`;

        return `
        <li class="card">
          <a href="./recipe.html?r=${encodeURIComponent(recipe.slug)}">
            ${thumb}
            <span class="card-body">
              <span class="card-title">${esc(title)}</span>
              ${recipe.description ? `<span class="card-desc">${esc(recipe.description)}</span>` : ''}
              ${meta ? `<span class="card-meta">${esc(meta)}</span>` : ''}
            </span>
          </a>
        </li>`;
      })
      .join('')}</ul>`;

    for (const img of els.results.querySelectorAll('.card-thumb img')) {
      img.addEventListener('error', () => img.remove());
    }
  }

  function renderTags() {
    const counts = tagCounts(state.recipes);
    els.tagbar.innerHTML = counts
      .map(
        ({ tag, count }) => `
        <button type="button" class="tag-toggle${state.tags.includes(tag) ? ' is-on' : ''}"
                data-tag="${esc(tag)}" aria-pressed="${state.tags.includes(tag)}">
          ${esc(tag)}<span class="tag-count">${count}</span>
        </button>`
      )
      .join('');
  }

  function syncUrl() {
    const params = new URLSearchParams();
    if (state.query) params.set('q', state.query);
    if (state.tags.length) params.set('tag', state.tags.join(','));
    if (state.sort !== 'title') params.set('sort', state.sort);
    const query = params.toString();
    history.replaceState(null, '', query ? `?${query}` : location.pathname);
  }

  function update() {
    const list = selectRecipes(state.recipes, state);
    renderCards(list);
    renderTags();
    els.count.textContent =
      list.length === state.recipes.length
        ? `${state.recipes.length} recipe${state.recipes.length === 1 ? '' : 's'}`
        : `${list.length} of ${state.recipes.length}`;
    syncUrl();
  }

  function readUrl() {
    const params = new URLSearchParams(location.search);
    state.query = params.get('q') || '';
    state.tags = (params.get('tag') || '').split(',').filter(Boolean);
    const sort = params.get('sort');
    if (sort && sort in SORTS) state.sort = sort;
    els.search.value = state.query;
    els.sort.value = state.sort;
  }

  els.search.addEventListener('input', () => {
    state.query = els.search.value;
    update();
  });

  els.sort.addEventListener('change', () => {
    state.sort = els.sort.value;
    update();
  });

  els.tagbar.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tag]');
    if (!button) return;
    const tag = button.dataset.tag;
    state.tags = state.tags.includes(tag)
      ? state.tags.filter((t) => t !== tag)
      : [...state.tags, tag];
    update();
  });

  els.results.addEventListener('click', (event) => {
    if (event.target.id !== 'clear') return;
    state.query = '';
    state.tags = [];
    els.search.value = '';
    update();
  });

  els.sort.innerHTML = Object.entries(SORTS)
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join('');

  (async () => {
    try {
      // Relative path, and no-cache so a newly committed recipe shows up.
      const res = await fetch('./recipes/index.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`index.json returned ${res.status}`);
      const manifest = await res.json();
      state.recipes = Array.isArray(manifest.recipes) ? manifest.recipes : [];
      readUrl();
      update();
    } catch (err) {
      els.results.innerHTML = `
        <div class="state">
          <h2 class="state-title">Could not load the recipe index</h2>
          <p class="state-detail">${esc(err.message)}. Run <code>python tools/reindex.py</code> to rebuild it.</p>
        </div>`;
      els.count.textContent = '';
    }
  })();
}
