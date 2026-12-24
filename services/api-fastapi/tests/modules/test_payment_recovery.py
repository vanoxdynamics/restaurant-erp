"""Card/UPI payments whose answer was lost: never freed by mistake, listed for the counter, and finished by the worker."""

from datetime import timedelta

import pytest
from sqlalchemy import select

from app.core.clock import utcnow
from app.core.config import Settings
from app.models import AuditLog, Bill, Payment
from app.modules.pinelabs_cloud import client as pl
from app.modules.pinelabs_cloud.pending import run_payment_sweep
from tests.factories import auth_headers, idem
from tests.flows import API, pay
from tests.modules.test_pinelabs_cloud_payments import cloud, configured, pending, pine  # noqa: F401

APPROVED = {"ResponseCode": 0, "ResponseMessage": "TXN APPROVED", "PlutusTransactionReferenceID": 77,
            "TransactionData": [{"Tag": "Approval Code", "Value": "OK1234"}]}
LATER = timedelta(minutes=8)


async def unfinished(client, user):
    r = await client.get(f"{API}/billing/unfinished-payments", headers=auth_headers(user))
    assert r.status_code == 200, r.text
    return r.json()


async def test_cancelling_after_a_lost_answer_never_frees_the_bill(client, cashier, pending, pine):  # noqa: F811
    pine.upload = pl.PineLabsError("Could not reach Pine Labs")
    assert (await cloud(client, cashier, pending, "send")).json()["state"] == "unknown"
    body = (await cloud(client, cashier, pending, "cancel")).json()
    assert body["state"] == "unknown" and body["payment"]["status"] == "pending"
    assert "on the terminal" in body["message"]
    again = await pay(client, cashier, body["bill"]["id"], body["bill"]["grand_total"])
    assert again.status_code == 409 and again.json()["error"]["code"] == "terminal_payment_pending"
    # The cashier looked at the terminal: nothing was charged. Only now may it be collected again.
    r = await client.post(f"{API}/billing/payments/{pending['id']}/complete", headers=auth_headers(cashier),
                          json={"outcome": "declined", "source": "manual"})
    assert r.status_code == 200 and r.json()["payment"]["status"] == "failed"


async def test_a_payment_that_was_never_sent_can_be_cancelled(client, cashier, pending, pine):  # noqa: F811
    body = (await cloud(client, cashier, pending, "cancel")).json()
    assert body["state"] == "declined" and pine.calls == []


async def test_the_machine_is_written_down_before_the_amount_leaves(client, db, cashier, pending, monkeypatch):  # noqa: F811
    seen = {}

    async def upload(*args, **kwargs):
        seen["meta"] = await db.scalar(select(Payment.provider_meta).where(Payment.id == pending["id"]))
        raise RuntimeError("the server stopped here")

    monkeypatch.setattr(pl, "upload_transaction", upload)
    with pytest.raises(RuntimeError):
        await cloud(client, cashier, pending, "send")
    assert seen["meta"]["cloud"]["client_id"] == "33"
    assert (await cloud(client, cashier, pending, "cancel")).json()["payment"]["status"] == "pending"


async def test_the_worker_finishes_a_payment_nobody_is_watching(client, db, cashier, pending, pine):  # noqa: F811
    await cloud(client, cashier, pending, "send")
    [row] = await unfinished(client, cashier)
    assert (row["scope"], row["id"], row["amount"], row["can_check"]) == ("billing", pending["id"], pending["amount"], True)

    pine.status = APPROVED
    assert (await run_payment_sweep())["checked"] == 0  # the till is still polling it
    assert await run_payment_sweep(utcnow() + LATER) == {"checked": 1, "approved": 1, "declined": 0, "waiting": 0, "errors": 0}
    bill = await db.scalar(select(Bill))
    payment = await db.scalar(select(Payment))
    assert (bill.status, payment.status, payment.reference_id) == ("paid", "success", "OK1234")
    assert await unfinished(client, cashier) == []
    assert (await run_payment_sweep(utcnow() + LATER))["checked"] == 0


