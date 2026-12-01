"""Portable snapshot 2.3 schedule and occurrence-amount fidelity."""

from __future__ import annotations

import json
from datetime import date

import pytest

from monte_carlo_ledger import db_manager, scenario, sync
from monte_carlo_ledger.budget_engine import get_upcoming_schedule
from monte_carlo_ledger.contract import ContractError, recurrence_dates


@pytest.fixture
def ledger(tmp_path, monkeypatch):
    monkeypatch.setattr(db_manager, "DB_PATH", str(tmp_path / "ledger.db"))
    db_manager.init_db()
    return db_manager


@pytest.mark.parametrize(
    ("recurrence", "due_date", "due_day", "interval_days", "expected"),
    [
        ("Semi-monthly", "2026-01-08", 10, None, ["2026-01-15", "2026-02-01", "2026-02-15", "2026-03-01", "2026-03-15"]),
        ("Semi-monthly", "2026-01-20", 20, None, ["2026-01-31", "2026-02-15", "2026-02-28", "2026-03-15", "2026-03-31"]),
        ("Bi-monthly", "2026-01-31", None, None, ["2026-01-31", "2026-03-31", "2026-05-31"]),
        ("Quarterly", "2028-01-31", None, None, ["2028-01-31", "2028-04-30", "2028-07-31"]),
        ("Semiannual", "2026-08-31", None, None, ["2026-08-31", "2027-02-28", "2027-08-31"]),
        ("Annual", "2028-02-29", None, None, ["2028-02-29", "2029-02-28", "2030-02-28"]),
        ("Custom", "2026-01-30", None, 30, ["2026-01-30", "2026-03-01", "2026-03-31", "2026-04-30"]),
    ],
)
def test_extended_bill_recurrences_are_anchored(
    recurrence, due_date, due_day, interval_days, expected
):
    payment = {
        "id": 7,
        "name": "Schedule",
        "amount": 1234,
        "recurrence": recurrence,
        "due_date": due_date,
        "due_day": due_day,
        "interval_days": interval_days,
    }
    rows = get_upcoming_schedule([payment], expected[0], expected[-1])
    assert [row["date"] for row in rows] == expected[:-1]


def test_custom_interval_stays_local_to_the_python_ledger_adapter():
    with pytest.raises(ContractError, match="INVALID_FREQUENCY"):
        recurrence_dates(
            {"frequency": "custom", "start_date": "2026-01-01", "interval_days": 30},
            date(2026, 3, 1),
        )


def test_v23_snapshot_preserves_custom_schedule_and_occurrence_amount(ledger):
    ledger.add_transaction(100_000, "Opening", "Opening", t_type="Adjustment", date_str="2026-01-01")
    ledger.add_payment("Custom service", 10_000, "Custom", "2026-02-01", interval_days=30)
    expense_id = ledger.add_transaction(-8_500, "Bills", "Custom service", date_str="2026-02-01")
    with ledger.get_db_connection() as conn, conn:
        conn.execute(
            "INSERT INTO bill_occurrences "
            "(payment_id, due_date, paid, transaction_id, original_due_date, amount_cents_override) "
            "VALUES (1, '2026-02-01', 1, ?, '2026-02-01', 8500)",
            (expense_id,),
        )
    exported = sync.export_ledger_snapshot()
    assert exported["version"] == "2.3"
    assert exported["payments"][0]["interval_days"] == 30
    assert exported["bill_occurrences"][0]["amount_cents"] == 8500
    invalid = json.loads(json.dumps(exported))
    invalid["transactions"][1]["amount_cents"] = -8400
    with pytest.raises(ValueError, match="does not match the bill amount"):
        sync._validate_snapshot(invalid)
    sync.restore_ledger_snapshot(json.loads(json.dumps(exported)))
    restored = sync.export_ledger_snapshot()
    assert restored["version"] == exported["version"]
    assert restored["payments"] == exported["payments"]
    assert restored["bill_occurrences"] == exported["bill_occurrences"]
    with ledger.get_db_connection() as conn:
        payment = dict(conn.execute("SELECT recurrence, due_date, interval_days FROM payments").fetchone())
        occurrence = dict(conn.execute("SELECT amount_cents_override, transaction_id FROM bill_occurrences").fetchone())
    assert payment == {"recurrence": "Custom", "due_date": "2026-02-01", "interval_days": 30}
    assert occurrence == {"amount_cents_override": 8500, "transaction_id": expense_id}


