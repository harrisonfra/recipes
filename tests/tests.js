// tests.js — assertions for the pure modules. No npm, no runner; open
// tests/test.html over http and read the page.

import {
  parseQuantity, formatQuantity, formatNumber, tokenValue, scaleIngredient, chooseUnit,
  shoppingName,
} from '../assets/quantity.js';
import { parseRecipe, inline, plain } from '../assets/parse.js';
import {
  detectDurations,
  parseTimerAnnotation,
  formatRemaining,
  formatElapsed,
  formatDurationLabel,
} from '../assets/timers.js';
import { selectRecipes, tagCounts, totalMinutes } from '../assets/index.js';

const results = [];

function check(group, name, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  results.push({ group, name, pass, actual, expected });
}

// ---------------------------------------------------------------- tokenValue

const G1 = 'tokenValue';
check(G1, 'integer', tokenValue('2'), 2);
check(G1, 'decimal', tokenValue('1.5'), 1.5);
check(G1, 'ascii fraction', tokenValue('1/2'), 0.5);
check(G1, 'whole + ascii fraction', tokenValue('1 1/2'), 1.5);
check(G1, 'unicode fraction', tokenValue('½'), 0.5);
check(G1, 'whole + unicode, joined', tokenValue('1½'), 1.5);
check(G1, 'whole + unicode, spaced', tokenValue('1 ½'), 1.5);
check(G1, 'thirds', tokenValue('⅓'), 1 / 3);
check(G1, 'not a number', tokenValue('pinch'), null);

// -------------------------------------------------------------- formatNumber

const G2 = 'formatNumber';
check(G2, 'whole stays whole', formatNumber(2), '2');
check(G2, 'half', formatNumber(0.5), '½');
check(G2, 'whole and half', formatNumber(1.5), '1½');
check(G2, 'third', formatNumber(1 / 3), '⅓');
check(G2, 'two thirds from scaling a third', formatNumber((1 / 3) * 2), '⅔');
check(G2, 'third scaled by 1.5 is a half', formatNumber((1 / 3) * 1.5), '½');
check(G2, 'three quarters', formatNumber(0.75), '¾');
check(G2, 'snapping carries into the whole', formatNumber(1.97), '2');
check(G2, 'large amounts drop fractions', formatNumber(12.4), '12');
check(G2, 'exactly an eighth', formatNumber(0.125), '⅛');
// No spoon measures a sixth, so report the eighth a cook can actually hit.
check(G2, 'a sixth becomes a measurable eighth', formatNumber(1 / 6), '⅛');
check(G2, 'halving a third of a teaspoon',
  scaleIngredient('⅓ tsp cinnamon', 0.5).qty, '⅛ tsp');
check(G2, 'just under an eighth still rounds to it', formatNumber(0.11), '⅛');
// Never silently overstate a trace amount, and never render "0".
check(G2, 'trace amounts are reported as trace', formatNumber(0.02), '<⅛');
check(G2, 'a third scaled to an eighth is a trace', formatNumber((1 / 3) * 0.125), '<⅛');
check(G2, 'never renders zero', formatNumber(0.001), '<⅛');

// ------------------------------------------------------------- parseQuantity

const G3 = 'parseQuantity';

const cup = parseQuantity('1 cup pecan halves');
check(G3, 'value', cup.low, 1);
check(G3, 'unit', cup.unit, 'cup');
check(G3, 'item', cup.item, 'pecan halves');
check(G3, 'not fixed', cup.fixed, false);

const range = parseQuantity('2–3 tbsp water');
check(G3, 'range low', range.low, 2);
check(G3, 'range high', range.high, 3);
check(G3, 'range unit', range.unit, 'tbsp');

check(G3, 'hyphen range', parseQuantity('2-3 tbsp water').high, 3);
check(G3, 'word range', parseQuantity('2 to 3 tbsp water').high, 3);

const noUnit = parseQuantity('2 large eggs');
check(G3, 'no unit means no invented unit', noUnit.unit, null);
check(G3, 'unknown words stay in the item', noUnit.item, 'large eggs');

