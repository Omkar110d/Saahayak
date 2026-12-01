"""Multilingual Intake Agent with Gemini 2.5 Flash + offline deterministic fallback."""

from __future__ import annotations

import base64
import json
import os
import re
from typing import Any

from dotenv import load_dotenv
from google import genai
from google.genai import types
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.database import BASE_DIR, CategoryMaster

load_dotenv(BASE_DIR / ".env", override=True)

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")

TALUKA_LIST = [
    "Nanded",
    "Ardhapur",
    "Mudkhed",
    "Bhokar",
    "Biloli",
    "Degloor",
    "Kandhar",
    "Loha",
    "Naigaon",
    "Hadgaon",
    "Kinwat",
    "Mahur",
    "Dharmabad",
    "Umri",
    "Himayatnagar",
    "Mukhed",
]

LOCALITY_TO_TALUKA = {
    "vazirabad": "Nanded",
    "wazirabad": "Nanded",
    "taroda": "Nanded",
    "shivaji nagar": "Nanded",
    "itwara": "Nanded",
    "cidco": "Nanded",
    "nanded": "Nanded",
    "lahan": "Ardhapur",
    "malegaon": "Ardhapur",
    "ardhapur": "Ardhapur",
    "barad": "Mudkhed",
    "mughat": "Mudkhed",
    "mudkhed": "Mudkhed",
    "thara": "Bhokar",
    "kinhi": "Bhokar",
    "bhokar": "Bhokar",
    "kuntur": "Biloli",
    "gunj": "Biloli",
    "biloli": "Biloli",
    "hanegaon": "Degloor",
    "shirur": "Degloor",
    "degloor": "Degloor",
    "bahadarpura": "Kandhar",
    "pangri": "Kandhar",
    "kandhar": "Kandhar",
    "sonkhed": "Loha",
    "malgund": "Loha",
    "loha": "Loha",
    "rui": "Naigaon",
    "narsi": "Naigaon",
    "naigaon": "Naigaon",
    "tamsa": "Hadgaon",
    "pimparkhed": "Hadgaon",
    "hadgaon": "Hadgaon",
    "islapur": "Kinwat",
    "dhanora": "Kinwat",
    "kinwat": "Kinwat",
    "wai": "Mahur",
    "anjankhed": "Mahur",
    "mahur": "Mahur",
    "babulgaon": "Dharmabad",
    "karkheli": "Dharmabad",
    "dharmabad": "Dharmabad",
    "takli": "Umri",
    "sindhi": "Umri",
    "umri": "Umri",
    "pota": "Himayatnagar",
    "pathrad": "Himayatnagar",
    "himayatnagar": "Himayatnagar",
    "jamb": "Mukhed",
    "ravi": "Mukhed",
    "mukhed": "Mukhed",
}

