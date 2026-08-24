# Recipe Site — Build Plan

A static site that renders recipes with adjustable servings, per-step timers, and a
cook-friendly step view. Recipes are markdown files in the repo, produced by a local
scraper and committed to GitHub.

**Stack:** plain HTML/CSS/JS, no build step · Python scraper as a local dev tool
**Hosting:** Vercel (recommended) or GitHub Pages

---

## 1. Architecture

Three pieces, cleanly separated:

| Piece | Runs | Job |
|---|---|---|
| `tools/scrape.py` | your machine, on demand | URL → normalized `recipes/<slug>.md` |
| `tools/reindex.py` | after any recipe change | all `.md` frontmatter → `recipes/index.json` |
| the site | the browser | fetch `.md`, parse, render, scale, time |

The markdown files are the single source of truth. `index.json` is a derived
manifest and is safe to delete and regenerate at any time.

### Why a manifest is required

A browser cannot list a directory over HTTP. Something must tell the site which
recipes exist. `reindex.py` writes `recipes/index.json` containing just enough
per-recipe metadata to render the index page and run search without fetching
every markdown file:

```json
{
  "generated": "2026-08-23T18:40:00Z",
  "recipes": [
    { "slug": "praline-pecans", "title": "Praline Pecans", "tags": ["dessert","candy"],
      "servings": 8, "prep_minutes": 5, "cook_minutes": 20, "image": null }
  ]
}
```

The full recipe body is only fetched when you open a recipe.

### Repo layout

```
recipe-site/
├── index.html              # recipe index / search
├── recipe.html             # single recipe (?r=praline-pecans)
├── assets/
│   ├── app.css
│   ├── index.js            # index page
│   ├── recipe.js           # recipe page wiring
│   ├── parse.js            # markdown -> recipe object
│   ├── quantity.js         # parse / scale / format quantities
│   └── timers.js           # timer engine
├── recipes/
│   ├── index.json          # GENERATED - do not hand-edit
│   ├── praline-pecans.md
│   └── easy-candied-pecans.md
├── tools/
│   ├── scrape.py
│   ├── reindex.py
│   └── requirements.txt
├── tests/
│   ├── test.html           # in-browser assertion runner
│   └── fixtures/
├── .nojekyll               # GitHub Pages only
└── PLAN.md
```

---

## 2. The recipe file format

This is the contract between the scraper and the site. Get it right before
writing anything else.

```markdown
---
title: Praline Pecans
slug: praline-pecans
source: https://wearychef.com/recipe/praline-pecans-recipe/
source_name: The Weary Chef
servings: 8
yield_noun: servings
prep_minutes: 5
cook_minutes: 20
tags: [dessert, candy, nuts]
image: null
added: 2026-08-23
---

Buttery southern-style praline pecans made on the stovetop.

## Ingredients

- 1 cup pecan halves
- 2 tbsp salted butter
- ⅓ cup granulated sugar
- ½ cup brown sugar
- ⅓ tsp cinnamon
- ½ tsp vanilla extract
- ¼ tsp kosher salt
- 2–3 tbsp water <!-- fixed -->

## Steps

1. **Combine sugars and spices** — Add both sugars, salt, cinnamon, and water to a saucepan over medium-high heat. Stir until well combined.
2. **Boil the mixture** — Bring to a boil, stirring often, until smooth. <!-- timer: 3m -->
3. **Add butter and vanilla** — Off heat, add the butter and vanilla. Stir until melted.
4. **Add the pecans** — Stir until fully coated.
5. **Cool and set** — Spoon onto greased foil. Let cool a few minutes. <!-- timer: 5m -->

## Notes

- Several reviewers found 3 tbsp water made the glaze runny; closer to 2 tbsp is better.
- Use heavy cream instead of water for a richer praline.
```

### Design decisions

**Plain markdown, no custom syntax.** Ingredients are ordinary list items. The site
parses quantities out of them. This keeps the files readable, hand-editable, and
correctly rendered on GitHub.

