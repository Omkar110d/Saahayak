"""Universal multilingual location normalization and compatibility helpers for RAG and duplicate clustering."""

from __future__ import annotations

import re
from dataclasses import dataclass
from difflib import SequenceMatcher

_TOKEN_ALIASES: dict[str, str] = {
    "wazirabad": "vazirabad",
    "phata": "fata",
    "sggs": "sgs",
    "gokul": "gokulnagar",
    "chauk": "chowk",
    "deglur": "degloor",
    "विष्णुपुरी": "vishnupuri",
    "शिवाजी": "shivaji",
    "वजीराबाद": "vazirabad",
    "वझिराबाद": "vazirabad",
    "नांदेड": "nanded",
    "भोकर": "bhokar",
    "अर्धापूर": "ardhapur",
    "मुदखेड": "mudkhed",
    "मुखेड": "mukhed",
    "कंधार": "kandhar",
    "लोहा": "loha",
    "किनवट": "kinwat",
    "माहूर": "mahur",
    "हदगाव": "hadgaon",
    "हिमायतनगर": "himayatnagar",
    "बिलोली": "biloli",
    "देगलूर": "degloor",
    "धर्माबाद": "dharmabad",
    "नायगाव": "naigaon",
    "उमरी": "umri",
}

_GLUE_WORDS: frozenset[str] = frozenset(
    {
        # Spatial / address prepositions & structural terms
        "near",
        "opp",
        "opposite",
        "behind",
        "front",
        "next",
        "beside",
        "across",
        "inside",
        "outside",
        "between",
        "around",
        "towards",
        "area",
        "areas",
        "locality",
        "localities",
        "location",
        "locations",
        "address",
        "landmark",
        "ward",
        "prabhag",
        "zone",
        "sector",
        "sec",
        "block",
        "phase",
        "plot",
        "gali",
        "lane",
        "street",
        "streets",
        "st",
        "rd",
        "road",
        "roads",
        "marg",
        "chowk",
        "naka",
        "fata",
        "phata",
        "sq",
        "square",
        "main",
        "local",
        "new",
        "old",
        "big",
        "small",
        "my",
        "our",
        "here",
        "there",
        "entire",
        "whole",
        "side",
        "circle",
        "cross",
        "corner",
        "turning",
        "junction",
        "stretch",
        "spot",
        "site",
        "house",
        "home",
        "no",
        "number",
        "the",
        "in",
        "at",
        "of",
        "and",
        "to",
        "for",
        "from",
        "by",
        "with",
        "on",
        "taluka",
        "district",
        "dist",
        "city",
        "town",
        "village",
        "gram",
        "panchayat",
        "industrial",
        "residential",
        "commercial",
        "nagar",
        "colony",
        "society",
        "park",
        "public",
        "private",
        "govt",
        "government",
        "municipal",
        "bazaar",
        "bazar",
        # Hinglish postpositions & filler
        "ke",
        "ki",
        "ka",
        "mein",
        "me",
        "par",
        "pe",
        "se",
        "ko",
        "paas",
        "pass",
        "javal",
        "samor",
        "mage",
        "yethe",
        "madhye",
        "pasun",
        "bajula",
        "rasta",
        "gaon",
        "shaher",
        # Civic terms across all 30 grievance categories
        "water",
        "pipe",
        "pipeline",
        "leak",
        "leakage",
        "leaking",
        "supply",
        "drinking",
        "irregular",
        "pressure",
        "quality",
        "contaminated",
        "muddy",
        "dirty",
        "broken",
        "damage",
        "damaged",
        "pothole",
        "potholes",
        "crater",
        "asphalt",
        "tar",
        "footpath",
        "sidewalk",
        "pavement",
        "divider",
        "signal",
        "traffic",
        "encroachment",
        "streetlight",
        "streetlights",
        "light",
        "lights",
        "lamp",
        "bulb",
        "electricity",
        "electric",
        "electrical",
        "power",
        "pole",
        "transformer",
        "meter",
        "wire",
        "wires",
        "cable",
        "cables",
        "exposed",
        "sparking",
        "outage",
        "blackout",
        "fallen",
        "drainage",
        "drain",
        "gutter",
        "sewer",
        "sewage",
        "manhole",
        "choked",
        "overflow",
        "overflowing",
        "stagnant",
        "blocked",
        "flooding",
        "flooded",
        "garbage",
        "waste",
        "litter",
        "dumping",
        "dustbin",
        "bin",
        "collection",
        "sweep",
        "sweeping",
        "sanitation",
        "toilet",
        "urinal",
        "smell",
        "foul",
        "odor",
        "odour",
        "mosquito",
        "ration",
        "rationing",
        "fair",
        "price",
        "pension",
        "scheme",
        "certificate",
        "record",
        "records",
        "mutation",
        "delay",
        "delayed",
        "application",
        "dog",
        "dogs",
        "stray",
        "cattle",
        "veterinary",
        "vet",
        "animal",
        "tree",
        "branch",
        "bench",
        "woman",
        "women",
        "child",
        "harassment",
        "safety",
        "missing",
        "bribe",
        "bribery",
        "corrupt",
        "corruption",
        "problem",
        "issue",
        "issues",
        "complaint",
        "concern",
        "past",
        "days",
        "day",
        "hours",
        "hour",
        "week",
        "weeks",
        "month",
        "months",
        "years",
        "year",
        "today",
        "yesterday",
        "non",
        "functional",
        "not",
        "working",
        "continuous",
        "continuously",
        "flowing",
        "onto",
        "along",
        "several",
        "causing",
        "hazard",
        "hazards",
        "danger",
        "dangerous",
        "daily",
        "urgent",
        "severe",
        "heavy",
        "unsafe",
        "appears",
        "underground",
        "burst",
        "pending",
        "open",
        "buried",
        "fire",
        "blaze",
        "smoke",
        "burning",
        "flames",
        "spreading",
        "across",
        "occur",
        "occurred",
        "occurring",
        "happened",
        "accident",
        "crash",
        "collision",
        "vehicle",
        "car",
        "cars",
        "bike",
        "truck",
        "extortion",
        "threatened",
        "violence",
        "assault",
        "theft",
        "biting",
        "bite",
        "culvert",
        "railing",
        "tanker",
        "excavation",
        "trench",
        "backflow",
        "biomedical",
        "vaccination",
        "receipt",
        "portal",
        "exposure",
        "interruption",
        "zebra",
        "faded",
        "hanging",
        "live",
        "sparks",
        "sparking",
        "shock",
        "uncollected",
        "stinking",
        "waterlogged",
        "collapsed",
        "आग",
        "धूर",
        "अपघात",
        "लाच",
        "फुटली",
        "गळत",
        "तुटलेली",
        "लगी",
        "हुई",
        # Marathi / Hindi Devanagari glue & civic terms
        "जवळ",
        "जवळपास",
        "समोर",
        "मागे",
        "शेजारी",
        "रोड",
        "रस्ता",
        "परिसर",
        "भाग",
        "क्षेत्र",
        "गाव",
        "शहर",
        "तालुका",
        "जिल्हा",
        "प्रभाग",
        "वॉर्ड",
        "गल्ली",
        "चौक",
        "नाका",
        "येथे",
        "मध्ये",
        "पासून",
        "नाही",
        "आहे",
        "आहेत",
        "होत",
        "झाले",
        "पाणी",
        "गळती",
        "कचरा",
        "खड्डा",
        "खड्डे",
        "दिवा",
        "दिवे",
        "खांब",
        "वीज",
        "तक्रार",
        "समस्या",
        "पास",
        "सामने",
        "पीछे",
        "में",
        "पर",
        "से",
        "को",
        "की",
        "का",
        "के",
        "सड़क",
        "मोहल्ला",
        "इलाका",
        "नल",
        "बिजली",
        "पानी",
        "गली",
        "महीने",
        "दिन",
        "दिनों",
        "है",
        "हैं",
    }
)

