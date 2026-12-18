"""
The kitchen mode a restaurant or café runs in, chosen in the platform console:

    none    POS only: no KOTs, the counter bills what it sells
    print   KOTs printed at the counter and carried to the kitchen
    screen  KOTs on the kitchen display, one per prep station

The mode is derived from the `kitchen_tickets` setting and the `kds` module, and every kitchen rule (firing, kitchen accounts,
the kitchen's ticket list, waiters taking payment) follows the mode, never the module alone.
"""

import uuid

import pytest
from sqlalchemy import select, update

from app.core.business import kitchen_mode
from app.core.entitlements import Entitlements
from app.models import KOT, DiningTable, Order, Organization, OrganizationModule, PlatformAuditLog, SubscriptionEvent
from tests import factories
from tests.factories import auth_headers, idem
from tests.flows import API, bill, create_order, fire, line, pay
from tests.modules.test_business_categories import set_category
from tests.modules.test_kitchen_module import SCREEN, SLIP, set_modules
from tests.platform_helpers import P, create_org, make_plan, operator, org_body, tenant_login

# (kitchen_tickets, modules) for each mode; NONE_WITH_DISPLAY is the incoherent combination: no KOTs, but the plan still has
# the kitchen display. It must behave exactly like `none`.
MODES = {
    "screen": (True, SCREEN),
    "print": (True, SLIP),
    "none": (False, SLIP),
    "none_with_display": (False, SCREEN),
}


@pytest.fixture
def mode(db, redis_client, branch):
    """Put the test business in a category and a kitchen mode, the way the console would leave it."""
    async def switch(name: str, category: str = "restaurant"):
        tickets, modules = MODES[name]
        await set_category(db, redis_client, branch.organization_id, category, kitchen_tickets=tickets)
        await set_modules(db, redis_client, branch.organization_id, modules)
    return switch


async def entitlements(client, user) -> dict:
    r = await client.get(f"{API}/me/entitlements", headers=auth_headers(user))
    assert r.status_code == 200, r.text
    return r.json()


async def kots_of(db, order_id) -> list:
    return list((await db.scalars(select(KOT).where(KOT.order_id == order_id).execution_options(populate_existing=True))).all())


def error_code(r) -> str:
    return r.json()["error"]["code"]


# --- the derived mode --------------------------------------------------------------------------------------------------------


def test_the_mode_follows_kot_setting_then_kitchen_display():
    assert kitchen_mode(False, False) == kitchen_mode(False, True) == "none"
    assert kitchen_mode(True, False) == "print"
    assert kitchen_mode(True, True) == "screen"


def test_the_mode_is_computed_not_cached():
    """Entitlements cached in Redis before this field existed still give the right mode: it is never serialised."""
    ent = Entitlements(organization_id="o", org_status="active", access="full", modules=frozenset({"pos", "kds"}))
    assert "kitchen_mode" not in ent.to_json()
    assert Entitlements.from_json(ent.to_json()).kitchen_mode == "screen"


@pytest.mark.parametrize("category", ["restaurant", "cafe"])
@pytest.mark.parametrize("name, expected", [("screen", "screen"), ("print", "print"), ("none", "none"),
                                            ("none_with_display", "none")])
async def test_apps_are_told_the_mode(client, mode, cashier, category, name, expected):
    await mode(name, category)
    body = await entitlements(client, cashier)
    assert body["kitchen_mode"] == expected
    assert body["settings"]["kitchen_tickets"] is MODES[name][0]
    assert all(isinstance(v, bool) for v in body["settings"].values())  # the mode is not one of the boolean settings


async def test_a_shop_has_no_kitchen_mode(client, db, redis_client, branch, cashier):
    await set_category(db, redis_client, branch.organization_id, "grocery")
    assert (await entitlements(client, cashier))["kitchen_mode"] == "none"


