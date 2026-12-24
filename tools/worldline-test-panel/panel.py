"""
Standalone Worldline test panel: shows whether Worldline's payment messages reach us. Not connected to the app or its database.

    python panel.py

Two addresses:
  - http://127.0.0.1:8787  the panel. This computer only, no login.
  - http://127.0.0.1:8788/<secret>/retailresponse  where Worldline posts. Only this one may be made public (through a tunnel).

Python's standard library only. What arrives is kept in data/ (git-ignored), with card numbers masked.
"""

import json
import re
import secrets
import sys
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl

HERE = Path(__file__).resolve().parent
DATA = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE / "data"
PANEL_PORT, RECEIVE_PORT = 8787, 8788
MAX_BODY = 64 * 1024
FIELDS = ("tid", "mid", "amount", "status", "rrn", "txn_type", "txn_date", "txn_time", "card_scheme", "masked_card_number",
          "app_code", "urn", "billing_number")

DATA.mkdir(parents=True, exist_ok=True)
LOG, TOKEN_FILE = DATA / "received.jsonl", DATA / "token.txt"
if not TOKEN_FILE.exists():
    TOKEN_FILE.write_text(secrets.token_urlsafe(32), encoding="utf-8")
TOKEN = TOKEN_FILE.read_text(encoding="utf-8").strip()
LOCK = threading.Lock()


def mask(text: str) -> str:
    """Keep only the last 4 characters of a card number, however it was sent."""
    return "*" * 8 + text[-4:] if len(text) > 4 else text


def load() -> list:
    if not LOG.exists():
        return []
    return [json.loads(line) for line in LOG.read_text(encoding="utf-8").splitlines() if line.strip()]


def save(row: dict) -> bool:
    """False when Worldline sent the same payment again: it is shown once."""
    key = ("tid", "rrn", "txn_type", "status", "txn_date", "amount")
    with LOCK:
        if row["kind"] == "payment" and any(
                r["kind"] == "payment" and r["sample"] == row["sample"] and all(r[k] == row[k] for k in key) for r in load()):
            return False
        with LOG.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")
    return True


def read_message(raw: bytes):
    """JSON, or form fields. The Content-Type is not trusted: a payment must not be lost over a wrong header."""
    text = raw.decode("utf-8", "replace")
    try:
        body = json.loads(text)
    except ValueError:
        body = dict(parse_qsl(text))
    return body if isinstance(body, dict) and body else None


def record(body, sample: bool = False) -> dict:
    """File one message and give back the answer for Worldline."""
    row = {"at": datetime.now().astimezone().isoformat(timespec="seconds"), "sample": sample, **{k: "" for k in FIELDS}}
    if body is None or not body.get("tid"):
        encrypted = body is not None and "data" in body
        # The contents are not kept: something we cannot read could hold a full card number.
        save({**row, "kind": "encrypted" if encrypted else "unreadable"})
        return {"status": "FAILED", "errorMsg": "Invalid request data."}
    for k in FIELDS:
        row[k] = "" if body.get(k) is None else str(body[k]).strip()[:60]
    row["masked_card_number"] = mask(row["masked_card_number"])
    save({**row, "kind": "payment"})
    return {"tid": row["tid"], "urn": row["urn"], "message": "success"}


class Base(BaseHTTPRequestHandler):
    server_version, sys_version = "panel", ""

    def log_message(self, *args):  # the address holds the secret: never write it out
        pass

    def reply(self, code: int, body, kind: str = "application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        try:
            size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        return self.rfile.read(size) if 0 <= size <= MAX_BODY else None


class Receiver(Base):
    """The public side: takes messages on the secret address and shows nothing."""

    def do_GET(self):
        self.reply(404, {"detail": "Not Found"})

    def do_POST(self):
        parts = self.path.split("?")[0].strip("/").split("/")
        known = len(parts) == 2 and secrets.compare_digest(parts[0].encode(), TOKEN.encode()) \
            and parts[1] in ("retailresponse", "aggregator-notify")
        raw = self.body() if known else None
        if raw is None:
            self.close_connection = True
            return self.reply(404, {"detail": "Not Found"})
        answer = record(read_message(raw))
        print(datetime.now().strftime("%H:%M:%S"), "message received")
        self.reply(200, answer)


class Panel(Base):
    """The private side: this computer only."""

    def local(self) -> bool:
        # A web page elsewhere must not be able to read or drive the panel through the browser.
        hosts = {f"127.0.0.1:{PANEL_PORT}", f"localhost:{PANEL_PORT}"}
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (origin is None or origin.removeprefix("http://") in hosts)

    def do_GET(self):
        if not self.local():
            return self.reply(404, {"detail": "Not Found"})
        if self.path == "/":
            return self.reply(200, (HERE / "panel.html").read_bytes(), "text/html; charset=utf-8")
        if self.path == "/api/received":
            with LOCK:
                rows = load()
            return self.reply(200, {"items": rows[::-1][:500], "path": f"/{TOKEN}/retailresponse"})
        self.reply(404, {"detail": "Not Found"})

    def do_POST(self):
        raw = self.body()
        if not self.local() or raw is None or self.path != "/api/sample":
            self.close_connection = True
            return self.reply(404, {"detail": "Not Found"})
        asked = read_message(raw) or {}
        tid, mid = (str(asked.get(k) or "").strip() for k in ("tid", "mid"))
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,30}", tid) or not re.fullmatch(r"[A-Za-z0-9_-]{1,30}", mid):
            return self.reply(422, {"detail": "MID and TID are needed"})
        now = datetime.now()
        self.reply(200, record({"tid": tid, "mid": mid, "amount": "1.00", "status": "success", "rrn": now.strftime("%y%m%d%H%M%S"),
                                "txn_type": "SAMPLE", "txn_date": now.strftime("%Y-%m-%d"), "txn_time": now.strftime("%H:%M:%S")},
                               sample=True))


if __name__ == "__main__":
    receiver = ThreadingHTTPServer(("127.0.0.1", RECEIVE_PORT), Receiver)
    panel = ThreadingHTTPServer(("127.0.0.1", PANEL_PORT), Panel)
    threading.Thread(target=receiver.serve_forever, daemon=True).start()
    print(f"Panel:    http://127.0.0.1:{PANEL_PORT}\nReceiver: http://127.0.0.1:{RECEIVE_PORT} (point the tunnel here)", flush=True)
    try:
        panel.serve_forever()
    except KeyboardInterrupt:
        pass
