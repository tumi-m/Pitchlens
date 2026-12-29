"""Paystack/ZAR checkout and a transactional, persistent match-credit ledger.

One credit is one full-match analysis (VISION_REQUIRE_CREDITS=1): it is taken when
the analysis starts and given back when it fails or is cancelled. A live key works
only with PAYSTACK_LIVE=1, so pasting one by mistake takes nobody's money; test and
live money are kept in separate ledgers. No card details enter this service.
"""

import hashlib
import hmac
import json
import os
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, HTTPException, Request

MAX_BODY = 64 * 1024


def configuration():
    secret = os.getenv("PAYSTACK_SECRET_KEY", "")
    callback = os.getenv("PAYSTACK_CALLBACK_URL", "")
    live = secret.startswith("sk_live_")
    price = os.getenv("PAYSTACK_PRICE_CENTS", "")
    if not price and not live:  # the sandbox's original name; never a selling price
        price = os.getenv("PAYSTACK_TEST_PRICE_CENTS", "0")
    try:
        amount = int(price or "0")
    except ValueError:
        amount = 0
    try:
        url = urlparse(callback)
        callback_ok = (
            bool(url.hostname)
            and not url.username
            and not url.password
            and (
                url.scheme == "https"
                or (url.hostname in ("localhost", "127.0.0.1") and url.scheme == "http")
            )
        )
    except ValueError:
        callback_ok = False
    if live:
        accepted = os.getenv("PAYSTACK_LIVE", "0") == "1" and callback.startswith("https:")
    else:
        accepted = secret.startswith("sk_test_")
    return {
        "secret": secret,
        "callback": callback,
        "amount": amount,
        "enabled": accepted and 100 <= amount <= 1000000 and callback_ok,
        # Live only when it may take money: a refused live key never touches that ledger.
        "mode": "live" if live and accepted else "test",
    }


def configured():
    config = configuration()
    if not config["enabled"]:
        raise HTTPException(
            503, "Buying match credits is not set up on this site yet."
        )
    return config


def owner_key(request):
    owner = request.headers.get("x-pitchlens-owner", "")
    if not re.fullmatch(r"[a-f0-9]{32}", owner):
        raise HTTPException(401, "Open billing in the browser that owns this workspace")
    # Do not duplicate the browser access capability in the accounting database.
    return hashlib.sha256(owner.encode()).hexdigest()


@contextmanager
def database(root):
    root.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(root / f"billing-{configuration()['mode']}.sqlite3", timeout=10)
    db.row_factory = sqlite3.Row
    try:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript("""
          CREATE TABLE IF NOT EXISTS orders (
            reference TEXT PRIMARY KEY, owner TEXT NOT NULL, request_id TEXT NOT NULL,
            email_hash TEXT NOT NULL, amount INTEGER NOT NULL, credits INTEGER NOT NULL,
            state TEXT NOT NULL, url TEXT, created REAL NOT NULL,
            UNIQUE(owner, request_id));
          CREATE TABLE IF NOT EXISTS settlements (
            transaction_id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE,
            FOREIGN KEY(reference) REFERENCES orders(reference));
          CREATE TABLE IF NOT EXISTS ledger (
            entry TEXT PRIMARY KEY, owner TEXT NOT NULL, delta INTEGER NOT NULL,
            reference TEXT NOT NULL, created REAL NOT NULL);
        """)
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


# ---------------------------------------------------------------- match credits
class CreditRequired(Exception):
    """A full-match analysis was asked for without a credit to pay for it."""


def credits_required():
    return os.getenv("VISION_REQUIRE_CREDITS", "0") == "1"


def _account(owner):
    return hashlib.sha256((owner or "").encode()).hexdigest()


def _balance(db, account):
    return db.execute(
        "SELECT COALESCE(SUM(delta),0) FROM ledger WHERE owner=?", (account,)
    ).fetchone()[0]


def _held(db, job_id):
    """Credits this match currently holds (1 while paid for, 0 before or after a refund)."""
    return -db.execute(
        "SELECT COALESCE(SUM(delta),0) FROM ledger WHERE reference=?", (f"job:{job_id}",)
    ).fetchone()[0]


def _entry(db, account, delta, job_id):
    db.execute(
        "INSERT INTO ledger VALUES (?, ?, ?, ?, ?)",
        (f"credit:{uuid.uuid4().hex}", account, delta, f"job:{job_id}", time.time()),
    )