**Annotations are HTML comments.** They are invisible in GitHub's rendered view but
available to the parser:

| Annotation | Effect |
|---|---|
| `<!-- fixed -->` | Never scale this ingredient |
| `<!-- qty: 2 tbsp -->` | Override a mis-parsed quantity |
| `<!-- timer: 3m -->` | Explicit timer; overrides auto-detection |
| `<!-- notimer -->` | Suppress an auto-detected timer |

**Ingredient groups** use `###` subheadings inside `## Ingredients` (e.g. `### For the glaze`).

---

## 3. Servings scaling

The hardest correctness problem in the project. Build it with an escape hatch from day one.

### Parsing

`quantity.js` turns `2–3 tbsp water` into `{ low: 2, high: 3, unit: "tbsp", item: "water" }`.

Cases that must work:

- Integers and decimals: `2`, `1.5`
- ASCII fractions: `1/2`, `1 1/2`
- Unicode fractions: `½`, `1½`, `⅓`, `⅔`, `¾`, `⅛`
- Ranges: `2-3`, `2–3` (en dash), `2 to 3`
- No unit: `4 eggs`
- No quantity at all: `Pinch of salt`, `Water, as needed`

### Auto-fixed ingredients

Treat as non-scaling without needing an annotation when the line has **no leading
number**. That alone covers `Pinch of salt` and `Salt to taste`.

> **Revised during phase 3.** The original plan also keyed off the phrases
> `to taste`, `as needed`, `for garnish`, and `for serving`. That misfires: a
> line like `2 tsp orange zest, optional` has a real quantity and must scale,
> and so does `¼ tsp salt, or to taste`. The absence of a number is the honest
> signal; the phrase is not.

### Formatting back out

Never render `0.3333 cup`. After scaling, snap the fractional part to the nearest
kitchen fraction within a tolerance and render as a unicode fraction:

```js
const FRACTIONS = [
  [0, ''], [1/8, '⅛'], [1/6, '⅙'], [1/4, '¼'], [1/3, '⅓'], [3/8, '⅜'],
  [1/2, '½'], [5/8, '⅝'], [2/3, '⅔'], [3/4, '¾'], [7/8, '⅞'], [1, '']
];
```

So `⅓ cup × 1.5` → `½ cup`, and `1 cup × 0.75` → `¾ cup`.

**Trace amounts.** Below half of the smallest fraction, render `<⅛` rather than
snapping up. Scaling 8 servings down to 1 turns `⅓ cup` into 0.042 cup; snapping
that to `⅛ cup` overstates it threefold, and `¼ tsp` salt becomes four times too
much. `<⅛ tsp` tells the cook it is a trace and never lies about the amount.

**Unit stepping** (3 tsp → 1 tbsp, 4 tbsp → ¼ cup, 16 tbsp → 1 cup). Built in
phase 6. Two things make it work:

- Each unit carries the set of fractions measurable *in that unit*. ⅔ tbsp and
  ¾ cup are both exact, but only ¾ cup is a real measure. So `2 tsp` stays as it
  is while `12 tbsp` becomes `¾ cup`.
- Each unit also carries a floor. Without one, a near-zero value matches every
  unit (its fractional part rounds to zero) and a third of a teaspoon gets
  described as a fraction of a cup.

**Compound input** (phase 12). A recipe that says `¼ C + 1 Tb` means one amount
written in two units, and the two halves are summed into the leading unit before
anything scales. See section 12.

**Known limitation.** Compound *output* is still absent. Halving `⅓ cup` gives
`8 tsp`, which is measurable but clunky; a cookbook would write `2 tbsp + 2 tsp`.
The reading side now exists, so this is a formatting job rather than a parsing
one.

### UI

A stepper (`−  8 servings  +`) plus `×½` and `×2` shortcuts. Show a `scaled from 8`
badge whenever the value differs from the file's original. Persist the chosen
servings per recipe in `localStorage` so it survives a reload mid-cook.

### Deliberately out of scope for v1

