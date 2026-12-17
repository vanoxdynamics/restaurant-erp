"""
Realtime event streams.

    ws://host/ws/branches/{branch_id}/{topic}     topic ∈ approvals | orders | kots | tables | billing | catalog

Handshake: within 5 seconds of connecting, send {"type": "auth", "token": "<JWT>"}.
The server replies {"type": "ready", "channel": ...} or closes with 4401 (auth failed) /
4403 (no access to the branch or topic). After that the stream is server → client only;
clients may send {"type": "ping"} and receive {"type": "pong"}. The server pings every 25s
and closes idle connections after 60s. After any reconnect, refetch state over REST.

A locked business (suspended, or its subscription has ended) is refused at the handshake with 4403, and an open
stream is closed with 4403 at the next server ping after the lock, after an {"type": "access.revoked"} message. That
covers a subscription running out on its own, which no operator action announces.

The session is checked again at every ping too: once it has ended (signed out, expired, revoked, the person deactivated,
moved or given another role) the stream closes with 4401, so a removed person stops receiving live data.
"""

import asyncio
import json
import logging
import uuid
from typing import Optional, Tuple

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.core.auth import CurrentUser, can_access_branch, resolve_token
from app.core.database import AsyncSessionLocal, scope_session
from app.core.entitlements import BLOCKED, Entitlements, cached_entitlements, get_entitlements
from app.core.enums import Role, Topic
from app.core.errors import Unauthorized
from app.core.redis import redis_client as make_redis_client
from app.realtime.connection_manager import channel_name, realtime_manager

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/ws", tags=["Realtime WebSockets"])

AUTH_TIMEOUT_SECONDS = 5.0
PING_INTERVAL_SECONDS = 25.0
IDLE_TIMEOUT_SECONDS = 60.0

TOPIC_ROLES = {
    Topic.APPROVALS: {Role.OWNER, Role.MANAGER, Role.KITCHEN},
    Topic.BILLING: {Role.OWNER, Role.MANAGER, Role.CASHIER},
    Topic.KOTS: {Role.OWNER, Role.MANAGER, Role.CAPTAIN, Role.KITCHEN, Role.WAITER, Role.CASHIER},
}


async def _org_entitlements(org_id: uuid.UUID) -> Entitlements:
    """The organization's access as a REST request would see it: one Redis read when cached, the database only on a miss."""
    client = make_redis_client()
    try:
        cached = await cached_entitlements(client, org_id)
        if cached is not None:
            return cached
        async with AsyncSessionLocal() as db:
            await scope_session(db, org_id)
            return await get_entitlements(db, org_id, client)
    finally:
        await client.aclose()


async def _resolve(token: Optional[str]) -> CurrentUser:
    """The token's user, checked as a REST request would check it (expiry, sign-out, token_version, deactivation)."""
    client = make_redis_client()
    try:
        async with AsyncSessionLocal() as db:
            return await resolve_token(db, token, client)
    finally:
        await client.aclose()


async def authenticate_ws(websocket: WebSocket, branch_id: uuid.UUID, topic: Topic) -> Optional[Tuple[CurrentUser, str]]:
    """The handshake: the user and the token they sent (re-checked at every ping), or None once the socket is closed."""
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), timeout=AUTH_TIMEOUT_SECONDS)
        message = json.loads(raw)
        if message.get("type") != "auth":
            raise ValueError("expected auth message")
        token = message.get("token")
        user = await _resolve(token)
    except (asyncio.TimeoutError, ValueError, TypeError, AttributeError, Unauthorized):
        await websocket.close(code=4401)
        return None

    allowed_roles = TOPIC_ROLES.get(topic)
    if user.held_for_password_change:  # a temporary password gets no live data
        await websocket.close(code=4403)
        return None
    if not can_access_branch(user, branch_id) or (allowed_roles and user.role not in allowed_roles):
        await websocket.close(code=4403)
        return None
    if (await _org_entitlements(user.organization_id)).access == BLOCKED:
        await websocket.close(code=4403)
        return None
    return user, token


async def _keepalive(websocket: WebSocket, org_id: uuid.UUID, token: str) -> None:
    """
    Ping, and at every ping check the session and the business again. A session that has ended (signed out, expired, revoked,
    person deactivated or moved) closes with 4401; a locked business with `access.revoked` and 4403.
    """
    while True:
        await asyncio.sleep(PING_INTERVAL_SECONDS)
        try:
            await _resolve(token)
        except Unauthorized:
            await websocket.close(code=4401)
            return
        except Exception:  # a store hiccup skips one check, as below
            logger.warning("Could not re-check the session of a live socket of organization %s", org_id, exc_info=True)
        try:
            locked = (await _org_entitlements(org_id)).access == BLOCKED
        except Exception:  # a store hiccup skips one check; it must not end the checks for the life of the socket
            logger.warning("Could not re-check access for a live socket of organization %s", org_id, exc_info=True)
            locked = False
        if locked:
            await websocket.send_json({"type": "access.revoked", "reason": "inactive"})
            await websocket.close(code=4403)
            return
        await websocket.send_json({"type": "ping"})


async def _receive_loop(websocket: WebSocket) -> None:
    while True:
        try:
            raw = await asyncio.wait_for(websocket.receive_text(), timeout=IDLE_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            await websocket.close(code=1001)
            return
        try:
            message = json.loads(raw)
        except ValueError:
            continue
        if isinstance(message, dict) and message.get("type") == "ping":
            await websocket.send_json({"type": "pong"})


@router.websocket("/branches/{branch_id}/{topic}")
async def branch_stream(websocket: WebSocket, branch_id: uuid.UUID, topic: Topic):
    """Authenticated, server-to-client event stream for one branch topic."""
    await websocket.accept()
    channel = channel_name(branch_id, topic)
    registered = False
    keepalive: Optional[asyncio.Task] = None
    try:
        authenticated = await authenticate_ws(websocket, branch_id, topic)
        if authenticated is None:
            return
        user, token = authenticated
        realtime_manager.register(channel, websocket)
        registered = True
        await websocket.send_json({"type": "ready", "channel": channel})
        keepalive = asyncio.create_task(_keepalive(websocket, user.organization_id, token))
        await _receive_loop(websocket)
    except WebSocketDisconnect:
        pass
    finally:
        if keepalive is not None:
            keepalive.cancel()
        if registered:
            realtime_manager.unregister(channel, websocket)
