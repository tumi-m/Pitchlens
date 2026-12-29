"""Test-mode payment integrity. No provider network or real funds are used."""

import hashlib
import hmac
import json
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.vision import billing

OWNER = "b" * 32
EMAIL = "operator@example.com"
SECRET = "sk_test_fixture_not_a_real_key"


@pytest.fixture
def payments(tmp_path, monkeypatch):
    from app.vision import server

    monkeypatch.setattr(server, "ROOT", tmp_path)
    monkeypatch.setattr(server, "TOKEN", "fixture-service")
    monkeypatch.setenv("PAYSTACK_SECRET_KEY", SECRET)
    monkeypatch.setenv("PAYSTACK_CALLBACK_URL", "https://pitchlens.example/billing")
    monkeypatch.setenv("PAYSTACK_TEST_PRICE_CENTS", "1500")
    calls = []
    charges = {}

    async def provider(method, path, config, payload=None):
        calls.append((method, path, payload))
        if path == "transaction/initialize":
            ref = payload["reference"]
            charges[ref] = {
                "id": len(charges) + 1,
                "domain": "test",
                "status": "success",
                "reference": ref,
                "amount": payload["amount"],
                "currency": "ZAR",
                "customer": {"email": payload["email"]},
            }
            return {
                "reference": ref,
                "authorization_url": "https://checkout.paystack.com/test-fixture",
            }
        return charges[path.split("/")[-1]]

    monkeypatch.setattr(billing, "provider", provider)
    client = TestClient(server.app, raise_server_exceptions=False)
    client.headers.update({"Authorization": "Bearer fixture-service", "x-pitchlens-owner": OWNER})
    return client, tmp_path, calls, charges


def checkout(client, **updates):
    body = {"email": EMAIL, "requestId": uuid.uuid4().hex, **updates}
    return client.post("/billing/checkout", json=body)


def webhook(client, charge, *, event="charge.success", signature=None):
    # Whitespace is deliberate: a relay must preserve bytes, not reserialize JSON.
    raw = json.dumps({"event": event, "data": charge}, indent=2).encode()
    signature = signature or hmac.new(SECRET.encode(), raw, hashlib.sha512).hexdigest()
    return client.post("/billing/webhook", content=raw, headers={"x-paystack-signature": signature})


def balance(client):
    return client.get("/billing/summary").json()["balance"]


def test_server_sets_price_and_checkout_id_is_idempotent(payments):
    client, root, calls, _ = payments
    request_id = uuid.uuid4().hex
    first = checkout(client, requestId=request_id, amount=1, currency="USD", credits=1000)
    second = checkout(client, requestId=request_id)
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert len(calls) == 1
    assert calls[0][2]["amount"] == 1500 and calls[0][2]["currency"] == "ZAR"
    assert balance(client) == 0
    assert checkout(client, requestId=request_id, email="different@example.com").status_code == 409
    with billing.database(root) as db:
        order = db.execute("SELECT * FROM orders").fetchone()
        assert order["owner"] != OWNER and order["email_hash"] != EMAIL
        assert order["credits"] == 1


@pytest.mark.parametrize("secret", ["", "sk_live_fixture", "pk_test_fixture"])
def test_live_or_missing_secret_never_initializes(payments, monkeypatch, secret):
    client, _, calls, _ = payments
    monkeypatch.setenv("PAYSTACK_SECRET_KEY", secret)
    assert checkout(client).status_code == 503
    summary = client.get("/billing/summary").json()
    assert summary["configured"] is False and summary["liveEnabled"] is False
    assert summary["priceCents"] is None and not calls


@pytest.mark.parametrize(
    "setting,value",
    [
        ("PAYSTACK_TEST_PRICE_CENTS", ""),
        ("PAYSTACK_TEST_PRICE_CENTS", "-1"),
        ("PAYSTACK_TEST_PRICE_CENTS", "NaN"),
        ("PAYSTACK_TEST_PRICE_CENTS", "9999999999"),
        ("PAYSTACK_CALLBACK_URL", "http://public.example/billing"),
        ("PAYSTACK_CALLBACK_URL", "https://[bad"),
        ("PAYSTACK_CALLBACK_URL", "https://user:secret@example.com/billing"),
    ],
)
def test_invalid_configuration_stays_disabled(payments, monkeypatch, setting, value):
    client, _, calls, _ = payments
    monkeypatch.setenv(setting, value)
    assert checkout(client).status_code == 503 and not calls


