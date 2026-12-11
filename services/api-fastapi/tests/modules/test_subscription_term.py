"""
Setting a subscription's term from the console: exact end or added time, grace and auto-renew, with the controls around
moving an end earlier or removing it. Also: time is only ever added by an operator or by real money (G9), and moving an end
never leaves a stale renewal invoice behind (G10).
"""

import uuid
from datetime import datetime, timedelta
from decimal import Decimal

import pytest
from dateutil.relativedelta import relativedelta
from sqlalchemy import func, select, update

from app.core.config import settings
from app.core.entitlements import BLOCKED, FULL, compute_entitlements, invalidate_entitlements
from app.models import Invoice, Organization, PlatformAlert, PlatformAuditLog, Subscription, SubscriptionEvent
from app.modules.platform.billing_service import run_billing_sweep
from tests.flows import API
from tests.platform_helpers import P, create_org, get_sub, idem, make_plan, now, operator, org_body, tenant_login


@pytest.fixture
async def ops(client, db):
    headers, _ = await operator(client, db)
    return headers


@pytest.fixture
async def pro(db):
    return await make_plan(db, "pro")


@pytest.fixture
async def org(client, ops, pro):
    return await create_org(client, ops, pro, start="active", key="term-org-01")


def term_url(org) -> str:
    return f"{P}/organizations/{org['id']}/subscription/term"


def open_url(org) -> str:
    return f"{P}/organizations/{org['id']}/subscription/open-ended"


async def set_term(client, headers, org, db, key, **body):
    if "version" not in body:
        body["version"] = (await get_sub(db, org["id"])).version
    body.setdefault("reason", "agreed with the customer")
    return await client.put(term_url(org), json=body, headers={**headers, **idem(key)})


async def alerts(db, kind):
    db.expire_all()
    return (await db.scalars(select(PlatformAlert).where(PlatformAlert.kind == kind))).all()


async def audit_actions(db, org_id):
    db.expire_all()
    return (await db.scalars(select(PlatformAuditLog.action).where(PlatformAuditLog.target_id == str(org_id))
                             .order_by(PlatformAuditLog.seq))).all()


def uuid_of(org) -> uuid.UUID:
    return uuid.UUID(org["id"])


def end_of(r) -> datetime:
    return datetime.fromisoformat(r.json()["subscription"]["current_period_end"])


# --- setting the end --------------------------------------------------------------------------------------------------


async def test_an_exact_end_date_with_grace(client, db, ops, org):
    ends = (now() + timedelta(days=200)).replace(microsecond=0)
    r = await set_term(client, ops, org, db, "t-exact-1", ends_at=ends.isoformat(), grace_days=3)
    assert r.status_code == 200, r.text
    sub = await get_sub(db, org["id"])
    assert sub.current_period_end == ends and sub.grace_days == 3 and sub.auto_renew is False
    ent = await compute_entitlements(db, uuid_of(org))
    assert ent.access == FULL and ent.access_ends_at == ends + timedelta(days=3)


async def test_adding_months_counts_from_the_current_end(client, db, ops, org):
    before = (await get_sub(db, org["id"])).current_period_end
    r = await set_term(client, ops, org, db, "t-months-1", add={"unit": "months", "count": 3})
    assert r.status_code == 200, r.text
    assert (await get_sub(db, org["id"])).current_period_end == before + relativedelta(months=3)


async def test_adding_days_to_a_lapsed_subscription_counts_from_now(client, db, ops, org):
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(
        current_period_end=now() - timedelta(days=40), status="expired"))
    await db.commit()
    r = await set_term(client, ops, org, db, "t-days-1", add={"unit": "days", "count": 30})
    assert r.status_code == 200, r.text
    sub = await get_sub(db, org["id"])
    assert sub.status == "active" and 29 <= (sub.current_period_end - now()).days <= 30


