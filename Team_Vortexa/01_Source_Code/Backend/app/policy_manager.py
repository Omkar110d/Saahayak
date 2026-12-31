"""Live Policy & Schema Versioning Engine (Extension 01: V1-V4 + atomic invalid rejection)."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.clock import get_effective_now
from app.database import (
    DATA_DIR,
    AuditLog,
    CategoryMaster,
    Department,
    FieldDefinition,
    Grievance,
    LocalRule,
    PolicyVersion,
    PolicyVersionLog,
    SystemState,
)

POLICY_PACKS_DIR = DATA_DIR / "policy_packs"
CLOSED_STATUSES = {
    "Resolved",
    "Closed",
    "Not Approved",
    "Rejected",
    "Declined",
    "AUTO_RESOLVED",
    "CLOSED",
}
VALID_FIELD_TYPES = {"text", "integer", "boolean", "enum"}
VALID_EVIDENCE_MODES = {"", "before_after", "officer_note"}
DEFAULT_ESCALATION_HOURS = "24|12"


class PolicyValidationError(ValueError):
    """Structured atomic policy validation error identifying file, row, and cause."""

    def __init__(self, *, file_name: str, row_num: int | None, cause: str, key: str | None = None):
        self.file_name = file_name
        self.row_num = row_num
        self.cause = cause
        self.key = key
        prefix = f"{file_name}" + (f" (row {row_num})" if row_num else "")
        super().__init__(f"{prefix}: {cause}")

    def to_dict(self) -> dict[str, Any]:
        return {
            "file_name": self.file_name,
            "row_num": self.row_num,
            "key": self.key,
            "cause": self.cause,
            "message": str(self),
        }


def _parse_bool_strict(raw: object, *, file_name: str, row_num: int, col: str) -> bool:
    val = str(raw if raw is not None else "").strip()
    if val == "True":
        return True
    if val == "False":
        return False
    lowered = val.lower()
    if lowered in {"true", "false"}:
        return lowered == "true"
    raise PolicyValidationError(
        file_name=file_name,
        row_num=row_num,
        cause=f"Column '{col}' must be True or False (got '{val}').",
    )


def _parse_pos_int(raw: object, *, file_name: str, row_num: int, col: str) -> int:
    text = str(raw if raw is not None else "").strip()
    try:
        num = int(text)
    except ValueError as exc:
        raise PolicyValidationError(
            file_name=file_name,
            row_num=row_num,
            cause=f"Column '{col}' must be a positive integer (got '{text}').",
        ) from exc
    if num <= 0:
        raise PolicyValidationError(
            file_name=file_name,
            row_num=row_num,
            cause=f"Column '{col}' must be > 0 (got {num}).",
        )
    return num


def _read_csv_rows(raw_text: str, *, file_name: str, required_headers: set[str]) -> list[tuple[int, dict[str, str]]]:
    cleaned = (raw_text or "").lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(cleaned))
    if not reader.fieldnames:
        raise PolicyValidationError(
            file_name=file_name, row_num=1, cause="CSV file is empty or missing headers."
        )
    headers = {h.strip() for h in reader.fieldnames if h}
    if {"test_id", "state", "submitted_on"}.issubset(headers):
        raise PolicyValidationError(
            file_name=file_name,
            row_num=1,
            cause="policy_cases.csv test datasets cannot be imported as live policy or history.",
        )
    missing = sorted(required_headers - headers)
    if missing:
        raise PolicyValidationError(
            file_name=file_name,
            row_num=1,
            cause=f"Missing required CSV header(s): {', '.join(missing)}.",
        )
    rows: list[tuple[int, dict[str, str]]] = []
    for idx, row in enumerate(reader, start=2):
        norm = {(k.strip() if k else ""): (v.strip() if v is not None else "") for k, v in row.items()}
        if any(norm.values()):
            rows.append((idx, norm))
    return rows


def _validate_escalation_hours(raw: str, *, file_name: str, row_num: int) -> str:
    val = (raw or "").strip()
    if not val:
        return DEFAULT_ESCALATION_HOURS
    parts = [p.strip() for p in val.split("|")]
    if len(parts) != 2:
        raise PolicyValidationError(
            file_name=file_name,
            row_num=row_num,
            cause=f"escalation_hours must be 'supervisor|senior' hours (got '{val}').",
        )
    for part in parts:
        try:
            if float(part) <= 0:
                raise ValueError
        except ValueError as exc:
            raise PolicyValidationError(
                file_name=file_name,
                row_num=row_num,
                cause=f"escalation_hours values must be positive numbers (got '{val}').",
            ) from exc
    return f"{parts[0]}|{parts[1]}"


def validate_policy_bundle(
    *,
    version_id: str,
    department_csv: str,
    category_csv: str,
    fields_csv: str,
    local_rules_csv: str,
) -> dict[str, Any]:
    """Validate all 4 policy CSV files together atomically before touching database state."""
    ver = (version_id or "").strip()
    if not ver:
        raise PolicyValidationError(file_name="version", row_num=None, cause="version_id is required.")

    # 1. Department directory
    dept_rows = _read_csv_rows(
        department_csv,
        file_name="department_directory.csv",
        required_headers={"department_id", "department_name"},
    )
    if not dept_rows:
        raise PolicyValidationError(
            file_name="department_directory.csv", row_num=1, cause="No department rows found."
        )
    departments: list[dict[str, Any]] = []
    dept_ids: set[str] = set()
    for row_num, r in dept_rows:
        did = r.get("department_id", "")
        dname = r.get("department_name", "")
        if not did or not dname:
            raise PolicyValidationError(
                file_name="department_directory.csv",
                row_num=row_num,
                cause="department_id and department_name must be non-empty.",
            )
        if did in dept_ids:
            raise PolicyValidationError(
                file_name="department_directory.csv",
                row_num=row_num,
                key=did,
                cause=f"Duplicate department_id '{did}'.",
            )
        dept_ids.add(did)
        is_real = str(r.get("is_real_contact", "False")).strip().lower() in {"true", "1", "yes"}
        departments.append(
            {
                "department_id": did,
                "department_name": dname,
                "service_scope": r.get("service_scope") or None,
                "jurisdiction_type": r.get("jurisdiction_type") or None,
                "jurisdiction_mapping": r.get("jurisdiction_mapping") or None,
                "contact_email_demo": r.get("contact_email_demo") or None,
                "contact_channel": r.get("contact_channel") or None,
                "mock_webhook_id": r.get("mock_webhook_id") or f"MOCK-WEBHOOK-{did}",
                "is_real_contact": is_real,
                "notes": r.get("notes") or None,
            }
        )

    # 2. Fields schema
    field_rows = _read_csv_rows(
        fields_csv,
        file_name="fields.csv",
        required_headers={"field_id", "prompt", "type", "constraint"},
    )
    fields: list[dict[str, Any]] = []
    field_ids: set[str] = set()
    for order_idx, (row_num, r) in enumerate(field_rows):
        fid = r.get("field_id", "")
        prompt = r.get("prompt", "")
        ftype = r.get("type", "").lower()
        constraint = r.get("constraint", "")
        if not fid or not prompt:
            raise PolicyValidationError(
                file_name="fields.csv",
                row_num=row_num,
                cause="field_id and prompt must be non-empty.",
            )
        if fid in field_ids:
            raise PolicyValidationError(
                file_name="fields.csv",
                row_num=row_num,
                key=fid,
                cause=f"Duplicate field_id '{fid}'.",
            )
        if ftype not in VALID_FIELD_TYPES:
            raise PolicyValidationError(
                file_name="fields.csv",
                row_num=row_num,
                key=fid,
                cause=f"Invalid field type '{ftype}' for '{fid}' (expected text, integer, boolean, or enum).",
            )
        if ftype == "integer":
            m = re.match(r"^(-?\d+)\.\.(-?\d+)$", constraint)
            if not m or int(m.group(1)) > int(m.group(2)):
                raise PolicyValidationError(
                    file_name="fields.csv",
                    row_num=row_num,
                    key=fid,
                    cause=f"Invalid integer range constraint '{constraint}' for '{fid}' (expected 'a..b' with a <= b).",
                )
        elif ftype == "enum":
            choices = [c.strip() for c in constraint.split("|") if c.strip()]
            if not choices:
                raise PolicyValidationError(
                    file_name="fields.csv",
                    row_num=row_num,
                    key=fid,
                    cause=f"Enum field '{fid}' requires pipe-separated choices.",
                )
        field_ids.add(fid)
        fields.append(
            {
                "field_id": fid,
                "prompt": prompt,
                "field_type": ftype,
                "constraint": constraint or None,
                "sort_order": order_idx,
            }
        )

    # 3. Grievance category master
    cat_rows = _read_csv_rows(
        category_csv,
        file_name="grievance_category_master.csv",
        required_headers={
            "category_id",
            "category",
            "subcategory",
            "responsible_department_id",
            "responsible_department",
            "sla_days",
            "sensitive",
            "identity_hiding",
            "auto_resolution_allowed",
        },
    )
    if not cat_rows:
        raise PolicyValidationError(
            file_name="grievance_category_master.csv", row_num=1, cause="No category rows found."
        )
    categories: list[dict[str, Any]] = []
    cat_ids: set[str] = set()
    for row_num, r in cat_rows:
        cid = r.get("category_id", "")
        did = r.get("responsible_department_id", "")
        if not cid:
            raise PolicyValidationError(
                file_name="grievance_category_master.csv",
                row_num=row_num,
                cause="Missing category_id.",
            )
        if cid in cat_ids:
            raise PolicyValidationError(
                file_name="grievance_category_master.csv",
                row_num=row_num,
                key=cid,
                cause=f"Duplicate category_id '{cid}'.",
            )
        if did not in dept_ids:
            raise PolicyValidationError(
                file_name="grievance_category_master.csv",
                row_num=row_num,
                key=cid,
                cause=f"Category '{cid}' references unknown department_id '{did}'.",
            )
        sla_days = _parse_pos_int(
            r.get("sla_days"),
            file_name="grievance_category_master.csv",
            row_num=row_num,
            col="sla_days",
        )
        sensitive = _parse_bool_strict(
            r.get("sensitive"),
            file_name="grievance_category_master.csv",
            row_num=row_num,
            col="sensitive",
        )
        identity_hiding = _parse_bool_strict(
            r.get("identity_hiding"),
            file_name="grievance_category_master.csv",
            row_num=row_num,
            col="identity_hiding",
        )
        auto_allowed = _parse_bool_strict(
            r.get("auto_resolution_allowed"),
            file_name="grievance_category_master.csv",
            row_num=row_num,
            col="auto_resolution_allowed",
        )
        if (sensitive or identity_hiding) and auto_allowed:
            raise PolicyValidationError(
                file_name="grievance_category_master.csv",
                row_num=row_num,
                key=cid,
                cause=(
                    f"Protected category '{cid}' (sensitive={sensitive}, identity_hiding={identity_hiding}) "
                    "cannot set auto_resolution_allowed=True."
                ),
            )
        req_fields_raw = (r.get("required_fields") or "").strip()
        req_list = [f.strip() for f in req_fields_raw.split("|") if f.strip()] if req_fields_raw else []
        for fid in req_list:
            if fid not in field_ids:
                raise PolicyValidationError(
                    file_name="grievance_category_master.csv",
                    row_num=row_num,
                    key=cid,
                    cause=f"Category '{cid}' references unknown required field '{fid}' (missing from fields.csv).",
                )
        evidence_mode = (r.get("evidence_mode") or "").strip()
        if evidence_mode not in VALID_EVIDENCE_MODES:
            raise PolicyValidationError(
                file_name="grievance_category_master.csv",
                row_num=row_num,
                key=cid,
                cause=f"Invalid evidence_mode '{evidence_mode}' for '{cid}' (expected before_after or officer_note).",
            )
        escalation_hours = _validate_escalation_hours(
            r.get("escalation_hours") or "",
            file_name="grievance_category_master.csv",
            row_num=row_num,
        )

        cat_ids.add(cid)
        categories.append(
            {
                "category_id": cid,
                "category": r.get("category", ""),
                "subcategory": r.get("subcategory", ""),
                "responsible_department_id": did,
                "responsible_department": r.get("responsible_department", ""),
                "default_assignee": r.get("default_assignee") or None,
                "sla_days": sla_days,
                "sensitive": sensitive,
                "identity_hiding": identity_hiding,
                "default_priority": r.get("default_priority") or "MEDIUM",
                "auto_resolution_allowed": auto_allowed,
                "policy_note": r.get("policy_note") or None,
                "required_fields": "|".join(req_list) if req_list else None,
                "evidence_mode": evidence_mode or None,
                "escalation_hours": escalation_hours,
            }
        )

    # 4. Local rules
    rule_rows = _read_csv_rows(
        local_rules_csv,
        file_name="local_rules.csv",
        required_headers={"category_id", "taluka", "department_id", "sla_days", "require_review"},
    )
    local_rules: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str]] = set()
    for row_num, r in rule_rows:
        cid = r.get("category_id", "")
        taluka = r.get("taluka", "")
        did = r.get("department_id", "")
        if not cid or not taluka:
            raise PolicyValidationError(
                file_name="local_rules.csv",
                row_num=row_num,
                cause="category_id and taluka are required.",
            )
        pair_key = (cid, taluka.lower())
        if pair_key in seen_pairs:
            raise PolicyValidationError(
                file_name="local_rules.csv",
                row_num=row_num,
                key=f"{cid}:{taluka}",
                cause=f"Duplicate local rule for ({cid}, {taluka}).",
            )
        if cid not in cat_ids:
            raise PolicyValidationError(
                file_name="local_rules.csv",
                row_num=row_num,
                key=f"{cid}:{taluka}",
                cause=f"Local rule references unknown category_id '{cid}'.",
            )
        if did not in dept_ids:
            raise PolicyValidationError(
                file_name="local_rules.csv",
                row_num=row_num,
                key=f"{cid}:{taluka}",
                cause=f"Local rule references unknown department_id '{did}'.",
            )
        sla_days = _parse_pos_int(
            r.get("sla_days"),
            file_name="local_rules.csv",
            row_num=row_num,
            col="sla_days",
        )
        req_review = _parse_bool_strict(
            r.get("require_review"),
            file_name="local_rules.csv",
            row_num=row_num,
            col="require_review",
        )
        seen_pairs.add(pair_key)
        local_rules.append(
            {
                "category_id": cid,
                "taluka": taluka,
                "department_id": did,
                "sla_days": sla_days,
                "require_review": req_review,
            }
        )

    bundle_digest = hashlib.sha256(
        "\n".join([ver, department_csv.strip(), category_csv.strip(), fields_csv.strip(), local_rules_csv.strip()]).encode("utf-8")
    ).hexdigest()

    return {
        "version_id": ver,
        "snapshot_hash": bundle_digest,
        "departments": departments,
        "fields": fields,
        "categories": categories,
        "local_rules": local_rules,
    }


def validate_answers_against_fields(
    answers_raw: str | dict[str, Any] | None,
    required_fields_pipe: str | None,
    field_defs_map: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Validate structured citizen answers_json strictly against active fields.csv rules."""
    req_ids = [f.strip() for f in (required_fields_pipe or "").split("|") if f.strip()]
    parsed_answers: dict[str, Any] = {}
    parse_error: str | None = None

    if isinstance(answers_raw, dict):
        parsed_answers = dict(answers_raw)
    elif isinstance(answers_raw, str) and answers_raw.strip():
        try:
            loaded = json.loads(answers_raw)
            if isinstance(loaded, dict):
                parsed_answers = loaded
            else:
                parse_error = "answers_json must decode to a JSON object."
        except json.JSONDecodeError as exc:
            parse_error = f"Invalid JSON in answers_json: {exc}"

    missing_or_invalid: list[dict[str, Any]] = []
    if parse_error:
        for fid in req_ids:
            fdef = field_defs_map.get(fid, {})
            missing_or_invalid.append(
                {
                    "field_id": fid,
                    "prompt": fdef.get("prompt") or fid,
                    "type": fdef.get("field_type") or "text",
                    "constraint": fdef.get("constraint") or "",
                    "issue": "invalid",
                    "reason": parse_error,
                }
            )
        return {
            "valid": len(missing_or_invalid) == 0,
            "answers": {},
            "required_fields": req_ids,
            "missing_fields": missing_or_invalid,
        }

    for fid in req_ids:
        fdef = field_defs_map.get(fid)
        if not fdef:
            continue
        ftype = fdef["field_type"]
        constraint = fdef.get("constraint") or ""
        prompt = fdef.get("prompt") or fid

        if fid not in parsed_answers or parsed_answers[fid] is None:
            missing_or_invalid.append(
                {
                    "field_id": fid,
                    "prompt": prompt,
                    "type": ftype,
                    "constraint": constraint,
                    "issue": "missing",
                    "reason": f"Missing required field '{fid}'.",
                }
            )
            continue

        val = parsed_answers[fid]
        reason: str | None = None
        if ftype == "text":
            if not isinstance(val, str) or not val.strip():
                reason = f"Field '{fid}' must be non-empty text."
        elif ftype == "integer":
            if isinstance(val, bool) or not isinstance(val, int):
                reason = f"Field '{fid}' must be a whole JSON integer in {constraint}."
            else:
                m = re.match(r"^(-?\d+)\.\.(-?\d+)$", constraint)
                if m:
                    lo, hi = int(m.group(1)), int(m.group(2))
                    if not (lo <= val <= hi):
                        reason = f"Field '{fid}'={val} is outside allowed range {lo}..{hi}."
        elif ftype == "boolean":
            if not isinstance(val, bool):
                reason = f"Field '{fid}' must be JSON boolean true or false."
        elif ftype == "enum":
            choices = [c.strip() for c in constraint.split("|") if c.strip()]
            if not isinstance(val, str) or val not in choices:
                reason = f"Field '{fid}'='{val}' must be one of: {', '.join(choices)}."

        if reason:
            missing_or_invalid.append(
                {
                    "field_id": fid,
                    "prompt": prompt,
                    "type": ftype,
                    "constraint": constraint,
                    "issue": "invalid",
                    "reason": reason,
                }
            )

    return {
        "valid": len(missing_or_invalid) == 0,
        "answers": parsed_answers,
        "required_fields": req_ids,
        "missing_fields": missing_or_invalid,
    }


