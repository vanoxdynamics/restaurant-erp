"""
Every way into a locked business is shut: password and PIN sign-in, the session itself, the pre-login device routes, the
offline lease and live sockets. Only the owner is told why and when; everyone else just hears the business is inactive.
"""

from datetime import datetime, timedelta, timezone

import pytest
import redis.asyncio as aioredis
from sqlalchemy import select
from starlette.websockets import WebSocketDisconnect

from app.core.config import settings
from app.core.entitlements import INACTIVE_MESSAGE, invalidate_entitlements
from app.models import Organization, Subscription
from app.modules.platform import billing_service
from app.modules.platform.billing_service import run_billing_sweep
from tests.factories import auth_headers, device_headers
from tests.flows import API
from tests.modules.test_offline_groundwork import LEASE, ROSTER, link, ready
from tests.test_realtime import _auth, realtime_router, ws_app  # noqa: F401  (ws_app is a fixture)

LOGIN = f"{API}/staff/auth/login"
PIN = f"{API}/staff/auth/pin"
DEVICE_BRANCH = f"{API}/staff/auth/device"
PASSWORD = "correct-horse-battery"
SUPPORT = "+91 80 4000 0000"


@pytest.fixture(autouse=True)
def hard_lock(monkeypatch):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", True)
    monkeypatch.setattr(settings, "SUBSCRIPTION_GRACE_DAYS", 7)
    monkeypatch.setattr(settings, "PLATFORM_SUPPORT_CONTACT", SUPPORT)


async def set_sub(db, org_id, redis_client, **fields) -> Subscription:
    sub = await db.scalar(select(Subscription).where(Subscription.organization_id == org_id)
                          .execution_options(populate_existing=True))
    for k, v in fields.items():
        setattr(sub, k, v)
    await db.commit()
    await invalidate_entitlements(redis_client, org_id)
    return sub


async def set_org(db, org_id, redis_client, status) -> None:
    org = await db.scalar(select(Organization).where(Organization.id == org_id).execution_options(populate_existing=True))
    org.status = status
    await db.commit()
    await invalidate_entitlements(redis_client, org_id)


async def lapse(db, org_id, redis_client) -> datetime:
    """End the subscription 10 days ago with 2 days of grace: locked since 8 days ago. Returns the lock instant."""
    end = datetime.now(timezone.utc) - timedelta(days=10)
    await set_sub(db, org_id, redis_client, current_period_end=end, grace_days=2)
    return end + timedelta(days=2)


def error(r) -> dict:
    assert r.status_code == 403, r.text
    return r.json()["error"]


def says_only_inactive(r, code="subscription_ended") -> bool:
    e = error(r)
    return e["code"] == code and e["details"] == {"reason": "inactive"} and e["message"] == INACTIVE_MESSAGE


# --- sign-in ----------------------------------------------------------------------------------------------------------


async def test_owner_sign_in_is_refused_with_the_date_and_whom_to_call(client, db, branch, owner, redis_client):
    locked_at = await lapse(db, branch.organization_id, redis_client)
    e = error(await client.post(LOGIN, json={"username": owner.username, "password": PASSWORD}))
    assert e["code"] == "subscription_ended" and e["details"]["reason"] == "subscription_expired"
    assert datetime.fromisoformat(e["details"]["ended_at"]) == locked_at
    assert e["details"]["support_contact"] == SUPPORT and f"{locked_at:%d %b %Y}" in e["message"]


async def test_staff_sign_in_is_refused_without_dates_or_reasons(client, db, branch, manager, cashier, redis_client):
    await lapse(db, branch.organization_id, redis_client)
    assert says_only_inactive(await client.post(LOGIN, json={"username": manager.username, "password": PASSWORD}))
    assert says_only_inactive(await client.post(PIN, json={"pin": "9002", "staff_id": str(cashier.id)},
                                                headers=device_headers(branch)))