check(G3, 'no leading number is fixed', parseQuantity('Pinch cayenne pepper').fixed, true);
check(G3, 'salt to taste is fixed', parseQuantity('Salt to taste').fixed, true);
check(G3, 'a quantity plus "optional" still scales', parseQuantity('2 tsp orange zest, optional').fixed, false);
check(G3, 'unicode with unit', parseQuantity('1½ tsp ground cinnamon').low, 1.5);

// ------------------------------------------------------------- annotations

const G4 = 'annotations';
check(G4, '<!-- fixed --> forces fixed', parseQuantity('2–3 tbsp water', { fixed: true }).fixed, true);

const override = parseQuantity('a good splash of milk', { qty: '2 tbsp' });
check(G4, '<!-- qty --> supplies a value', override.low, 2);
check(G4, '<!-- qty --> supplies a unit', override.unit, 'tbsp');
check(G4, '<!-- qty --> keeps the original item text', override.item, 'a good splash of milk');

// ---------------------------------------------------------------- round trip

const G5 = 'round trip';
const originals = [
  '1 cup pecan halves',
  '⅓ cup granulated sugar',
  '1½ tsp ground cinnamon',
  '2–3 tbsp water',
  '2 large eggs',
  '1 1/2 cups yellow cornmeal',
  'Pinch cayenne pepper',
];
for (const line of originals) {
  // Rebuild through the same path the renderer uses, so this tests the real
  // contract rather than a reimplementation of it.
  const { qty, item } = scaleIngredient(line, 1);
  check(G5, `factor 1 reproduces "${line}"`, [qty, item].filter(Boolean).join(' '), line);
}

// -------------------------------------------------------------------- scaling

const G6 = 'scaling';
const s = (line, factor) => scaleIngredient(line, factor).qty;

check(G6, 'double a cup', s('1 cup pecan halves', 2), '2 cups');
check(G6, 'halve a cup', s('1 cup pecan halves', 0.5), '½ cup');
// Recipes write "⅔ cup", not "⅔ cups" — a unit stays singular below one.
check(G6, 'double a third stays singular', s('⅓ cup granulated sugar', 2), '⅔ cup');
check(G6, 'triple a third gives a whole', s('⅓ cup granulated sugar', 3), '1 cup');
check(G6, 'scale a range', s('2–3 tbsp water', 2), '4–6 tbsp');
check(G6, 'x1.5 on a half', s('½ tsp vanilla extract', 1.5), '¾ tsp');
check(G6, 'x0.75 stays readable', s('1 cup brown sugar', 0.75), '¾ cup');
check(G6, 'abbreviations do not pluralize', s('2 tsp cinnamon', 2), '4 tsp');
check(G6, 'singularize when scaling down', s('2 cups flour', 0.5), '1 cup');
check(G6, 'pinch pluralizes correctly', s('1 pinch saffron', 3), '3 pinches');
check(G6, 'no unit still scales', s('2 large eggs', 2), '4');
// Scaling 8 servings down to 1 must never round a trace up to a measurable
// amount. Since phase 6, unit stepping resolves most of these outright.
check(G6, 'a small cup amount becomes teaspoons', s('⅓ cup granulated sugar', 0.125), '2 tsp');
check(G6, 'a real trace still says so', s('¼ tsp kosher salt', 0.125), '<⅛ tsp');
check(G6, 'fixed lines pass through', scaleIngredient('Pinch cayenne pepper', 4).item, 'Pinch cayenne pepper');
check(G6, 'fixed lines get no quantity', scaleIngredient('Pinch cayenne pepper', 4).qty, '');

// scaled values survive a re-parse
const doubled = scaleIngredient('⅓ cup granulated sugar', 2);
check(G6, 'scaled output re-parses', parseQuantity(`${doubled.qty} ${doubled.item}`).low, 2 / 3);

// --------------------------------------------------------------------- parse

const G7 = 'parseRecipe';
const SAMPLE = `---
title: Test Recipe
slug: test-recipe
servings: 4
tags: [a, b]
image: null
---

Intro line.

## Ingredients

- 1 cup flour
- 2–3 tbsp water <!-- fixed -->

## Steps

1. **Do a thing** — Stir it well.
2. Wait for it. <!-- timer: 3m -->

## Notes

- A note.
`;