def test_repeated_webhook_and_verify_grant_once_and_persist(payments):
    client, root, calls, charges = payments
    reference = checkout(client).json()["reference"]
    charge = charges[reference]
    assert client.post("/billing/verify", json={"reference": reference}).json()["state"] == "paid"
    for _ in range(3):
        assert webhook(client, charge).status_code == 200
        assert (
            client.post("/billing/verify", json={"reference": reference}).json()["state"] == "paid"
        )
    assert balance(client) == 1
    # New connections see the durable ledger, not a process-local balance.
    with billing.database(root) as db:
        assert db.execute("SELECT COUNT(*) FROM ledger").fetchone()[0] == 1
        assert db.execute("SELECT COUNT(*) FROM settlements").fetchone()[0] == 1
    assert len(calls) == 2  # initialize + initial verify; already-paid reads need no provider call


def test_concurrent_duplicate_settlements_grant_once(payments):
    client, root, _, charges = payments
    reference = checkout(client).json()["reference"]
    order = billing.order_for(root, reference)
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda _: billing.settle(root, order, charges[reference]), range(12)))
    assert balance(client) == 1


@pytest.mark.parametrize(
    "field,value",
    [
        ("amount", 1),
        ("amount", 1500.0),
        ("amount", True),
        ("currency", "USD"),
        ("domain", "live"),
        ("reference", "pltest-" + "d" * 32),
        ("id", "123"),
        ("id", -1),
        ("customer", {"email": "wrong@example.com"}),
        ("customer", []),
        ("customer", None),
    ],
)
def test_mismatched_provider_details_do_not_grant(payments, field, value):
    client, _, _, charges = payments
    reference = checkout(client).json()["reference"]
    charges[reference][field] = value
    assert client.post("/billing/verify", json={"reference": reference}).status_code == 409
    assert balance(client) == 0


def test_unsigned_or_tampered_webhooks_do_not_grant(payments):
    client, _, _, charges = payments
    reference = checkout(client).json()["reference"]
    assert webhook(client, charges[reference], signature="0" * 128).status_code == 401
    assert (
        client.post(
            "/billing/webhook", json={"event": "charge.success", "data": charges[reference]}
        ).status_code
        == 401
    )
    assert balance(client) == 0


def test_pending_charge_and_callback_do_not_grant(payments):
    client, _, _, charges = payments
    reference = checkout(client).json()["reference"]
    charges[reference]["status"] = "pending"
    assert (
        client.post("/billing/verify", json={"reference": reference, "status": "success"}).json()[
            "state"
        ]
        == "pending"
    )
    assert balance(client) == 0


def test_unrelated_signed_events_acknowledged_without_credit(payments):
    client, _, _, _ = payments
    assert webhook(client, {"reference": "different-product"}).json()["ignored"]
    assert webhook(client, {}, event="unrelated.event").json()["ignored"]
    assert balance(client) == 0


def test_transaction_cannot_be_reused_for_another_order(payments):
    client, _, _, charges = payments
    first = checkout(client).json()["reference"]
    second = checkout(client).json()["reference"]
    assert webhook(client, charges[first]).status_code == 200
    charges[second]["id"] = charges[first]["id"]
    assert webhook(client, charges[second]).status_code == 409
    assert balance(client) == 1


def test_service_and_owner_authorization(payments):
    client, _, calls, _ = payments
    reference = checkout(client).json()["reference"]
    client.headers["x-pitchlens-owner"] = "c" * 32
    assert client.post("/billing/verify", json={"reference": reference}).status_code == 404
    assert client.get("/billing/summary").json()["orders"] == []
    assert len(calls) == 1
    del client.headers["x-pitchlens-owner"]
    assert client.get("/billing/summary").status_code == 401
    assert checkout(client).status_code == 401
    del client.headers["Authorization"]
    assert client.post("/billing/webhook").status_code == 401


