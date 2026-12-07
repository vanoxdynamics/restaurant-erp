"""Hardware shops: the day report."""

import pytest

from tests.factories import auth_headers, idem
from tests.modules.hardware_helpers import H, cable, category, make_shop


@pytest.fixture
async def shop(db, redis_client):
    return await make_shop(db, redis_client)


async def test_estimates_made_still_counts_one_that_became_a_sale(client, shop):
    cat = await category(client, shop["owner"])
    wire = await cable(client, shop["owner"], cat["id"])
    made = []
    for _ in range(3):
        r = await client.post(f"{H}/estimates", json={"lines": [{"product_id": wire["id"], "quantity": "2"}]},
                              headers=idem(shop["owner"]))
        assert r.status_code == 201, r.text
        made.append(r.json()["id"])

    # One stays open, one becomes a sale, one is cancelled.
    r = await client.post(f"{H}/estimates/{made[1]}/convert", json={}, headers=auth_headers(shop["owner"]))
    assert r.status_code == 200, r.text
    r = await client.post(f"{H}/estimates/{made[2]}/cancel", headers=auth_headers(shop["owner"]))
    assert r.status_code == 200, r.text

    r = await client.get(f"{H}/reports/day", headers=auth_headers(shop["owner"]))
    assert r.status_code == 200, r.text
    assert r.json()["estimates_created"] == 2
