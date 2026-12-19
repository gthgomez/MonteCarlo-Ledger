import os
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from . import budget_engine, domain_rules

BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
# Explicit override for isolated runs (tests, a second profile). Defaults to the repo-local
# ledger.db so local-first behaviour is unchanged.
DB_PATH = os.environ.get("MC_LEDGER_DB") or str(PROJECT_ROOT / "ledger.db")
SCHEMA_PATH = str(BASE_DIR / "schema.sql")

def _to_int_safe(val: Any) -> int:
    """Robustly converts any value to integer, handling strings with decimals. Used for data migrations."""
    if val is None: return 0
    try:
        return int(val)
    except (ValueError, TypeError):
        try:
            return int(float(val))
        except (ValueError, TypeError):
            return 0

def _to_int_strict(val: Any) -> int:
    """Strictly converts to integer. Used for runtime data. Raises on float-strings/non-numerics."""
    if val is None: return 0
    if isinstance(val, int): return val
    if isinstance(val, str):
        # Handle cases like "100" and "-100", but not "100.0"
        if val.isdigit() or (val.startswith('-') and val[1:].isdigit()):
            return int(val)
    raise ValueError(f"Strict integer conversion failed for value: {val}")

@dataclass
class Transaction:
    id: int
    amount: int
    category: str
    type: str
    date: str
    description: str

@dataclass
class IncomeSource:
    id: int
    name: str
    amount: int
    frequency: str
    last_payday: str
    next_payday: str
    expected_amount: Optional[int] = None

@dataclass
class Payment:
    id: int
    name: str
    amount: int
    recurrence: str
    due_day: Optional[int] = None
    due_date: Optional[str] = None
    is_auto_withdraw: bool = True
    interval_days: Optional[int] = None

@dataclass
class BillOccurrence:
    id: int
    payment_id: int
    due_date: str
    paid: bool
    transaction_id: Optional[int] = None
    name: Optional[str] = None # Joint field
    amount: Optional[int] = None # Joint field
    original_due_date: Optional[str] = None # Scheduled slot; preserved when moved
    is_user_modified: bool = False
    amount_cents_override: Optional[int] = None

@contextmanager
def get_db_connection():
    """Provides a sqlite3 connection with row_factory and automatic closing."""
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()

LEDGER_SCHEMA_VERSION = 15


def open_ledger_for_read() -> None:
    """Validate that an existing ledger can be opened without writing or migrating it."""
    path = Path(DB_PATH).absolute()
    if not path.is_file():
        raise FileNotFoundError(
            f"No ledger database at {DB_PATH}. "
            "Run `python -m monte_carlo_ledger` to set up a ledger first."
        )
    conn = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)
    try:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
    finally:
        conn.close()
    if version < LEDGER_SCHEMA_VERSION:
        raise ValueError(
            f"Ledger schema {version} needs an update. "
            "Run `python -m monte_carlo_ledger` to upgrade it before making a forecast."
        )
    if version > LEDGER_SCHEMA_VERSION:
        raise ValueError(f"Ledger schema {version} requires a newer version of MonteCarlo Ledger.")


def init_db():
    """Initializes the database and performs versioned migrations."""
    if sqlite3.sqlite_version_info < (3, 25, 0):
        raise RuntimeError(f"SQLite 3.25.0+ is required for Window Functions. Current version: {sqlite3.sqlite_version}")
    
    with open(SCHEMA_PATH, 'r') as f:
        schema = f.read()
    
    with get_db_connection() as conn:
        # Ensure base schema exists before migrations
        with conn:
            conn.executescript(schema)
            
        # Check current user_version
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        
        if version < 2:
            _migrate_v1_to_v2(conn)
        if version < 3:
            _migrate_v2_to_v3(conn)
        if version < 4:
            _migrate_v3_to_v4(conn)
        if version < 5:
            _migrate_v4_to_v5(conn)
        if version < 6:
            _migrate_v5_to_v6(conn)
        if version < 7:
            _migrate_v6_to_v7(conn)
        if version < 8:
            _migrate_v7_to_v8(conn)
        if version < 9:
            _migrate_v8_to_v9(conn)
        if version < 10:
            _migrate_v9_to_v10(conn)
        if version < 11:
            _migrate_v10_to_v11(conn)
        if version < 12:
            _migrate_v11_to_v12(conn)
        if version < 13:
            _migrate_v12_to_v13(conn)
        if version < 14:
            _migrate_v13_to_v14(conn)
        if version < 15:
            _migrate_v14_to_v15(conn)


def _migrate_v14_to_v15(conn: sqlite3.Connection) -> None:
    """Add extended bill schedules and freeze amounts on saved occurrences."""
    # SQLite cannot widen a CHECK constraint in place. Keep referencing table
    # definitions pointed at `payments` while swapping the parent table.
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            if conn.execute("PRAGMA user_version").fetchone()[0] >= 15:
                return
            old_sequence = conn.execute(
                "SELECT seq FROM sqlite_sequence WHERE name = 'payments'"
            ).fetchone()
            old_sequence_value = old_sequence["seq"] if old_sequence is not None else None
            old_payment_indexes = conn.execute(
                "SELECT sql FROM sqlite_master "
                "WHERE type = 'index' AND tbl_name = 'payments' AND sql IS NOT NULL ORDER BY name"
            ).fetchall()
            conn.execute("""
                CREATE TABLE payments_v15 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    amount INTEGER NOT NULL,
                    due_day INTEGER,
                    recurrence TEXT NOT NULL CHECK(recurrence IN (
                        'Monthly', 'One-time', 'Weekly', 'Bi-weekly', 'Semi-monthly',
                        'Bi-monthly', 'Quarterly', 'Semiannual', 'Annual', 'Custom'
                    )),
                    due_date DATE,
                    is_auto_withdraw BOOLEAN DEFAULT 1,
                    snapshot_id TEXT,
                    interval_days INTEGER
                )
            """)
            old_columns = {row[1] for row in conn.execute("PRAGMA table_info(payments)")}
            snapshot_id = "snapshot_id" if "snapshot_id" in old_columns else "NULL"
            conn.execute(f"""
                INSERT INTO payments_v15
                    (id, name, amount, due_day, recurrence, due_date, is_auto_withdraw, snapshot_id)
                SELECT id, name, amount, due_day, recurrence, due_date, is_auto_withdraw, {snapshot_id}
                FROM payments
            """)
            conn.execute("DROP TABLE payments")
            conn.execute("ALTER TABLE payments_v15 RENAME TO payments")
            new_sequence = conn.execute(
                "SELECT seq FROM sqlite_sequence WHERE name = 'payments'"
            ).fetchone()
            sequence_values = [0, new_sequence["seq"] if new_sequence else 0]
            if old_sequence_value is not None:
                sequence_values.append(old_sequence_value)
            sequence_value = max(sequence_values)
            conn.execute("DELETE FROM sqlite_sequence WHERE name = 'payments'")
            conn.execute("INSERT INTO sqlite_sequence (name, seq) VALUES ('payments', ?)", (sequence_value,))
            for index in old_payment_indexes:
                conn.execute(index["sql"])
            occurrence_columns = {row[1] for row in conn.execute("PRAGMA table_info(bill_occurrences)")}
            if "amount_cents_override" not in occurrence_columns:
                conn.execute("ALTER TABLE bill_occurrences ADD COLUMN amount_cents_override INTEGER")
            conn.execute("PRAGMA user_version = 15")
            violations = conn.execute("PRAGMA foreign_key_check").fetchall()
            if violations:
                raise sqlite3.IntegrityError(f"Foreign key violations after v15 migration: {violations!r}")
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


