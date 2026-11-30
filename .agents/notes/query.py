#!/usr/bin/env python3
"""Query specialist notes.

Markdown under .agents/notes/ is the source. Search returns id, type, and
summary. The body stays in the file until `show`. notes.sqlite is generated.
This database is not the product Postgres.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DB = ROOT / "notes.sqlite"
SCHEMA = 2

HEADING = re.compile(r"^#\s+(.+?)\s*$", re.MULTILINE)
WORD = re.compile(r"[\w.]+", re.UNICODE)
WIKILINK = re.compile(r"\[\[([A-Za-z0-9_-]+)\]\]")


def split_frontmatter(text: str) -> tuple[dict[str, str], str]:
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---\n", 4)
    if end == -1:
        return {}, text
    meta: dict[str, str] = {}
    for line in text[4:end].splitlines():
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        meta[key.strip()] = value.strip()
    return meta, text[end + 5 :]


def values(meta: dict[str, str], key: str, default: str = "") -> list[str]:
    raw = meta.get(key, default).strip()
    if raw.startswith("[") and raw.endswith("]"):
        raw = raw[1:-1]
    return [part.strip() for part in raw.split(",") if part.strip()]


def load_notes() -> list[dict[str, object]]:
    notes = []
    for path in sorted(ROOT.rglob("*.md")):
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        meta, body = split_frontmatter(text)
        relative = path.relative_to(ROOT).as_posix()
        heading = HEADING.search(body)
        note_id = meta.get("id") or path.stem
        note_type = meta.get("type") or meta.get("kind") or (
            "plan" if path.parent.name == "plans" else "note"
        )
        summary = meta.get("summary") or (heading.group(1) if heading else path.stem)
        notes.append(
            {
                "id": note_id,
                "path": relative,
                "type": note_type,
                "status": meta.get("status", "active"),
                "provenance": meta.get("provenance", "self"),
                "summary": summary,
                "body": body.strip(),
                "specialists": values(meta, "specialists", "shared"),
                "entities": values(meta, "entity"),
                "tags": values(meta, "tags"),
                "code": values(meta, "code"),
                "supersedes": values(meta, "supersedes"),
                "links": WIKILINK.findall(body),
            }
        )
    return notes


def fingerprint(notes: list[dict[str, object]]) -> str:
    digest = hashlib.sha256()
    digest.update(str(SCHEMA).encode())
    for note in notes:
        digest.update(repr(sorted(note.items())).encode())
        digest.update(b"\0")
    return digest.hexdigest()


def connect() -> sqlite3.Connection:
    connection = sqlite3.connect(DB)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def rebuild(connection: sqlite3.Connection, notes: list[dict[str, object]]) -> None:
    connection.executescript(
        """
        DROP TABLE IF EXISTS note_supersedes;
        DROP TABLE IF EXISTS note_links;
        DROP TABLE IF EXISTS note_code;
        DROP TABLE IF EXISTS note_tags;
        DROP TABLE IF EXISTS note_entities;
        DROP TABLE IF EXISTS note_specialists;
        DROP TABLE IF EXISTS notes_fts;
        DROP TABLE IF EXISTS notes;
        CREATE TABLE notes (
          id TEXT PRIMARY KEY,
          path TEXT NOT NULL UNIQUE,
          type TEXT NOT NULL,
          status TEXT NOT NULL,
          provenance TEXT NOT NULL,
          summary TEXT NOT NULL
        );
        CREATE TABLE note_specialists (
          id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          specialist TEXT NOT NULL,
          PRIMARY KEY (id, specialist)
        );
        CREATE TABLE note_entities (
          id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          entity TEXT NOT NULL,
          PRIMARY KEY (id, entity)
        );
        CREATE TABLE note_tags (
          id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          PRIMARY KEY (id, tag)
        );
        CREATE TABLE note_code (
          id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          anchor TEXT NOT NULL,
          PRIMARY KEY (id, anchor)
        );
        CREATE TABLE note_links (
          src TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          dst TEXT NOT NULL,
          PRIMARY KEY (src, dst)
        );
        CREATE TABLE note_supersedes (
          id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          older_id TEXT NOT NULL,
          PRIMARY KEY (id, older_id)
        );
        CREATE VIRTUAL TABLE notes_fts USING fts5(note_id, summary, body);
        """
    )
    for note in notes:
        connection.execute(
            """
            INSERT INTO notes (id, path, type, status, provenance, summary)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                note["id"],
                note["path"],
                note["type"],
                note["status"],
                note["provenance"],
                note["summary"],
            ),
        )
        connection.executemany(
            "INSERT INTO note_specialists (id, specialist) VALUES (?, ?)",
            [(note["id"], name) for name in note["specialists"]],
        )
        connection.executemany(
            "INSERT INTO note_entities (id, entity) VALUES (?, ?)",
            [(note["id"], name) for name in note["entities"]],
        )
        connection.executemany(
            "INSERT INTO note_tags (id, tag) VALUES (?, ?)",
            [(note["id"], name) for name in note["tags"]],
        )
        connection.executemany(
            "INSERT INTO note_code (id, anchor) VALUES (?, ?)",
            [(note["id"], name) for name in note["code"]],
        )
        connection.executemany(
            "INSERT INTO note_links (src, dst) VALUES (?, ?)",
            [(note["id"], name) for name in dict.fromkeys(note["links"])],
        )
        connection.executemany(
            "INSERT INTO note_supersedes (id, older_id) VALUES (?, ?)",
            [(note["id"], name) for name in note["supersedes"]],
        )
        connection.execute(
            "INSERT INTO notes_fts (note_id, summary, body) VALUES (?, ?, ?)",
            (note["id"], note["summary"], note["body"]),
        )
    connection.execute(f"PRAGMA user_version = {SCHEMA}")
    connection.execute("CREATE TABLE IF NOT EXISTS note_index (fingerprint TEXT NOT NULL)")
    connection.execute("DELETE FROM note_index")
    connection.execute(
        "INSERT INTO note_index (fingerprint) VALUES (?)", (fingerprint(notes),)
    )
    connection.commit()


