"""
Offline sales arriving at the server (docs/pos-devices/05-offline-billing-plan.md, section 7): each is kept exactly once,
whatever happened to the switches, prices, items or the day in between.
"""

import asyncio
from datetime import timedelta
from decimal import Decimal

import pytest_asyncio
from sqlalchemy import func, select

from app.core.clock import business_date, financial_year, utcnow
from app.core.entitlements import invalidate_entitlements
from app.models import Bill, MenuItem, OfflineSale, Order, Organization, Payment, StockLevel
from app.models.devices import Device
from tests import factories
from tests.factories import auth_headers
from tests.flows import API, line
from tests.modules.test_business_categories import make_item, set_category
from tests.modules.test_offline_groundwork import DEVICES, LEASE, OFFLINE, counter, link, other_business, patch, record, revoke

SALES = f"{API}/staff/devices/offline-sales"
PACK = f"{API}/staff/devices/offline-pack"


@pytest_asyncio.fixture
async def till(client, db, redis_client, branch, manager):
    """A grocery's counter with all three offline switches on, holding a lease."""
    await set_category(db, redis_client, branch.organization_id, "grocery")
    return await ready_till(client, db, manager, branch, "counter-1")


async def ready_till(client, db, manager, branch, device_id) -> dict:
    headers = await link(client, manager, branch, device_id)
    org = await db.get(Organization, branch.organization_id)
    org.offline_allowed = True
    await db.commit()
    enabled = await patch(client, manager, (await record(db, device_id)).id, offline_enabled=True)
    assert enabled.status_code == 200, enabled.text
    lease = await client.post(LEASE, headers=headers)
    assert lease.status_code == 200, lease.text
    return {"headers": headers, "lease": lease.json()["lease"], "letter": lease.json()["series_letter"], "branch": branch}


def sale(till, item, number=1, *, sale_id=None, cashier=None, quantity="1", price=None, mode="cash", reference=None, **extra) -> dict:
    price = Decimal(price or item.base_price)
    total = (price * Decimal(quantity)).quantize(Decimal("0.01"))
    tax = (total * item.tax_rate / 100).quantize(Decimal("0.01"), rounding="ROUND_HALF_UP")
    cgst = (tax / 2).quantize(Decimal("0.01"), rounding="ROUND_HALF_UP")
    grand = total + tax
    year = financial_year(business_date(till["branch"].timezone))
    return {
        "client_sale_id": sale_id or f"{till['letter']}-sale-{number:05d}",
        "bill_number": f"{till['branch'].code}{till['letter']}/{year}/{number:05d}",
        "sold_at": utcnow().isoformat(), "cashier_id": str(cashier.id) if cashier else None, "lease": till["lease"],
        "lines": [{"item_id": str(item.id), "name": item.name, "quantity": quantity, "unit_price": str(price),
                   "tax_rate": str(item.tax_rate), "line_total": str(total)}],
        "subtotal": str(total), "cgst": str(cgst), "sgst": str(tax - cgst), "grand_total": str(grand),
        "payments": [{"payment_mode": mode, "amount": str(grand), "reference_id": reference}], **extra,
    }


async def send(client, till, *sales) -> list:
    r = await client.post(SALES, json={"sales": list(sales)}, headers=till["headers"])
    assert r.status_code == 200, r.text
    return r.json()


async def count(db, model) -> int:
    return await db.scalar(select(func.count()).select_from(model))


