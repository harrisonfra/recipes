#!/usr/bin/env python3
"""Regenerate recipes/index.json from the frontmatter of every recipe file.

The markdown files are the source of truth. This manifest is derived and is
safe to delete and rebuild at any time -- a browser cannot list a directory
over HTTP, so the site needs it to know what exists.

    python tools/reindex.py [--check]

--check exits non-zero if the manifest is out of date instead of writing it,
which is what you would run in CI.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RECIPES = ROOT / "recipes"
MANIFEST = RECIPES / "index.json"

FRONTMATTER = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n", re.DOTALL)

# Fields carried into the manifest. Everything else stays in the markdown and
# is only loaded when a recipe is actually opened.
INDEX_FIELDS = (
    "slug",
    "title",
    "description",
    "tags",
    "servings",
    "yield_noun",
    "prep_minutes",
    "cook_minutes",
    "image",
    "source_name",
    "added",
)


def parse_frontmatter(text: str) -> dict:
    """A deliberately small YAML subset: scalars, [a, b] arrays, null, numbers.

    Kept in step with parseFrontmatter() in assets/parse.js.
    """
    match = FRONTMATTER.match(text)
    if not match:
        raise ValueError("missing --- frontmatter --- block")

    meta: dict = {}
    for line in match.group(1).splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or ":" not in line:
            continue

        key, _, raw = line.partition(":")
        key, raw = key.strip(), raw.strip()

        if raw in ("", "null", "~"):
            meta[key] = None
        elif raw.startswith("[") and raw.endswith("]"):
            meta[key] = [
                item.strip().strip("\"'")
                for item in raw[1:-1].split(",")
                if item.strip()
            ]
        elif re.fullmatch(r"-?\d+", raw):
            meta[key] = int(raw)
        elif re.fullmatch(r"-?\d+\.\d+", raw):
            meta[key] = float(raw)
        else:
            meta[key] = raw.strip("\"'")

    return meta


def first_paragraph(text: str) -> str:
    """The prose between the frontmatter and the first ## heading."""
    body = FRONTMATTER.sub("", text, count=1)
    intro: list[str] = []
    for line in body.splitlines():
        if line.startswith("##"):
            break
        if line.strip():
            intro.append(line.strip())
        elif intro:
            break
    return " ".join(intro)


def build() -> tuple[dict, list[str]]:
    warnings: list[str] = []
    entries = []

    for path in sorted(RECIPES.glob("*.md")):
        text = path.read_text(encoding="utf-8-sig")
        try:
            meta = parse_frontmatter(text)
        except ValueError as err:
            warnings.append(f"{path.name}: {err} -- skipped")
            continue

        slug = meta.get("slug") or path.stem
        if slug != path.stem:
            warnings.append(
                f"{path.name}: slug '{slug}' does not match the filename; "
                f"the site fetches by filename, so using '{path.stem}'"
            )
            slug = path.stem
        if not meta.get("title"):
            warnings.append(f"{path.name}: no title")

        meta["slug"] = slug
        meta.setdefault("description", first_paragraph(text))

        entries.append({k: meta.get(k) for k in INDEX_FIELDS if meta.get(k) is not None})

    entries.sort(key=lambda e: (e.get("title") or "").lower())

    manifest = {
        "generated": dt.datetime.now(dt.timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z"),
        "count": len(entries),
        "recipes": entries,
    }
    return manifest, warnings


def same_content(a: dict, b: dict) -> bool:
    """Compare ignoring the timestamp, so --check does not fire on every run."""
    return {k: v for k, v in a.items() if k != "generated"} == {
        k: v for k, v in b.items() if k != "generated"
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--check",
        action="store_true",
        help="exit non-zero if the manifest is stale, without writing it",
    )
    args = ap.parse_args()

    if not RECIPES.is_dir():
        print(f"No recipes directory at {RECIPES}", file=sys.stderr)
        return 1

    manifest, warnings = build()
    for warning in warnings:
        print(f"warning: {warning}", file=sys.stderr)

    if args.check:
        if not MANIFEST.exists():
            print("index.json is missing", file=sys.stderr)
            return 1
        existing = json.loads(MANIFEST.read_text(encoding="utf-8"))
        if not same_content(existing, manifest):
            print("index.json is out of date -- run: python tools/reindex.py", file=sys.stderr)
            return 1
        print(f"index.json is current ({manifest['count']} recipes)")
        return 0

    # LF explicitly: on Windows write_text emits CRLF, and every file this
    # repo tracks is LF (see .gitattributes).
    MANIFEST.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    print(f"Wrote {MANIFEST.relative_to(ROOT)} ({manifest['count']} recipes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