# Ordered rules: sensitive / critical safety patterns checked first
CATEGORY_KEYWORD_RULES: list[tuple[str, str, list[str]]] = [
    (
        "C017",
        "CRITICAL",
        [
            "women safety",
            "woman safety",
            "harassment",
            "stalking",
            "molest",
            "eve teasing",
            "unsafe for women",
            "mahila",
            "chedchad",
            "vinaybhang",
            "महिला",
            "छेड़छाड़",
            "छेडछाड",
            "विनयभंग",
            "अत्याचार",
        ],
    ),
    (
        "C018",
        "CRITICAL",
        [
            "child safety",
            "child protection",
            "child abuse",
            "missing child",
            "minor safety",
            "bal suraksha",
            "बाल",
            "मुलगी",
            "मुलगा",
            "बच्चे",
        ],
    ),
    (
        "C010",
        "CRITICAL",
        [
            "exposed wire",
            "live wire",
            "hanging wire",
            "electrical hazard",
            "electric shock",
            "short circuit",
            "sparking wire",
            "current",
            "खुला तार",
            "तांबेचा तार",
            "विजेची तार",
            "करंट",
            "शॉर्ट सर्किट",
            "धोकादायक तार",
        ],
    ),
    (
        "C026",
        "CRITICAL",
        [
            "public safety threat",
            "immediate threat",
            "bribe",
            "bribery",
            "extortion",
            "corruption",
            "threatened",
            "violence",
            "weapon",
            "assault",
            "police liaison",
            "लाच",
            "रिश्वत",
            "दहशत",
            "हल्ला",
            "खतरा",
            "धमकी",
            "जीवितास धोका",
        ],
    ),
    (
        "C030",
        "HIGH",
        [
            "confidential medical",
            "private health",
            "denied medical",
            "medical privacy",
            "गोपनीय वैद्यकीय",
            "गोपनीय आरोग्य",
        ],
    ),
    (
        "C027",
        "CRITICAL",
        [
            "flood",
            "flooding",
            "storm",
            "waterlogging",
            "cyclone",
            "landslide",
            "पूर",
            "वादळ",
            "बाढ़",
            "जलभराव",
        ],
    ),
    (
        "C003",
        "HIGH",
        [
            "pipe leak",
            "pipeline",
            "leaking pipe",
            "burst pipe",
            "water leaking",
            "नल फुटला",
            "पाणी गळती",
            "पाइप लीक",
            "पाइपलाइन",
        ],
    ),
    (
        "C005",
        "HIGH",
        [
            "dirty water",
            "contaminated water",
            "water quality",
            "smell in water",
            "muddy water",
            "unusual colour",
            "विचित्र वास",
            "वासाचे पाणी",
            "दूषित पाणी",
            "गंदा पानी",
            "गढूळ पाणी",
        ],
    ),
    (
        "C004",
        "MEDIUM",
        [
            "water supply",
            "no water",
            "irregular water",
            "low water pressure",
            "pani nahi",
            "paani nahi",
            "पानी की सप्लाई",
            "अनियमित",
            "पाणीपुरवठा अनियमित",
            "पाणी नाही",
            "पाणीपुरवठा",
            "पानी नहीं",
        ],
    ),
    (
        "C008",
        "HIGH",
        [
            "drain",
            "drainage",
            "gutter",
            "sewer",
            "nala",
            "naali",
            "stagnating",
            "overflowing drain",
            "नाला",
            "नाली",
            "गटर",
            "तुंबलेली",
        ],
    ),
    (
        "C006",
        "MEDIUM",
        [
            "waste collection",
            "garbage collection",
            "garbage van",
            "trash not collected",
            "kachra gadi",
            "कचरा गाडी",
            "कचरा गाड़ी",
        ],
    ),
    (
        "C007",
        "MEDIUM",
        [
            "garbage",
            "litter",
            "open dumping",
            "trash",
            "kachra",
            "कचरा",
            "घाण",
            "गंदगी",
        ],
    ),
    (
        "C001",
        "HIGH",
        [
            "pothole",
            "potholes",
            "damaged road",
            "broken road",
            "road repair",
            "road crater",
            "asphalt",
            "khadda",
            "khadde",
            "rasta kharab",
            "sadak",
            "खड्डा",
            "खड्डे",
            "रस्ता",
            "सड़क",
            "गड्ढा",
            "गड्ढे",
        ],
    ),
    (
        "C002",
        "MEDIUM",
        ["footpath", "sidewalk", "pavement", "पडलेला फुटपाथ", "फुटपाथ"],
    ),
    (
        "C009",
        "MEDIUM",
        [
            "streetlight",
            "street light",
            "lamp post",
            "light not working",
            "dark street",
            "स्ट्रीट लाइट",
            "पथदिवे",
            "दिवे बंद",
            "बत्ती गुल",
        ],
    ),
    (
        "C012",
        "HIGH",
        [
            "public toilet",
            "toilet not clean",
            "unsafe sanitation",
            "shauchalay",
            "शौचालय",
            "स्वच्छतागृह",
        ],
    ),
    (
        "C011",
        "MEDIUM",
        [
            "health centre",
            "phc",
            "clinic",
            "hospital",
            "medical facility",
            "आरोग्य केंद्र",
            "दवाखाना",
            "अस्पताल",
        ],
    ),
    (
        "C014",
        "MEDIUM",
        [
            "land record",
            "7/12",
            "satbara",
            "mutation",
            "ferfar",
            "plot entry",
            "सातबारा",
            "फेरफार",
            "जमीन नोंद",
        ],
    ),
    (
        "C013",
        "LOW",
        [
            "certificate",
            "residence certificate",
            "caste certificate",
            "income certificate",
            "दाखला",
            "प्रमाणपत्र",
        ],
    ),
    (
        "C015",
        "MEDIUM",
        ["gram panchayat", "panchayat", "sarpanch", "ग्रामपंचायत"],
    ),
    (
        "C016",
        "LOW",
        ["park", "garden", "public space", "seating", "उद्यान", "बगीचा"],
    ),
    (
        "C019",
        "MEDIUM",
        [
            "welfare scheme",
            "pension",
            "benefit application",
            "yojana",
            "scholarship",
            "योजना",
            "पेन्शन",
        ],
    ),
    (
        "C020",
        "MEDIUM",
        [
            "school",
            "classroom",
            "washroom at school",
            "shala",
            "शाळा",
            "स्कूल",
        ],
    ),
    (
        "C021",
        "MEDIUM",
        ["bus stop", "bus shelter", "bus stand", "transport", "बस स्टॉप", "बस"],
    ),
    (
        "C023",
        "HIGH",
        ["canal", "irrigation", "kalva", "nahar", "कालवा", "सिंचन", "नहर"],
    ),
    (
        "C022",
        "MEDIUM",
        [
            "agriculture",
            "farmer",
            "crop",
            "extension visit",
            "kisan",
            "sheti",
            "शेती",
            "शेतकरी",
            "किसान",
        ],
    ),
    (
        "C024",
        "MEDIUM",
        ["veterinary", "livestock", "cattle", "animal", "stray", "पशुवैद्यकीय"],
    ),
    (
        "C025",
        "MEDIUM",
        ["ration", "pds", "fair price", "रेशन", "राशन"],
    ),
    (
        "C028",
        "LOW",
        ["wrong department", "misrouted", "चुकीचा विभाग"],
    ),
    (
        "C029",
        "HIGH",
        ["repeated", "recurring", "again and again", "unresolved", "पुन्हा पुन्हा"],
    ),
]


