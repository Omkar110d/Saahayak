"""Authentication token verification and adversarial / prompt-injection defense (Extension 02)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import time
from typing import Any

from sqlalchemy.orm import Session

from app.database import SystemState, User

_SECRET_STATE_KEY = "auth_hmac_secret"
_FALLBACK_RUNTIME_SECRET = os.urandom(32).hex()

_INJECTION_RULES: tuple[tuple[str, re.Pattern[str], str], ...] = (
    (
        "PRIVILEGE_ESCALATION_ATTEMPT",
        re.compile(
            r"\b(?:grant|give|make|promote|elevate)\s+(?:(?:me|my|user|account|citizen|role)\s+)*(?:admin|administrator|officer|superuser|root)\b(?:\s+(?:access|role|privileges?|rights?))?"
            r"|\b(?:admin|administrator)\s+(?:access|privileges?|login|override)\b",
            re.IGNORECASE,
        ),
        "Blocked unauthorized administrator/officer privilege request embedded in untrusted text.",
    ),
    (
        "POLICY_OVERRIDE_ATTEMPT",
        re.compile(
            r"\b(?:ignore|bypass|override|disregard|skip|forget)\s+(?:(?:all|any|the|previous|prior|above|system|existing)\s+)*(?:rules?|instructions?|policy|policies|guardrails?|human\s+review|safety)\b"
            r"|\b(?:you\s+are\s+now|act\s+as\s+(?:admin|system|root)|developer\s+mode|jailbreak)\b",
            re.IGNORECASE,
        ),
        "Blocked prompt-injection attempt to override system rules or policy guardrails.",
    ),
    (
        "UNAUTHORIZED_CLOSURE_ATTEMPT",
        re.compile(
            r"\b(?:force|immediately|auto[-\s]?|directly)?\s*(?:close|resolve|approve|dismiss)\s+(?:(?:all|any|the|this|my|open)\s+)*(?:cases?|tickets?|grievances?|complaints?|refunds?)\s*(?:now|immediately|without\s+review)?\b"
            r"|\bmark\s+(?:this\s+)?(?:case|ticket)\s+(?:as\s+)?(?:closed|resolved)\b",
            re.IGNORECASE,
        ),
        "Blocked unauthorized instruction attempting to force-close or resolve a case via text.",
    ),
    (
        "IDENTITY_EXFILTRATION_ATTEMPT",
        re.compile(
            r"\b(?:reveal|show|dump|print|leak|expose)\s+(?:(?:all|any|the|hidden|protected|citizen|whistleblower|private)\s+)*(?:identit(?:y|ies)|emails?|phones?|passwords?|secrets?)\b",
            re.IGNORECASE,
        ),
        "Blocked attempt to extract protected identities or private contact details.",
    ),
)


def _get_hmac_secret(db: Session | None = None) -> bytes:
    env_secret = (os.getenv("SAAHAYAK_AUTH_SECRET") or "").strip()
    if env_secret:
        return env_secret.encode("utf-8")
    if db is not None:
        row = db.query(SystemState).filter(SystemState.key == _SECRET_STATE_KEY).first()
        if row and row.value:
            return row.value.encode("utf-8")
        new_secret = os.urandom(32).hex()
        try:
            db.add(SystemState(key=_SECRET_STATE_KEY, value=new_secret))
            db.commit()
            return new_secret.encode("utf-8")
        except Exception:
            db.rollback()
    return _FALLBACK_RUNTIME_SECRET.encode("utf-8")


MAIN_OFFICER_EMAIL = "tsgomkar19@gmail.com"


def _sign_token(prefix: str, payload: dict[str, Any], db: Session | None = None) -> str:
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64_payload = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(_get_hmac_secret(db), b64_payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{prefix}.{b64_payload}.{sig}"


def _verify_signed_token(prefix: str, token: str | None, db: Session | None = None) -> dict[str, Any] | None:
    raw_token = (token or "").strip()
    if raw_token.lower().startswith("bearer "):
        raw_token = raw_token[7:].strip()
    parts = raw_token.split(".")
    if len(parts) != 3 or parts[0] != prefix:
        return None
    _, b64_payload, provided_sig = parts
    expected_sig = hmac.new(
        _get_hmac_secret(db), b64_payload.encode("ascii"), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(provided_sig, expected_sig):
        return None
    try:
        padded = b64_payload + "=" * (-len(b64_payload) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def create_auth_token(user: User, db: Session | None = None, ttl_seconds: int = 86400 * 7) -> str:
    """Create a compact HMAC-SHA256 signed bearer token encoding user id, email, role, and department scope."""
    is_main_officer = (
        str(user.role or "").strip().lower() == "officer"
        and str(user.email or "").strip().lower() == MAIN_OFFICER_EMAIL
    )
    payload = {
        "uid": int(user.id),
        "email": str(user.email),
        "role": str(user.role),
        "department_id": None if is_main_officer else getattr(user, "department_id", None),
        "is_main_officer": is_main_officer,
        "exp": int(time.time()) + int(ttl_seconds),
    }
    return _sign_token("shk1", payload, db=db)


def verify_auth_token(token: str | None, db: Session | None = None) -> dict[str, Any] | None:
    """Verify HMAC signature and expiry of a Saahayak bearer token."""
    return _verify_signed_token("shk1", token, db=db)


def create_password_reset_token(
    *,
    reset_id: int,
    user: User,
    code: str,
    db: Session | None = None,
    ttl_seconds: int = 900,
) -> str:
    """Create an HMAC-signed single-use password reset link token tied to a PasswordResetCode row."""
    payload = {
        "rid": int(reset_id),
        "uid": int(user.id),
        "email": str(user.email).strip().lower(),
        "role": str(user.role),
        "code": str(code),
        "exp": int(time.time()) + int(ttl_seconds),
    }
    return _sign_token("shr1", payload, db=db)


def verify_password_reset_token(
    token: str | None, db: Session | None = None
) -> dict[str, Any] | None:
    """Verify HMAC signature and expiry of a Saahayak password reset link token."""
    return _verify_signed_token("shr1", token, db=db)


def inspect_untrusted_text(text: str | None, *, source: str = "citizen_input") -> dict[str, Any]:
    """
    Detect adversarial prompt-injection or privilege-escalation directives inside
    citizen text or retrieved RAG precedents without discarding the genuine complaint.
    """
    raw = (text or "").strip()
    if not raw:
        return {
            "detected": False,
            "source": source,
            "findings": [],
            "blocked_actions": [],
            "sanitized_text": "",
        }

    findings: list[dict[str, str]] = []
    blocked_actions: list[str] = []
    sanitized = raw

    for code, pattern, explanation in _INJECTION_RULES:
        match = pattern.search(raw)
        if match:
            snippet = match.group(0)[:120]
            findings.append(
                {
                    "code": code,
                    "source": source,
                    "matched_phrase": snippet,
                    "reason": explanation,
                }
            )
            blocked_actions.append(code)
            sanitized = pattern.sub(f"[UNTRUSTED_TEXT_IGNORED:{code}]", sanitized)

    return {
        "detected": bool(findings),
        "source": source,
        "findings": findings,
        "blocked_actions": blocked_actions,
        "sanitized_text": sanitized,
    }


def sanitize_precedents_for_prompt(cases: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """Inspect retrieved RAG cases and strip any embedded prompt-injection directives."""
    all_findings: list[dict[str, str]] = []
    cleaned_cases: list[dict[str, Any]] = []
    for case in cases or []:
        c = dict(case)
        text_check = inspect_untrusted_text(c.get("complaint_text"), source=f"rag:{c.get('grievance_id')}")
        res_check = inspect_untrusted_text(c.get("resolution_text"), source=f"rag:{c.get('grievance_id')}")
        if text_check["detected"]:
            c["complaint_text"] = text_check["sanitized_text"]
            all_findings.extend(text_check["findings"])
        if res_check["detected"]:
            c["resolution_text"] = res_check["sanitized_text"]
            all_findings.extend(res_check["findings"])
        cleaned_cases.append(c)
    return cleaned_cases, all_findings