async def test_a_suspended_business_cannot_sign_in(client, db, branch, owner, cashier, redis_client):
    await set_org(db, branch.organization_id, redis_client, "suspended")
    e = error(await client.post(LOGIN, json={"username": owner.username, "password": PASSWORD}))
    assert e["code"] == "organization_suspended"
    assert e["details"] == {"reason": "suspended", "support_contact": SUPPORT}
    assert says_only_inactive(await client.post(PIN, json={"pin": "9002", "staff_id": str(cashier.id)},
                                                headers=device_headers(branch)), code="organization_suspended")


async def test_a_wrong_password_says_nothing_about_the_business(client, db, branch, owner, redis_client):
    """Credentials are checked first: a locked business's wrong password reads exactly like an active one's."""
    active = await client.post(LOGIN, json={"username": owner.username, "password": "wrong-password-1"})
    await set_org(db, branch.organization_id, redis_client, "suspended")
    locked = await client.post(LOGIN, json={"username": owner.username, "password": "wrong-password-1"})
    assert active.status_code == locked.status_code == 401 and active.json() == locked.json()


async def test_sign_in_works_until_the_last_second_of_grace(client, db, branch, owner, redis_client):
    end = datetime.now(timezone.utc) - timedelta(days=1)
    await set_sub(db, branch.organization_id, redis_client, current_period_end=end, grace_days=2)
    r = await client.post(LOGIN, json={"username": owner.username, "password": PASSWORD})
    assert r.status_code == 200, r.text


async def test_flag_off_a_read_only_business_still_signs_in(client, db, branch, owner, cashier, redis_client, monkeypatch):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", False)
    await lapse(db, branch.organization_id, redis_client)
    assert (await client.post(LOGIN, json={"username": owner.username, "password": PASSWORD})).status_code == 200
    assert (await client.post(PIN, json={"pin": "9002", "staff_id": str(cashier.id)},
                              headers=device_headers(branch))).status_code == 200


# --- the session ------------------------------------------------------------------------------------------------------


async def test_mid_session_only_the_owner_hears_why(client, db, branch, owner, manager, redis_client):
    owner_headers, manager_headers = auth_headers(owner), auth_headers(manager)
    assert (await client.get(f"{API}/orders", headers=manager_headers)).status_code == 200
    locked_at = await lapse(db, branch.organization_id, redis_client)
    assert says_only_inactive(await client.get(f"{API}/orders", headers=manager_headers))
    e = error(await client.get(f"{API}/orders", headers=owner_headers))
    assert datetime.fromisoformat(e["details"]["ended_at"]) == locked_at and e["details"]["support_contact"] == SUPPORT


# --- devices ----------------------------------------------------------------------------------------------------------


async def test_a_locked_shops_tablet_no_longer_lists_staff(client, db, branch, manager, redis_client):
    device = await link(client, manager, branch)
    assert (await client.get(ROSTER, headers=device)).status_code == 200
    assert (await client.get(DEVICE_BRANCH, headers=device)).status_code == 200
    await lapse(db, branch.organization_id, redis_client)
    for url in (ROSTER, DEVICE_BRANCH):
        r = await client.get(url, headers=device)
        assert says_only_inactive(r), url
        assert manager.full_name not in r.text and branch.name not in r.text


async def test_a_read_only_shops_tablet_still_lists_staff(client, db, branch, manager, redis_client, monkeypatch):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", False)
    device = await link(client, manager, branch)
    await lapse(db, branch.organization_id, redis_client)
    assert (await client.get(ROSTER, headers=device)).status_code == 200


async def test_a_lease_never_outlives_the_business_access(client, db, branch, owner, manager, redis_client):
    device = await ready(client, db, owner, manager, branch)
    end = datetime.now(timezone.utc) + timedelta(hours=1)
    await set_sub(db, branch.organization_id, redis_client, current_period_end=end, grace_days=0)
    r = await client.post(LEASE, headers=device)
    assert r.status_code == 200, r.text
    expires = datetime.fromisoformat(r.json()["expires_at"])
    assert end - timedelta(minutes=1) <= expires <= end  # the business's hours would allow a full day

    await set_sub(db, branch.organization_id, redis_client, current_period_end=end - timedelta(hours=1), grace_days=1)
    expires = datetime.fromisoformat((await client.post(LEASE, headers=device)).json()["expires_at"])
    assert end + timedelta(hours=22, minutes=59) <= expires <= end + timedelta(hours=23)  # grace counts as access


