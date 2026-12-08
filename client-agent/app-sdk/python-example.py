"""
Drop-in Monitoring Helper for Python Client Apps

1. GlitchTip (Sentry-compatible) error tracking via `pip install sentry-sdk`
2. Optional app-embedded heartbeat push via stdlib urllib (zero extra deps)
"""

import json
import os
import threading
import time
import urllib.request


def init_error_tracking():
    dsn = os.getenv("SENTRY_DSN")
    if not dsn:
        return
    import sentry_sdk

    sentry_sdk.init(
        dsn=dsn,
        environment=os.getenv("MONITOR_ENV", "production"),
        release=os.getenv("APP_VERSION", "1.0.0"),
        traces_sample_rate=0.0,
    )
    sentry_sdk.set_tag("client_id", os.getenv("MONITOR_CLIENT_ID", "unknown-client"))


def send_heartbeat(
    *,
    app: str = "python-api",
    version: str = "1.0.0",
    db_ok: bool = True,
    http_ok: bool = True,
    ssl_days_left: int | None = None,
    message: str | None = None,
    level: str = "info",
):
    ingest_url = os.getenv("MONITOR_INGEST_URL", "").rstrip("/")
    api_key = os.getenv("MONITOR_API_KEY", "")
    if not ingest_url or not api_key:
        return

    payload = {
        "app": app,
        "version": version,
        "status": "ok" if (db_ok and http_ok) else "degraded",
        "http_ok": http_ok,
        "db_ok": db_ok,
    }
    if ssl_days_left is not None:
        payload["ssl_days_left"] = ssl_days_left
    if message:
        payload["message"] = message
        payload["level"] = level

    req = urllib.request.Request(
        f"{ingest_url}/api/v1/heartbeat",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return resp.status


def start_heartbeat_thread(check_db_fn=lambda: True, interval_seconds: int = 60):
    def _loop():
        while True:
            try:
                send_heartbeat(db_ok=bool(check_db_fn()))
            except Exception as exc:
                print(f"[monitoring] heartbeat error: {exc}")
            time.sleep(interval_seconds)

    t = threading.Thread(target=_loop, daemon=True)
    t.start()
    return t