def _migrate_v13_to_v14(conn: sqlite3.Connection) -> None:
    """Retain canonical snapshot IDs for the other integer-keyed collections."""
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("PRAGMA user_version").fetchone()[0] >= 14:
            return
        for table in ("income", "transactions", "bill_occurrences"):
            columns = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
            if "snapshot_id" not in columns:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN snapshot_id TEXT")
        conn.execute("PRAGMA user_version = 14")


def _migrate_v12_to_v13(conn: sqlite3.Connection) -> None:
    """Keep debt identities and add an optional one-to-one payment relationship."""
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("PRAGMA user_version").fetchone()[0] >= 13:
            return
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(liabilities)")}
        if "linked_payment_id" not in columns:
            conn.execute(
                "ALTER TABLE liabilities ADD COLUMN linked_payment_id INTEGER "
                "REFERENCES payments(id) ON DELETE SET NULL"
            )
        if "is_active" not in columns:
            conn.execute(
                "ALTER TABLE liabilities ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 "
                "CHECK(is_active IN (0, 1))"
            )
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_liabilities_linked_payment "
            "ON liabilities(linked_payment_id)"
        )
        payment_columns = {row["name"] for row in conn.execute("PRAGMA table_info(payments)")}
        if "snapshot_id" not in payment_columns:
            conn.execute("ALTER TABLE payments ADD COLUMN snapshot_id TEXT")
        conn.execute("PRAGMA user_version = 13")


