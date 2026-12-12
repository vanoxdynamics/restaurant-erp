"""
What the platform console reads about access: the subscriber list's access filters, checked against the entitlement gate
itself, and what a switched-off business would have once it is enabled again.
"""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import delete, select, update

from app.core.config import settings
from app.core.entitlements import BLOCKED, FULL, ORGANIZATION_REASONS, READ_ONLY, compute_entitlements
from app.models import Organization, Subscription
from tests.platform_helpers import P, create_org, make_plan, now, operator

VIEWS = ("ending_soon", "in_grace", "locked", "no_end_date")


def day(n: float):
    return now() + timedelta(days=n)


def cases():
    """slug -> (organization fields, subscription fields or None for no subscription, the views it belongs in)."""
    return {
        "far-end": ({}, {"current_period_end": day(60)}, set()),
        "ends-in-6d": ({}, {"current_period_end": day(6)}, {"ending_soon"}),
        "ends-in-8d": ({}, {"current_period_end": day(8)}, set()),
        "leaving-in-3d": ({}, {"current_period_end": day(3), "cancel_at_period_end": True}, {"ending_soon"}),
        "left-yesterday": ({}, {"current_period_end": day(-1), "cancel_at_period_end": True}, {"locked"}),
        "default-grace": ({}, {"current_period_end": day(-6)}, {"in_grace"}),
        "past-default": ({}, {"current_period_end": day(-8)}, {"locked"}),
        "own-grace-30": ({}, {"current_period_end": day(-20), "grace_days": 30}, {"in_grace"}),
        "own-grace-0": ({}, {"current_period_end": day(-1), "grace_days": 0}, {"locked"}),
        "one-off-grace": ({}, {"current_period_end": day(-40), "grace_days": 0, "grace_until": day(2)}, {"in_grace"}),
        "no-end": ({}, {"current_period_end": None}, {"no_end_date"}),
        "trial-in-2d": ({}, {"status": "trialing", "trial_ends_at": day(2), "current_period_end": day(2)}, {"ending_soon"}),
        "trial-over": ({}, {"status": "trialing", "trial_ends_at": day(-1), "current_period_end": day(-1)}, {"locked"}),
        "marked-expired": ({}, {"status": "expired", "current_period_end": day(-30)}, {"locked"}),
        "sub-cancelled": ({}, {"status": "cancelled", "current_period_end": day(20)}, {"locked"}),
        "sub-paused": ({}, {"status": "paused", "current_period_end": day(20)}, {"locked"}),
        "no-sub": ({}, None, {"locked"}),
        # The operator's switch, not the subscription, keeps these out: they are found by status.
        "suspended-past": ({"status": "suspended"}, {"current_period_end": day(-30)}, set()),
        "suspended-grace": ({"status": "suspended"}, {"current_period_end": day(-1)}, set()),
        "suspended-no-end": ({"status": "suspended"}, {"current_period_end": None}, set()),
        "org-cancelled": ({"status": "cancelled"}, {"current_period_end": day(3)}, set()),
    }


@pytest.fixture
async def ops(client, db):
    headers, _ = await operator(client, db)
    return headers


@pytest.fixture
async def pro(db):
    return await make_plan(db, "pro")


async def put(db, org_id, org_fields, sub_fields) -> None:
    if org_fields:
        await db.execute(update(Organization).where(Organization.id == org_id).values(**org_fields))
    if sub_fields is None:
        await db.execute(delete(Subscription).where(Subscription.organization_id == org_id))
    else:
        await db.execute(update(Subscription).where(Subscription.organization_id == org_id).values(**sub_fields))
    await db.commit()


async def add_org(db, plan, slug, org_fields, sub_fields) -> uuid.UUID:
    org = Organization(name=slug, slug=slug, status="active")
    db.add(org)
    await db.flush()
    db.add(Subscription(organization_id=org.id, plan_id=plan.id, billing_term="monthly", status="active", price_amount=100))
    await db.commit()
    await put(db, org.id, org_fields, sub_fields)
    return org.id


async def listed(client, ops, **params):
    r = await client.get(f"{P}/organizations", params=params, headers=ops)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.parametrize("hard_lock", [False, True])