async def test_a_trial_end_moves_with_it(client, db, ops, pro):
    org = await create_org(client, ops, pro, start="trial", key="term-trial-1")
    r = await set_term(client, ops, org, db, "t-trial-1", add={"unit": "days", "count": 10})
    assert r.status_code == 200, r.text
    sub = await get_sub(db, org["id"])
    assert sub.status == "trialing" and sub.trial_ends_at == sub.current_period_end


async def test_the_tenant_sees_the_change_at_once(client, db, ops, pro, redis_client, monkeypatch):
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", True)
    org = await create_org(client, ops, pro, start="active", key="term-cache-1")
    tenant = await tenant_login(client, org_body(pro))
    assert (await client.get(f"{API}/orders", headers=tenant)).status_code == 200  # warms the cache
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(
        current_period_end=now() - timedelta(days=30), status="expired"))
    await db.commit()
    await invalidate_entitlements(redis_client, uuid_of(org))
    assert (await client.get(f"{API}/orders", headers=tenant)).status_code == 403
    assert (await set_term(client, ops, org, db, "t-cache-1", add={"unit": "months", "count": 1})).status_code == 200
    assert (await client.get(f"{API}/orders", headers=tenant)).status_code == 200


async def test_every_change_writes_one_audit_row_and_one_event(client, db, ops, org):
    before = await audit_actions(db, org["id"])
    assert (await set_term(client, ops, org, db, "t-audit-1", add={"unit": "days", "count": 5})).status_code == 200
    after = await audit_actions(db, org["id"])
    assert after[len(before):] == ["subscription.set_term"]
    events = (await db.scalars(select(SubscriptionEvent).where(SubscriptionEvent.organization_id == uuid_of(org),
                                                               SubscriptionEvent.event_type == "term_set"))).all()
    assert len(events) == 1 and events[0].data["reason"] == "agreed with the customer"
    verify = await client.get(f"{P}/audit-logs/verify", headers=ops)
    assert verify.status_code == 200 and verify.json()["ok"] is True


@pytest.mark.parametrize("body", [
    {"ends_at": "2001-01-01T00:00:00+00:00"},                               # the past: use Suspend
    {"add": {"unit": "months", "count": 61}},                               # beyond five years
    {"ends_at": "2027-01-01T00:00:00+00:00", "add": {"unit": "days", "count": 1}},  # both
    {},                                                                     # neither
    {"ends_at": "2027-06-30T00:00:00"},                                     # no time zone
    {"add": {"unit": "days", "count": 5}, "grace_days": 61},
])
async def test_bad_terms_are_refused(client, db, ops, org, body):
    r = await set_term(client, ops, org, db, f"t-bad-{abs(hash(str(body)))}", **body)
    assert r.status_code == 422, r.text


async def test_within_the_next_hour_is_refused(client, db, ops, org):
    r = await set_term(client, ops, org, db, "t-soon-1", ends_at=(now() + timedelta(minutes=30)).isoformat())
    assert r.status_code == 422 and r.json()["error"]["code"] == "term_out_of_range"


async def test_a_stale_version_is_refused(client, db, ops, org):
    r = await set_term(client, ops, org, db, "t-stale-1", add={"unit": "days", "count": 5}, version=0)
    assert r.status_code == 409 and r.json()["error"]["code"] == "stale_version"


async def test_a_retry_with_the_same_key_is_not_applied_twice(client, db, ops, org):
    version = (await get_sub(db, org["id"])).version
    first = await set_term(client, ops, org, db, "t-idem-1", add={"unit": "days", "count": 5}, version=version)
    again = await set_term(client, ops, org, db, "t-idem-1", add={"unit": "days", "count": 5}, version=version)
    assert first.status_code == again.status_code == 200 and again.headers.get("Idempotent-Replay") == "true"
    assert end_of(first) == end_of(again) == (await get_sub(db, org["id"])).current_period_end


# --- who may, and the state rules -------------------------------------------------------------------------------------