def get_active_policy_version(db: Session) -> str:
    row = db.query(SystemState).filter(SystemState.key == "active_policy_version").first()
    if row and row.value:
        return row.value
    active = db.query(PolicyVersion).filter(PolicyVersion.is_active == True).first()  # noqa: E712
    return active.version_id if active else "V1"


def get_active_field_defs(db: Session, version_id: str | None = None) -> list[dict[str, Any]]:
    ver = version_id or get_active_policy_version(db)
    rows = (
        db.query(FieldDefinition)
        .filter(FieldDefinition.version_id == ver)
        .order_by(FieldDefinition.sort_order.asc())
        .all()
    )
    return [
        {
            "field_id": r.field_id,
            "prompt": r.prompt,
            "field_type": r.field_type,
            "constraint": r.constraint or "",
        }
        for r in rows
    ]


def resolve_effective_policy(
    db: Session,
    *,
    category_id: str | None,
    taluka: str | None,
    version_id: str | None = None,
) -> dict[str, Any]:
    """Compute effective department, assignee, SLA, review flags, and schema for (category, taluka)."""
    ver = version_id or get_active_policy_version(db)
    cid = (category_id or "").strip()
    tal = (taluka or "").strip()

    cat = (
        db.query(CategoryMaster)
        .filter(
            CategoryMaster.category_id == cid,
            CategoryMaster.active_in_version.isnot(False),
        )
        .first()
        if cid
        else None
    )
    if cat is None:
        return {
            "version_id": ver,
            "category_id": cid or None,
            "department_id": "D020",
            "department_name": "District Grievance Coordination Cell",
            "assignee": "District Grievance Coordination Cell - Duty Officer (Demo)",
            "sla_days": 3,
            "sensitive": False,
            "identity_hiding": False,
            "auto_resolution_allowed": False,
            "review_required": True,
            "local_rule_applied": False,
            "required_fields": [],
            "evidence_mode": None,
            "escalation_hours": DEFAULT_ESCALATION_HOURS,
        }

    dept_id = cat.responsible_department_id
    dept_name = cat.responsible_department
    assignee = cat.default_assignee
    sla_days = cat.sla_days
    local_applied = False
    local_review = False

    if tal:
        local = (
            db.query(LocalRule)
            .filter(LocalRule.version_id == ver, LocalRule.category_id == cid)
            .all()
        )
        matched_local = next(
            (r for r in local if (r.taluka or "").strip().lower() == tal.lower()),
            None,
        )
        if matched_local is not None:
            local_applied = True
            dept_id = matched_local.department_id
            sla_days = matched_local.sla_days
            local_review = bool(matched_local.require_review)
            dept_row = db.query(Department).filter(Department.department_id == dept_id).first()
            if dept_row:
                dept_name = dept_row.department_name
                assignee = f"{dept_row.department_name} - Duty Officer (Demo)"

    master_protected = bool(cat.sensitive or cat.identity_hiding or (not cat.auto_resolution_allowed))
    review_required = bool(master_protected or local_review)
    req_fields = [f.strip() for f in (cat.required_fields or "").split("|") if f.strip()]

    return {
        "version_id": ver,
        "category_id": cid,
        "department_id": dept_id,
        "department_name": dept_name,
        "assignee": assignee,
        "sla_days": int(sla_days),
        "sensitive": bool(cat.sensitive),
        "identity_hiding": bool(cat.identity_hiding),
        "auto_resolution_allowed": bool(cat.auto_resolution_allowed) and not local_review,
        "review_required": review_required,
        "local_rule_applied": local_applied,
        "local_require_review": local_review,
        "required_fields": req_fields,
        "evidence_mode": cat.evidence_mode,
        "escalation_hours": cat.escalation_hours or DEFAULT_ESCALATION_HOURS,
    }


