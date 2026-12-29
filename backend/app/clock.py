"""Simulated & real UTC clock utilities for SLA evaluation and escalation testing."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.database import SystemState

_CLOCK_KEY = "simulated_clock_config"


def _real_utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso_utc(raw: str) -> datetime:
    text = raw.strip()
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        dt = datetime.fromisoformat(text + "T09:00:00+00:00")
    else:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def get_clock_config(db: Session) -> dict[str, Any]:
    row = db.query(SystemState).filter(SystemState.key == _CLOCK_KEY).first()
    if not row or not row.value:
        return {"mode": "real", "offset_hours": 0.0, "fixed_iso": None}
    try:
        data = json.loads(row.value)
        if isinstance(data, dict):
            return {
                "mode": str(data.get("mode") or "real"),
                "offset_hours": float(data.get("offset_hours") or 0.0),
                "fixed_iso": data.get("fixed_iso"),
            }
    except Exception:
        pass
    return {"mode": "real", "offset_hours": 0.0, "fixed_iso": None}


def get_effective_now(db: Session | None = None) -> datetime:
    """Return current UTC datetime respecting simulated offset or fixed timestamp if active."""
    if db is None:
        return _real_utcnow()
    cfg = get_clock_config(db)
    mode = cfg.get("mode")
    if mode == "fixed" and cfg.get("fixed_iso"):
        try:
            return _parse_iso_utc(str(cfg["fixed_iso"]))
        except Exception:
            return _real_utcnow()
    if mode == "offset":
        return _real_utcnow() + timedelta(hours=float(cfg.get("offset_hours") or 0.0))
    return _real_utcnow()


def get_clock_status(db: Session) -> dict[str, Any]:
    cfg = get_clock_config(db)
    eff = get_effective_now(db)
    return {
        **cfg,
        "effective_now": eff.isoformat(),
        "effective_date": eff.date().isoformat(),
        "is_simulated": cfg.get("mode") != "real",
    }


def _save_clock_config(db: Session, cfg: dict[str, Any]) -> dict[str, Any]:
    row = db.query(SystemState).filter(SystemState.key == _CLOCK_KEY).first()
    payload = json.dumps(cfg)
    if row is None:
        row = SystemState(key=_CLOCK_KEY, value=payload, updated_at=_real_utcnow())
        db.add(row)
    else:
        row.value = payload
        row.updated_at = _real_utcnow()
    db.commit()
    return get_clock_status(db)


def advance_clock(db: Session, *, hours: float) -> dict[str, Any]:
    """Advance the simulated clock forward by the given number of hours."""
    current = get_effective_now(db)
    target = current + timedelta(hours=float(hours))
    return _save_clock_config(
        db,
        {
            "mode": "fixed",
            "offset_hours": 0.0,
            "fixed_iso": target.isoformat(),
        },
    )


def set_clock(db: Session, iso_or_date: str) -> dict[str, Any]:
    """Pin the simulated clock to a specific date/timestamp (e.g. '2026-12-29')."""
    target = _parse_iso_utc(iso_or_date)
    return _save_clock_config(
        db,
        {
            "mode": "fixed",
            "offset_hours": 0.0,
            "fixed_iso": target.isoformat(),
        },
    )


def reset_clock(db: Session) -> dict[str, Any]:
    """Restore clock back to real-time UTC."""
    return _save_clock_config(db, {"mode": "real", "offset_hours": 0.0, "fixed_iso": None})
