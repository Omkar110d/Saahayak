"""Backend mutation, department assignment, audit logging, and simulated notification actions."""

from __future__ import annotations

import base64
import html as html_lib
import json
import os
import re
import smtplib
import subprocess
import threading
import urllib.request
import uuid
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import make_msgid
from typing import Any

from sqlalchemy.orm import Session

from app.agents.base import AgentSpec, BaseAgent
from app.agents.policy_gate import PolicyDecision
from app.clock import get_effective_now
from app.database import BASE_DIR, AuditLog, CategoryMaster, Department, Grievance, WebhookReceipt

MAILER_SCRIPT = BASE_DIR.parent / "mailer" / "send_email.mjs"


def _dispatch_smtp_python(
    to: str,
    subject: str,
    text: str,
    html: str | None = None,
) -> dict[str, Any]:
    """Pure-Python SMTP fallback when Node.js or node_modules/nodemailer is unavailable."""
    clean_to = (to or "").strip()
    smtp_host = (os.getenv("SMTP_HOST") or "").strip()
    smtp_port = int((os.getenv("SMTP_PORT") or "587").strip() or 587)
    smtp_user = (os.getenv("SMTP_USER") or "").strip()
    smtp_pass = (os.getenv("SMTP_PASS") or "").strip()
    smtp_from = (os.getenv("SMTP_FROM") or "").strip() or smtp_user or "saahayak-noreply@example.invalid"

    is_mock = not clean_to or clean_to.endswith(".invalid")
    if is_mock or not (smtp_host and smtp_user and smtp_pass):
        return {
            "ok": True,
            "provider": "python-smtplib",
            "transport": "simulated",
            "simulated": True,
            "messageId": make_msgid(domain="example.invalid"),
            "envelope": {"from": smtp_from, "to": [clean_to or "demo-grievance@example.invalid"]},
        }

    msg = EmailMessage()
    msg["From"] = smtp_from
    msg["To"] = clean_to
    msg["Subject"] = subject
    msg_id = make_msgid(domain=smtp_user.split("@")[-1] if "@" in smtp_user else "saahayak.local")
    msg["Message-ID"] = msg_id
    msg.set_content(text or "")
    if html:
        msg.add_alternative(html, subtype="html")

    try:
        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=15) as server:
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        else:
            with smtplib.SMTP(smtp_host, smtp_port, timeout=15) as server:
                server.starttls()
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        return {
            "ok": True,
            "provider": "python-smtplib",
            "transport": "smtp",
            "simulated": False,
            "messageId": msg_id,
            "accepted": [clean_to],
            "envelope": {"from": smtp_from, "to": [clean_to]},
        }
    except Exception as exc:
        return {
            "ok": False,
            "provider": "python-smtplib",
            "simulated": True,
            "error": str(exc),
        }