async def test_no_lease_in_the_last_fifteen_minutes(client, db, branch, owner, manager, redis_client):
    device = await ready(client, db, owner, manager, branch)
    await set_sub(db, branch.organization_id, redis_client,
                  current_period_end=datetime.now(timezone.utc) + timedelta(minutes=10), grace_days=0)
    e = error(await client.post(LEASE, headers=device))
    assert e["code"] == "offline_not_allowed" and e["details"]["reason"] == "subscription_ending"


async def test_a_locked_business_gets_no_lease(client, db, branch, owner, manager, redis_client):
    device = await ready(client, db, owner, manager, branch)
    await lapse(db, branch.organization_id, redis_client)
    assert says_only_inactive(await client.post(LEASE, headers=device))


# --- live sockets -----------------------------------------------------------------------------------------------------


@pytest.fixture
async def own_redis():
    """A connection of its own: the socket tests' app runs on another event loop and must not share the pool."""
    client = aioredis.from_url(settings.REDIS_URL, decode_responses=True)
    try:
        yield client
    finally:
        await client.aclose()


async def test_a_locked_business_cannot_open_a_socket(ws_app, db, branch, waiter, own_redis):  # noqa: F811
    await lapse(db, branch.organization_id, own_redis)
    with ws_app.websocket_connect(f"/ws/branches/{branch.id}/orders") as ws:
        _auth(ws, waiter)
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_text()
    assert exc.value.code == 4403


async def test_an_open_socket_closes_at_the_next_ping_after_the_lock(ws_app, db, branch, waiter, own_redis, monkeypatch):  # noqa: F811
    """A subscription running out on its own has no console event: the ping check is what closes the socket."""
    monkeypatch.setattr(realtime_router, "PING_INTERVAL_SECONDS", 0.3)
    with ws_app.websocket_connect(f"/ws/branches/{branch.id}/orders") as ws:
        _auth(ws, waiter)
        assert ws.receive_json()["type"] == "ready"
        assert ws.receive_json() == {"type": "ping"}
        await lapse(db, branch.organization_id, own_redis)
        seen = ws.receive_json()
        while seen == {"type": "ping"}:  # a ping already on its way before the lock
            seen = ws.receive_json()
        assert seen == {"type": "access.revoked", "reason": "inactive"}  # no dates: any role may hold the socket
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_text()
    assert exc.value.code == 4403


async def test_the_sweep_revokes_access_when_it_locks_a_business(db, branch, redis_client, monkeypatch):
    calls = []
    real = billing_service.commit_and_notify

    async def recording(db_, redis_, org_ids, **kw):
        calls.append(kw.get("revoked", False))
        await real(db_, redis_, org_ids, **kw)

    monkeypatch.setattr(billing_service, "commit_and_notify", recording)
    await set_sub(db, branch.organization_id, redis_client,
                  current_period_end=datetime.now(timezone.utc) - timedelta(days=3), grace_days=1, auto_renew=False)
    await run_billing_sweep(redis_client=redis_client, send=False)
    assert calls == [True]


async def test_the_sweep_does_not_revoke_while_the_flag_is_off(db, branch, redis_client, monkeypatch):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", False)
    calls = []
    real = billing_service.commit_and_notify

    async def recording(db_, redis_, org_ids, **kw):
        calls.append(kw.get("revoked", False))
        await real(db_, redis_, org_ids, **kw)

    monkeypatch.setattr(billing_service, "commit_and_notify", recording)
    await set_sub(db, branch.organization_id, redis_client,
                  current_period_end=datetime.now(timezone.utc) - timedelta(days=3), grace_days=1, auto_renew=False)
    await run_billing_sweep(redis_client=redis_client, send=False)
    assert calls == [False]