def check_credit(root, owner):
    """Before an upload: refuse at once, not after 2 GB."""
    if not credits_required():
        return
    with database(root) as db:
        if not owner or _balance(db, _account(owner)) < 1:
            raise CreditRequired()


def take_credit(root, owner, job_id):
    """Pay for this match's analysis once: a retry of a paid match takes nothing more."""
    if not credits_required():
        return
    with database(root) as db:
        if _held(db, job_id) > 0:
            return
        account = _account(owner)
        if not owner or _balance(db, account) < 1:
            raise CreditRequired()
        _entry(db, account, -1, job_id)


def return_credit(root, job_id):
    """The analysis did not deliver a report: the credit goes back to whoever paid.

    Also when credits are no longer required, so switching the setting loses nobody
    theirs. Without a ledger there is nothing to return (and none is created).
    """
    if not (root / f"billing-{configuration()['mode']}.sqlite3").is_file():
        return
    with database(root) as db:
        if _held(db, job_id) <= 0:
            return
        account = db.execute(
            "SELECT owner FROM ledger WHERE reference=? AND delta<0 ORDER BY created DESC LIMIT 1",
            (f"job:{job_id}",),
        ).fetchone()["owner"]
        _entry(db, account, 1, job_id)


async def body_bytes(request):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_BODY:
            raise HTTPException(413, "Payment request is too large")
    return bytes(data)


def parse_body(raw):
    try:

        def invalid(value):
            raise ValueError(value)

        data = json.loads(raw, parse_constant=invalid)
        if not isinstance(data, dict):
            raise ValueError()
        return data
    except (ValueError, UnicodeError, RecursionError):
        raise HTTPException(400, "Invalid payment request") from None


async def provider(method, path, config, payload=None):
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            response = await client.request(
                method,
                f"https://api.paystack.co/{path}",
                headers={"Authorization": f"Bearer {config['secret']}"},
                json=payload,
            )
        data = response.json()
        if (
            response.status_code >= 400
            or data.get("status") is not True
            or not isinstance(data.get("data"), dict)
        ):
            raise ValueError()
        return data["data"]
    except (httpx.HTTPError, ValueError, AttributeError):
        raise HTTPException(
            502, "Paystack could not confirm this request. Try again shortly."
        ) from None


def order_for(root, reference, owner=None):
    if not isinstance(reference, str) or not re.fullmatch(r"pl(test|live)-[a-f0-9]{32}", reference):
        raise HTTPException(404, "Payment not found")
    with database(root) as db:
        row = db.execute("SELECT * FROM orders WHERE reference=?", (reference,)).fetchone()
    if row is None or (owner is not None and row["owner"] != owner):
        raise HTTPException(404, "Payment not found")
    return dict(row)


def settle(root, order, data):
    """Validate the provider response, then grant credits atomically exactly once."""
    mode = configuration()["mode"]
    if data.get("status") != "success":
        return {"state": "pending", "reference": order["reference"], "mode": mode}
    customer = data.get("customer")
    email = customer.get("email", "") if isinstance(customer, dict) else ""
    transaction = data.get("id")
    if (
        data.get("reference") != order["reference"]
        or data.get("currency") != "ZAR"
        or type(data.get("amount")) is not int
        or data["amount"] != order["amount"]
        or data.get("domain") != mode
        or type(transaction) is not int
        or transaction <= 0
        or not isinstance(email, str)
        or hashlib.sha256(email.strip().lower().encode()).hexdigest() != order["email_hash"]
    ):
        raise HTTPException(409, "Payment details did not match this order. No credits added.")
    with database(root) as db:
        previous = db.execute(
            "SELECT * FROM settlements WHERE transaction_id=? OR reference=?",
            (str(transaction), order["reference"]),
        ).fetchone()
        if previous and (
            previous["reference"] != order["reference"]
            or previous["transaction_id"] != str(transaction)
        ):
            raise HTTPException(409, "Payment was already allocated to another order")
        # Read again here: the order may have been refunded, or moved to another
        # browser, while Paystack was answering.
        current = db.execute("SELECT owner, state FROM orders WHERE reference=?", (order["reference"],)).fetchone()
        if current["state"] == "refunded":
            return {"state": "refunded", "reference": order["reference"], "mode": mode}
        db.execute(
            "INSERT OR IGNORE INTO settlements VALUES (?, ?)",
            (str(transaction), order["reference"]),
        )
        db.execute(
            "INSERT OR IGNORE INTO ledger VALUES (?, ?, ?, ?, ?)",
            (
                f"payment:{order['reference']}",
                current["owner"],
                order["credits"],
                order["reference"],
                time.time(),
            ),
        )
        db.execute("UPDATE orders SET state='paid' WHERE reference=?", (order["reference"],))
    return {"state": "paid", "reference": order["reference"], "mode": mode}