def ensure() -> sqlite3.Connection:
    notes = load_notes()
    expected = fingerprint(notes)
    connection = connect()
    current = ""
    try:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version == SCHEMA:
            found = connection.execute("SELECT fingerprint FROM note_index").fetchone()
            current = found[0] if found else ""
    except sqlite3.DatabaseError:
        current = ""
    if current != expected:
        rebuild(connection, notes)
    return connection


def match_clause(words: str, body: bool) -> str:
    found = WORD.findall(words)
    if not found:
        return ""
    columns = ["note_id", "summary", "body"] if body else ["note_id", "summary"]
    parts = []
    for word in found:
        choices = " OR ".join(f'{column} : "{word}"' for column in columns)
        parts.append(f"({choices})")
    return " AND ".join(parts)


def filters(args: argparse.Namespace) -> tuple[str, list[str]]:
    clauses = ["1 = 1"]
    parameters: list[str] = []
    if args.status != "any":
        clauses.append("n.status = ?")
        parameters.append(args.status)
    if args.type:
        clauses.append("n.type = ?")
        parameters.append(args.type)
    if args.specialist:
        clauses.append(
            """
            EXISTS (
              SELECT 1 FROM note_specialists s
              WHERE s.id = n.id AND s.specialist IN (?, 'shared')
            )
            """
        )
        parameters.append(args.specialist)
    if args.entity:
        clauses.append(
            "EXISTS (SELECT 1 FROM note_entities e WHERE e.id = n.id AND e.entity = ?)"
        )
        parameters.append(args.entity)
    if args.tag:
        clauses.append(
            "EXISTS (SELECT 1 FROM note_tags t WHERE t.id = n.id AND t.tag = ?)"
        )
        parameters.append(args.tag)
    return " AND ".join(clauses), parameters


