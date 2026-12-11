"""Hard lock: once a subscription has ended (past grace, trial over, paused, cancelled, missing) the business is blocked."""

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.core import entitlements as ent_module
from app.core.config import settings
from app.core.entitlements import BLOCKED, FULL, READ_ONLY, Entitlements, compute_entitlements, invalidate_entitlements
from app.models import Organization, Subscription
from app.modules.platform.billing_service import run_billing_sweep
from tests import factories
from tests.factories import auth_headers
from tests.flows import API

NOW = datetime(2027, 3, 1, 12, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def hard_lock(monkeypatch):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", True)
    monkeypatch.setattr(settings, "SUBSCRIPTION_GRACE_DAYS", 7)


@pytest.fixture
def frozen(monkeypatch):
    """Pin the entitlement clock; returns a setter so a test can move it."""
    state = {"now": NOW}
    monkeypatch.setattr(ent_module, "_now", lambda: state["now"])

    def move(to: datetime) -> None:
        state["now"] = to
    return move


@pytest.fixture
async def org(db):
    return await factories.make_org(db)


async def set_sub(db, org, redis_client=None, **fields) -> Subscription:
    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org.id))
    for k, v in fields.items():
        setattr(sub, k, v)
    await db.commit()
    if redis_client is not None:
        await invalidate_entitlements(redis_client, org.id)
    return sub


# --- the access table -------------------------------------------------------------------------------------------------


async def test_open_ended_subscription_is_full_with_no_end(db, org, frozen):
    ent = await compute_entitlements(db, org.id)
    assert ent.access == FULL and ent.block_reason is None and ent.access_ends_at is None


async def test_inside_the_period_access_ends_at_the_grace_end(db, org, frozen):
    end = NOW + timedelta(days=10)
    await set_sub(db, org, current_period_end=end)
    ent = await compute_entitlements(db, org.id)
    assert ent.access == FULL and ent.access_ends_at == end + timedelta(days=7)
    assert ent.valid_until == end  # status turns past_due at the period end: the cache must not outlive it


async def test_grace_then_hard_lock_at_the_exact_instant(db, org, frozen):
    end = NOW - timedelta(days=1)
    await set_sub(db, org, current_period_end=end, grace_days=3)
    lock_at = end + timedelta(days=3)

    frozen(lock_at - timedelta(seconds=1))
    ent = await compute_entitlements(db, org.id)
    assert ent.access == FULL and ent.subscription_status == "past_due"
    assert ent.grace_until == lock_at and ent.access_ends_at == lock_at and ent.valid_until == lock_at

    frozen(lock_at + timedelta(seconds=1))
    ent = await compute_entitlements(db, org.id)
    assert ent.access == BLOCKED and ent.block_reason == "subscription_expired"
    assert ent.subscription_status == "expired" and ent.access_ends_at == lock_at


async def test_zero_grace_days_locks_as_soon_as_the_period_ends(db, org, frozen):
    await set_sub(db, org, current_period_end=NOW - timedelta(seconds=1), grace_days=0)
    ent = await compute_entitlements(db, org.id)
    assert ent.access == BLOCKED and ent.block_reason == "subscription_expired"


async def test_explicit_grace_until_beats_grace_days(db, org, frozen):
    await set_sub(db, org, current_period_end=NOW - timedelta(days=20), grace_days=0, grace_until=NOW + timedelta(hours=1))
    ent = await compute_entitlements(db, org.id)
    assert ent.access == FULL and ent.access_ends_at == NOW + timedelta(hours=1)


async def test_cancel_at_period_end_gets_no_grace(db, org, frozen):
    await set_sub(db, org, current_period_end=NOW - timedelta(minutes=1), cancel_at_period_end=True)
    ent = await compute_entitlements(db, org.id)
    assert ent.access == BLOCKED and ent.block_reason == "subscription_expired"


async def test_trial_gets_no_grace(db, org, frozen):
    ends = NOW - timedelta(minutes=1)
    await set_sub(db, org, status="trialing", trial_ends_at=ends, grace_days=30)
    ent = await compute_entitlements(db, org.id)
    assert ent.access == BLOCKED and ent.block_reason == "trial_expired" and ent.access_ends_at == ends