const parsed = parseRecipe(SAMPLE);
check(G7, 'servings is a number', typeof parsed.meta.servings, 'number');
check(G7, 'tags is an array', parsed.meta.tags, ['a', 'b']);
check(G7, 'null image', parsed.meta.image, null);
check(G7, 'description', parsed.description, 'Intro line.');
check(G7, 'ingredient count', parsed.ingredientGroups[0].items.length, 2);
check(G7, 'fixed annotation captured', parsed.ingredientGroups[0].items[1].annotations.fixed, true);
check(G7, 'annotation stripped from text', parsed.ingredientGroups[0].items[1].raw, '2–3 tbsp water');
check(G7, 'step title split', parsed.steps[0].title, 'Do a thing');
check(G7, 'step body split', parsed.steps[0].body, 'Stir it well.');
check(G7, 'untitled step', parsed.steps[1].title, null);
check(G7, 'timer annotation captured', parsed.steps[1].annotations.timer, '3m');
check(G7, 'notes', parsed.notes, ['A note.']);

// -------------------------------------------------------------------- inline

const G8 = 'inline (escaping)';
check(G8, 'script tags are inert', inline('<img src=x onerror=alert(1)>'),
  '&lt;img src=x onerror=alert(1)&gt;');
check(G8, 'ampersand', inline('salt & pepper'), 'salt &amp; pepper');
check(G8, 'bold', inline('**Boil** it'), '<strong>Boil</strong> it');
check(G8, 'italic', inline('*gently*'), '<em>gently</em>');
check(G8, 'javascript: links are refused', inline('[click](javascript:alert(1))'), 'click');
check(G8, 'parens in urls survive',
  inline('[p](https://en.wikipedia.org/wiki/Praline_(confection))'),
  '<a href="https://en.wikipedia.org/wiki/Praline_(confection)" rel="noopener noreferrer" target="_blank">p</a>');

// ------------------------------------------------------------- unit stepping

const G13 = 'unit stepping';

// Step up when a larger unit is a real measure.
check(G13, '3 tsp is a tablespoon', chooseUnit(3, 'tsp').unit, 'tbsp');
check(G13, '1 tsp doubled to 2 tsp stays tsp', s('1 tsp vanilla', 2), '2 tsp');
check(G13, '1½ tsp doubled becomes 1 tbsp', s('1½ tsp ground cinnamon', 2), '1 tbsp');
check(G13, '6 tbsp doubled becomes ¾ cup', s('6 tbsp brown sugar', 2), '¾ cup');
check(G13, '½ cup doubled is 1 cup', s('½ cup brown sugar', 2), '1 cup');
check(G13, '¾ cup doubled is 1½ cups', s('¾ cup flour', 2), '1½ cups');

// Step down when the amount falls below a measurable fraction of its unit.
check(G13, '2 tbsp halved twice becomes tsp', s('2 tbsp salted butter', 0.25), '1½ tsp');
check(G13, '1 cup at an eighth becomes 2 tbsp', s('1 cup pecan halves', 0.125), '2 tbsp');
check(G13, '⅓ cup at an eighth becomes 2 tsp', s('⅓ cup granulated sugar', 0.125), '2 tsp');
check(G13, '¼ cup halved is 2 tbsp', s('¼ cup milk', 0.5), '2 tbsp');

// Leave alone what is already the best way to say it.
check(G13, '6 tbsp is not ⅜ cup', s('3 tbsp brown sugar', 2), '6 tbsp');
check(G13, '2 tsp is not ⅔ tbsp', s('1 tsp cinnamon', 2), '2 tsp');
check(G13, '5 tbsp has no better form', chooseUnit(5, 'tbsp'), null);
check(G13, '6 tbsp has no better form either', chooseUnit(6, 'tbsp'), null);

// Weight ladders.
// 1.2 kg is not a round measure, so grams are the better answer here.
check(G13, 'grams stay grams when kg would be awkward', s('600 g flour', 2), '1200 g');
check(G13, 'grams climb when kilograms are clean', s('600 g flour', 2.5), '1½ kg');
check(G13, 'ounces climb to pounds', s('8 oz butter', 2), '1 lb');
check(G13, 'quarter pounds are a real measure', s('1 lb butter', 0.25), '¼ lb');