def _migrate_v11_to_v12(conn: sqlite3.Connection):
    """Version 12: persist cross-platform liability records in snapshots."""
    print("[Migration] Upgrading database to Version 12 (Liability persistence)...")
    with conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS liabilities (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                balance_cents INTEGER NOT NULL,
                apr_basis_points INTEGER NOT NULL,
                min_payment_cents INTEGER NOT NULL,
                kind TEXT NOT NULL DEFAULT 'installment' CHECK(kind IN ('installment', 'revolving')),
                min_payment_percent_bps INTEGER NOT NULL DEFAULT 0,
                min_payment_floor_cents INTEGER NOT NULL DEFAULT 0,
                due_day_of_month INTEGER
            )
        """)
        conn.execute("PRAGMA user_version = 12")
    print("[Migration] Success: Version 12 Upgrade Complete.")


def _migrate_v4_to_v5(conn: sqlite3.Connection):
    """
    Sets version to 5. (Schema is already permissive for multiple rows).
    """
    print("[Migration] Upgrading database to Version 5 (Multiple Income Sources)...")
    with conn:
        conn.execute("PRAGMA user_version = 5")
    print("[Migration] Success: Version 5 Upgrade Complete.")

def _migrate_v5_to_v6(conn: sqlite3.Connection):
    """
    Adds 'type' column to 'transactions' table.
    Ensures amount is compatible (INTEGER).
    """
    print("[Migration] Upgrading database to Version 6 (Transaction Types & Column Fixes)...")
    with conn:
        # Check if column already exists (safety)
        cursor = conn.execute("PRAGMA table_info(transactions)")
        columns = [row[1] for row in cursor.fetchall()]
        
        if 'type' not in columns:
            conn.execute("ALTER TABLE transactions ADD COLUMN type TEXT CHECK(type IN ('Income', 'Expense', 'Adjustment')) NOT NULL DEFAULT 'Expense'")
        
        conn.execute("PRAGMA user_version = 6")
    print("[Migration] Success: Version 6 Upgrade Complete.")

def _migrate_v6_to_v7(conn: sqlite3.Connection):
    """
    Sanitizes values to true integers.
    """
    print("[Migration] Upgrading database to Version 7 (Integer Sanitization)...")
    with conn:
        for table, col in [('income', 'amount'), ('payments', 'amount'), ('transactions', 'amount')]:
            rows = conn.execute(f"SELECT id, {col} FROM {table}").fetchall()
            for r in rows:
                conn.execute(f"UPDATE {table} SET {col} = ? WHERE id = ?", (_to_int_safe(r[col]), r['id']))
                
        rows = conn.execute("SELECT key, value FROM settings WHERE key = 'current_balance'").fetchall()
        for r in rows:
            if r['value']:
                conn.execute("UPDATE settings SET value = ? WHERE key = ?", (_to_int_safe(r['value']), r['key']))
                
        conn.execute("PRAGMA user_version = 7")
    print("[Migration] Success: Version 7 Upgrade Complete.")

def _migrate_v7_to_v8(conn: sqlite3.Connection):
    """
    Version 8: Add expected_amount to income table for projections.
    """
    print("[Migration] Upgrading database to Version 8 (Income Projections)...")
    try:
        conn.execute("ALTER TABLE income ADD COLUMN expected_amount INTEGER")
        conn.execute("PRAGMA user_version = 8")
        print("[Migration] Success: Version 8 Upgrade Complete.")
    except sqlite3.OperationalError:
        # Column might exist if migration was partially applied
        conn.execute("PRAGMA user_version = 8")

def _migrate_v8_to_v9(conn: sqlite3.Connection):
    """
    Version 9: Database-level uniqueness for occurrences.
    Safely deduplicates by prioritizing paid=1 records over unpaid records.
    """
    print("[Migration] Upgrading database to Version 9 (Occurrence Integrity)...")
    with conn:
        conn.execute("""
            DELETE FROM bill_occurrences 
            WHERE id NOT IN (
                SELECT id FROM (
                    SELECT id, 
                           ROW_NUMBER() OVER (
                               PARTITION BY payment_id, due_date 
                               ORDER BY paid DESC, id ASC
                           ) as rn
                    FROM bill_occurrences
                ) WHERE rn = 1
            )
        """)
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_occurrences_unique ON bill_occurrences(payment_id, due_date)")
        
        conn.execute("PRAGMA user_version = 9")
    print("[Migration] Success: Version 9 Upgrade Complete.")

def _migrate_v9_to_v10(conn: sqlite3.Connection):
    """
    Version 10: Enforce relational integrity on bill_occurrences.
    - payment_id now cascades on delete
    - transaction_id is nulled if its transaction disappears
    - orphaned legacy rows are cleaned before copy
    """
    print("[Migration] Upgrading database to Version 10 (Foreign Key Integrity)...")
    with conn:
        conn.execute("DELETE FROM bill_occurrences WHERE payment_id NOT IN (SELECT id FROM payments)")
        conn.execute("""
            UPDATE bill_occurrences
            SET transaction_id = NULL
            WHERE transaction_id IS NOT NULL
              AND transaction_id NOT IN (SELECT id FROM transactions)
        """)

        conn.execute("ALTER TABLE bill_occurrences RENAME TO bill_occurrences_legacy")
        conn.execute("""
            CREATE TABLE bill_occurrences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                payment_id INTEGER NOT NULL,
                due_date TEXT NOT NULL,
                paid INTEGER DEFAULT 0,
                transaction_id INTEGER,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
                FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
            )
        """)
        conn.execute("""
            INSERT INTO bill_occurrences (id, payment_id, due_date, paid, transaction_id, created_at)
            SELECT id, payment_id, due_date, paid, transaction_id, created_at
            FROM bill_occurrences_legacy
        """)
        conn.execute("DROP TABLE bill_occurrences_legacy")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_occurrences_unique ON bill_occurrences(payment_id, due_date)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_occurrences_paid ON bill_occurrences(paid)")
        conn.execute("PRAGMA user_version = 10")
    print("[Migration] Success: Version 10 Upgrade Complete.")

def _migrate_v10_to_v11(conn: sqlite3.Connection):
    """
    Version 11: moved-bill identity and one-to-one payment linkage.

    - ``original_due_date`` keeps a bill's scheduled slot when the user moves it,
      matching the Android model, so the original occurrence is not regenerated.
    - ``is_user_modified`` distinguishes a deliberate move from a generated row.
    - Non-null ``transaction_id`` values become unique (one payment per transaction).
      Pre-existing duplicate links are detached (paid status and due date preserved)
      rather than deleting the occurrences, and the count is recorded for visibility.
    """
    print("[Migration] Upgrading database to Version 11 (Occurrence Identity & Payment Linkage)...")
    with conn:
        columns = [row[1] for row in conn.execute("PRAGMA table_info(bill_occurrences)")]
        if "original_due_date" not in columns:
            conn.execute("ALTER TABLE bill_occurrences ADD COLUMN original_due_date TEXT")
        if "is_user_modified" not in columns:
            conn.execute("ALTER TABLE bill_occurrences ADD COLUMN is_user_modified INTEGER NOT NULL DEFAULT 0")
        conn.execute(
            "UPDATE bill_occurrences SET original_due_date = due_date "
            "WHERE original_due_date IS NULL"
        )

        duplicates = conn.execute(
            "SELECT transaction_id FROM bill_occurrences "
            "WHERE transaction_id IS NOT NULL "
            "GROUP BY transaction_id HAVING COUNT(*) > 1"
        ).fetchall()
        detached = 0
        for dup in duplicates:
            rows = conn.execute(
                "SELECT id FROM bill_occurrences WHERE transaction_id = ? ORDER BY id ASC",
                (dup["transaction_id"],),
            ).fetchall()
            for row in rows[1:]:
                conn.execute(
                    "UPDATE bill_occurrences SET transaction_id = NULL WHERE id = ?",
                    (row["id"],),
                )
                detached += 1
        if detached:
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                ("migration_11_detached_duplicate_links", detached),
            )
            print(f"[Migration] Detached {detached} duplicate transaction link(s); records preserved.")

        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_occurrences_transaction_unique "
            "ON bill_occurrences(transaction_id) WHERE transaction_id IS NOT NULL"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_occurrences_original "
            "ON bill_occurrences(payment_id, original_due_date)"
        )
        conn.execute("PRAGMA user_version = 11")
    print("[Migration] Success: Version 11 Upgrade Complete.")

def _migrate_v3_to_v4(conn: sqlite3.Connection):
    """
    Creates bill_occurrences table and indexes.
    """
    print("[Migration] Upgrading database to Version 4 (Bill Occurrences Support)...")
    with conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS bill_occurrences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                payment_id INTEGER NOT NULL,
                due_date TEXT NOT NULL,
                paid INTEGER DEFAULT 0,
                transaction_id INTEGER,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (payment_id) REFERENCES payments(id),
                FOREIGN KEY (transaction_id) REFERENCES transactions(id)
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_occurrences_payment_due ON bill_occurrences(payment_id, due_date)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_occurrences_paid ON bill_occurrences(paid)")
        conn.execute("PRAGMA user_version = 4")
    print("[Migration] Success: Version 4 Upgrade Complete.")

def _migrate_v1_to_v2(conn: sqlite3.Connection):
    """
    Migrates database from float-based (v1) to integer-cents (v2).
    """
    print("[Migration] Upgrading database to Version 2 (Integer Cents)...")
    with conn:
        # 1. Migrate Settings
        row = conn.execute("SELECT value FROM settings WHERE key = 'current_balance'").fetchone()
        if row and '.' in str(row['value']):
            balance_cents = budget_engine.parse_money_input(str(row['value']))
            conn.execute("UPDATE settings SET value = ? WHERE key = 'current_balance'", (str(balance_cents),))
        
        # 2. Migrate Income
        rows = conn.execute("SELECT id, amount FROM income").fetchall()
        for r in rows:
            if isinstance(r['amount'], float) or (isinstance(r['amount'], str) and '.' in str(r['amount'])):
                conn.execute("UPDATE income SET amount = ? WHERE id = ?", (budget_engine.parse_money_input(str(r['amount'])), r['id']))
                
        # 3. Migrate Payments
        rows = conn.execute("SELECT id, amount FROM payments").fetchall()
        for r in rows:
            if isinstance(r['amount'], float) or (isinstance(r['amount'], str) and '.' in str(r['amount'])):
                conn.execute("UPDATE payments SET amount = ? WHERE id = ?", (budget_engine.parse_money_input(str(r['amount'])), r['id']))
                
        # 4. Migrate Transactions
        rows = conn.execute("SELECT id, amount FROM transactions").fetchall()
        for r in rows:
            if isinstance(r['amount'], float) or (isinstance(r['amount'], str) and '.' in str(r['amount'])):
                conn.execute("UPDATE transactions SET amount = ? WHERE id = ?", (budget_engine.parse_money_input(str(r['amount'])), r['id']))
        
        # Set version to 2
        conn.execute("PRAGMA user_version = 2")
    print("[Migration] Success: Version 2 Upgrade Complete.")

def _migrate_v2_to_v3(conn: sqlite3.Connection):
    """
    Migrates settings.current_balance from TEXT to native INTEGER and sets version to 3.
    """
    print("[Migration] Upgrading database to Version 3 (Native Integer Balance)...")
    with conn:
        row = conn.execute("SELECT value FROM settings WHERE key = 'current_balance'").fetchone()
        if row:
            balance_int = int(row['value'])
            conn.execute("UPDATE settings SET value = ? WHERE key = 'current_balance'", (balance_int,))
        
        conn.execute("PRAGMA user_version = 3")
    print("[Migration] Success: Version 3 Upgrade Complete.")

def get_ledger_balance() -> int:
    """Calculates the definitive account balance by summing all transactions."""
    with get_db_connection() as conn:
        res = conn.execute("SELECT SUM(amount) FROM transactions").fetchone()
        return _to_int_strict(res[0])
    return 0  # Unreachable at runtime; satisfies type checker

def _posted_cash(conn: sqlite3.Connection, as_of_date: str) -> int:
    """Dated cash basis shared by the read and write reconciliation paths."""
    row = conn.execute(
        "SELECT SUM(amount) FROM transactions WHERE date <= ?", (as_of_date,)
    ).fetchone()
    return _to_int_strict(row[0])


def get_ledger_balance_through(as_of_date: str) -> int:
    """Posted cash: sum of transactions dated on or before ``as_of_date``.

    ``get_ledger_balance`` remains the all-dated sum used for the cached-balance
    invariant. This is the figure an actual bank balance can be compared with while
    future-dated rows (scheduled income or bill payments) are still pending.
    """
    as_of_date = budget_engine.normalize_date(as_of_date)
    with get_db_connection() as conn:
        return _posted_cash(conn, as_of_date)


def _format_signed_cents(cents: int) -> str:
    """Signed currency text for adjustment descriptions (parity with ui.format_currency)."""
    sign = "+" if cents > 0 else "-" if cents < 0 else ""
    dollars, remainder = divmod(abs(cents), 100)
    return f"{sign}${dollars:,}.{remainder:02d}"


def reconcile_cash_balance(
    actual_cents: int, as_of_date: str, reason: str, category: str = "Adjustment"
) -> int:
    """Atomically align posted cash with an actual bank balance; return the delta.

    The adjustment row is dated ``as_of_date``, so future-dated rows are untouched.
    The cached balance is refreshed from the all-dated ledger sum in the same write
    transaction, preserving ``get_ledger_balance() == get_stored_balance()``. A zero
    delta writes nothing.
    """
    as_of_date = budget_engine.normalize_date(as_of_date)
    with get_db_connection() as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")  # lock before reading the basis
            posted = _posted_cash(conn, as_of_date)
            delta = actual_cents - posted
            if delta != 0:
                conn.execute(
                    "INSERT INTO transactions (amount, category, type, date, description) "
                    "VALUES (?, ?, 'Adjustment', ?, ?)",
                    (
                        delta,
                        category,
                        as_of_date,
                        f"{reason} ({_format_signed_cents(delta)})",
                    ),
                )
                ledger_sum = _to_int_strict(
                    conn.execute("SELECT SUM(amount) FROM transactions").fetchone()[0]
                )
                conn.execute(
                    "UPDATE settings SET value = ? WHERE key = 'current_balance'",
                    (ledger_sum,),
                )
    return delta


def get_stored_balance() -> int:
    """Retrieves the cached balance from settings."""
    with get_db_connection() as conn:
        res = conn.execute("SELECT value FROM settings WHERE key = 'current_balance'").fetchone()
        return _to_int_strict(res['value']) if res else 0
    return 0  # Unreachable at runtime; satisfies type checker

def validate_balance_consistency() -> Tuple[bool, int, int]:
    """Checks if ledger sum matches stored balance. Returns (is_consistent, ledger, stored)."""
    with get_db_connection() as conn:
        # Explicitly begin a transaction to guarantee read snapshot isolation
        conn.execute("BEGIN DEFERRED")
        ledger, stored = read_balance_consistency(conn)
        return (ledger == stored, ledger, stored)


def read_balance_consistency(conn: sqlite3.Connection) -> Tuple[int, int]:
    """Read ledger and cached balances from the caller's SQLite snapshot."""
    res_ledger = conn.execute("SELECT SUM(amount) FROM transactions").fetchone()
    res_stored = conn.execute("SELECT value FROM settings WHERE key = 'current_balance'").fetchone()
    ledger = _to_int_strict(res_ledger[0]) if res_ledger and res_ledger[0] is not None else 0
    stored = _to_int_strict(res_stored["value"]) if res_stored else 0
    return ledger, stored


