"""Validate the repository-owned page plan without a model or network access."""
from __future__ import annotations

from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'openai'))
from source_context import SourceError, page_context, safe_relative

# Parser/CPU protection, not a wiki coverage target. The explicit per-run budget
# and serialized plan bound determine which complete plans can actually start.
MAX_PAGES = 1000
PAGE_ID = re.compile(r'[a-z][a-z0-9-]{0,63}')


class PlanError(ValueError):
    """Curated diagnostics; never include source content or supplied values."""


def text(value, limit):
    if type(value) is not str or not value.strip() or len(value) > limit:
        raise PlanError('Plan text is empty, invalid or exceeds its bound')
    if any(ord(char) < 32 and char not in '\n\t' for char in value):
        raise PlanError('Plan text contains unsupported control characters')
    return value


def shape(value, keys):
    # ASVS 1.5.2 / 2.2.1: data-only JSON with exact shapes and positive bounds.
    if type(value) is not dict or set(value) != set(keys):
        raise PlanError('Plan object has missing or unsupported fields')


def validate_plan(plan: dict, root: Path, entries: dict) -> dict:
    """Compile metadata only after verifying every complete page source context.

    The caller separately verifies the full snapshot inventory. No glob expansion,
    truncation, inferred pages, filesystem writes or model planning takes place.
    """
    shape(plan, ('schema', 'title', 'description', 'repo_notes', 'pages'))
    if type(plan['schema']) is not int or plan['schema'] != 1:
        raise PlanError('Unsupported page plan schema')
    title = text(plan['title'], 200)
    description = text(plan['description'], 2000)
    notes = plan['repo_notes']
    if type(notes) is not list or len(notes) > 16:
        raise PlanError('Repository notes exceed their bound')
    clean_notes = []
    for note in notes:
        shape(note, ('content',))
        clean_notes.append({'content': text(note['content'], 4000)})
    if sum(len(note['content']) for note in clean_notes) > 16000:
        raise PlanError('Repository notes exceed their combined bound')
    pages = plan['pages']
    if type(pages) is not list or not 1 <= len(pages) <= MAX_PAGES:
        raise PlanError('The explicit page list is empty or exceeds its input bound')
    compiled = []
    seen = set()
    for page in pages:
        shape(page, ('id', 'title', 'purpose', 'parent', 'files'))
        identifier = page['id']
        if type(identifier) is not str or not PAGE_ID.fullmatch(identifier) or identifier in seen:
            raise PlanError('Page identities must be unique stable slugs')
        seen.add(identifier)
        parent = page['parent']
        if parent is not None and (type(parent) is not str or not PAGE_ID.fullmatch(parent)):
            raise PlanError('Page parent identity is invalid')
        paths = page['files']
        if type(paths) is not list or not 1 <= len(paths) <= 40 or any(type(path) is not str for path in paths):
            raise PlanError('A page needs 1–40 exact source paths')
        if len(set(paths)) != len(paths):
            raise PlanError('A page cannot repeat a source path')
        try:
            for path in paths:
                safe_relative(path)
                if any(char in path for char in '*?'):
                    raise PlanError('Source paths must be exact, without globs')
            context, coverage = page_context(root, paths, entries)
        except SourceError:
            raise PlanError('A page source is absent, changed, excluded or exceeds its context bound') from None
        compiled.append({'id': identifier, 'title': text(page['title'], 200),
                         'purpose': text(page['purpose'], 2000), 'parent': parent,
                         'files': list(paths), 'context_bytes': len(context.encode('utf-8')),
                         'coverage': coverage})
    parents = {page['id']: page['parent'] for page in compiled}
    for page in compiled:
        visited = {page['id']}
        ancestor = page['parent']
        while ancestor is not None:
            if ancestor not in parents or ancestor in visited:
                raise PlanError('Page hierarchy references an absent parent or contains a cycle')
            visited.add(ancestor)
            ancestor = parents[ancestor]
    return {'schema': 1, 'title': title, 'description': description, 'repo_notes': clean_notes,
            'page_count': len(compiled), 'pages': compiled}