_FACILITY_WORDS: frozenset[str] = frozenset(
    {
        "station",
        "railway",
        "bus",
        "stand",
        "stop",
        "depot",
        "college",
        "school",
        "hospital",
        "clinic",
        "phc",
        "temple",
        "mandir",
        "masjid",
        "church",
        "gurudwara",
        "statue",
        "office",
        "market",
        "bridge",
        "highway",
        "bypass",
        "canteen",
        "police",
        "chowki",
        "thana",
        "मंदिर",
        "शाळा",
        "कॉलेज",
        "स्थानक",
        "स्टँड",
        "रुग्णालय",
        "दवाखाना",
        "स्टेशन",
        "अस्पताल",
        "स्कूल",
    }
)

_ZONE_RE = re.compile(
    r"(?:^|[\s,;(])(ward|prabhag|sector|sec|phase|block|plot|zone|वॉर्ड|प्रभाग|सेक्टर)\s*(?:no\.?|number|#|:|-)?\s*([a-z0-9]{1,6})(?=$|[\s,;.)])",
    re.IGNORECASE,
)

_PLACE_PHRASE_RE = re.compile(
    r"(?:^|[\s,;(])(?:in|near|at|around|behind|opposite|opp\.?|येथे|जवळ|समोर|मध्ये|में|के\s+पास|पर)\s+"
    r"([^\.,;\(\)\n]{2,48}?)"
    r"(?=\s*(?:,|\.|;|\(|\s(?:area|along|with|for|since|due|causing|having|where|which|on|and|from|past|over|problem|issue|leak|leakage|road|water|आहे|येथे|होत|है|में|से)(?:\s|$)|$))",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class LocationProfile:
    taluka: str
    specific: frozenset[str]
    facility: frozenset[str]
    zones: dict[str, str]
    raw_clean: str

    @property
    def is_broad(self) -> bool:
        return not (self.specific or self.facility or self.zones)


def _normalize_word(word: str) -> str:
    return _TOKEN_ALIASES.get(word, word)


def _raw_alpha_tokens(text: str | None) -> list[str]:
    if not text:
        return []
    out: list[str] = []
    for tok in re.findall(r"[a-z]{2,}|[\u0900-\u097F]{2,}", text.lower()):
        norm = _normalize_word(tok)
        if norm:
            out.append(norm)
    return out


def _extract_zones(text: str | None) -> dict[str, str]:
    zones: dict[str, str] = {}
    if not text:
        return zones
    norm_kind = {
        "sec": "sector",
        "सेक्टर": "sector",
        "वॉर्ड": "ward",
        "प्रभाग": "prabhag",
    }
    for kind, val in _ZONE_RE.findall(text.lower()):
        k = norm_kind.get(kind.strip(), kind.strip())
        v = val.strip().lower()
        if k and v:
            zones[k] = v
    return zones


def _extract_place_phrases(text: str | None) -> list[str]:
    if not text:
        return []
    phrases: list[str] = []
    for m in _PLACE_PHRASE_RE.finditer(text):
        frag = m.group(1).strip()
        if frag:
            phrases.extend(_raw_alpha_tokens(frag))
    return phrases


def build_location_profile(
    location: str | None,
    taluka: str | None = None,
    fallback_text: str | None = None,
) -> LocationProfile:
    """Build normalized geographic profile across English, Marathi, Hindi, and numbered zones."""
    tal_norm = (taluka or "").strip().lower()
    taluka_words = set(_raw_alpha_tokens(taluka))
    if tal_norm and tal_norm in _TOKEN_ALIASES:
        tal_norm = _TOKEN_ALIASES[tal_norm]
        taluka_words.add(tal_norm)

    loc_words = [
        w
        for w in _raw_alpha_tokens(location)
        if w not in taluka_words and w not in _GLUE_WORDS
    ]
    phrase_words = [
        w
        for w in _extract_place_phrases(fallback_text)
        if w not in taluka_words and w not in _GLUE_WORDS
    ]

    zones = _extract_zones(location)
    if fallback_text:
        for zk, zv in _extract_zones(fallback_text).items():
            zones.setdefault(zk, zv)

    specific = frozenset(w for w in (loc_words + phrase_words) if w not in _FACILITY_WORDS)
    facility = frozenset(w for w in (loc_words + phrase_words) if w in _FACILITY_WORDS)

    clean_parts = [
        w
        for w in _raw_alpha_tokens(location)
        if w not in taluka_words and w not in {"near", "opp", "opposite", "landmark", "in", "at", "the"}
    ]
    raw_clean = " ".join(clean_parts)

    return LocationProfile(
        taluka=tal_norm,
        specific=specific,
        facility=facility,
        zones=zones,
        raw_clean=raw_clean,
    )


def _token_similar(a: str, b: str) -> bool:
    if a == b:
        return True
    if len(a) >= 4 and len(b) >= 4 and a.isascii() and b.isascii():
        return SequenceMatcher(None, a, b).ratio() >= 0.86
    return False


def locality_tokens_overlap(tokens_a: set[str] | frozenset[str], tokens_b: set[str] | frozenset[str]) -> bool:
    """Return True when two non-empty locality token sets share a matching place token."""
    return any(_token_similar(a, b) for a in tokens_a for b in tokens_b)


def are_locations_compatible(
    *,
    taluka_a: str | None,
    location_a: str | None,
    text_a: str | None = None,
    taluka_b: str | None,
    location_b: str | None,
    text_b: str | None = None,
    strict_duplicate: bool = False,
) -> tuple[bool, bool]:
    """
    Evaluate whether two grievances refer to compatible geography across all categories & regions.

    Returns (is_compatible, has_locality_match):
    - Different non-empty talukas -> (False, False)
    - Conflicting numbered ward/prabhag/sector/phase -> (False, False)
    - Both have distinctive place tokens -> compatible iff they share >=1 place token
    - In strict_duplicate mode: vague/locationless reports NEVER merge into named neighborhoods,
      and empty-taluka+empty-location reports NEVER auto-cluster.
    """
    prof_a = build_location_profile(location_a, taluka=taluka_a, fallback_text=text_a)
    prof_b = build_location_profile(location_b, taluka=taluka_b, fallback_text=text_b)

    if prof_a.taluka and prof_b.taluka and prof_a.taluka != prof_b.taluka:
        return False, False
    if strict_duplicate and ((prof_a.taluka != prof_b.taluka) and (prof_a.taluka or prof_b.taluka)):
        return False, False
    if strict_duplicate and not prof_a.taluka and not prof_b.taluka and prof_a.is_broad and prof_b.is_broad:
        return False, False

    # Conflicting administrative zones (e.g., Ward 4 vs Ward 9, Sector 2 vs Sector 7)
    for z_kind in set(prof_a.zones) & set(prof_b.zones):
        if prof_a.zones[z_kind] != prof_b.zones[z_kind]:
            return False, False

    # Both have named localities (e.g., Vishnupuri vs Shivaji Nagar, CIDCO vs Taroda, Kinhi vs Islapur)
    if prof_a.specific and prof_b.specific:
        matched = locality_tokens_overlap(prof_a.specific, prof_b.specific)
        return matched, matched

    # Exactly one side names a specific locality and the other does not (e.g. Vishnupuri vs 'Local street')
    if prof_a.specific or prof_b.specific:
        return False, False

    # Neither names a specific locality: check matching zones first
    shared_zones = set(prof_a.zones.items()) & set(prof_b.zones.items())
    if shared_zones:
        return True, True
    if prof_a.zones or prof_b.zones:
        if strict_duplicate:
            return False, False
        return (not prof_a.zones and not prof_b.facility), False

    # Check matching facility references (e.g. Station Chowk vs Station Chowk, Bus Stand vs Bus Stand)
    if prof_a.facility and prof_b.facility:
        matched = locality_tokens_overlap(prof_a.facility, prof_b.facility)
        return matched, matched
    if prof_a.facility or prof_b.facility:
        if strict_duplicate:
            return False, False
        # Broad query (e.g. taluka-only) can accept facility rows in the same taluka, and vice-versa for town-level
        return (not prof_b.specific and prof_a.is_broad) or (not prof_a.specific and prof_b.is_broad), False

    # Both have no named neighborhood/facility/zone tokens (e.g. 'Local street' vs 'Canteen' or broad taluka matches)
    if strict_duplicate:
        if prof_a.raw_clean and prof_b.raw_clean:
            same_raw = prof_a.raw_clean == prof_b.raw_clean or _token_similar(prof_a.raw_clean, prof_b.raw_clean)
            return same_raw, same_raw
        return (not prof_a.raw_clean and not prof_b.raw_clean and bool(prof_a.taluka)), False

    return bool(prof_a.taluka and prof_a.taluka == prof_b.taluka), bool(
        prof_a.raw_clean and prof_b.raw_clean and prof_a.raw_clean == prof_b.raw_clean
    )
