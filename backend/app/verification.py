"""Field Repair Verification & Anti-Spoofing Forensics (Extension 04)."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import os
from datetime import datetime
from typing import Any

from google.genai import types
from PIL import ExifTags, Image, ImageStat, UnidentifiedImageError
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.agents.intake import (
    _inspect_image_metadata,
    analyze_pixel_forensics,
    get_gemini_api_keys,
    run_gemini_structured,
)
from app.clock import get_effective_now
from app.database import Grievance, PhotoFingerprint

CROP_DHASH_THRESHOLD = 8
FULL_DHASH_THRESHOLD = 8


def _compute_dhash(im: Image.Image, hash_size: int = 8) -> str:
    """Compute a 64-bit difference hash (dHash) robust to resizing & recompression."""
    gray = im.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.LANCZOS)
    pixels = list(gray.getdata())
    bits: list[str] = []
    stride = hash_size + 1
    for row in range(hash_size):
        offset = row * stride
        for col in range(hash_size):
            bits.append("1" if pixels[offset + col] > pixels[offset + col + 1] else "0")
    return f"{int(''.join(bits), 2):016x}"


def _compute_crop_dhashes(im: Image.Image) -> list[str]:
    """Compute perceptual hashes across center and quadrant sub-crops to catch cropped copies."""
    w, h = im.size
    if w < 64 or h < 64:
        return []
    boxes = [
        (int(w * 0.15), int(h * 0.15), int(w * 0.85), int(h * 0.85)),  # center 70%
        (0, 0, int(w * 0.68), int(h * 0.68)),  # top-left
        (int(w * 0.32), 0, w, int(h * 0.68)),  # top-right
        (0, int(h * 0.32), int(w * 0.68), h),  # bottom-left
        (int(w * 0.32), int(h * 0.32), w, h),  # bottom-right
    ]
    hashes: list[str] = []
    for box in boxes:
        try:
            cropped = im.crop(box)
            hashes.append(_compute_dhash(cropped))
        except Exception:
            continue
    return hashes


def _hamming_hex(h1: str, h2: str) -> int:
    try:
        return (int(h1, 16) ^ int(h2, 16)).bit_count()
    except Exception:
        return 64


def _dms_to_deg(dms: Any, ref: str | None) -> float | None:
    try:
        vals = [float(x) for x in dms]
        if len(vals) != 3:
            return None
        deg = vals[0] + vals[1] / 60.0 + vals[2] / 3600.0
        if str(ref or "").strip().upper() in {"S", "W"}:
            deg = -deg
        return round(deg, 6)
    except Exception:
        return None


def _extract_exif_time_gps(im: Image.Image) -> dict[str, Any]:
    """Extract DateTimeOriginal/DateTime and decimal GPS coordinates when present in EXIF."""
    exif_dt: str | None = None
    gps_lat: float | None = None
    gps_lon: float | None = None
    camera_model: str | None = None

    try:
        raw_exif = im.getexif()
        tag_map: dict[str, Any] = {}
        for tid, val in raw_exif.items():
            tname = str(ExifTags.TAGS.get(tid, tid))
            tag_map[tname] = val

        make = str(tag_map.get("Make") or "").strip()
        model = str(tag_map.get("Model") or "").strip()
        camera_model = f"{make} {model}".strip() or None

        for key in ("DateTimeOriginal", "DateTimeDigitized", "DateTime"):
            if tag_map.get(key):
                exif_dt = str(tag_map[key]).strip()
                break

        # Sub-IFD Exif (0x8769) & GPS IFD (0x8825)
        try:
            exif_ifd = raw_exif.get_ifd(0x8769)
            if exif_ifd and not exif_dt:
                for k, v in exif_ifd.items():
                    if ExifTags.TAGS.get(k) in ("DateTimeOriginal", "DateTimeDigitized") and v:
                        exif_dt = str(v).strip()
                        break
        except Exception:
            pass

        try:
            gps_ifd = raw_exif.get_ifd(0x8825)
            if gps_ifd:
                gps_named = {ExifTags.GPSTAGS.get(k, str(k)): v for k, v in gps_ifd.items()}
                gps_lat = _dms_to_deg(gps_named.get("GPSLatitude"), gps_named.get("GPSLatitudeRef"))
                gps_lon = _dms_to_deg(gps_named.get("GPSLongitude"), gps_named.get("GPSLongitudeRef"))
        except Exception:
            pass
    except Exception:
        pass

    return {
        "exif_datetime": exif_dt,
        "gps_lat": gps_lat,
        "gps_lon": gps_lon,
        "camera_model": camera_model,
    }


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _decode_image_bytes(raw_b64: str) -> bytes:
    payload = str(raw_b64 or "").strip()
    if "," in payload and payload.lower().startswith("data:"):
        payload = payload.split(",", 1)[1]
    return base64.b64decode(payload, validate=True)


def analyze_photo_signals(img_bytes: bytes) -> dict[str, Any]:
    """Compute crypto/perceptual hashes, crops, blurriness, and EXIF time/GPS signals."""
    sha = hashlib.sha256(img_bytes).hexdigest()
    with Image.open(io.BytesIO(img_bytes)) as im:
        width, height = im.size
        img_format = (im.format or "JPEG").upper()
        rgb = im.convert("RGB")
        stddev = ImageStat.Stat(rgb).stddev
        dhash = _compute_dhash(im)
        crop_hashes = _compute_crop_dhashes(im)
        meta_info = _inspect_image_metadata(im, img_bytes)
        pixel_forensics = analyze_pixel_forensics(im, meta_info)
        exif_info = _extract_exif_time_gps(im)

    return {
        "sha256": sha,
        "dhash": dhash,
        "crop_hashes": crop_hashes,
        "width": width,
        "height": height,
        "format": img_format,
        "stddev_max": max(stddev) if stddev else 0.0,
        "meta_info": meta_info,
        "pixel_forensics": pixel_forensics,
        **exif_info,
    }


def register_photo_fingerprint(
    db: Session,
    *,
    ticket_id: str | None,
    role: str,
    image_base64: str | None,
) -> PhotoFingerprint | None:
    """Persist forensic hashes and EXIF metadata for future duplicate/anti-spoofing checks."""
    if not image_base64 or not str(image_base64).strip():
        return None
    try:
        img_bytes = _decode_image_bytes(image_base64)
        sig = analyze_photo_signals(img_bytes)
    except Exception:
        return None

    row = PhotoFingerprint(
        ticket_id=ticket_id,
        role=role,
        sha256=sig["sha256"],
        dhash=sig["dhash"],
        crop_hashes_json=json.dumps(sig["crop_hashes"]),
        exif_datetime=sig["exif_datetime"],
        gps_lat=sig["gps_lat"],
        gps_lon=sig["gps_lon"],
        camera_model=sig["camera_model"],
        created_at=get_effective_now(db),
    )
    db.add(row)
    db.flush()
    return row


class RepairComparisonSchema(BaseModel):
    repair_plausible: bool = Field(
        description="True only if the after photo clearly shows a genuine, plausible fix of the original issue."
    )
    same_scene_and_location: bool = Field(
        description="True if landmarks/geometry appear consistent with the complaint location or before photo."
    )
    what_changed: str = Field(
        description="Concise description of what visibly changed between the complaint/before scene and after photo."
    )
    matched_points: list[str] = Field(default_factory=list)
    suspicious_points: list[str] = Field(default_factory=list)
    uncertain_points: list[str] = Field(default_factory=list)


def verify_repair_evidence(
    db: Session,
    *,
    ticket: Grievance,
    after_image_base64: str | None,
    after_mime_type: str | None = None,
    before_image_base64: str | None = None,
    before_mime_type: str | None = None,
    officer_note: str = "",
) -> dict[str, Any]:
    """
    Compare complaint context, before photo, after photo, EXIF timestamps/GPS, and
    historical PhotoFingerprints for reuse or cropping. Never lets AI alone prove repair.
    """
    evidence_mode = (ticket.evidence_mode or "").strip() or "officer_note"
    matched: list[str] = []
    suspicious: list[str] = []
    uncertain: list[str] = []

    if before_image_base64:
        # Ensure before image is also fingerprinted if supplied during pairwise demo
        existing_before = (
            db.query(PhotoFingerprint)
            .filter(PhotoFingerprint.ticket_id == ticket.ticket_id, PhotoFingerprint.role.in_(["intake", "before"]))
            .first()
        )
        if existing_before is None:
            register_photo_fingerprint(db, ticket_id=ticket.ticket_id, role="before", image_base64=before_image_base64)

    if not after_image_base64 or not str(after_image_base64).strip():
        if evidence_mode == "before_after":
            uncertain.append(
                "Policy evidence_mode='before_after' requires an after-repair photograph; officer note alone cannot verify completion."
            )
            return {
                "evidence_mode": evidence_mode,
                "plausible_repair": False,
                "requires_human_review": True,
                "ai_alone_cannot_prove_repair": True,
                "what_changed": "No after-repair photograph uploaded yet.",
                "matched": matched,
                "suspicious": suspicious,
                "uncertain": uncertain,
                "decision": "HUMAN_REVIEW_REQUIRED",
                "model_used": "before-after-policy-check",
                "confidence": 1.0,
            }
        matched.append(f"Officer field note provided under policy mode '{evidence_mode}'.")
        uncertain.append("No after photo supplied; human oversight relies on officer work note.")
        return {
            "evidence_mode": evidence_mode,
            "plausible_repair": True,
            "requires_human_review": False,
            "ai_alone_cannot_prove_repair": True,
            "what_changed": officer_note.strip() or "Officer recorded completion note.",
            "matched": matched,
            "suspicious": suspicious,
            "uncertain": uncertain,
            "decision": "OFFICER_NOTE_RECORDED",
            "model_used": "officer-note-policy",
            "confidence": 0.78,
        }

    try:
        after_bytes = _decode_image_bytes(after_image_base64)
        after_sig = analyze_photo_signals(after_bytes)
    except (UnidentifiedImageError, Exception) as exc:
        suspicious.append(f"Uploaded repair file could not be decoded as a valid photo ({exc}).")
        return {
            "evidence_mode": evidence_mode,
            "plausible_repair": False,
            "requires_human_review": True,
            "ai_alone_cannot_prove_repair": True,
            "what_changed": "Invalid image uploaded.",
            "matched": matched,
            "suspicious": suspicious,
            "uncertain": uncertain,
            "decision": "HUMAN_REVIEW_REQUIRED",
            "model_used": "anti-spoof-forensics",
            "confidence": 1.0,
        }

    if after_sig["width"] < 64 or after_sig["height"] < 64 or after_sig["stddev_max"] < 4.5:
        suspicious.append(
            f"After-repair photo failed structural clarity check ({after_sig['width']}x{after_sig['height']}, variance={after_sig['stddev_max']:.1f})."
        )
    else:
        matched.append(f"Valid {after_sig['format']} repair photo ({after_sig['width']}x{after_sig['height']}).")

    if after_sig["meta_info"].get("ai_marker"):
        suspicious.append(f"Metadata carries AI-generation tag ({after_sig['meta_info']['ai_marker']}).")
    if after_sig["meta_info"].get("stock_marker"):
        suspicious.append(f"Metadata carries stock agency tag ({after_sig['meta_info']['stock_marker']}).")
    pf = after_sig.get("pixel_forensics") or {}
    if pf.get("ai_grid_match") and pf.get("smooth_tile_ratio", 0) >= 0.45:
        suspicious.append(
            f"Matches AI generator grid ({after_sig['width']}x{after_sig['height']}) with no camera EXIF and smooth synthetic gradients."
        )
    elif after_sig["meta_info"].get("has_camera_optics"):
        matched.append(f"Camera hardware EXIF optics present ({after_sig['meta_info'].get('camera')}).")

    # Check exact SHA-256 reuse & perceptual/crop reuse against prior PhotoFingerprints
    prior_fps = db.query(PhotoFingerprint).all()
    reuse_hit = False
    for fp in prior_fps:
        if fp.sha256 == after_sig["sha256"]:
            reuse_hit = True
            origin = "the citizen's original before photo" if (fp.ticket_id == ticket.ticket_id and fp.role in {"intake", "before"}) else f"ticket {fp.ticket_id} ({fp.role})"
            suspicious.append(f"Exact photograph reuse detected: identical SHA-256 matches {origin}.")
            break

        dist_full = _hamming_hex(after_sig["dhash"], fp.dhash)
        try:
            fp_crops = json.loads(fp.crop_hashes_json or "[]")
        except Exception:
            fp_crops = []

        # Compare after_dhash against fp's sub-crops AND after's sub-crops against fp's dhash (catches cropping either side!)
        min_crop_dist = min(
            ([_hamming_hex(after_sig["dhash"], ch) for ch in fp_crops] or [64])
            + ([_hamming_hex(ach, fp.dhash) for ach in after_sig["crop_hashes"]] or [64])
        )
        if dist_full <= FULL_DHASH_THRESHOLD:
            reuse_hit = True
            origin = "original before photo" if fp.ticket_id == ticket.ticket_id else f"ticket {fp.ticket_id} ({fp.role})"
            suspicious.append(
                f"Reused or recompressed photograph detected (perceptual distance={dist_full} vs {origin})."
            )
            break
        if min_crop_dist <= CROP_DHASH_THRESHOLD:
            reuse_hit = True
            origin = "original before photo" if fp.ticket_id == ticket.ticket_id else f"ticket {fp.ticket_id} ({fp.role})"
            suspicious.append(
                f"Possible cropped copy of earlier photo detected (sub-crop perceptual distance={min_crop_dist} vs {origin})."
            )
            break

    if not reuse_hit and prior_fps:
        matched.append("Cryptographic and perceptual crop check found no reuse across prior complaint/repair photos.")

    # Compare GPS & EXIF timestamp against original before photo
    before_fp = (
        db.query(PhotoFingerprint)
        .filter(PhotoFingerprint.ticket_id == ticket.ticket_id, PhotoFingerprint.role.in_(["intake", "before"]))
        .order_by(PhotoFingerprint.id.desc())
        .first()
    )

    if after_sig["exif_datetime"]:
        matched.append(f"After-photo EXIF timestamp present: {after_sig['exif_datetime']}.")
        if before_fp and before_fp.exif_datetime:
            if after_sig["exif_datetime"] < before_fp.exif_datetime:
                suspicious.append(
                    f"After-photo EXIF timestamp ({after_sig['exif_datetime']}) is earlier than before-photo timestamp ({before_fp.exif_datetime})."
                )
            else:
                matched.append("After-photo timestamp is chronologically after the before photo.")
    else:
        uncertain.append(
            "After-photo EXIF timestamp is missing (could be stripped by messaging compression; requires human check rather than proving tampering)."
        )

    if after_sig["gps_lat"] is not None and after_sig["gps_lon"] is not None:
        if before_fp and before_fp.gps_lat is not None and before_fp.gps_lon is not None:
            km = _haversine_km(before_fp.gps_lat, before_fp.gps_lon, after_sig["gps_lat"], after_sig["gps_lon"])
            if km > 0.5:
                suspicious.append(
                    f"Different location detected: after-photo EXIF GPS is {km:.2f} km away from original complaint GPS."
                )
            else:
                matched.append(f"After-photo GPS matches original complaint site (within {km * 1000:.0f}m).")
        else:
            uncertain.append("Original complaint lacked EXIF GPS, so spatial coordinate distance could not be verified.")
    else:
        uncertain.append("After-photo lacks EXIF GPS metadata; location match cannot be confirmed from metadata alone.")

    if evidence_mode == "before_after" and not before_fp and not before_image_base64:
        uncertain.append("Original citizen submission had no before photograph for visual before/after pairing.")

    # Gemini Vision Pairwise Comparison (optional when key present)
    what_changed = officer_note.strip() or "Visual repair assessment completed."
    ai_plausible = True
    vision_model = "anti-spoof-forensics"
    if get_gemini_api_keys(purpose="vision"):
        try:
            prompt = (
                "You are a Forensic Civic Repair Reviewer comparing an original complaint with an officer's after-repair photo.\n"
                f"Ticket ID: {ticket.ticket_id} | Category: {ticket.category_id} | Taluka: {ticket.taluka} | Location: {ticket.location}\n"
                f"Original Complaint: {ticket.description or ticket.raw_input}\n"
                f"Officer Claim Note: {officer_note or '(none)'}\n"
                f"Pixel/Metadata Telemetry: camera={after_sig['meta_info'].get('camera')}, hf_noise={pf.get('hf_noise_median')}, smooth_ratio={pf.get('smooth_tile_ratio')}, ela_mean={pf.get('ela_mean')}, ai_grid={pf.get('ai_grid_match')}\n"
                f"Automated Forensic Findings So Far: matched={matched}; suspicious={suspicious}; uncertain={uncertain}\n\n"
                "Rules:\n"
                "- Compare visual evidence objectively without assuming guilt when timestamps/EXIF are missing.\n"
                "- Check if a photo looks cropped, unrelated to the complaint, AI-generated, stock-watermarked, or taken at a completely different site.\n"
                "- List concrete points in matched_points, suspicious_points, and uncertain_points, plus a concise what_changed summary."
            )
            contents: list[Any] = [prompt]
            if before_image_base64:
                contents.append(types.Part.from_bytes(data=_decode_image_bytes(before_image_base64), mime_type=before_mime_type or "image/jpeg"))
            contents.append(types.Part.from_bytes(data=after_bytes, mime_type=after_mime_type or "image/jpeg"))

            parsed, candidate_model = run_gemini_structured(
                contents=contents,
                schema_cls=RepairComparisonSchema,
                purpose="vision",
                temperature=0.05,
            )
            if parsed is not None:
                if candidate_model:
                    vision_model = f"{candidate_model}+anti-spoof-forensics"
                what_changed = parsed.what_changed or what_changed
                ai_plausible = bool(parsed.repair_plausible and parsed.same_scene_and_location)
                matched.extend([x for x in parsed.matched_points if x not in matched])
                suspicious.extend([x for x in parsed.suspicious_points if x not in suspicious])
                uncertain.extend([x for x in parsed.uncertain_points if x not in uncertain])
        except Exception:
            uncertain.append("Gemini Vision repair comparison unavailable offline; metadata & perceptual forensics applied.")
    else:
        uncertain.append("Vision comparison ran in offline forensic mode (hash + crop + EXIF checks only).")

    # Store fingerprint for this after photo so any future reuse is caught
    register_photo_fingerprint(db, ticket_id=ticket.ticket_id, role="after", image_base64=after_image_base64)

    needs_human_review = bool(suspicious) or (not ai_plausible) or (evidence_mode == "before_after" and bool(uncertain))
    if suspicious or not ai_plausible:
        ver_confidence = 0.94
    elif uncertain:
        ver_confidence = 0.68
    elif "+" in vision_model:
        ver_confidence = 0.92
    else:
        ver_confidence = 0.85

    return {
        "evidence_mode": evidence_mode,
        "plausible_repair": bool(ai_plausible and not suspicious),
        "requires_human_review": needs_human_review,
        "ai_alone_cannot_prove_repair": True,
        "what_changed": what_changed,
        "matched": matched,
        "suspicious": suspicious,
        "uncertain": uncertain,
        "decision": "HUMAN_REVIEW_REQUIRED" if needs_human_review else "PLAUSIBLE_FOR_OFFICER_SIGNOFF",
        "model_used": vision_model,
        "confidence": ver_confidence,
    }