def test_initialize_timeout_does_not_make_a_second_order_on_retry(payments, monkeypatch):
    client, root, _, _ = payments

    async def timeout(*args):
        raise HTTPException(502, "Request timed out")

    monkeypatch.setattr(billing, "provider", timeout)
    request_id = uuid.uuid4().hex
    assert checkout(client, requestId=request_id).status_code == 502
    assert checkout(client, requestId=request_id).status_code == 409
    assert len(client.get("/billing/summary").json()["orders"]) == 1
    assert balance(client) == 0


@pytest.mark.parametrize(
    "url",
    [
        "http://checkout.paystack.com/a",
        "https://attacker.example/a",
        "https://checkout.paystack.com.attacker.example/a",
        "https://[bad",
    ],
)
def test_unexpected_checkout_url_rejected(payments, monkeypatch, url):
    client, _, _, _ = payments

    async def bad_url(method, path, config, payload):
        return {"reference": payload["reference"], "authorization_url": url}

    monkeypatch.setattr(billing, "provider", bad_url)
    assert checkout(client).status_code == 502
    assert balance(client) == 0


def test_bounded_and_well_formed_payment_requests(payments):
    client, _, _, _ = payments
    for raw in [b"[]", b"null", b'{"amount": NaN}', b"\xff"]:
        assert client.post("/billing/checkout", content=raw).status_code == 400
    assert (
        client.post("/billing/checkout", content=b"a" * (billing.MAX_BODY + 1)).status_code == 413
    )
    for _ in range(10):
        assert checkout(client).status_code == 200
    assert checkout(client).status_code == 429


def test_settlement_storage_failure_rolls_back_before_acknowledging(payments):
    client, root, _, charges = payments
    reference = checkout(client).json()["reference"]
    with billing.database(root) as db:
        db.execute("""CREATE TRIGGER simulate_full_disk BEFORE INSERT ON ledger
                      BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END""")
    assert webhook(client, charges[reference]).status_code == 500
    with billing.database(root) as db:
        assert db.execute("SELECT COUNT(*) FROM settlements").fetchone()[0] == 0
        assert db.execute("SELECT state FROM orders").fetchone()[0] == "pending"
        db.execute("DROP TRIGGER simulate_full_disk")
    assert balance(client) == 0
    assert webhook(client, charges[reference]).status_code == 200
    assert balance(client) == 1


# ---------------------------------------------------------------- match credits
def buy(client, root, charges, n=1):
    for _ in range(n):
        ref = checkout(client).json()["reference"]
        assert client.post("/billing/verify", json={"reference": ref}).json()["state"] == "paid"
    return ref


def test_credits_are_not_needed_unless_switched_on(payments):
    client, root, _, _ = payments
    billing.check_credit(root, OWNER)
    billing.take_credit(root, OWNER, "a" * 32)
    billing.return_credit(root, "a" * 32)
    assert not list(root.glob("billing-*"))


def test_a_match_takes_one_credit_once_and_gives_it_back_once(payments, monkeypatch):
    client, root, _, charges = payments
    monkeypatch.setenv("VISION_REQUIRE_CREDITS", "1")
    job, other = "a" * 32, "c" * 32
    with pytest.raises(billing.CreditRequired):
        billing.check_credit(root, OWNER)
    with pytest.raises(billing.CreditRequired):
        billing.take_credit(root, None, job)
    buy(client, root, charges)
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda _: billing.take_credit(root, OWNER, job), range(8)))
    assert balance(client) == 0
    with pytest.raises(billing.CreditRequired):
        billing.take_credit(root, OWNER, other)
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda _: billing.return_credit(root, job), range(8)))
    assert balance(client) == 1
    # Retried after the refund: paid again, and only once.
    billing.take_credit(root, OWNER, job)
    billing.take_credit(root, OWNER, job)
    assert balance(client) == 0


def test_two_matches_cannot_share_the_last_credit(payments, monkeypatch):
    client, root, _, charges = payments
    monkeypatch.setenv("VISION_REQUIRE_CREDITS", "1")
    buy(client, root, charges)

    def take(i):
        try:
            billing.take_credit(root, OWNER, f"{i:032x}")
            return 1
        except billing.CreditRequired:
            return 0

    with ThreadPoolExecutor(8) as pool:
        assert sum(pool.map(take, range(8))) == 1
    assert balance(client) == 0


