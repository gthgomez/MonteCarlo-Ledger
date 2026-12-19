"""End-to-End Encrypted Cloud Vault Sync for MonteCarlo-Ledger.

Provides zero-knowledge backup and bidirectional sync between local SQLite (`ledger.db`)
and the Turso-backed edge vault API. Plaintext financial records never leave the local machine.

Credential policy: the vault passphrase is never accepted as a command-line argument
(shell history / process listing would leak it) and is never persisted. Supply it via
the MC_LEDGER_SYNC_PASSPHRASE environment variable or the hidden interactive prompt.
"""

from __future__ import annotations

import base64
import getpass
import hashlib
import json
import os
import sqlite3
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from typing import Any, Dict, Optional, Tuple

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from . import db_manager
from .contract import ContractError
from .contract.debt import validate_liabilities
from .contract.money import MAX_MONEY_CENTS, MIN_MONEY_CENTS

SYNC_CONFIG_FILE = ".ledger-sync.json"
DEFAULT_SERVER_URL = "https://montecarlo-ledger.vercel.app"
PASSPHRASE_ENV = "MC_LEDGER_SYNC_PASSPHRASE"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _warn_stored_passphrase() -> None:
    print(
        "warning: .ledger-sync.json contains a plaintext passphrase (deprecated and "
        "insecure); run `monte-carlo-ledger sync lock` to remove it from disk. "
        "Push/pull will prompt for the passphrase after that.",
        file=sys.stderr,
    )


def resolve_passphrase(
    supplied: Optional[str] = None, confirm: bool = False, prompt: str = "Vault passphrase: "
) -> str:
    """Resolve the vault passphrase without ever accepting it from argv.

    Order: explicit argument (programmatic callers) -> MC_LEDGER_SYNC_PASSPHRASE
    environment variable -> hidden interactive prompt (with confirmation when
    creating a new vault).
    """
    if supplied:
        return supplied
    env_passphrase = os.environ.get(PASSPHRASE_ENV)
    if env_passphrase:
        return env_passphrase
    passphrase = getpass.getpass(prompt)
    if confirm:
        repeated = getpass.getpass("Repeat vault passphrase: ")
        if passphrase != repeated:
            raise ValueError("Passphrases do not match.")
    if not passphrase:
        raise ValueError("Passphrase must not be empty.")
    return passphrase


def derive_keys(passphrase: str, salt: bytes) -> Tuple[str, bytes]:
    """Derive auth_token (base64) and 32-byte AESGCM key via PBKDF2-HMAC-SHA256."""
    derived = hashlib.pbkdf2_hmac("sha256", passphrase.encode("utf-8"), salt, 100000, 64)
    auth_token = base64.b64encode(derived[:32]).decode("ascii")
    enc_key = derived[32:64]
    return auth_token, enc_key


def encrypt_payload(data: Dict[str, Any], enc_key: bytes) -> Tuple[str, str]:
    """Encrypt payload dict to (ciphertext_b64, nonce_b64) using AES-256-GCM."""
    nonce = os.urandom(12)
    aesgcm = AESGCM(enc_key)
    plaintext = json.dumps(data, sort_keys=True).encode("utf-8")
    ciphertext = aesgcm.encrypt(nonce, plaintext, None)
    return (
        base64.b64encode(ciphertext).decode("ascii"),
        base64.b64encode(nonce).decode("ascii"),
    )


def decrypt_payload(ciphertext_b64: str, nonce_b64: str, enc_key: bytes) -> Dict[str, Any]:
    """Decrypt (ciphertext_b64, nonce_b64) using AES-256-GCM."""
    ciphertext = base64.b64decode(ciphertext_b64)
    nonce = base64.b64decode(nonce_b64)
    aesgcm = AESGCM(enc_key)
    plaintext = aesgcm.decrypt(nonce, ciphertext, None)
    return json.loads(plaintext.decode("utf-8"))


def _canonical_ids(rows: list[sqlite3.Row], collection: str) -> dict[int, int | str]:
    """Use the imported ID where available and reserve it against new local keys."""
    ids = {row["id"]: json.loads(row["snapshot_id"]) for row in rows if row["snapshot_id"] is not None}
    used = {str(value) for value in ids.values()}
    for row in rows:
        local_id = row["id"]
        if local_id in ids:
            continue
        candidate: int | str = local_id
        while str(candidate) in used:
            candidate = f"local-{collection}-{candidate}"
        ids[local_id] = candidate
        used.add(str(candidate))
    return ids