// Unknown units are never converted.
check(G13, 'unknown units are left alone', s('2 large eggs', 2), '4');
check(G13, 'cloves are not a ladder', s('2 cloves garlic', 2), '4 cloves');

// The trace case from phase 3 now resolves properly instead of reading "<⅛".
check(G13, 'trace sugar becomes a real measure', s('⅓ cup granulated sugar', 0.125), '2 tsp');
check(G13, 'a genuine trace still says so', s('¼ tsp kosher salt', 0.125), '<⅛ tsp');

check(G13, 'chooseUnit reports no change as null', chooseUnit(2, 'tsp'), null);
check(G13, 'chooseUnit steps 12 tbsp to cups', chooseUnit(12, 'tbsp').unit, 'cup');

// ---------------------------------------------------------- timer detection

const G9 = 'duration detection';
const MIN = 60000;
const durations = (t) => detectDurations(t).map((d) => [d.label, d.ms]);

check(G9, 'plain minutes', durations('Cook for 20 minutes.'), [['20 min', 20 * MIN]]);
check(G9, 'a range offers the upper bound',
  durations('Cook, stirring, 2–3 minutes.'), [['2–3 min', 3 * MIN]]);
check(G9, 'hyphen range', durations('Bake 20-25 minutes.'), [['20–25 min', 25 * MIN]]);
check(G9, '"about" is tolerated', durations('about 1 minute'), [['1 min', MIN]]);
check(G9, 'seconds', durations('Stir for 30 seconds.'), [['30 secs', 30000]]);
check(G9, 'hours', durations('Rest for 2 hours.'), [['2 hrs', 7200000]]);
check(G9, 'abbreviations', durations('Chill 45 min.'), [['45 min', 45 * MIN]]);

// The negative cases matter more than the positive ones here.
check(G9, 'a temperature is not a duration', durations('Bake at 350°F.'), []);
check(G9, 'oven temp plus a real time finds only the time',
  durations('Bake at 325°F for 5–10 minutes to harden the coating.'), [['5–10 min', 10 * MIN]]);
check(G9, '"overnight" has no number', durations('Chill overnight.'), []);
check(G9, '"a few minutes" has no number', durations('Let cool for a few minutes.'), []);
check(G9, 'pan sizes are not durations', durations('Use a 9x13 inch pan.'), []);
check(G9, 'several durations in one step',
  durations('Boil 3 minutes, then rest 30 seconds.'),
  [['3 min', 3 * MIN], ['30 secs', 30000]]);

const G10 = 'timer annotations';
check(G10, 'minutes', parseTimerAnnotation('3m'), 3 * MIN);
check(G10, 'seconds', parseTimerAnnotation('90s'), 90000);
check(G10, 'compound', parseTimerAnnotation('1h30m'), 90 * MIN);
check(G10, 'bare number means minutes', parseTimerAnnotation('45'), 45 * MIN);
check(G10, 'nothing', parseTimerAnnotation(undefined), null);
check(G10, 'nonsense', parseTimerAnnotation('soon'), null);

const G11 = 'timer formatting';
check(G11, 'under a minute', formatRemaining(9000), '0:09');
check(G11, 'minutes and seconds', formatRemaining(185000), '3:05');
check(G11, 'rounds up the partial second', formatRemaining(2500), '0:03');
check(G11, 'never negative', formatRemaining(-5000), '0:00');
check(G11, 'past an hour', formatRemaining(3725000), '1:02:05');
check(G11, 'elapsed, fresh', formatElapsed(20000), 'just now');
check(G11, 'elapsed, minutes', formatElapsed(4 * MIN), '4 min ago');
check(G11, 'elapsed, hours', formatElapsed(125 * MIN), '2 hrs ago');
check(G11, 'annotation label', formatDurationLabel(3 * MIN), '3 min');
check(G11, 'annotation label, compound', formatDurationLabel(90 * MIN), '1 hr 30 min');

// ------------------------------------------------------------ index selection

