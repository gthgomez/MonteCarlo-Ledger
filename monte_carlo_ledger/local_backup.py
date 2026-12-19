"""Offline MonteCarlo.Web.1 exchange. Run as a standalone single-process CLI."""

from __future__ import annotations

import argparse
import base64
import getpass
import json
import os
import sqlite3
import sys
import tempfile
import warnings
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidTag

from . import db_manager, sync

FORMAT = "MonteCarlo.Web.1"
MAX_SAFE = 2**53 - 1
MAX_SIZE = 32 * 1024 * 1024
PROFILE_KEY = "web_file_settings_v1"
Json = dict[str, Any]


def _check(condition: bool) -> None:
    if not condition:
        raise ValueError("Unsupported or invalid Web backup.")


def _number(n: Any, low: int = 0, high: int = MAX_SAFE) -> None:
    _check(type(n) is int and low <= n <= high)


def _validate_profile(profile: Json) -> None:
    _check(isinstance(profile, dict))
    version = profile.get("schemaVersion")
    _number(version, 1, 2)
    keys = {"schemaVersion", "assumptions", "savedAt", "budgetTargets"}
    if version == 2:
        keys.add("ledgerRevision")
        _number(profile.get("ledgerRevision"), 1)
    _check(set(profile) == keys and isinstance(profile["savedAt"], str))
    datetime.fromisoformat(profile["savedAt"].replace("Z", "+00:00"))
    limits = {
        "horizonDays": (1, 730),
        "runs": (1, 2000),
        "seed": (0, MAX_SAFE),
        "quantileNum": (1, 1000000),
        "quantileDen": (1, 1000000),
        "surpriseProbabilityPpm": (0, 1000000),
        "surpriseIntervalDays": (1, 365),
        "surpriseAmountMin": (0, MAX_SAFE),
        "surpriseAmountMax": (0, MAX_SAFE),
        "reserveCents": (0, MAX_SAFE),
        **{
            kind + edge: (-MAX_SAFE, MAX_SAFE)
            for kind in ("incomeVariation", "expenseVariation")
            for edge in ("Min", "Max")
        },
    }
    a = profile["assumptions"]
    _check(isinstance(a, dict) and set(a) == set(limits))
    for key, (low, high) in limits.items():
        _number(a[key], low, high)
    _check(a["quantileNum"] <= a["quantileDen"])
    for prefix in ("surpriseAmount", "incomeVariation", "expenseVariation"):
        _check(a[prefix + "Min"] <= a[prefix + "Max"])
    budget = profile["budgetTargets"]
    _check(isinstance(budget, dict) and set(budget) == {"monthlyLimitCents", "categories"})
    if budget["monthlyLimitCents"] is not None:
        _number(budget["monthlyLimitCents"])
    _check(isinstance(budget["categories"], dict))
    for label, amount in budget["categories"].items():
        _check(isinstance(label, str) and bool(label) and label == label.strip())
        _check(len(label.encode("utf-16-le")) <= 80 and label != "__proto__")
        _number(amount)


def _validate(ledger: Json, settings: Json) -> None:
    sync._validate_snapshot(ledger)
    # SQLite can represent values outside Web's exact integer and calendar ranges.
    _number(ledger["current_balance_cents"], -MAX_SAFE)
    for group in ("transactions", "incomes", "payments", "liabilities", "bill_occurrences"):
        for row in ledger.get(group, []):
            for key, value in row.items():
                if type(value) is int:
                    _number(value, -MAX_SAFE)
                if (
                    key in ("date", "due_date", "original_due_date", "next_payday", "last_payday")
                    and value
                ):
                    _check(
                        isinstance(value, str)
                        and len(value) == 10
                        and value[4] == value[7] == "-"
                        and value >= "0100-01-01"
                    )
    _validate_profile(settings)


