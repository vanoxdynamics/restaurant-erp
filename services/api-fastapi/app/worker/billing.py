"""
Billing worker: runs the renewal sweep on a schedule and, far more often, finishes card/UPI payments the till got no answer for.

    python -m app.cli run-billing            # one pass (cron / Kubernetes CronJob)
    python -m app.cli run-billing --loop     # keep running every BILLING_SWEEP_INTERVAL_SECONDS

Several copies may run at once: each subscription is locked with SKIP LOCKED and every action is idempotent.
"""

import asyncio
import logging
import signal
from typing import Awaitable, Callable

from app.core.config import settings
from app.core.events import set_publisher
from app.modules.pinelabs_cloud.pending import run_payment_sweep
from app.modules.platform.billing_service import run_billing_sweep
from app.realtime import realtime_manager

logger = logging.getLogger(__name__)


async def run_once() -> dict:
    # Events go through Redis pub/sub, so API workers deliver them to connected clients even though this is a separate process.
    set_publisher(realtime_manager.publish)
    summary = await run_billing_sweep()
    logger.info("Billing sweep finished: %s", summary)
    return summary


async def check_payments() -> dict:
    set_publisher(realtime_manager.publish)
    summary = await run_payment_sweep()
    if summary["checked"]:
        logger.info("Payment sweep finished: %s", summary)
    return summary


async def _every(interval: int, work: Callable[[], Awaitable[dict]], what: str, stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            await work()
        except Exception:
            logger.exception("%s crashed; will retry next interval", what)
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
        except asyncio.TimeoutError:
            pass


async def run_forever(interval_seconds: int | None = None) -> None:
    interval = interval_seconds or settings.BILLING_SWEEP_INTERVAL_SECONDS
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:  # Windows event loops
            pass
    await asyncio.gather(
        _every(interval, run_once, "Billing sweep", stop),
        _every(settings.PINELABS_SWEEP_INTERVAL_SECONDS, check_payments, "Payment sweep", stop),
    )