def sync_stored_balance():
    """Updates the cached balance to match the ledger sum."""
    ledger = get_ledger_balance()
    with get_db_connection() as conn:
        with conn:
            conn.execute("UPDATE settings SET value = ? WHERE key = 'current_balance'", (ledger,))

def add_income_source(name: str, amount_cents: int, frequency: str, last_payday: str):
    """Adds a new income source."""
    domain_rules.validate_amount_positivity(amount_cents, "Income amount")
    next_payday = budget_engine.get_next_payday(last_payday, frequency)
    with get_db_connection() as conn:
        with conn:
            conn.execute('''
                INSERT INTO income (name, amount, frequency, last_payday, next_payday, expected_amount)
                VALUES (?, ?, ?, ?, ?, NULL)
            ''', (name, amount_cents, frequency, last_payday, next_payday))

def update_income_source(income_id: int, name: str, amount_cents: int, frequency: str, last_payday: str, next_payday: str, expected_amount: Optional[int] = None):
    """Updates an existing income source."""
    domain_rules.validate_amount_positivity(amount_cents, "Income amount")
    if expected_amount is not None:
        domain_rules.validate_amount_positivity(expected_amount, "Expected amount")
    with get_db_connection() as conn:
        with conn:
            conn.execute('''
                UPDATE income 
                SET name = ?, amount = ?, frequency = ?, last_payday = ?, next_payday = ?, expected_amount = ?
                WHERE id = ?
            ''', (name, amount_cents, frequency, last_payday, next_payday, expected_amount, income_id))

def delete_income_source(source_id: int):
    """Removes an income source."""
    with get_db_connection() as conn:
        with conn:
            conn.execute('DELETE FROM income WHERE id = ?', (source_id,))

def update_income_dates(source_id: int, last_payday: str, next_payday: str):
    with get_db_connection() as conn:
        with conn:
            conn.execute('UPDATE income SET last_payday = ?, next_payday = ? WHERE id = ?', (last_payday, next_payday, source_id))

def get_all_income() -> List[IncomeSource]:
    with get_db_connection() as conn:
        rows = conn.execute('SELECT * FROM income ORDER BY id ASC').fetchall()
        return [IncomeSource(
            id=r['id'],
            name=r['name'],
            amount=_to_int_strict(r['amount']),
            frequency=r['frequency'],
            last_payday=r['last_payday'],
            next_payday=r['next_payday'],
            expected_amount=_to_int_strict(r['expected_amount']) if 'expected_amount' in r.keys() and r['expected_amount'] is not None else None
        ) for r in rows]
    return []

_EXTENDED_PAYMENT_RECURRENCES = {
    "Semi-monthly", "Bi-monthly", "Quarterly", "Semiannual", "Annual", "Custom",
}


def validate_payment_schedule(
    recurrence: str, due_day: Optional[int], due_date: Optional[str], interval_days: Optional[int],
) -> None:
    allowed = {"Monthly", "One-time", "Weekly", "Bi-weekly"} | _EXTENDED_PAYMENT_RECURRENCES
    if recurrence not in allowed:
        raise ValueError(f"Unsupported payment recurrence: {recurrence!r}")
    if recurrence == "Monthly":
        if (
            not isinstance(due_day, int) or isinstance(due_day, bool)
            or not 1 <= due_day <= 31
        ):
            raise ValueError("Monthly bills require a due day from 1 to 31.")
    elif recurrence == "Custom":
        if due_date is None:
            raise ValueError("Custom bills require a due date.")
        if isinstance(interval_days, bool) or not isinstance(interval_days, int) or not 1 <= interval_days <= 730:
            raise ValueError("Custom bills require an interval from 1 to 730 days.")
    elif recurrence in _EXTENDED_PAYMENT_RECURRENCES:
        if due_date is None:
            raise ValueError(f"{recurrence} bills require a due date.")
        if interval_days is not None:
            raise ValueError("interval_days is only valid for Custom bills.")
        if due_day is not None and (
            not isinstance(due_day, int) or isinstance(due_day, bool)
            or not 1 <= due_day <= 31
        ):
            raise ValueError("The recurrence anchor day must be from 1 to 31.")
    else:
        if due_date is None:
            raise ValueError(f"{recurrence} bills require a due date.")
        if interval_days is not None:
            raise ValueError("interval_days is only valid for Custom bills.")