# --- POS only ----------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["none", "none_with_display"])
async def test_pos_only_restaurant_bills_a_table_without_kots(client, db, mode, waiter, cashier, table, name):
    await mode(name)
    dal = await factories.make_menu_item(db, name="Dal", price="200.00")
    order = await create_order(client, waiter, table, items=[line(dal, 2)])

    r = await client.post(f"{API}/kots/fire", json={"order_id": order["id"]}, headers=idem(waiter))
    assert r.status_code == 409 and error_code(r) == "kitchen_tickets_off"

    b = await bill(client, cashier, order["id"])  # no "send it to the kitchen first"
    assert b["subtotal"] == "400.00"
    r = await pay(client, cashier, b["id"], b["grand_total"])
    assert r.status_code == 200 and r.json()["bill"]["status"] == "paid"
    assert await kots_of(db, order["id"]) == []
    assert (await db.get(DiningTable, table.id, populate_existing=True)).status == "vacant"  # paid: the table is free again


@pytest.mark.parametrize("name", ["none", "none_with_display"])
async def test_pos_only_has_no_kitchen_staff(client, db, mode, owner, branch, kitchen, waiter, name):
    await mode(name)
    r = await client.get(f"{API}/kots", headers=auth_headers(kitchen))
    assert r.status_code == 403 and error_code(r) == "kitchen_tickets_off"
    assert (await client.get(f"{API}/kots", headers=auth_headers(waiter))).status_code == 200  # the floor keeps its list
    body = {"username": "cook02", "full_name": "Chef Two", "role": "kitchen", "pin": "7778", "branch_id": str(branch.id)}
    r = await client.post(f"{API}/staff", json=body, headers=auth_headers(owner))
    assert r.status_code == 403 and error_code(r) == "kitchen_tickets_off"
    r = await client.patch(f"{API}/staff/{waiter.id}", json={"role": "kitchen"}, headers=auth_headers(owner))
    assert r.status_code == 403 and error_code(r) == "kitchen_tickets_off"


@pytest.mark.parametrize("name", ["none", "none_with_display"])
async def test_pos_only_waiter_takes_payment_like_on_paper(client, db, mode, waiter, table, name):
    await mode(name)
    tea = await factories.make_menu_item(db, name="Tea", price="20.00")
    order = await create_order(client, waiter, table, items=[line(tea)])
    b = await bill(client, waiter, order["id"])
    assert (await pay(client, waiter, b["id"], b["grand_total"])).status_code == 200
    assert (await client.get(f"{API}/staff/cash-day", headers=auth_headers(waiter))).status_code == 200


# --- printed KOTs and the kitchen display ------------------------------------------------------------------------------------


async def test_print_mode_sends_one_slip_to_the_counter_printer(client, db, mode, waiter, cashier, kitchen, table):
    await mode("print")
    curry = await factories.make_menu_item(db, name="Curry", station="kitchen")
    kebab = await factories.make_menu_item(db, name="Kebab", station="grill")
    order = await create_order(client, waiter, table, items=[line(curry), line(kebab)])
    [slip] = await fire(client, waiter, order["id"])
    assert slip["fulfilment"] == "slip" and len(slip["items"]) == 2  # one paper for the whole send
    queue = (await client.get(f"{API}/kots/print-queue", headers=auth_headers(cashier))).json()
    assert [k["id"] for k in queue] == [slip["id"]]
    r = await client.get(f"{API}/kots", headers=auth_headers(kitchen))
    assert r.status_code == 403 and error_code(r) == "module_disabled"
    assert (await client.post(f"{API}/billing/bills", json={"order_id": order["id"]}, headers=idem(waiter))).status_code == 201


async def test_screen_mode_sends_a_ticket_per_station_to_the_kitchen(client, db, mode, waiter, cashier, kitchen, table):
    await mode("screen")
    curry = await factories.make_menu_item(db, name="Curry", station="kitchen")
    kebab = await factories.make_menu_item(db, name="Kebab", station="grill")
    order = await create_order(client, waiter, table, items=[line(curry), line(kebab)])
    tickets = await fire(client, waiter, order["id"])
    assert sorted(t["station"] for t in tickets) == ["grill", "kitchen"] and {t["fulfilment"] for t in tickets} == {"screen"}
    seen = (await client.get(f"{API}/kots", headers=auth_headers(kitchen))).json()
    assert {k["id"] for k in seen} == {t["id"] for t in tickets}
    assert (await client.get(f"{API}/kots/print-queue", headers=auth_headers(cashier))).json() == []
    # The counter bills; the waiter does not (a kitchen-display business has a cashier).
    assert (await client.post(f"{API}/billing/bills", json={"order_id": order["id"]}, headers=idem(waiter))).status_code == 403