async def test_running_trial_ends_at_its_end(db, org, frozen):
    ends = NOW + timedelta(days=2)
    await set_sub(db, org, status="trialing", trial_ends_at=ends)
    ent = await compute_entitlements(db, org.id)
    assert ent.access == FULL and ent.access_ends_at == ends


@pytest.mark.parametrize("status, reason", [
    ("paused", "paused"), ("cancelled", "subscription_cancelled"), ("expired", "subscription_expired"),
])
async def test_inactive_statuses_are_blocked(db, org, status, reason):
    await set_sub(db, org, status=status)
    ent = await compute_entitlements(db, org.id)
    assert ent.access == BLOCKED and ent.block_reason == reason


async def test_missing_subscription_is_blocked(db, org):
    await db.delete(await db.scalar(select(Subscription).where(Subscription.organization_id == org.id)))
    await db.commit()
    ent = await compute_entitlements(db, org.id)
    assert ent.access == BLOCKED and ent.block_reason == "no_subscription"


@pytest.mark.parametrize("org_status, reason", [("suspended", "suspended"), ("cancelled", "organization_cancelled")])
async def test_operator_switch_reasons(db, org, org_status, reason):
    row = await db.get(Organization, org.id)
    row.status = org_status
    await db.commit()
    ent = await compute_entitlements(db, org.id)
    assert ent.access == BLOCKED and ent.block_reason == reason


async def test_flag_off_keeps_ended_subscriptions_read_only(db, org, monkeypatch):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", False)
    await set_sub(db, org, current_period_end=datetime.now(timezone.utc) - timedelta(days=30))
    ent = await compute_entitlements(db, org.id)
    assert ent.access == READ_ONLY and ent.block_reason == "subscription_expired"


# --- what callers see -------------------------------------------------------------------------------------------------


async def test_ended_subscription_refuses_reads_and_writes(client, db, org, owner, branch, redis_client):
    headers = auth_headers(owner)
    assert (await client.get(f"{API}/orders", headers=headers)).status_code == 200  # warms the cache
    end = datetime.now(timezone.utc) - timedelta(days=10)
    await set_sub(db, org, redis_client, current_period_end=end, grace_days=2)
    for method, path in (("GET", f"{API}/orders"), ("GET", f"{API}/me/entitlements"),
                         ("POST", f"{API}/floor/branches/{branch.id}/floors")):
        r = await client.request(method, path, headers=headers, json={"name": "Floor 2"} if method == "POST" else None)
        assert r.status_code == 403, (path, r.text)
        error = r.json()["error"]
        assert error["code"] == "subscription_ended" and error["details"]["reason"] == "subscription_expired"
        assert datetime.fromisoformat(error["details"]["ended_at"]) == end + timedelta(days=2)


async def test_suspension_keeps_its_own_code(client, db, org, owner, redis_client):
    row = await db.get(Organization, org.id)
    row.status = "suspended"
    await db.commit()
    await invalidate_entitlements(redis_client, org.id)
    r = await client.get(f"{API}/orders", headers=auth_headers(owner))
    assert r.status_code == 403 and r.json()["error"]["code"] == "organization_suspended"
    assert r.json()["error"]["details"]["reason"] == "suspended"


async def test_cached_result_keeps_the_reason_and_end(db, org, frozen):
    await set_sub(db, org, current_period_end=NOW - timedelta(days=30))
    ent = await compute_entitlements(db, org.id)
    back = Entitlements.from_json(ent.to_json())
    assert back.block_reason == "subscription_expired" and back.access_ends_at == ent.access_ends_at


def test_cache_entries_written_before_this_change_still_load():
    old = ('{"organization_id": "x", "org_status": "active", "access": "full", "modules": ["pos"], '
           '"valid_until": null, "category": "restaurant", "settings": {}}')
    ent = Entitlements.from_json(old)
    assert ent.block_reason is None and ent.access_ends_at is None


# --- the billing sweep agrees with the gate ---------------------------------------------------------------------------


async def test_sweep_uses_the_business_grace_days(db, org, redis_client):
    end = datetime.now(timezone.utc) - timedelta(days=2)
    await set_sub(db, org, current_period_end=end, grace_days=1, auto_renew=False)
    await run_billing_sweep(redis_client=redis_client, send=False)
    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org.id)
                          .execution_options(populate_existing=True))
    assert sub.status == "expired"  # the platform default (7 days) would still be in grace