def add_payment(
    name: str, amount_cents: int, recurrence: str, due_info: Any, is_auto: bool = True,
    *, due_day: Optional[int] = None, interval_days: Optional[int] = None,
):
    domain_rules.validate_amount_positivity(amount_cents, "Payment amount")
    if recurrence == "Monthly":
        actual_due_day, due_date = due_info, None
    else:
        actual_due_day, due_date = due_day, due_info
    validate_payment_schedule(recurrence, actual_due_day, due_date, interval_days)
    with get_db_connection() as conn:
        with conn:
            conn.execute(
                "INSERT INTO payments (name, amount, recurrence, due_day, due_date, is_auto_withdraw, interval_days) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (name, amount_cents, recurrence, actual_due_day, due_date, int(is_auto), interval_days),
            )

def is_supported_linked_payment_schedule(
    recurrence: str, due_day: Optional[int], due_date: Optional[str],
) -> bool:
    """A liability link needs a dated monthly or one-time payment."""
    return (recurrence == "Monthly" and due_day is not None) or (
        recurrence == "One-time" and due_date is not None
    )


def update_payment(
    payment_id: int, name: str, amount_cents: int, recurrence: str, due_info: Any,
    *, due_day: Optional[int] = None, interval_days: Optional[int] = None,
):
    domain_rules.validate_amount_positivity(amount_cents, "Payment amount")
    due_day, due_date = (due_info, None) if recurrence == "Monthly" else (due_day, due_info)
    with get_db_connection() as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            if not is_supported_linked_payment_schedule(recurrence, due_day, due_date):
                linked = conn.execute(
                    "SELECT 1 FROM liabilities WHERE linked_payment_id = ? LIMIT 1", (payment_id,),
                ).fetchone()
                if linked:
                    raise ValueError("A bill linked to a debt must remain a dated monthly or one-time payment.")
            validate_payment_schedule(recurrence, due_day, due_date, interval_days)
            old_template = conn.execute(
                "SELECT amount FROM payments WHERE id = ?", (payment_id,),
            ).fetchone()
            # Only price edits need occurrence overrides. A rename or schedule
            # metadata edit must not emit a new snapshot semantic by itself.
            if old_template is not None and old_template["amount"] != amount_cents:
                conn.execute(
                    "UPDATE bill_occurrences SET amount_cents_override = ? "
                    "WHERE payment_id = ? AND amount_cents_override IS NULL",
                    (old_template["amount"], payment_id),
                )
            conn.execute(
                """
                UPDATE payments
                SET name = :name, amount = :amount, recurrence = :recurrence, due_day = :due_day,
                    due_date = CASE
                        WHEN recurrence = 'Monthly' AND :recurrence = 'Monthly' AND due_day = :due_day
                        THEN due_date
                        ELSE :due_date
                    END,
                    interval_days = :interval_days
                WHERE id = :payment_id
                """,
                {
                    "name": name, "amount": amount_cents, "recurrence": recurrence,
                    "due_day": due_day, "due_date": due_date, "payment_id": payment_id,
                    "interval_days": interval_days,
                },
            )

def delete_payment(payment_id: int):
    with get_db_connection() as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            paid = conn.execute(
                "SELECT 1 FROM bill_occurrences WHERE payment_id = ? AND paid = 1 LIMIT 1",
                (payment_id,),
            ).fetchone()
            if paid:
                raise ValueError("This bill has payment history. Removing it would erase its payment links.")
            conn.execute('DELETE FROM payments WHERE id = ?', (payment_id,))

def get_all_payments() -> List[Payment]:
    with get_db_connection() as conn:
        rows = conn.execute('SELECT * FROM payments ORDER BY name ASC').fetchall()
        return [Payment(
            id=r['id'],
            name=r['name'],
            amount=_to_int_strict(r['amount']),
            recurrence=r['recurrence'],
            due_day=r['due_day'],
            due_date=r['due_date'],
            is_auto_withdraw=bool(r['is_auto_withdraw']),
            interval_days=r['interval_days'] if 'interval_days' in r.keys() else None,
        ) for r in rows]
    return []

def add_transaction(amount_cents: int, category: str, description: str, t_type: str = 'Expense', date_str: Optional[str] = None) -> int:
    """
    Core ledger action. Enforces sign rules and updates balance.
    Income: must be > 0
    Expense: must be < 0
    Adjustment: any sign
    Returns the new transaction's row ID.
    """
    if date_str is None:
        date_str = datetime.now().strftime('%Y-%m-%d')

    with get_db_connection() as conn:
        with conn:
            return _insert_transaction(conn, amount_cents, category, description, t_type, date_str)


def _insert_transaction(
    conn: sqlite3.Connection, amount_cents: int, category: str, description: str,
    t_type: str, date_str: str,
) -> int:
    domain_rules.validate_transaction_sign(amount_cents, t_type)
    cursor = conn.execute(
        "INSERT INTO transactions (amount, category, type, date, description) "
        "VALUES (?, ?, ?, ?, ?)",
        (amount_cents, category, t_type, date_str, description),
    )
    conn.execute(
        "UPDATE settings SET value = value + ? WHERE key = 'current_balance'",
        (amount_cents,),
    )
    if cursor.lastrowid is None:
        raise RuntimeError("Failed to persist transaction row.")
    return cursor.lastrowid

def get_ledger_stats() -> Dict[str, Any]:
    """Bounded aggregate over the ledger: counts and the newest transaction date.

    This exists so callers that only need counts/freshness never materialize the full
    transaction history. It is an aggregate query, not a financial calculation.
    """
    with get_db_connection() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS transaction_count, MAX(date) AS newest_date FROM transactions"
        ).fetchone()
        income_count = conn.execute("SELECT COUNT(*) AS n FROM income").fetchone()["n"]
        payment_count = conn.execute("SELECT COUNT(*) AS n FROM payments").fetchone()["n"]
        liability_count = conn.execute("SELECT COUNT(*) AS n FROM liabilities").fetchone()["n"]
    return {
        "transaction_count": int(row["transaction_count"]),
        "newest_date": row["newest_date"],
        "income_source_count": int(income_count),
        "payment_count": int(payment_count),
        "liability_count": int(liability_count),
    }


