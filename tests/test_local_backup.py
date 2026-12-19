"""Synthetic WebCrypto ↔ SQLite recovery. No real vault, files or passwords."""

import json
import sqlite3
import subprocess
from pathlib import Path

import pytest

from monte_carlo_ledger import db_manager, local_backup, sync

WEB = Path(__file__).resolve().parents[1] / "web"
PASSWORD = "Synthetic 🔒 test only"
WEB_SCRIPT = """
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(
  fs.readFileSync(file, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}
  }).outputText, file);
const {sealBackup, openBackup} = require('./src/lib/local-backup.ts');
const {serializeSettingsProfile} = require('./src/lib/settings-profile.ts');
const {DEFAULT_ASSUMPTIONS} = require('./src/lib/assumptions.ts');
(async () => {
  const {ledger, password, envelope} = JSON.parse(fs.readFileSync(0,'utf8'));
  if (envelope) return await openBackup(envelope,password);
  const profile = serializeSettingsProfile({...DEFAULT_ASSUMPTIONS, reserveCents: 30003},
    {monthlyLimitCents: 123456, categories: {"Café": 1250}});
  return {profile, sealed: await sealBackup(ledger, profile, password)};
})().then(result => process.stdout.write(JSON.stringify(result)));
"""


def web(**kwargs):
    return json.loads(
        subprocess.run(
            ["node", "-e", WEB_SCRIPT],
            cwd=WEB,
            check=True,
            capture_output=True,
            input=json.dumps({**kwargs, "password": PASSWORD}),
            text=True,
            timeout=60,
        ).stdout
    )


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(sync, "SYNC_CONFIG_FILE", str(tmp_path / ".ledger-sync.json"))
    path = tmp_path / "test.db"
    monkeypatch.setattr(db_manager, "DB_PATH", str(path))
    monkeypatch.setattr(local_backup.getpass, "getpass", lambda _: PASSWORD)
    return path


def snapshot():
    return {
        "version": "2.3",
        "current_balance_cents": 20000,
        "incomes": [],
        "payments": [
            {
                "id": "r",
                "name": "Rent",
                "amount_cents": 32000,
                "recurrence": "Monthly",
                "due_day": 1,
            }
        ],
        "transactions": [
            {"id": "a", "date": "2028-02-01", "amount_cents": 50000, "type": "Adjustment"},
            {"id": "paid", "date": "2028-03-02", "amount_cents": -30000, "type": "Expense"},
        ],
        "bill_occurrences": [
            {
                "id": "slot",
                "payment_id": "r",
                "amount_cents": 30000,
                "due_date": "2028-03-02",
                "original_due_date": "2028-03-01",
                "paid": True,
                "transaction_id": "paid",
                "is_user_modified": True,
            }
        ],
        "liabilities": [],
    }


@pytest.fixture(scope="module")
def file_data():
    return web(ledger=snapshot())


def test_web_to_sqlite_to_web_restart(db, tmp_path, file_data, monkeypatch):
    source, dest = tmp_path / "source.json", tmp_path / "export.json"
    source.write_text(json.dumps(file_data["sealed"]))
    assert local_backup.main(["verify", str(source)]) == 0 and not db.exists()
    monkeypatch.setattr("builtins.input", lambda _: "CREATE")
    assert local_backup.main(["restore", str(source)]) == 0
    assert db_manager.validate_balance_consistency() == (True, 20000, 20000)
    assert db_manager.is_onboarded()
    assert local_backup.main(["export", str(dest)]) == 0
    assert "reserveCents" not in dest.read_text() and "Rent" not in dest.read_text()
    previous = dest.read_bytes()
    assert local_backup.main(["export", str(dest)]) == 1 and previous == dest.read_bytes()
    result = web(envelope=json.loads(previous))
    assert result["settings"] == file_data["profile"]
    assert result["ledger"]["bill_occurrences"] == snapshot()["bill_occurrences"]
    assert result["ledger"]["current_balance_cents"] == 20000
    assert [t["amount_cents"] for t in result["ledger"]["transactions"]] == [50000, -30000]
    assert sync._snapshot_fingerprint(result["ledger"]) == sync._snapshot_fingerprint(
        sync.export_ledger_snapshot()
    )
    with db_manager.get_db_connection() as conn, conn:
        conn.execute("UPDATE payments SET amount=43000")
    changed = tmp_path / "changed.json"
    assert local_backup.main(["export", str(changed)]) == 1 and not changed.exists()
    reviewed = tmp_path / "profile.json"
    reviewed.write_text(json.dumps(file_data["profile"]))
    assert local_backup.main(["export", str(changed), "--settings", str(reviewed)]) == 0
    assert (
        local_backup.open_backup(json.loads(changed.read_bytes()), PASSWORD)[0]["payments"][0][
            "amount_cents"
        ]
        == 43000
    )