def export_ledger_snapshot() -> Dict[str, Any]:
    """Export local ledger state only if the canonical snapshot passes restore validation."""
    with db_manager.get_db_connection() as conn:
        conn.execute("BEGIN DEFERRED")
        ledger_balance, stored_balance = db_manager.read_balance_consistency(conn)
        if ledger_balance != stored_balance:
            raise ValueError(
                "Cannot export desynchronized ledger. "
                f"Stored: {stored_balance}, Ledger: {ledger_balance}. Reconcile first."
            )

        income_rows = conn.execute(
            "SELECT id, snapshot_id, name, amount AS amount_cents, frequency, last_payday, next_payday, "
            "expected_amount FROM income ORDER BY id"
        ).fetchall()
        income_ids = _canonical_ids(income_rows, "income")
        incomes = []
        for row in income_rows:
            income = dict(row)
            del income["snapshot_id"]
            income["id"] = income_ids[row["id"]]
            incomes.append(income)

        payment_rows = conn.execute(
            "SELECT id, snapshot_id, name, amount AS amount_cents, due_day, recurrence, "
            "due_date, is_auto_withdraw, interval_days FROM payments ORDER BY id"
        ).fetchall()
        payment_ids = _canonical_ids(payment_rows, "payment")
        payments = []
        for row in payment_rows:
            payment = dict(row)
            del payment["snapshot_id"]
            payment["id"] = payment_ids[row["id"]]
            payment["is_auto_withdraw"] = bool(payment["is_auto_withdraw"])
            if payment["interval_days"] is None:
                del payment["interval_days"]
            payments.append(payment)

        tx_rows = conn.execute(
            "SELECT id, snapshot_id, amount, category, type, date, description FROM transactions ORDER BY id"
        ).fetchall()
        transaction_ids = _canonical_ids(tx_rows, "transaction")
        transactions = [
            {
                "id": transaction_ids[r["id"]],
                "amount_cents": r["amount"],
                "category": r["category"],
                "type": r["type"],
                "date": r["date"],
                "description": r["description"],
            }
            for r in tx_rows
        ]

        occ_rows = conn.execute(
            "SELECT id, snapshot_id, payment_id, due_date, paid, transaction_id, "
            "original_due_date, is_user_modified, amount_cents_override FROM bill_occurrences ORDER BY id"
        ).fetchall()
        occurrence_ids = _canonical_ids(occ_rows, "occurrence")
        occurrences = []
        for r in occ_rows:
            occurrence = {
                "id": occurrence_ids[r["id"]],
                "payment_id": payment_ids[r["payment_id"]],
                "due_date": r["due_date"],
                "paid": bool(r["paid"]),
                "transaction_id": transaction_ids[r["transaction_id"]] if r["transaction_id"] is not None else None,
                "original_due_date": r["original_due_date"] or r["due_date"],
                "is_user_modified": bool(r["is_user_modified"]),
            }
            if r["amount_cents_override"] is not None:
                occurrence["amount_cents"] = r["amount_cents_override"]
            occurrences.append(occurrence)

        liab_rows = conn.execute(
            "SELECT id, name, balance_cents, apr_basis_points, min_payment_cents, "
            "kind, min_payment_percent_bps, min_payment_floor_cents, due_day_of_month, "
            "linked_payment_id, is_active FROM liabilities ORDER BY id"
        ).fetchall()
        liabilities = []
        for r in liab_rows:
            item: Dict[str, Any] = {
                "id": r["id"],
                "name": r["name"],
                "balance_cents": r["balance_cents"],
                "apr_basis_points": r["apr_basis_points"],
                "min_payment_cents": r["min_payment_cents"],
            }
            if r["kind"] != "installment":
                item["kind"] = r["kind"]
            if r["min_payment_percent_bps"]:
                item["min_payment_percent_bps"] = r["min_payment_percent_bps"]
            if r["min_payment_floor_cents"]:
                item["min_payment_floor_cents"] = r["min_payment_floor_cents"]
            if r["due_day_of_month"] is not None:
                item["due_day_of_month"] = r["due_day_of_month"]
            if r["linked_payment_id"] is not None:
                item["linked_payment_id"] = payment_ids[r["linked_payment_id"]]
            if not r["is_active"]:
                item["is_active"] = False
            liabilities.append(item)

    snapshot = {
        "version": (
            EXTENDED_SNAPSHOT_VERSION
            if any(p.get("recurrence") in _SNAPSHOT_EXTENDED_RECURRENCES or "interval_days" in p for p in payments)
            or any("amount_cents" in o for o in occurrences)
            else LINKED_LIABILITY_SNAPSHOT_VERSION
            if any("linked_payment_id" in row or "is_active" in row for row in liabilities)
            else SNAPSHOT_VERSION
        ),
        "updated_at": _utc_now_iso(),
        "current_balance_cents": ledger_balance,
        "incomes": incomes,
        "payments": payments,
        "transactions": transactions,
        "bill_occurrences": occurrences,
        "liabilities": liabilities,
    }
    try:
        _validate_snapshot(snapshot)
    except ValueError as exc:
        raise ValueError(f"Cannot export invalid local ledger: {exc}") from exc
    return snapshot


SNAPSHOT_VERSION = "2.1"
# 2.0 snapshots predate incomes[].expected_amount; they restore with a null override.
LINKED_LIABILITY_SNAPSHOT_VERSION = "2.2"
EXTENDED_SNAPSHOT_VERSION = "2.3"
SUPPORTED_SNAPSHOT_VERSIONS = ("2.0", SNAPSHOT_VERSION, LINKED_LIABILITY_SNAPSHOT_VERSION, EXTENDED_SNAPSHOT_VERSION)
_SNAPSHOT_EXTENDED_RECURRENCES = frozenset(
    {"Semi-monthly", "Bi-monthly", "Quarterly", "Semiannual", "Annual", "Custom"}
)
# Collections that every supported snapshot must carry. A missing collection is an
# incomplete snapshot, never an empty one: treating it as empty is the defect that
# allowed `{"version": "2.1"}` to wipe a populated ledger.
REQUIRED_SNAPSHOT_FIELDS = (
    "version",
    "current_balance_cents",
    "incomes",
    "payments",
    "transactions",
    "bill_occurrences",
)
OPTIONAL_SNAPSHOT_FIELDS = ("updated_at", "liabilities")
_SNAPSHOT_FIELDS = frozenset(REQUIRED_SNAPSHOT_FIELDS) | frozenset(OPTIONAL_SNAPSHOT_FIELDS)

# Exact row shapes the Python ledger can persist. Anything else (e.g. an embedded
# liability field) would be silently discarded on restore, so it is rejected.
_ROW_FIELDS = {
    "incomes": frozenset(
        {"id", "name", "amount_cents", "frequency", "last_payday", "next_payday", "expected_amount"}
    ),
    "payments": frozenset(
        {"id", "name", "amount_cents", "due_day", "recurrence", "due_date", "is_auto_withdraw", "interval_days"}
    ),
    "transactions": frozenset(
        {"id", "amount_cents", "category", "type", "date", "description"}
    ),
    "bill_occurrences": frozenset(
        {
            "id", "payment_id", "due_date", "paid", "transaction_id",
            "original_due_date", "is_user_modified",
            "amount_cents",
        }
    ),
    "liabilities": frozenset(
        {
            "id", "name", "balance_cents", "apr_basis_points", "min_payment_cents",
            "kind", "min_payment_percent_bps", "min_payment_floor_cents", "due_day_of_month",
            "linked_payment_id", "is_active",
        }
    ),
}


def _require_str(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"Snapshot {field} must be a non-empty string, got {value!r}")
    return value


def _require_int(
    value: Any,
    field: str,
    *,
    allow_none: bool = False,
    minimum: Optional[int] = None,
    maximum: Optional[int] = None,
) -> Optional[int]:
    if value is None and allow_none:
        return None
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError(f"Snapshot {field} must be an integer, got {value!r}")
    if minimum is not None and value < minimum:
        raise ValueError(f"Snapshot {field} must be >= {minimum}, got {value}")
    if maximum is not None and value > maximum:
        raise ValueError(f"Snapshot {field} must be <= {maximum}, got {value}")
    return value


def _require_money(value: Any, field: str, *, minimum: Optional[int] = None) -> int:
    """Exact integer cents within the contract's supported range."""
    return _require_int(
        value, field, minimum=minimum, maximum=MAX_MONEY_CENTS
    )  # type: ignore[return-value]


