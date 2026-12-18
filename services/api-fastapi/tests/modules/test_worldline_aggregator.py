"""
Worldline's aggregator notification: an AES encrypted UPI / BharatQR payment, accepted only on the secret address, filed
under the merchant's branch, stored once, never with a card number, and never paying a bill by itself.
"""

import json
import urllib.parse

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.models import AggregatorTransaction, Payment
from app.modules.worldline import crypto
from tests.flows import API

TOKEN = "t" * 40
URL = f"{API}/integrations/worldline/{TOKEN}/aggregator-notify"
KEY = "00112233445566778899aabbccddeeff"
MID = "037111016290183"


def upi(**over):
    return {"bank_code": "00099", "aggregator_id": "EZETAP", "time_stamp": "20231222002458", "mid": MID,
            "customer_vpa": "kapilayush81@okbank", "ref_no": "335601834589", "txn_amount": "500.00",
            "tr_id": "AGU0009976378167EA2312211854E180008", "transaction_type": "2", "txn_currency": "356",
            "merchant_vpa": "mab.037111016290178@bank", "secondary_id": "2312211854E180008",
            "settlement_amount": "500.00", "primary_id": "AGU0009976378167EA2312211854E180008", **over}


def sealed(payload) -> dict:
    return {"data": urllib.parse.quote(crypto.encrypt(json.dumps(payload)), safe="")}


@pytest.fixture(params=["ecb", "cbc", "cbc-zero-iv"])
def configured(request, monkeypatch, branch):
    monkeypatch.setattr(settings, "WORLDLINE_PUSH_TOKEN", TOKEN)
    monkeypatch.setattr(settings, "WORLDLINE_ALLOWED_IPS", [])
    monkeypatch.setattr(settings, "WORLDLINE_MERCHANTS", {MID: branch.id})
    monkeypatch.setattr(settings, "WORLDLINE_TERMINALS", {})
    monkeypatch.setattr(settings, "WORLDLINE_AGG_AES_KEY", KEY)
    monkeypatch.setattr(settings, "WORLDLINE_AGG_AES_MODE", request.param)
    return branch


async def stored(db):
    return list(await db.scalars(select(AggregatorTransaction).execution_options(populate_existing=True)))


async def test_a_upi_payment_is_stored_for_its_branch_and_acknowledged(client, db, configured):
    r = await client.post(URL, json=sealed(upi()))
    assert r.status_code == 200, r.text
    assert r.json() == {"status": "SUCCESS", "errorMsg": ""}
    [row] = await stored(db)
    assert (row.branch_id, str(row.txn_amount), row.ref_no, row.customer_vpa) == (
        configured.id, "500.00", "335601834589", "kapilayush81@okbank")
    assert not list(await db.scalars(select(Payment)))  # a notification never pays anything


async def test_a_retry_is_acknowledged_but_stored_once(client, db, configured):
    for _ in range(3):
        assert (await client.post(URL, json=sealed(upi()))).json()["status"] == "SUCCESS"
    assert len(await stored(db)) == 1
    assert (await client.post(URL, json=sealed(upi(ref_no="999999999999")))).json()["status"] == "SUCCESS"
    assert len(await stored(db)) == 2


async def test_a_card_payment_keeps_only_the_last_four_digits_and_never_the_customer_pan(client, db, configured):
    body = {"bank_code": "00099", "aggregator_id": "PINLAB", "mpan": "4604901037523736", "time_stamp": "20231228154031",
            "mid": MID, "ref_no": "336215000718", "txn_amount": "77611.00", "transaction_type": "1",
            "auth_code": "176005", "consumer_pan": "c5dd2d9a3afaf60e", "txn_currency": "356", "secondary_id": "000000",
            "settlement_amount": "0.00", "primary_id": "27579509", "customer_name": " "}
    assert (await client.post(URL, json=sealed(body))).json()["status"] == "SUCCESS"
    [row] = await stored(db)
    assert row.mpan.endswith("3736") and "4604" not in row.mpan
    assert not hasattr(row, "consumer_pan") and str(row.settlement_amount) == "0.00"


async def test_a_terminal_id_in_the_payment_picks_the_branch_before_the_merchant(client, db, configured, monkeypatch):
    monkeypatch.setattr(settings, "WORLDLINE_MERCHANTS", {})
    monkeypatch.setattr(settings, "WORLDLINE_TERMINALS", {"1152090A": configured.id})
    assert (await client.post(URL, json=sealed(upi(tid="1152090a")))).json()["status"] == "SUCCESS"
    assert len(await stored(db)) == 1


async def test_an_unknown_merchant_gets_a_failed_answer_and_nothing_is_stored(client, db, configured):
    r = await client.post(URL, json=sealed(upi(mid="000000000000000")))
    assert (r.status_code, r.json()) == (200, {"status": "FAILED", "errorMsg": "Merchant not found."})
    assert not await stored(db)


@pytest.mark.parametrize("data", ["not-base64!!", "QUJDREVGR0hJSktMTU5PUA==", ""])
async def test_data_that_cannot_be_read_gets_a_failed_answer(client, db, configured, data):
    r = await client.post(URL, json={"data": data})
    assert (r.status_code, r.json()["status"]) == (200, "FAILED")
    assert not await stored(db)


@pytest.mark.parametrize("over", [{"txn_amount": "0"}, {"txn_amount": "abc"}, {"ref_no": ""}])
async def test_a_payment_without_a_usable_amount_or_reference_is_refused(client, db, configured, over):
    assert (await client.post(URL, json=sealed(upi(**over)))).json()["status"] == "FAILED"
    assert not await stored(db)


async def test_only_the_secret_address_with_a_key_set_is_served(client, db, configured, monkeypatch):
    assert (await client.post(URL.replace(TOKEN, "u" * 40), json=sealed(upi()))).status_code == 404
    monkeypatch.setattr(settings, "WORLDLINE_ALLOWED_IPS", ["203.0.113.0/24"])
    assert (await client.post(URL, json=sealed(upi()))).status_code == 404
    monkeypatch.setattr(settings, "WORLDLINE_ALLOWED_IPS", [])
    monkeypatch.setattr(settings, "WORLDLINE_AGG_AES_KEY", "")
    assert (await client.post(URL, json={"data": "AAAA"})).status_code == 404
    assert not await stored(db)
