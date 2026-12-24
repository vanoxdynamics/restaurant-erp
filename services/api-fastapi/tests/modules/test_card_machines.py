"""
Card machines: each belongs to one branch and at most one person. Pine Labs payments go to the signed-in person's machine
and stay with it; Worldline reports are filed under the machine's person; owners and managers see them all in one list.
"""

import pytest

from app.core.config import settings
from app.modules.pinelabs_cloud import client as pl
from tests import factories
from tests.factories import auth_headers, idem
from tests.flows import API, bill, create_order, fire, line

TOKEN = "t" * 40
APPROVED = {"ResponseCode": 0, "ResponseMessage": "TXN APPROVED", "PlutusTransactionReferenceID": 77, "TransactionData": [
    {"Tag": "TID", "Value": "PL-TID-1"}, {"Tag": "RRN", "Value": "999"}, {"Tag": "ApprovalCode", "Value": "A1"}]}


@pytest.fixture(autouse=True)
def configured(monkeypatch):
    for name, value in (("PINELABS_MERCHANT_ID", "111"), ("PINELABS_SECURITY_TOKEN", "tok"), ("PINELABS_STORE_ID", "22"),
                        ("PINELABS_CLIENT_ID", "33"), ("WORLDLINE_PUSH_TOKEN", TOKEN), ("WORLDLINE_ALLOWED_IPS", []),
                        ("WORLDLINE_TERMINALS", {}), ("WORLDLINE_MERCHANTS", {})):
        monkeypatch.setattr(settings, name, value)


@pytest.fixture
def sent(monkeypatch):
    """Every body posted to Pine Labs; uploads are accepted and the status is approved."""
    bodies = []

    async def post(path, body, client=None):
        bodies.append((path, body))
        return {"ResponseCode": 0, "ResponseMessage": "OK", "PlutusTransactionReferenceID": 77} if path == pl.UPLOAD_PATH else APPROVED

    monkeypatch.setattr(pl, "_post", post)
    return bodies


async def add(client, user, branch, expect=201, **over):
    body = {"branch_id": str(branch.id), "provider": "pinelabs", "name": "Counter", "terminal_id": "500", "store_id": "22", **over}
    r = await client.post(f"{API}/card-machines", json=body, headers=auth_headers(user))
    assert r.status_code == expect, r.text
    return r.json()


async def charge(client, db, user, table):
    """Starts a card payment for a new bill and sends it; returns the payment and the answer."""
    item = await factories.make_menu_item(db, name="Thali", price="400.00")
    order = await create_order(client, user, table, items=[line(item)])
    await fire(client, user, order["id"])
    b = await bill(client, user, order["id"])
    r = await client.post(f"{API}/billing/bills/{b['id']}/terminal-payments",
                          json={"payment_mode": "card", "amount": str(b["grand_total"])}, headers=idem(user))
    payment = r.json()["payment"]
    return payment, await client.post(f"{API}/billing/payments/{payment['id']}/cloud/send", headers=auth_headers(user))


async def report(client, tid, rrn="1"):
    return await client.post(f"{API}/integrations/worldline/{TOKEN}/retailresponse",
                             json={"tid": tid, "amount": "50.00", "status": "success", "rrn": rrn, "mid": "M1"})


async def test_a_payment_goes_to_the_persons_own_machine_and_stays_there_after_relinking(client, db, branch, manager, cashier, table, sent):
    mine = await add(client, manager, branch, staff_id=str(cashier.id))
    await add(client, manager, branch, terminal_id="501", name="Bar")
    payment, r = await charge(client, db, cashier, table)
    assert r.status_code == 200, r.text
    assert (sent[0][1]["StoreID"], sent[0][1]["ClientID"]) == ("22", "500")

    r = await client.patch(f"{API}/card-machines/{mine['id']}", json={"staff_id": None}, headers=auth_headers(manager))
    assert r.json()["staff_id"] is None
    r = await client.post(f"{API}/billing/payments/{payment['id']}/cloud/check", headers=auth_headers(cashier))
    assert r.json()["state"] == "approved"
    assert sent[-1][1]["ClientId"] == "500"

    [row] = (await client.get(f"{API}/card-transactions", headers=auth_headers(manager))).json()["items"]
    assert (row["source"], row["status"], row["rrn"], row["terminal_id"], row["staff_name"]) == (
        "pinelabs", "success", "999", "PL-TID-1", cashier.full_name)
    assert row["bill_number"]


async def test_a_person_without_a_machine_uses_the_only_shared_one_but_never_someone_elses(client, db, branch, manager, cashier, table, table2, sent):
    machine = await add(client, manager, branch)
    _, r = await charge(client, db, cashier, table)
    assert r.status_code == 200 and sent[0][1]["ClientID"] == "500"

    await client.patch(f"{API}/card-machines/{machine['id']}", json={"staff_id": str(manager.id)}, headers=auth_headers(manager))
    before = len(sent)
    _, r = await charge(client, db, cashier, table2)
    assert r.status_code == 422 and r.json()["error"]["code"] == "card_machine_not_linked"
    assert len(sent) == before


async def test_a_retry_after_a_lost_answer_goes_to_the_same_machine(client, db, branch, manager, cashier, table, sent, monkeypatch):
    mine = await add(client, manager, branch, staff_id=str(cashier.id))
    answer, tried = pl._post, []

    async def lost(path, body, client=None):
        tried.append(body["ClientID"])
        raise pl.PineLabsError("Could not reach Pine Labs")

    monkeypatch.setattr(pl, "_post", lost)
    payment, r = await charge(client, db, cashier, table)
    assert r.json()["state"] == "unknown" and tried == ["500"]

    await client.patch(f"{API}/card-machines/{mine['id']}", json={"staff_id": None}, headers=auth_headers(manager))
    await add(client, manager, branch, terminal_id="501", staff_id=str(cashier.id))
    monkeypatch.setattr(pl, "_post", answer)
    r = await client.post(f"{API}/billing/payments/{payment['id']}/cloud/send", headers=auth_headers(cashier))
    assert r.json()["state"] == "pending" and sent[-1][1]["ClientID"] == "500"