# --- cafés: billing a counter sale sends it to the kitchen in the café's mode ----------------------------------------------------


@pytest.mark.parametrize("name, fulfilment", [("none", None), ("none_with_display", None), ("print", "slip"), ("screen", "screen")])
async def test_cafe_counter_sale_in_each_mode(client, db, mode, cashier, kitchen, name, fulfilment):
    await mode(name, "cafe")
    latte = await factories.make_menu_item(db, name="Latte", price="180.00")
    order = await create_order(client, cashier, items=[line(latte)], order_type="counter_sale")
    b = await bill(client, cashier, order["id"])
    assert (await pay(client, cashier, b["id"], b["grand_total"])).status_code == 200
    kots = await kots_of(db, order["id"])
    if fulfilment is None:
        assert kots == []
        return
    assert [k.fulfilment for k in kots] == [fulfilment]
    queue = (await client.get(f"{API}/kots/print-queue", headers=auth_headers(cashier))).json()
    board = await client.get(f"{API}/kots", headers=auth_headers(kitchen))
    if fulfilment == "slip":
        assert [k["id"] for k in queue] == [str(kots[0].id)] and board.status_code == 403
    else:
        assert queue == [] and [k["id"] for k in board.json()] == [str(kots[0].id)]


# --- changing the mode mid-service ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("before", ["screen", "print"])
async def test_tickets_left_over_when_kots_are_switched_off_can_still_be_closed(client, db, mode, waiter, cashier, kitchen,
                                                                                manager, table, before):
    await mode(before)
    soup = await factories.make_menu_item(db, name="Soup")
    order = await create_order(client, waiter, table, items=[line(soup)])
    [ticket] = await fire(client, waiter, order["id"])

    await mode("none")
    assert (await client.patch(f"{API}/kots/{ticket['id']}/status", json={"status": "preparing"},
                               headers=auth_headers(manager))).status_code == 403  # no kitchen stages any more
    r = await client.patch(f"{API}/kots/{ticket['id']}/status", json={"status": "served"}, headers=auth_headers(waiter))
    assert r.status_code == 200 and r.json()["status"] == "served"  # not stranded: the floor closes it

    # What is added after the switch is billed with the rest, without a KOT.
    tea = await factories.make_menu_item(db, name="Tea", price="20.00")
    r = await client.post(f"{API}/orders/{order['id']}/items", json={"version": order["version"], "items": [line(tea)]},
                          headers=auth_headers(waiter))
    assert r.status_code in (200, 201), r.text
    b = await bill(client, cashier, order["id"])
    assert (await pay(client, cashier, b["id"], b["grand_total"])).status_code == 200
    assert len(await kots_of(db, order["id"])) == 1


@pytest.mark.parametrize("after", ["print", "none"])
async def test_a_ticket_left_on_the_kitchen_screen_is_cancelled_with_a_manager(client, db, mode, waiter, cashier, manager,
                                                                               table, after):
    await mode("screen")
    soup = await factories.make_menu_item(db, name="Soup")
    order = await create_order(client, waiter, table, items=[line(soup)])
    [ticket] = await fire(client, waiter, order["id"])
    assert ticket["fulfilment"] == "screen"

    await mode(after)
    # No kitchen screen is left to approve a cancel request: the floor cancels it on the spot with a manager's PIN.
    r = await client.post(f"{API}/kots/{ticket['id']}/void", json={"void_reason": "kitchen screen switched off", "approver_pin": "9001"},
                          headers=auth_headers(waiter))
    assert r.status_code == 200, r.text
    assert [k.status for k in await kots_of(db, order["id"])] == ["voided"]
    # It was never on paper, so no VOID slip waits for the counter printer.
    assert (await client.get(f"{API}/kots/print-queue", headers=auth_headers(cashier))).json() == []
    assert manager.id


