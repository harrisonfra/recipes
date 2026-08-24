// parse.js — turns a recipe markdown file into a recipe object.
//
// The format is strict and known (see PLAN.md section 2), so this is a small
// purpose-built parser rather than a general markdown library.
//
// Annotations are HTML comments: <!-- fixed -->, <!-- qty: 2 tbsp -->,
// <!-- timer: 3m -->, <!-- notimer -->. Nothing consumes them yet; they are
// parsed out here so phases 3 and 4 have them waiting.

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const ANNOTATION = /<!--\s*(.*?)\s*-->/g;

/** Escape text before it goes anywhere near innerHTML. */
export function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Escape first, then apply inline markdown to the escaped string.
 * Recipe text comes from arbitrary scraped pages, so order matters here.
 */
export function inline(s) {
  let out = esc(s);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  // One level of balanced parens in the URL, so links like
  // .../wiki/Praline_(confection) are consumed whole rather than cut short.
  out = out.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_m, text, url) => {
    // Only http(s). Anything else renders as plain text.
    if (!/^https?:\/\//i.test(url)) return text;
    return `<a href="${url}" rel="noopener noreferrer" target="_blank">${text}</a>`;
  });
  return out;
}

/**
 * The same inline markdown, resolved to plain text instead of HTML — for the
 * clipboard, where a stray `**` or a bare URL is just noise in a notes app.
 * No escaping here: nothing downstream parses this as markup.
 */
export function plain(s) {
  let out = String(s ?? '');
  out = out.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, '$1');
  out = out.replace(/\*\*([^*]+)\*\*/g, '$1');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2');
  return out.replace(/\s+/g, ' ').trim();
}

/** Pull `<!-- ... -->` annotations off a line, returning the clean text too. */
function extractAnnotations(line) {
  const annotations = {};
  const text = line.replace(ANNOTATION, (_m, body) => {
    const colon = body.indexOf(':');
    if (colon === -1) {
      annotations[body.trim()] = true;
    } else {
      annotations[body.slice(0, colon).trim()] = body.slice(colon + 1).trim();
    }
    return '';
  });
  return { text: text.replace(/\s+$/, ''), annotations };
}

/** A deliberately small YAML subset: scalars, [a, b] arrays, null, numbers. */
function parseFrontmatter(raw) {
  const meta = {};
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;

    const key = line.slice(0, colon).trim();
    let value = line.slice(colon + 1).trim();

    if (value === '' || value === 'null' || value === '~') {
      meta[key] = null;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      meta[key] = value
        .slice(1, -1)
        .split(',')
        .map((v) => v.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else if (/^-?\d+(\.\d+)?$/.test(value)) {
      meta[key] = Number(value);
    } else {
      meta[key] = value.replace(/^["']|["']$/g, '');
    }
  }
  return meta;
}

/** Split the body into `## Section` blocks, keeping any leading prose. */
function splitSections(body) {
  const sections = {};
  let current = '__intro__';
  let buffer = [];

  const flush = () => {
    sections[current] = buffer.join('\n').trim();
    buffer = [];
  };

  for (const line of body.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading && !line.startsWith('###')) {
      flush();
      current = heading[1].toLowerCase();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

/** Ingredients, honouring `### Group name` subheadings. */
function parseIngredients(section) {
  if (!section) return [];
  const groups = [];
  let group = { name: null, items: [] };

  for (const line of section.split(/\r?\n/)) {
    const heading = line.match(/^###\s+(.+?)\s*$/);
    if (heading) {
      if (group.items.length) groups.push(group);
      group = { name: heading[1], items: [] };
      continue;
    }
    const item = line.match(/^\s*[-*]\s+(.+)$/);
    if (item) {
      const { text, annotations } = extractAnnotations(item[1]);
      if (text) group.items.push({ raw: text, annotations });
    }
  }
  if (group.items.length) groups.push(group);
  return groups;
}

/**
 * Numbered steps. Continuation lines are indented under their number, so a
 * line that is not a new `1.` gets folded into the step above it.
 */
function parseSteps(section) {
  if (!section) return [];
  const steps = [];

  for (const line of section.split(/\r?\n/)) {
    const start = line.match(/^\s*\d+\.\s+(.+)$/);
    if (start) {
      steps.push(start[1]);
    } else if (line.trim() && steps.length) {
      steps[steps.length - 1] += ' ' + line.trim();
    }
  }

  return steps.map((raw, i) => {
    const { text, annotations } = extractAnnotations(raw);
    // Convention: **Title** — body
    const titled = text.match(/^\*\*(.+?)\*\*\s*[—–-]\s*(.+)$/);
    return {
      index: i,
      title: titled ? titled[1] : null,
      body: titled ? titled[2] : text,
      raw: text,
      annotations,
    };
  });
}

/** Plain bullet list, used for Notes. */
function parseBullets(section) {
  if (!section) return [];
  return section
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*[-*]\s+(.+)$/))
    .filter(Boolean)
    .map((m) => extractAnnotations(m[1]).text)
    .filter(Boolean);
}

/** Parse a full recipe markdown file. Throws if frontmatter is missing. */
export function parseRecipe(markdown) {
  const source = markdown.replace(/^﻿/, '');
  const fm = source.match(FRONTMATTER);
  if (!fm) throw new Error('Recipe file is missing its --- frontmatter --- block.');

  const meta = parseFrontmatter(fm[1]);
  const sections = splitSections(source.slice(fm[0].length));

  return {
    meta,
    description: sections.__intro__ || '',
    ingredientGroups: parseIngredients(sections.ingredients),
    steps: parseSteps(sections.steps),
    notes: parseBullets(sections.notes),
    sections,
  };
}