async def test_the_worker_leaves_an_unclear_payment_alone_and_survives_an_outage(client, db, cashier, pending, pine):  # noqa: F811
    await cloud(client, cashier, pending, "send")
    assert (await run_payment_sweep(utcnow() + LATER))["waiting"] == 1
    pine.status = pl.PineLabsError("down")
    assert (await run_payment_sweep(utcnow() + LATER))["waiting"] == 1
    assert await db.scalar(select(Payment.status)) == "pending"
    assert (await run_payment_sweep(utcnow() + timedelta(days=4)))["checked"] == 0


async def test_only_the_branchs_own_unfinished_payments_are_listed(client, db, cashier, waiter, pending):  # noqa: F811
    from tests import factories
    other = await factories.make_staff(db, await factories.make_branch(db, code="OT1", name="Other"), role="cashier", pin="9191", username="other_c")
    assert await unfinished(client, other) == []
    assert (await unfinished(client, cashier))[0]["can_check"] is False  # not sent yet
    assert (await client.get(f"{API}/billing/unfinished-payments", headers=auth_headers(waiter))).status_code == 403


def test_production_refuses_the_pine_labs_test_server(monkeypatch):
    good = {"ENVIRONMENT": "production", "DEBUG": False, "SECRET_KEY": "a" * 40, "PIN_PEPPER": "b" * 40, "PLATFORM_SECRET_KEY": "c" * 40,
            "PLATFORM_ENCRYPTION_KEY": "d" * 40, "PLATFORM_COOKIE_SECURE": True, "PINELABS_MERCHANT_ID": "1"}
    with pytest.raises(ValueError, match="test server"):
        Settings(**good, PINELABS_CLOUD_BASE_URL="https://www.plutuscloudserviceuat.in:8201")
    assert Settings(**good, PINELABS_CLOUD_BASE_URL="https://www.plutuscloudservice.in:8201").is_production


# --- refunds ----------------------------------------------------------------------------------------------------------------


async def refund(client, user, bill_id, amount, mode="cash", key=None, **extra):
    return await client.post(f"{API}/billing/bills/{bill_id}/refunds", headers=idem(user, key),
                             json={"amount": str(amount), "refund_mode": mode, "reason": "Wrong dish served", **extra})


@pytest.fixture
async def paid(client, cashier, pending):  # noqa: F811
    """A bill of the pending payment's amount, paid in cash."""
    await client.post(f"{API}/billing/payments/{pending['id']}/complete", headers=auth_headers(cashier),
                      json={"outcome": "declined", "source": "manual"})
    r = await pay(client, cashier, pending["bill_id"], pending["amount"])
    assert r.json()["bill"]["status"] == "paid"
    return r.json()["bill"]


async def test_a_refund_needs_a_manager_and_never_exceeds_what_was_paid(client, db, cashier, manager, paid):
    refused = await refund(client, cashier, paid["id"], "20.00", key="refund-key-1")
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "approval_required"

    r = await refund(client, manager, paid["id"], "20.00", key="refund-key-2")
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["status"], body["refunded_amount"], body["balance_due"]) == ("paid", "20.00", "0.00")
    assert body["refunds"][0]["refund_number"].startswith("CN/")
    assert (await refund(client, manager, paid["id"], "20.00", key="refund-key-2")).json()["refunded_amount"] == "20.00"  # a retry

    too_much = await refund(client, manager, paid["id"], paid["grand_total"])
    assert too_much.status_code == 422 and too_much.json()["error"]["code"] == "refund_too_large"
    assert (await refund(client, manager, paid["id"], "5.00", mode="upi")).status_code == 422  # needs its reference
    assert (await refund(client, manager, paid["id"], "5.00", mode="upi", reference_id="UTR99")).status_code == 201

    rows = (await db.scalars(select(AuditLog).where(AuditLog.action_type == "bill_refund"))).all()
    assert sorted(str(r.amount) for r in rows) == ["20.00", "5.00"]
    receipt = await client.get(f"{API}/billing/bills/{paid['id']}/receipt?format=text", headers=auth_headers(manager))
    assert "Refunded CASH" in receipt.text and "-20.00" in receipt.text