def read_ledger_metadata() -> Dict[str, Any]:
    """Balances, reconciliation and bounded counts from one read transaction.

    Used by ``financial_snapshot`` so metadata cannot mix revisions. Unlike
    ``read_ledger_view`` this does not materialize income/payment/bill rows.
    """
    with get_db_connection() as conn:
        conn.execute("BEGIN DEFERRED")
        ledger_sum = conn.execute("SELECT SUM(amount) FROM transactions").fetchone()[0]
        stored_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'current_balance'"
        ).fetchone()
        bank_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'bank_balance_cents'"
        ).fetchone()
        stats_row = conn.execute(
            "SELECT COUNT(*) AS transaction_count, MAX(date) AS newest_date FROM transactions"
        ).fetchone()
        income_count = conn.execute("SELECT COUNT(*) AS n FROM income").fetchone()["n"]
        payment_count = conn.execute("SELECT COUNT(*) AS n FROM payments").fetchone()["n"]
        conn.execute("COMMIT")
    return {
        "ledger_balance_cents": _to_int_strict(ledger_sum),
        "stored_balance_cents": _to_int_strict(stored_row["value"]) if stored_row else 0,
        "bank_balance_cents": (
            _to_int_strict(bank_row["value"])
            if bank_row is not None and bank_row["value"] is not None
            else None
        ),
        "counts": {
            "transaction_count": int(stats_row["transaction_count"]),
            "newest_date": stats_row["newest_date"],
            "income_source_count": int(income_count),
            "payment_count": int(payment_count),
        },
    }


def read_ledger_view(start_date: str, end_date: str) -> Dict[str, Any]:
    """Read every input a decision needs from one SQLite read transaction.

    ``start_date`` is the scenario's explicit ``as_of``. The starting balance is the
    sum of transactions dated on or before it; later transactions are returned as
    ``future_transactions`` so a forecast shows them when they occur instead of
    counting them as already-posted cash. ``occurrences`` includes moved rows whose
    scheduled slot or moved due date falls in the window, plus overdue unpaid
    obligations. ``overdue`` also reports the original due dates for diagnostics.
    """
    with get_db_connection() as conn:
        conn.execute("BEGIN DEFERRED")
        income_rows = conn.execute("SELECT * FROM income ORDER BY id ASC").fetchall()
        payment_rows = conn.execute("SELECT * FROM payments ORDER BY name ASC").fetchall()
        occurrence_rows = conn.execute(
            "SELECT o.id, o.payment_id, o.due_date, o.paid, o.transaction_id, "
            "o.original_due_date, o.is_user_modified, o.amount_cents_override, "
            "t.amount AS transaction_amount "
            "FROM bill_occurrences o LEFT JOIN transactions t ON t.id = o.transaction_id "
            "WHERE (o.due_date >= ? AND o.due_date <= ?) "
            "   OR (COALESCE(o.original_due_date, o.due_date) >= ? "
            "       AND COALESCE(o.original_due_date, o.due_date) <= ?) "
            "   OR (o.paid = 0 AND o.due_date < ?) "
            "ORDER BY o.due_date ASC, o.id ASC",
            (start_date, end_date, start_date[:8] + "01", end_date, start_date),
        ).fetchall()
        future_rows = conn.execute(
            "SELECT id, amount, category, type, date, description "
            "FROM transactions WHERE date > ? AND date < ? "
            "ORDER BY date ASC, id ASC",
            (start_date, end_date),
        ).fetchall()
        ledger_sum = conn.execute("SELECT SUM(amount) FROM transactions").fetchone()[0]
        starting_sum = conn.execute(
            "SELECT SUM(amount) FROM transactions WHERE date <= ?", (start_date,)
        ).fetchone()[0]
        stored_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'current_balance'"
        ).fetchone()
        bank_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'bank_balance_cents'"
        ).fetchone()
        stats_row = conn.execute(
            "SELECT COUNT(*) AS transaction_count, MAX(date) AS newest_date FROM transactions"
        ).fetchone()
        income_count = conn.execute("SELECT COUNT(*) AS n FROM income").fetchone()["n"]
        payment_count = conn.execute("SELECT COUNT(*) AS n FROM payments").fetchone()["n"]
        overdue_row = conn.execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(o.amount_cents_override, p.amount)), 0) AS total, "
            "MIN(o.due_date) AS earliest "
            "FROM bill_occurrences o JOIN payments p ON o.payment_id = p.id "
            "WHERE o.paid = 0 AND o.due_date < ?",
            (start_date,),
        ).fetchone()
        liability_rows = conn.execute(
            "SELECT id, name, balance_cents, apr_basis_points, min_payment_cents, "
            "kind, min_payment_percent_bps, min_payment_floor_cents, due_day_of_month, "
            "linked_payment_id, is_active FROM liabilities ORDER BY id"
        ).fetchall()
        conn.execute("COMMIT")

    incomes = [
        IncomeSource(
            id=r["id"],
            name=r["name"],
            amount=_to_int_strict(r["amount"]),
            frequency=r["frequency"],
            last_payday=r["last_payday"],
            next_payday=r["next_payday"],
            expected_amount=(
                _to_int_strict(r["expected_amount"])
                if "expected_amount" in r.keys() and r["expected_amount"] is not None
                else None
            ),
        )
        for r in income_rows
    ]
    payments = [
        Payment(
            id=r["id"],
            name=r["name"],
            amount=_to_int_strict(r["amount"]),
            recurrence=r["recurrence"],
            due_day=r["due_day"],
            due_date=r["due_date"],
            is_auto_withdraw=bool(r["is_auto_withdraw"]),
            interval_days=r["interval_days"] if "interval_days" in r.keys() else None,
        )
        for r in payment_rows
    ]
    occurrences = [
        {
            "id": r["id"],
            "payment_id": r["payment_id"],
            "due_date": r["due_date"],
            "paid": bool(r["paid"]),
            "transaction_id": r["transaction_id"],
            "transaction_amount": r["transaction_amount"],
            "amount_cents": r["amount_cents_override"],
            "original_due_date": r["original_due_date"] or r["due_date"],
            "is_user_modified": bool(r["is_user_modified"]),
        }
        for r in occurrence_rows
    ]
    future_transactions = [
        {
            "id": r["id"],
            "amount_cents": _to_int_strict(r["amount"]),
            "category": r["category"],
            "type": r["type"],
            "date": r["date"],
            "description": r["description"],
        }
        for r in future_rows
    ]
    ledger_balance = _to_int_strict(ledger_sum)
    stored_balance = _to_int_strict(stored_row["value"]) if stored_row else 0
    liabilities: List[Dict[str, Any]] = []
    for row in liability_rows:
        item: Dict[str, Any] = {
            "id": row["id"],
            "name": row["name"],
            "balance_cents": _to_int_strict(row["balance_cents"]),
            "apr_basis_points": _to_int_strict(row["apr_basis_points"]),
            "min_payment_cents": _to_int_strict(row["min_payment_cents"]),
            "kind": row["kind"] or "installment",
        }
        percent_bps = _to_int_strict(row["min_payment_percent_bps"])
        floor_cents = _to_int_strict(row["min_payment_floor_cents"])
        if percent_bps:
            item["min_payment_percent_bps"] = percent_bps
        if floor_cents:
            item["min_payment_floor_cents"] = floor_cents
        if row["due_day_of_month"] is not None:
            item["due_day_of_month"] = int(row["due_day_of_month"])
        if row["linked_payment_id"] is not None:
            item["linked_payment_id"] = row["linked_payment_id"]
        if not row["is_active"]:
            item["is_active"] = False
        liabilities.append(item)
    return {
        "incomes": incomes,
        "payments": payments,
        "occurrences": occurrences,
        "future_transactions": future_transactions,
        "liabilities": liabilities,
        "ledger_balance_cents": ledger_balance,
        "starting_balance_cents": _to_int_strict(starting_sum),
        "stored_balance_cents": stored_balance,
        "bank_balance_cents": (
            _to_int_strict(bank_row["value"])
            if bank_row is not None and bank_row["value"] is not None
            else None
        ),
        "overdue": {
            "count": int(overdue_row["n"]),
            "total_cents": _to_int_strict(overdue_row["total"]),
            "earliest_date": overdue_row["earliest"],
        },
        "counts": {
            "transaction_count": int(stats_row["transaction_count"]),
            "newest_date": stats_row["newest_date"],
            "income_source_count": int(income_count),
            "payment_count": int(payment_count),
        },
    }