@pytest.mark.parametrize("role", ["read_only", "support"])
async def test_only_money_roles_set_the_term(client, db, org, role):
    headers, _ = await operator(client, db, role=role)
    assert (await set_term(client, headers, org, db, f"t-role-{role}", add={"unit": "days", "count": 5})).status_code == 403


async def test_a_cancelled_subscription_is_restarted_with_activate(client, db, ops, org):
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(status="cancelled"))
    await db.commit()
    r = await set_term(client, ops, org, db, "t-cancelled-1", add={"unit": "days", "count": 5})
    assert r.status_code == 409 and r.json()["error"]["code"] == "use_activate"


async def test_a_cancelled_organization_is_refused(client, db, ops, org):
    await db.execute(update(Organization).where(Organization.id == uuid_of(org)).values(status="cancelled"))
    await db.commit()
    r = await set_term(client, ops, org, db, "t-orgcancel-1", add={"unit": "days", "count": 5})
    assert r.status_code == 409 and r.json()["error"]["code"] == "org_cancelled"


async def test_a_suspended_business_gets_its_date_but_stays_suspended(client, db, ops, org):
    assert (await client.post(f"{P}/organizations/{org['id']}/suspend", json={"reason": "unpaid invoice"},
                              headers=ops)).status_code == 200
    r = await set_term(client, ops, org, db, "t-susp-1", add={"unit": "months", "count": 2})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "suspended" and (await compute_entitlements(db, uuid_of(org))).access == BLOCKED


# --- moving the end earlier -------------------------------------------------------------------------------------------


async def test_shortening_needs_a_fresh_step_up(client, db, org):
    billing, _ = await operator(client, db, role="billing", stepped=False)
    earlier = (await get_sub(db, org["id"])).current_period_end - timedelta(days=10)
    r = await set_term(client, billing, org, db, "t-short-1", ends_at=earlier.isoformat())
    assert r.status_code == 403 and r.json()["error"]["code"] == "step_up_required"
    longer = await set_term(client, billing, org, db, "t-short-2", add={"unit": "days", "count": 10})
    assert longer.status_code == 200, longer.text  # adding time needs no step-up


async def test_shortening_with_step_up_applies_and_raises_an_alert(client, db, ops, org):
    earlier = ((await get_sub(db, org["id"])).current_period_end - timedelta(days=10)).replace(microsecond=0)
    r = await set_term(client, ops, org, db, "t-short-3", ends_at=earlier.isoformat())
    assert r.status_code == 200, r.text
    assert (await get_sub(db, org["id"])).current_period_end == earlier
    [alert] = await alerts(db, "subscription.shortened")
    assert alert.severity == "warning"


async def test_cutting_the_grace_is_a_shortening(client, db, org):
    billing, _ = await operator(client, db, role="billing", stepped=False)
    end = (await get_sub(db, org["id"])).current_period_end
    r = await set_term(client, billing, org, db, "t-grace-1", ends_at=end.isoformat(), grace_days=0)
    assert r.status_code == 403 and r.json()["error"]["code"] == "step_up_required"


async def test_giving_an_open_ended_subscription_an_end_is_a_shortening(client, db, org):
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(current_period_end=None))
    await db.commit()
    billing, _ = await operator(client, db, role="billing", stepped=False)
    r = await set_term(client, billing, org, db, "t-openend-1", add={"unit": "months", "count": 12})
    assert r.status_code == 403 and r.json()["error"]["code"] == "step_up_required"


async def test_shortening_waits_for_a_second_super_admin(client, db, org, monkeypatch):
    monkeypatch.setattr(settings, "PLATFORM_FOUR_EYES", True)
    a, _ = await operator(client, db, email="alice@example.com")
    b, bob = await operator(client, db, email="bob@example.com")
    end = (await get_sub(db, org["id"])).current_period_end
    earlier = (end - timedelta(days=10)).replace(microsecond=0)
    r = await set_term(client, a, org, db, "t-4eyes-1", ends_at=earlier.isoformat())
    assert r.status_code == 202, r.text
    approval = r.json()
    assert approval["status"] == "pending" and (await get_sub(db, org["id"])).current_period_end == end  # nothing yet
    done = await client.post(f"{P}/approvals/{approval['id']}/approve", json={}, headers=b)
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "executed" and done.json()["decided_by"] == bob.email
    assert (await get_sub(db, org["id"])).current_period_end == earlier


