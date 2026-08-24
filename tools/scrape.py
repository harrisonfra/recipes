#!/usr/bin/env python3
"""Turn a recipe URL into a committable recipes/<slug>.md file.

    python tools/scrape.py <url> [--servings N] [--slug custom] [--dry-run]
    python tools/scrape.py --html saved-page.html --source <url>
    python tools/scrape.py --manual --source <url>

Strategy, most reliable first:

  1. recipe-scrapers, if installed -- site-specific parsers, widest coverage.
  2. schema.org JSON-LD from the page itself -- stdlib only, no install
     required, and most food blogs emit it even without a dedicated parser.
  3. --manual, which prompts for the fields directly.

Get in the habit of running --dry-run first. Scraped step text is frequently
messy, and it is much easier to fix before the file exists than after.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html as html_mod
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reindex  # noqa: E402  (local module, same directory)

ROOT = Path(__file__).resolve().parent.parent
RECIPES = ROOT / "recipes"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

JSONLD_BLOCK = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.DOTALL | re.IGNORECASE,
)
SITE_NAME = re.compile(
    r'<meta[^>]+property=["\']og:site_name["\'][^>]+content=["\'](.*?)["\']',
    re.IGNORECASE,
)
BLOCK_END = re.compile(r"</(?:li|p|div|h\d)>|<br\s*/?>", re.IGNORECASE)
TAG = re.compile(r"<[^>]+>")

VULGAR = {
    "1/2": "½", "1/3": "⅓", "2/3": "⅔", "1/4": "¼", "3/4": "¾",
    "1/5": "⅕", "1/6": "⅙", "5/6": "⅚", "1/8": "⅛", "3/8": "⅜",
    "5/8": "⅝", "7/8": "⅞",
}


# --------------------------------------------------------------------------
# text normalization
# --------------------------------------------------------------------------

def clean(text: object) -> str:
    """Strip tags, unescape entities, collapse whitespace."""
    if text is None:
        return ""
    s = TAG.sub(" ", str(text))
    s = html_mod.unescape(s)
    s = s.replace("\xa0", " ")
    return re.sub(r"\s+", " ", s).strip()


def to_lines(text: object) -> list[str]:
    """Split an HTML blob into lines on block boundaries."""
    s = BLOCK_END.sub("\n", str(text or ""))
    return [line for line in (clean(part) for part in s.split("\n")) if line]


def prettify_fractions(s: str) -> str:
    """1 1/2 -> 1½ and 1/2 -> ½, leaving things like 9-inch alone."""
    def whole(m: re.Match) -> str:
        glyph = VULGAR.get(f"{m.group(2)}/{m.group(3)}")
        return f"{m.group(1)}{glyph}" if glyph else m.group(0)

    def bare(m: re.Match) -> str:
        return VULGAR.get(f"{m.group(1)}/{m.group(2)}", m.group(0))

    s = re.sub(r"(?<!\d)(\d+)\s+(\d)/(\d)(?![\d/])", whole, s)
    return re.sub(r"(?<![\d/])(\d)/(\d)(?![\d/])", bare, s)


def prettify_ranges(s: str) -> str:
    """2-3 tbsp -> 2–3 tbsp. Requires digits on both sides, so 9-inch is safe."""
    return re.sub(r"(?<=\d)\s*-\s*(?=\d)", "–", s)


def iso_minutes(value: object) -> int | None:
    """PT1H30M -> 90."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value) or None
    m = re.fullmatch(
        r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?",
        str(value).strip(),
        re.IGNORECASE,
    )
    if not m:
        digits = re.search(r"\d+", str(value))
        return int(digits.group()) if digits else None
    days, hours, mins, _secs = (int(g) if g else 0 for g in m.groups())
    total = days * 1440 + hours * 60 + mins
    return total or None


def slugify(text: str) -> str:
    ascii_text = (
        unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    )
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")
    return slug or "recipe"


# --------------------------------------------------------------------------
# the recipe record
# --------------------------------------------------------------------------

