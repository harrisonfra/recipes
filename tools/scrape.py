#!/usr/bin/env python3
"""Turn a recipe into a committable recipes/<slug>.md file.

    python tools/scrape.py <url> [--servings N] [--slug custom] [--dry-run]
    python tools/scrape.py --html saved-page.html --source <url>
    python tools/scrape.py --clipboard [--source <url>] [--title "Name"]
    python tools/scrape.py --paste < recipe.txt
    python tools/scrape.py --manual --source <url>

Strategy, most reliable first:

  1. recipe-scrapers, if installed -- site-specific parsers, widest coverage.
  2. schema.org JSON-LD from the page itself -- stdlib only, no install
     required, and most food blogs emit it even without a dedicated parser.
  3. Pasted text (--clipboard / --paste / --text FILE) -- for the pages that
     have neither, for recipes that were never on a page at all, and for
     anything behind a login or a bot wall. Select the recipe, copy, run.
  4. --manual, which prompts for the fields directly.

Every route ends in the same place: a Recipe, to_markdown(), one file under
recipes/, and a rebuilt index.json.

Get in the habit of running --dry-run first. Scraped and pasted text are both
frequently messy, and it is much easier to fix before the file exists.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html as html_mod
import json
import re
import subprocess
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
    # Apostrophes are dropped rather than turned into a separator, so
    # "Mum's Scones" is mums-scones and not mum-s-scones.
    ascii_text = ascii_text.replace("'", "")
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
            if item.startswith("### "):
                if lines[-1] != "":
                    lines.append("")
                lines.append(item)
                lines.append("")
            else:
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
# source 4 -- pasted text
# --------------------------------------------------------------------------
#
# Copying the recipe off the page is the fallback that always works: no
# JSON-LD needed, no site-specific parser, nothing to fetch and nothing to be
# blocked by. What arrives on the clipboard is whatever the page happened to
# serialize -- headings, checkbox glyphs, "1x 2x 3x" scaling buttons, a
# nutrition table, a plea to rate the recipe -- so the work here is finding the
# three lists that matter and dropping the furniture around them.
#
# Every heuristic below is allowed to be wrong; --dry-run is one flag away and
# the result is a text file you can edit. What none of them may do is invent a
# quantity.

SECTION_PATTERNS = [
    ("ingredients", r"ingredients?"),
    ("steps", r"(?:instructions?|directions?|method|steps?|preparation|procedure|how to make[a-z ]*)"),
    ("notes", r"(?:notes?|tips?(?: and tricks)?|recipe notes|cook.s notes|chef.s notes)"),
    # Sections worth recognizing only so their contents can be thrown away.
    ("skip", r"(?:nutrition(?: facts| information| info)?|equipment|video|comments?|reviews?"
             r"|related recipes?|you (?:may|might) also (?:like|enjoy)|more recipes?"
             r"|shop this recipe|ingredient notes|substitutions?)"),
]
SECTION_RE = [
    (name, re.compile(r"^" + pattern + r"\s*:?$", re.IGNORECASE))
    for name, pattern in SECTION_PATTERNS
]

# Page furniture, as a token that may repeat: a copied line is often several
# buttons run together ("Print Recipe Pin Recipe"). Anchored at both ends, so
# none of these words can eat an ingredient that merely contains one.
NOISE_TOKEN = (
    r"[1-9]x|us customary|metric|cook mode|prevent your screen from going dark"
    r"|print(?: recipe)?|pin(?: recipe)?|save(?: recipe)?|jump to (?:recipe|video)"
    r"|rate (?:this )?recipe|leave a (?:comment|review|rating)|share|tweet|email"
    r"|advertisement|skip to content|continue to content|add to (?:cart|list)"
    r"|\d+(?:\.\d+)? from \d+ (?:votes?|ratings?|reviews?)|\d+(?:\.\d+)? stars?"
    r"|\W+"
)
NOISE = re.compile(
    r"^(?:" + NOISE_TOKEN + r")(?:\s*[|·•]?\s*(?:" + NOISE_TOKEN + r"))*\s*:?$",
    re.IGNORECASE,
)

# Keys a recipe card puts around the lists, and where each one lands. "drop"
# means recognized so it stops being mistaken for prose, then discarded.
META_KEYS = {
    "prep time": "prep", "prep": "prep", "active time": "prep", "hands-on time": "prep",
    "cook time": "cook", "bake time": "cook", "baking time": "cook", "roast time": "cook",
    "total time": "total",
    "servings": "servings", "serving": "servings", "serves": "servings",
    "yield": "servings", "yields": "servings", "makes": "servings",
    "course": "tag", "cuisine": "tag", "category": "tag",
    "keyword": "tag", "keywords": "tag", "diet": "tag",
    "calories": "drop", "author": "drop", "cost": "drop", "serving size": "drop",
}

# Anchored on the known keys rather than on "word, colon, rest", so a line
# like "Salt: to taste" is never mistaken for a field.
META_RE = re.compile(
    r"^(" + "|".join(sorted((re.escape(k) for k in META_KEYS), key=len, reverse=True))
    + r")\s*[:–—-]?\s*(.*)$",
    re.IGNORECASE,
)

UNIT_MINUTES = {
    "d": 1440, "day": 1440, "days": 1440,
    "h": 60, "hr": 60, "hrs": 60, "hour": 60, "hours": 60,
    "m": 1, "min": 1, "mins": 1, "minute": 1, "minutes": 1,
}

URL_ANYWHERE = re.compile(r"https?://\S+")

# Leading glyphs a copied list brings with it: WPRM's checkbox, bullets of
# several persuasions, and the dashes a plain-text recipe uses.
LIST_MARKS = "▢☐☑•●▪⁃∙*-–— \t"


def text_minutes(value: str) -> int | None:
    """'1 hr 5 mins' -> 65. Unknown units are ignored rather than guessed at."""
    total = 0
    for number, unit in re.findall(r"(\d+)\s*([A-Za-z]+)", str(value)):
        multiplier = UNIT_MINUTES.get(unit.lower())
        if multiplier:
            total += int(number) * multiplier
    return total or None


def normalize_pasted(raw: str) -> list[str]:
    """Flatten pasted text (or HTML) into clean, marker-free lines."""
    text = raw
    if re.search(r"<(?:p|div|li|br|h\d|span)\b", text, re.IGNORECASE):
        text = BLOCK_END.sub("\n", text)
        text = TAG.sub(" ", text)
    text = html_mod.unescape(text).replace("\xa0", " ")

    lines = []
    for line in text.splitlines():
        line = line.strip().lstrip(LIST_MARKS)
        line = re.sub(r"^#{1,6}\s*", "", line)       # markdown heading
        line = re.sub(r"^\d+[.)]\s+", "", line)      # step number; we renumber
        line = re.sub(r"\s+", " ", line).strip()
        line = line.strip("*_").strip()              # **Ingredients**
        if line and not NOISE.match(line):
            lines.append(line)
    return lines


def section_of(line: str) -> str | None:
    for name, pattern in SECTION_RE:
        if pattern.match(line):
            return name
    return None


def usable_meta(key: str, value: str) -> bool:
    """Does this value actually say what the key promises?

    Without this, a note beginning "Makes a great gift" is read as a yield and
    vanishes from the file. A field has to parse or it is not a field.
    """
    if not value:
        return True  # label alone; the value is on the next line
    if key in ("prep", "cook", "total"):
        return text_minutes(value) is not None
    if key == "servings":
        return bool(re.search(r"\d", value))
    if key == "tag":
        return len(value) <= 60
    return True


def split_meta(line: str) -> tuple[str, str] | None:
    """'Prep Time: 10 mins' -> ('prep', '10 mins'). Known keys only, and only
    when the value parses -- otherwise the line is content, not metadata."""
    m = META_RE.match(line)
    if not m:
        return None
    key = META_KEYS[m.group(1).strip().lower()]
    value = m.group(2).strip()
    return (key, value) if usable_meta(key, value) else None


def apply_meta(recipe: "Recipe", key: str, value: str) -> None:
    if not value or key == "drop":
        return
    if key == "prep":
        recipe.prep_minutes = text_minutes(value)
    elif key == "cook":
        recipe.cook_minutes = text_minutes(value)
    elif key == "total":
        # Only as a fallback: an explicit cook time is the better number.
        if not recipe.cook_minutes and not recipe.prep_minutes:
            recipe.cook_minutes = text_minutes(value)
    elif key == "servings":
        recipe.servings, recipe.yield_noun = parse_yield(value)
    elif key == "tag":
        for tag in value.split(","):
            t = tag.strip().lower().strip(" .")
            if t and len(t) < 24 and t not in recipe.tags and len(recipe.tags) < 6:
                recipe.tags.append(t)


def group_heading(line: str) -> str | None:
    """'For the topping:' -> 'Topping'. Ingredient groups are `### Name`."""
    m = re.match(r"^for the (.+?)\s*:?$", line, re.IGNORECASE)
    if not m and len(line) < 40 and line.endswith(":") and not re.search(r"\d", line):
        m = re.match(r"^(.+?)\s*:$", line)
    if not m:
        return None
    name = m.group(1).strip()
    return name[:1].upper() + name[1:] if name else None


def looks_like_ingredient(line: str) -> bool:
    """Shape test, used only when the paste has no headings at all."""
    if re.match(r"^(?:[\d¼-¾⅐-⅞]|an? |one |two |half )", line, re.IGNORECASE):
        return True
    return len(line) <= 40 and not re.search(r"[.!?]$", line)


def split_by_shape(lines: list[str]) -> tuple[list[str], list[str]]:
    """No headings: take the leading run of ingredient-shaped lines, then the
    rest as steps. Once a step is seen, everything after it is a step."""
    ingredients: list[str] = []
    steps: list[str] = []
    for line in lines:
        if not steps and looks_like_ingredient(line):
            ingredients.append(line)
        else:
            steps.append(line)
    return ingredients, steps


def tidy_steps(steps: list[str]) -> list[str]:
    """Split a numbered blob, then rejoin lines wrapped mid-sentence."""
    if len(steps) == 1:
        parts = [p.strip() for p in re.split(r"(?:(?<=[.!?])|^)\s*\d+[.)]\s+", steps[0])]
        parts = [p for p in parts if p]
        if len(parts) > 1:
            steps = parts

    out: list[str] = []
    for line in steps:
        wrapped = out and not re.search(r"[.!?:\"')]$", out[-1]) and line[:1].islower()
        if wrapped:
            out[-1] = f"{out[-1]} {line}"
        else:
            out.append(line)
    return out


def from_text(raw: str, source: str = "", title: str = "") -> "Recipe | None":
    """Parse pasted recipe text into the same Recipe the scrapers produce."""
    lines = normalize_pasted(raw)
    if not lines:
        return None

    recipe = Recipe(source=source)
    head: list[str] = []
    section = "head"
    pending_key: str | None = None

    for line in lines:
        found = section_of(line)
        if found:
            section = found
            pending_key = None
            continue
        if section == "skip":
            continue

        if not recipe.source:
            url_match = URL_ANYWHERE.search(line)
            if url_match:
                recipe.source = url_match.group(0).rstrip(".,)")
                if URL_ANYWHERE.fullmatch(line):
                    continue

        # Card metadata can sit anywhere except inside the steps, where a line
        # such as "Total time in the oven..." is prose, not a field.
        if section != "steps":
            if pending_key:
                key, pending_key = pending_key, None
                if usable_meta(key, line):
                    apply_meta(recipe, key, line)
                    continue
            meta = split_meta(line)
            if meta:
                key, value = meta
                if value:
                    apply_meta(recipe, key, value)
                else:
                    pending_key = key  # label and value on separate lines
                continue

        if section == "ingredients":
            group = group_heading(line)
            recipe.ingredients.append(f"### {group}" if group else line)
        elif section == "steps":
            recipe.steps.append(line)
        elif section == "notes":
            recipe.notes.append(line)
        else:
            head.append(line)

    if title:
        recipe.title = title
    elif head:
        recipe.title = head.pop(0)

    if not recipe.ingredients and not recipe.steps:
        recipe.ingredients, recipe.steps = split_by_shape(head)
        head = []
        print(
            "note: no Ingredients/Instructions headings found, so the split "
            "between them is a guess -- check it with --dry-run",
            file=sys.stderr,
        )

    recipe.steps = tidy_steps(recipe.steps)

    # A blog preamble is a page of story. Keep leftover prose only if it is
    # short enough to be a description rather than an essay.
    prose = " ".join(head).strip()
    if prose and len(prose) <= 300:
        recipe.description = prose

    if recipe.source and not recipe.source_name:
        recipe.source_name = re.sub(r"^www\.", "", urlparse(recipe.source).netloc)

    return recipe if recipe.title and recipe.ingredients else None


def read_clipboard() -> str:
    """The system clipboard, without a third-party dependency."""
    if sys.platform == "win32":
        command = [
            "powershell", "-NoProfile", "-Command",
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw",
        ]
    elif sys.platform == "darwin":
        command = ["pbpaste"]
    else:
        command = ["xclip", "-selection", "clipboard", "-o"]

    try:
        done = subprocess.run(command, capture_output=True, timeout=15)
    except (OSError, subprocess.SubprocessError) as err:
        print(f"error: could not read the clipboard ({err})", file=sys.stderr)
        return ""
    if done.returncode != 0:
        print(f"error: {command[0]} could not read the clipboard", file=sys.stderr)
        return ""
    return done.stdout.decode("utf-8", errors="replace")


def read_stdin() -> str:
    """Raw bytes decoded as UTF-8 -- the console codepage mangles fractions."""
    if sys.stdin is None:
        return ""
    if sys.stdin.isatty():
        end = "Ctrl+Z then Enter" if sys.platform == "win32" else "Ctrl+D"
        print(f"Paste the recipe, then press {end}:\n", file=sys.stderr)
    return sys.stdin.buffer.read().decode("utf-8", errors="replace")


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
    ap.add_argument("--clipboard", action="store_true", help="parse raw recipe text from the clipboard")
    ap.add_argument("--paste", action="store_true", help="parse raw recipe text from stdin")
    ap.add_argument("--text", help="parse raw recipe text from a file")
    ap.add_argument("--title", help="title to use when the pasted text has none")
    ap.add_argument("--servings", type=int, help="override the detected servings")
    ap.add_argument("--slug", help="override the generated slug")
    ap.add_argument("--dry-run", action="store_true", help="print the markdown, write nothing")
    ap.add_argument("--force", action="store_true", help="overwrite an existing file")
    ap.add_argument("--no-reindex", action="store_true", help="skip rebuilding index.json")
    args = ap.parse_args()

    pasted = args.clipboard or args.paste or args.text
    if not (args.url or args.html or args.manual or pasted):
        ap.error("give a URL, or use --clipboard / --paste / --text FILE / --html FILE / --manual")

    url = args.url or args.source
    recipe: Recipe | None = None

    if pasted:
        if args.text:
            raw = Path(args.text).read_text(encoding="utf-8", errors="replace")
        elif args.clipboard:
            raw = read_clipboard()
        else:
            raw = read_stdin()

        if not raw.strip():
            print("error: nothing to parse -- the paste was empty", file=sys.stderr)
            return 2

        recipe = from_text(raw, source=url, title=args.title or "")
        if recipe is None:
            print(
                "error: could not find a recipe in that text.\n"
                "  It needs a title and at least one ingredient. If the paste\n"
                "  has no title line, pass --title \"Name\"; if it has no\n"
                "  Ingredients heading, add one and try again.",
                file=sys.stderr,
            )
            return 1
    elif args.manual:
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
    path.write_text(recipe.to_markdown(), encoding="utf-8", newline="\n")
    print(f"Wrote {path.relative_to(ROOT)}")
    items = [i for i in recipe.ingredients if not i.startswith("### ")]
    print(f"  {len(items)} ingredients, {len(recipe.steps)} steps")

    if not args.no_reindex:
        manifest, warnings = reindex.build()
        for warning in warnings:
            print(f"warning: {warning}", file=sys.stderr)
        reindex.MANIFEST.write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        print(f"  index.json updated ({manifest['count']} recipes)")

    print("\nReview it before committing -- scraped step text is often messy.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