Quantities embedded in step prose ("add the 2 tbsp butter") are **not** scaled.
Auto-detecting them risks mangling temperatures, pan sizes, and times. If it turns
out to matter, add an explicit opt-in marker later.

---

## 4. Timers

### Detection

Scan step text for durations:

```
/\b(?:about\s+|around\s+)?(\d+)(?:\s*[-–]\s*(\d+))?\s*(second|sec|minute|min|hour|hr)s?\b/i
```

`Cook, stirring, 2–3 minutes` → offer a 3:00 timer labelled `2–3 min`. Default to
the upper bound; the cook can always stop early. `350°F` never matches because a
time unit is required. `overnight` and `a few minutes` produce no timer, which
is correct.

> **Revised during phase 4.** Detect *every* duration in a step, not just the
> first, capped at three chips. A step like `Boil 3 minutes, then rest 30
> seconds` genuinely has two timers in it, and offering only the first is a
> worse answer than offering both.

### Engine requirements

**Store an absolute end timestamp, never a decrementing counter.**

```js
{ id, stepIndex, label, durationMs, endsAt: Date.now() + durationMs, state }
```

Render each tick from `endsAt - Date.now()`. This is the single most important
decision in the timer code: a counter decremented by `setInterval` drifts badly and
breaks entirely when the phone sleeps or the tab is backgrounded. An absolute
timestamp is correct through sleep, throttling, and a full page reload.

Other requirements:

- Persist active timers to `localStorage`; rehydrate on load. If `endsAt` passed
  while the page was closed, show `finished 4 min ago` rather than silently dropping it.
- Support multiple concurrent timers in a sticky bottom bar.
- Alarm via WebAudio oscillator, not an audio file — no asset to load, no MIME issues.
- Flash `document.title` so a background tab is visible in the tab strip.
- Request Notification permission on the **first timer start**, never on page load.
- Hold a screen wake lock while any timer runs:
  `navigator.wakeLock.request('screen')`, re-acquired on `visibilitychange`.

### Known limitation — be realistic about iOS

Safari requires a user gesture to unlock an AudioContext: unlock it on the first
"start timer" tap by playing a silent buffer. Even then, a fully backgrounded iOS
Safari tab cannot reliably make noise. Adding a web app manifest and installing to
the home screen improves this materially. Plan for the alarm to be reliable when
the page is visible, and best-effort otherwise.

---

## 5. Client-side markdown parsing

`parse.js` handles the format above in roughly 150 lines. No markdown library.

The format is strict and known, so a general parser is unnecessary weight. Needed:
frontmatter split on `---`, a small YAML subset (scalars plus `[a, b]` arrays),
section splitting on `##`, list item extraction, and inline `**bold**`, `*italic*`,
and links.

**Escape all text before inserting it into the DOM.** Recipe content originates from
arbitrary scraped web pages. Escape first, then apply inline formatting to the
escaped string. The scraper strips HTML too, but do not rely on a single layer.

---

## 6. The scraper

```bash
python tools/scrape.py <url> [--servings N] [--slug custom] [--dry-run]
```

Cascade, most reliable first:

1. **`recipe-scrapers`** (pip) — site-specific parsers covering a large set of
   recipe sites. Verify the current package name and API before writing against it.
2. **schema.org JSON-LD** — parse `<script type="application/ld+json">` for
   `@type: Recipe`. Most food blogs emit this even without a dedicated parser, so
   this fallback covers most of the long tail on its own.
3. **Manual prompt** — interactively ask for title, servings, ingredients, steps.

Normalization, applied to every path:

- Strip HTML tags, collapse whitespace, normalize unicode fractions.
- Convert ISO-8601 durations (`PT20M`) to integer minutes.
- Slugify the title; on collision append `-2`.
- Always record `source` and `source_name`.
- Run `reindex.py` afterward.

`--dry-run` prints the markdown to stdout instead of writing. Make reviewing before
writing the habit — scraped step text is frequently messy.

### Two flags worth deciding on up front

**Copyright.** Ingredient lists are essentially facts and are not protected, but the
prose of instructions and headnotes generally is. This is fine as a personal
archive with attribution and a link back. It stops being fine if it becomes a
public aggregator of other people's writing.