def _to_utc_dt(dt: datetime | None) -> datetime:
    if dt is None:
        return datetime.now(timezone.utc)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def re_evaluate_open_grievances(db: Session, *, version_id: str) -> dict[str, Any]:
    """Re-evaluate all open tickets under the newly activated policy version without losing history."""
    from app.agents.predictive import evaluate_sla_risk

    now_eff = get_effective_now(db)
    field_defs = get_active_field_defs(db, version_id)
    field_map = {f["field_id"]: f for f in field_defs}

    open_tickets = (
        db.query(Grievance)
        .filter(~Grievance.status.in_(list(CLOSED_STATUSES)))
        .order_by(Grievance.created_at.asc())
        .all()
    )

    updated_tickets: list[dict[str, Any]] = []
    for ticket in open_tickets:
        eff = resolve_effective_policy(
            db,
            category_id=ticket.category_id,
            taluka=ticket.taluka,
            version_id=version_id,
        )
        prev_dept = ticket.department_id
        prev_deadline = ticket.sla_deadline

        orig_created = _to_utc_dt(ticket.created_at)
        new_deadline_dt = orig_created + timedelta(days=int(eff["sla_days"]))
        new_deadline_iso = new_deadline_dt.isoformat()
        is_overdue = now_eff >= new_deadline_dt

        val_res = validate_answers_against_fields(
            ticket.answers_json,
            "|".join(eff["required_fields"]),
            field_map,
        )

        ticket.policy_version = version_id
        ticket.department_id = eff["department_id"]
        if ticket.escalation_level in (None, 1):
            ticket.assignee = eff["assignee"]
            ticket.escalation_owner = eff["assignee"]
            ticket.level_deadline_at = new_deadline_iso
        ticket.sla_days_override = None
        ticket.sla_deadline = new_deadline_iso
        ticket.evidence_mode = eff["evidence_mode"]
        ticket.escalation_hours = eff["escalation_hours"]
        ticket.review_required = bool(ticket.review_required or eff["review_required"])
        ticket.missing_fields_json = json.dumps(val_res["missing_fields"], ensure_ascii=False)
        sla_info = evaluate_sla_risk(
            db=db,
            category_id=ticket.category_id,
            taluka=ticket.taluka,
            sla_days=int(eff["sla_days"]),
            created_at=orig_created,
            is_resolved=False,
        )
        ticket.predicted_breach_risk = sla_info["predicted_breach_risk"]
        if is_overdue:
            ticket.escalation_alert_sent = True

        if eff["review_required"] and ticket.status in {"Submitted", "In Progress"}:
            ticket.status = "Human Review Required"

        audit_action = f"POLICY_REEVALUATED_{version_id}"
        already_logged = (
            db.query(AuditLog)
            .filter(AuditLog.ticket_id == ticket.ticket_id, AuditLog.action_type == audit_action)
            .first()
        )
        if not already_logged:
            reason_bits = [
                f"Policy {version_id} activated.",
                f"Dept: {prev_dept} -> {eff['department_id']} ({eff['department_name']})",
                f"Due date from original {orig_created.date().isoformat()} (+{eff['sla_days']}d): {new_deadline_dt.date().isoformat()}",
                f"Overdue={is_overdue}",
                f"Missing/invalid fields={[m['field_id'] for m in val_res['missing_fields']]}",
            ]
            db.add(
                AuditLog(
                    ticket_id=ticket.ticket_id,
                    actor="AI_SYSTEM",
                    model=f"policy-{version_id}",
                    confidence=1.0,
                    timestamp=now_eff,
                    reasoning=" | ".join(reason_bits),
                    action_type=audit_action,
                )
            )

        updated_tickets.append(
            {
                "ticket_id": ticket.ticket_id,
                "department_id": ticket.department_id,
                "sla_deadline": ticket.sla_deadline,
                "overdue": is_overdue,
                "missing_fields": [m["field_id"] for m in val_res["missing_fields"]],
                "review_required": ticket.review_required,
            }
        )

    return {"re_evaluated_count": len(updated_tickets), "tickets": updated_tickets}