def seal_backup(ledger: Json, settings: Json, password: str) -> Json:
    _validate(ledger, settings)
    _check(len(password.strip()) >= 14)
    salt = os.urandom(16)
    _, key = sync.derive_keys(password, salt)
    payload = {"format": FORMAT, "ledger": ledger, "settings": settings}
    ciphertext, nonce = sync.encrypt_payload(payload, key)
    return {
        "format": FORMAT,
        "saltB64": base64.b64encode(salt).decode("ascii"),
        "nonce_b64": nonce,
        "ciphertext_b64": ciphertext,
    }


def open_backup(envelope: Json, password: str) -> tuple[Json, Json]:
    try:
        _check(
            isinstance(envelope, dict)
            and set(envelope) == {"format", "saltB64", "nonce_b64", "ciphertext_b64"}
        )
        _check(envelope["format"] == FORMAT)
        for field, length in (("saltB64", 16), ("nonce_b64", 12), ("ciphertext_b64", None)):
            data = base64.b64decode(envelope[field], validate=True)
            _check(base64.b64encode(data).decode("ascii") == envelope[field])
            _check(len(data) == length if length else 16 < len(data) <= MAX_SIZE)
        _, key = sync.derive_keys(password, base64.b64decode(envelope["saltB64"]))
        body = sync.decrypt_payload(envelope["ciphertext_b64"], envelope["nonce_b64"], key)
        _check(isinstance(body, dict) and set(body) == {"format", "ledger", "settings"})
        _check(body["format"] == FORMAT)
        _validate(body["ledger"], body["settings"])
        return body["ledger"], body["settings"]
    except (InvalidTag, ValueError, TypeError, KeyError, OverflowError, RecursionError):
        raise ValueError("Cannot open this backup. Check the file and password.") from None


def _stage(path: Path, ledger: Json, settings: Json) -> None:
    """CLI only. Route the existing snapshot writer into a private staging directory."""
    original = db_manager.DB_PATH
    try:
        db_manager.DB_PATH = str(path)
        db_manager.init_db()
        sync.restore_ledger_snapshot(ledger)
        db_manager.set_onboarded()
        record = {
            "profile": settings,
            "ledger": sync._snapshot_fingerprint(sync.export_ledger_snapshot()),
        }
        with db_manager.get_db_connection() as conn, conn:
            conn.execute("INSERT INTO settings VALUES (?, ?)", (PROFILE_KEY, json.dumps(record)))
    finally:
        db_manager.DB_PATH = original


def _replace(db: sqlite3.Connection, stage: Path, target: Path, revision: int) -> Path:
    # Migrations can leave columns in a different physical order on older databases.
    tables = ("income", "payments", "transactions", "bill_occurrences", "liabilities")
    db.execute("ATTACH DATABASE ? AS incoming", (str(stage),))
    with db:
        db.execute("BEGIN IMMEDIATE")
        _check(db.execute("PRAGMA main.data_version").fetchone()[0] == revision)
        fd, name = tempfile.mkstemp(
            dir=target.parent, prefix=target.name + ".prior-", suffix=".bak"
        )
        os.close(fd)
        sync._sqlite_backup(str(target), name)
        for table in reversed(tables):
            db.execute(f"DELETE FROM main.{table}")
        for table in tables:
            columns = [row[1] for row in db.execute(f"PRAGMA incoming.table_info({table})")]
            _check(
                set(columns) == {row[1] for row in db.execute(f"PRAGMA main.table_info({table})")}
            )
            names = ", ".join(columns)
            db.execute(f"INSERT INTO main.{table} ({names}) SELECT {names} FROM incoming.{table}")
        db.execute("DELETE FROM main.settings WHERE key='bank_balance_cents'")
        db.execute("INSERT OR REPLACE INTO main.settings SELECT * FROM incoming.settings")
        _check(not db.execute("PRAGMA main.foreign_key_check").fetchone())
        _check(
            db.execute("SELECT COALESCE(SUM(amount),0) FROM main.transactions").fetchone()[0]
            == db.execute("SELECT value FROM main.settings WHERE key='current_balance'").fetchone()[
                0
            ]
        )
    return Path(name)