def test_replace_confirm_conflict_rollback_and_recovery(db, tmp_path, monkeypatch, file_data):
    db_manager.init_db()
    source = tmp_path / "source"
    source.write_text(json.dumps(file_data["sealed"]))
    args = ["restore", str(source)]
    monkeypatch.setattr("builtins.input", lambda _: "no")
    assert local_backup.main(args) == 1
    assert db_manager.validate_balance_consistency() == (True, 0, 0)
    assert not list(tmp_path.glob("*.bak"))

    def concurrent_edit(_):
        with db_manager.get_db_connection() as conn, conn:
            conn.execute("INSERT INTO settings VALUES ('local', 1)")
        return "REPLACE"

    monkeypatch.setattr("builtins.input", concurrent_edit)
    assert local_backup.main(args) == 1
    assert not list(tmp_path.glob("*.bak"))
    monkeypatch.setattr("builtins.input", lambda _: "REPLACE")
    with db_manager.get_db_connection() as conn, conn:
        conn.execute("""CREATE TRIGGER abort_restore BEFORE INSERT ON settings
            WHEN NEW.key='web_file_settings_v1' BEGIN SELECT RAISE(ABORT, 'interrupted'); END""")
    assert local_backup.main(args) == 1
    assert db_manager.validate_balance_consistency() == (True, 0, 0)
    assert sync.export_ledger_snapshot()["payments"] == []
    with db_manager.get_db_connection() as conn, conn:
        conn.execute("DROP TRIGGER abort_restore")
    assert local_backup.main(args) == 0
    assert db_manager.validate_balance_consistency() == (True, 20000, 20000)
    for path in tmp_path.glob("*.bak"):
        with sqlite3.connect(path) as old:
            assert (
                old.execute("SELECT value FROM settings WHERE key='current_balance'").fetchone()[0]
                == 0
            )
    assert len(list(tmp_path.glob("*.bak"))) == 2


def test_invalid_files_and_settings(db, file_data, capsys):
    envelope = file_data["sealed"]
    with pytest.raises(ValueError):
        local_backup.open_backup(envelope, "incorrect")
    for field in ("format", "saltB64", "nonce_b64", "ciphertext_b64"):
        with pytest.raises(ValueError):
            local_backup.open_backup({**envelope, field: "bad"}, PASSWORD)
    profile = file_data["profile"]
    for key, value in (
        ("horizonDays", 731),
        ("runs", True),
        ("quantileDen", 0),
        ("reserveCents", 2**53),
    ):
        with pytest.raises(ValueError):
            local_backup.seal_backup(
                snapshot(),
                {**profile, "assumptions": {**profile["assumptions"], key: value}},
                PASSWORD,
            )
    for key, value in (("version", "9.0"), ("current_balance_cents", 20100)):
        with pytest.raises(ValueError):
            local_backup.seal_backup({**snapshot(), key: value}, profile, PASSWORD)
    with pytest.raises(SystemExit):
        local_backup.main(["verify", "unused", "--password", PASSWORD])
    assert not db.exists()
    assert PASSWORD not in capsys.readouterr().err


def test_legacy_snapshot_and_profile_v2(file_data):
    ledger = {**snapshot(), "version": "2.0", "bill_occurrences": []}
    settings = {**file_data["profile"], "schemaVersion": 2, "ledgerRevision": 4}
    assert local_backup.open_backup(
        local_backup.seal_backup(ledger, settings, PASSWORD), PASSWORD
    ) == (ledger, settings)


def test_linked_profile_never_inherits_file(db, tmp_path, file_data, monkeypatch):
    db_manager.init_db()
    Path(sync.SYNC_CONFIG_FILE).write_text('{"vault_id":"different-profile"}')
    source = tmp_path / "source"
    source.write_text(json.dumps(file_data["sealed"]))
    monkeypatch.setattr("builtins.input", lambda _: "REPLACE")
    assert local_backup.main(["restore", str(source)]) == 1
    assert db_manager.validate_balance_consistency() == (True, 0, 0)
    assert json.loads(Path(sync.SYNC_CONFIG_FILE).read_text()) == {"vault_id": "different-profile"}
