"""The till prints offline bills with its own copy of the GST and layout rules; this file of samples keeps the two the same."""

import json

from scripts.offline_sample_bills import FILE, as_text


def test_the_tills_sample_bills_still_match_the_server():
    assert json.loads(FILE.read_text(encoding="utf-8")) == json.loads(as_text()), (
        "Billing or the bill layout changed. Run `python -m scripts.offline_sample_bills`, then make the till's tests pass "
        "(pnpm --filter @restaurant-erp/pos-app test).")
