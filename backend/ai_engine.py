import json
import os
import re
import urllib.error
import urllib.request


VALID_CATEGORIES = {"PRAISE", "SOUND/AUDIO", "AC/FACILITIES", "GENERAL"}
VALID_URGENCIES = {"HIGH", "NORMAL"}


def heuristic_triage(text: str, language_code: str = "en") -> dict:
    clean = (text or "").strip()
    lower = clean.lower()
    lang = (language_code or "en").lower()

    high_keywords = [
        "urgent", "emergency", "help", "broken", "off", "no power", "blackout",
        "too hot", "ac", "air", "heat", "smoke", "spill", "fight", "medical",
        "bleed", "faint", "mic dead", "no sound", "feedback", "echo",
        "mangu", "buyambi", "kyokya", "omuliro", "ddoboozi", "amasannyalaze",
        "haraka", "msaada", "moto", "joto", "sauti", "umeme", "dharura",
    ]
    praise_keywords = [
        "great", "amazing", "awesome", "love", "lovely", "best", "wonderful",
        "congrats", "congratulations", "well done", "nice", "perfect",
        "kirungi", "kinyirira", "webale", "asiibye", "mpisa",
        "nzuri", "hongera", "asante", "poa", "vizuri",
    ]
    sound_keywords = [
        "sound", "mic", "microphone", "speaker", "music", "dj", "mc", "audio",
        "volume", "loud", "quiet", "echo", "ddoboozi", "miziki", "sauti", "kipaza",
    ]
    facility_keywords = [
        "ac", "aircon", "air conditioning", "hot", "cold", "seat", "seating",
        "chair", "toilet", "restroom", "water", "food", "drink", "parking",
        "tent", "light", "lighting", "kyokya", "entebe", "amazzi", "emmere",
        "joto", "kiti", "maji", "chakula", "choo",
    ]

    urgency = "HIGH" if any(k in lower for k in high_keywords) else "NORMAL"

    if any(k in lower for k in sound_keywords):
        category = "SOUND/AUDIO"
    elif any(k in lower for k in facility_keywords):
        category = "AC/FACILITIES"
    elif any(k in lower for k in praise_keywords) and urgency == "NORMAL":
        category = "PRAISE"
    else:
        category = "GENERAL"

    suggested_replies = {
        "lg": {
            "PRAISE": "Webale nnyo okwetaba mu mukolo gwaffe! Tusanyuse nnyo okufuna obubaka bwo.",
            "SOUND/AUDIO": "Webale okututegeeza. Ttiimu y'amaloboozi erongoosa embeera kati.",
            "AC/FACILITIES": "Webale okututegeeza. Abateesiteesi bajja kukuyamba mangu.",
            "GENERAL": "Webale nnyo olw'obubaka bwo. Ttiimu yaffe ebulaba.",
        },
        "sw": {
            "PRAISE": "Asante sana kwa kujumuika nasi! Tunashukuru kwa ujumbe wako.",
            "SOUND/AUDIO": "Asante kwa kutujulisha. Timu ya sauti inashughulikia hili sasa.",
            "AC/FACILITIES": "Asante kwa taarifa. Waandaaji wanashughulikia haraka.",
            "GENERAL": "Asante kwa ujumbe wako. Timu yetu imeupokea.",
        },
        "en": {
            "PRAISE": "Thank you for celebrating with us! We appreciate your kind note.",
            "SOUND/AUDIO": "Thanks for flagging this. Our sound team is checking the audio now.",
            "AC/FACILITIES": "Thanks for letting us know. Our venue team is attending to this right away.",
            "GENERAL": "Thank you for your note. Our event team has received it.",
        },
    }

    lang_bucket = suggested_replies.get(lang, suggested_replies["en"])
    suggested_reply = lang_bucket.get(category, lang_bucket["GENERAL"])

    return {
        "category": category,
        "urgency": urgency,
        "translation": clean,
        "suggested_reply": suggested_reply,
        "engine": "heuristic_fallback",
    }


def analyze_attendee_note(text: str, language_code: str = "en") -> dict:
    clean = (text or "").strip()
    lang = (language_code or "en").lower()
    fallback = heuristic_triage(clean, lang)

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key or not clean:
        return fallback

    model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent?key={api_key}"
    )

    prompt = (
        "You are Bagga's event triage assistant. Analyze the attendee note and return ONLY "
        "valid JSON with keys: category, urgency, translation, suggested_reply.\n"
        "Allowed category values: PRAISE, SOUND/AUDIO, AC/FACILITIES, GENERAL.\n"
        "Allowed urgency values: HIGH, NORMAL.\n"
        "translation: clear English translation of the note.\n"
        f"suggested_reply: brief polite reply in language code '{lang}'.\n"
        f"Note ({lang}): {clean}"
    )

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.2},
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=4.5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        raw_text = (
            body.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "")
            .strip()
        )
        cleaned_json = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.S)
        parsed = json.loads(cleaned_json)

        category = str(parsed.get("category", fallback["category"])).upper()
        if category not in VALID_CATEGORIES:
            category = fallback["category"]

        urgency = str(parsed.get("urgency", fallback["urgency"])).upper()
        if urgency not in VALID_URGENCIES:
            urgency = fallback["urgency"]

        return {
            "category": category,
            "urgency": urgency,
            "translation": str(parsed.get("translation") or clean).strip(),
            "suggested_reply": str(
                parsed.get("suggested_reply") or fallback["suggested_reply"]
            ).strip(),
            "engine": "gemini",
        }
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError, json.JSONDecodeError):
        return fallback