def test_template_amount_edit_keeps_saved_forecast_amount(ledger):
    ledger.add_transaction(50_000, "Opening", "Opening", t_type="Adjustment", date_str="2026-11-01")
    ledger.add_payment("Annual service", 10_000, "Annual", "2026-12-01")
    with ledger.get_db_connection() as conn, conn:
        conn.execute(
            "INSERT INTO bill_occurrences (payment_id, due_date, original_due_date) "
            "VALUES (1, '2026-12-01', '2026-12-01')"
        )
    ledger.update_payment(1, "Annual service", 15_000, "Annual", "2026-12-01")
    current = ledger.read_ledger_view("2026-11-01", "2027-01-01")
    forecast = scenario.build_scenario("2026-11-01", 61, read_only=True, ledger=current)
    bill_events = [event for event in forecast["events"] if event["type"] == "expense"]
    assert [(event["date"], event["amount_cents"]) for event in bill_events] == [
        ("2026-12-01", -10_000),
    ]
    with ledger.get_db_connection() as conn:
        assert conn.execute("SELECT amount_cents_override FROM bill_occurrences").fetchone()[0] == 10_000


def test_rename_does_not_emit_occurrence_amount_extension(ledger):
    ledger.add_payment("Utilities", 1000, "Monthly", 1)
    ledger.ensure_occurrence_exists(1, "2026-12-01")
    ledger.update_payment(1, "Water", 1000, "Monthly", 1)
    snapshot = sync.export_ledger_snapshot()
    assert snapshot["version"] == "2.1"
    assert "amount_cents" not in snapshot["bill_occurrences"][0]


def test_older_snapshot_versions_reject_v23_extensions(ledger):
    snapshot = {
        "version": "2.2",
        "current_balance_cents": 0,
        "incomes": [],
        "payments": [{
            "id": "p1", "name": "Annual", "amount_cents": 100, "due_day": None,
            "recurrence": "Annual", "due_date": "2026-01-01", "is_auto_withdraw": True,
        }],
        "transactions": [],
        "bill_occurrences": [],
    }
    with pytest.raises(ValueError, match="version 2.3"):
        sync._validate_snapshot(snapshot)


def test_v23_can_combine_extended_schedules_with_linked_debt(ledger):
    snapshot = {
        "version": "2.3",
        "current_balance_cents": 0,
        "incomes": [],
        "payments": [
            {
                "id": "p1", "name": "Monthly payment", "amount_cents": 5000,
                "due_day": 15, "recurrence": "Monthly", "due_date": None,
                "is_auto_withdraw": True,
            },
            {
                "id": "p2", "name": "Annual fee", "amount_cents": 1000,
                "due_day": None, "recurrence": "Annual", "due_date": "2027-01-15",
                "is_auto_withdraw": False,
            },
        ],
        "transactions": [],
        "bill_occurrences": [],
        "liabilities": [{
            "id": "debt-1", "name": "Loan", "balance_cents": 50_000,
            "apr_basis_points": 0, "min_payment_cents": 5000,
            "linked_payment_id": "p1", "is_active": True,
        }],
    }
    assert sync._validate_snapshot(snapshot)["payments"][1]["recurrence"] == "Annual"
    for older_version in ("2.0", "2.1"):
        legacy = {**snapshot, "version": older_version, "payments": [snapshot["payments"][0]]}
        with pytest.raises(ValueError, match="2.2 or later"):
            sync._validate_snapshot(legacy)
    version_22 = {**snapshot, "version": "2.2", "payments": [snapshot["payments"][0]]}
    assert sync._validate_snapshot(version_22)["liabilities"][0]["id"] == "debt-1"