@dataclass
class Recipe:
    title: str = ""
    slug: str = ""
    source: str = ""
    source_name: str = ""
    description: str = ""
    servings: int | None = None
    yield_noun: str = "servings"
    prep_minutes: int | None = None
    cook_minutes: int | None = None
    tags: list[str] = field(default_factory=list)
    image: str | None = None
    ingredients: list[str] = field(default_factory=list)
    steps: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)

    def to_markdown(self) -> str:
        def scalar(value: object) -> str:
            s = str(value)
            if re.search(r'[:#\[\]{}"]|^\s|\s$', s):
                return '"' + s.replace('"', "'") + '"'
            return s

        lines = ["---", f"title: {scalar(self.title)}", f"slug: {self.slug}"]
        if self.source:
            lines.append(f"source: {self.source}")
        if self.source_name:
            lines.append(f"source_name: {scalar(self.source_name)}")
        lines.append(f"servings: {self.servings if self.servings else 'null'}")
        lines.append(f"yield_noun: {self.yield_noun}")
        lines.append(f"prep_minutes: {self.prep_minutes if self.prep_minutes else 'null'}")
        lines.append(f"cook_minutes: {self.cook_minutes if self.cook_minutes else 'null'}")
        lines.append("tags: [" + ", ".join(self.tags) + "]")
        lines.append(f"image: {self.image or 'null'}")
        lines.append(f"added: {dt.date.today().isoformat()}")
        lines.append("---")
        lines.append("")

        if self.description:
            lines += [self.description, ""]

        lines.append("## Ingredients")
        lines.append("")
        for item in self.ingredients:
            lines.append(f"- {prettify_ranges(prettify_fractions(item))}")
        lines.append("")

        lines.append("## Steps")
        lines.append("")
        for i, step in enumerate(self.steps, 1):
            lines.append(f"{i}. {step}")
        lines.append("")

        if self.notes:
            lines.append("## Notes")
            lines.append("")
            for note in self.notes:
                lines.append(f"- {note}")
            lines.append("")

        return "\n".join(lines)


# --------------------------------------------------------------------------
# source 1 -- recipe-scrapers (optional dependency)
# --------------------------------------------------------------------------

def try_recipe_scrapers(url: str) -> Recipe | None:
    try:
        from recipe_scrapers import scrape_me  # type: ignore
    except ImportError:
        return None

    try:
        s = scrape_me(url)
    except Exception as err:  # the library raises a wide variety of errors
        print(f"note: recipe-scrapers could not handle this page ({err})", file=sys.stderr)
        return None

    def maybe(fn, default=None):
        try:
            return fn()
        except Exception:
            return default

    r = Recipe(
        title=clean(maybe(s.title, "")),
        source=url,
        description=clean(maybe(s.description, "")),
        ingredients=[clean(i) for i in (maybe(s.ingredients, []) or [])],
        image=maybe(s.image),
    )

    instructions = maybe(s.instructions, "") or ""
    r.steps = to_lines(instructions)

    total = maybe(s.total_time)
    if total:
        r.cook_minutes = int(total)

    yield_text = clean(maybe(s.yields, ""))
    if yield_text:
        r.servings, r.yield_noun = parse_yield(yield_text)

    return r if r.title and r.ingredients else None


# --------------------------------------------------------------------------
# source 2 -- schema.org JSON-LD (stdlib only)
# --------------------------------------------------------------------------

def walk_for_recipe(node: object) -> dict | None:
    """Find the first @type: Recipe anywhere in the document, incl. @graph."""
    if isinstance(node, list):
        for item in node:
            found = walk_for_recipe(item)
            if found:
                return found
        return None
    if isinstance(node, dict):
        types = node.get("@type")
        types = types if isinstance(types, list) else [types]
        if any(isinstance(t, str) and t.lower() == "recipe" for t in types):
            return node
        for value in node.values():
            if isinstance(value, (list, dict)):
                found = walk_for_recipe(value)
                if found:
                    return found
    return None