# --- removing the end -------------------------------------------------------------------------------------------------


async def test_only_a_stepped_up_super_admin_may_ask(client, db, org):
    body = {"reason": "lifetime deal signed", "version": (await get_sub(db, org["id"])).version}
    billing, _ = await operator(client, db, role="billing")
    assert (await client.post(open_url(org), json=body, headers=billing)).status_code == 403
    unstepped, _ = await operator(client, db, email="carol@example.com", stepped=False)
    r = await client.post(open_url(org), json=body, headers=unstepped)
    assert r.status_code == 403 and r.json()["error"]["code"] == "step_up_required"


async def test_the_only_super_admin_removes_the_end_with_a_critical_alert(client, db, ops, org):
    body = {"reason": "lifetime deal signed", "version": (await get_sub(db, org["id"])).version}
    r = await client.post(open_url(org), json=body, headers=ops)
    assert r.status_code == 200, r.text
    assert r.json()["access_ends_at"] is None and r.json()["subscription"]["current_period_end"] is None
    sub = await get_sub(db, org["id"])
    assert sub.current_period_end is None and sub.auto_renew is False and sub.status == "active"
    version = sub.version
    [alert] = await alerts(db, "subscription.open_ended")
    assert alert.severity == "critical"
    again = await client.post(open_url(org), json={**body, "version": version}, headers=ops)
    assert again.status_code == 409 and again.json()["error"]["code"] == "already_open_ended"


async def test_removing_the_end_always_waits_for_a_second_super_admin(client, db, org, monkeypatch):
    """Unlike other gated actions, this one needs a second super admin even with PLATFORM_FOUR_EYES off."""
    monkeypatch.setattr(settings, "PLATFORM_FOUR_EYES", False)
    a, _ = await operator(client, db, email="alice@example.com")
    b, _ = await operator(client, db, email="bob@example.com")
    body = {"reason": "lifetime deal signed", "version": (await get_sub(db, org["id"])).version}
    r = await client.post(open_url(org), json=body, headers=a)
    assert r.status_code == 202, r.text
    assert (await get_sub(db, org["id"])).current_period_end is not None
    assert (await client.post(f"{P}/approvals/{r.json()['id']}/approve", json={}, headers=b)).status_code == 200
    assert (await get_sub(db, org["id"])).current_period_end is None


async def test_the_console_reads_back_grace_and_the_lock_date(client, db, ops, org):
    ends = (now() + timedelta(days=90)).replace(microsecond=0)
    r = await set_term(client, ops, org, db, "t-read-1", ends_at=ends.isoformat(), grace_days=4)
    assert r.status_code == 200, r.text
    assert r.json()["subscription"]["grace_days"] == 4 and r.json()["block_reason"] is None
    assert datetime.fromisoformat(r.json()["access_ends_at"]) == ends + timedelta(days=4)


# --- the older /extend --------------------------------------------------------------------------------------------------


async def test_extend_keeps_auto_renew_and_its_own_audit_name(client, db, ops, org):
    sub = await get_sub(db, org["id"])
    assert sub.auto_renew is True
    end, version = sub.current_period_end, sub.version
    r = await client.post(f"{P}/organizations/{org['id']}/subscription/extend",
                          json={"days": 10, "reason": "goodwill", "version": version}, headers={**ops, **idem("ext-keep-1")})
    assert r.status_code == 200, r.text
    after = await get_sub(db, org["id"])
    assert after.auto_renew is True and after.current_period_end == end + timedelta(days=10)
    assert (await audit_actions(db, org["id"]))[-1] == "subscription.extend"


# --- no free self-renewal (G9) ------------------------------------------------------------------------------------------