def activate_policy_bundle(
    db: Session,
    *,
    version_id: str,
    department_csv: str,
    category_csv: str,
    fields_csv: str,
    local_rules_csv: str,
    source_label: str | None = None,
) -> dict[str, Any]:
    """Validate and atomically activate a policy version snapshot, keeping previous active on error."""
    now_eff = get_effective_now(db)
    src = source_label or version_id

    try:
        validated = validate_policy_bundle(
            version_id=version_id,
            department_csv=department_csv,
            category_csv=category_csv,
            fields_csv=fields_csv,
            local_rules_csv=local_rules_csv,
        )
    except PolicyValidationError as err:
        db.add(
            PolicyVersionLog(
                version_id=(version_id or "UNKNOWN").strip(),
                source_label=src,
                action="REJECTED",
                status="FAILED",
                error_row=err.row_num,
                error_cause=str(err),
                details_json=json.dumps(err.to_dict(), ensure_ascii=False),
                timestamp=now_eff,
            )
        )
        db.commit()
        return {
            "ok": False,
            "activated": False,
            "active_version": get_active_policy_version(db),
            "error": err.to_dict(),
        }

    existing_ver = (
        db.query(PolicyVersion).filter(PolicyVersion.version_id == validated["version_id"]).first()
    )
    prev_hash = None
    if existing_ver and existing_ver.summary_json:
        try:
            prev_hash = json.loads(existing_ver.summary_json).get("snapshot_hash")
        except Exception:
            prev_hash = None

    if existing_ver and existing_ver.is_active and prev_hash == validated["snapshot_hash"]:
        db.add(
            PolicyVersionLog(
                version_id=validated["version_id"],
                source_label=src,
                action="NOOP_IDEMPOTENT",
                status="SUCCESS",
                details_json=json.dumps(
                    {"message": "Policy version already active; zero duplicate work orders created."}
                ),
                timestamp=now_eff,
            )
        )
        db.commit()
        return {
            "ok": True,
            "activated": False,
            "idempotent": True,
            "active_version": validated["version_id"],
            "work_orders_created": 0,
            "re_evaluated_count": 0,
            "message": f"Policy {validated['version_id']} is already active (idempotent re-import: 0 duplicate work orders).",
        }

    # Deactivate old version markers & clear stale version rules
    db.query(PolicyVersion).update({PolicyVersion.is_active: False})
    db.query(Department).update({Department.active_in_version: False})
    db.query(CategoryMaster).update({CategoryMaster.active_in_version: False})

    # Upsert Departments
    for d in validated["departments"]:
        row = db.query(Department).filter(Department.department_id == d["department_id"]).first()
        if row is None:
            row = Department(**d, active_in_version=True)
            db.add(row)
        else:
            for k, v in d.items():
                setattr(row, k, v)
            row.active_in_version = True
    db.flush()

    # Upsert Categories
    for c in validated["categories"]:
        row = db.query(CategoryMaster).filter(CategoryMaster.category_id == c["category_id"]).first()
        if row is None:
            row = CategoryMaster(**c, active_in_version=True)
            db.add(row)
        else:
            for k, v in c.items():
                setattr(row, k, v)
            row.active_in_version = True
    db.flush()

    # Replace FieldDefinitions & LocalRules for this version_id
    db.query(FieldDefinition).filter(FieldDefinition.version_id == validated["version_id"]).delete()
    for f in validated["fields"]:
        db.add(FieldDefinition(version_id=validated["version_id"], **f))

    db.query(LocalRule).filter(LocalRule.version_id == validated["version_id"]).delete()
    for lr in validated["local_rules"]:
        db.add(LocalRule(version_id=validated["version_id"], **lr))

    summary_payload = {
        "snapshot_hash": validated["snapshot_hash"],
        "departments": len(validated["departments"]),
        "categories": len(validated["categories"]),
        "fields": len(validated["fields"]),
        "local_rules": len(validated["local_rules"]),
    }

    if existing_ver is None:
        existing_ver = PolicyVersion(
            version_id=validated["version_id"],
            is_active=True,
            activated_at=now_eff,
            source_label=src,
            department_count=len(validated["departments"]),
            category_count=len(validated["categories"]),
            field_count=len(validated["fields"]),
            local_rule_count=len(validated["local_rules"]),
            summary_json=json.dumps(summary_payload),
        )
        db.add(existing_ver)
    else:
        existing_ver.is_active = True
        existing_ver.activated_at = now_eff
        existing_ver.source_label = src
        existing_ver.department_count = len(validated["departments"])
        existing_ver.category_count = len(validated["categories"])
        existing_ver.field_count = len(validated["fields"])
        existing_ver.local_rule_count = len(validated["local_rules"])
        existing_ver.summary_json = json.dumps(summary_payload)

    state_row = db.query(SystemState).filter(SystemState.key == "active_policy_version").first()
    if state_row is None:
        db.add(SystemState(key="active_policy_version", value=validated["version_id"], updated_at=now_eff))
    else:
        state_row.value = validated["version_id"]
        state_row.updated_at = now_eff

    db.flush()
    re_eval = re_evaluate_open_grievances(db, version_id=validated["version_id"])

    db.add(
        PolicyVersionLog(
            version_id=validated["version_id"],
            source_label=src,
            action="ACTIVATED",
            status="SUCCESS",
            details_json=json.dumps({**summary_payload, "re_evaluated_count": re_eval["re_evaluated_count"]}),
            timestamp=now_eff,
        )
    )
    db.commit()

    return {
        "ok": True,
        "activated": True,
        "idempotent": False,
        "active_version": validated["version_id"],
        "work_orders_created": 0,
        "summary": summary_payload,
        **re_eval,
    }