def _require_bool(value: Any, field: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"Snapshot {field} must be a boolean, got {value!r}")
    return value


def _require_present(snapshot: Dict[str, Any], key: str) -> Any:
    if key not in snapshot:
        raise ValueError(
            f"Snapshot is missing required field {key!r}; refusing to treat an "
            "incomplete snapshot as an empty ledger"
        )
    return snapshot[key]


def _require_date(value: Any, field: str, *, allow_none: bool = False) -> Optional[str]:
    if value is None and allow_none:
        return None
    if not isinstance(value, str):
        raise ValueError(f"Snapshot {field} must be an ISO date string, got {value!r}")
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"Snapshot {field} is not a valid date: {value!r}") from exc
    return value


def _require_timestamp(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"Snapshot {field} must be a timestamp string, got {value!r}")
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"Snapshot {field} is not a valid timestamp: {value!r}") from exc
    return value


def _require_rows(snapshot: Dict[str, Any], key: str) -> list:
    """Return a required collection of objects.

    A missing key is an incomplete snapshot, not an empty collection. Treating it as
    empty is what allowed a version-only snapshot to replace a populated ledger.
    """
    value = _require_present(snapshot, key)
    if not isinstance(value, list):
        raise ValueError(f"Snapshot {key} must be a list, got {type(value).__name__}")
    for index, row in enumerate(value):
        if not isinstance(row, dict):
            raise ValueError(f"Snapshot {key}[{index}] must be an object, got {row!r}")
    return value


def _validate_row_fields(row: Dict[str, Any], collection: str, index: int) -> None:
    allowed = _ROW_FIELDS[collection]
    unknown = set(row) - allowed
    if unknown:
        raise ValueError(
            f"Snapshot {collection}[{index}] contains unsupported fields: "
            f"{sorted(unknown)}; refusing to discard financial information"
        )


def _id_map(rows: list, collection: str) -> Dict[str, int]:
    """Preserve integer ids; give every other id a fresh deterministic integer.

    Web/Android snapshots may use string ids. Remapping lets Python restore such
    data without mutating the original identifier scheme or colliding with the
    integer primary keys.
    """
    explicit = [
        row["id"]
        for row in rows
        if isinstance(row.get("id"), int) and not isinstance(row.get("id"), bool)
    ]
    nxt = (max(explicit) if explicit else 0) + 1
    mapping: Dict[str, int] = {}
    for row in rows:
        if "id" not in row or row["id"] is None:
            raise ValueError(f"Snapshot {collection} row is missing its id")
        old = row["id"]
        if isinstance(old, bool) or not isinstance(old, (int, str)) or old == "":
            raise ValueError(
                f"Snapshot {collection} has an invalid identifier {old!r}; "
                "only integers and non-empty strings are supported"
            )
        key = str(old)
        if key in mapping:
            # Reject duplicates during validation, before any database mutation.
            # A mixed "1" / 1 pair would otherwise be silently merged into one row.
            raise ValueError(
                f"Snapshot {collection} has duplicate identifier {old!r}"
            )
        if isinstance(old, int) and not isinstance(old, bool):
            mapping[key] = old
        else:
            mapping[key] = nxt
            nxt += 1
    return mapping


def _ref(mapping: Dict[str, int], value: Any, field: str) -> int:
    key = str(value)
    if key not in mapping:
        raise ValueError(f"Snapshot {field} references unknown id {value!r}")
    return mapping[key]


def _sqlite_backup(db_path: str, backup_path: str) -> None:
    """Consistent online backup using SQLite's backup API (WAL-safe)."""
    with db_manager.get_db_connection() as source:
        destination = sqlite3.connect(backup_path)
        try:
            source.backup(destination)
        finally:
            destination.close()


_SNAPSHOT_INCOME_FREQUENCIES = frozenset({"Weekly", "Bi-weekly", "Monthly", "One-time"})
_SNAPSHOT_PAYMENT_RECURRENCES = frozenset({"Monthly", "One-time", "Weekly", "Bi-weekly"})
_SNAPSHOT_TRANSACTION_TYPES = frozenset({"Income", "Expense", "Adjustment"})