async def test_an_offline_sale_becomes_a_paid_bill_with_the_printed_number(client, db, till, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    body = sale(till, soap, 1, cashier=cashier, quantity="2", mode="upi", reference="UTR123")
    assert await send(client, till, body) == [
        {"client_sale_id": body["client_sale_id"], "result": "stored", "already_had": False, "issues": []}]
    bill = await db.scalar(select(Bill))
    order = await db.get(Order, bill.order_id)
    payment = await db.scalar(select(Payment))
    assert bill.bill_number == body["bill_number"] and len(bill.bill_number) <= 16 and bill.status == "paid"
    assert str(bill.grand_total) == body["grand_total"] and bill.created_at.isoformat() == body["sold_at"]
    assert order.status == "completed" and order.waiter_id == cashier.id and order.client_sale_id == body["client_sale_id"]
    assert (payment.payment_mode, payment.reference_id, payment.received_by_id) == ("upi", "UTR123", cashier.id)


async def test_the_same_batch_again_changes_nothing(client, db, till, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    batch = [sale(till, soap, n, cashier=cashier) for n in (1, 2, 3)]
    await send(client, till, *batch[:2])  # the connection dropped before the third
    again = await send(client, till, *batch)
    assert [r["already_had"] for r in again] == [True, True, False] and {r["result"] for r in again} == {"stored"}
    assert await count(db, Bill) == await count(db, Order) == await count(db, Payment) == 3


async def test_one_sale_racing_itself_is_kept_once(client, db, till, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    body = sale(till, soap, 1, cashier=cashier)
    a, b = await asyncio.gather(send(client, till, body), send(client, till, body))
    assert {a[0]["result"], b[0]["result"]} == {"stored"} and await count(db, Bill) == 1


async def test_two_devices_never_share_a_number(client, db, till, branch, manager, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    second = await ready_till(client, db, manager, branch, "counter-2")
    assert {till["letter"], second["letter"]} == {"A", "B"}
    await send(client, till, sale(till, soap, 1, cashier=cashier))
    await send(client, second, sale(second, soap, 1, cashier=cashier))
    assert await count(db, Bill) == 2
    # A number of the other device's series, or of the online series, is kept for review and never becomes a bill.
    stolen = sale(second, soap, 2, cashier=cashier, sale_id="stolen-number-1")
    online = {**sale(till, soap, 3, sale_id="online-number-1"), "bill_number": f"{branch.code}/2627/000009"}
    assert [r["issues"][0] for r in await send(client, till, stolen, online)] == ["wrong_series", "wrong_series"]
    assert await count(db, Bill) == 2


async def test_a_sale_first_tried_online_is_billed_once(client, db, till, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    r = await counter(client, cashier, [line(soap)], sale_id="lost-answer-0001")  # saved, but the till never heard
    [result] = await send(client, till, sale(till, soap, 1, cashier=cashier, sale_id="lost-answer-0001"))
    assert result["result"] == "stored" and await count(db, Bill) == 1
    first = await db.get(Order, r.json()["id"], populate_existing=True)
    assert first.status == "cancelled" and first.client_sale_id is None

    r = await counter(client, cashier, [line(soap)], sale_id="billed-online-01")
    await client.post(f"{API}/billing/bills", json={"order_id": r.json()["id"]}, headers=factories.idem(cashier))
    [result] = await send(client, till, sale(till, soap, 2, cashier=cashier, sale_id="billed-online-01"))
    assert result["result"] == "review" and result["issues"] == ["billed_online"]


async def test_the_printed_amount_stands_and_old_prices_are_pointed_out(client, db, till, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    old = sale(till, soap, 1, cashier=cashier)
    wrong = sale(till, soap, 2, cashier=cashier)
    wrong["cgst"], wrong["grand_total"] = "0.89", "36.77"
    wrong["payments"][0]["amount"] = "36.77"
    soap.base_price = Decimal("40.00")
    await db.commit()
    results = await send(client, till, old, wrong)
    assert [r["issues"] for r in results] == [["price_changed"], ["amounts_differ", "price_changed"]]
    assert {str(t) for t in await db.scalars(select(Bill.grand_total))} == {"36.75", "36.77"}


async def test_hidden_items_still_sell_and_unknown_ones_are_kept(client, db, till, cashier):
    soap = await make_item(db, name="Soap", price="35.00", is_active=False)
    ghost = MenuItem(id=soap.organization_id, name="Ghost", base_price=Decimal("10.00"), tax_rate=Decimal("5.00"))
    unpaid = sale(till, soap, 3, cashier=cashier)
    unpaid["payments"][0]["amount"] = "1.00"
    results = await send(client, till, sale(till, soap, 1, cashier=cashier), sale(till, ghost, 2, cashier=cashier), unpaid,
                         {"client_sale_id": "garbage-0001"})
    assert [r["result"] for r in results] == ["stored", "review", "review", "unreadable"]
    assert [r["issues"] for r in results[1:3]] == [["item_missing"], ["payments_differ"]]
    assert await count(db, OfflineSale) == 3 and await count(db, Bill) == 1


async def test_stock_goes_down_when_the_sale_arrives(client, db, till, branch, cashier):
    rice = await make_item(db, name="Rice", price="60.00", sold_by_weight=True, unit="kg")
    db.add(StockLevel(branch_id=branch.id, item_id=rice.id, quantity=Decimal("10"), is_tracked=True))
    await db.commit()
    await send(client, till, sale(till, rice, 1, cashier=cashier, quantity="0.750"))
    level = await db.scalar(select(StockLevel).execution_options(populate_existing=True))
    assert level.quantity == Decimal("9.250")


async def test_sales_are_taken_after_the_switches_go_off_or_the_business_is_locked(client, db, redis_client, till, owner, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    device = await db.scalar(select(Device))
    await client.patch(OFFLINE, json={"offline_allowed": False}, headers=auth_headers(owner))
    await client.patch(f"{DEVICES}/{device.id}", json={"offline_enabled": False}, headers=auth_headers(owner))
    assert (await send(client, till, sale(till, soap, 1, cashier=cashier)))[0]["issues"] == []
    org = await db.get(Organization, device_org(till))
    org.status = "suspended"
    await db.commit()
    await invalidate_entitlements(redis_client, org.id)
    assert (await client.get(PACK, headers=till["headers"])).status_code == 403
    assert (await send(client, till, sale(till, soap, 2, cashier=cashier)))[0]["result"] == "stored"


def device_org(till):
    return till["branch"].organization_id


async def test_a_sale_outside_the_permission_or_from_the_future_is_flagged(client, db, till, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    late = sale(till, soap, 1, cashier=cashier, sold_at=(utcnow() - timedelta(days=3)).isoformat())
    future = sale(till, soap, 2, cashier=cashier, sold_at=(utcnow() + timedelta(days=3)).isoformat())
    forged = sale(till, soap, 3, cashier=cashier, lease="not-a-lease")
    results = await send(client, till, late, future, forged)
    assert [r["issues"] for r in results] == [["outside_permission"], ["clock_wrong", "outside_permission"], ["outside_permission"]]
    today = business_date(till["branch"].timezone)
    assert sorted(await db.scalars(select(Bill.business_date))) == [today - timedelta(days=3), today, today]


async def test_cash_that_missed_the_count_is_flagged_on_its_own_day(client, db, till, manager, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    await factories_shift(db, till["branch"], manager)
    cash = sale(till, soap, 1, cashier=cashier, sold_at=(utcnow() - timedelta(hours=1)).isoformat())
    upi = sale(till, soap, 2, cashier=cashier, mode="upi", sold_at=(utcnow() - timedelta(hours=1)).isoformat())
    cash_result, upi_result = await send(client, till, cash, upi)
    assert "after_closing" in cash_result["issues"] and "after_closing" not in upi_result["issues"]


async def factories_shift(db, branch, user):
    from app.models import Shift
    db.add(Shift(user_id=user.id, branch_id=branch.id, start_time=utcnow() - timedelta(hours=8),
                 end_time=utcnow() - timedelta(minutes=5), status="closed"))
    await db.commit()


async def test_a_revoked_device_is_refused(client, db, till, manager, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    await revoke(client, manager, (await db.scalar(select(Device))).id)
    r = await client.post(SALES, json={"sales": [sale(till, soap, 1, cashier=cashier)]}, headers=till["headers"])
    assert r.status_code == 401 and r.json()["error"]["code"] == "device_revoked" and await count(db, OfflineSale) == 0


async def test_another_business_cannot_sell_our_items_or_see_our_sales(client, db, till, cashier):
    org, theirs = await other_business(db)
    their_owner = await factories.make_staff(db, theirs, role="owner", pin="7001", username="their_owner")
    soap = await make_item(db, name="Soap", price="35.00")
    await send(client, till, {**sale(till, soap, 1, cashier=cashier), "lines": [{**sale(till, soap)["lines"][0], "unit_price": "30.00"}]})
    [mine] = await db.scalars(select(OfflineSale))
    assert (await client.get(SALES, headers=auth_headers(their_owner))).json() == []
    r = await client.post(f"{SALES}/{mine.id}/resolve", json={"note": "not mine"}, headers=auth_headers(their_owner))
    assert r.status_code == 404

    device = await link(client, their_owner, theirs, "their-1")
    row = await record(db, "their-1")
    row.series_letter = "A"
    await db.commit()
    body = sale({**till, "branch": theirs, "letter": "A"}, soap, 1)
    r = await client.post(SALES, json={"sales": [body]}, headers=device)
    assert r.json()[0]["result"] == "review" and r.json()[0]["issues"][0] == "item_missing"


async def test_the_owner_works_through_the_list(client, db, till, manager, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    await send(client, till, sale(till, soap, 1, cashier=cashier), sale(till, soap, 2))
    [flagged] = (await client.get(SALES, headers=auth_headers(manager))).json()
    assert flagged["issues"] == ["cashier_unknown"] and flagged["payload"]["lines"][0]["name"] == "Soap"
    assert "lease" not in flagged["payload"]
    assert len((await client.get(SALES, params={"attention": False}, headers=auth_headers(manager))).json()) == 2
    assert (await client.get(SALES, headers=auth_headers(cashier))).status_code == 403
    done = await client.post(f"{SALES}/{flagged['id']}/resolve", json={"note": "It was Asha"}, headers=auth_headers(manager))
    assert done.status_code == 200 and done.json()["resolution"] == "It was Asha"
    assert (await client.get(SALES, headers=auth_headers(manager))).json() == []
    again = await client.post(f"{SALES}/{flagged['id']}/resolve", json={"note": "again"}, headers=auth_headers(manager))
    assert again.status_code == 409


async def test_the_pack_carries_the_bill_details_and_the_last_number(client, db, till, branch, cashier):
    soap = await make_item(db, name="Soap", price="35.00")
    first = (await client.get(PACK, headers=till["headers"])).json()
    assert first["branch_code"] == branch.code and first["last_number"] == 0
    await send(client, till, sale(till, soap, 7, cashier=cashier))
    assert (await client.get(PACK, headers=till["headers"])).json()["last_number"] == 7