async def test_an_unpaid_bill_is_not_refundable(client, manager, pending):  # noqa: F811
    r = await refund(client, manager, pending["bill_id"], "10.00")
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_refundable"


async def test_refunds_leave_the_drawer_and_show_in_the_day_report(client, branch, manager, cashier, pending):  # noqa: F811
    headers = auth_headers(manager)
    assert (await client.post(f"{API}/staff/cash-day/open", json={"opening_cash": "100.00"}, headers=headers)).status_code == 201
    await client.post(f"{API}/billing/payments/{pending['id']}/complete", headers=auth_headers(cashier),
                      json={"outcome": "declined", "source": "manual"})
    await pay(client, cashier, pending["bill_id"], pending["amount"])
    assert (await refund(client, manager, pending["bill_id"], "20.00")).status_code == 201
    assert (await refund(client, manager, pending["bill_id"], "30.00", mode="card", reference_id="RF1")).status_code == 201

    z = (await client.get(f"{API}/analytics/reports/z-report?branch_id={branch.id}", headers=headers)).json()
    assert (z["cash_collected"], z["cash_refunded"], z["card_refunded"], z["total_refunds"]) == (pending["amount"], "20.00", "30.00", "50.00")
    closed = (await client.post(f"{API}/staff/cash-day/close", json={"counted_cash": "0.00"}, headers=headers)).json()
    assert float(closed["expected_cash"]) == 100 + float(pending["amount"]) - 20


async def test_a_card_payment_cannot_be_reversed_after_a_refund(client, manager, cashier, pending, pine):  # noqa: F811
    await cloud(client, cashier, pending, "send")
    pine.status = APPROVED
    await cloud(client, cashier, pending, "check")
    assert (await refund(client, manager, pending["bill_id"], "10.00")).status_code == 201
    r = await client.post(f"{API}/billing/payments/{pending['id']}/reverse", json={"reason": "wrong card"}, headers=auth_headers(manager))
    assert r.status_code == 409 and r.json()["error"]["code"] == "bill_refunded"


# --- UPI QR -----------------------------------------------------------------------------------------------------------------


async def test_the_owner_sets_the_upi_id_and_the_bill_shows_a_qr(client, owner, cashier, branch, pending):  # noqa: F811
    qr = f"{API}/billing/bills/{pending['bill_id']}/upi-qr"
    assert (await client.get(qr, headers=auth_headers(cashier))).json()["error"]["code"] == "upi_not_configured"
    url = f"{API}/floor/branches/{branch.id}"
    assert (await client.patch(url, json={"upi_vpa": "not an id"}, headers=auth_headers(owner))).status_code == 422
    assert (await client.patch(url, json={}, headers=auth_headers(owner))).status_code == 422
    r = await client.patch(url, json={"upi_vpa": "shop@okbank", "upi_payee_name": "My Shop"}, headers=auth_headers(owner))
    assert (r.json()["upi_vpa"], r.json()["name"]) == ("shop@okbank", branch.name)

    body = (await client.get(qr + "?amount=12.50", headers=auth_headers(cashier))).json()
    assert body["amount"] == "12.50" and "pa=shop%40okbank" in body["qr_payload"] and "am=12.50" in body["qr_payload"]
    assert len(body["qr_rows"]) == len(body["qr_rows"][0]) >= 21 and set("".join(body["qr_rows"])) == {"0", "1"}
    assert (await client.get(qr + "?amount=99999", headers=auth_headers(cashier))).json()["error"]["code"] == "overpayment"
    r = await client.patch(url, json={"upi_vpa": ""}, headers=auth_headers(owner))
    assert r.json()["upi_vpa"] is None and r.json()["upi_payee_name"] == "My Shop"