async def test_a_branch_with_no_machine_uses_the_servers_default(client, db, branch, cashier, table, sent):
    _, r = await charge(client, db, cashier, table)
    assert r.status_code == 200 and sent[0][1]["ClientID"] == "33"


async def test_another_branchs_registered_machine_is_never_charged(client, db, branch, cashier, table, sent):
    other = await factories.make_branch(db, code="BLR2", name="Koramangala")
    boss = await factories.make_staff(db, other, role="manager", username="other-manager")
    await add(client, boss, other, terminal_id="33", store_id="22")
    _, r = await charge(client, db, cashier, table)
    assert r.status_code == 422 and r.json()["error"]["code"] == "card_machine_not_linked"
    assert sent == []


async def test_a_worldline_report_is_filed_under_the_machines_person_and_keeps_that_name(client, db, branch, manager, cashier):
    assert (await report(client, "TERM1")).status_code == 422
    machine = await add(client, manager, branch, provider="worldline", terminal_id="term1", store_id=None, staff_id=str(cashier.id))
    assert machine["terminal_id"] == "TERM1"
    assert (await report(client, "TERM1")).status_code == 200
    r = await client.delete(f"{API}/card-machines/{machine['id']}", headers=auth_headers(manager))
    assert r.status_code == 204
    [row] = (await client.get(f"{API}/card-transactions", headers=auth_headers(manager))).json()["items"]
    assert (row["source"], row["amount"], row["staff_name"], row["bill_number"]) == ("worldline_card", "50.00", cashier.full_name, None)


async def test_one_machine_has_one_person_and_one_person_one_machine(client, db, branch, manager, cashier):
    await add(client, manager, branch, staff_id=str(cashier.id))
    assert (await add(client, manager, branch, expect=409))["error"]["code"] == "machine_taken"
    r = await add(client, manager, branch, expect=409, terminal_id="501", staff_id=str(cashier.id))
    assert r["error"]["code"] == "staff_has_machine"
    # A machine from the other provider is a different device: allowed.
    await add(client, manager, branch, provider="worldline", terminal_id="T1", store_id=None, staff_id=str(cashier.id))
    await add(client, manager, branch, expect=422, terminal_id="502", store_id=None)


async def test_machines_are_managed_by_owners_and_managers_of_their_own_branch(client, db, branch, manager, cashier):
    await add(client, cashier, branch, expect=403)
    assert (await client.get(f"{API}/card-transactions", headers=auth_headers(cashier))).status_code == 403
    machine = await add(client, manager, branch)
    other = await factories.make_branch(db, code="BLR2", name="Koramangala")
    boss = await factories.make_staff(db, other, role="manager", username="other-manager")
    r = await client.patch(f"{API}/card-machines/{machine['id']}", json={"name": "Mine"}, headers=auth_headers(boss))
    assert r.status_code == 404
    assert (await client.get(f"{API}/card-machines", headers=auth_headers(boss))).json() == []
    # Linking someone from another branch is refused.
    r = await client.patch(f"{API}/card-machines/{machine['id']}", json={"staff_id": str(boss.id)}, headers=auth_headers(manager))
    assert r.status_code == 422 and r.json()["error"]["code"] == "staff_not_in_branch"


async def test_a_terminal_the_server_gave_to_another_branch_cannot_be_claimed(client, db, branch, manager, monkeypatch):
    other = await factories.make_branch(db, code="BLR2", name="Koramangala")
    monkeypatch.setattr(settings, "WORLDLINE_TERMINALS", {"TERM9": other.id})
    r = await add(client, manager, branch, expect=409, provider="worldline", terminal_id="TERM9", store_id=None)
    assert r["error"]["code"] == "machine_taken"


async def test_a_worldline_report_shows_the_bill_whose_keyed_payment_has_its_reference(client, db, branch, manager, cashier, table, table2):
    from app.models import WorldlineTransaction
    from sqlalchemy import update
    from tests import factories
    from tests.flows import bill, create_order, fire, line, pay

    await add(client, manager, branch, provider="worldline", terminal_id="term1", store_id=None, staff_id=str(cashier.id))
    item = await factories.make_menu_item(db, name="Dosa", price="100.00")
    order = await create_order(client, cashier, table, items=[line(item)])
    await fire(client, cashier, order["id"])
    b = await bill(client, cashier, order["id"])
    assert (await pay(client, cashier, b["id"], b["grand_total"], mode="card", reference="rrn12345")).status_code == 200
    assert (await report(client, "TERM1", rrn="RRN12345")).status_code == 200

    async def shown():
        rows = (await client.get(f"{API}/card-transactions?branch_id={branch.id}", headers=auth_headers(manager))).json()["items"]
        return next(r["bill_number"] for r in rows if r["source"] == "worldline_card")

    assert await shown() is None  # the amounts differ
    await db.execute(update(WorldlineTransaction).values(amount=b["grand_total"]))
    await db.commit()
    assert await shown() == b["bill_number"]

    async def sources(query):
        r = await client.get(f"{API}/card-transactions?branch_id={branch.id}{query}", headers=auth_headers(manager))
        return [t["source"] for t in r.json()["items"]]

    assert await sources("&provider=worldline") == ["worldline_card"]
    assert await sources("&provider=pinelabs") == []
