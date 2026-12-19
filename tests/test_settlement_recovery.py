import sqlite3

import pytest

from monte_carlo_ledger import db_manager as db
from monte_carlo_ledger import sync, workflow_payments
from monte_carlo_ledger.scenario import build_scenario


@pytest.mark.parametrize("moved", [True, False])
def test_repeat_restore_and_undo_an_identically_named_rent(tmp_path, monkeypatch, moved):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "rent.db"))
    db.init_db()
    db.add_transaction(50_000, "Cash", "Opening", "Adjustment", "2027-02-28")
    for _ in range(2):
        db.add_payment("Rent", 10_000, "Monthly", 10)

    def refresh():
        db.sync_bill_occurrences("2027-03-01", "2027-04-30", include_lookback=False)

    def cash_events():
        doc = build_scenario("2027-03-15", 47, read_only=True)
        return [(ev["date"], ev["amount_cents"]) for ev in doc["events"]]

    refresh()
    march = db.get_next_unpaid_occurrence(1)
    if moved:
        db.reschedule_occurrence(march.id, "2027-03-14")
    db.record_occurrence_payment(march.id, 10_000, "Rent")
    for _ in range(2):
        sync.restore_ledger_snapshot(sync.export_ledger_snapshot())
        db.init_db()
        refresh()
        assert db.validate_balance_consistency() == (True, 40_000, 40_000)
        assert [tx["amount_cents"] for tx in sync.export_ledger_snapshot()["transactions"]] == [50_000, -10_000]
        assert cash_events() == [("2027-03-15", -10_000)] + [("2027-04-10", -10_000)] * 2

    row, = db.list_settlements()
    occ_id = row["occurrence_id"]
    assert row["due_date"] == ("2027-03-14" if moved else "2027-03-10")
    with db.get_db_connection() as conn, conn:
        conn.execute("""CREATE TRIGGER reject_undo BEFORE DELETE ON transactions
                        BEGIN SELECT RAISE(ABORT,'interrupted'); END""")
    with pytest.raises(sqlite3.IntegrityError, match="interrupted"):
        db.undo_occurrence_payment(row)
    assert db.list_settlements() == [row]
    assert db.validate_balance_consistency() == (True, 40_000, 40_000)
    with db.get_db_connection() as conn, conn:
        conn.execute("DROP TRIGGER reject_undo")
    answers = iter(["1", "n", "1", "y"])
    monkeypatch.setattr("builtins.input", lambda _: next(answers))
    workflow_payments._undo_payment()
    assert db.list_settlements() == [row]
    workflow_payments._undo_payment()
    with pytest.raises(ValueError, match="changed"):
        db.undo_occurrence_payment(row)
    refresh()
    assert db.validate_balance_consistency() == (True, 50_000, 50_000)
    assert cash_events() == [("2027-03-15", -10_000)] * 2 + [("2027-04-10", -10_000)] * 2
    db.record_occurrence_payment(occ_id, 10_000, "Rent")
    with pytest.raises(ValueError, match="changed"):
        db.undo_occurrence_payment(row)
    assert db.validate_balance_consistency() == (True, 40_000, 40_000)


def test_equal_amount_cannot_replace_a_settlement_and_redirect_undo(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "identity.db"))
    db.init_db()
    db.add_payment("Rent", 10_000, "Monthly", 10)
    db.ensure_occurrence_exists(1, "2027-03-10")
    occurrence = db.get_next_unpaid_occurrence(1)
    first = db.record_occurrence_payment(occurrence.id, 10_000, "Rent")
    other = db.add_transaction(-10_000, "Rent", "Paid Rent", "Expense", "2027-03-10")
    row, = db.list_settlements()
    db.mark_occurrence_paid(occurrence.id, first)
    with pytest.raises(ValueError, match="settled"):
        db.mark_occurrence_paid(occurrence.id, other)
    with pytest.raises(ValueError, match="changed"):
        db.undo_occurrence_payment(dict(row, transaction_id=other))
    with pytest.raises(ValueError, match="changed"):
        db.undo_occurrence_payment(dict(row, amount=-5000))
    db.undo_occurrence_payment(row)
    assert db.validate_balance_consistency() == (True, -10_000, -10_000)
    assert [t["id"] for t in sync.export_ledger_snapshot()["transactions"]] == [other]