@pytest.fixture
def matches(payments, monkeypatch):
    """The real upload and work() path with a stand-in engine: `run` decides the outcome."""
    from app.vision import server

    client, root, _, charges = payments
    monkeypatch.setenv("VISION_REQUIRE_CREDITS", "1")
    monkeypatch.setattr(server, "active", None)
    monkeypatch.setattr(server, "check_models", lambda *a: None)
    monkeypatch.setattr(server, "check_full_match", lambda: None)
    monkeypatch.setattr(server, "_gpu_only", lambda status: False)
    monkeypatch.setattr(server.gpu, "modal_enabled", lambda: False)
    monkeypatch.setattr(server, "_auto_venue", lambda *a: None)
    monkeypatch.setattr(server, "probe", lambda path: {"fps": 25, "frameCount": 100, "width": 64, "height": 36, "duration": 4.0})
    outcome = {"run": lambda out: out.write_text("{}")}
    monkeypatch.setattr(server, "run_video", lambda video, out, **kw: outcome["run"](out))

    def upload(**query):
        import time

        params = {"title": "M", "size": 4, "requestId": uuid.uuid4().hex, **query}
        made = client.post("/jobs", params=params, headers={"content-type": "video/mp4"})
        if made.status_code != 200:
            return made
        job = made.json()["id"]
        assert client.put(f"/jobs/{job}/video?offset=0", content=b"abcd").status_code == 200
        started = client.post(f"/jobs/{job}/start")
        assert started.status_code == 200, started.text
        for _ in range(200):
            status = client.get(f"/jobs/{job}").json()
            if status["status"] in ("completed", "failed", "cancelled") and server.active is None:
                return status
            time.sleep(0.02)
        raise AssertionError(status)

    return client, root, charges, outcome, upload


def test_a_full_match_is_refused_before_its_upload_without_a_credit(matches):
    client, root, _, _, upload = matches
    refused = upload()
    assert refused.status_code == 402 and refused.json()["code"] == "credit-required"
    assert not list(root.glob("*/status.json"))
    link = client.post("/jobs/from-url", params={"url": "https://youtu.be/dQw4w9WgXcQ"})
    assert link.status_code == 402
    # The free test still works, and costs nothing.
    assert upload(diagnostic="true")["status"] == "completed"
    assert client.get("/health").json()["creditsRequired"] is True


def test_a_report_costs_a_credit_and_a_failed_analysis_costs_nothing(matches):
    client, root, charges, outcome, upload = matches
    buy(client, root, charges, 2)

    def crash(out):
        raise RuntimeError("engine")

    outcome["run"] = crash
    failed = upload()
    assert failed["status"] == "failed" and balance(client) == 2
    outcome["run"] = lambda out: out.write_text("{}")
    assert client.post(f"/jobs/{failed['id']}/retry").status_code == 200
    import time

    for _ in range(200):
        if client.get(f"/jobs/{failed['id']}").json()["status"] == "completed":
            break
        time.sleep(0.02)
    assert balance(client) == 1
    # Deleting a delivered report is not a refund.
    time.sleep(0.05)
    assert client.delete(f"/jobs/{failed['id']}").status_code == 200
    assert balance(client) == 1
    assert upload()["status"] == "completed" and balance(client) == 0
    assert upload().status_code == 402


def test_an_unfinished_paid_match_that_is_deleted_returns_its_credit(matches):
    from app.vision import server

    client, root, charges, _, upload = matches
    buy(client, root, charges)
    done = upload()
    status = json.loads((root / done["id"] / "status.json").read_text())
    (root / done["id"] / "status.json").write_text(json.dumps({**status, "status": "interrupted"}))
    assert balance(client) == 0 and server.active is None
    assert client.delete(f"/jobs/{done['id']}").status_code == 200
    assert balance(client) == 1


# ---------------------------------------------------------------- live money
@pytest.fixture
def live(payments, monkeypatch):
    client, root, calls, charges = payments
    monkeypatch.setenv("PAYSTACK_SECRET_KEY", "sk_live_fixture")
    monkeypatch.setenv("PAYSTACK_LIVE", "1")
    monkeypatch.setenv("PAYSTACK_PRICE_CENTS", "9900")
    return client, root, calls, charges