def _dispatch_nodemailer(
    to: str,
    subject: str,
    text: str,
    html: str | None = None,
    *,
    fire_and_forget: bool = False,
) -> dict[str, Any]:
    """Send or simulate an email via Node.js Nodemailer worker, falling back to Python smtplib."""
    clean_to = (to or "").strip()
    smtp_host = (os.getenv("SMTP_HOST") or "").strip()
    smtp_user = (os.getenv("SMTP_USER") or "").strip()
    smtp_pass = (os.getenv("SMTP_PASS") or "").strip()
    smtp_from = (os.getenv("SMTP_FROM") or "").strip() or smtp_user or "saahayak-noreply@example.invalid"
    has_live_smtp = bool(smtp_host and smtp_user and smtp_pass and clean_to and "@" in clean_to and ".invalid" not in clean_to.lower())

    if not has_live_smtp:
        return _dispatch_smtp_python(to=to, subject=subject, text=text, html=html)

    if fire_and_forget and has_live_smtp:
        threading.Thread(
            target=_dispatch_nodemailer,
            kwargs={"to": clean_to, "subject": subject, "text": text, "html": html, "fire_and_forget": False},
            daemon=True,
        ).start()
        return {
            "ok": True,
            "provider": "nodemailer",
            "transport": "smtp-async",
            "simulated": False,
            "queued_async": True,
            "messageId": f"<queued-{uuid.uuid4().hex[:10]}@saahayak.local>",
            "accepted": [clean_to],
            "envelope": {"from": smtp_from, "to": [clean_to]},
        }

    if not MAILER_SCRIPT.exists():
        return _dispatch_smtp_python(to=to, subject=subject, text=text, html=html)
    try:
        payload: dict[str, Any] = {"to": to, "subject": subject, "text": text}
        if html:
            payload["html"] = html
        proc = subprocess.run(
            ["node", str(MAILER_SCRIPT)],
            input=json.dumps(payload, ensure_ascii=False),
            cwd=str(BASE_DIR.parent),
            capture_output=True,
            text=True,
            timeout=20,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return json.loads(proc.stdout.strip().splitlines()[-1])
        py_res = _dispatch_smtp_python(to=to, subject=subject, text=text, html=html)
        if not py_res.get("simulated", True):
            return py_res
        return {
            "ok": False,
            "provider": "nodemailer",
            "simulated": True,
            "error": proc.stderr.strip() or f"exit {proc.returncode}",
        }
    except FileNotFoundError:
        return _dispatch_smtp_python(to=to, subject=subject, text=text, html=html)
    except Exception as exc:
        py_res = _dispatch_smtp_python(to=to, subject=subject, text=text, html=html)
        if not py_res.get("simulated", True):
            return py_res
        return {"ok": False, "provider": "nodemailer", "simulated": True, "error": str(exc)}


def _dispatch_webhook(
    payload: dict[str, Any],
    *,
    fire_and_forget: bool = False,
) -> dict[str, Any]:
    """Dispatch webhook to optional n8n/Zapier URL if configured, else remain simulated."""
    target_url = (os.getenv("WEBHOOK_TARGET_URL") or "").strip()
    if not target_url or target_url.startswith("your_") or ".invalid" in target_url:
        return {"simulated": True, "target": "mock_webhook_store", "status": "recorded"}
    if fire_and_forget:
        threading.Thread(
            target=_dispatch_webhook,
            kwargs={"payload": payload, "fire_and_forget": False},
            daemon=True,
        ).start()
        return {"simulated": False, "target": target_url, "status": "queued_async"}
    try:
        req = urllib.request.Request(
            target_url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return {"simulated": False, "target": target_url, "status": resp.status}
    except Exception as exc:
        return {"simulated": True, "target": target_url, "error": str(exc)}


def _normalize_sms_phone(phone: str, default_country_code: str = "+91") -> str:
    """Normalize local 10-digit Indian numbers to E.164 when needed."""
    cleaned = re.sub(r"[\s\-\(\)]+", "", (phone or "").strip())
    if not cleaned:
        return ""
    if cleaned.startswith("+"):
        return cleaned
    if len(cleaned) == 11 and cleaned.startswith("0"):
        return f"{default_country_code}{cleaned[1:]}"
    if len(cleaned) == 10 and cleaned.isdigit():
        return f"{default_country_code}{cleaned}"
    if len(cleaned) == 12 and cleaned.startswith("91") and cleaned.isdigit():
        return f"+{cleaned}"
    return cleaned


def _build_sms_payload(to: str, message: str, sms_url: str) -> tuple[dict[str, Any], str]:
    """Select payload schema for Traccar/generic webhooks vs android-sms-gateway."""
    fmt = (os.getenv("SMS_WEBHOOK_FORMAT") or "auto").strip().lower()
    has_basic_user = bool((os.getenv("SMS_WEBHOOK_USER") or "").strip())
    if fmt == "auto":
        lowered = sms_url.lower()
        if "sms-gate.app" in lowered or lowered.rstrip("/").endswith("/message") or has_basic_user:
            fmt = "sms-gate"
        else:
            fmt = "traccar"

    if fmt == "sms-gate":
        return {"textMessage": {"text": message}, "phoneNumbers": [to]}, fmt
    return {"to": to, "message": message}, fmt


def _dispatch_sms(
    to: str,
    message: str,
    *,
    fire_and_forget: bool = False,
) -> dict[str, Any]:
    """Dispatch SMS via optional SMS_WEBHOOK_URL (Traccar / SMS Gate / custom), else simulate."""
    sms_url = (os.getenv("SMS_WEBHOOK_URL") or "").strip()
    default_cc = (os.getenv("SMS_DEFAULT_COUNTRY_CODE") or "+91").strip() or "+91"
    normalized_to = _normalize_sms_phone(to, default_country_code=default_cc)

    if not sms_url or sms_url.startswith("your_") or ".invalid" in sms_url:
        return {"ok": True, "provider": "mock-sms-gateway", "simulated": True, "to": normalized_to or to}

    payload, fmt = _build_sms_payload(normalized_to or to, message, sms_url)
    if fire_and_forget:
        threading.Thread(
            target=_dispatch_sms,
            kwargs={"to": to, "message": message, "fire_and_forget": False},
            daemon=True,
        ).start()
        return {
            "ok": True,
            "provider": f"sms-webhook-{fmt}-async",
            "simulated": False,
            "queued_async": True,
            "to": normalized_to or to,
        }
    headers: dict[str, str] = {"Content-Type": "application/json"}

    token = (os.getenv("SMS_WEBHOOK_TOKEN") or "").strip()
    user = (os.getenv("SMS_WEBHOOK_USER") or "").strip()
    password = (os.getenv("SMS_WEBHOOK_PASS") or "").strip()
    if token:
        headers["Authorization"] = token
    elif user and password:
        encoded = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {encoded}"

    try:
        req = urllib.request.Request(
            sms_url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            return {
                "ok": True,
                "provider": f"sms-webhook-{fmt}",
                "simulated": False,
                "status": resp.status,
                "to": normalized_to or to,
            }
    except Exception as exc:
        return {
            "ok": False,
            "provider": f"sms-webhook-{fmt}",
            "simulated": True,
            "to": normalized_to or to,
            "error": str(exc),
        }


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _extract_citizen_contacts(
    raw_contact: str | None,
    citizen_email: str | None = None,
    citizen_phone: str | None = None,
) -> tuple[str, str]:
    """Parse explicit or pipe-delimited citizen email and phone safely."""
    raw = (raw_contact or "").strip()
    resolved_email = (citizen_email or "").strip()
    if not resolved_email and "@" in raw:
        for part in raw.split("|"):
            if "@" in part:
                resolved_email = part.strip()
                break

    resolved_phone = (citizen_phone or "").strip()
    if not resolved_phone and raw:
        for part in raw.split("|"):
            p = part.strip()
            if p and "@" not in p:
                resolved_phone = p
                break
    return resolved_email, resolved_phone


def _build_citizen_confirmation_html(
    *,
    citizen_display: str,
    ticket_id: str,
    incident_id: str | None,
    cat_label: str,
    dept_label: str,
    urgency: str,
    location_label: str,
    status: str,
    sla_str: str,
    summary_text: str,
    header_title: str = "Complaint Submission Confirmation",
    intro_text: str = (
        "Thank you for reaching out to Saahayak. Your complaint has been successfully logged "
        "and assigned for action. Below is a summary of your ticket:"
    ),
    footer_banner: str = (
        "Our team is reviewing your grievance, and you will receive status updates as soon as "
        "possible via <strong>Email and SMS</strong>."
    ),
    officer_update_note: str | None = None,
    resolution_text: str | None = None,
) -> str:
    """Render a clean tabular HTML notification email compatible with Gmail light/dark modes."""
    esc = html_lib.escape
    status_lower = (status or "").lower()
    if "resolved" in status_lower:
        status_bg, status_fg = "#dcfce7", "#166534"
    elif "review" in status_lower or "disputed" in status_lower:
        status_bg, status_fg = "#fef3c7", "#92400e"
    else:
        status_bg, status_fg = "#dbeafe", "#1e40af"

    urg_upper = (urgency or "MEDIUM").upper()
    if urg_upper in {"HIGH", "CRITICAL"}:
        urg_bg, urg_fg = "#fee2e2", "#991b1b"
    elif urg_upper == "LOW":
        urg_bg, urg_fg = "#f1f5f9", "#334155"
    else:
        urg_bg, urg_fg = "#fef3c7", "#92400e"

    rows: list[tuple[str, str]] = [
        (
            "Ticket Reference ID",
            f'<span style="font-family:Consolas,Menlo,monospace;font-weight:700;color:#312e81;background:#eef2ff;padding:3px 8px;border-radius:6px;display:inline-block;">{esc(ticket_id)}</span>',
        ),
    ]
    if incident_id:
        rows.append(("Incident Cluster", f'<span style="font-family:Consolas,Menlo,monospace;color:#334155;">{esc(incident_id)}</span>'))
    rows.extend(
        [
            ("Category", esc(cat_label)),
            ("Assigned Department", f"<strong>{esc(dept_label)}</strong>"),
            ("Location / Taluka", esc(location_label)),
            (
                "Urgency",
                f'<span style="background:{urg_bg};color:{urg_fg};font-weight:700;font-size:12px;padding:3px 9px;border-radius:999px;display:inline-block;">{esc(urg_upper)}</span>',
            ),
            (
                "Current Status",
                f'<span style="background:{status_bg};color:{status_fg};font-weight:700;font-size:12px;padding:3px 9px;border-radius:999px;display:inline-block;">{esc(status)}</span>',
            ),
            ("Target SLA Deadline", f"<strong>{esc(sla_str)}</strong>"),
            ("Complaint Summary", esc(summary_text)),
        ]
    )
    if officer_update_note:
        rows.append(("Officer Update Notes", esc(officer_update_note)))
    if resolution_text:
        rows.append(("Official Resolution", f"<strong>{esc(resolution_text)}</strong>"))

    row_html_parts: list[str] = []
    for idx, (label, val_html) in enumerate(rows):
        row_bg = "#f8fafc" if idx % 2 == 0 else "#ffffff"
        row_html_parts.append(
            f'<tr style="background:{row_bg};">'
            f'<td style="padding:11px 14px;width:36%;font-size:13px;font-weight:600;color:#475569;border-bottom:1px solid #e2e8f0;vertical-align:top;">{esc(label)}</td>'
            f'<td style="padding:11px 14px;font-size:13px;color:#0f172a;border-bottom:1px solid #e2e8f0;vertical-align:top;line-height:1.45;">{val_html}</td>'
            f"</tr>"
        )
    table_rows = "".join(row_html_parts)

    return (
        '<!DOCTYPE html><html><body style="margin:0;padding:16px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Arial,sans-serif;">'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:12px;overflow:hidden;">'
        '<tr><td style="background:#312e81;padding:20px 24px;color:#ffffff;">'
        '<div style="font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#c7d2fe;font-weight:700;">Saahayak Grievance Portal</div>'
        f'<div style="font-size:19px;font-weight:700;margin-top:4px;color:#ffffff;">{esc(header_title)}</div>'
        '</td></tr>'
        '<tr><td style="padding:22px 24px;color:#0f172a;background:#ffffff;">'
        f'<p style="margin:0 0 10px 0;font-size:14px;color:#0f172a;">Dear <strong>{esc(citizen_display)}</strong>,</p>'
        f'<p style="margin:0 0 18px 0;font-size:14px;color:#334155;line-height:1.5;">{esc(intro_text)}</p>'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">'
        '<thead><tr style="background:#eef2ff;">'
        '<th align="left" style="padding:10px 14px;font-size:12px;text-transform:uppercase;letter-spacing:0.6px;color:#312e81;border-bottom:1px solid #cbd5e1;">Field</th>'
        '<th align="left" style="padding:10px 14px;font-size:12px;text-transform:uppercase;letter-spacing:0.6px;color:#312e81;border-bottom:1px solid #cbd5e1;">Details</th>'
        "</tr></thead>"
        f"<tbody>{table_rows}</tbody>"
        "</table>"
        '<div style="margin-top:18px;padding:12px 14px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;font-size:13px;color:#065f46;line-height:1.5;">'
        f"{footer_banner}"
        "</div>"
        '<p style="margin:18px 0 0 0;font-size:13px;color:#475569;line-height:1.5;">Warm regards,<br/><strong style="color:#0f172a;">Saahayak Citizen Grievance Redressal Team</strong></p>'
        "</td></tr>"
        "</table>"
        "</body></html>"
    )


def _norm_chat_lang(raw_lang: str | None) -> str:
    low = str(raw_lang or "en").strip().lower()
    if low.startswith("mr"):
        return "mr"
    if low.startswith("hi") or low == "hinglish":
        return "hi"
    return "en"


def record_in_app_chat_update(
    db: Session,
    *,
    ticket_id: str,
    message: str,
    actor: str = "AI_SYSTEM",
    language: str | None = "en",
    channel_tag: str = "in-app-chat",
    confidence: float = 1.0,
    timestamp: datetime | None = None,
) -> AuditLog:
    """Append an in-app notification into the ticket's pinned complaint chat thread."""
    lang = _norm_chat_lang(language)
    entry = AuditLog(
        ticket_id=ticket_id,
        actor=actor,
        model=f"{channel_tag}|{lang}",
        confidence=round(max(0.0, min(1.0, float(confidence))), 4),
        timestamp=timestamp or get_effective_now(db),
        reasoning=message,
        action_type="OFFICER_CHAT_UPDATE",
    )
    db.add(entry)
    return entry


def _format_identity_protected_intake_chat(
    *,
    lang: str,
    ticket_id: str,
    dept_label: str,
    status: str,
    sla_str: str,
) -> str:
    if lang == "mr":
        return (
            f"गोपनीय तक्रार नोंदवली ({ticket_id}): तुमची तक्रार {dept_label} कडे सोपवली आहे "
            f"(स्थिती: {status}, लक्ष्य मुदत: {sla_str}). तुमची ओळख सुरक्षित ठेवण्यासाठी Email व SMS बंद ठेवले आहेत — "
            "सर्व अपडेट्स व अधिकाऱ्यांचे संदेश थेट याच तक्रार चॅटमध्ये दिसतील."
        )
    if lang == "hi":
        return (
            f"गोपनीय शिकायत दर्ज ({ticket_id}): आपकी शिकायत {dept_label} को सौंपी गई है "
            f"(स्थिति: {status}, लक्ष्य तिथि: {sla_str})। आपकी पहचान सुरक्षित रखने के लिए Email और SMS बंद रखे गए हैं — "
            "सभी अपडेट और अधिकारी उत्तर सीधे इसी शिकायत चैट में दिखाई देंगे।"
        )
    return (
        f"Confidential Complaint Registered ({ticket_id}): Assigned to {dept_label} "
        f"(Status: {status}, Target Date: {sla_str}). To protect your identity, Email and SMS are turned off — "
        "all updates and officer actions will appear directly in this complaint chat."
    )


def _format_identity_protected_status_chat(
    *,
    lang: str,
    ticket_id: str,
    dept_label: str,
    officer_name: str,
    status: str,
    notes: str,
    resolution_text: str | None,
) -> str:
    clean_notes = (notes or "").strip()
    clean_res = (resolution_text or "").strip()
    if lang == "mr":
        msg = f"तक्रार अद्यतन ({ticket_id}) — {dept_label} ({officer_name}): स्थिती '{status}'."
        if clean_notes:
            msg += f" टीप: {clean_notes}."
        if clean_res and clean_res != clean_notes:
            msg += f" निवारण: {clean_res}"
        return msg
    if lang == "hi":
        msg = f"शिकायत अपडेट ({ticket_id}) — {dept_label} ({officer_name}): स्थिति '{status}'।"
        if clean_notes:
            msg += f" नोट: {clean_notes}।"
        if clean_res and clean_res != clean_notes:
            msg += f" समाधान: {clean_res}"
        return msg
    msg = f"Complaint Update ({ticket_id}) — {dept_label} ({officer_name}): Status changed to '{status}'."
    if clean_notes:
        msg += f" Note: {clean_notes}."
    if clean_res and clean_res != clean_notes:
        msg += f" Resolution: {clean_res}"
    return msg


def _dispatch_citizen_notifications(
    *,
    db: Session,
    ticket_id: str,
    identity_hiding: bool,
    resolved_email: str,
    resolved_phone: str,
    citizen_subject: str,
    citizen_email_body: str,
    citizen_email_html: str,
    citizen_sms_body: str,
    status: str,
    now: datetime,
    fire_and_forget: bool = True,
) -> tuple[str, str, dict[str, Any]]:
    """Send Email + SMS to citizen unless protected/invalid, and record WebhookReceipts."""
    email_target_masked = (
        "REDACTED_IDENTITY_HIDING"
        if identity_hiding
        else (resolved_email or "not-provided@example.invalid")
    )
    phone_target_masked = (
        "REDACTED_IDENTITY_HIDING"
        if identity_hiding
        else (resolved_phone or "not-provided")
    )

    can_email = (
        not identity_hiding
        and bool(resolved_email)
        and "@" in resolved_email
        and ".invalid" not in resolved_email.lower()
    )
    if can_email:
        citizen_mail_res = _dispatch_nodemailer(
            to=resolved_email,
            subject=citizen_subject,
            text=citizen_email_body,
            html=citizen_email_html,
            fire_and_forget=fire_and_forget,
        )
    else:
        citizen_mail_res = {
            "ok": True,
            "provider": "nodemailer",
            "simulated": True,
            "transport": "identity-protected" if identity_hiding else "not-provided",
            "messageId": f"<mock-{ticket_id}@saahayak.local>",
        }

    email_channel = (
        "NODEMAILER_SMTP"
        if not citizen_mail_res.get("simulated", True)
        else "MOCK_EMAIL"
    )
    citizen_email_receipt = {
        "simulated": bool(citizen_mail_res.get("simulated", True)),
        "provider": "nodemailer",
        "transport": citizen_mail_res.get("transport", "jsonTransport"),
        "message_id": citizen_mail_res.get("messageId"),
        "to": email_target_masked,
        "subject": citizen_subject,
        "message": citizen_email_body,
        "nodemailer_result": citizen_mail_res,
    }
    db.add(
        WebhookReceipt(
            ticket_id=ticket_id,
            webhook_id=email_target_masked,
            channel=email_channel,
            payload=json.dumps(citizen_email_receipt, ensure_ascii=False),
            timestamp=now,
        )
    )

    can_sms = (
        not identity_hiding
        and bool(resolved_phone)
        and ".invalid" not in resolved_phone.lower()
    )
    sms_res = (
        _dispatch_sms(resolved_phone, citizen_sms_body, fire_and_forget=fire_and_forget)
        if can_sms
        else {
            "ok": True,
            "provider": "mock-sms-gateway",
            "simulated": True,
            "to": phone_target_masked,
        }
    )
    sms_channel = (
        "SMS_WEBHOOK"
        if not sms_res.get("simulated", True)
        else "MOCK_SMS"
    )
    citizen_sms_receipt = {
        "simulated": bool(sms_res.get("simulated", True)),
        "provider": sms_res.get("provider", "mock-sms-gateway"),
        "to": phone_target_masked,
        "ticket_id": ticket_id,
        "status": status,
        "message": citizen_sms_body,
        "sms_result": sms_res,
    }
    db.add(
        WebhookReceipt(
            ticket_id=ticket_id,
            webhook_id=phone_target_masked,
            channel=sms_channel,
            payload=json.dumps(citizen_sms_receipt, ensure_ascii=False),
            timestamp=now,
        )
    )

    return email_channel, sms_channel, {
        "in_app_chat_only": bool(identity_hiding),
        "email": {
            "channel": email_channel,
            "to": email_target_masked,
            "subject": citizen_subject,
            "message": citizen_email_body,
            "message_id": citizen_mail_res.get("messageId"),
            "simulated": bool(citizen_mail_res.get("simulated", True)),
        },
        "sms": {
            "channel": sms_channel,
            "to": phone_target_masked,
            "message": citizen_sms_body,
            "simulated": bool(sms_res.get("simulated", True)),
        },
    }


def _derive_ticket_status(decision: PolicyDecision) -> str:
    if decision.decision == "AUTO_RESOLVE" and decision.allow_auto_close:
        return "Resolved"
    if decision.decision == "HUMAN_REVIEW":
        return "Human Review Required"
    return "In Progress"


def execute_grievance_actions(
    db: Session,
    grievance: Grievance,
    policy_decision: PolicyDecision,
    sla_prediction: dict[str, Any],
    cluster_info: dict[str, Any],
    similar_cases: list[dict[str, Any]],
    model_name: str = "policy-gate+paraphrase-multilingual-MiniLM-L12-v2",
    citizen_email: str | None = None,
    citizen_phone: str | None = None,
    security_flags: list[dict[str, Any]] | None = None,
    effective_policy: dict[str, Any] | None = None,
    evidence_rationale: str | None = None,
    fallback_cases: list[dict[str, Any]] | None = None,
    async_notifications: bool = True,
) -> dict[str, Any]:
    """
    Assign department & assignee, mutate Grievance status, write mandatory AI_SYSTEM
    AuditLog entries, and record simulated Webhook / Email / WhatsApp receipts.
    """
    dept_id = policy_decision.responsible_department_id or "D020"
    dept = db.query(Department).filter(Department.department_id == dept_id).first()
    cat = (
        db.query(CategoryMaster)
        .filter(
            CategoryMaster.category_id == policy_decision.category_id,
            CategoryMaster.active_in_version.isnot(False),
        )
        .first()
        if policy_decision.category_id
        else None
    )

    assignee = (
        policy_decision.default_assignee
        or (cat.default_assignee if cat and cat.default_assignee else None)
        or (f"{dept.department_name} - Duty Officer (Demo)" if dept else "District Duty Officer (Demo)")
    )

    status = _derive_ticket_status(policy_decision)
    resolution_text = grievance.resolution_text
    if status == "Resolved" and similar_cases:
        precedent = similar_cases[0]
        resolution_text = (
            f"Auto-resolved using verified historical precedent ({precedent.get('grievance_id')}): "
            f"{precedent.get('resolution_text')} "
            "[AI-assisted resolution; citizen may dispute or reopen at any time.]"
        )

    grievance.incident_id = cluster_info.get("incident_id")
    grievance.category_id = policy_decision.category_id
    grievance.department_id = dept_id
    grievance.assignee = assignee
    grievance.status = status
    grievance.policy_gate_reason = policy_decision.reason
    grievance.retrieved_precedents = json.dumps(similar_cases, ensure_ascii=False)
    grievance.evidence_rationale = evidence_rationale
    grievance.fallback_precedents_json = json.dumps(fallback_cases or [], ensure_ascii=False)
    grievance.sla_deadline = sla_prediction.get("sla_deadline")
    grievance.predicted_breach_risk = sla_prediction.get("predicted_breach_risk")
    grievance.escalation_alert_sent = bool(sla_prediction.get("escalation_alert_sent"))
    grievance.resolution_text = resolution_text
    if effective_policy:
        grievance.policy_version = effective_policy.get("version_id") or grievance.policy_version or "V1"
        grievance.evidence_mode = effective_policy.get("evidence_mode")
        grievance.escalation_hours = effective_policy.get("escalation_hours") or "24|12"
        grievance.review_required = bool(effective_policy.get("review_required") or policy_decision.requires_human_review)
    grievance.escalation_level = 1
    grievance.escalation_owner = assignee
    grievance.level_deadline_at = grievance.sla_deadline
    grievance.last_citizen_reply_at = grievance.created_at

    now = get_effective_now(db)

    reasoning_parts = [
        f"PolicyDecision={policy_decision.decision}",
        f"Reason={policy_decision.reason}",
        f"Incident={cluster_info.get('incident_id')} (duplicate={cluster_info.get('is_duplicate')}, count={cluster_info.get('ticket_count')})",
        f"PredictedBreachRisk={sla_prediction.get('predicted_breach_risk')} (p80={sla_prediction.get('p80_duration_hours')}h)",
    ]
    primary_audit = AuditLog(
        ticket_id=grievance.ticket_id,
        actor="AI_SYSTEM",
        model=model_name,
        confidence=policy_decision.confidence,
        timestamp=now,
        reasoning=" | ".join(reasoning_parts),
        action_type=f"INTAKE_{policy_decision.decision}",
    )
    db.add(primary_audit)

    if security_flags:
        db.add(
            AuditLog(
                ticket_id=grievance.ticket_id,
                actor="AI_SYSTEM",
                model="prompt-injection-guard",
                confidence=1.0,
                timestamp=now,
                reasoning=(
                    "Blocked unauthorized adversarial/injection instructions while preserving genuine complaint: "
                    + "; ".join(f"{f.get('code')} ({f.get('source')})" for f in security_flags)
                ),
                action_type="PROMPT_INJECTION_BLOCKED",
            )
        )

    if grievance.escalation_alert_sent and sla_prediction.get("alert_message"):
        sla_audit = AuditLog(
            ticket_id=grievance.ticket_id,
            actor="AI_SYSTEM",
            model="predictive-p80-sla",
            confidence=1.0,
            timestamp=now,
            reasoning=sla_prediction["alert_message"],
            action_type="PREEMPTIVE_SLA_ESCALATION",
        )
        db.add(sla_audit)

    # Simulated Webhook + Email + WhatsApp dispatches
    webhook_id = (
        dept.mock_webhook_id
        if dept and dept.mock_webhook_id
        else f"MOCK-WEBHOOK-{dept_id}"
    )
    dept_email = (
        dept.contact_email_demo
        if dept and dept.contact_email_demo
        else "demo-grievance@example.invalid"
    )
    masked_contact = (
        "REDACTED_IDENTITY_HIDING"
        if policy_decision.identity_hiding
        else (grievance.citizen_contact or "demo-citizen@example.invalid")
    )

    webhook_payload = {
        "simulated": True,
        "ticket_id": grievance.ticket_id,
        "incident_id": grievance.incident_id,
        "department_id": dept_id,
        "department_name": dept.department_name if dept else policy_decision.responsible_department,
        "assignee": assignee,
        "category_id": grievance.category_id,
        "status": status,
        "urgency": grievance.urgency,
        "sensitive": policy_decision.sensitive,
        "identity_hiding": policy_decision.identity_hiding,
        "sla_deadline": grievance.sla_deadline,
        "escalation_alert_sent": grievance.escalation_alert_sent,
    }
    webhook_dispatch = _dispatch_webhook(webhook_payload, fire_and_forget=async_notifications)
    webhook_payload["simulated"] = webhook_dispatch.get("simulated", True)
    webhook_payload["dispatch"] = webhook_dispatch
    email_subject = f"[{grievance.urgency or 'MEDIUM'}] Grievance {grievance.ticket_id} - {status}"
    email_text = (
        f"Ticket ID: {grievance.ticket_id}\n"
        f"Incident Cluster: {grievance.incident_id}\n"
        f"Department: {dept.department_name if dept else dept_id}\n"
        f"Assignee: {assignee}\n"
        f"Status: {status}\n"
        f"Taluka / Location: {grievance.taluka or 'N/A'} / {grievance.location or 'N/A'}\n"
        f"Summary: {grievance.description or grievance.raw_input}\n"
        f"Policy Note: {policy_decision.reason}\n"
    )
    nodemailer_dept_res = _dispatch_nodemailer(
        to=dept_email, subject=email_subject, text=email_text, fire_and_forget=async_notifications
    )

    email_payload = {
        "simulated": bool(nodemailer_dept_res.get("simulated", True)),
        "provider": "nodemailer",
        "transport": nodemailer_dept_res.get("transport", "jsonTransport"),
        "message_id": nodemailer_dept_res.get("messageId"),
        "to": dept_email,
        "subject": email_subject,
        "department_id": dept_id,
        "assignee": assignee,
        "summary": grievance.description or grievance.raw_input,
        "nodemailer_result": nodemailer_dept_res,
    }
    whatsapp_payload = {
        "simulated": True,
        "to": masked_contact,
        "language": grievance.language,
        "ticket_id": grievance.ticket_id,
        "status": status,
        "message": (
            f"Your grievance {grievance.ticket_id} has been logged under "
            f"{policy_decision.responsible_department or dept_id} with status '{status}'."
        ),
    }

    receipts = [
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=webhook_id,
            channel="MOCK_WEBHOOK",
            payload=json.dumps(webhook_payload, ensure_ascii=False),
            timestamp=now,
        ),
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=dept_email,
            channel="MOCK_EMAIL",
            payload=json.dumps(email_payload, ensure_ascii=False),
            timestamp=now,
        ),
        WebhookReceipt(
            ticket_id=grievance.ticket_id,
            webhook_id=f"MOCK-WHATSAPP-{grievance.ticket_id}",
            channel="MOCK_WHATSAPP",
            payload=json.dumps(whatsapp_payload, ensure_ascii=False),
            timestamp=now,
        ),
    ]
    for receipt in receipts:
        db.add(receipt)

    # Also send citizen acknowledgment via Email (Nodemailer) and SMS
    resolved_email, resolved_phone = _extract_citizen_contacts(
        grievance.citizen_contact,
        citizen_email=citizen_email,
        citizen_phone=citizen_phone,
    )

    dept_label = dept.department_name if dept else (policy_decision.responsible_department or dept_id)
    cat_label = (
        f"{cat.category} — {cat.subcategory}"
        if cat
        else (policy_decision.category or grievance.category_id or "Civic Grievance")
    )
    citizen_display = (
        "Citizen"
        if policy_decision.identity_hiding
        else ((grievance.citizen_name or "").strip() or "Citizen")
    )
    sla_str = str(grievance.sla_deadline or "As per department SLA")[:10]
    loc_parts = [p for p in [grievance.location, grievance.taluka] if p]
    location_label = ", ".join(loc_parts) if loc_parts else "Nanded District"
    summary_text = (grievance.description or grievance.raw_input or "").strip() or "Submitted civic grievance"

    citizen_subject = f"Saahayak Confirmation: Complaint Submitted ({grievance.ticket_id})"
    citizen_email_body = (
        f"Dear {citizen_display},\n\n"
        "Thank you for reaching out to Saahayak. Your complaint has been successfully submitted and logged for action.\n\n"
        f"Ticket Reference ID: {grievance.ticket_id}\n"
        f"Category: {cat_label}\n"
        f"Assigned Department: {dept_label}\n"
        f"Location / Taluka: {location_label}\n"
        f"Urgency: {grievance.urgency or 'MEDIUM'}\n"
        f"Current Status: {status}\n"
        f"Target SLA Deadline: {sla_str}\n"
        f"Complaint Summary: {summary_text}\n\n"
        "Our team is reviewing your grievance, and you will receive status updates as soon as possible via Email and SMS.\n\n"
        "Warm regards,\n"
        "Saahayak Citizen Grievance Redressal Team"
    )
    citizen_email_html = _build_citizen_confirmation_html(
        citizen_display=citizen_display,
        ticket_id=grievance.ticket_id,
        incident_id=grievance.incident_id,
        cat_label=cat_label,
        dept_label=dept_label,
        urgency=grievance.urgency or "MEDIUM",
        location_label=location_label,
        status=status,
        sla_str=sla_str,
        summary_text=summary_text,
    )
    citizen_sms_body = (
        f"Saahayak: Your complaint ({grievance.ticket_id}) has been submitted to {dept_label}. "
        f"Status: {status}. You will receive updates as soon as possible."
    )

    email_channel, sms_channel, notifications = _dispatch_citizen_notifications(
        db=db,
        ticket_id=grievance.ticket_id,
        identity_hiding=policy_decision.identity_hiding,
        resolved_email=resolved_email,
        resolved_phone=resolved_phone,
        citizen_subject=citizen_subject,
        citizen_email_body=citizen_email_body,
        citizen_email_html=citizen_email_html,
        citizen_sms_body=citizen_sms_body,
        status=status,
        now=now,
        fire_and_forget=async_notifications,
    )

    if policy_decision.identity_hiding:
        chat_lang = _norm_chat_lang(grievance.language)
        record_in_app_chat_update(
            db,
            ticket_id=grievance.ticket_id,
            actor="AI_SYSTEM",
            language=chat_lang,
            channel_tag="identity-protected-intake",
            confidence=policy_decision.confidence,
            timestamp=now,
            message=_format_identity_protected_intake_chat(
                lang=chat_lang,
                ticket_id=grievance.ticket_id,
                dept_label=dept_label,
                status=status,
                sla_str=sla_str,
            ),
        )

    db.commit()
    db.refresh(grievance)

    return {
        "ticket_id": grievance.ticket_id,
        "incident_id": grievance.incident_id,
        "department_id": grievance.department_id,
        "assignee": grievance.assignee,
        "status": grievance.status,
        "escalation_alert_sent": grievance.escalation_alert_sent,
        "dispatched_channels": ["MOCK_WEBHOOK", email_channel, sms_channel, "MOCK_WHATSAPP"],
        "notifications": notifications,
    }


def notify_citizen_status_update(
    db: Session,
    grievance: Grievance,
    officer_name: str,
    notes: str,
    *,
    custom_subject: str | None = None,
    custom_header_title: str | None = None,
    custom_intro_text: str | None = None,
    custom_footer_banner: str | None = None,
    custom_sms_body: str | None = None,
    emit_chat_update: bool = True,
) -> dict[str, Any]:
    """Notify the citizen via Email and SMS when an officer updates or resolves a grievance."""
    cat = (
        db.query(CategoryMaster)
        .filter(CategoryMaster.category_id == grievance.category_id)
        .first()
    )
    dept = (
        db.query(Department)
        .filter(Department.department_id == grievance.department_id)
        .first()
    )
    identity_hiding = bool(getattr(cat, "identity_hiding", False))
    resolved_email, resolved_phone = _extract_citizen_contacts(grievance.citizen_contact)

    dept_label = dept.department_name if dept else (grievance.department_id or "Assigned Department")
    cat_label = (
        f"{cat.category} — {cat.subcategory}"
        if cat
        else (grievance.category_id or "Civic Grievance")
    )
    citizen_display = (
        "Citizen"
        if identity_hiding
        else ((grievance.citizen_name or "").strip() or "Citizen")
    )
    sla_str = str(grievance.sla_deadline or "As per department SLA")[:10]
    loc_parts = [p for p in [grievance.location, grievance.taluka] if p]
    location_label = ", ".join(loc_parts) if loc_parts else "Nanded District"
    summary_text = (grievance.description or grievance.raw_input or "").strip() or "Submitted civic grievance"
    status = grievance.status or "In Progress"
    is_resolved = status.lower() == "resolved"

    header_title = custom_header_title or (
        "Complaint Resolved Notice" if is_resolved else "Complaint Status Update"
    )
    intro_text = custom_intro_text or (
        f"Your grievance ({grievance.ticket_id}) has been marked Resolved by {officer_name}."
        if is_resolved
        else f"An update has been recorded on your grievance ({grievance.ticket_id}) by {officer_name}."
    )
    footer_banner = custom_footer_banner or (
        "If the issue remains unresolved, you may reopen or dispute this ticket anytime from the Citizen Portal."
        if is_resolved
        else "Our team continues to track your grievance against target service levels."
    )
    subject = custom_subject or (
        f"Saahayak Update: Ticket {grievance.ticket_id} Marked {status}"
    )
    email_body = (
        f"Dear {citizen_display},\n\n"
        f"{intro_text}\n\n"
        f"Ticket Reference ID: {grievance.ticket_id}\n"
        f"Category: {cat_label}\n"
        f"Assigned Department: {dept_label}\n"
        f"Target SLA Deadline: {sla_str}\n"
        f"Current Status: {status}\n"
        f"Officer Notes: {notes}\n"
        + (f"Official Resolution: {grievance.resolution_text}\n" if grievance.resolution_text else "")
        + f"\n{footer_banner}\n\nWarm regards,\nSaahayak Citizen Grievance Redressal Team"
    )
    email_html = _build_citizen_confirmation_html(
        citizen_display=citizen_display,
        ticket_id=grievance.ticket_id,
        incident_id=grievance.incident_id,
        cat_label=cat_label,
        dept_label=dept_label,
        urgency=grievance.urgency or "MEDIUM",
        location_label=location_label,
        status=status,
        sla_str=sla_str,
        summary_text=summary_text,
        header_title=header_title,
        intro_text=intro_text,
        footer_banner=footer_banner,
        officer_update_note=f"{officer_name}: {notes}" if notes else officer_name,
        resolution_text=grievance.resolution_text,
    )
    sms_body = custom_sms_body or (
        f"Saahayak Update ({grievance.ticket_id}): Status changed to {status} by {dept_label}."
        + (f" Note: {notes[:80]}" if notes else "")
    )

    now = get_effective_now(db)
    _, _, notifications = _dispatch_citizen_notifications(
        db=db,
        ticket_id=grievance.ticket_id,
        identity_hiding=identity_hiding,
        resolved_email=resolved_email,
        resolved_phone=resolved_phone,
        citizen_subject=subject,
        citizen_email_body=email_body,
        citizen_email_html=email_html,
        citizen_sms_body=sms_body,
        status=status,
        now=now,
        fire_and_forget=False,
    )
    if identity_hiding and emit_chat_update:
        chat_lang = _norm_chat_lang(grievance.language)
        record_in_app_chat_update(
            db,
            ticket_id=grievance.ticket_id,
            actor="HUMAN_OFFICER",
            language=chat_lang,
            channel_tag="identity-protected-update",
            confidence=1.0,
            timestamp=now,
            message=_format_identity_protected_status_chat(
                lang=chat_lang,
                ticket_id=grievance.ticket_id,
                dept_label=dept_label,
                officer_name=officer_name,
                status=status,
                notes=notes,
                resolution_text=grievance.resolution_text,
            ),
        )
    db.commit()
    return notifications


def notify_department_supervisor_prebreach(
    db: Session,
    newly_alerted: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Dispatch pre-emptive SLA breach alerts grouped by department to supervisors."""
    if not newly_alerted:
        return []
    now = get_effective_now(db)
    dept_map = {d.department_id: d for d in db.query(Department).all()}
    grouped: dict[str, list[dict[str, Any]]] = {}
    for item in newly_alerted:
        did = str(item.get("department_id") or "D020")
        grouped.setdefault(did, []).append(item)

    dispatches: list[dict[str, Any]] = []
    for did, items in grouped.items():
        dept = dept_map.get(did)
        dept_name = dept.department_name if dept else did
        target_email = (
            dept.contact_email_demo
            if dept and dept.contact_email_demo
            else "demo-grievance@example.invalid"
        )
        subject = (
            f"[Saahayak Proactive SLA Alert] {len(items)} ticket(s) at breach risk in {dept_name}"
        )
        lines = [
            f"Supervisor Alert for {dept_name} ({did}):",
            f"{len(items)} active grievance(s) reached >= 75% predicted SLA breach risk before deadline expiry:\n",
        ]
        for it in items:
            lines.append(
                f"- {it['ticket_id']} ({it.get('taluka') or 'Nanded'} | {it.get('category_id')}): "
                f"Risk {round(float(it.get('predicted_breach_risk', 0)) * 100)}% — {it.get('alert_message') or 'Pre-emptive threshold crossed.'}"
            )
        body = "\n".join(lines)
        mail_res = _dispatch_nodemailer(to=target_email, subject=subject, text=body)
        anchor_tid = items[0]["ticket_id"]
        db.add(
            WebhookReceipt(
                ticket_id=anchor_tid,
                webhook_id=target_email,
                channel="SUPERVISOR_PREEMPTIVE_ALERT",
                payload=json.dumps(
                    {
                        "department_id": did,
                        "department_name": dept_name,
                        "ticket_ids": [it["ticket_id"] for it in items],
                        "simulated": bool(mail_res.get("simulated", True)),
                        "subject": subject,
                        "nodemailer_result": mail_res,
                    },
                    ensure_ascii=False,
                ),
                timestamp=now,
            )
        )
        dispatches.append(
            {
                "department_id": did,
                "department_name": dept_name,
                "to": target_email,
                "ticket_count": len(items),
                "simulated": bool(mail_res.get("simulated", True)),
            }
        )
    db.commit()
    return dispatches


def record_status_transition(
    db: Session,
    grievance: Grievance,
    new_status: str,
    actor: str,
    reasoning: str,
    action_type: str,
    resolution_text: str | None = None,
    model: str = "human-workflow",
    confidence: float = 1.0,
) -> Grievance:
    """Apply a human officer update or citizen dispute/reopen with mandatory AuditLog."""
    grievance.status = new_status
    if resolution_text is not None:
        grievance.resolution_text = resolution_text

    now = get_effective_now(db)
    db.add(
        AuditLog(
            ticket_id=grievance.ticket_id,
            actor=actor,
            model=model,
            confidence=confidence,
            timestamp=now,
            reasoning=reasoning,
            action_type=action_type,
        )
    )
    db.commit()
    db.refresh(grievance)
    return grievance


def send_password_reset_email(
    *,
    to_email: str,
    recipient_name: str,
    code: str,
    role: str,
    expires_minutes: int = 15,
    reset_url: str | None = None,
) -> dict[str, Any]:
    """Send password reset verification email containing both a direct reset link button and 6-digit OTP."""
    esc = html_lib.escape
    clean_name = (recipient_name or "").strip() or "User"
    portal_label = "Officer Command Console" if role == "officer" else "Citizen Portal"
    subject = f"Saahayak Password Reset Verification ({code})"
    link_text = (
        f"Click here to update your password directly:\n{reset_url}\n\n"
        if reset_url
        else ""
    )
    text_body = (
        f"Hello {clean_name},\n\n"
        f"We received a request to reset your password for the Saahayak {portal_label}.\n\n"
        f"{link_text}"
        f"Or enter this 6-digit OTP verification code on the Sign In screen: {code}\n"
        f"This link and OTP code expire in {expires_minutes} minutes.\n\n"
        "If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.\n\n"
        "Saahayak Citizen Grievance Redressal Team"
    )
    cta_block = (
        '<div style="margin:20px 0;text-align:center;">'
        f'<a href="{esc(reset_url)}" '
        'style="display:inline-block;padding:12px 24px;border-radius:999px;background:#0d2429;'
        'color:#d8f27b;font-weight:700;font-size:14px;text-decoration:none;">'
        "Reset Password Now &rarr;</a>"
        f'<div style="margin-top:8px;font-size:11px;color:#647478;word-break:break-all;">'
        f'Or open: <a href="{esc(reset_url)}" style="color:#28645b;">{esc(reset_url)}</a></div>'
        "</div>"
        if reset_url
        else ""
    )
    html_body = (
        '<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f4f5f7;'
        'font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0d2429;">'
        '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #dfe3dc;'
        'border-radius:16px;padding:28px;">'
        '<div style="font-size:12px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#28645b;">'
        "Saahayak Account Recovery</div>"
        f'<h2 style="margin:8px 0 12px;font-size:20px;color:#0d2429;">Reset Your Password</h2>'
        f'<p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#334155;">'
        f"Hello {esc(clean_name)}, click the button below to choose a new password for the "
        f"<strong>{esc(portal_label)}</strong> directly from this email, or enter the 6-digit OTP code in the portal:</p>"
        f"{cta_block}"
        '<div style="margin:18px 0;padding:16px;background:#f7f6f1;border:1px solid #dfe3dc;'
        'border-radius:12px;text-align:center;">'
        '<div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#647478;margin-bottom:6px;">'
        "6-Digit OTP Verification Code</div>"
        f'<span style="font-family:Consolas,Menlo,monospace;font-size:28px;font-weight:800;'
        f'letter-spacing:6px;color:#0d2429;">{esc(code)}</span></div>'
        f'<p style="margin:0 0 12px;font-size:13px;color:#475569;">'
        f"This link and verification code expire in <strong>{expires_minutes} minutes</strong>. Never share them with anyone.</p>"
        '<p style="margin:0;font-size:12px;color:#647478;">'
        "If you did not request this reset, please ignore this email.</p>"
        "</div></body></html>"
    )
    return _dispatch_nodemailer(to=to_email, subject=subject, text=text_body, html=html_body)


def _dispatch_otp_sms(
    *,
    to_contact: str | None,
    sms_text: str,
) -> dict[str, Any]:
    """Dispatch a synchronous OTP SMS when a valid non-synthetic phone number is provided."""
    _, resolved_phone = _extract_citizen_contacts(to_contact)
    if not resolved_phone or ".invalid" in resolved_phone.lower():
        return {"ok": True, "provider": "mock-sms-gateway", "simulated": True, "reason": "no-phone"}
    return _dispatch_sms(resolved_phone, sms_text, fire_and_forget=False)


def send_password_reset_sms(
    *,
    to_contact: str | None,
    code: str,
    expires_minutes: int = 15,
) -> dict[str, Any]:
    """Dispatch a backup 6-digit password reset OTP via SMS when a valid phone is on file."""
    return _dispatch_otp_sms(
        to_contact=to_contact,
        sms_text=(
            f"Saahayak Password Reset OTP: {code}. Valid for {expires_minutes} minutes. "
            "Also check your email for the direct reset link."
        ),
    )


def send_signup_otp_email(
    *,
    to_email: str,
    recipient_name: str,
    code: str,
    expires_minutes: int = 15,
) -> dict[str, Any]:
    """Send 6-digit Citizen Sign-Up email verification OTP."""
    esc = html_lib.escape
    clean_name = (recipient_name or "").strip() or "Citizen"
    subject = f"Saahayak Sign-Up Verification OTP ({code})"
    text_body = (
        f"Hello {clean_name},\n\n"
        "Thank you for registering on the Saahayak Citizen Grievance Portal.\n\n"
        f"Your 6-digit Sign-Up OTP verification code is: {code}\n"
        f"This OTP expires in {expires_minutes} minutes.\n\n"
        "If you did not try to create a Saahayak account, you can safely ignore this email.\n\n"
        "Saahayak Citizen Grievance Redressal Team"
    )
    html_body = (
        '<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f4f5f7;'
        'font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0d2429;">'
        '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #dfe3dc;'
        'border-radius:16px;padding:28px;">'
        '<div style="font-size:12px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#28645b;">'
        "Saahayak Account Verification</div>"
        '<h2 style="margin:8px 0 12px;font-size:20px;color:#0d2429;">Verify Your Email to Sign Up</h2>'
        f'<p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#334155;">'
        f"Hello {esc(clean_name)}, enter the 6-digit OTP verification code below in the "
        "<strong>Citizen Portal</strong> to complete your account registration:</p>"
        '<div style="margin:18px 0;padding:16px;background:#f7f6f1;border:1px solid #dfe3dc;'
        'border-radius:12px;text-align:center;">'
        '<div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#647478;margin-bottom:6px;">'
        "6-Digit Sign-Up OTP Code</div>"
        f'<span style="font-family:Consolas,Menlo,monospace;font-size:28px;font-weight:800;'
        f'letter-spacing:6px;color:#0d2429;">{esc(code)}</span></div>'
        f'<p style="margin:0 0 12px;font-size:13px;color:#475569;">'
        f"This OTP expires in <strong>{expires_minutes} minutes</strong>. Never share it with anyone.</p>"
        '<p style="margin:0;font-size:12px;color:#647478;">'
        "If you did not initiate this sign-up, please ignore this email.</p>"
        "</div></body></html>"
    )
    return _dispatch_nodemailer(to=to_email, subject=subject, text=text_body, html=html_body)


def send_signup_otp_sms(
    *,
    to_contact: str | None,
    code: str,
    expires_minutes: int = 15,
) -> dict[str, Any]:
    """Dispatch a backup 6-digit Sign-Up OTP via SMS when a valid phone number is provided."""
    return _dispatch_otp_sms(
        to_contact=to_contact,
        sms_text=(
            f"Saahayak Sign-Up Verification OTP: {code}. Valid for {expires_minutes} minutes. "
            "Enter this code to create your citizen account."
        ),
    )


class ActionExecutorAgent(BaseAgent):
    """Agent 06: Autonomous Backend Execution & Channel Notifications."""

    spec = AgentSpec(
        agent_id="06",
        code_name="actions",
        display_name="Agent 06: Real-world Action (Tool Use)",
        capability="Autonomous Backend Execution",
        tagline="AGENTIC TOOLS",
        description=(
            "Applies database status & assignee mutations, logs immutable AI_SYSTEM audit trails, "
            "sends Email/SMS updates, simulates WhatsApp, and dispatches webhooks."
        ),
        tools=("db_ticket_mutator", "audit_logger", "nodemailer_worker", "sms_notifier", "whatsapp_notifier", "webhook_dispatcher"),
    )

    def run(
        self,
        db: Session,
        grievance: Grievance,
        policy_decision: PolicyDecision,
        sla_prediction: dict[str, Any],
        cluster_info: dict[str, Any],
        similar_cases: list[dict[str, Any]],
        model_name: str,
        citizen_email: str | None = None,
        citizen_phone: str | None = None,
        security_flags: list[dict[str, Any]] | None = None,
        effective_policy: dict[str, Any] | None = None,
        evidence_rationale: str | None = None,
        fallback_cases: list[dict[str, Any]] | None = None,
        async_notifications: bool = True,
    ) -> dict[str, Any]:
        return execute_grievance_actions(
            db=db,
            grievance=grievance,
            policy_decision=policy_decision,
            sla_prediction=sla_prediction,
            cluster_info=cluster_info,
            similar_cases=similar_cases,
            model_name=model_name,
            citizen_email=citizen_email,
            citizen_phone=citizen_phone,
            security_flags=security_flags,
            effective_policy=effective_policy,
            evidence_rationale=evidence_rationale,
            fallback_cases=fallback_cases,
            async_notifications=async_notifications,
        )


action_executor_agent = ActionExecutorAgent()