def extract_steps(node: object) -> list[str]:
    """recipeInstructions is a string, a list of strings, HowToStep objects,
    or HowToSection objects containing more of the same."""
    if node is None:
        return []
    if isinstance(node, str):
        return to_lines(node)
    if isinstance(node, list):
        out: list[str] = []
        for item in node:
            out.extend(extract_steps(item))
        return out
    if isinstance(node, dict):
        node_type = str(node.get("@type", "")).lower()
        if node_type == "howtosection":
            # Section names are dropped; the format has no step groups.
            return extract_steps(node.get("itemListElement"))
        text = node.get("text") or node.get("name") or ""
        return to_lines(text)
    return []


def parse_yield(value: object) -> tuple[int | None, str]:
    """'8 servings' -> (8, 'servings'); '2 cups' -> (2, 'cups')."""
    if isinstance(value, list):
        # Sites often list a bare count first ("10") and the useful form
        # second ("10 wedges"). Prefer whichever entry names the unit.
        named = next((v for v in value if re.search(r"\d+\s*[A-Za-z]", clean(v))), None)
        value = named if named is not None else (value[0] if value else "")
    if isinstance(value, (int, float)):
        return int(value), "servings"

    text = clean(value)
    m = re.search(r"(\d+)", text)
    if not m:
        return None, "servings"

    noun = text[m.end():].strip(" -–—")
    noun = re.sub(r"^(to|or)\s+\d+\s*", "", noun).strip()
    return int(m.group(1)), (noun.lower() or "servings")


def extract_tags(data: dict) -> list[str]:
    raw: list[str] = []
    for key in ("recipeCategory", "recipeCuisine", "keywords"):
        value = data.get(key)
        if isinstance(value, str):
            raw.extend(value.split(","))
        elif isinstance(value, list):
            raw.extend(str(v) for v in value)

    tags: list[str] = []
    for tag in raw:
        t = clean(tag).lower().strip(" .")
        # Commas are the array delimiter in the frontmatter format.
        if t and "," not in t and len(t) < 24 and t not in tags:
            tags.append(t)
    return tags[:6]


def extract_image(value: object) -> str | None:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return extract_image(value[0]) if value else None
    if isinstance(value, dict):
        return extract_image(value.get("url"))
    return None


def from_jsonld(page: str, url: str) -> Recipe | None:
    data = None
    for block in JSONLD_BLOCK.findall(page):
        try:
            parsed = json.loads(block.strip())
        except json.JSONDecodeError:
            continue
        data = walk_for_recipe(parsed)
        if data:
            break

    if not data:
        return None

    r = Recipe(
        title=clean(data.get("name")),
        source=url,
        description=clean(data.get("description")),
        prep_minutes=iso_minutes(data.get("prepTime")),
        cook_minutes=iso_minutes(data.get("cookTime")),
        tags=extract_tags(data),
        image=extract_image(data.get("image")),
        ingredients=[clean(i) for i in (data.get("recipeIngredient") or []) if clean(i)],
        steps=extract_steps(data.get("recipeInstructions")),
    )
    r.servings, r.yield_noun = parse_yield(data.get("recipeYield"))

    if not r.cook_minutes and not r.prep_minutes:
        r.cook_minutes = iso_minutes(data.get("totalTime"))

    publisher = data.get("publisher")
    if isinstance(publisher, dict):
        r.source_name = clean(publisher.get("name"))
    if not r.source_name:
        site = SITE_NAME.search(page)
        r.source_name = clean(site.group(1)) if site else urlparse(url).netloc

    return r if r.title and r.ingredients else None


# --------------------------------------------------------------------------
# source 3 -- manual entry
# --------------------------------------------------------------------------

def from_manual(url: str) -> Recipe:
    def ask(prompt: str, default: str = "") -> str:
        answer = input(f"{prompt}{f' [{default}]' if default else ''}: ").strip()
        return answer or default

    def ask_list(label: str) -> list[str]:
        print(f"\n{label} -- one per line, blank line to finish:")
        items = []
        while True:
            line = input("  ").strip()
            if not line:
                return items
            items.append(line)

    print("Manual entry.\n")
    r = Recipe(source=url)
    r.title = ask("Title")
    r.source_name = ask("Source name", urlparse(url).netloc if url else "")
    r.description = ask("One-line description")

    servings = ask("Servings", "4")
    r.servings = int(servings) if servings.isdigit() else None
    r.yield_noun = ask("Yield noun", "servings")

    prep = ask("Prep minutes", "")
    cook = ask("Cook minutes", "")
    r.prep_minutes = int(prep) if prep.isdigit() else None
    r.cook_minutes = int(cook) if cook.isdigit() else None

    tags = ask("Tags, comma separated", "")
    r.tags = [t.strip().lower() for t in tags.split(",") if t.strip()]

    r.ingredients = ask_list("Ingredients")
    r.steps = ask_list("Steps")
    r.notes = ask_list("Notes (optional)")
    return r