const G12 = 'index selection';
const CATALOG = [
  { slug: 'praline-pecans', title: 'Praline Pecans', description: 'Stovetop pralines.',
    tags: ['dessert', 'candy', 'nuts'], prep_minutes: 5, cook_minutes: 20,
    source_name: 'The Weary Chef', added: '2026-08-23' },
  { slug: 'easy-candied-pecans', title: 'Easy Candied Pecans', description: 'Skillet pecans.',
    tags: ['snack', 'nuts', 'quick'], prep_minutes: 5, cook_minutes: 5,
    source_name: 'Inspired Taste', added: '2026-08-20' },
  { slug: 'no-times', title: 'Aunt Marys Fudge', description: 'No timings recorded.',
    tags: ['dessert'], added: '2026-08-25' },
];

const slugs = (opts) => selectRecipes(CATALOG, opts).map((r) => r.slug);

check(G12, 'default sort is alphabetical', slugs({}),
  ['no-times', 'easy-candied-pecans', 'praline-pecans']);
check(G12, 'quickest first', slugs({ sort: 'time' }),
  ['easy-candied-pecans', 'praline-pecans', 'no-times']);
check(G12, 'recipes without a time sort last, not first',
  selectRecipes(CATALOG, { sort: 'time' }).at(-1).slug, 'no-times');
check(G12, 'recently added first', slugs({ sort: 'added' }),
  ['no-times', 'praline-pecans', 'easy-candied-pecans']);

check(G12, 'search matches the title', slugs({ query: 'praline' }), ['praline-pecans']);
check(G12, 'search is case insensitive', slugs({ query: 'PRALINE' }), ['praline-pecans']);
check(G12, 'search matches a tag', slugs({ query: 'snack' }), ['easy-candied-pecans']);
check(G12, 'search matches the source', slugs({ query: 'weary' }), ['praline-pecans']);
check(G12, 'search matches the description', slugs({ query: 'skillet' }), ['easy-candied-pecans']);
check(G12, 'no match is empty, not everything', slugs({ query: 'zzzz' }), []);

check(G12, 'one tag filters', slugs({ tags: ['nuts'] }),
  ['easy-candied-pecans', 'praline-pecans']);
check(G12, 'two tags narrow rather than widen', slugs({ tags: ['nuts', 'dessert'] }),
  ['praline-pecans']);
check(G12, 'contradictory tags give nothing', slugs({ tags: ['snack', 'candy'] }), []);
check(G12, 'search and tags combine',
  slugs({ query: 'pecans', tags: ['quick'] }), ['easy-candied-pecans']);

check(G12, 'selection does not mutate the input',
  CATALOG.map((r) => r.slug),
  ['praline-pecans', 'easy-candied-pecans', 'no-times']);

check(G12, 'tag counts, most common first', tagCounts(CATALOG).slice(0, 2),
  [{ tag: 'dessert', count: 2 }, { tag: 'nuts', count: 2 }]);
check(G12, 'total minutes', totalMinutes(CATALOG[0]), 25);
check(G12, 'no times means null', totalMinutes(CATALOG[2]), null);

// --------------------------------------------------------------------- plain

const G14 = 'plain text';
check(G14, 'passes plain text through', plain('pecan halves'), 'pecan halves');
check(G14, 'unwraps bold', plain('**pecan** halves'), 'pecan halves');
check(G14, 'unwraps italic', plain('*pecan* halves'), 'pecan halves');
check(G14, 'keeps link text, drops url',
  plain('[demerara sugar](https://example.com/sugar)'), 'demerara sugar');
check(G14, 'link with parens in the url',
  plain('[praline](https://en.wikipedia.org/wiki/Praline_(confection))'), 'praline');
check(G14, 'does not escape, unlike inline', plain('salt & pepper'), 'salt & pepper');
check(G14, 'collapses whitespace', plain('kosher   salt'), 'kosher salt');
check(G14, 'trims', plain('  butter  '), 'butter');
check(G14, 'null is empty', plain(null), '');
// The clipboard copy leans on this: the HTML path must stay escaped, the text
// path must not, and neither may leak the other's output.
check(G14, 'inline still escapes', inline('salt & pepper'), 'salt &amp; pepper');

// ---------------------------------------------------------------- compounds