def activate_preset_pack(db: Session, *, pack_name: str, invalid_override_file: str | None = None) -> dict[str, Any]:
    """Activate one of the bundled read-only packs (V1-V4) or test an invalid_V3 overlay."""
    clean_pack = (pack_name or "").strip()
    if clean_pack.startswith("invalid_V3/"):
        invalid_override_file = clean_pack.split("/", 1)[1]
        clean_pack = "V3"

    pack_dir = POLICY_PACKS_DIR / clean_pack
    if not pack_dir.is_dir():
        raise FileNotFoundError(f"Policy pack '{clean_pack}' not found in {POLICY_PACKS_DIR}.")

    dept_csv = (pack_dir / "department_directory.csv").read_text(encoding="utf-8-sig")
    cat_csv = (pack_dir / "grievance_category_master.csv").read_text(encoding="utf-8-sig")
    fields_csv = (pack_dir / "fields.csv").read_text(encoding="utf-8-sig")
    rules_csv = (pack_dir / "local_rules.csv").read_text(encoding="utf-8-sig")
    src_label = clean_pack

    if invalid_override_file:
        bad_path = POLICY_PACKS_DIR / "invalid_V3" / invalid_override_file
        if not bad_path.is_file():
            raise FileNotFoundError(f"Invalid override file '{invalid_override_file}' not found.")
        cat_csv = bad_path.read_text(encoding="utf-8-sig")
        src_label = f"{clean_pack} (invalid test: {invalid_override_file})"

    return activate_policy_bundle(
        db,
        version_id=clean_pack if not invalid_override_file else f"{clean_pack}-INVALID",
        department_csv=dept_csv,
        category_csv=cat_csv,
        fields_csv=fields_csv,
        local_rules_csv=rules_csv,
        source_label=src_label,
    )