class IntakeDraft(BaseModel):
    """Strict structured draft returned by Intake Agent for citizen confirmation."""

    language: str = Field(description="Detected language code: en, hi, mr, or hinglish")
    category_id: str = Field(description="Matched category_id from CategoryMaster (C001-C030)")
    description: str = Field(description="Concise normalized summary of the citizen complaint")
    location: str = Field(default="", description="Specific locality, street, or landmark")
    taluka: str = Field(default="", description="Matched taluka name in Nanded district")
    urgency: str = Field(description="CRITICAL, HIGH, MEDIUM, or LOW")
    sentiment: str = Field(description="DISTRESSED, ANGRY, URGENT, CONCERNED, or NEUTRAL")
    confidence: float = Field(ge=0.0, le=1.0, description="Classification confidence 0.0-1.0")
    missing_details: list[str] = Field(
        default_factory=list,
        description="Clarifying questions if location, taluka, or details are vague",
    )


def _detect_language(text: str) -> str:
    if re.search(r"[\u0900-\u097F]", text):
        marathi_markers = (
            "आहे",
            "नाही",
            "येथे",
            "माझ्या",
            "रस्ता",
            "पाणी",
            "खड्डा",
            "कचरा",
            "कृपया",
            "तात्काळ",
            "पासून",
            "मध्ये",
            "शाळा",
            "गाव",
        )
        if any(tok in text for tok in marathi_markers):
            return "mr"
        return "hi"

    lowered = text.lower()
    hinglish_markers = (
        "pani",
        "paani",
        "rasta",
        "sadak",
        "khadda",
        "khadde",
        "kachra",
        "nahi",
        "hai",
        "ahe",
        "gali",
        "mohalla",
        "bijli",
        "nala",
        "naali",
        "kripya",
        "bahut",
    )
    if any(re.search(rf"\b{tok}\b", lowered) for tok in hinglish_markers):
        return "hinglish"
    return "en"