def _validate_snapshot(snapshot: Dict[str, Any]) -> Dict[str, Any]:
    """Fully validate a snapshot without touching the database.

    Returns the validated collections and id maps. Callers use this for export,
    restore, and remote compatibility checks.
    Nothing here mutates persistent state.
    """
    if not isinstance(snapshot, dict):
        raise ValueError("Snapshot must be an object")

    unknown = set(snapshot) - _SNAPSHOT_FIELDS
    if unknown:
        raise ValueError(
            f"Snapshot contains unsupported fields: {sorted(unknown)}; "
            "refusing to discard data the Python ledger cannot represent"
        )

    version = _require_str(_require_present(snapshot, "version"), "version")
    if version not in SUPPORTED_SNAPSHOT_VERSIONS:
        raise ValueError(
            f"Unsupported snapshot version: {version!r}; supported: {SUPPORTED_SNAPSHOT_VERSIONS}"
        )

    if "updated_at" in snapshot:
        _require_timestamp(snapshot["updated_at"], "updated_at")

    # Liabilities are optional (older snapshots may omit them).
    liabilities = _require_rows(snapshot, "liabilities") if "liabilities" in snapshot else []

    # A missing balance is an incomplete snapshot, never a zero balance.
    declared_balance = _require_int(
        _require_present(snapshot, "current_balance_cents"),
        "current_balance_cents",
        minimum=MIN_MONEY_CENTS,
        maximum=MAX_MONEY_CENTS,
    )
    assert declared_balance is not None

    incomes = _require_rows(snapshot, "incomes")
    payments = _require_rows(snapshot, "payments")
    transactions = _require_rows(snapshot, "transactions")
    occurrences = _require_rows(snapshot, "bill_occurrences")

    # Identifier validation (including duplicates) runs first so an id fault is
    # reported even when a later cross-reference rule would also fail.
    income_ids = _id_map(incomes, "incomes")
    payment_ids = _id_map(payments, "payments")
    transaction_ids = _id_map(transactions, "transactions")
    occurrence_ids = _id_map(occurrences, "bill_occurrences")

    # Validate everything before opening the write transaction, so a malformed
    # snapshot never even starts replacing the ledger.
    for index, inc in enumerate(incomes):
        _validate_row_fields(inc, "incomes", index)
        _require_str(inc.get("name"), f"incomes[{index}].name")
        _require_money(inc.get("amount_cents"), f"incomes[{index}].amount_cents", minimum=1)
        _require_int(
            inc.get("expected_amount"),
            f"incomes[{index}].expected_amount",
            allow_none=True,
            minimum=1,
            maximum=MAX_MONEY_CENTS,
        )
        if inc.get("frequency") not in _SNAPSHOT_INCOME_FREQUENCIES:
            raise ValueError(
                f"Snapshot incomes[{index}].frequency is unsupported: {inc.get('frequency')!r}"
            )
        _require_date(inc.get("last_payday"), f"incomes[{index}].last_payday")
        _require_date(inc.get("next_payday"), f"incomes[{index}].next_payday")
        if "id" not in inc or inc["id"] is None:
            raise ValueError(f"Snapshot incomes[{index}] is missing its id")

    for index, pmt in enumerate(payments):
        _validate_row_fields(pmt, "payments", index)
        _require_str(pmt.get("name"), f"payments[{index}].name")
        _require_money(pmt.get("amount_cents"), f"payments[{index}].amount_cents", minimum=1)
        recurrence = pmt.get("recurrence")
        if recurrence not in _SNAPSHOT_PAYMENT_RECURRENCES | _SNAPSHOT_EXTENDED_RECURRENCES:
            raise ValueError(
                f"Snapshot payments[{index}].recurrence is unsupported: {recurrence!r}"
            )
        if (recurrence in _SNAPSHOT_EXTENDED_RECURRENCES or "interval_days" in pmt) and version != EXTENDED_SNAPSHOT_VERSION:
            raise ValueError(f"Snapshot payments[{index}] extended recurrence fields require snapshot version 2.3")
        due_day = _require_int(pmt.get("due_day"), f"payments[{index}].due_day", allow_none=True)
        if due_day is not None and not 1 <= due_day <= 31:
            raise ValueError(f"Snapshot payments[{index}].due_day must be 1..31, got {due_day}")
        due_date = _require_date(pmt.get("due_date"), f"payments[{index}].due_date", allow_none=True)
        if recurrence in _SNAPSHOT_EXTENDED_RECURRENCES and due_date is None:
            raise ValueError(f"Snapshot payments[{index}].due_date is required for {recurrence}")
        interval_days = pmt.get("interval_days")
        if recurrence == "Custom":
            _require_int(interval_days, f"payments[{index}].interval_days", minimum=1, maximum=730)
        elif "interval_days" in pmt:
            raise ValueError(f"Snapshot payments[{index}].interval_days is only valid for Custom")
        if "is_auto_withdraw" in pmt:
            _require_bool(pmt["is_auto_withdraw"], f"payments[{index}].is_auto_withdraw")
        if "id" not in pmt or pmt["id"] is None:
            raise ValueError(f"Snapshot payments[{index}] is missing its id")

    for index, tx in enumerate(transactions):
        _validate_row_fields(tx, "transactions", index)
        amount = _require_int(
            tx.get("amount_cents"),
            f"transactions[{index}].amount_cents",
            minimum=MIN_MONEY_CENTS,
            maximum=MAX_MONEY_CENTS,
        )
        assert amount is not None
        t_type = tx.get("type")
        if t_type not in _SNAPSHOT_TRANSACTION_TYPES:
            raise ValueError(
                f"Snapshot transactions[{index}].type is unsupported: {t_type!r}"
            )
        # A snapshot is not valid merely because its transactions add up: sign
        # invariants must match the ordinary ledger insertion path.
        if t_type == "Income" and amount <= 0:
            raise ValueError(f"Snapshot transactions[{index}] is Income but not positive")
        if t_type == "Expense" and amount >= 0:
            raise ValueError(f"Snapshot transactions[{index}] is Expense but not negative")
        if t_type == "Adjustment" and amount == 0:
            raise ValueError(f"Snapshot transactions[{index}] is a zero Adjustment")
        _require_date(tx.get("date"), f"transactions[{index}].date")
        for field in ("category", "description"):
            if field in tx and tx[field] is not None and not isinstance(tx[field], str):
                raise ValueError(f"Snapshot transactions[{index}].{field} must be a string")
        if "id" not in tx or tx["id"] is None:
            raise ValueError(f"Snapshot transactions[{index}] is missing its id")

    for index, occ in enumerate(occurrences):
        _validate_row_fields(occ, "bill_occurrences", index)
        if "id" not in occ or occ["id"] is None:
            raise ValueError(f"Snapshot bill_occurrences[{index}] is missing its id")
        if occ.get("payment_id") is None:
            raise ValueError(f"Snapshot bill_occurrences[{index}] is missing its payment_id")
        _require_date(occ.get("due_date"), f"bill_occurrences[{index}].due_date")
        _require_bool(occ.get("paid"), f"bill_occurrences[{index}].paid")
        if "amount_cents" in occ:
            if version != EXTENDED_SNAPSHOT_VERSION:
                raise ValueError(f"Snapshot bill_occurrences[{index}].amount_cents requires snapshot version 2.3")
            _require_money(occ["amount_cents"], f"bill_occurrences[{index}].amount_cents", minimum=1)
        _require_date(
            occ.get("original_due_date"),
            f"bill_occurrences[{index}].original_due_date",
            allow_none=True,
        )
        if "is_user_modified" in occ:
            _require_bool(occ["is_user_modified"], f"bill_occurrences[{index}].is_user_modified")
        if occ.get("transaction_id") is not None and not isinstance(
            occ.get("transaction_id"), (int, str)
        ):
            raise ValueError(
                f"Snapshot bill_occurrences[{index}].transaction_id is invalid: "
                f"{occ.get('transaction_id')!r}"
            )

    # One transaction may settle exactly one bill, and only when the money and
    # classification actually match. This is validated before any database write.
    payment_amounts = {str(p["id"]): p["amount_cents"] for p in payments}
    txn_by_id = {str(t["id"]): t for t in transactions}
    linked_transactions = set()
    original_slots: set[tuple[str, str]] = set()
    for index, occ in enumerate(occurrences):
        pay_key = str(occ["payment_id"])
        if pay_key not in payment_amounts:
            raise ValueError(
                f"Snapshot bill_occurrences[{index}].payment_id references unknown id "
                f"{occ['payment_id']!r}"
            )
        original_slot = (pay_key, occ.get("original_due_date") or occ["due_date"])
        if original_slot in original_slots:
            raise ValueError(f"Snapshot bill_occurrences[{index}] duplicates an original payment slot")
        original_slots.add(original_slot)
        txn_ref = occ.get("transaction_id")
        if txn_ref is None:
            if occ["paid"] and occ.get("is_user_modified"):
                raise ValueError(
                    f"Snapshot bill_occurrences[{index}] is marked paid and modified "
                    "without a settling transaction"
                )
            continue
        if not occ["paid"]:
            raise ValueError(
                f"Snapshot bill_occurrences[{index}] links a transaction but is not paid"
            )
        txn_key = str(txn_ref)
        if txn_key not in txn_by_id:
            raise ValueError(
                f"Snapshot bill_occurrences[{index}].transaction_id references unknown id "
                f"{txn_ref!r}"
            )
        if txn_key in linked_transactions:
            raise ValueError(
                f"Snapshot bill_occurrences[{index}] reuses transaction {txn_ref!r}; "
                "one transaction cannot pay multiple bills"
            )
        linked_transactions.add(txn_key)
        tx = txn_by_id[txn_key]
        if tx.get("type") != "Expense":
            raise ValueError(
                f"Snapshot bill_occurrences[{index}] links a non-Expense transaction"
            )
        occurrence_amount = occ.get("amount_cents", payment_amounts[pay_key])
        if abs(tx["amount_cents"]) != occurrence_amount:
            raise ValueError(
                f"Snapshot bill_occurrences[{index}] transaction amount "
                f"{abs(tx['amount_cents'])} does not match the bill amount "
                f"{occurrence_amount}"
            )

    contract_liabilities: list = []
    seen_liability_ids: set = set()
    linked_payment_ids: set[int] = set()
    payments_by_id = {payment_ids[str(payment["id"])]: payment for payment in payments}
    for index, liab in enumerate(liabilities):
        _validate_row_fields(liab, "liabilities", index)
        field = f"liabilities[{index}]"
        if (
            ("linked_payment_id" in liab or "is_active" in liab)
            and version not in (LINKED_LIABILITY_SNAPSHOT_VERSION, EXTENDED_SNAPSHOT_VERSION)
        ):
            raise ValueError(f"Snapshot {field} requires snapshot version 2.2 or later")
        if "is_active" in liab:
            _require_bool(liab["is_active"], f"{field}.is_active")
        link = liab.get("linked_payment_id")
        if link is not None:
            if isinstance(link, bool) or not isinstance(link, (int, str)):
                raise ValueError(f"Snapshot {field}.linked_payment_id must be a payment identifier")
            linked_id = _ref(payment_ids, link, f"{field}.linked_payment_id")
            if linked_id in linked_payment_ids:
                raise ValueError(f"Snapshot {field}.linked_payment_id is already linked to another debt")
            linked_payment_ids.add(linked_id)
            payment = payments_by_id[linked_id]
            if not db_manager.is_supported_linked_payment_schedule(
                payment["recurrence"], payment.get("due_day"), payment.get("due_date"),
            ):
                raise ValueError(f"Snapshot {field}.linked_payment_id requires a dated monthly or one-time payment")
        lid = _require_str(liab.get("id"), f"liabilities[{index}].id")
        if lid in seen_liability_ids:
            raise ValueError(f"Snapshot liabilities has duplicate identifier {lid!r}")
        seen_liability_ids.add(lid)
        _require_str(liab.get("name"), f"liabilities[{index}].name")
        _require_money(liab.get("balance_cents"), f"liabilities[{index}].balance_cents")
        _require_int(
            liab.get("apr_basis_points"),
            f"liabilities[{index}].apr_basis_points",
            minimum=0,
        )
        _require_money(
            liab.get("min_payment_cents"),
            f"liabilities[{index}].min_payment_cents",
        )
        kind = liab.get("kind", "installment")
        if kind not in ("installment", "revolving"):
            raise ValueError(
                f"Snapshot liabilities[{index}].kind is unsupported: {kind!r}"
            )
        percent_bps = _require_int(
            liab.get("min_payment_percent_bps", 0),
            f"liabilities[{index}].min_payment_percent_bps",
            minimum=0,
        )
        floor_cents = _require_int(
            liab.get("min_payment_floor_cents", 0),
            f"liabilities[{index}].min_payment_floor_cents",
            minimum=0,
        )
        due_day = _require_int(
            liab.get("due_day_of_month"),
            f"liabilities[{index}].due_day_of_month",
            allow_none=True,
        )
        if due_day is not None and not 1 <= due_day <= 31:
            raise ValueError(
                f"Snapshot liabilities[{index}].due_day_of_month must be 1..31, got {due_day}"
            )
        contract_row: Dict[str, Any] = {
            "id": lid,
            "balance_cents": liab["balance_cents"],
            "apr_basis_points": liab["apr_basis_points"],
            "min_payment_cents": liab["min_payment_cents"],
            "kind": kind,
        }
        if percent_bps:
            contract_row["min_payment_percent_bps"] = percent_bps
        if floor_cents:
            contract_row["min_payment_floor_cents"] = floor_cents
        if due_day is not None:
            contract_row["due_day_of_month"] = due_day
        contract_liabilities.append(contract_row)

    try:
        validate_liabilities(contract_liabilities)
    except ContractError as exc:
        raise ValueError(f"Snapshot liabilities are invalid: {exc}") from exc

    declared_sum = sum(tx["amount_cents"] for tx in transactions)
    if declared_sum != declared_balance:
        raise ValueError(
            f"Snapshot is internally inconsistent: transactions sum to {declared_sum}, "
            f"declared balance is {declared_balance}"
        )

    return {
        "declared_balance": declared_balance,
        "incomes": incomes,
        "payments": payments,
        "transactions": transactions,
        "occurrences": occurrences,
        "liabilities": liabilities,
        "income_ids": income_ids,
        "payment_ids": payment_ids,
        "transaction_ids": transaction_ids,
        "occurrence_ids": occurrence_ids,
    }