**"Just for you" is not what a default deploy gives you.** Both GitHub Pages on a
free account and a default Vercel project are publicly reachable by URL.
**Resolved at phase 7: public.** So the copyright note above is the live
constraint, not a hypothetical — every recipe carries attribution and a link
back, and the right instinct when adding one is to keep the headnote short and
the steps in your own words. See section 7.

---

## 7. Deployment

**Shipped: GitHub Pages**, at https://harrisonfra.github.io/recipes/ from
`harrisonfra/recipes`, branch `main`, path `/`. The plan called for Vercel; the
Vercel CLI is not installed on this machine and its login is interactive, while
`gh` was already authenticated, so Pages was the path that could actually be
driven to completion. Nothing in the site depends on the choice — it is static
files with relative paths — so moving to Vercel later is an import, not a port.

Two things Pages needs, both now in the repo:

- The site is served from `https://user.github.io/repo/`, a **subpath**. Every
  path is relative (`./recipes/index.json`, never `/recipes/index.json`) or the
  fetches 404 in production while working perfectly on localhost.
- An empty `.nojekyll`, so Jekyll does not process the tree.

Verified on the live origin, not just localhost: correct content types (the ES
modules must serve as `application/javascript` or the browser refuses them),
scaling with unit stepping, a timer surviving a reload with its remaining time
computed from `endsAt`, servings persisting, and a clean console.

**The repo is public**, so the site is world-readable and indexable. That was a
deliberate choice. The alternative, if it ever stops being the right one, is a
private repo with Pages restricted to authenticated collaborators, which needs
GitHub Pro.

Either host: fetch `index.json` with `cache: 'no-cache'` so a newly committed
recipe appears without a hard reload.

### What the phone found

Testing at 375px turned up the one thing localhost at desktop width could never
show: the controls were mouse-sized. Step ticks were 32px, timer chips 28px, tag
filters 27px in a dense wrapping row — all under the 44px WCAG 2.5.8 / iOS
minimum, in the one app whose entire premise is being tapped with a wet finger.

Fixed in a `@media (pointer: coarse)` block so mouse layouts stay compact rather
than inflating everything globally. `.step-check` and `.step` share a column
width, so they had to move together. Cook mode was bumped further, to stay ahead
of the coarse baseline instead of converging with it.

Serve locally with `python -m http.server` — opening `index.html` via `file://`
will fail on `fetch()` due to CORS.

---

## 8. Testing

Keep the tricky logic in pure modules with no DOM dependencies: `quantity.js`,
the duration matcher in `timers.js`, and `parse.js`.

`tests/test.html` loads those modules, runs assertions, and prints pass/fail to the
page. No npm, no runner, consistent with the no-build choice.

Cover in particular:

- Every quantity format in section 3, including the unicode fractions.
- Round-trip scaling: parse, scale by 1, format — must reproduce the original string.
- Awkward scale factors — `×0.75`, `×1.5`, `×0.333` — for readable output.
- Duration detection against a fixture of real step sentences, including the
  negative cases (`350°F`, `overnight`).
- Golden-file recipe parses in `tests/fixtures/`.

For the scraper, save around ten real HTML pages as fixtures and test against those
rather than hammering live sites.

---

## 9. Build order

Each phase ends somewhere usable.

**1 — Skeleton.** Format spec, one hand-written recipe file, `recipe.html` that
fetches and renders it. No scaling, no timers. Proves the whole pipeline end to end
and shakes out path and CORS issues immediately.

**2 — Tooling.** `reindex.py`, then `scrape.py`. Convert the two existing pecan
recipes into the new format as the first real test.

**3 — Scaling.** `quantity.js` plus its tests, then the servings stepper. Build the
`<!-- qty: -->` override at the same time — you will need it.

**4 — Timers.** The engine, the sticky bar, the alarm, wake lock.

**5 — Index page.** Search over `index.json`, tag filtering, sort by time.

