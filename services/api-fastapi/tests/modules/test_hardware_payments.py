"""Taking payment on a hardware sale: cash, cheque, split, the Pine Labs terminal (on the device and through the cloud), UPI QR."""

import pytest

from app.modules.pinelabs_cloud import client as pl
from app.modules.pinelabs_cloud.pending import run_payment_sweep
from app.core.clock import utcnow
from tests.factories import auth_headers, idem
from tests.flows import API
from tests.modules.hardware_helpers import H, category, make_shop, product
from tests.modules.test_payment_recovery import APPROVED, LATER
from tests.modules.test_pinelabs_cloud_payments import configured, pine  # noqa: F401


@pytest.fixture
async def shop(db, redis_client):
    return await make_shop(db, redis_client)


@pytest.fixture
async def sale(client, shop):
    cat = await category(client, shop["owner"])
    item = await product(client, shop["owner"], cat["id"], name="Hammer", price="250.00")
    r = await client.post(f"{H}/sales", json={"lines": [{"product_id": item["id"], "quantity": "2"}]}, headers=idem(shop["cashier"]))
    assert r.status_code == 201, r.text
    assert float(r.json()["balance_due"]) == 500
    return r.json()


async def tender(client, user, sale, amount, mode="cash", reference=None, key=None):
    return await client.post(f"{H}/sales/{sale['id']}/payments", headers=idem(user, key),
                             json={"payment_mode": mode, "amount": amount, "reference_id": reference})


async def start(client, user, sale, amount="500.00", mode="card"):
    r = await client.post(f"{H}/sales/{sale['id']}/payments/terminal", json={"payment_mode": mode, "amount": amount}, headers=idem(user))
    assert r.status_code == 201, r.text
    return r.json()["payment"]


async def cloud(client, user, payment, action):
    r = await client.post(f"{H}/payments/{payment['id']}/cloud/{action}", headers=auth_headers(user))
    assert r.status_code == 200, r.text
    return r.json()


async def test_cash_gives_change_and_a_cheque_needs_its_number(client, shop, sale):
    user = shop["cashier"]
    assert (await tender(client, user, sale, "200.00", "cheque")).status_code == 422
    assert (await tender(client, user, sale, "200.00", "cheque", "000123")).json()["sale"]["status"] == "partially_paid"
    assert (await tender(client, user, sale, "400.00", "bank_transfer", "NEFT1")).json()["error"]["code"] == "overpayment"
    r = (await tender(client, user, sale, "500.00", key="same-key-123")).json()
    assert (r["sale"]["status"], r["change_due"]) == ("paid", "200.00")
    again = (await tender(client, user, sale, "500.00", key="same-key-123")).json()
    assert len(again["sale"]["payments"]) == 2


async def test_split_must_add_up(client, shop, sale):
    url, user = f"{H}/sales/{sale['id']}/payments/split", shop["cashier"]
    tenders = [{"payment_mode": "cash", "amount": "300.00"}, {"payment_mode": "upi", "amount": "100.00", "reference_id": "U1"}]
    assert (await client.post(url, json={"payments": tenders}, headers=idem(user))).json()["error"]["code"] == "split_mismatch"
    tenders[1]["amount"] = "200.00"
    assert (await client.post(url, json={"payments": tenders}, headers=idem(user))).json()["status"] == "paid"


async def test_a_terminal_payment_settles_then_a_manager_reverses_it(client, shop, sale):
    payment = await start(client, shop["cashier"], sale)
    assert (await tender(client, shop["cashier"], sale, "500.00")).json()["error"]["code"] == "terminal_payment_pending"
    r = await client.post(f"{H}/payments/{payment['id']}/terminal/complete", json={"outcome": "approved", "approval_code": "A1"},
                          headers=auth_headers(shop["cashier"]))
    assert r.json()["sale"]["status"] == "paid"
    url = f"{H}/payments/{payment['id']}/reverse"
    assert (await client.post(url, json={"reason": "wrong card"}, headers=auth_headers(shop["cashier"]))).status_code == 403
    r = await client.post(url, json={"reason": "wrong card"}, headers=auth_headers(shop["manager"]))
    assert (r.json()["payment"]["status"], r.json()["sale"]["status"]) == ("reversed", "unpaid")


async def test_cloud_payment_is_sent_checked_and_settles(client, shop, sale, pine):  # noqa: F811
    payment = await start(client, shop["cashier"], sale)
    assert (await cloud(client, shop["cashier"], payment, "send"))["state"] == "pending"
    pine.status = APPROVED
    body = await cloud(client, shop["cashier"], payment, "check")
    assert (body["state"], body["payment"]["reference_id"], body["sale"]["status"]) == ("approved", "OK1234", "paid")


async def test_cloud_cancel_and_a_lost_answer(client, shop, sale, pine):  # noqa: F811
    payment = await start(client, shop["cashier"], sale)
    await cloud(client, shop["cashier"], payment, "send")
    pine.status = {"ResponseMessage": "TXN CANCELLED"}
    assert (await cloud(client, shop["cashier"], payment, "cancel"))["payment"]["status"] == "failed"
    pine.upload = pl.PineLabsError("down")
    payment = await start(client, shop["cashier"], sale)
    await cloud(client, shop["cashier"], payment, "send")
    assert (await cloud(client, shop["cashier"], payment, "cancel"))["payment"]["status"] == "pending"


async def test_the_worker_finishes_a_hardware_payment(client, shop, sale, pine):  # noqa: F811
    payment = await start(client, shop["cashier"], sale)
    await cloud(client, shop["cashier"], payment, "send")
    listed = (await client.get(f"{API}/billing/unfinished-payments", headers=auth_headers(shop["cashier"]))).json()
    assert [(p["scope"], p["number"]) for p in listed] == [("hardware", sale["sale_number"])]
    pine.status = APPROVED
    assert (await run_payment_sweep(utcnow() + LATER))["approved"] == 1
    assert (await client.get(f"{H}/sales/{sale['id']}", headers=auth_headers(shop["cashier"]))).json()["status"] == "paid"


async def test_cloud_calls_are_for_hardware_shops_and_their_own_sales(client, db, redis_client, shop, sale, cashier, pine):  # noqa: F811
    payment = await start(client, shop["cashier"], sale)
    assert (await client.post(f"{H}/payments/{payment['id']}/cloud/send", headers=auth_headers(cashier))).status_code in (403, 404)
    other = await make_shop(db, redis_client, slug="other", code="OT1")
    assert (await client.post(f"{H}/payments/{payment['id']}/cloud/send", headers=auth_headers(other["cashier"]))).status_code == 404
    assert pine.calls == []


async def test_upi_qr(client, shop, sale):
    await client.patch(f"{API}/floor/branches/{shop['branch'].id}", json={"upi_vpa": "tools@bank"}, headers=auth_headers(shop["owner"]))
    r = await client.get(f"{H}/sales/{sale['id']}/upi-qr?amount=100", headers=auth_headers(shop["cashier"]))
    assert r.status_code == 200, r.text
    assert "am=100.00" in r.json()["upi_intent_url"] and r.json()["qr_rows"]