def test_v14_migration_preserves_linked_ids_and_history(tmp_path, monkeypatch):
    path = tmp_path / "migration.db"
    monkeypatch.setattr(db_manager, "DB_PATH", str(path))
    db_manager.init_db()
    db_manager.add_transaction(20_000, "Opening", "Opening", t_type="Adjustment", date_str="2026-01-01")
    db_manager.add_payment("Monthly", 1000, "Monthly", 1)
    db_manager.ensure_occurrence_exists(1, "2026-02-01")
    with db_manager.get_db_connection() as conn, conn:
        conn.execute(
            "UPDATE payments SET snapshot_id = ? WHERE id = 1",
            (json.dumps("canonical-payment-1"),),
        )
        conn.execute(
            "INSERT INTO liabilities (id, name, balance_cents, apr_basis_points, min_payment_cents, linked_payment_id) "
            "VALUES ('debt-1', 'Loan', 5000, 0, 1000, 1)"
        )
    with db_manager.get_db_connection() as conn:
        conn.execute("PRAGMA foreign_keys = OFF")
        with conn:
            conn.execute("""
                CREATE TABLE payments_v14 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    amount INTEGER NOT NULL,
                    due_day INTEGER,
                    recurrence TEXT CHECK(recurrence IN ('Monthly', 'One-time', 'Weekly', 'Bi-weekly')) NOT NULL,
                    due_date DATE,
                    is_auto_withdraw BOOLEAN DEFAULT 1,
                    snapshot_id TEXT
                )
            """)
            conn.execute("""
                INSERT INTO payments_v14 (id, name, amount, due_day, recurrence, due_date, is_auto_withdraw, snapshot_id)
                SELECT id, name, amount, due_day, recurrence, due_date, is_auto_withdraw, snapshot_id FROM payments
            """)
            conn.execute("DROP TABLE payments")
            conn.execute("ALTER TABLE payments_v14 RENAME TO payments")
            conn.execute("CREATE INDEX idx_payments_name_preserved ON payments(name)")
            conn.execute("UPDATE sqlite_sequence SET seq = 25 WHERE name = 'payments'")
            conn.execute("ALTER TABLE bill_occurrences DROP COLUMN amount_cents_override")
            conn.execute("PRAGMA user_version = 14")
        conn.execute("PRAGMA foreign_keys = ON")
    db_manager.init_db()
    with db_manager.get_db_connection() as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 15
        payment_row = conn.execute("SELECT id, name, snapshot_id FROM payments").fetchone()
        assert tuple(payment_row) == (1, "Monthly", '"canonical-payment-1"')
        assert conn.execute("SELECT seq FROM sqlite_sequence WHERE name = 'payments'").fetchone()[0] == 25
        assert any(
            row["name"] == "idx_payments_name_preserved"
            for row in conn.execute("PRAGMA index_list(payments)")
        )
        assert conn.execute("SELECT payment_id, due_date FROM bill_occurrences").fetchone()[0] == 1
        assert conn.execute("SELECT linked_payment_id FROM liabilities").fetchone()[0] == 1
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    db_manager.add_payment("Next", 100, "Monthly", 1)
    assert db_manager.get_all_payments()[-1].id == 26


def test_settled_bill_cannot_be_deleted_or_rescheduled(ledger):
    db_manager.add_transaction(50_000, "Balance", "Opening", t_type="Adjustment", date_str="2027-01-01")
    db_manager.add_payment("Internet", 7_500, "One-time", "2027-01-15")
    bill_id = db_manager.get_all_payments()[0].id
    db_manager.ensure_occurrence_exists(bill_id, "2027-01-15")
    occurrence = db_manager.get_next_unpaid_occurrence(bill_id)
    assert occurrence is not None
    db_manager.record_occurrence_payment(occurrence.id, 7_500, "Internet")
    before = sync.export_ledger_snapshot()

    with pytest.raises(ValueError, match="payment history"):
        db_manager.delete_payment(bill_id)
    with pytest.raises(ValueError, match="already paid"):
        db_manager.reschedule_occurrence(occurrence.id, "2027-02-01")

    after = sync.export_ledger_snapshot()
    for key in ("current_balance_cents", "payments", "bill_occurrences", "transactions"):
        assert after[key] == before[key]