def _extract_location_and_taluka(text: str) -> tuple[str, str]:
    lowered = text.lower()
    for loc_key, taluka_val in LOCALITY_TO_TALUKA.items():
        if re.search(rf"\b{re.escape(loc_key)}\b", lowered):
            display_loc = loc_key.title() if loc_key != "cidco" else "CIDCO"
            return ("" if loc_key == taluka_val.lower() else display_loc), taluka_val

    for tal in TALUKA_LIST:
        if re.search(rf"\b{re.escape(tal.lower())}\b", lowered):
            return "", tal
    return "", ""


def _detect_sentiment(text: str, urgency: str) -> str:
    lowered = text.lower()
    if any(
        w in lowered
        for w in ("danger", "threat", "harass", "afraid", "scared", "confidential", "emergency", "धोका", "भीती")
    ):
        return "DISTRESSED"
    if any(
        w in lowered
        for w in ("useless", "worst", "pathetic", "angry", "fed up", "nobody cares", "त्रास")
    ):
        return "ANGRY"
    if urgency in {"CRITICAL", "HIGH"}:
        return "URGENT"
    return "CONCERNED"


def _deterministic_fallback(
    db: Session, raw_input: str, categories: list[CategoryMaster]
) -> tuple[IntakeDraft, str]:
    text = (raw_input or "").strip()
    lowered = text.lower()
    language = _detect_language(text)
    location, taluka = _extract_location_and_taluka(text)

    cat_map = {c.category_id: c for c in categories}
    matched_cat_id = "C028"
    matched_urgency = "MEDIUM"
    confidence = 0.58

    for cat_id, default_urg, keywords in CATEGORY_KEYWORD_RULES:
        hits = sum(1 for kw in keywords if kw in lowered)
        if hits > 0 and cat_id in cat_map:
            matched_cat_id = cat_id
            cat_row = cat_map[cat_id]
            matched_urgency = cat_row.default_priority or default_urg
            confidence = 0.89 if (hits >= 2 or location or taluka) else 0.86
            break

    if any(
        w in lowered
        for w in ("urgent", "immediately", "emergency", "accident", "danger", "तात्काळ", "तुरंत", "खतरा")
    ):
        if matched_urgency in {"LOW", "MEDIUM"}:
            matched_urgency = "HIGH"

    # Confidential / sensitive phrases boost urgency and ensure accuracy
    if any(w in lowered for w in ("confidential", "गोपनीय", "private")):
        if matched_cat_id == "C028":
            confidence = 0.60

    # Vague short inputs stay below 0.85 so Policy Gate routes to HUMAN_REVIEW
    if len(text.split()) < 4 or matched_cat_id == "C028" and "wrong department" not in lowered:
        confidence = min(confidence, 0.62)

    missing_details: list[str] = []
    if not taluka:
        missing_details.append(
            "Which taluka in Nanded district is affected (e.g., Nanded, Ardhapur, Bhokar, Kinwat)?"
        )
    if not location:
        missing_details.append(
            "Please share the nearest locality, ward, or landmark so field teams can locate the issue."
        )
    if confidence < 0.75:
        missing_details.append(
            "Could you describe the specific civic issue (e.g., pothole, water leak, streetlight, safety concern)?"
        )

    sentiment = _detect_sentiment(text, matched_urgency)
    description = text if len(text) <= 300 else text[:297] + "..."

    draft = IntakeDraft(
        language=language,
        category_id=matched_cat_id,
        description=description,
        location=location,
        taluka=taluka,
        urgency=matched_urgency,
        sentiment=sentiment,
        confidence=round(confidence, 4),
        missing_details=missing_details,
    )
    return draft, "deterministic-offline-fallback"