**6 — Polish.** Cook mode (larger type, chrome hidden), step checkboxes with
persistence, unit stepping, print stylesheet.

**7 — Deploy.** Vercel, then verify on an actual phone in an actual kitchen.

**8 — Installable.** Web app manifest and icons. Done; see section 11.

**9 — Sharper amounts.** Compound measures read as one amount; Copy list trimmed
to names. Done; see section 12.

**10 — Paste in.** A fourth door into `scrape.py` for recipe text with no URL
behind it. Done; see section 13.

**11 — Redesign.** The card look, and cook mode as a layer rather than a type
scale. Done; see section 14.

**Optional later:** a service worker for offline access on bad kitchen wifi.

---

## 10. Where this will actually get annoying

- **Quantity parsing**, by a wide margin. Real recipe lines are inconsistent. The
  override annotation is not a nice-to-have; it is what keeps a bad parse from
  blocking you.
- **Scraper breakage** on individual sites. The JSON-LD fallback plus a `--dry-run`
  review habit contains this.
- **iOS background audio.** Genuinely constrained by the platform, not by the code.

---

## 11. Installable, and the shopping list

**Manifest.** `manifest.webmanifest` at the repo root, `display: standalone`,
`start_url` and `scope` both `./` so they resolve under the Pages subpath rather
than to the domain root.

Icons are PNG because SVG icon support is still uneven and iOS ignores SVG for
`apple-touch-icon` outright. `tools/make_icons.py` regenerates all four from one
design, so the icon has a source you can edit instead of four opaque binaries.
Three shapes, for three different masks:

- **any** — rounded square, matching the favicon.
- **maskable** — full bleed with the glyph pulled in, because Android may crop
  to a circle inscribed in the middle 80%.
- **apple-touch-icon** — full bleed, square-cornered, no alpha. iOS applies its
  own rounding, so rounding it here rounds it twice, and a transparent one
  composites on black.

Installing also removes the browser chrome under the fixed timer bar, putting
Stop under the home indicator, so the bar takes `env(safe-area-inset-bottom)`.
That is `0` everywhere else, so it costs nothing on the web.

**What the manifest is actually for.** The honest reason is not the icon. On iOS
the `Notification` API only works from a Home Screen install, so the timer alarm
in `timers.js` has no way to reach you from a backgrounded tab until the site is
installed. This does not make iOS background audio reliable — nothing does — but
it is the difference between a timer that can notify and one that cannot.

**Copy list.** `shoppingList()` in `recipe.js` builds plain text from `state`,
not from the DOM: the rendered quantity and item are separate elements with no
space between them, and the markup would come along with the text.

It copies names only, one per line — see section 12.

`plain()` in `parse.js` is the text-mode sibling of `inline()`: same inline
markdown, resolved to text rather than HTML, and deliberately *not* escaped,
since nothing downstream parses it as markup. The two must not swap places, so
there is a test asserting `inline()` still escapes.

The clipboard write has two paths, because the async API is unavailable on
insecure origins and on older iOS. Neither is awaited before the write, which
would break the user-gesture requirement Safari enforces.

## 12. Compound measures, and a list you can shop from

Two things a real recipe exposed, both in
`recipes/gluten-free-brownie-in-a-mug.md`, which calls for `¼ C + 1 Tb` of
flour and the same again of milk.

### Reading a compound measure

`¼ C + 1 Tb` is a single amount written in two units, because a quarter cup
plus a tablespoon has no name of its own. The parser used to take the `¼ C`
and leave the rest in the item name, so doubling produced `½ C + 1 Tb`: the
first half scaled, the second silently did not. That is worse than not scaling
at all, because it looks right. Correct is `10 tbsp`.

`parseQuantity` now sums the two halves into the leading unit before anything
else happens — `¼ cup + 1 tbsp` is 15 tsp, so 0.3125 cup — and `chooseUnit`
steps the scaled result back to whatever is measurable. Unscaled output is still
the file's own text, byte for byte, so nothing changes at ×1.

Three supporting changes:

- **`takeUnit()`** replaces the inline unit-matching inside `parseQuantity`, and
  its boundary admits `+` as well as whitespace. Without that, `¼ C+1 Tb` (no
  spaces, as the source recipe writes it) loses the `C` into the item name.
- **`findRung()` treats only `t`/`T` as case-sensitive.** Those two are genuinely
  ambiguous — teaspoon and tablespoon. `C` is a cup either way, and treating
  every one-letter unit as case-sensitive meant `¼ C` never found its ladder.
- **Anything that cannot be summed is left fixed.** Different ladders
  (`1 cup + 2 oz`), an unknown second unit, or a range (`2–3 tbsp + 1 tsp`) all
  fall back to passing the line through untouched, per the contract at the top of
  `quantity.js`. An unscaled amount is a nuisance; a wrongly scaled one ruins the
  dish.

### A list of names, not amounts

**Copy list** now copies ingredient names only, one per line:

```
gluten free flour blend
unsweetened cocoa powder
baking powder
sugar
```

A shopping list is read while walking round a shop, where the only question is
what goes in the basket. The amounts matter in the kitchen, where the recipe
already is — carrying them to the shop is noise around the one word being
looked for. One name per line rather than a comma-separated run, because a notes
app turns lines into a checklist you can tick off.

`shoppingName()` in `quantity.js` does the trimming, and trims only what it can
name: a leading measure (`2–3 tbsp water` → `water`, needed because a line
marked `<!-- fixed -->` keeps its amount in the raw text), a leading measure-word
(`dash of vanilla` → `vanilla`), and a trailing kitchen note (`butter, divided`
→ `butter`). It never guesses at the name itself: `2% milk` keeps its number,
because that number is part of what you are looking for on the shelf. Names are
de-duplicated, so an ingredient listed twice as `divided` is one line.

The title, the servings and the link back to the recipe are gone from the copied
text. They were defensible — the link especially — but they are not
ingredients, and the ask was ingredients.

**Tests:** 194 assertions, adding groups G15 (compound measures) and G16
(shopping names).

## 13. Pasting a recipe in

The scraper had three doors — recipe-scrapers, JSON-LD, `--manual` — and a gap
between the second and third that was doing real work. A page with no structured
data, a recipe behind a login, a fetch that gets a 403, a photo of a card that
was typed up, a text message: for all of those the answer was to type the whole
thing into `--manual` one prompt at a time.

The content already exists as text. The missing door was one that accepts it.

```
python tools/scrape.py --clipboard --dry-run   # read it, then run without --dry-run
python tools/scrape.py --paste                 # stdin
python tools/scrape.py --text recipe.txt       # a file
```

All three land in `from_text()`, which returns the same `Recipe` the URL routes
build. Everything downstream is unchanged: `to_markdown()`, `recipes/<slug>.md`,
`reindex.build()`. There is one insertion path, not two.

### What a copied page actually contains

Not a recipe. A recipe with the page around it: `▢` checkboxes, `1x 2x 3x`
scaling buttons, `Print Recipe Pin Recipe` run together on one line, `5 from 42
votes`, a nutrition table, and an invitation to read nine other recipes. The
parser is mostly a demolition job.

- **`NOISE`** is a token that may repeat, since buttons arrive concatenated.
  Anchored at both ends, so none of those words can eat an ingredient that
  merely contains one.
- **Sections** are found by heading — `Ingredients`, `Instructions`/`Directions`/
  `Method`, `Notes` — plus a `skip` class (`Nutrition`, `Equipment`,
  `You may also like`) whose only purpose is to swallow what follows it.
- **`For the topping:`** becomes `### Topping`, which is the ingredient-group
  syntax the renderer already reads.
- **Card fields** (`Prep Time`, `Servings`, `Course`) are matched against a known
  key list, in both the `Label: value` and label-on-its-own-line forms.

### Two rules that keep it honest

**A field has to parse or it is not a field.** `usable_meta()` requires a time to
contain a duration and a yield to contain a digit. Without it, a note beginning
"Makes a great gift" is read as a yield and disappears from the file — the line
is not just misfiled, it is gone. Anything that fails the check stays content.