def test_a_live_key_needs_the_switch_a_price_and_https(live, monkeypatch):
    client, _, _, _ = live
    assert client.get("/billing/summary").json()["liveEnabled"] is True
    for name, value in (("PAYSTACK_LIVE", "0"), ("PAYSTACK_PRICE_CENTS", ""), ("PAYSTACK_CALLBACK_URL", "http://localhost/billing")):
        with monkeypatch.context() as m:
            m.setenv(name, value)
            assert checkout(client).status_code == 503, name


def test_live_and_test_money_never_mix(live, monkeypatch):
    client, root, _, charges = live
    ref = checkout(client).json()["reference"]
    assert ref.startswith("pllive-")
    # A test-domain payment cannot settle a live order.
    assert client.post("/billing/verify", json={"reference": ref}).status_code == 409
    charges[ref]["domain"] = "live"
    assert client.post("/billing/verify", json={"reference": ref}).json() == {"state": "paid", "reference": ref, "mode": "live"}
    assert balance(client) == 1
    monkeypatch.setenv("PAYSTACK_SECRET_KEY", SECRET)
    assert balance(client) == 0


def test_the_receipt_moves_credits_to_a_new_phone_once(payments):
    client, root, _, charges = payments
    ref = buy(client, root, charges)
    phone = {"x-pitchlens-owner": "d" * 32}

    def restore(**body):
        return client.post("/billing/restore", json={"reference": ref, "email": EMAIL, **body}, headers=phone)

    assert restore(email="thief@example.com").status_code == 404
    assert restore(reference="pltest-" + "0" * 32).status_code == 404
    assert restore(email=None).status_code == 404
    assert restore(email=" Operator@Example.com ").json() == {"balance": 1}
    assert restore().json() == {"balance": 1}
    assert balance(client) == 0


def test_a_full_refund_takes_the_credit_back_once(payments):
    client, root, _, charges = payments
    ref = buy(client, root, charges)
    refund = {"transaction_reference": ref, "amount": "1500", "currency": "ZAR", "status": "processed"}
    assert webhook(client, {**refund, "amount": 500}, event="refund.processed").json().get("ignored")
    assert balance(client) == 1
    for _ in range(2):
        assert webhook(client, refund, event="refund.processed").status_code == 200
    assert balance(client) == 0
    # A late redelivery of the original charge does not bring it back.
    assert webhook(client, charges[ref]).status_code == 200
    assert balance(client) == 0
    assert client.get("/billing/summary").json()["orders"][0]["state"] == "refunded"
    assert webhook(client, {**refund, "transaction_reference": "someone-else"}, event="refund.processed").json()["ignored"]


# ---------------------------------------------------------------- found in review
def settled(client, job):
    import time

    from app.vision import server

    for _ in range(300):
        status = client.get(f"/jobs/{job}").json()
        if status["status"] in ("completed", "failed", "cancelled") and server.active is None:
            return status
        time.sleep(0.01)
    raise AssertionError(status)


def test_a_retry_cannot_slip_in_before_the_refund(matches, monkeypatch):
    """The worker must not be free while the stopped run's credit is still out."""
    from app.vision import server

    client, root, charges, outcome, upload = matches
    buy(client, root, charges)
    seen = []
    real = billing.return_credit

    def slow(where, job_id):
        seen.append((server.active, server.lock._is_owned()))
        real(where, job_id)

    monkeypatch.setattr(billing, "return_credit", slow)

    def crash(out):
        raise RuntimeError("engine")

    outcome["run"] = crash
    job = upload()["id"]
    assert seen == [(job, True)]
    outcome["run"] = lambda out: out.write_text("{}")
    assert client.post(f"/jobs/{job}/retry").status_code == 200
    assert settled(client, job)["status"] == "completed"
    assert balance(client) == 0


def test_a_start_that_breaks_after_payment_returns_the_credit(matches, monkeypatch):
    from app.vision import server

    client, root, charges, _, upload = matches
    buy(client, root, charges)

    def full():
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(server, "record_start", full)
    with pytest.raises(AssertionError):
        upload()
    assert balance(client) == 1