def restore_ledger_snapshot(snapshot: Dict[str, Any]) -> None:
    """Atomically restore a ledger snapshot into the local database.

    The whole replacement runs in one SQLite transaction and the snapshot's internal
    consistency (declared balance == sum of its transactions) is checked *before*
    commit. A rejected or interrupted restore therefore leaves the pre-existing ledger
    exactly as it was. Every field is validated before any row is written, non-integer
    identifiers are remapped deterministically, and data the Python ledger cannot
    represent is rejected instead of being silently discarded.
    """
    validated = _validate_snapshot(snapshot)
    declared_balance: int = validated["declared_balance"]
    incomes: list = validated["incomes"]
    payments: list = validated["payments"]
    transactions: list = validated["transactions"]
    occurrences: list = validated["occurrences"]
    liabilities: list = validated["liabilities"]
    income_ids: Dict[str, int] = validated["income_ids"]
    payment_ids: Dict[str, int] = validated["payment_ids"]
    transaction_ids: Dict[str, int] = validated["transaction_ids"]
    occurrence_ids: Dict[str, int] = validated["occurrence_ids"]

    # A consistent snapshot is kept as a last-resort recovery aid for tooling. The
    # transaction below is what guarantees atomicity.
    db_path = db_manager.DB_PATH
    backup_path = f"{db_path}.bak"
    if os.path.exists(db_path):
        _sqlite_backup(db_path, backup_path)

    with db_manager.get_db_connection() as conn:
        with conn:  # one transaction: commit on success, roll back on any error
            conn.execute("DELETE FROM bill_occurrences")
            conn.execute("DELETE FROM transactions")
            conn.execute("DELETE FROM liabilities")
            conn.execute("DELETE FROM payments")
            conn.execute("DELETE FROM income")

            for inc in incomes:
                conn.execute(
                    "INSERT INTO income (id, name, amount, frequency, last_payday, next_payday, expected_amount, snapshot_id) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        income_ids[str(inc["id"])],
                        inc["name"],
                        inc["amount_cents"],
                        inc["frequency"],
                        inc["last_payday"],
                        inc["next_payday"],
                        inc.get("expected_amount"),
                        json.dumps(inc["id"]),
                    ),
                )

            for pmt in payments:
                conn.execute(
                    "INSERT INTO payments (id, name, amount, due_day, recurrence, due_date, "
                    "is_auto_withdraw, snapshot_id, interval_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        payment_ids[str(pmt["id"])],
                        pmt["name"],
                        pmt["amount_cents"],
                        pmt.get("due_day"),
                        pmt["recurrence"],
                        pmt.get("due_date"),
                        1 if pmt.get("is_auto_withdraw", True) else 0,
                        json.dumps(pmt["id"]),
                        pmt.get("interval_days"),
                    ),
                )

            for tx in transactions:
                conn.execute(
                    "INSERT INTO transactions (id, amount, category, type, date, description, snapshot_id) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        transaction_ids[str(tx["id"])],
                        tx["amount_cents"],
                        tx.get("category"),
                        tx.get("type", "Expense"),
                        tx["date"],
                        tx.get("description"),
                        json.dumps(tx["id"]),
                    ),
                )

            for occ in occurrences:
                original_due = occ.get("original_due_date") or occ["due_date"]
                modified = occ.get("is_user_modified")
                if modified is None:
                    modified = original_due != occ["due_date"]
                conn.execute(
                    "INSERT INTO bill_occurrences "
                    "(id, payment_id, due_date, paid, transaction_id, original_due_date, is_user_modified, snapshot_id, amount_cents_override) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        occurrence_ids[str(occ["id"])],
                        _ref(payment_ids, occ.get("payment_id"), "bill_occurrences.payment_id"),
                        occ["due_date"],
                        1 if occ.get("paid") else 0,
                        None
                        if occ.get("transaction_id") is None
                        else _ref(transaction_ids, occ.get("transaction_id"), "bill_occurrences.transaction_id"),
                        original_due,
                        1 if modified else 0,
                        json.dumps(occ["id"]),
                        occ.get("amount_cents"),
                    ),
                )

            for liab in liabilities:
                conn.execute(
                    "INSERT INTO liabilities "
                    "(id, name, balance_cents, apr_basis_points, min_payment_cents, "
                    "kind, min_payment_percent_bps, min_payment_floor_cents, due_day_of_month, "
                    "linked_payment_id, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        str(liab["id"]),
                        liab["name"],
                        liab["balance_cents"],
                        liab["apr_basis_points"],
                        liab["min_payment_cents"],
                        liab.get("kind", "installment"),
                        liab.get("min_payment_percent_bps", 0),
                        liab.get("min_payment_floor_cents", 0),
                        liab.get("due_day_of_month"),
                        None if liab.get("linked_payment_id") is None
                        else _ref(payment_ids, liab["linked_payment_id"], "liabilities.linked_payment_id"),
                        int(liab.get("is_active", True)),
                    ),
                )

            ledger_sum = conn.execute(
                "SELECT COALESCE(SUM(amount), 0) FROM transactions"
            ).fetchone()[0]
            if int(ledger_sum) != declared_balance:
                raise ValueError(
                    f"Restored ledger desynchronized inside the transaction: "
                    f"rows sum to {ledger_sum}, expected {declared_balance}"
                )
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('current_balance', ?)",
                (declared_balance,),
            )

    # Post-commit cross-check against the stored balance (defence in depth).
    is_sync, ledger, stored = db_manager.validate_balance_consistency()
    if not is_sync:
        raise ValueError(f"Restored ledger desynchronized! Stored: {stored}, Calculated: {ledger}")


