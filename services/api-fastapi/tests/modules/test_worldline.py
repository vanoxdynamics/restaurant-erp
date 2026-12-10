"""
Worldline terminals post each transaction to us: accepted only on the secret address, filed under the terminal's branch,
stored once, never with a full card number, and never paying a bill by itself.
"""

import logging

import pytest
from pydantic import ValidationError
from sqlalchemy import select

from app.core.config import Settings, settings
from app.models import Payment, WorldlineTransaction
from tests import factories
from tests.factories import auth_headers
from tests.flows import API

TOKEN = "t" * 40
URL = f"{API}/integrations/worldline/{TOKEN}/retailresponse"


def report(**over):
    return {"tid": "TERM0001", "amount": "1250.50", "urn": "B-1", "status": "success", "billing_number": "B-1",
            "rrn": "100000000001", "card_scheme": "VISA", "txn_date": "2026-01-15", "txn_time": "10:30:00",
            "mid": "000000000000001", "masked_card_number": "411111****1111", "txn_type": "CRDB-SALE",
            "app_code": "000123", **over}


@pytest.fixture
def configured(monkeypatch, branch):
    monkeypatch.setattr(settings, "WORLDLINE_PUSH_TOKEN", TOKEN)
    monkeypatch.setattr(settings, "WORLDLINE_TERMINALS", {"TERM0001": branch.id})
    monkeypatch.setattr(settings, "WORLDLINE_ALLOWED_IPS", [])
    return branch


async def stored(db):
    return list(await db.scalars(select(WorldlineTransaction).execution_options(populate_existing=True)))


async def test_a_report_is_stored_for_its_branch_and_acknowledged(client, db, configured):
    r = await client.post(URL, json=report())
    assert r.status_code == 200, r.text
    assert r.json() == {"tid": "TERM0001", "urn": "B-1", "message": "success"}
    [row] = await stored(db)
    assert (row.branch_id, str(row.amount), row.rrn, row.billing_number) == (configured.id, "1250.50", "100000000001", "B-1")
    assert row.masked_card_number.endswith("1111") and "411111" not in row.masked_card_number
    assert not list(await db.scalars(select(Payment)))  # a report never pays anything


async def test_a_repeat_is_acknowledged_but_not_stored_twice_and_a_void_is_kept_separately(client, db, configured):
    for _ in range(2):
        assert (await client.post(URL, json=report())).status_code == 200
    assert len(await stored(db)) == 1
    assert (await client.post(URL, json=report(txn_type="CRDB-VOID"))).status_code == 200
    assert len(await stored(db)) == 2


async def test_a_report_with_missing_or_odd_optional_fields_is_still_accepted(client, db, configured):
    body = {"tid": "term0001", "amount": 10, "status": "Failed", "rrn": "1000000000002", "card_scheme": None,
            "txn_date": "07-11-2018", "something_new": "x"}
    r = await client.post(URL, json=body)
    assert r.status_code == 200, r.text
    assert r.json()["urn"] == ""
    [row] = await stored(db)
    assert (row.status, row.card_scheme, row.mid) == ("Failed", "", "")


@pytest.mark.parametrize("over", [{"amount": "0"}, {"amount": "1.005"}, {"amount": "abc"}, {"rrn": ""}])
async def test_a_report_without_a_usable_amount_or_reference_is_refused(client, db, configured, over):
    assert (await client.post(URL, json=report(**over))).status_code == 422
    assert not await stored(db)


async def test_an_unknown_terminal_is_refused(client, db, configured):
    r = await client.post(URL, json=report(tid="NOBODY01"))
    assert (r.status_code, r.json()["error"]["code"]) == (422, "unknown_terminal")
    assert not await stored(db)


async def test_only_the_secret_address_from_an_allowed_source_is_served(client, db, configured, monkeypatch):
    wrong = URL.replace(TOKEN, "u" * 40)
    assert (await client.post(wrong, json=report())).status_code == 404
    assert (await client.post(wrong, json={})).status_code == 404  # says nothing about the body either

    monkeypatch.setattr(settings, "WORLDLINE_ALLOWED_IPS", ["203.0.113.0/24"])
    assert (await client.post(URL, json=report())).status_code == 404
    monkeypatch.setattr(settings, "WORLDLINE_ALLOWED_IPS", ["127.0.0.0/8"])
    assert (await client.post(URL, json=report())).status_code == 200

    monkeypatch.setattr(settings, "WORLDLINE_PUSH_TOKEN", "")
    assert (await client.post(URL, json=report(rrn="1"))).status_code == 404
    assert len(await stored(db)) == 1


async def test_staff_see_their_own_branch_only(client, db, configured, cashier):
    await client.post(URL, json=report())
    r = await client.get(f"{API}/billing/worldline-transactions", headers=auth_headers(cashier))
    assert r.status_code == 200, r.text
    assert [(t["rrn"], t["amount"]) for t in r.json()] == [("100000000001", "1250.50")]

    other = await factories.make_branch(db, code="BLR2", name="Koramangala")
    outsider = await factories.make_staff(db, other, role="cashier", username="other-cashier")
    r = await client.get(f"{API}/billing/worldline-transactions", headers=auth_headers(outsider))
    assert r.status_code == 200 and r.json() == []
    r = await client.get(f"{API}/billing/worldline-transactions?branch_id={configured.id}", headers=auth_headers(outsider))
    assert r.status_code == 403


def test_the_secret_is_kept_out_of_the_access_log():
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                               ("1.2.3.4:5", "POST", URL, "1.1", 200), None)
    for f in logging.getLogger("uvicorn.access").filters:
        f.filter(record)
    assert TOKEN not in record.getMessage() and "/worldline/***/retailresponse" in record.getMessage()


def test_settings_read_the_terminal_list_and_refuse_a_weak_token():
    branch = "11111111-1111-1111-1111-111111111111"
    s = Settings(WORLDLINE_TERMINALS=f"term0001={branch}", WORLDLINE_ALLOWED_IPS="203.0.113.9, 10.0.0.0/8")
    assert str(s.WORLDLINE_TERMINALS["TERM0001"]) == branch and len(s.WORLDLINE_ALLOWED_IPS) == 2
    for bad in ({"WORLDLINE_PUSH_TOKEN": "short"}, {"WORLDLINE_TERMINALS": "TERM0001"}, {"WORLDLINE_ALLOWED_IPS": "nonsense"}):
        with pytest.raises(ValidationError):
            Settings(**bad)
