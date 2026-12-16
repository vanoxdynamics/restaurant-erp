"""A password set at onboarding is temporary: the owner must replace it before the API gives them anything else."""

from sqlalchemy import select

from app.models import AuditLog, Branch, StaffUser
from tests.factories import auth_headers, device_headers
from tests.flows import API
from tests.platform_helpers import P, idem, make_plan, operator, org_body

TEMP = "owner-password-1"
NEW = "a-much-better-password-9"
ANALYTICS = f"{API}/analytics/kpis/live"


async def _onboard(client, db, *, require):
    headers, _ = await operator(client, db)
    plan = await make_plan(db, "pro")
    body = org_body(plan)
    body["owner"]["require_password_change"] = require
    r = await client.post(f"{P}/organizations", json=body, headers={**headers, **idem("mcp-key-1")})
    assert r.status_code == 201, r.text
    body["org_id"] = r.json()["organization"]["id"]
    return body


async def _owner(db, body) -> StaffUser:
    return await db.scalar(select(StaffUser).where(StaffUser.username == body["owner"]["username"]))


async def _login(client, body, password=TEMP):
    return await client.post(f"{API}/staff/auth/login", json={"username": body["owner"]["username"], "password": password})


def _bearer(r):
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


async def test_temporary_password_blocks_the_api_until_changed(client, db):
    body = await _onboard(client, db, require=True)
    login = await _login(client, body)
    assert login.status_code == 200 and login.json()["must_change_password"] is True
    held = _bearer(login)

    blocked = await client.get(ANALYTICS, headers=held)
    assert blocked.status_code == 403 and blocked.json()["error"]["code"] == "password_change_required"
    me = await client.get(f"{API}/staff/me", headers=held)
    assert me.status_code == 200 and me.json()["must_change_password"] is True

    changed = await client.post(f"{API}/staff/auth/change-password", headers=held,
                                json={"current_password": TEMP, "new_password": NEW})
    assert changed.status_code == 200 and changed.json()["must_change_password"] is False

    assert (await client.get(ANALYTICS, headers=held)).status_code == 401  # the old session ended
    assert (await client.get(ANALYTICS, headers=_bearer(changed))).status_code != 403
    assert (await _login(client, body)).status_code == 401  # the temporary password no longer works
    again = await _login(client, body, NEW)
    assert again.status_code == 200 and again.json()["must_change_password"] is False


async def test_change_needs_the_current_password_and_a_different_one(client, db):
    body = await _onboard(client, db, require=True)
    held = _bearer(await _login(client, body))

    wrong = await client.post(f"{API}/staff/auth/change-password", headers=held,
                              json={"current_password": "not-the-password-1", "new_password": NEW})
    assert wrong.status_code == 401
    same = await client.post(f"{API}/staff/auth/change-password", headers=held,
                             json={"current_password": TEMP, "new_password": TEMP})
    assert same.status_code == 409
    short = await client.post(f"{API}/staff/auth/change-password", headers=held,
                              json={"current_password": TEMP, "new_password": "short"})
    assert short.status_code == 422


async def test_default_onboarding_does_not_hold_the_owner(client, db):
    body = await _onboard(client, db, require=False)
    login = await _login(client, body)
    assert login.json()["must_change_password"] is False
    assert (await client.get(ANALYTICS, headers=_bearer(login))).status_code != 403


async def test_a_pin_session_on_the_till_is_not_held(client, db):
    """The temporary thing is the password: the owner can still work the till by PIN, which cannot change a password."""
    body = await _onboard(client, db, require=True)
    owner = await _owner(db, body)
    branch = await db.scalar(select(Branch).where(Branch.organization_id == owner.organization_id))
    r = await client.post(f"{API}/staff/auth/pin", json={"pin": body["owner"]["pin"], "staff_id": str(owner.id)},
                          headers=device_headers(branch))
    assert r.status_code == 200, r.text
    pin_view = await client.get(f"{API}/staff/shifts/current", headers=_bearer(r))
    assert pin_view.status_code != 401 and pin_view.json().get("error", {}).get("code") != "password_change_required"
    # A password session on the same account is still held.
    held = await client.get(f"{API}/staff/shifts/current", headers=_bearer(await _login(client, body)))
    assert held.status_code == 403 and held.json()["error"]["code"] == "password_change_required"


# --- getting a locked-out person back in -------------------------------------------------------------------------------


async def test_console_resets_a_forgotten_owner_password(client, db, redis_client):
    body = await _onboard(client, db, require=False)
    old_session = _bearer(await _login(client, body))
    # The owner locked their username out guessing (from elsewhere: the per-IP count is not the reset's to lift).
    await redis_client.set(f"login:pwd-user:{body['owner']['username']}", 5, ex=300)
    assert (await _login(client, body)).status_code == 429

    headers, _ = await operator(client, db, role="support", email="support@platform.example")
    r = await client.post(f"{P}/organizations/{body['org_id']}/owner-password-reset", headers=headers,
                          json={"reason": "Ticket 4411: owner forgot password"})
    assert r.status_code == 200, r.text
    temporary = r.json()["temporary_password"]
    assert r.json()["username"] == body["owner"]["username"] and len(temporary) >= 10

    assert (await client.get(ANALYTICS, headers=old_session)).status_code == 401  # their sessions ended
    assert (await _login(client, body)).status_code == 401  # the old password is gone
    login = await _login(client, body, temporary)  # and the lockout was lifted
    assert login.status_code == 200 and login.json()["must_change_password"] is True
    changed = await client.post(f"{API}/staff/auth/change-password", headers=_bearer(login),
                                json={"current_password": temporary, "new_password": NEW})
    assert changed.status_code == 200


async def test_console_owner_reset_needs_support_and_a_fresh_step_up(client, db):
    body = await _onboard(client, db, require=False)
    url = f"{P}/organizations/{body['org_id']}/owner-password-reset"
    payload = {"reason": "Ticket 4411: owner forgot password"}
    billing, _ = await operator(client, db, role="billing", email="billing@platform.example")
    assert (await client.post(url, headers=billing, json=payload)).status_code == 403
    stale, _ = await operator(client, db, role="support", stepped=False, email="support2@platform.example")
    r = await client.post(url, headers=stale, json=payload)
    assert r.status_code == 403 and r.json()["error"]["code"] == "step_up_required"


async def test_owner_resets_a_managers_password(client, db, branch, owner, manager, waiter):
    url = f"{API}/staff/{manager.id}/reset-password"
    old_session = auth_headers(manager)
    assert (await client.post(url, headers=auth_headers(owner, "pin"))).status_code == 403  # needs a password session
    assert (await client.post(url, headers=auth_headers(waiter))).status_code == 403

    r = await client.post(url, headers=auth_headers(owner))
    assert r.status_code == 200, r.text
    temporary = r.json()["temporary_password"]
    assert (await client.get(f"{API}/staff/me", headers=old_session)).status_code == 401
    login = await client.post(f"{API}/staff/auth/login", json={"username": manager.username, "password": temporary})
    assert login.status_code == 200 and login.json()["must_change_password"] is True
    assert await db.scalar(select(AuditLog).where(AuditLog.action_type == "password_reset"))


async def test_a_manager_cannot_reset_an_equal_or_their_own_password(client, db, branch, owner, manager):
    assert (await client.post(f"{API}/staff/{owner.id}/reset-password", headers=auth_headers(manager))).status_code == 403
    own = await client.post(f"{API}/staff/{manager.id}/reset-password", headers=auth_headers(manager))
    assert own.status_code == 409 and own.json()["error"]["code"] == "use_change_password"