**Guessing is announced.** With no headings at all, `split_by_shape()` takes the
leading run of ingredient-shaped lines and calls the rest steps. That is a real
guess, so it prints one, and `--dry-run` is documented on either side of it.

Nothing here invents a quantity. Every heuristic either recognizes a line or
leaves it alone, and the output is a text file to read before committing.

### Two things fixed on the way through

- `slugify()` drops apostrophes rather than turning them into a separator:
  `Mum's Scones` is `mums-scones`, not `mum-s-scones`.
- The three writers that produce tracked files now pass `newline="\n"`. On
  Windows `write_text` emits CRLF, `.gitattributes` normalizes it back on
  commit, and git prints a warning about it every single time.

---

## 14. The redesign, and cook mode as a layer

The site worked and read like a document: rules under every heading, a mono
label on every field, quantities in their own aligned column. The reference for
this pass was a recipe widget on a phone — a raised card, one accent of
contrast, and a cook mode that fills the screen with a single step. Three of the
four screenshots behind this change were of that cook mode, which is the tell:
the ask was mostly about the mode, not the page.

### What the look actually changed to

- **One surface.** The recipe is a card — `--surface`, a 22px radius, a hairline
  border, one soft shadow — on a quieter ground. The home page is a grid of the
  same card.
- **Warm neutrals, one accent.** The old cool grey-green and enamel pine are
  gone. Neutrals carry a slight warm bias, and the ember `--accent` is spent in
  exactly three places: timers, scaled quantities, links.
- **The primary action is contrast, not colour.** `Start cooking` is `--ink`
  filled, full width. It is the only filled control on the page, so it cannot be
  confused with anything else.
- **Serif for names, grotesque for everything else.** Newsreader sets titles,
  step titles and the timer numerals; Hanken Grotesk sets the rest. IBM Plex
  Mono is gone entirely — uppercase micro-labels do the job it was doing, and
  `font-variant-numeric: tabular-nums` keeps digits lining up without it.
- **The quantity rejoined its ingredient.** `1 cup pecan halves` reads as one
  line, the way it is said out loud, rather than as a table of two columns.
  Amounts stay bold, and turn ember once they are no longer what the file says.

### Cook mode

It used to be a type scale: the same page with bigger text and the chrome
hidden. It is now a layer over the page — one step a screen.

- A rail of segments across the top, one per step, filled to where you are.
- The step title in the display serif, its prose under it, and the timer as
  numerals big enough to read from the sink with one round control beneath.
- Forward, back, `3 of 5`, and `Finish` in place of the forward arrow on the
  last screen. Arrow keys and a sideways swipe do the same thing.
- **Moving on is what ticks a step.** Cook mode and the page agree about what is
  done because there is only one set of state; open it again and it starts at
  the first step that is not ticked.
- An **ⓘ** sheet over the top carries the description, the notes, and a second
  copy of the ingredients scaled to whatever the stepper currently says —
  because the question mid-step is always "how much of that again?".

Two details worth keeping in mind:

- The timer bar stays **above** the cook layer on purpose. A clock started three
  steps ago has to stay visible, so the footer takes padding to sit clear of it
  rather than the bar being hidden.
- `html { scrollbar-gutter: stable; }`, because cook mode locks the page behind
  it and the layout would otherwise jump sideways by a scrollbar's width.

### Contrast was measured, not eyeballed

Both themes were checked against their real backgrounds. `--ink-3` failed at
3.47:1 on light and 4.17:1 on dark — it carries every uppercase micro-label on
the site, all of it small — so it moved to `#6F6A62` and `#8B867E`. Nothing
below 4.5:1 remains.

### The thumbnail problem

Recipe images are hotlinked from the source site, so any one of them can go
away, and — as this build found — can fail to arrive without ever firing an
`error` event. So the initials tile is not a fallback that swaps in; it is
always there, underneath, and the picture covers it when it loads. A broken
image is removed on error so the letters show through.