def load_sync_config() -> Optional[Dict[str, Any]]:
    if os.path.exists(SYNC_CONFIG_FILE):
        with open(SYNC_CONFIG_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    return None


def save_sync_config(config: Dict[str, Any]) -> None:
    with open(SYNC_CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(config, f, indent=2)


def _snapshot_fingerprint(snapshot: Dict[str, Any]) -> str:
    """Stable content fingerprint, excluding the export timestamp."""
    core = {key: value for key, value in snapshot.items() if key != "updated_at"}
    encoded = json.dumps(core, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _local_ledger_fingerprint() -> Optional[str]:
    try:
        return _snapshot_fingerprint(export_ledger_snapshot())
    except ValueError:
        # An invalid local ledger cannot be exported; treat it as changed.
        return None


def _local_ledger_has_content() -> bool:
    stats = db_manager.get_ledger_stats()
    return bool(
        stats["transaction_count"]
        or stats["income_source_count"]
        or stats["payment_count"]
        or stats.get("liability_count")
    )


def _require_remote_compatible(snapshot: Dict[str, Any], vault_id: str) -> None:
    """Refuse to touch a vault whose financial data Python cannot represent.

    This is a preflight: it validates the decrypted remote snapshot without modifying
    either side. Liabilities and unknown fields are the concrete incompatibilities.
    """
    try:
        _validate_snapshot(snapshot)
    except ValueError as exc:
        raise ValueError(
            f"Vault {vault_id!r} contains financial data the Python ledger cannot "
            f"represent safely ({exc}). Refusing to overwrite it; use the Web or "
            "Android client for this vault."
        ) from exc


def _decrypt_remote_record(record: Dict[str, Any], enc_key: bytes, vault_id: str) -> Dict[str, Any]:
    try:
        return decrypt_payload(record["ciphertext_b64"], record["nonce_b64"], enc_key)
    except (KeyError, TypeError, ValueError, InvalidTag) as exc:
        raise ValueError(
            f"Vault {vault_id!r} returned a payload that could not be decrypted or parsed."
        ) from exc


def _pre_pull_backup() -> Optional[str]:
    """Preserve the local ledger before a potentially destructive pull."""
    db_path = db_manager.DB_PATH
    if not os.path.exists(db_path):
        return None
    backup_path = f"{db_path}.pre-pull-backup"
    _sqlite_backup(db_path, backup_path)
    return backup_path


class _VaultRedirectPolicy(urllib.request.HTTPRedirectHandler):
    """A caller must explicitly choose the server that receives vault credentials."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_vault_opener = urllib.request.build_opener(_VaultRedirectPolicy())


def _request_json(
    url: str,
    *,
    method: str = "GET",
    payload: Optional[Dict[str, Any]] = None,
    auth_token: Optional[str] = None,
    timeout: int = 30,
) -> Tuple[int, Dict[str, Any]]:
    """Perform one vault request, returning (status, parsed body) without raising on 4xx."""
    target = urllib.parse.urlsplit(url)
    local = target.hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        not target.hostname or target.username is not None or target.query or target.fragment
        or (target.scheme != "https" and not (target.scheme == "http" and local))
    ):
        raise ValueError("Vault requires HTTPS or loopback HTTP without credentials, query or fragment.")
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers: Dict[str, str] = {}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if auth_token:
        headers["Authorization"] = f"Bearer {auth_token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _vault_opener.open(req, timeout=timeout) as resp:
            status = getattr(resp, "status", None)
            if status is None:
                status = resp.getcode() if hasattr(resp, "getcode") else 200
            return int(status or 200), json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode("utf-8"))
        except Exception:
            body = {}
        return exc.code, body


def _vault_urls(server_url: str, vault_id: str) -> Tuple[str, str]:
    base = server_url.rstrip("/")
    quoted = urllib.parse.quote(vault_id, safe="")
    return f"{base}/api/vault/{quoted}", f"{base}/api/vault/{quoted}/metadata"


def _join_existing_vault(
    vault_id: str, passphrase: str, server_url: str
) -> Dict[str, Any]:
    """Attach to an existing vault (e.g. one created by the Web UI).

    The KDF salt is public metadata; deriving with it produces the same auth token
    the creating client registered. The passphrase is verified with an authenticated
    read before the local config is saved.
    """
    record_url, metadata_url = _vault_urls(server_url, vault_id)
    status, meta = _request_json(metadata_url)
    if status != 200 or not isinstance(meta.get("kdf_salt_b64"), str):
        raise ValueError(
            f"Could not read metadata for existing vault {vault_id!r} (HTTP {status})."
        )
    try:
        salt = base64.b64decode(meta["kdf_salt_b64"], validate=True)
    except Exception as exc:
        raise ValueError("Existing vault has invalid KDF metadata.") from exc
    auth_token, enc_key = derive_keys(passphrase, salt)
    read_status, record = _request_json(record_url, auth_token=auth_token)
    if read_status == 401:
        raise ValueError(
            f"A vault with id {vault_id!r} already exists but the passphrase is wrong."
        )
    if read_status != 200:
        raise ValueError(f"Could not authenticate to existing vault (HTTP {read_status}).")

    # Authentication proves the passphrase, not that this client can represent the
    # remote data. Refuse before saving any config if the vault is incompatible.
    remote_snapshot = _decrypt_remote_record(record, enc_key, vault_id)
    _require_remote_compatible(remote_snapshot, vault_id)

    # Joining does NOT establish ancestry: the local ledger has not been reconciled
    # with this revision. A push is refused until a pull has actually happened.
    cfg = {
        "vault_id": vault_id,
        "salt_b64": meta["kdf_salt_b64"],
        "server_url": server_url,
        "revision": int(record.get("revision", meta.get("revision", 1))),
        "ancestry_established": False,
    }
    save_sync_config(cfg)
    return cfg


def sync_init(vault_id: str, passphrase: Optional[str] = None, server_url: str = DEFAULT_SERVER_URL) -> Dict[str, Any]:
    """Create a vault. The passphrase is resolved per credential policy and never stored."""
    passphrase = resolve_passphrase(
        supplied=passphrase,
        confirm=passphrase is None,
        prompt="Choose a vault passphrase: ",
    )
    salt = os.urandom(16)
    salt_b64 = base64.b64encode(salt).decode("ascii")
    auth_token, enc_key = derive_keys(passphrase, salt)

    snapshot = export_ledger_snapshot()
    ct_b64, nonce_b64 = encrypt_payload(snapshot, enc_key)

    payload = {
        "vault_id": vault_id,
        "auth_token": auth_token,
        "ciphertext_b64": ct_b64,
        "nonce_b64": nonce_b64,
        "kdf_salt_b64": salt_b64,
    }

    url = f"{server_url.rstrip('/')}/api/vault"
    status, res = _request_json(url, method="POST", payload=payload)
    if status == 409:
        # The vault already exists (possibly created by the Web UI). Attach to it
        # with its stored salt instead of overwriting it or failing opaquely.
        return _join_existing_vault(vault_id, passphrase, server_url)
    if status not in (200, 201):
        raise ValueError(f"Vault creation failed (HTTP {status})")

    # Deliberately no "passphrase" here: credentials live in the user's head or
    # environment, not on disk. sync_push/sync_pull re-resolve it every run.
    cfg = {
        "vault_id": vault_id,
        "salt_b64": salt_b64,
        "server_url": server_url,
        "revision": res.get("revision", 1),
        # A creation uploads this local ledger, so it is the synchronization base.
        "ancestry_established": True,
        "synced_fingerprint": _snapshot_fingerprint(snapshot),
    }
    save_sync_config(cfg)
    return cfg


def _passphrase_for_operation(supplied: Optional[str], cfg: Dict[str, Any]) -> str:
    """Resolve the passphrase for push/pull, honouring legacy plaintext configs with a warning."""
    stored = cfg.get("passphrase")
    if stored and not supplied:
        _warn_stored_passphrase()
        return stored
    return resolve_passphrase(supplied=supplied)


def sync_push(server_url: Optional[str] = None, passphrase: Optional[str] = None) -> Dict[str, Any]:
    cfg = load_sync_config()
    if not cfg:
        raise ValueError("Sync not initialized. Run `monte-carlo-ledger sync init` first.")

    if not cfg.get("ancestry_established", False):
        raise ValueError(
            "This vault was joined or its ancestry is unknown. Run "
            "`monte-carlo-ledger sync pull` first so the local ledger is based on the "
            "remote revision; refusing to overwrite data this client has not observed."
        )

    passphrase = _passphrase_for_operation(passphrase, cfg)
    salt = base64.b64decode(cfg["salt_b64"])
    auth_token, enc_key = derive_keys(passphrase, salt)

    snapshot = export_ledger_snapshot()
    ct_b64, nonce_b64 = encrypt_payload(snapshot, enc_key)

    url_base = (server_url or cfg.get("server_url", DEFAULT_SERVER_URL)).rstrip("/")
    url = f"{url_base}/api/vault/{cfg['vault_id']}"

    # Preflight: inspect the current remote snapshot before any write. This proves
    # both ancestry (same revision) and compatibility (nothing Python cannot persist).
    status, current = _request_json(url, auth_token=auth_token)
    if status == 401:
        raise ValueError("Authentication failed: wrong vault passphrase.")
    if status != 200:
        raise ValueError(f"Vault preflight failed (HTTP {status})")
    remote_snapshot = _decrypt_remote_record(current, enc_key, cfg["vault_id"])
    _require_remote_compatible(remote_snapshot, cfg["vault_id"])

    base_revision = int(cfg.get("revision", 1))
    remote_revision = int(current.get("revision", base_revision))
    if remote_revision != base_revision:
        raise ValueError(
            "Sync conflict: this vault was modified by another client "
            f"(current revision {remote_revision}, local base {base_revision}). "
            "Run `monte-carlo-ledger sync pull` before pushing again; "
            "your local ledger has not been overwritten."
        )

    payload = {
        "expected_revision": base_revision,
        "ciphertext_b64": ct_b64,
        "nonce_b64": nonce_b64,
        "kdf_salt_b64": cfg["salt_b64"],
    }

    status, res = _request_json(url, method="PUT", payload=payload, auth_token=auth_token)
    if status == 401:
        raise ValueError("Authentication failed: wrong vault passphrase.")
    if status == 409:
        raise ValueError(
            "Sync conflict: this vault was modified by another client "
            f"(current revision {res.get('current_revision')}). "
            "Run `monte-carlo-ledger sync pull` before pushing again; "
            "your local ledger has not been overwritten."
        )
    if status not in (200, 201):
        raise ValueError(f"Vault push failed (HTTP {status})")

    cfg["revision"] = res.get("revision", base_revision + 1)
    cfg["synced_fingerprint"] = _snapshot_fingerprint(snapshot)
    cfg["ancestry_established"] = True
    save_sync_config(cfg)
    return res


def sync_pull(
    server_url: Optional[str] = None,
    passphrase: Optional[str] = None,
    allow_local_overwrite: bool = False,
) -> Dict[str, Any]:
    cfg = load_sync_config()
    if not cfg:
        raise ValueError("Sync not initialized. Run `monte-carlo-ledger sync init` first.")

    passphrase = _passphrase_for_operation(passphrase, cfg)
    salt = base64.b64decode(cfg["salt_b64"])
    auth_token, enc_key = derive_keys(passphrase, salt)

    # Detect whether this pull would discard unsynchronized local data.
    local_fingerprint = _local_ledger_fingerprint()
    if not cfg.get("ancestry_established", False):
        local_changed = _local_ledger_has_content()
    elif "synced_fingerprint" in cfg:
        local_changed = local_fingerprint is None or local_fingerprint != cfg["synced_fingerprint"]
    else:
        local_changed = True

    if local_changed and not allow_local_overwrite:
        backup = _pre_pull_backup()
        raise ValueError(
            "Local ledger has changes that were never synchronized. Pulling would "
            f"replace them. A recovery copy was written to {backup!r}; export it or "
            "rerun `sync pull --force` to accept the replacement."
        )

    url_base = (server_url or cfg.get("server_url", DEFAULT_SERVER_URL)).rstrip("/")
    url = f"{url_base}/api/vault/{cfg['vault_id']}"

    status, res = _request_json(url, auth_token=auth_token)
    if status == 401:
        raise ValueError("Authentication failed: wrong vault passphrase.")
    if status != 200:
        raise ValueError(f"Vault pull failed (HTTP {status})")

    snapshot = _decrypt_remote_record(res, enc_key, cfg["vault_id"])
    # restore_ledger_snapshot validates fully before touching the database and rolls
    # back atomically, so an invalid payload leaves the local ledger untouched.
    if local_changed:
        _pre_pull_backup()
    restore_ledger_snapshot(snapshot)
    # Restore may remap string identifiers to integers, so the ancestry fingerprint
    # must describe the canonical local export rather than the received payload.
    local_fingerprint = _local_ledger_fingerprint()
    if local_fingerprint is None:
        raise ValueError(
            "Vault restored but the local ledger could not be fingerprinted; "
            "run `sync pull` again before pushing."
        )

    cfg["revision"] = int(res.get("revision", cfg.get("revision", 1)))
    cfg["synced_fingerprint"] = local_fingerprint
    cfg["ancestry_established"] = True
    try:
        save_sync_config(cfg)
    except OSError as exc:
        raise ValueError(
            "The ledger was restored but the sync revision could not be saved. "
            "Run `sync pull` again before pushing."
        ) from exc
    return {
        "status": "restored",
        "revision": cfg["revision"],
        "balance_cents": snapshot.get("current_balance_cents"),
        "transactions_count": len(snapshot.get("transactions", [])),
    }


def sync_lock() -> Dict[str, Any]:
    """Remove any plaintext passphrase from the local sync config.

    Legacy configs stored the passphrase on disk; this removes it without touching the
    server-side vault (the passphrase itself remains the user's encryption key). Push/pull
    will prompt or read MC_LEDGER_SYNC_PASSPHRASE afterwards.
    """
    cfg = load_sync_config()
    if not cfg:
        raise ValueError("Sync not initialized. Run `monte-carlo-ledger sync init` first.")
    had_passphrase = "passphrase" in cfg
    if had_passphrase:
        del cfg["passphrase"]
        save_sync_config(cfg)
    return {"locked": True, "removed_stored_passphrase": had_passphrase, "vault_id": cfg.get("vault_id")}