async def test_turning_kots_back_on_sends_what_is_not_billed_yet(client, db, mode, waiter, table):
    await mode("none")
    dosa = await factories.make_menu_item(db, name="Dosa")
    order = await create_order(client, waiter, table, items=[line(dosa)])
    await mode("print")
    [slip] = await fire(client, waiter, order["id"])
    assert slip["fulfilment"] == "slip" and slip["items"][0]["item_name"] == "Dosa"


# --- the platform console -----------------------------------------------------------------------------------------------------


@pytest.fixture
async def ops(client, db):
    headers, _ = await operator(client, db)
    return headers


@pytest.fixture
async def with_display(db):
    return await make_plan(db, "kitchen", modules=("pos", "kds"))


@pytest.fixture
async def without_display(db):
    return await make_plan(db, "counter", modules=("pos",))


async def set_mode(client, headers, org_id, mode_, reason="Customer asked on the phone"):
    return await client.put(f"{P}/organizations/{org_id}/kitchen-mode", json={"mode": mode_, "reason": reason}, headers=headers)


def kds_state(detail) -> dict:
    return {m["key"]: m for m in detail["modules"]}["kds"]


async def test_console_switches_a_restaurant_through_every_mode(client, db, ops, with_display, events):
    org = await create_org(client, ops, with_display, start="active", key="km-000001")
    assert (org["kitchen_mode"], org["has_kitchen"]) == ("screen", True)
    tenant = await tenant_login(client, org_body(with_display))
    me = lambda: client.get(f"{API}/me/entitlements", headers=tenant)  # noqa: E731
    assert (await me()).json()["kitchen_mode"] == "screen"  # cached now: the switch must drop it

    r = await set_mode(client, ops, org["id"], "print")
    assert r.status_code == 200, r.text
    detail = r.json()
    assert detail["kitchen_mode"] == "print" and "kitchen_tickets" not in detail["settings_overrides"]
    assert kds_state(detail)["enabled"] is False and kds_state(detail)["override"]["enabled"] is False
    assert (await me()).json()["kitchen_mode"] == "print"
    assert any(e["type"] == "entitlements.changed" for e in events)

    r = await set_mode(client, ops, org["id"], "none")
    detail = r.json()
    assert detail["kitchen_mode"] == "none" and detail["settings_overrides"] == {"kitchen_tickets": False}
    assert detail["settings"]["kitchen_tickets"] is False
    assert (await me()).json()["kitchen_mode"] == "none"

    r = await set_mode(client, ops, org["id"], "screen")
    detail = r.json()
    assert detail["kitchen_mode"] == "screen" and detail["settings_overrides"] == {}
    assert kds_state(detail)["source"] == "plan" and kds_state(detail)["override"] is None  # back to the plan: nothing left over
    assert (await me()).json()["kitchen_mode"] == "screen"

    changes = (await db.scalars(select(SubscriptionEvent).where(SubscriptionEvent.event_type == "kitchen_mode_changed")
                                .order_by(SubscriptionEvent.created_at))).all()
    assert [(e.data["from"], e.data["to"]) for e in changes] == [("screen", "print"), ("print", "none"), ("none", "screen")]
    audit = (await db.scalars(select(PlatformAuditLog).where(PlatformAuditLog.action == "org.kitchen_mode"))).all()
    assert len(audit) == 3 and all(a.reason == "Customer asked on the phone" for a in audit)


async def test_console_grants_the_kitchen_display_when_the_plan_has_none(client, db, ops, without_display):
    org = await create_org(client, ops, without_display, start="active", key="km-000002")
    assert org["kitchen_mode"] == "print"
    detail = (await set_mode(client, ops, org["id"], "screen")).json()
    assert detail["kitchen_mode"] == "screen"
    assert kds_state(detail)["source"] == "override" and kds_state(detail)["override"]["expires_at"] is None
    detail = (await set_mode(client, ops, org["id"], "print")).json()
    assert detail["kitchen_mode"] == "print" and kds_state(detail)["override"] is None  # the plan says off already
    assert (await db.scalars(select(OrganizationModule))).all() == []


