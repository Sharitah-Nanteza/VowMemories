import datetime
import html
import json
import os
import re
import sqlite3
import urllib.parse
import urllib.request
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, request
from flask_cors import CORS
from ai_engine import analyze_attendee_note

load_dotenv()

app = Flask(__name__)
CORS(app)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.getenv("BAGGA_SQLITE_PATH", os.path.join(BASE_DIR, "bagga_ussd.db"))
SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = (
    os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    or os.getenv("SUPABASE_ANON_KEY", "").strip()
)
DEFAULT_EVENT_CODE = os.getenv("BAGGA_DEFAULT_EVENT", "bagga-default").strip()

AT_USERNAME = os.getenv("AT_USERNAME", "sandbox").strip()
AT_API_KEY = os.getenv("AT_API_KEY", "").strip()
AT_SENDER_ID = os.getenv("AT_SENDER_ID", "").strip()


def normalize_event_code(raw: str | None) -> str:
    clean = re.sub(r"[^a-z0-9]+", "-", (raw or "").lower().strip()).strip("-")
    return clean or DEFAULT_EVENT_CODE


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS audience_members (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_code TEXT DEFAULT 'bagga-default',
                phone_number TEXT NOT NULL,
                preferred_lang TEXT DEFAULT 'en',
                notes_count INTEGER DEFAULT 0,
                last_seen_at TEXT NOT NULL,
                UNIQUE(event_code, phone_number)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS event_feedback (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_code TEXT DEFAULT 'bagga-default',
                source TEXT DEFAULT 'ussd',
                phone_number TEXT,
                language_code TEXT DEFAULT 'en',
                category TEXT DEFAULT 'GENERAL',
                table_zone TEXT DEFAULT 'USSD',
                note TEXT NOT NULL,
                translation TEXT DEFAULT '',
                suggested_reply TEXT DEFAULT '',
                urgency TEXT DEFAULT 'NORMAL',
                resolved INTEGER DEFAULT 0,
                created_at TEXT NOT NULL
            )
            """
        )
        for table in ("audience_members", "event_feedback"):
            cols = [
                r["name"]
                for r in conn.execute(f"PRAGMA table_info({table})").fetchall()
            ]
            if "event_code" not in cols:
                conn.execute(
                    f"ALTER TABLE {table} ADD COLUMN event_code TEXT DEFAULT 'bagga-default'"
                )
        conn.commit()


def sync_to_supabase(table: str, payload: dict, on_conflict: str | None = None):
    if not SUPABASE_URL or not SUPABASE_KEY:
        return
    query = f"?on_conflict={urllib.parse.quote(on_conflict)}" if on_conflict else ""
    url = f"{SUPABASE_URL}/rest/v1/{table}{query}"
    prefer = (
        "resolution=merge-duplicates,return=minimal"
        if on_conflict
        else "return=minimal"
    )

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "apikey": SUPABASE_KEY,
            "Authorization": f"Bearer {SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": prefer,
        },
        method="POST",
    )
    try:
        urllib.request.urlopen(req, timeout=4.0).close()
    except Exception as exc:
        app.logger.warning("Supabase sync skipped (%s): %s", table, exc)


def upsert_audience_and_save_note(
    phone: str, lang_code: str, raw_text: str, event_code: str
):
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    triage = analyze_attendee_note(raw_text, lang_code)

    with get_db() as conn:
        existing = conn.execute(
            "SELECT id, notes_count FROM audience_members WHERE phone_number = ? AND event_code = ?",
            (phone, event_code),
        ).fetchone()
        next_count = (existing["notes_count"] if existing else 0) + 1

        if existing:
            conn.execute(
                """
                UPDATE audience_members
                SET preferred_lang = ?, notes_count = ?, last_seen_at = ?
                WHERE id = ?
                """,
                (lang_code, next_count, now_iso, existing["id"]),
            )
        else:
            conn.execute(
                """
                INSERT INTO audience_members (event_code, phone_number, preferred_lang, notes_count, last_seen_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (event_code, phone, lang_code, next_count, now_iso),
            )

        cur = conn.execute(
            """
            INSERT INTO event_feedback (
                event_code, source, phone_number, language_code, category, table_zone,
                note, translation, suggested_reply, urgency, resolved, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (
                event_code,
                "ussd",
                phone,
                lang_code,
                triage["category"],
                "USSD",
                f"[{lang_code}] {raw_text}",
                triage["translation"],
                triage["suggested_reply"],
                triage["urgency"],
                now_iso,
            ),
        )
        note_id = cur.lastrowid
        conn.commit()

    sync_to_supabase(
        "audience_members",
        {
            "event_code": event_code,
            "phone_number": phone,
            "preferred_lang": lang_code,
            "notes_count": next_count,
            "last_seen_at": now_iso,
        },
        on_conflict="phone_number",
    )

    sync_to_supabase(
        "event_feedback",
        {
            "event_code": event_code,
            "source": "ussd",
            "phone_number": phone,
            "language_code": lang_code,
            "category": triage["category"],
            "table_zone": "USSD",
            "note": f"[{lang_code}] {raw_text}",
            "is_urgent": triage["urgency"] == "HIGH",
            "urgency": triage["urgency"],
            "resolved": False,
        },
    )

    return note_id, triage


def send_sms(recipients: list[str], message: str) -> dict:
    clean_recipients = [r.strip() for r in recipients if r and r.strip()]
    clean_msg = (message or "").strip()
    if not clean_recipients or not clean_msg:
        return {"sent": False, "reason": "Missing recipients or message"}

    if not AT_API_KEY:
        app.logger.info("SMS dry-run to %s: %s", clean_recipients, clean_msg)
        return {"sent": True, "mode": "dry_run", "count": len(clean_recipients)}

    endpoint = (
        "https://api.sandbox.africastalking.com/version1/messaging"
        if AT_USERNAME == "sandbox"
        else "https://api.africastalking.com/version1/messaging"
    )
    form_data = {
        "username": AT_USERNAME,
        "to": ",".join(clean_recipients),
        "message": clean_msg,
    }
    if AT_SENDER_ID:
        form_data["from"] = AT_SENDER_ID

    req = urllib.request.Request(
        endpoint,
        data=urllib.parse.urlencode(form_data).encode("utf-8"),
        headers={
            "apiKey": AT_API_KEY,
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=6.0) as resp:
        return {"sent": True, "mode": "live", "raw": resp.read().decode("utf-8")}


@app.route("/", methods=["GET"])
def index():
    return jsonify(
        {
            "service": "bagga-multi-event-backend",
            "status": "running",
            "endpoints": [
                "/health",
                "/ussd",
                "/api/organizer/reply",
                "/api/organizer/thankyou",
                "/report/pdf",
            ],
        }
    )


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok", "service": "bagga-multi-event-backend"})


@app.route("/ussd", methods=["POST", "GET"])
def ussd_callback():
    phone = (request.values.get("phoneNumber") or "").strip()
    text = (request.values.get("text") or "").strip()
    event_code = normalize_event_code(request.values.get("event_code"))
    parts = [p.strip() for p in text.split("*") if p.strip()] if text else []

    if len(parts) == 0:
        return Response(
            "CON Bagga Event Desk\n1. English\n2. Luganda\n3. Kiswahili",
            mimetype="text/plain",
        )

    lang_map = {"1": "en", "2": "lg", "3": "sw"}
    lang_code = lang_map.get(parts[0], "en")

    if len(parts) == 1:
        prompts = {
            "en": "CON Enter your note or venue issue:",
            "lg": "CON Wandika obubaka bwo oba ky'oyagala bateesiteesi bamanye:",
            "sw": "CON Andika ujumbe wako au hali ya ukumbi:",
        }
        return Response(prompts[lang_code], mimetype="text/plain")

    note_text = "*".join(parts[1:])
    _, triage = upsert_audience_and_save_note(
        phone, lang_code, note_text, event_code
    )

    end_msgs = {
        "en": f"END Received ({triage['category']}). Thank you for using Bagga.",
        "lg": f"END Kifuniddwa ({triage['category']}). Webale okukozesa Bagga.",
        "sw": f"END Imepokelewa ({triage['category']}). Asante kwa kutumia Bagga.",
    }
    return Response(end_msgs[lang_code], mimetype="text/plain")


@app.route("/api/organizer/reply", methods=["POST"])
def organizer_reply():
    data = request.get_json(silent=True) or {}
    phone = (data.get("phone_number") or "").strip()
    message = (data.get("message") or "").strip()
    if not phone or not message:
        return jsonify({"error": "phone_number and message are required"}), 400
    result = send_sms([phone], message)
    return jsonify(result)


@app.route("/api/organizer/thankyou", methods=["POST"])
def organizer_broadcast():
    data = request.get_json(silent=True) or {}
    message = (data.get("message") or "").strip()
    event_code = normalize_event_code(data.get("event_code"))
    if not message:
        return jsonify({"error": "message is required"}), 400

    with get_db() as conn:
        rows = conn.execute(
            "SELECT phone_number FROM audience_members WHERE event_code = ?",
            (event_code,),
        ).fetchall()
    phones = [r["phone_number"] for r in rows]
    result = send_sms(phones, message)
    return jsonify(result)


@app.route("/report/pdf", methods=["GET"])
def post_event_report():
    event_code = normalize_event_code(request.args.get("event_code"))
    with get_db() as conn:
        notes = conn.execute(
            "SELECT * FROM event_feedback WHERE event_code = ? ORDER BY created_at DESC",
            (event_code,),
        ).fetchall()
        audience = conn.execute(
            "SELECT * FROM audience_members WHERE event_code = ? ORDER BY notes_count DESC",
            (event_code,),
        ).fetchall()

    total_notes = len(notes)
    high_count = sum(1 for n in notes if str(n["urgency"]).upper() == "HIGH")
    resolved_count = sum(1 for n in notes if int(n["resolved"] or 0) == 1)
    health_pct = (
        100
        if total_notes == 0
        else max(
            20,
            min(100, 100 - ((total_notes - resolved_count) * 6 + high_count * 10)),
        )
    )

    rows_html = "".join(
        f"<tr>"
        f"<td>{html.escape(str(n['created_at'])[:19])}</td>"
        f"<td>{html.escape(str(n['phone_number'] or 'Web'))}</td>"
        f"<td>{html.escape(str(n['language_code'] or 'en').upper())}</td>"
        f"<td>{html.escape(str(n['category'] or 'GENERAL'))}</td>"
        f"<td>{html.escape(str(n['urgency'] or 'NORMAL'))}</td>"
        f"<td>{html.escape(str(n['note'] or ''))}</td>"
        f"</tr>"
        for n in notes
    )

    doc = f"""<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Bagga Post-Event Report — {html.escape(event_code)}</title>
  <style>
    body {{ font-family: Arial, sans-serif; margin: 2rem; color: #1f1f1f; }}
    h1 {{ margin-bottom: 0.25rem; }}
    .meta {{ color: #555; margin-bottom: 1.5rem; }}
    .kpis {{ display: flex; gap: 1rem; margin-bottom: 1.5rem; flex-wrap: wrap; }}
    .kpi {{ border: 1px solid #ddd; border-radius: 8px; padding: 0.85rem 1.1rem; }}
    table {{ width: 100%; border-collapse: collapse; font-size: 0.9rem; }}
    th, td {{ border: 1px solid #ddd; padding: 0.55rem; text-align: left; }}
    th {{ background: #f5f2ee; }}
    @media print {{ .no-print {{ display: none; }} }}
  </style>
</head>
<body>
  <button class="no-print" onclick="window.print()" style="float:right;padding:0.5rem 0.9rem;">Print / Save PDF</button>
  <h1>Bagga Post-Event Telemetry Report</h1>
  <div class="meta">Event Code: <strong>{html.escape(event_code)}</strong> • Generated: {html.escape(datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'))}</div>
  <div class="kpis">
    <div class="kpi"><strong>Venue Health Index:</strong> {health_pct}%</div>
    <div class="kpi"><strong>Total Notes:</strong> {total_notes}</div>
    <div class="kpi"><strong>High Urgency:</strong> {high_count}</div>
    <div class="kpi"><strong>Captured Audience:</strong> {len(audience)}</div>
  </div>
  <table>
    <thead>
      <tr><th>Time</th><th>Attendee</th><th>Lang</th><th>Category</th><th>Urgency</th><th>Note</th></tr>
    </thead>
    <tbody>{rows_html or '<tr><td colspan="6">No notes recorded yet for this event.</td></tr>'}</tbody>
  </table>
</body>
</html>"""
    return Response(doc, mimetype="text/html")


init_db()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")), debug=True)