def get_transaction_history(limit: int = 20) -> List[Transaction]:
    with get_db_connection() as conn:
        rows = conn.execute('SELECT * FROM transactions ORDER BY date DESC, id DESC LIMIT ?', (limit,)).fetchall()
        return [Transaction(
            id=r['id'],
            amount=_to_int_strict(r['amount']),
            category=r['category'],
            type=r['type'],
            date=r['date'],
            description=r['description']
        ) for r in rows]
    return []

def get_spend_by_category(days: Optional[int] = None) -> List[Dict[str, Any]]:
    """Sums ONLY Expense transactions by category (excludes Adjustments). Returns raw dicts for reporting."""
    query = "SELECT category, SUM(amount) as total FROM transactions WHERE type = 'Expense' "
    params = []
    if days:
        since = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d')
        query += "AND date >= ? "
        params.append(since)
    query += "GROUP BY category ORDER BY total ASC"
    
    with get_db_connection() as conn:
        rows = conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]
    return []

def get_adjustment_history(limit: int = 10) -> List[Transaction]:
    """Retrieves recent reconciliation adjustments."""
    with get_db_connection() as conn:
        rows = conn.execute("SELECT * FROM transactions WHERE type = 'Adjustment' ORDER BY date DESC, id DESC LIMIT ?", (limit,)).fetchall()
        return [Transaction(
            id=r['id'],
            amount=_to_int_strict(r['amount']),
            category=r['category'],
            type=r['type'],
            date=r['date'],
            description=r['description']
        ) for r in rows]
    return []

def get_flow_summary(days: Optional[int] = None) -> Dict[str, int]:
    """Calculates total inflows and outflows (Income vs Expense)."""
    since_clause = ""
    params = []
    if days:
        since = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d')
        since_clause = "AND date >= ?"
        params = [since]
    
    with get_db_connection() as conn:
        inflow = conn.execute(f"SELECT SUM(amount) FROM transactions WHERE type = 'Income' {since_clause}", params).fetchone()[0] or 0
        outflow = conn.execute(f"SELECT SUM(amount) FROM transactions WHERE type = 'Expense' {since_clause}", params).fetchone()[0] or 0
        return {'inflow': inflow, 'outflow': abs(outflow)}
    return {'inflow': 0, 'outflow': 0}

def get_unpaid_occurrences(start_date: str, end_date: str) -> List[BillOccurrence]:
    """Retrieves occurrences with paid=0 within a date window (including 30-day lookback for past-due)."""
    # Look back 30 days to catch unpaid past-due bills
    lookback_date = (datetime.strptime(start_date, '%Y-%m-%d') - timedelta(days=30)).strftime('%Y-%m-%d')
    with get_db_connection() as conn:
        rows = conn.execute("""
            SELECT o.*, p.name, COALESCE(o.amount_cents_override, p.amount) AS amount
            FROM bill_occurrences o
            JOIN payments p ON o.payment_id = p.id
            WHERE o.paid = 0 AND o.due_date >= ? AND o.due_date <= ?
            ORDER BY o.due_date ASC
        """, (lookback_date, end_date)).fetchall()
        return [BillOccurrence(
            id=r['id'],
            payment_id=r['payment_id'],
            due_date=r['due_date'],
            paid=bool(r['paid']),
            transaction_id=r['transaction_id'],
            name=r['name'],
            amount=_to_int_strict(r['amount']),
            original_due_date=r['original_due_date'],
            is_user_modified=bool(r['is_user_modified']),
            amount_cents_override=(
                _to_int_strict(r['amount_cents_override'])
                if r['amount_cents_override'] is not None else None
            ),
        ) for r in rows]
    return []

def ensure_occurrence_exists(payment_id: int, due_date: str):
    """Creates the scheduled slot unless any occurrence already represents it."""
    with get_db_connection() as conn:
        with conn:
            res = conn.execute(
                "SELECT id FROM bill_occurrences "
                "WHERE payment_id = ? AND (due_date = ? OR original_due_date = ?)",
                (payment_id, due_date, due_date),
            ).fetchone()
            if not res:
                conn.execute(
                    "INSERT OR IGNORE INTO bill_occurrences "
                    "(payment_id, due_date, original_due_date, is_user_modified) "
                    "VALUES (?, ?, ?, 0)",
                    (payment_id, due_date, due_date),
                )

def reschedule_occurrence(occurrence_id: int, due_date: str):
    """Move a bill occurrence while preserving its scheduled slot (Android parity)."""
    with get_db_connection() as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            occ = conn.execute(
                "SELECT due_date, original_due_date, paid FROM bill_occurrences WHERE id = ?",
                (occurrence_id,),
            ).fetchone()
            if occ is None:
                raise ValueError("Occurrence not found.")
            if occ["paid"]:
                raise ValueError("This payment is already paid.")
            original = occ["original_due_date"] or occ["due_date"]
            conn.execute(
                "UPDATE bill_occurrences SET due_date = ?, original_due_date = ?, "
                "is_user_modified = 1 WHERE id = ?",
                (due_date, original, occurrence_id),
            )

def sync_bill_occurrences(start_date: str, end_date: str, *, include_lookback: bool = True):
    """
    Synchronizes bill occurrences with the recurring schedule.

    A moved occurrence keeps its ``original_due_date``; the generated check asks
    whether that scheduled slot is already represented (by ``due_date`` *or*
    ``original_due_date``), so a move is never regenerated as a second obligation.
    """
    # Interactive bill management can look back for missed bills. Forecast refresh
    # must use the existing overdue evidence rather than create past obligations.
    lookback_date = start_date
    if include_lookback:
        lookback_date = (datetime.fromisoformat(start_date) - timedelta(days=30)).date().isoformat()
    payments = [dict(vars(p)) for p in get_all_payments()]
    schedule = budget_engine.get_upcoming_schedule(payments, lookback_date, end_date)
    
    with get_db_connection() as conn:
        with conn:
            for item in schedule:
                pid = item['payment_id']
                date = item['date']
                res = conn.execute(
                    "SELECT id FROM bill_occurrences "
                    "WHERE payment_id = ? AND (due_date = ? OR original_due_date = ?)",
                    (pid, date, date),
                ).fetchone()
                if not res:
                    conn.execute(
                        "INSERT OR IGNORE INTO bill_occurrences "
                        "(payment_id, due_date, original_due_date, is_user_modified) "
                        "VALUES (?, ?, ?, 0)",
                        (pid, date, date),
                    )