async def make_free(db, org, **values):
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(
        price_amount=Decimal("0.00"), auto_renew=True, **values))
    await db.commit()


async def test_a_free_subscription_cannot_be_set_to_renew_itself(client, db, ops, org):
    await make_free(db, org)
    r = await set_term(client, ops, org, db, "t-free-1", add={"unit": "months", "count": 1}, auto_renew=True)
    assert r.status_code == 422 and r.json()["error"]["code"] == "free_cannot_auto_renew"


async def test_a_free_subscription_never_renews_itself_and_locks(db, org, redis_client, monkeypatch):
    """Even with auto_renew left on in the database, the sweep adds no time for nothing."""
    monkeypatch.setattr(settings, "SUBSCRIPTION_HARD_LOCK", True)
    await make_free(db, org, current_period_end=now() + timedelta(days=3))
    await run_billing_sweep(redis_client=redis_client, send=False)  # inside the invoice lead window
    count = await db.scalar(select(func.count()).select_from(Invoice).where(
        Invoice.organization_id == uuid_of(org), Invoice.kind == "renewal"))
    assert count == 0

    end = now() - timedelta(days=30)
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(current_period_end=end))
    await db.commit()
    await run_billing_sweep(redis_client=redis_client, send=False)
    sub = await get_sub(db, org["id"])
    assert sub.current_period_end == end and sub.status == "expired"
    assert await db.scalar(select(func.count()).select_from(Invoice).where(
        Invoice.organization_id == uuid_of(org), Invoice.kind == "renewal")) == 0
    assert (await compute_entitlements(db, uuid_of(org))).access == BLOCKED


async def test_a_priced_renewal_paid_from_credit_still_renews(db, org, redis_client):
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(
        credit_balance=Decimal("5000.00"), current_period_end=now() + timedelta(days=3)))
    await db.commit()
    before = (await get_sub(db, org["id"])).current_period_end
    await run_billing_sweep(redis_client=redis_client, send=False)
    assert (await get_sub(db, org["id"])).current_period_end > before  # the credit was real money


# --- stale renewal invoices (G10) ---------------------------------------------------------------------------------------


async def renewal_invoice(client, ops, org) -> dict:
    r = await client.post(f"{P}/organizations/{org['id']}/invoices/renewal", headers=ops)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "open"
    return r.json()


async def test_moving_the_end_voids_an_unpaid_renewal_invoice(client, db, ops, org):
    invoice = await renewal_invoice(client, ops, org)
    assert (await set_term(client, ops, org, db, "t-void-1", add={"unit": "months", "count": 2})).status_code == 200
    db.expire_all()
    row = await db.get(Invoice, uuid_of({"id": invoice["id"]}))
    assert row.status == "void" and row.void_reason == "term_changed"


async def test_a_partly_paid_renewal_invoice_blocks_the_move(client, db, ops, org):
    invoice = await renewal_invoice(client, ops, org)
    paid = await client.post(f"{P}/invoices/{invoice['id']}/payments", json={"amount": "100.00", "method": "cash"},
                             headers={**ops, **idem("t-part-pay-1")})
    assert paid.status_code in (200, 201), paid.text
    r = await set_term(client, ops, org, db, "t-part-1", add={"unit": "months", "count": 2})
    assert r.status_code == 409 and r.json()["error"]["code"] == "renewal_invoice_partially_paid"


# --- plan, term or price changes that end access earlier ---------------------------------------------------------------


def sub_url(org) -> str:
    return f"{P}/organizations/{org['id']}/subscription"


async def change(client, headers, org, db, key, **body):
    body.setdefault("version", (await get_sub(db, org["id"])).version)
    body.setdefault("reason", "customer asked to switch")
    return await client.put(sub_url(org), json=body, headers={**headers, **idem(key)})


@pytest.fixture
async def yearly(client, ops, pro):
    return await create_org(client, ops, pro, term="yearly", start="active", key="term-yearly-1")


