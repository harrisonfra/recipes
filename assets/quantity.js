// quantity.js — parse, scale, and re-format ingredient quantities.
//
// Real recipe lines are inconsistent, so the contract here is deliberately
// conservative: if a line cannot be parsed with confidence it is treated as
// fixed and passed through untouched. A quantity that does not scale is a
// small annoyance; a quantity scaled wrongly ruins the dish.

const UNI = '¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞';

const UNICODE_VALUE = {
  '¼': 1 / 4, '½': 1 / 2, '¾': 3 / 4, '⅐': 1 / 7, '⅑': 1 / 9, '⅒': 1 / 10,
  '⅓': 1 / 3, '⅔': 2 / 3, '⅕': 1 / 5, '⅖': 2 / 5, '⅗': 3 / 5, '⅘': 4 / 5,
  '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8,
};

// Fractions a cook can actually measure with standard cups and spoons.
// ⅜, ⅝ and ⅞ are all reachable (¼+⅛, ½+⅛, ¾+⅛), and ⅓/⅔ have their own
// measures. A sixth is deliberately absent — there is no way to measure it,
// so a value near ⅙ is better reported as the ⅛ you can actually hit.
const FRACTIONS = [
  [0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'],
  [3 / 8, '⅜'], [1 / 2, '½'], [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'],
  [7 / 8, '⅞'], [1, ''],
];

// Below half of the smallest fraction there is nothing honest to render:
// snapping up to ⅛ overstates a trace amount by three or four times, which
// is how a scaled-down recipe ends up inedibly salty. Unit stepping (⅛ cup
// -> 2 tbsp) is the real fix and lands in phase 6; until then, say so.
const SMALLEST = 1 / 8;
const TRACE = SMALLEST / 2;
const TRACE_LABEL = '<⅛';

// Units we recognize. Anything else is treated as part of the item name, so
// "2 large eggs" keeps "large eggs" intact rather than inventing a unit.
const ABBREVIATIONS = new Set([
  'c', 'tbsp', 'tbs', 'tb', 'T', 'tsp', 'ts', 't', 'oz', 'fl', 'lb', 'lbs',
  'g', 'gr', 'kg', 'mg', 'ml', 'cl', 'l', 'qt', 'pt', 'gal', 'pkg', 'in', 'cm',
]);

const WORDS = new Set([
  'cup', 'cups', 'tablespoon', 'tablespoons', 'teaspoon', 'teaspoons',
  'ounce', 'ounces', 'pound', 'pounds', 'gram', 'grams', 'kilogram',
  'kilograms', 'milliliter', 'milliliters', 'liter', 'liters', 'litre',
  'litres', 'quart', 'quarts', 'pint', 'pints', 'gallon', 'gallons',
  'pinch', 'pinches', 'dash', 'dashes', 'clove', 'cloves', 'can', 'cans',
  'stick', 'sticks', 'package', 'packages', 'slice', 'slices', 'sprig',
  'sprigs', 'head', 'heads', 'bunch', 'bunches', 'stalk', 'stalks',
  'handful', 'handfuls', 'jar', 'jars', 'bottle', 'bottles',
]);

/**
 * Unit ladders, for rewriting a scaled amount into something measurable.
 *
 * `fracs` is the set of fractions a cook can actually hit *in that unit*, and
 * it is what makes this work. ⅔ tbsp and ¾ cup are both exact, but only one
 * is a real measurement: nobody owns a two-thirds tablespoon, while ¾ cup is
 * a standard dry measure. So 2 tsp stays 2 tsp, and 12 tbsp becomes ¾ cup.
 *
 * Pints, quarts and gallons are deliberately absent — converting 12 tbsp to
 * ⅜ pint is arithmetically fine and useless in a kitchen.
 */
// `min` is the smallest amount worth stating in that unit, and it is what
// stops a third of a teaspoon from being described as a fraction of a cup.
// `tbsp` has min 1 because half a tablespoon is better said as 1½ tsp, while
// `cup` goes down to ¼ because quarter-cup measures sit in every drawer.
const LADDERS = [
  [
    { out: 'tsp', base: 1, min: 1 / 8, names: ['tsp', 'ts', 't', 'teaspoon', 'teaspoons'], fracs: [0, 1 / 8, 1 / 4, 1 / 2, 3 / 4] },
    { out: 'tbsp', base: 3, min: 1, names: ['tbsp', 'tbs', 'tb', 'T', 'tablespoon', 'tablespoons'], fracs: [0, 1 / 2] },
    { out: 'cup', base: 48, min: 1 / 4, names: ['cup', 'cups', 'c'], fracs: [0, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4] },
  ],
  [
    { out: 'g', base: 1, min: 1, names: ['g', 'gr', 'gram', 'grams'], fracs: [0] },
    { out: 'kg', base: 1000, min: 1, names: ['kg', 'kilogram', 'kilograms'], fracs: [0, 1 / 4, 1 / 2, 3 / 4] },
  ],
  [
    { out: 'oz', base: 1, min: 1 / 2, names: ['oz', 'ounce', 'ounces'], fracs: [0, 1 / 2] },
    { out: 'lb', base: 16, min: 1 / 4, names: ['lb', 'lbs', 'pound', 'pounds'], fracs: [0, 1 / 4, 1 / 2, 3 / 4] },
  ],
];

const STEP_TOLERANCE = 0.02;

// Unit abbreviations whose meaning depends on case.
const AMBIGUOUS = new Set(['t', 'T']);

function findRung(unitName) {
  const needle = String(unitName || '').toLowerCase();
  for (const ladder of LADDERS) {
    for (const rung of ladder) {
      // 'T' means tablespoon and 't' teaspoon, so those two match case-
      // sensitively. Nothing else is ambiguous: 'C' is a cup either way.
      const match = rung.names.some((n) =>
        AMBIGUOUS.has(n) ? n === unitName : n.toLowerCase() === needle
      );
      if (match) return { ladder, rung };
    }
  }
  return null;
}

function measurableIn(value, rung) {
  if (value < rung.min - STEP_TOLERANCE) return false;
  const whole = Math.floor(value + STEP_TOLERANCE);
  const frac = value - whole;
  return rung.fracs.some((f) => Math.abs(frac - f) <= STEP_TOLERANCE);
}

/**
 * Pick the friendliest unit on the ladder for a scaled amount.
 * Returns `{ unit, scale }` where `newValue = oldValue * scale`, or null to
 * leave the amount as it is.
 */
export function chooseUnit(value, unitName) {
  const found = findRung(unitName);
  if (!found) return null;

  const { ladder, rung } = found;
  const inBase = value * rung.base;

  // Largest unit first: prefer "¾ cup" over "12 tbsp".
  for (let i = ladder.length - 1; i >= 0; i -= 1) {
    const candidate = ladder[i];
    if (measurableIn(inBase / candidate.base, candidate)) {
      return candidate === rung ? null : { unit: candidate.out, scale: rung.base / candidate.base };
    }
  }
  return null;
}

const NUM = `(?:\\d+\\s+\\d+\\/\\d+|\\d+\\s*[${UNI}]|\\d+\\/\\d+|[${UNI}]|\\d+(?:\\.\\d+)?)`;
const LEADING = new RegExp(`^\\s*(${NUM})(?:\\s*(?:-|–|—|to)\\s*(${NUM}))?\\s*(.*)$`, 's');
const SECOND = new RegExp(`^(${NUM})\\s*(.*)$`, 's');

/** Numeric value of a single token: "1 1/2", "1½", "3/4", "½", "2.5", "2". */
export function tokenValue(token) {
  const t = String(token).trim();

  const wholeUnicode = t.match(new RegExp(`^(\\d+)\\s*([${UNI}])$`));
  if (wholeUnicode) return Number(wholeUnicode[1]) + UNICODE_VALUE[wholeUnicode[2]];

  const wholeAscii = t.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (wholeAscii) return Number(wholeAscii[1]) + Number(wholeAscii[2]) / Number(wholeAscii[3]);

  if (t.length === 1 && UNICODE_VALUE[t] !== undefined) return UNICODE_VALUE[t];

  const ascii = t.match(/^(\d+)\/(\d+)$/);
  if (ascii) return Number(ascii[1]) / Number(ascii[2]);

  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Render a number the way a recipe would write it: 1.5 -> "1½". */
export function formatNumber(n) {
  if (!Number.isFinite(n) || n <= 0) return '0';

  // Large amounts do not want eighths; nobody measures 12⅜ cups.
  if (n >= 10) return String(Math.round(n));

  if (n < TRACE) return TRACE_LABEL;

  let whole = Math.floor(n);
  const remainder = n - whole;

  let best = FRACTIONS[0];
  for (const entry of FRACTIONS) {
    if (Math.abs(remainder - entry[0]) < Math.abs(remainder - best[0])) best = entry;
  }

  // Snapping upward can carry into the whole number: 1.97 -> 2.
  if (best[0] === 1) {
    whole += 1;
    best = FRACTIONS[0];
  }

  if (whole === 0 && best[1] === '') return TRACE_LABEL;
  if (best[1] === '') return String(whole);
  return whole === 0 ? best[1] : `${whole}${best[1]}`;
}

function pluralize(unit, value) {
  if (!WORDS.has(unit.toLowerCase())) return unit;

  const singular = unit.replace(/(?:es|s)$/i, '');
  const needsPlural = value > 1;
  const isPlural = /(?:es|s)$/i.test(unit);

  if (needsPlural === isPlural) return unit;
  if (!needsPlural) return singular;
  return /[hsxz]$/i.test(singular) ? `${singular}es` : `${singular}s`;
}

/**
 * Pull a leading unit off the text after a quantity, if it is one we know.
 *
 * The boundary admits '+' as well as whitespace so that "¼ C+1 Tb" still
 * finds the C; without that the unit is swallowed into the item name.
 */
function takeUnit(text) {
  const m = text.match(/^([A-Za-z]+)\.?(?=[\s+]|$)/);
  if (!m) return null;

  const candidate = m[1];
  const rest = text.slice(m[0].length);

  if (ABBREVIATIONS.has(candidate) || ABBREVIATIONS.has(candidate.toLowerCase())) {
    return { unit: candidate, unitIsWord: false, rest };
  }
  if (WORDS.has(candidate.toLowerCase())) {
    return { unit: candidate, unitIsWord: true, rest };
  }
  return null;
}

/**
 * Split an ingredient line into a quantity part and an item part.
 *
 * `fixed` means "render this untouched". Note this deviates from the original
 * plan, which also keyed off phrases like "to taste" and "as needed": those
 * misfire on lines such as "2 tsp orange zest, optional", which has a real
 * quantity and should scale. A line with no leading number is fixed anyway,
 * which covers "Pinch of salt" and "Salt to taste" without guessing.
 */
export function parseQuantity(raw, annotations = {}) {
  const text = String(raw).trim();

  if (annotations.qty) {
    const override = parseQuantity(`${annotations.qty} ${text}`);
    if (!override.fixed) return { ...override, item: text };
  }

  const base = { raw: text, qtyText: '', item: text, low: null, high: null, unit: null, fixed: true };

  if (annotations.fixed) return base;

  const m = text.match(LEADING);
  if (!m) return base;

  let low = tokenValue(m[1]);
  const high = m[2] ? tokenValue(m[2]) : null;
  if (low === null || low <= 0) return base;

  let rest = m[3] || '';
  let unit = null;
  let unitIsWord = false;

  const taken = takeUnit(rest);
  if (taken) ({ unit, unitIsWord, rest } = taken);

  // Compound measures: "¼ C + 1 Tb" is one amount written in two units,
  // because a quarter cup plus a tablespoon has no name of its own. Summing
  // them into the leading unit is the only safe reading -- scaling only the
  // first half gives "½ C + 1 Tb", which looks right and is wrong. When
  // the two halves cannot be summed (different ladders, an unknown unit, a
  // range) the line is left fixed, per the contract at the top of this file.
  const plus = rest.match(/^\s*(?:\+|plus\b)\s*/i);
  if (plus) {
    const second = rest.slice(plus[0].length).match(SECOND);
    const addend = second ? tokenValue(second[1]) : null;
    const other = second ? takeUnit(second[2]) : null;
    const here = unit ? findRung(unit) : null;
    const there = other ? findRung(other.unit) : null;

    if (!here || !there || here.ladder !== there.ladder) return base;
    if (addend === null || addend <= 0 || high !== null) return base;

    low += (addend * there.rung.base) / here.rung.base;
    rest = other.rest;
  }

  // The original text of the quantity, so an unscaled render is byte-identical
  // to the file rather than a reformatting of it.
  const qtyText = text.slice(0, text.length - rest.length).trim();

  return { raw: text, qtyText, item: rest.trim(), low, high, unit, unitIsWord, fixed: false };
}

/** The quantity string at a given scale factor. */
export function formatQuantity(parsed, factor = 1) {
  if (parsed.fixed || factor === 1) return parsed.qtyText || '';

  let low = parsed.low * factor;
  let high = parsed.high !== null ? parsed.high * factor : null;
  let unit = parsed.unit;
  let unitIsWord = parsed.unitIsWord;

  // A range is stepped as a whole, from its upper bound, so it never comes out
  // as "¼ cup–6 tbsp".
  const stepped = unit ? chooseUnit(high ?? low, unit) : null;
  if (stepped) {
    low *= stepped.scale;
    if (high !== null) high *= stepped.scale;
    unit = stepped.unit;
    unitIsWord = WORDS.has(unit);
  }

  let out = formatNumber(low);
  if (high !== null) out += `–${formatNumber(high)}`;

  if (unit) out += ` ${unitIsWord ? pluralize(unit, high ?? low) : unit}`;
  return out;
}

/**
 * The bare name of an ingredient, for a shopping list.
 *
 * A list you read while walking round a shop wants "milk", not "1/4 C + 1 Tb"
 * and not "milk, divided" -- the amount and the prep note are both instructions
 * for the kitchen, not for the shop. Only leading measure-words and trailing
 * kitchen notes are removed; the name itself is never guessed at.
 */
export function shoppingName(text) {
  let out = String(text || '').trim();

  // A line marked fixed still carries its amount in the text -- "2-3 tbsp
  // water" -- so strip a leading measure here too. Only when a unit we know
  // follows the number, so that "2% milk" keeps its name.
  const measured = out.match(LEADING);
  if (measured) {
    const taken = takeUnit(measured[3] || '');
    if (taken) out = taken.rest.trim();
  }
  out = out.replace(/^(?:an?|some)\s+/i, '');
  out = out.replace(/^(?:pinch|dash|splash|handful|drizzle|sprinkle|squeeze|knob)(?:es|s)?\s+of\s+/i, '');
  out = out.replace(/,?\s+(?:to\s+taste|as\s+needed|for\s+serving|for\s+garnish|for\s+dusting|optional|divided\s+use|divided)\.?$/i, '');
  return out.trim();
}

/** Convenience: whole line at a scale factor, as `{ qty, item }`. */
export function scaleIngredient(raw, factor, annotations = {}) {
  const parsed = parseQuantity(raw, annotations);
  return {
    qty: formatQuantity(parsed, factor),
    item: parsed.fixed ? parsed.raw : parsed.item,
    fixed: parsed.fixed,
  };
}