async def test_access_filters_agree_with_the_gate(client, db, ops, pro, monkeypatch, hard_lock):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", hard_lock)
    monkeypatch.setattr(settings, "SUBSCRIPTION_GRACE_DAYS", 7)
    table = cases()
    ids = {slug: await add_org(db, pro, slug, org_fields, sub_fields) for slug, (org_fields, sub_fields, _) in table.items()}

    for view in VIEWS:
        page = await listed(client, ops, access_state=view, limit=200)
        expected = {slug for slug, (_, _, views) in table.items() if view in views}
        assert {o["slug"] for o in page["items"]} == expected, view
        assert page["total"] == len(expected), view

    db.expire_all()
    for row in (await listed(client, ops, limit=200))["items"]:  # every row says what the gate says
        ent = await compute_entitlements(db, ids[row["slug"]])
        assert (row["access"], row["block_reason"]) == (ent.access, ent.block_reason), row["slug"]
        assert row["access_ends_at"] == (ent.access_ends_at.isoformat().replace("+00:00", "Z") if ent.access_ends_at else None)
        views = table[row["slug"]][2]
        assert ("in_grace" in views) == (ent.access == FULL and ent.grace_until is not None), row["slug"]
        ended = ent.access in (READ_ONLY, BLOCKED) and ent.block_reason not in ORGANIZATION_REASONS
        assert ("locked" in views) == ended, row["slug"]
        if ended:
            assert ent.access == (BLOCKED if hard_lock else READ_ONLY)


async def test_access_filter_pages_and_combines_with_the_others(client, db, ops, pro):
    for i in range(3):
        await add_org(db, pro, f"lapsed-{i}", {}, {"current_period_end": day(-30)})
    await add_org(db, pro, "lapsed-yearly", {}, {"current_period_end": day(-30), "billing_term": "yearly"})
    first = await listed(client, ops, access_state="locked", limit=3)
    second = await listed(client, ops, access_state="locked", limit=3, offset=3)
    assert (first["total"], len(first["items"]), len(second["items"])) == (4, 3, 1)
    assert len({o["id"] for o in first["items"] + second["items"]}) == 4
    assert [o["slug"] for o in (await listed(client, ops, access_state="locked", term="yearly"))["items"]] == ["lapsed-yearly"]
    assert (await listed(client, ops, access_state="locked", q="nobody"))["total"] == 0
    r = await client.get(f"{P}/organizations", params={"access_state": "open"}, headers=ops)
    assert r.status_code == 422


@pytest.mark.parametrize("hard_lock, ended_access", [(False, READ_ONLY), (True, BLOCKED)])
async def test_a_suspended_business_shows_what_enabling_it_would_give(client, db, ops, pro, monkeypatch, hard_lock, ended_access):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", hard_lock)
    monkeypatch.setattr(settings, "SUBSCRIPTION_GRACE_DAYS", 9)
    org = await create_org(client, ops, pro, start="active", key="when-enabled-1")
    assert org["when_enabled"] is None and org["default_grace_days"] == 9
    url = f"{P}/organizations/{org['id']}"
    r = await client.post(f"{url}/suspend", json={"reason": "unpaid"}, headers=ops)
    assert r.status_code == 200 and r.json()["access"] == BLOCKED and r.json()["block_reason"] == "suspended"
    assert r.json()["when_enabled"]["access"] == FULL and r.json()["when_enabled"]["block_reason"] is None

    await put(db, uuid.UUID(org["id"]), {}, {"current_period_end": day(-30)})
    promised = (await client.get(url, headers=ops)).json()["when_enabled"]
    assert (promised["access"], promised["block_reason"]) == (ended_access, "subscription_expired")
    after = (await client.post(f"{url}/reinstate", json={"reason": "paid"}, headers=ops)).json()
    assert {k: after[k] for k in promised} == promised and after["when_enabled"] is None  # exactly as announced


async def test_list_has_no_access_filter_by_default(client, db, ops, pro):
    await add_org(db, pro, "any-one", {}, {"current_period_end": day(-30)})
    assert (await listed(client, ops))["total"] == len((await db.scalars(select(Organization.id))).all())