def _restore(ledger: Json, settings: Json) -> None:
    target = Path(db_manager.DB_PATH).absolute()
    with tempfile.TemporaryDirectory(dir=target.parent) as directory:
        stage = Path(directory) / "restore.db"
        _stage(stage, ledger, settings)
        if not target.exists():
            if (
                input(f"Create a new unencrypted SQLite ledger at {target}? Type CREATE: ")
                != "CREATE"
            ):
                raise ValueError("Cancelled")
            stage.chmod(0o600)
            os.link(stage, target)
            return
        db_manager.open_ledger_for_read()
        with closing(sqlite3.connect(f"{target.as_uri()}?mode=rw", uri=True)) as db:
            db.execute("PRAGMA foreign_keys = ON")
            revision = db.execute("PRAGMA data_version").fetchone()[0]
            if (
                input(
                    f"Replace all records at {target} and keep an unencrypted SQLite copy? Type REPLACE: "
                )
                != "REPLACE"
            ):
                raise ValueError("Cancelled")
            prior = _replace(db, stage, target, revision)
            print(f"Protect this previous SQLite copy: {prior}")


def _read(path: Path) -> Json:
    with path.open("rb") as stream:
        data = stream.read(MAX_SIZE + 1)
    _check(len(data) <= MAX_SIZE)
    return json.loads(data)


def _export(path: Path, profile_path: Path | None, password: str) -> None:
    db_manager.open_ledger_for_read()
    with db_manager.get_db_connection() as db:
        db.execute("BEGIN IMMEDIATE")
        ledger = sync.export_ledger_snapshot()
        result = db.execute("SELECT value FROM settings WHERE key=?", (PROFILE_KEY,)).fetchone()
    if profile_path:
        settings = _read(profile_path)
    else:
        if not result:
            raise ValueError("A Web settings profile is required.")
        record = json.loads(result[0])
        if record["ledger"] != sync._snapshot_fingerprint(ledger):
            raise ValueError("The ledger changed. Supply a reviewed Web settings profile.")
        settings = record["profile"]
    sealed = seal_backup(ledger, settings, password)
    encoded = json.dumps(sealed).encode("ascii")
    _check(len(encoded) <= MAX_SIZE)
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        temp = Path(directory) / "sealed"
        with temp.open("wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        _check(open_backup(_read(temp), password) == (ledger, settings))
        os.link(temp, path)  # Atomic, exclusive publication. Never overwrite an existing backup.


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("action", choices=("verify", "restore", "export"))
    parser.add_argument("file", type=Path)
    parser.add_argument("--settings", type=Path, help="Reviewed Web settings JSON for export")
    args, unknown = parser.parse_known_args(argv)
    if unknown:
        parser.error("Unsupported option. Passwords are accepted at the hidden prompt only.")
    if args.settings and args.action != "export":
        parser.error("--settings is for export only")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            password = getpass.getpass("File password: ")
            if args.action == "export":
                if (
                    password != getpass.getpass("Repeat file password: ")
                    or len(password.strip()) < 14
                ):
                    print("Enter matching passwords of at least 14 characters.", file=sys.stderr)
                    return 1
                _export(args.file, args.settings, password)
                print("Encrypted backup written and verified.")
                return 0
        ledger, settings = open_backup(_read(args.file), password)
        if args.action == "restore":
            if os.path.lexists(sync.SYNC_CONFIG_FILE):
                print(
                    "This directory has vault settings. Use an isolated directory and MC_LEDGER_DB.",
                    file=sys.stderr,
                )
                return 1
            _restore(ledger, settings)
            print(
                "Ledger restored. Web settings preserved for export only. Review Python assumptions."
            )
        else:
            print("Backup authenticated and validated. No database changes.")
        return 0
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        sqlite3.Error,
        EOFError,
        KeyboardInterrupt,
        getpass.GetPassWarning,
        RecursionError,
        OverflowError,
    ):
        print(
            "Backup cancelled or failed. Check the password, file, ledger and settings. "
            "For export, use a new filename and supply --settings for a new or changed plan.",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
