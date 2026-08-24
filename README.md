# Recipes

A static recipe site: scaled ingredients, per-step timers, and a cook mode meant
to be used on a phone propped against a mixing bowl.

Live at **https://harrisonfra.github.io/recipes/**

No build step. Plain HTML, CSS, and ES modules. The markdown files in `recipes/`
are the only source of truth; everything else is derived or presentation.

## Adding a recipe

```bash
python tools/scrape.py "https://example.com/some-recipe"
```

That writes `recipes/<slug>.md` and regenerates `recipes/index.json`. Read the
result before committing — scrapers get ingredient lines wrong, and this one is
no exception. Then:

```bash
git add recipes/ && git commit -m "Add <recipe>" && git push
```

Pages redeploys on push, usually within a minute.

Useful flags: `--servings N` when the source omits a yield, `--dry-run` to print
without writing, `--slug NAME` to override the generated filename, and `--manual`
to hand-write a recipe the scraper cannot read.

`tools/scrape.py` works with the standard library alone. Installing
`recipe-scrapers` (`pip install -r tools/requirements.txt`) improves results on
sites that publish no structured data — the scraper uses it when present and
falls back to its own JSON-LD parsing when not.

## On a phone

Open the live URL and add it to the Home Screen. It installs as a standalone app
via `manifest.webmanifest`, which on iOS is also what lets the timer alarm raise
a notification — the `Notification` API does nothing there from a normal tab.

**Copy list** in the Ingredients heading puts the ingredient *names* on the
clipboard, one per line, for pasting into a notes app as a checklist. Amounts are
left behind on purpose: the list is read in a shop, where the only question is
what goes in the basket, and the quantities matter back in the kitchen where the
recipe already is. Icons regenerate with `python tools/make_icons.py`.

## Recipe file format

Standard markdown, so the files render fine on GitHub. Four HTML comments control
behavior on the site and are invisible everywhere else:

| Annotation | Effect |
| --- | --- |
| `<!-- fixed -->` | Ingredient does not scale with servings (a pinch of salt, oil for the pan) |
| `<!-- qty: 2 tbsp -->` | Overrides the parsed quantity when the line is written oddly |
| `<!-- timer: 3m -->` | Sets an explicit timer on a step |
| `<!-- notimer -->` | Suppresses the timer auto-detected from a step's text |

Steps get timers automatically from any duration in their text, so the last two
are only for corrections.

## Running locally

```bash
python -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` from the filesystem will
not work — `fetch()` needs a real origin.

The test suite is a page: http://localhost:8000/tests/test.html. It covers
quantity parsing and scaling, unit stepping, markdown parsing and escaping,
duration detection, and index filtering.

## Regenerating the index

`recipes/index.json` is a manifest, because a browser cannot list a directory
over HTTP. `tools/scrape.py` rebuilds it automatically. After editing a recipe
by hand:

```bash
python tools/reindex.py
```

`python tools/reindex.py --check` verifies it is current without writing, which
is what to run if the site is missing a recipe you know you committed.

## Design notes

`PLAN.md` has the full design and a record of what changed during the build and
why — including the limitations that are known and deliberate.