def test_a_run_that_fails_after_writing_its_report_does_not_hand_it_out(matches):
    client, root, charges, outcome, upload = matches
    buy(client, root, charges)

    def late(out):
        out.write_text("{}")
        raise OSError(28, "No space left on device")

    outcome["run"] = late
    job = upload()["id"]
    assert balance(client) == 1
    assert client.get(f"/jobs/{job}/result").status_code != 200


@pytest.mark.parametrize("change", [{"attempts": 3}, {"video": None}])
def test_an_interrupted_match_that_cannot_be_retried_returns_its_credit(matches, change):
    from app.vision import server

    client, root, charges, _, upload = matches
    buy(client, root, charges)
    path = root / upload()["id"] / "status.json"
    status = {**json.loads(path.read_text()), "status": "interrupted"}
    path.write_text(json.dumps(status))
    server.return_owed_credits()
    assert balance(client) == 0  # Retry still works, on the credit it holds
    path.write_text(json.dumps({**status, **change}))
    server.return_owed_credits()
    server.return_owed_credits()
    assert balance(client) == 1


def test_a_broken_ledger_never_stops_someone_deleting_their_match(matches, monkeypatch):
    import sqlite3

    client, root, charges, _, upload = matches
    buy(client, root, charges)
    job = upload()["id"]
    path = root / job / "status.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), "status": "failed"}))

    def broken(where, job_id):
        assert not (where / job_id / "video").exists()  # space was freed first
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(billing, "return_credit", broken)
    assert client.delete(f"/jobs/{job}").status_code == 200
    assert not (root / job).exists()


def test_a_receipt_moves_only_what_its_payer_bought(payments):
    client, root, _, charges = payments
    ref = buy(client, root, charges)
    friend = {"x-pitchlens-owner": "d" * 32}
    receipt = {"reference": ref, "email": EMAIL}
    assert client.post("/billing/restore", json=receipt, headers=friend).json() == {"balance": 1}
    for _ in range(5):
        made = client.post("/billing/checkout", json={"email": "friend@example.com", "requestId": uuid.uuid4().hex}, headers=friend)
        client.post("/billing/verify", json={"reference": made.json()["reference"]}, headers=friend)
    # The first buyer still has the receipt: it never reaches the friend's own five.
    for _ in range(3):
        assert client.post("/billing/restore", json=receipt).json() == {"balance": 1}
    assert client.get("/billing/summary", headers=friend).json()["balance"] == 5


def test_a_credit_returned_to_a_lost_phone_can_still_be_moved(payments, monkeypatch):
    client, root, _, charges = payments
    monkeypatch.setenv("VISION_REQUIRE_CREDITS", "1")
    ref = buy(client, root, charges, 2)
    job = "a" * 32
    billing.take_credit(root, OWNER, job)
    phone = {"x-pitchlens-owner": "d" * 32}

    def restore():
        return client.post("/billing/restore", json={"reference": ref, "email": EMAIL}, headers=phone).json()["balance"]

    assert restore() == 1
    billing.return_credit(root, job)  # back to the browser that paid
    assert balance(client) == 1
    assert restore() == 2 and restore() == 2 and balance(client) == 0


def test_a_refund_that_overtakes_its_charge_leaves_no_credit(payments):
    client, _, _, charges = payments
    ref = checkout(client).json()["reference"]
    refund = {"transaction_reference": ref, "amount": 1500, "currency": "ZAR"}
    assert webhook(client, refund, event="refund.processed").json() == {"received": True}
    assert webhook(client, charges[ref]).status_code == 200
    assert balance(client) == 0


def test_a_payment_settles_with_the_browser_that_holds_the_order(payments):
    client, root, _, charges = payments
    ref = checkout(client).json()["reference"]
    before = billing.order_for(root, ref)
    phone = "d" * 32
    with billing.database(root) as db:
        db.execute("UPDATE orders SET owner=?", (hashlib.sha256(phone.encode()).hexdigest(),))
    billing.settle(root, before, charges[ref])
    assert balance(client) == 0
    assert client.get("/billing/summary", headers={"x-pitchlens-owner": phone}).json()["balance"] == 1