async def test_a_downgrade_now_that_ends_access_earlier_needs_step_up(client, db, yearly):
    billing, _ = await operator(client, db, role="billing", stepped=False)
    end = (await get_sub(db, yearly["id"])).current_period_end
    r = await change(client, billing, yearly, db, "pc-down-1", billing_term="monthly", effective="now")
    assert r.status_code == 403 and r.json()["error"]["code"] == "step_up_required"
    assert (await get_sub(db, yearly["id"])).current_period_end == end  # nothing changed
    later = await change(client, billing, yearly, db, "pc-down-2", billing_term="monthly", effective="next_renewal")
    assert later.status_code == 200, later.text  # scheduled for the renewal: the end does not move


async def test_a_downgrade_now_with_step_up_applies_and_alerts(client, db, ops, yearly):
    r = await change(client, ops, yearly, db, "pc-down-3", billing_term="monthly", effective="now")
    assert r.status_code == 200, r.text
    sub = await get_sub(db, yearly["id"])
    assert sub.billing_term == "monthly" and sub.current_period_end < now() + timedelta(days=32)
    [alert] = await alerts(db, "subscription.shortened")
    assert "ends earlier" in alert.message


async def test_a_change_that_ends_access_later_needs_nothing_extra(client, db, org):
    billing, _ = await operator(client, db, role="billing", stepped=False)
    r = await change(client, billing, org, db, "pc-up-001", billing_term="yearly", effective="now")
    assert r.status_code == 200, r.text
    assert await alerts(db, "subscription.shortened") == []


async def test_a_first_end_for_an_open_ended_subscription_needs_step_up(client, db, org):
    await db.execute(update(Subscription).where(Subscription.organization_id == uuid_of(org)).values(current_period_end=None))
    await db.commit()
    billing, _ = await operator(client, db, role="billing", stepped=False)
    for key, effective in (("pc-open-1", "now"), ("pc-open-2", "next_renewal")):  # with no end, "next renewal" is now
        r = await change(client, billing, org, db, key, price_amount="500.00", effective=effective)
        assert r.status_code == 403 and r.json()["error"]["code"] == "step_up_required", (effective, r.text)
    assert (await get_sub(db, org["id"])).current_period_end is None


async def test_limits_and_auto_renew_alone_are_never_a_shortening(client, db, yearly):
    billing, _ = await operator(client, db, role="billing", stepped=False)
    r = await change(client, billing, yearly, db, "pc-limits-1", auto_renew=False, max_branches_override=3)
    assert r.status_code == 200, r.text


async def test_a_trial_plan_change_is_never_a_shortening(client, db, pro):
    org = await create_org(client, (await operator(client, db, email="t@example.com"))[0], pro, start="trial", key="pc-trial-0")
    billing, _ = await operator(client, db, role="billing", stepped=False)
    r = await change(client, billing, org, db, "pc-trial-1", billing_term="yearly", effective="now")
    assert r.status_code == 200, r.text


async def test_a_shortening_change_waits_for_a_second_super_admin(client, db, yearly, monkeypatch):
    monkeypatch.setattr(settings, "PLATFORM_FOUR_EYES", True)
    a, _ = await operator(client, db, email="alice@example.com")
    b, _ = await operator(client, db, email="bob@example.com")
    end = (await get_sub(db, yearly["id"])).current_period_end
    r = await change(client, a, yearly, db, "pc-4eyes-1", billing_term="monthly", effective="now")
    assert r.status_code == 202, r.text
    assert (await get_sub(db, yearly["id"])).current_period_end == end
    again = await change(client, a, yearly, db, "pc-4eyes-1", billing_term="monthly", effective="now")
    assert again.status_code == 202 and again.headers.get("Idempotent-Replay") == "true"  # one approval, not two
    done = await client.post(f"{P}/approvals/{r.json()['id']}/approve", json={}, headers=b)
    assert done.status_code == 200, done.text
    sub = await get_sub(db, yearly["id"])
    assert sub.billing_term == "monthly" and sub.current_period_end < end