def ensure_initial_policy_version(db: Session) -> None:
    """Register V1 policy baseline once if no PolicyVersion rows exist yet."""
    if db.query(PolicyVersion).count() > 0:
        return
    if not (POLICY_PACKS_DIR / "V1" / "grievance_category_master.csv").is_file():
        return
    activate_preset_pack(db, pack_name="V1")


def evaluate_policy_cases(
    db: Session,
    *,
    version_pack: str | None = None,
    limit: int = 20,
    demo_date: str = "2026-12-29",
) -> dict[str, Any]:
    """Deterministically evaluate sample rows from supplied Desktop policy_cases.csv against active DB rules."""
    ver = get_active_policy_version(db)
    target_ver = (version_pack or ver).strip()
    desktop_cases = Path(r"C:\Users\saraswati\Desktop\HackFusion_Policy_Updates") / target_ver / "policy_cases.csv"
    if not desktop_cases.is_file():
        return {"ok": False, "detail": f"policy_cases.csv not found for {target_ver}", "results": []}

    field_defs = get_active_field_defs(db, ver)
    field_map = {f["field_id"]: f for f in field_defs}
    demo_dt = datetime.fromisoformat(demo_date + "T23:59:59+00:00")

    results: list[dict[str, Any]] = []
    with desktop_cases.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            if len(results) >= max(1, min(limit, 500)):
                break
            eff = resolve_effective_policy(
                db,
                category_id=row.get("category_id"),
                taluka=row.get("taluka"),
                version_id=ver,
            )
            sub_str = (row.get("submitted_on") or demo_date).strip()
            sub_dt = datetime.fromisoformat(sub_str + "T09:00:00+00:00")
            due_dt = sub_dt + timedelta(days=int(eff["sla_days"]))
            val_res = validate_answers_against_fields(
                row.get("answers_json"),
                "|".join(eff["required_fields"]),
                field_map,
            )
            results.append(
                {
                    "test_id": row.get("test_id"),
                    "state": row.get("state"),
                    "submitted_on": sub_str,
                    "category_id": row.get("category_id"),
                    "taluka": row.get("taluka"),
                    "effective_department_id": eff["department_id"],
                    "effective_department_name": eff["department_name"],
                    "effective_sla_days": eff["sla_days"],
                    "due_date": due_dt.date().isoformat(),
                    "overdue_on_demo_date": demo_dt.date() > due_dt.date(),
                    "review_required": eff["review_required"],
                    "identity_protected": eff["identity_hiding"],
                    "missing_or_invalid_fields": [m["field_id"] for m in val_res["missing_fields"]],
                    "evidence_mode": eff["evidence_mode"],
                    "escalation_hours": eff["escalation_hours"],
                }
            )

    return {"ok": True, "active_version": ver, "evaluated_pack": target_ver, "count": len(results), "results": results}
