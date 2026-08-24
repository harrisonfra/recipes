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
without writing, `--slug NAME` to override the generated filename, `--manual` to
hand-write a recipe, and `--clipboard` to paste one in (below).

`tools/scrape.py` works with the standard library alone. Installing
`recipe-scrapers` (`pip install -r tools/requirements.txt`) improves results on
sites that publish no structured data — the scraper uses it when present and
falls back to its own JSON-LD parsing when not.

## Pasting a recipe in

When there is no URL to scrape — a page that blocks the fetch, a recipe behind a
login, a photo you typed up, a text from someone's mum — select the recipe, copy
it, and run:

```bash
python tools/scrape.py --clipboard --dry-run
```

Drop `--dry-run` to write the file. The other two doors into the same parser:

```bash
python tools/scrape.py --paste            # type or pipe it into stdin
python tools/scrape.py --text recipe.txt  # from a file
```

It reads the clipboard directly, so the usual sequence is: select the recipe on
the page, Ctrl+C, run the command, read the markdown it prints, run it again
without `--dry-run`.

Everything after that is the URL path exactly: the same `Recipe` record, the same
`recipes/<slug>.md`, the same `index.json` rebuild.

What it copes with, because a copied page brings all of it along: checkbox and
bullet glyphs, `1x 2x 3x` scaling buttons, `Print Recipe`, star ratings, a
nutrition table, `Prep Time`/`Cook Time`/`Servings`/`Course` fields in either the
`Label: value` or the label-on-its-own-line form, `For the topping:` group
headings, numbered or unnumbered steps, steps run together in one paragraph, and
pasted HTML instead of text.

Two flags exist for pastes: `--title "Name"` when the copied text has no title
line, and `--source URL` to record where it came from (a URL found in the text is
used automatically).

If there are no `Ingredients` / `Instructions` headings at all, it splits on the
shape of the lines and says so — that is the case to check with `--dry-run`.

## On a phone

Open the live URL and add it to the Home Screen. It installs as a standalone app
via `manifest.webmanifest`, which on iOS is also what lets the timer alarm raise
a notification — the `Notification` API does nothing there from a normal tab.
Icons regenerate with `python tools/make_icons.py`.

**Copy list** in the Ingredients heading puts the ingredient *names* on the
clipboard, one per line, for pasting into a notes app as a checklist. Amounts are
left behind on purpose: the list is read in a shop, where the only question is
what goes in the basket, and the quantities matter back in the kitchen where the
recipe already is.

## Cook mode

**Start cooking** opens a layer over the recipe: one step filling the screen, a
rail across the top showing how much is left, and any timer on that step as
numerals you can read from the sink.

| | |
| --- | --- |
| Next / previous step | the arrows, `←` `→`, or a swipe sideways |
| Recipe details | **ⓘ** — description, notes, and the ingredients at whatever the servings stepper currently says |
| Out | **✕**, `Esc`, or **Finish** on the last step |

Moving forward ticks the step behind you, so the ticks on the page and the rail
in here are the same state. Reopen it and you start at the first step that is not
ticked. It holds a wake lock while open, so the screen does not sleep between
steps, and it stays open across a reload.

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