async def test_console_kitchen_mode_drives_the_tenant_apps(client, db, ops, without_display):
    """End to end: a POS-only restaurant refuses to fire and bills directly; back on paper, the KOT prints at the counter."""
    org = await create_org(client, ops, without_display, start="active", key="km-000003")
    tenant = await tenant_login(client, org_body(without_display))
    category = await factories.make_category(db, org=await db.get(Organization, org["id"]))
    item = await factories.make_menu_item(db, category=category, name="Thali", price="150.00")

    await set_mode(client, ops, org["id"], "none")
    r = await client.post(f"{API}/orders", json={"order_type": "takeaway", "items": [line(item)]},
                          headers={**tenant, "X-Idempotency-Key": "order-km-0001"})
    order = r.json()
    r = await client.post(f"{API}/kots/fire", json={"order_id": order["id"]}, headers={**tenant, "X-Idempotency-Key": "fire-km-0001"})
    assert r.status_code == 409 and error_code(r) == "kitchen_tickets_off"
    r = await client.post(f"{API}/billing/bills", json={"order_id": order["id"]}, headers={**tenant, "X-Idempotency-Key": "bill-km-0001"})
    assert r.status_code == 201, r.text

    await set_mode(client, ops, org["id"], "print")
    r = await client.post(f"{API}/orders", json={"order_type": "takeaway", "items": [line(item)]},
                          headers={**tenant, "X-Idempotency-Key": "order-km-0002"})
    r = await client.post(f"{API}/kots/fire", json={"order_id": r.json()["id"]}, headers={**tenant, "X-Idempotency-Key": "fire-km-0002"})
    assert r.status_code == 201 and [k["fulfilment"] for k in r.json()] == ["slip"]


async def test_console_switch_keeps_todays_queue_and_closes_older_screen_tickets(client, db, ops, with_display):
    """
    A café is paid before it cooks, so today's screen tickets of paid orders are the kitchen's live queue: switching away and
    back the same day brings them back. A paid order's ticket from an earlier day is stale, and the next switch closes it.
    """
    org = await create_org(client, ops, with_display, start="active", key="km-000009", category="cafe")
    assert org["kitchen_mode"] == "screen"
    tenant = await tenant_login(client, org_body(with_display))
    category = await factories.make_category(db, org=await db.get(Organization, org["id"]))
    item = await factories.make_menu_item(db, category=category, name="Masala Dosa", price="90.00")

    def h(key: str) -> dict:
        return {**tenant, "X-Idempotency-Key": f"{key}-km-close"}

    async def sale(n: int) -> str:
        order = (await client.post(f"{API}/orders", json={"order_type": "takeaway", "items": [line(item)]}, headers=h(f"order-{n}"))).json()
        r = await client.post(f"{API}/kots/fire", json={"order_id": order["id"]}, headers=h(f"fire-{n}"))
        assert r.status_code == 201 and [k["fulfilment"] for k in r.json()] == ["screen"], r.text
        return order["id"]

    paid, still_open = await sale(1), await sale(2)
    b = await client.post(f"{API}/billing/bills", json={"order_id": paid}, headers=h("bill-1"))
    assert b.status_code == 201, b.text
    r = await client.post(f"{API}/billing/bills/{b.json()['id']}/payments",
                          json={"payment_mode": "cash", "amount": b.json()["grand_total"]}, headers=h("pay-1"))
    assert r.status_code == 200, r.text

    await set_mode(client, ops, org["id"], "print")
    await set_mode(client, ops, org["id"], "screen")
    board = await client.get(f"{API}/kots", headers=tenant)
    assert board.status_code == 200 and sorted(k["order_id"] for k in board.json()) == sorted([paid, still_open])

    await db.execute(update(Order).where(Order.id == uuid.UUID(paid)).values(business_date=Order.business_date - 2))
    await db.commit()
    await set_mode(client, ops, org["id"], "print")
    assert [k.status for k in await kots_of(db, paid)] == ["served"]
    assert [k.status for k in await kots_of(db, still_open)] == ["queued"]  # an open order's: the floor marks it served

    audit = (await db.scalars(select(PlatformAuditLog).where(PlatformAuditLog.action == "org.kitchen_mode")
                              .order_by(PlatformAuditLog.created_at))).all()
    assert [a.after["tickets_closed"] for a in audit] == [0, 0, 1]