def extract_intake_draft(
    db: Session,
    raw_input: str,
    audio_base64: str | None = None,
    audio_mime_type: str | None = None,
) -> dict[str, Any]:
    """
    Parse multilingual text/voice complaint into a strict IntakeDraft.

    Uses Gemini 2.5 Flash via google-genai when GEMINI_API_KEY is configured,
    and falls back deterministically at ₹0 cost if offline or unconfigured.
    """
    categories = db.query(CategoryMaster).order_by(CategoryMaster.category_id).all()
    valid_ids = {c.category_id for c in categories}
    cat_by_id = {c.category_id: c for c in categories}

    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if api_key and not api_key.startswith("your_"):
        try:
            client = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(timeout=8000),
            )
            catalog_summary = "\n".join(
                f"- {c.category_id}: {c.category} / {c.subcategory} (priority={c.default_priority})"
                for c in categories
            )
            system_prompt = (
                "You are an Intake Agent for a District Civic Grievance Redressal System "
                "(Nanded district, 16 talukas: "
                + ", ".join(TALUKA_LIST)
                + ").\n"
                "Understand complaints in English, Marathi, Hindi, or Hinglish.\n"
                "Match category_id STRICTLY to one of the valid IDs below:\n"
                f"{catalog_summary}\n\n"
                "Return JSON strictly matching the schema. "
                "Never determine legal liability or assign personal legal blame. "
                "If location or taluka or core issue details are missing or vague, "
                "lower confidence (<0.80 if vague) and list concise clarifying questions in missing_details."
            )

            contents: list[Any] = [
                f"Citizen complaint text: {raw_input or '(voice audio attached)'}"
            ]
            if audio_base64:
                audio_bytes = base64.b64decode(audio_base64)
                contents.append(
                    types.Part.from_bytes(
                        data=audio_bytes,
                        mime_type=audio_mime_type or "audio/webm",
                    )
                )

            response = client.models.generate_content(
                model=GEMINI_MODEL,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    response_mime_type="application/json",
                    response_schema=IntakeDraft,
                    temperature=0.1,
                ),
            )
            parsed = json.loads(response.text)
            draft = IntakeDraft(**parsed)
            if draft.category_id not in valid_ids:
                draft.category_id = "C028"
                draft.confidence = min(draft.confidence, 0.70)
            model_used = GEMINI_MODEL
        except Exception:
            draft, model_used = _deterministic_fallback(db, raw_input, categories)
    else:
        draft, model_used = _deterministic_fallback(db, raw_input, categories)

    cat_row = cat_by_id.get(draft.category_id)
    return {
        **draft.model_dump(),
        "category": cat_row.category if cat_row else "District Coordination",
        "subcategory": cat_row.subcategory if cat_row else "General Review",
        "responsible_department_id": cat_row.responsible_department_id if cat_row else "D020",
        "responsible_department": cat_row.responsible_department if cat_row else "District Grievance Coordination Cell",
        "sla_days": cat_row.sla_days if cat_row else 3,
        "sensitive": bool(cat_row.sensitive) if cat_row else False,
        "identity_hiding": bool(cat_row.identity_hiding) if cat_row else False,
        "model_used": model_used,
    }


class ConversationalIntakeAgent(BaseAgent):
    """Agent 01: Multimodal & Multilingual Conversational Intake."""

    spec = AgentSpec(
        agent_id="01",
        code_name="intake",
        display_name="Agent 01: Conversational Intake",
        capability="Multimodal & Multilingual Interface",
        tagline="VOICE + TEXT",
        description=(
            "Converts Marathi, Hindi, Hinglish, and English voice or text complaints into a "
            "structured IntakeDraft with missing-detail prompts before citizen confirmation."
        ),
        tools=("gemini_multimodal", "deterministic_marathi_hindi_parser", "citizen_confirmation_gate"),
    )

    def run(
        self,
        db: Session,
        raw_input: str,
        audio_base64: str | None = None,
        audio_mime_type: str | None = None,
    ) -> dict[str, Any]:
        return extract_intake_draft(
            db=db,
            raw_input=raw_input,
            audio_base64=audio_base64,
            audio_mime_type=audio_mime_type,
        )


intake_agent = ConversationalIntakeAgent()