def print_line(row: sqlite3.Row) -> None:
    mark = " · external" if row["provenance"] == "external" else ""
    print(f"{row['id']} · {row['type']}{mark} · {row['summary']}")


def search(connection: sqlite3.Connection, args: argparse.Namespace, words: str) -> int:
    where, parameters = filters(args)
    match = match_clause(words, args.body)
    if match:
        where += " AND notes_fts MATCH ?"
        parameters.append(match)
        sql = f"""
          SELECT n.id, n.type, n.provenance, n.summary
          FROM notes_fts
          JOIN notes n ON n.id = notes_fts.note_id
          WHERE {where}
          ORDER BY rank
          LIMIT 20
        """
    else:
        sql = f"""
          SELECT id, type, provenance, summary
          FROM notes n
          WHERE {where}
          ORDER BY id
          LIMIT 20
        """
    try:
        rows = connection.execute(sql, parameters).fetchall()
    except sqlite3.OperationalError as error:
        raise SystemExit(f"query failed: {error}") from error
    if not rows:
        print("no notes")
        return 0
    for row in rows:
        print_line(row)
    return 0


def show(connection: sqlite3.Connection, note_id: str) -> int:
    row = connection.execute("SELECT path FROM notes WHERE id = ?", (note_id,)).fetchone()
    if row is None:
        raise SystemExit(f"no note {note_id}")
    print((ROOT / row["path"]).read_text(encoding="utf-8"), end="")
    return 0


def links(connection: sqlite3.Connection, note_id: str) -> int:
    note = connection.execute(
        "SELECT id, summary FROM notes WHERE id = ?", (note_id,)
    ).fetchone()
    if note is None:
        raise SystemExit(f"no note {note_id}")
    print(f"{note['id']} · {note['summary']}")
    entities = [
        row["entity"]
        for row in connection.execute(
            "SELECT entity FROM note_entities WHERE id = ? ORDER BY entity",
            (note_id,),
        )
    ]
    print("entities: " + (", ".join(entities) if entities else "none"))
    neighbors = connection.execute(
        """
        SELECT DISTINCT other.id, other.type, other.summary
        FROM note_entities mine
        JOIN note_entities theirs ON theirs.entity = mine.entity AND theirs.id != mine.id
        JOIN notes other ON other.id = theirs.id
        WHERE mine.id = ? AND other.status = 'active'
        ORDER BY other.id
        """,
        (note_id,),
    ).fetchall()
    print("same entity:")
    for row in neighbors:
        print(f"  {row['id']} · {row['type']} · {row['summary']}")
    if not neighbors:
        print("  none")
    linked = connection.execute(
        """
        SELECT dst,
               (SELECT summary FROM notes WHERE id = dst) AS summary
        FROM note_links
        WHERE src = ?
        ORDER BY dst
        """,
        (note_id,),
    ).fetchall()
    print("links:")
    for row in linked:
        print(f"  {row['dst']} · {row['summary'] or 'missing'}")
    if not linked:
        print("  none")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Query specialist notes.")
    parser.add_argument("--specialist", default="")
    parser.add_argument("--type", default="")
    parser.add_argument("--entity", default="")
    parser.add_argument("--tag", default="")
    parser.add_argument("--status", default="active")
    parser.add_argument("--body", action="store_true", help="Search the body as well as the summary.")
    parser.add_argument("--list", action="store_true", help="List active notes. Sets --status any when status was left active.")
    parser.add_argument("words", nargs="*")
    args = parser.parse_args()
    if args.list and args.status == "active" and not args.words:
        args.status = "any"
    connection = ensure()
    try:
        if args.words and args.words[0] == "show":
            if len(args.words) != 2:
                raise SystemExit("usage: query.py show <id>")
            return show(connection, args.words[1])
        if args.words and args.words[0] == "links":
            if len(args.words) != 2:
                raise SystemExit("usage: query.py links <id>")
            return links(connection, args.words[1])
        return search(connection, args, " ".join(args.words))
    finally:
        connection.close()


if __name__ == "__main__":
    sys.exit(main())