async def test_console_keeps_the_other_settings(client, db, ops, with_display):
    org = await create_org(client, ops, with_display, start="active", key="km-000004", category="cafe",
                           settings={"tokens": False, "table_service": True})
    assert org["has_kitchen"] is True
    detail = (await set_mode(client, ops, org["id"], "none")).json()
    assert detail["settings_overrides"] == {"tokens": False, "table_service": True, "kitchen_tickets": False}
    detail = (await set_mode(client, ops, org["id"], "print")).json()
    assert detail["settings_overrides"] == {"tokens": False, "table_service": True}


async def test_console_kitchen_mode_rules(client, db, ops, with_display):
    org = await create_org(client, ops, with_display, start="active", key="km-000005")
    url = f"{P}/organizations/{org['id']}/kitchen-mode"
    assert (await client.put(url, json={"mode": "print"}, headers=ops)).status_code == 422  # a reason is required
    assert (await client.put(url, json={"mode": "both", "reason": "x y z"}, headers=ops)).status_code == 422
    for role in ("support", "read_only"):
        headers, _ = await operator(client, db, role=role, email=f"{role}@kitchen.example")
        assert (await set_mode(client, headers, org["id"], "print")).status_code == 403, role
    billing, _ = await operator(client, db, role="billing", email="billing@kitchen.example")
    assert (await set_mode(client, billing, org["id"], "print")).status_code == 200

    # Choosing the mode it is already in writes nothing.
    before = await db.scalar(select(SubscriptionEvent.id).where(SubscriptionEvent.event_type == "kitchen_mode_changed").limit(1))
    assert (await set_mode(client, ops, org["id"], "print")).json()["kitchen_mode"] == "print"
    count = len((await db.scalars(select(SubscriptionEvent).where(SubscriptionEvent.event_type == "kitchen_mode_changed"))).all())
    assert before is not None and count == 1

    shop = await create_org(client, ops, with_display, start="active", key="km-000006", slug="corner-shop", category="grocery")
    assert shop["has_kitchen"] is False
    r = await set_mode(client, ops, shop["id"], "print")
    assert r.status_code == 422 and error_code(r) == "no_kitchen_for_business_type"
    assert (await set_mode(client, ops, "00000000-0000-0000-0000-000000000000", "print")).status_code == 404


async def test_console_cannot_choose_the_screen_while_the_display_is_off_for_everyone(client, db, ops, with_display):
    org = await create_org(client, ops, with_display, start="active", key="km-000007")
    await set_mode(client, ops, org["id"], "print")
    r = await client.patch(f"{P}/modules/kds", json={"enabled": False, "reason": "kitchen display outage"}, headers=ops)
    assert r.status_code == 204, r.text
    r = await set_mode(client, ops, org["id"], "screen")
    assert r.status_code == 409 and error_code(r) == "module_disabled_platform_wide"
    detail = (await client.get(f"{P}/organizations/{org['id']}", headers=ops)).json()
    assert detail["kitchen_mode"] == "print"
    assert (await set_mode(client, ops, org["id"], "none")).json()["kitchen_mode"] == "none"  # the other modes still work


async def test_console_shows_the_configured_mode_while_a_business_is_suspended(client, db, ops, with_display):
    org = await create_org(client, ops, with_display, start="active", key="km-000008")
    r = await client.post(f"{P}/organizations/{org['id']}/suspend", json={"reason": "unpaid invoices"}, headers=ops)
    assert r.status_code == 200, r.text
    assert r.json()["kitchen_mode"] == "screen"  # its entitlements are empty now, but the set-up is not
    assert (await set_mode(client, ops, org["id"], "none")).json()["kitchen_mode"] == "none"