def get_obligations_total(start_date: str, end_date: str) -> int:
    """Orchestrates sync and sums up unpaid occurrences."""
    sync_bill_occurrences(start_date, end_date)
    unpaid = get_unpaid_occurrences(start_date, end_date)
    return sum(item.amount or 0 for item in unpaid)

def _settlement_occurrence(conn: sqlite3.Connection, occurrence_id: int) -> Optional[sqlite3.Row]:
    return conn.execute(
        "SELECT o.due_date, o.paid, o.transaction_id, p.name, "
        "COALESCE(o.amount_cents_override, p.amount) AS expected_amount "
        "FROM bill_occurrences o JOIN payments p ON o.payment_id = p.id WHERE o.id = ?",
        (occurrence_id,),
    ).fetchone()


def _set_occurrence_paid(conn: sqlite3.Connection, occurrence_id: int, transaction_id: int) -> None:
    conn.execute(
        "UPDATE bill_occurrences SET paid = 1, transaction_id = ? WHERE id = ?",
        (transaction_id, occurrence_id),
    )


def record_occurrence_payment(occurrence_id: int, amount_cents: int, category: str) -> int:
    """Record a new expense and settle the bill in the same write transaction."""
    with get_db_connection() as conn, conn:
        # Lock before reading so settlements and template edits cannot race.
        conn.execute("BEGIN IMMEDIATE")
        occ = _settlement_occurrence(conn, occurrence_id)
        if occ is None:
            raise ValueError("Occurrence not found.")
        if occ["paid"] or occ["transaction_id"] is not None:
            raise ValueError("Bill occurrence is already settled.")
        amount = -amount_cents
        domain_rules.validate_occurrence_link(occ, {"type": "Expense", "amount": amount})
        transaction_id = _insert_transaction(
            conn, amount, category, f"Paid {occ['name']}", "Expense", occ["due_date"],
        )
        _set_occurrence_paid(conn, occurrence_id, transaction_id)
        return transaction_id


def mark_occurrence_paid(occurrence_id: int, transaction_id: int):
    """Link an existing transaction to a bill occurrence."""
    with get_db_connection() as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        occ = _settlement_occurrence(conn, occurrence_id)
        txn = conn.execute("SELECT * FROM transactions WHERE id = ?", (transaction_id,)).fetchone()
        domain_rules.validate_occurrence_link(occ, txn)
        if occ is not None and (occ["paid"] or occ["transaction_id"] is not None):
            if occ["paid"] and occ["transaction_id"] == transaction_id:
                return
            raise ValueError("Bill occurrence is already settled.")

        existing = conn.execute(
            "SELECT 1 FROM bill_occurrences WHERE transaction_id = ? AND id != ?",
            (transaction_id, occurrence_id),
        ).fetchone()
        if existing:
            raise ValueError(f"Transaction {transaction_id} is already linked to another bill occurrence.")
        _set_occurrence_paid(conn, occurrence_id, transaction_id)


_SETTLEMENTS = """
    SELECT o.id AS occurrence_id, o.transaction_id, o.payment_id, p.name,
           o.due_date, t.amount, t.date, t.description, t.category,
           o.snapshot_id AS occurrence_ref, t.snapshot_id AS transaction_ref
    FROM bill_occurrences o
    JOIN payments p ON o.payment_id = p.id
    JOIN transactions t ON o.transaction_id = t.id
    WHERE o.paid = 1
"""


def list_settlements() -> List[Dict[str, Any]]:
    """Only linked settlements can be safely undone together with their debit."""
    with get_db_connection() as conn:
        rows = conn.execute(_SETTLEMENTS + " ORDER BY t.date DESC, t.id DESC")
        return [dict(row) for row in rows]


def undo_occurrence_payment(preview: Dict[str, Any]) -> None:
    """Undo an erroneous settlement, never an actual refund.

    Recheck the preview under a write lock. A restore can reuse numeric
    IDs and a duplicate attempt must never erase a later payment.
    """
    occurrence_id = preview["occurrence_id"]
    transaction_id = preview["transaction_id"]
    with get_db_connection() as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(_SETTLEMENTS + " AND o.id = ?", (occurrence_id,)).fetchone()
        if row is None or dict(row) != preview:
            raise ValueError("Settlement changed or already undone.")
        occ = _settlement_occurrence(conn, occurrence_id)
        txn = conn.execute("SELECT * FROM transactions WHERE id = ?", (transaction_id,)).fetchone()
        domain_rules.validate_occurrence_link(occ, txn)
        ledger, cached = read_balance_consistency(conn)
        if ledger != cached:
            raise ValueError("Reconcile the balance before undoing a payment.")
        conn.execute(
            "UPDATE bill_occurrences SET paid = 0, transaction_id = NULL WHERE id = ?",
            (occurrence_id,),
        )
        conn.execute("DELETE FROM transactions WHERE id = ?", (transaction_id,))
        conn.execute(
            "UPDATE settings SET value = ? WHERE key = 'current_balance'",
            (ledger - txn["amount"],),
        )
        if read_balance_consistency(conn) != (ledger - txn["amount"],) * 2:
            raise ValueError("Could not reconcile the payment reversal.")


def get_next_unpaid_occurrence(payment_id: int) -> Optional[BillOccurrence]:
    """Finds the next unpaid occurrence for a payment."""
    with get_db_connection() as conn:
        row = conn.execute("""
            SELECT o.*, p.name, p.amount 
            FROM bill_occurrences o
            JOIN payments p ON o.payment_id = p.id
            WHERE o.payment_id = ? AND o.paid = 0 
            ORDER BY o.due_date ASC LIMIT 1
        """, (payment_id,)).fetchone()
        if not row: return None
        return BillOccurrence(
            id=row['id'],
            payment_id=row['payment_id'],
            due_date=row['due_date'],
            paid=bool(row['paid']),
            transaction_id=row['transaction_id'],
            name=row['name'],
            amount=_to_int_strict(row['amount']),
            original_due_date=row['original_due_date'],
            is_user_modified=bool(row['is_user_modified']),
        )
    return None

def is_onboarded() -> bool:
    """Checks if the user has completed the onboarding wizard."""
    with get_db_connection() as conn:
        res = conn.execute("SELECT value FROM settings WHERE key = 'onboarded'").fetchone()
        if res:
            return bool(_to_int_strict(res['value']))
    return False

def set_onboarded(status: bool = True):
    """Marks the user as onboarded."""
    val = 1 if status else 0
    with get_db_connection() as conn:
        with conn:
            conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('onboarded', ?)", (val,))