def move_credits(db, reference, owner):
    """Bring this payer's unspent credits to `owner`, and never anyone else's.

    They can sit with the browser holding the orders now, or with the one that
    bought them (a failed match returns its credit there, even after a move).
    From each, at most what this email paid for: a receipt handed on must not
    keep a claim to credits its new holder buys later.
    """
    payer = db.execute("SELECT email_hash FROM orders WHERE reference=?", (reference,)).fetchone()[0]
    paid = db.execute(
        "SELECT o.reference, o.credits, o.owner AS holder, l.owner AS buyer FROM orders o "
        "JOIN ledger l ON l.entry='payment:'||o.reference WHERE o.email_hash=? AND o.state='paid'",
        (payer,),
    ).fetchall()
    this = next((o for o in paid if o["reference"] == reference), None)
    if this is None:
        return
    for source in {this["holder"], this["buyer"]} - {owner}:
        orders = [o for o in paid if source in (o["holder"], o["buyer"])]
        amount = min(_balance(db, source), sum(o["credits"] for o in orders))
        if amount > 0:
            move = uuid.uuid4().hex
            for account, delta, side in ((source, -amount, "out"), (owner, amount, "in")):
                db.execute("INSERT INTO ledger VALUES (?, ?, ?, ?, ?)", (f"move:{move}:{side}", account, delta, f"move:{move}", time.time()))
        for o in orders:
            if o["holder"] == source:
                db.execute("UPDATE OR IGNORE orders SET owner=? WHERE reference=?", (owner, o["reference"]))


def reverse(root, data):
    """Paystack refunded a payment in full: take its credit back, once.

    The balance may go below zero when the credit was already used; the next
    purchase then settles it. Partial refunds are left to the operator.
    """
    order = order_for(root, data.get("transaction_reference"))
    try:
        amount = int(data.get("amount"))
    except (TypeError, ValueError):
        return False
    if data.get("currency") != "ZAR" or amount != order["amount"]:
        return False
    with database(root) as db:
        current = db.execute("SELECT owner, state FROM orders WHERE reference=?", (order["reference"],)).fetchone()
        if current["state"] == "refunded":
            return True
        if current["state"] == "paid":
            db.execute(
                "INSERT OR IGNORE INTO ledger VALUES (?, ?, ?, ?, ?)",
                (f"refund:{order['reference']}", current["owner"], -order["credits"], order["reference"], time.time()),
            )
        # A refund that overtakes its own charge: the late charge then grants nothing.
        db.execute("UPDATE orders SET state='refunded' WHERE reference=?", (order["reference"],))
    return True