const G15 = 'compound measures';
const compound = parseQuantity('¼ C + 1 Tb milk');
check(G15, 'not fixed', compound.fixed, false);
check(G15, 'both halves are the quantity', compound.qtyText, '¼ C + 1 Tb');
check(G15, 'item excludes the second unit', compound.item, 'milk');
// ¼ cup + 1 tbsp is 15 tsp, which is 0.3125 of a cup.
check(G15, 'summed into the leading unit', compound.low, 0.3125);
check(G15, 'unscaled text is the file text', formatQuantity(compound, 1), '¼ C + 1 Tb');
// The whole point: the old parser doubled the ¼ and left the 1 Tb alone.
check(G15, 'doubles as one amount', formatQuantity(compound, 2), '10 tbsp');
check(G15, 'halves as one amount', formatQuantity(compound, 0.5), '2½ tbsp');
check(G15, 'no space around the plus',
  parseQuantity('¼ C+1 Tb flour').item, 'flour');
check(G15, 'the word plus works too',
  parseQuantity('1 cup plus 2 tbsp cream').item, 'cream');
check(G15, 'weights compound as well',
  formatQuantity(parseQuantity('1 lb + 4 oz beef'), 2), '2½ lb');
check(G15, 'uppercase C is a cup', chooseUnit(0.0625, 'C'), { unit: 'tbsp', scale: 48 / 3 });
check(G15, 'lowercase t is still a teaspoon', chooseUnit(3, 't'), { unit: 'tbsp', scale: 1 / 3 });
// Unsummable halves are left fixed: an unscaled amount is a nuisance, a
// wrongly scaled one ruins the dish.
check(G15, 'mixed ladders stay fixed', parseQuantity('1 cup + 2 oz cheese').fixed, true);
check(G15, 'unknown second unit stays fixed', parseQuantity('1 cup + 2 bags x').fixed, true);
check(G15, 'a range plus a compound stays fixed',
  parseQuantity('2-3 tbsp + 1 tsp water').fixed, true);
check(G15, 'plush is not plus', parseQuantity('2 cups plush toys').item, 'plush toys');

// ------------------------------------------------------------- shopping name

const G16 = 'shopping names';
check(G16, 'plain name survives', shoppingName('pecan halves'), 'pecan halves');
check(G16, 'drops a measure word', shoppingName('dash of vanilla'), 'vanilla');
check(G16, 'drops an article and a measure word',
  shoppingName('a pinch of kosher salt'), 'kosher salt');
check(G16, 'drops a kitchen note', shoppingName('butter, divided'), 'butter');
check(G16, 'drops to taste', shoppingName('salt to taste'), 'salt');
check(G16, 'drops optional', shoppingName('orange zest, optional'), 'orange zest');
check(G16, 'keeps a name that merely contains a note word',
  shoppingName('dashi stock'), 'dashi stock');
// A line the author marked fixed keeps its amount in the raw text, so the
// shopping name has to strip one here as well.
check(G16, 'drops a fixed line’s amount',
  shoppingName('2–3 tbsp water'), 'water');
check(G16, 'drops a plain amount', shoppingName('1 cup pecan halves'), 'pecan halves');
check(G16, 'a number with no unit is part of the name',
  shoppingName('2% milk'), '2% milk');
check(G16, 'unrecognised unit is part of the name',
  shoppingName('2 large eggs'), '2 large eggs');
check(G16, 'empty stays empty', shoppingName(''), '');

// --------------------------------------------------------------------- render

const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
window.__results = { passed, failed, failures: results.filter((r) => !r.pass) };

const groups = [...new Set(results.map((r) => r.group))];
document.getElementById('summary').innerHTML =
  `<span class="${failed ? 'bad' : 'good'}">${passed} passed, ${failed} failed</span>`;

document.getElementById('out').innerHTML = groups
  .map((g) => {
    const rows = results
      .filter((r) => r.group === g)
      .map(
        (r) => `<li class="${r.pass ? 'good' : 'bad'}">
          <span class="mark">${r.pass ? '✓' : '✗'}</span>
          <span>${r.name}</span>
          ${r.pass ? '' : `<code>expected ${JSON.stringify(r.expected)}, got ${JSON.stringify(r.actual)}</code>`}
        </li>`
      )
      .join('');
    return `<section><h2>${g}</h2><ul>${rows}</ul></section>`;
  })
  .join('');
