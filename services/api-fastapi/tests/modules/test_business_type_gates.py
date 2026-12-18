"""
Each business uses only the ERP of its own type, on the server too: the restaurant and shop routes refuse other business types
with 404 `wrong_business_category`, as the dress-shop and hardware routes already do. Branches stay open to every business.
"""

import re
import uuid

import pytest

from app.core.auth import COUNTER_CATEGORIES, KITCHEN_CATEGORIES, SHOP_CATEGORIES
from app.modules.billing.router import router as billing_router
from app.modules.floor.router import router as floor_router
from app.modules.kots.router import router as kots_router
from app.modules.kots.station import router as station_router
from app.modules.orders.router import router as orders_router
from app.modules.retail.router import router as retail_router
from tests.factories import auth_headers, device_headers
from tests.modules.apparel_helpers import set_category

ALL = ["restaurant", "cafe", "grocery", "retail", "apparel", "hardware"]
KITCHEN = {c.value for c in KITCHEN_CATEGORIES}
COUNTER = {c.value for c in COUNTER_CATEGORIES}
SHOP = {c.value for c in SHOP_CATEGORIES}


def _routes(router, only=None):
    for route in router.routes:
        if only and not re.search(only, route.path):
            continue
        path = re.sub(r"\{[^}]+\}", str(uuid.uuid4()), route.path)
        for method in route.methods:
            yield method, f"/api/v1{path}"


GROUPS = [
    ("orders", list(_routes(orders_router)), COUNTER),
    ("billing", list(_routes(billing_router)), COUNTER),
    ("kots", list(_routes(kots_router)), KITCHEN),
    ("tables", list(_routes(floor_router, only=r"floors|tables")), KITCHEN),
    ("retail", list(_routes(retail_router)), SHOP),
]


async def _call(client, method, url, headers):
    return await client.request(method, url, json={} if method in ("POST", "PUT", "PATCH") else None,
                                params={"code": "x"}, headers={**headers, "X-Idempotency-Key": uuid.uuid4().hex})


def _refused(r) -> bool:
    return r.status_code == 404 and r.json().get("error", {}).get("code") == "wrong_business_category"


@pytest.mark.parametrize("category", ALL)
async def test_each_business_type_reaches_only_its_own_routes(client, db, redis_client, branch, owner, category):
    await set_category(db, redis_client, branch.organization_id, category)
    headers = auth_headers(owner)
    for name, routes, allowed in GROUPS:
        assert routes, name
        for method, url in routes:
            r = await _call(client, method, url, headers)
            if category in allowed:
                assert not _refused(r), (category, method, url, r.text)
            else:
                assert _refused(r), (category, method, url, r.status_code, r.text)


@pytest.mark.parametrize("category", ALL)
async def test_branches_stay_open_to_every_business_type(client, db, redis_client, branch, owner, category):
    await set_category(db, redis_client, branch.organization_id, category)
    r = await client.get("/api/v1/floor/branches", headers=auth_headers(owner))
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("category", ALL)
async def test_the_kitchen_print_station_is_for_kitchens_only(client, db, redis_client, branch, category):
    await set_category(db, redis_client, branch.organization_id, category)
    headers = device_headers(branch)
    for method, url in _routes(station_router):
        r = await _call(client, method, url, headers)
        assert _refused(r) == (category not in KITCHEN), (category, method, url, r.status_code, r.text)