def router(root):
    routes = APIRouter(prefix="/billing")

    @routes.get("/summary")
    def summary(request: Request):
        owner = owner_key(request)
        config = configuration()
        with database(root()) as db:
            balance = _balance(db, owner)
            orders = db.execute(
                "SELECT reference,amount,state,created FROM orders WHERE owner=? "
                "ORDER BY created DESC LIMIT 20",
                (owner,),
            ).fetchall()
        return {
            "mode": config["mode"],
            "liveEnabled": config["mode"] == "live" and config["enabled"],
            "required": credits_required(),
            "configured": config["enabled"],
            "currency": "ZAR",
            "priceCents": config["amount"] if config["enabled"] else None,
            "creditsPerOrder": 1,
            "balance": balance,
            "orders": [dict(row) for row in orders],
        }

    @routes.post("/checkout")
    async def checkout(request: Request):
        owner = owner_key(request)
        config = configured()
        body = parse_body(await body_bytes(request))
        email, request_id = body.get("email"), body.get("requestId")
        if (
            not isinstance(email, str)
            or len(email) > 254
            or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email)
        ):
            raise HTTPException(400, "Enter a valid email address")
        if not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{32,36}", request_id):
            raise HTTPException(400, "Invalid checkout request ID")
        email = email.strip().lower()
        email_hash = hashlib.sha256(email.encode()).hexdigest()
        with database(root()) as db:
            existing = db.execute(
                "SELECT * FROM orders WHERE owner=? AND request_id=?", (owner, request_id)
            ).fetchone()
            if existing:
                if existing["email_hash"] != email_hash:
                    raise HTTPException(409, "Checkout request ID already used")
                if existing["url"]:
                    return {
                        "url": existing["url"],
                        "reference": existing["reference"],
                        "mode": config["mode"],
                    }
                raise HTTPException(
                    409,
                    "This checkout may still be initializing. "
                    "Check payment history before starting another.",
                )
            recent = db.execute(
                "SELECT COUNT(*) FROM orders WHERE owner=? AND created>?",
                (owner, time.time() - 3600),
            ).fetchone()[0]
            if recent >= 10:
                raise HTTPException(429, "Too many checkout attempts. Try again later.")
            reference = f"pl{config['mode']}-{uuid.uuid4().hex}"
            db.execute(
                "INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?)",
                (reference, owner, request_id, email_hash, config["amount"], 1, time.time()),
            )
        data = await provider(
            "POST",
            "transaction/initialize",
            config,
            {
                "email": email,
                "amount": config["amount"],
                "currency": "ZAR",
                "reference": reference,
                "callback_url": config["callback"],
            },
        )
        url = data.get("authorization_url", "")
        try:
            target = urlparse(url) if isinstance(url, str) else None
        except ValueError:
            target = None
        if (
            data.get("reference") != reference
            or not target
            or target.scheme != "https"
            or target.netloc != "checkout.paystack.com"
        ):
            raise HTTPException(502, "Paystack returned an unexpected checkout destination")
        with database(root()) as db:
            db.execute("UPDATE orders SET url=? WHERE reference=?", (url, reference))
        return {"url": url, "reference": reference, "mode": config["mode"]}

    @routes.post("/verify")
    async def verify(request: Request):
        owner = owner_key(request)
        config = configured()
        body = parse_body(await body_bytes(request))
        order = order_for(root(), body.get("reference"), owner)
        if order["state"] == "paid":
            return {"state": "paid", "reference": order["reference"], "mode": config["mode"]}
        if order["state"] == "refunded":
            return {"state": "refunded", "reference": order["reference"], "mode": config["mode"]}
        data = await provider("GET", f"transaction/verify/{order['reference']}", config)
        return settle(root(), order, data)

    @routes.post("/restore")
    async def restore(request: Request):
        """Credits follow a browser; the receipt moves them to a new phone. Needs both
        the reference (random, only in the buyer's receipt) and the paying email."""
        owner = owner_key(request)
        body = parse_body(await body_bytes(request))
        email = body.get("email")
        reference = body.get("reference")
        order = order_for(root(), reference.strip() if isinstance(reference, str) else reference)
        given = hashlib.sha256((email if isinstance(email, str) else "").strip().lower().encode()).hexdigest()
        if order["state"] != "paid" or not hmac.compare_digest(given, order["email_hash"]):
            raise HTTPException(404, "Payment not found")
        with database(root()) as db:
            move_credits(db, order["reference"], owner)
            balance = _balance(db, owner)
        return {"balance": balance}

    @routes.post("/webhook")
    async def webhook(request: Request):
        config = configured()
        raw = await body_bytes(request)
        signature = request.headers.get("x-paystack-signature", "")
        expected = hmac.new(config["secret"].encode(), raw, hashlib.sha512).hexdigest()
        if not re.fullmatch(r"[a-f0-9]{128}", signature) or not hmac.compare_digest(
            signature, expected
        ):
            raise HTTPException(401, "Invalid payment signature")
        data = parse_body(raw)
        if data.get("event") not in ("charge.success", "refund.processed"):
            return {"received": True, "ignored": True}
        charge = data.get("data")
        if not isinstance(charge, dict):
            raise HTTPException(400, "Invalid payment event")
        if data["event"] == "refund.processed":
            try:
                return {"received": True} if reverse(root(), charge) else {"received": True, "ignored": True}
            except HTTPException as exc:
                if exc.status_code == 404:
                    return {"received": True, "ignored": True}
                raise
        try:
            order = order_for(root(), charge.get("reference"))
        except HTTPException as exc:
            if exc.status_code == 404:
                return {"received": True, "ignored": True}
            raise
        # Reconciliation and browser verification share the same transaction.
        settle(root(), order, charge)
        return {"received": True}

    return routes