# --------------------------------------------------------------------------
# fetch + write
# --------------------------------------------------------------------------

def fetch(url: str, timeout: int = 20) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        charset = response.headers.get_content_charset() or "utf-8"
        return response.read().decode(charset, errors="replace")


def unique_slug(slug: str, force: bool) -> str:
    if force or not (RECIPES / f"{slug}.md").exists():
        return slug
    n = 2
    while (RECIPES / f"{slug}-{n}.md").exists():
        n += 1
    print(f"note: {slug}.md exists, using {slug}-{n}.md", file=sys.stderr)
    return f"{slug}-{n}"


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url", nargs="?", help="recipe URL to scrape")
    ap.add_argument("--html", help="parse a saved HTML file instead of fetching")
    ap.add_argument("--source", default="", help="source URL when using --html or --manual")
    ap.add_argument("--manual", action="store_true", help="enter the recipe by hand")
    ap.add_argument("--servings", type=int, help="override the detected servings")
    ap.add_argument("--slug", help="override the generated slug")
    ap.add_argument("--dry-run", action="store_true", help="print the markdown, write nothing")
    ap.add_argument("--force", action="store_true", help="overwrite an existing file")
    ap.add_argument("--no-reindex", action="store_true", help="skip rebuilding index.json")
    args = ap.parse_args()

    if not (args.url or args.html or args.manual):
        ap.error("give a URL, or use --html FILE, or --manual")

    url = args.url or args.source
    recipe: Recipe | None = None

    if args.manual:
        recipe = from_manual(url)
    else:
        if args.html:
            page = Path(args.html).read_text(encoding="utf-8", errors="replace")
        else:
            if not re.match(r"^https?://", url or ""):
                print("error: URL must start with http:// or https://", file=sys.stderr)
                return 2
            try:
                page = fetch(url)
            except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError) as err:
                print(f"error: could not fetch {url} ({err})", file=sys.stderr)
                print("Try saving the page and using --html, or --manual.", file=sys.stderr)
                return 1
            recipe = try_recipe_scrapers(url)

        if recipe is None:
            recipe = from_jsonld(page, url)

    if recipe is None:
        print(
            "error: no recipe found on that page.\n"
            "  The page has no schema.org Recipe data and recipe-scrapers did not\n"
            "  handle it. Options:\n"
            "    pip install recipe-scrapers   (adds site-specific parsers)\n"
            f"    python tools/scrape.py --manual --source {url}",
            file=sys.stderr,
        )
        return 1

    if args.servings:
        recipe.servings = args.servings
    recipe.slug = args.slug or slugify(recipe.title)

    if not recipe.steps:
        print("warning: no steps found -- check the file before committing", file=sys.stderr)

    if args.dry_run:
        print(recipe.to_markdown())
        return 0

    recipe.slug = unique_slug(recipe.slug, args.force)
    RECIPES.mkdir(exist_ok=True)
    path = RECIPES / f"{recipe.slug}.md"
    path.write_text(recipe.to_markdown(), encoding="utf-8")
    print(f"Wrote {path.relative_to(ROOT)}")
    print(f"  {len(recipe.ingredients)} ingredients, {len(recipe.steps)} steps")

    if not args.no_reindex:
        manifest, warnings = reindex.build()
        for warning in warnings:
            print(f"warning: {warning}", file=sys.stderr)
        reindex.MANIFEST.write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        print(f"  index.json updated ({manifest['count']} recipes)")

    print("\nReview it before committing -- scraped step text is often messy.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
