"""QuickDesk FastAPI backend.

The service runs with MongoDB when MONGO_URI is configured and otherwise uses
an explicit demo mode. Secrets are read from environment variables only; none
are bundled into the source or browser application.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
from base64 import urlsafe_b64decode, urlsafe_b64encode
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Literal, Optional
from uuid import uuid4

import jwt
import requests
from bson import ObjectId
from bson.errors import InvalidId
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field
from pymongo import MongoClient, ReturnDocument
from pymongo.errors import ConfigurationError, DuplicateKeyError, ServerSelectionTimeoutError


load_dotenv(Path(__file__).with_name(".env"))

APP_ENV = os.getenv("APP_ENV", "development").lower()
DB_NAME = os.getenv("DB_NAME", "quickdesk")
MONGO_URI = os.getenv("MONGO_URI")
if MONGO_URI and "USERNAME:PASSWORD@HOST" in MONGO_URI:
    MONGO_URI = None
GROQ_API_KEY = os.getenv("GROQ_API_KEY")
if GROQ_API_KEY and GROQ_API_KEY.startswith("replace-with"):
    GROQ_API_KEY = None
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY")
if OPENAI_API_KEY and OPENAI_API_KEY.startswith("replace-with"):
    OPENAI_API_KEY = None
OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-5-mini")
AI_PROVIDER = os.getenv("AI_PROVIDER", "auto").strip().lower()
if AI_PROVIDER not in {"auto", "groq", "openai"}:
    AI_PROVIDER = "auto"
AI_REQUIRE_LIVE = os.getenv("AI_REQUIRE_LIVE", "false").lower() == "true"
JWT_ALGORITHM = "HS256"
JWT_TTL_HOURS = int(os.getenv("JWT_TTL_HOURS", "8"))
configured_jwt_secret = os.getenv("JWT_SECRET")
if configured_jwt_secret and configured_jwt_secret.startswith("replace-with"):
    configured_jwt_secret = None
JWT_SECRET = configured_jwt_secret or secrets.token_urlsafe(48)
SEED_DEMO_DATA = os.getenv("SEED_DEMO_DATA", "false").lower() == "true"
SEED_RESOLUTION_CASES = os.getenv("SEED_RESOLUTION_CASES", "true").lower() == "true"
INBOUND_EMAIL_SECRET = os.getenv("INBOUND_EMAIL_SECRET")
if INBOUND_EMAIL_SECRET and INBOUND_EMAIL_SECRET.startswith("replace-with"):
    INBOUND_EMAIL_SECRET = None
SMTP_HOST = os.getenv("SMTP_HOST")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USERNAME = os.getenv("SMTP_USERNAME")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD")
SMTP_FROM = os.getenv("SMTP_FROM", SMTP_USERNAME or "")
SMTP_USE_TLS = os.getenv("SMTP_USE_TLS", "true").lower() == "true"

if not configured_jwt_secret:
    print("WARNING: JWT_SECRET is unset; using an ephemeral development key.")
if APP_ENV == "production" and not configured_jwt_secret:
    raise RuntimeError("JWT_SECRET must be configured in production")
if APP_ENV == "production" and SEED_DEMO_DATA:
    raise RuntimeError("SEED_DEMO_DATA must be false in production")
if APP_ENV == "production" and not MONGO_URI:
    raise RuntimeError("MONGO_URI must be configured in production")

allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000"
    ).split(",")
    if origin.strip()
]

app = FastAPI(
    title="QuickDesk API",
    version="1.1.0",
    description="Secure API for AI-assisted IT service management.",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-QuickDesk-Email-Secret"],
    expose_headers=["X-Request-ID"],
)


@app.middleware("http")
async def operational_response_headers(request: Request, call_next):
    """Attach trace and baseline browser-security headers to every API response."""
    request_id = request.headers.get("X-Request-ID", "").strip()[:128] or str(uuid4())
    response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    return response

db = None
if MONGO_URI:
    try:
        client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000)
        client.admin.command("ping")
        db = client[DB_NAME]
        print("Connected to MongoDB")
    except (ServerSelectionTimeoutError, ConfigurationError) as exc:
        print(f"MongoDB unavailable; demo mode enabled: {exc}")
else:
    print("MONGO_URI is unset; demo mode enabled")

security = HTTPBearer(auto_error=False)


class APIModel(BaseModel):
    """Strict input contract shared by every externally supplied payload."""

    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")


TicketStatus = Literal[
    "New",
    "Acknowledged",
    "Assigned",
    "In Progress",
    "Waiting for User",
    "Resolved",
    "Closed",
    "Reopened",
]


class UserLogin(APIModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=6, max_length=128)


class AttachmentInput(APIModel):
    name: str = Field(min_length=1, max_length=255)
    contentType: str = Field(default="application/octet-stream", min_length=3, max_length=120)
    size: int = Field(ge=1, le=5 * 1024 * 1024)
    dataBase64: str = Field(min_length=4, max_length=7_100_000)


class TicketCreate(APIModel):
    title: str = Field(min_length=4, max_length=160)
    description: str = Field(min_length=10, max_length=5000)
    department: str = Field(min_length=2, max_length=100)
    subcategory: Optional[str] = Field(default=None, max_length=100)
    location: Optional[str] = Field(default=None, max_length=160)
    assetName: Optional[str] = Field(default=None, max_length=160)
    assetId: Optional[str] = Field(default=None, max_length=100)
    impactLevel: Literal["Low", "Medium", "High", "Critical"] = "Medium"
    contactMethod: str = Field(default="Email", min_length=2, max_length=50)
    isEmergency: bool = False
    attachments: list[AttachmentInput] = Field(default_factory=list, max_length=5)


class TicketUpdate(APIModel):
    status: Optional[TicketStatus] = None
    priority: Optional[Literal["Low", "Medium", "High", "Critical"]] = None
    assignedDept: Optional[str] = Field(default=None, max_length=100)
    assignedTo: Optional[str] = Field(default=None, max_length=160)
    resolution: Optional[str] = Field(default=None, min_length=10, max_length=5000)


class SimilarResolutionQuery(APIModel):
    title: str = Field(min_length=4, max_length=160)
    description: str = Field(default="", max_length=5000)
    department: str = Field(default="IT", max_length=100)
    subcategory: Optional[str] = Field(default=None, max_length=100)
    tags: list[str] = Field(default_factory=list, max_length=20)


class CommentCreate(APIModel):
    content: str = Field(min_length=1, max_length=3000)
    type: Literal["public", "internal"] = "public"


class ProfileUpdate(APIModel):
    name: str = Field(min_length=2, max_length=100)
    contact: str = Field(default="", max_length=50)
    department: str = Field(default="", max_length=100)
    position: str = Field(default="", max_length=100)


class PasswordChange(APIModel):
    currentPassword: str = Field(min_length=6, max_length=128)
    newPassword: str = Field(min_length=8, max_length=128)


class KnowledgeArticleCreate(APIModel):
    title: str = Field(min_length=4, max_length=160)
    category: str = Field(min_length=2, max_length=80)
    content: str = Field(min_length=20, max_length=8000)
    tags: list[str] = Field(default_factory=list, max_length=10)


class KnowledgeArticleUpdate(APIModel):
    title: Optional[str] = Field(default=None, min_length=4, max_length=160)
    category: Optional[str] = Field(default=None, min_length=2, max_length=80)
    content: Optional[str] = Field(default=None, min_length=20, max_length=8000)
    tags: Optional[list[str]] = Field(default=None, max_length=10)


class SelfHelpFeedback(APIModel):
    helpful: bool
    note: Optional[str] = Field(default=None, max_length=500)


class SupportNoteCreate(APIModel):
    title: str = Field(min_length=2, max_length=120)
    content: str = Field(min_length=1, max_length=5000)


class SupportNoteUpdate(APIModel):
    title: Optional[str] = Field(default=None, min_length=2, max_length=120)
    content: Optional[str] = Field(default=None, min_length=1, max_length=5000)


class AssetImageInput(APIModel):
    name: str = Field(min_length=1, max_length=255)
    contentType: Literal["image/png", "image/jpeg"]
    size: int = Field(ge=1, le=2 * 1024 * 1024)
    dataBase64: str = Field(min_length=4, max_length=2_900_000)


class AssetCreate(APIModel):
    assetId: str = Field(min_length=2, max_length=80)
    name: str = Field(min_length=2, max_length=160)
    type: str = Field(min_length=2, max_length=80)
    department: str = Field(min_length=2, max_length=100)
    status: str = Field(min_length=2, max_length=80)
    purchaseDate: Optional[str] = Field(default=None, max_length=20)
    image: Optional[AssetImageInput] = None


class AssetUpdate(APIModel):
    assetId: Optional[str] = Field(default=None, min_length=2, max_length=80)
    name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    type: Optional[str] = Field(default=None, min_length=2, max_length=80)
    department: Optional[str] = Field(default=None, min_length=2, max_length=100)
    status: Optional[str] = Field(default=None, min_length=2, max_length=80)
    purchaseDate: Optional[str] = Field(default=None, max_length=20)
    image: Optional[AssetImageInput] = None
    removeImage: bool = False


class AIRequest(APIModel):
    mode: Literal["support", "knowledge", "department", "agent-response", "triage"]
    input: str = Field(min_length=2, max_length=6000)


class InboundEmailTicket(APIModel):
    """Provider-neutral payload accepted from a trusted inbound-email relay."""

    senderEmail: str = Field(min_length=3, max_length=254)
    senderName: Optional[str] = Field(default=None, max_length=100)
    subject: str = Field(min_length=4, max_length=160)
    plainText: str = Field(min_length=10, max_length=5000)
    messageId: str = Field(min_length=3, max_length=255)


def _model_dump(model: BaseModel) -> dict[str, Any]:
    return model.model_dump() if hasattr(model, "model_dump") else model.dict()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(value: datetime | None, fallback: datetime) -> datetime:
    """Normalize MongoDB's timezone-naive UTC values before comparisons."""
    if value is None:
        return fallback
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _serialize(value: Any) -> Any:
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, datetime):
        utc_value = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
        return utc_value.isoformat().replace("+00:00", "Z")
    if isinstance(value, list):
        return [_serialize(item) for item in value]
    if isinstance(value, dict):
        return {key: _serialize(item) for key, item in value.items()}
    return value


_ALLOWED_ATTACHMENT_EXTENSIONS = {".pdf", ".png", ".jpg", ".jpeg", ".doc", ".docx", ".txt"}


def _prepare_attachments(attachments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Validate small ticket files before storing them in MongoDB."""
    prepared: list[dict[str, Any]] = []
    for attachment in attachments:
        name = Path(str(attachment.get("name", ""))).name.strip()
        if not name or Path(name).suffix.lower() not in _ALLOWED_ATTACHMENT_EXTENSIONS:
            raise HTTPException(
                status_code=422,
                detail="Attachments must be PDF, PNG, JPG, DOC, DOCX or TXT files",
            )
        try:
            content = base64.b64decode(str(attachment.get("dataBase64", "")), validate=True)
        except (binascii.Error, ValueError) as exc:
            raise HTTPException(status_code=422, detail=f"Attachment {name} is not valid base64") from exc
        declared_size = int(attachment.get("size", 0))
        if not content or len(content) != declared_size or len(content) > 5 * 1024 * 1024:
            raise HTTPException(status_code=422, detail=f"Attachment {name} has an invalid size")
        prepared.append(
            {
                "name": name,
                "contentType": attachment.get("contentType") or "application/octet-stream",
                "size": len(content),
                "dataBase64": base64.b64encode(content).decode("ascii"),
            }
        )
    return prepared


def _ticket_for_response(ticket: dict[str, Any]) -> dict[str, Any]:
    """Return attachment metadata without placing file content in list/detail JSON."""
    safe = dict(ticket)
    safe["attachments"] = [
        {
            "index": index,
            "name": attachment.get("name", f"Attachment {index + 1}") if isinstance(attachment, dict) else str(attachment),
            "contentType": attachment.get("contentType", "application/octet-stream") if isinstance(attachment, dict) else "application/octet-stream",
            "size": attachment.get("size") if isinstance(attachment, dict) else None,
            "available": bool(attachment.get("dataBase64")) if isinstance(attachment, dict) else False,
        }
        for index, attachment in enumerate(ticket.get("attachments", []))
    ]
    return _serialize(safe)


def _prepare_asset_image(image: dict[str, Any] | None) -> dict[str, Any] | None:
    if not image:
        return None
    name = Path(str(image.get("name", ""))).name.strip()
    suffix = Path(name).suffix.lower()
    content_type = str(image.get("contentType", ""))
    if suffix not in {".png", ".jpg", ".jpeg"} or content_type not in {"image/png", "image/jpeg"}:
        raise HTTPException(status_code=422, detail="Asset images must be PNG or JPG files")
    try:
        content = base64.b64decode(str(image.get("dataBase64", "")), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Asset image is not valid base64") from exc
    if not content or len(content) != int(image.get("size", 0)) or len(content) > 2 * 1024 * 1024:
        raise HTTPException(status_code=422, detail="Asset image has an invalid size")
    return {"name": name, "contentType": content_type, "size": len(content), "dataBase64": base64.b64encode(content).decode("ascii")}


def _asset_for_response(asset: dict[str, Any]) -> dict[str, Any]:
    safe = dict(asset)
    image = safe.pop("image", None)
    safe["image"] = (
        {"name": image.get("name"), "contentType": image.get("contentType"), "size": image.get("size"), "available": bool(image.get("dataBase64"))}
        if isinstance(image, dict)
        else None
    )
    return _serialize(safe)


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    safe = {
        key: value
        for key, value in user.items()
        if key not in {"password", "passwordHash", "password_hash"}
    }
    safe.setdefault("role", "user")
    safe.setdefault("department", "IT")
    safe.setdefault("contact", "")
    safe.setdefault("avatar", "QD")
    return _serialize(safe)


def _id_query(raw_id: str) -> dict[str, Any]:
    try:
        return {"_id": ObjectId(raw_id)}
    except (InvalidId, TypeError):
        return {"_id": raw_id}


def _ticket_reference(ticket: dict[str, Any]) -> str:
    """Return the stable human-facing reference without exposing MongoDB IDs."""
    number = ticket.get("ticketNumber")
    if isinstance(number, int) and number > 0:
        return f"Ticket #{number:06d}"
    raw_id = str(ticket.get("_id", ""))
    if re.fullmatch(r"[a-fA-F0-9]{24}", raw_id):
        return "Ticket"
    legacy = re.search(r"(\d+)$", raw_id)
    return f"Ticket #{int(legacy.group(1)):06d}" if legacy else "Ticket"


def hash_password(password: str, iterations: int = 210_000) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    return "pbkdf2_sha256${}${}${}".format(
        iterations,
        urlsafe_b64encode(salt).decode(),
        urlsafe_b64encode(digest).decode(),
    )


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, raw_iterations, raw_salt, raw_digest = encoded.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        expected = urlsafe_b64decode(raw_digest.encode())
        actual = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode(),
            urlsafe_b64decode(raw_salt.encode()),
            int(raw_iterations),
        )
        return hmac.compare_digest(actual, expected)
    except (AttributeError, TypeError, ValueError):
        return False


def create_token(user: dict[str, Any]) -> str:
    now = _utcnow()
    payload = {
        "sub": str(user["_id"]),
        "role": user.get("role", "user"),
        "iat": now,
        "exp": now + timedelta(hours=JWT_TTL_HOURS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def _decode_token(token: str) -> dict[str, Any]:
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
        ) from exc


def current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
) -> dict[str, Any]:
    if credentials is None:
        raise HTTPException(status_code=401, detail="Authentication required")
    claims = _decode_token(credentials.credentials)
    user = {"_id": claims["sub"], "role": claims.get("role", "user")}
    if db is not None:
        persisted = db.users.find_one(_id_query(user["_id"]))
        if not persisted or persisted.get("active", True) is False:
            raise HTTPException(status_code=401, detail="Account is unavailable")
        user["role"] = persisted.get("role", "user")
    return user


def admin_user(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Administrator access required")
    return user


def _authorized_ticket(ticket_id: str, user: dict[str, Any]) -> dict[str, Any] | None:
    if db is None:
        return None
    ticket = db.tickets.find_one(_id_query(ticket_id))
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    if user["role"] != "admin" and ticket.get("submittedBy") != user["_id"]:
        raise HTTPException(status_code=403, detail="Ticket access denied")
    return ticket


def _demo_users() -> list[dict[str, Any]]:
    return [
        {
            "_id": "u1",
            "name": "Admin User",
            "email": "admin@quickdesk.io",
            "password": os.getenv("DEMO_ADMIN_PASSWORD", "admin123"),
            "role": "admin",
            "department": "IT",
            "contact": "+94 77 123 4567",
            "avatar": "AU",
        },
        {
            "_id": "u2",
            "name": "Sarah Connor",
            "email": "sarah@quickdesk.io",
            "password": os.getenv("DEMO_USER_PASSWORD", "user123"),
            "role": "user",
            "department": "Finance",
            "contact": "+94 77 987 6543",
            "avatar": "SC",
        },
    ]


def _historical_it_resolution_cases() -> list[dict[str, Any]]:
    """Curated, non-sensitive cases used for explainable resolution retrieval."""
    cases = [
        (
            "HIST-IT-001", "VPN error 800 after certificate renewal", "Network", ["vpn", "remote", "certificate", "error 800"],
            "Confirmed normal internet access, removed the expired VPN profile, deployed the renewed device certificate through the approved endpoint tool, then reconnected and verified access to two internal services.",
        ),
        (
            "HIST-IT-002", "Network printer shows offline for an entire floor", "Hardware", ["printer", "offline", "network", "print queue"],
            "Cleared the stalled server-side print queue, restarted the print-spooler service, reserved the printer IP address and printed a test page from two user devices.",
        ),
        (
            "HIST-IT-003", "Corporate account repeatedly locked after password change", "Identity & Access", ["account", "password", "locked", "login"],
            "Verified the requester through the approved process, unlocked the directory account, removed an old credential from the phone mail profile and confirmed successful sign-in without requesting the user's password.",
        ),
        (
            "HIST-IT-004", "Assigned laptop will not power on", "Hardware", ["laptop", "power", "charger", "battery"],
            "Tested the approved charger and socket, disconnected peripherals, performed one documented power reset and replaced the failed charger after asset checks; the device then passed startup diagnostics.",
        ),
        (
            "HIST-IT-005", "Office Wi-Fi connected but websites do not load", "Network", ["wifi", "wi-fi", "dns", "network"],
            "Confirmed the issue was limited to one access point, renewed the client network lease, corrected the assigned DNS profile and verified browsing plus access to an internal application.",
        ),
        (
            "HIST-IT-006", "Outlook mailbox not synchronising", "Collaboration", ["outlook", "email", "mailbox", "sync"],
            "Checked service health and mailbox quota, repaired the local mail profile, rebuilt the offline cache and confirmed new mail synchronised on both web and desktop clients.",
        ),
        (
            "HIST-IT-007", "Access denied to Finance shared drive", "Identity & Access", ["shared drive", "permission", "access denied", "finance"],
            "Obtained the data-owner approval, restored the requester to the least-privilege directory group, refreshed the sign-in token and confirmed access to the required folder only.",
        ),
        (
            "HIST-IT-008", "Payroll portal returns 403 for Finance users", "Business Application", ["payroll", "403", "finance", "portal"],
            "Validated the outage scope, restored the application role mapping from the approved baseline, cleared the stale access-policy cache and completed a successful Finance test transaction.",
        ),
        (
            "HIST-IT-009", "Teams meeting has no microphone audio", "Collaboration", ["teams", "microphone", "audio", "meeting"],
            "Selected the approved headset in Teams, restored microphone permission in operating-system privacy settings, updated the signed audio driver and completed a test call.",
        ),
        (
            "HIST-IT-010", "Laptop extremely slow with disk at 100 percent", "Performance", ["laptop", "slow", "disk", "performance"],
            "Ran approved health and malware checks, removed an obsolete startup agent, completed pending updates and verified normal disk utilisation and startup time after restart.",
        ),
        (
            "HIST-IT-011", "Windows laptop shows a blue screen during startup", "Operating System", ["windows", "blue screen", "bsod", "startup"],
            "Recorded the stop code, ran approved hardware diagnostics, removed the failed driver update through recovery mode and verified three clean restarts before returning the asset.",
        ),
        (
            "HIST-IT-012", "Multi-factor authentication code is not arriving", "Identity & Access", ["mfa", "authentication", "code", "mobile"],
            "Verified the requester, checked the registered method and service health, removed the stale authentication method, completed secure re-registration and tested a fresh sign-in.",
        ),
        (
            "HIST-IT-013", "OneDrive files remain stuck on syncing", "Collaboration", ["onedrive", "sync", "files", "cloud"],
            "Confirmed available storage and service health, removed an invalid filename, reset the approved sync client and verified the affected files from both web and desktop views.",
        ),
        (
            "HIST-IT-014", "External monitor is detected but screen stays black", "Hardware", ["monitor", "display", "black screen", "hdmi"],
            "Tested the approved cable and input source, reset the display mode, updated the signed graphics driver and verified the monitor at its supported resolution.",
        ),
        (
            "HIST-IT-015", "USB device is blocked by security policy", "Endpoint Security", ["usb", "device", "blocked", "security policy"],
            "Confirmed the device and business requirement, obtained the required approval, applied the least-privilege removable-media exception and verified audit logging during a controlled test.",
        ),
        (
            "HIST-IT-016", "BitLocker recovery screen appears after firmware update", "Endpoint Security", ["bitlocker", "recovery", "firmware", "encryption"],
            "Verified device ownership, retrieved the recovery key through the approved escrow process, completed startup, resealed protection and confirmed encryption health after reboot.",
        ),
        (
            "HIST-IT-017", "Remote desktop connection times out", "Network", ["remote desktop", "rdp", "timeout", "vpn"],
            "Verified VPN reachability and device availability, corrected the assigned firewall rule, restarted the approved remote-access service and completed a successful restricted test session.",
        ),
        (
            "HIST-IT-018", "Docking station does not detect keyboard or network", "Hardware", ["dock", "docking station", "keyboard", "ethernet"],
            "Power-cycled the approved dock, reseated the connection, installed the signed dock firmware and verified keyboard, display and wired-network functions with the assigned laptop.",
        ),
        (
            "HIST-IT-019", "Software installation is blocked for a standard user", "Software", ["software", "install", "blocked", "administrator"],
            "Validated the licensed application and approval, deployed it through the managed software catalogue without granting local administrator rights and confirmed successful launch.",
        ),
        (
            "HIST-IT-020", "Browser repeatedly redirects to the sign-in page", "Identity & Access", ["browser", "redirect", "sign in", "cookies"],
            "Checked identity-service health, removed only the affected site data, corrected the device clock and completed a fresh authenticated session in the supported browser.",
        ),
        (
            "HIST-IT-021", "Phone cannot connect to corporate Wi-Fi", "Network", ["phone", "mobile", "wifi", "certificate"],
            "Removed the expired mobile Wi-Fi profile, deployed the current certificate through device management and verified access on the corporate network without exposing the shared credential.",
        ),
        (
            "HIST-IT-022", "Shared mailbox is missing from Outlook", "Collaboration", ["outlook", "shared mailbox", "permission", "email"],
            "Confirmed mailbox-owner approval, restored the required delegated-access group, refreshed the desktop profile and verified send and receive access from the shared mailbox.",
        ),
        (
            "HIST-IT-023", "User reports a suspicious password-reset email", "Cybersecurity", ["phishing", "suspicious email", "password reset", "security"],
            "Preserved the message headers, blocked the malicious sender and link through approved controls, checked the account for compromise and provided the requester with safe reporting guidance.",
        ),
        (
            "HIST-IT-024", "Laptop storage is full and updates cannot install", "Performance", ["storage", "disk full", "updates", "laptop"],
            "Identified approved cleanup targets, removed temporary update files, moved business data to managed storage and confirmed adequate free space before completing updates.",
        ),
        (
            "HIST-IT-025", "New employee cannot access the HR system", "Business Application", ["new employee", "hr system", "access", "onboarding"],
            "Confirmed completed onboarding approval, corrected the application role mapping, synchronised the identity record and verified least-privilege access with the new employee.",
        ),
        (
            "HIST-IT-026", "Laptop keyboard suddenly stops responding", "Hardware", ["keyboard", "laptop", "keys", "not working"],
            "Disconnected external peripherals, checked the keyboard in pre-boot diagnostics, reinstalled the approved input driver and replaced the failed keyboard assembly after the hardware test confirmed the fault.",
        ),
        (
            "HIST-IT-027", "Wireless mouse disconnects and cursor freezes", "Hardware", ["mouse", "wireless", "cursor", "disconnect"],
            "Replaced the depleted battery, removed wireless interference, paired the approved receiver again and verified stable pointer movement during a thirty-minute test.",
        ),
        (
            "HIST-IT-028", "Webcam is not detected in Teams", "Collaboration", ["webcam", "camera", "teams", "not detected"],
            "Confirmed the privacy shutter and operating-system camera permission, selected the approved webcam in Teams, reinstalled its signed driver and completed a test meeting.",
        ),
        (
            "HIST-IT-029", "Laptop touchpad stops working after restart", "Hardware", ["touchpad", "trackpad", "laptop", "not working"],
            "Checked the hardware function-key state, restored the approved touchpad setting, reinstalled the signed input driver and verified gestures plus pointer movement after restart.",
        ),
        (
            "HIST-IT-030", "No sound from laptop speakers or headset", "Hardware", ["sound", "audio", "speakers", "headset"],
            "Selected the correct output device, cleared the muted application session, restarted the approved audio service, installed the signed driver and completed speaker and headset tests.",
        ),
        (
            "HIST-IT-031", "Meeting-room projector reports no HDMI signal", "Hardware", ["projector", "hdmi", "no signal", "meeting room"],
            "Selected the correct projector input, tested the approved cable and adapter, reset the laptop display mode and verified the presentation on the room display.",
        ),
        (
            "HIST-IT-032", "Laptop overheats and shuts down during work", "Hardware", ["laptop", "overheat", "shutdown", "fan"],
            "Recorded device temperatures, cleaned the blocked approved air path, applied the current firmware and replaced the failed fan after diagnostics, then completed a controlled load test.",
        ),
        (
            "HIST-IT-033", "Laptop battery is plugged in but not charging", "Hardware", ["battery", "charging", "charger", "laptop"],
            "Tested the approved charger and power port, checked battery health and firmware, recalibrated the charging controller and replaced the battery after it failed the vendor diagnostic.",
        ),
        (
            "HIST-IT-034", "Windows update remains stuck during installation", "Operating System", ["windows update", "update", "stuck", "installation"],
            "Confirmed adequate disk space and network access, reset the approved update components, repaired the component store and installed the validated update after a clean restart.",
        ),
        (
            "HIST-IT-035", "Windows enters a boot loop after an update", "Operating System", ["windows", "boot loop", "update", "startup"],
            "Captured the recovery details, removed the failed update through the approved recovery environment, repaired startup records and verified three successful restarts before release.",
        ),
        (
            "HIST-IT-036", "Unable to map the department network drive", "Network", ["network drive", "mapped drive", "unable", "department"],
            "Confirmed VPN and file-server reachability, removed the stale mapping, refreshed the approved access token and mapped only the authorised department share.",
        ),
        (
            "HIST-IT-037", "Shared file server is very slow to open folders", "Performance", ["file server", "shared folder", "slow", "network"],
            "Measured client and server latency, isolated an overloaded storage path, cleared the approved stale cache and verified normal folder response from two network segments.",
        ),
        (
            "HIST-IT-038", "Internal website name cannot be resolved", "Network", ["dns", "internal website", "cannot resolve", "network"],
            "Compared client DNS settings with the approved profile, cleared the resolver cache, corrected the internal DNS record and verified resolution from wired, wireless and VPN clients.",
        ),
        (
            "HIST-IT-039", "Ethernet connection receives no IP address", "Network", ["ethernet", "ip address", "dhcp", "network"],
            "Tested the cable and switch port, renewed the client lease, corrected the assigned VLAN and verified DHCP address, gateway and internal service connectivity.",
        ),
        (
            "HIST-IT-040", "VPN repeatedly asks for multi-factor authentication", "Network", ["vpn", "mfa", "authentication loop", "login"],
            "Checked identity and VPN service health, removed the stale VPN token, synchronised the device clock and completed a fresh approved MFA registration and connection.",
        ),
        (
            "HIST-IT-041", "Outlook messages remain stuck in the Outbox", "Collaboration", ["outlook", "outbox", "email", "sending"],
            "Checked service health and attachment limits, removed the damaged draft, repaired the local mail profile and verified outbound mail through desktop and web clients.",
        ),
        (
            "HIST-IT-042", "Outlook search returns no recent messages", "Collaboration", ["outlook", "search", "email", "index"],
            "Confirmed the mailbox content in the web client, repaired the approved search index, rebuilt the affected profile cache and verified results across recent and archived mail.",
        ),
        (
            "HIST-IT-043", "Mailbox quota is full and email is rejected", "Collaboration", ["mailbox", "quota", "email", "full"],
            "Confirmed retention requirements, removed recoverable deleted items, archived eligible mail to managed storage and verified inbound and outbound delivery below the approved quota.",
        ),
        (
            "HIST-IT-044", "Delegate cannot open a manager calendar", "Collaboration", ["calendar", "delegate", "permission", "outlook"],
            "Confirmed the manager's approval, corrected the least-privilege calendar permission, refreshed the delegate token and verified only the authorised calendar actions.",
        ),
        (
            "HIST-IT-045", "Teams camera background effects do not work", "Collaboration", ["teams", "camera", "background", "meeting"],
            "Confirmed the device met the supported graphics requirements, updated the approved Teams client and graphics driver, cleared the affected cache and completed a test meeting.",
        ),
        (
            "HIST-IT-046", "Microsoft Office reports an activation error", "Software", ["office", "activation", "license", "error"],
            "Verified the assigned licence, corrected the signed-in work account, cleared the stale activation token and confirmed activation in two Office applications.",
        ),
        (
            "HIST-IT-047", "Excel crashes when opening a large workbook", "Software", ["excel", "crash", "workbook", "office"],
            "Opened the workbook in safe mode, disabled the identified unapproved add-in, repaired Office and verified the workbook with recalculation and save tests.",
        ),
        (
            "HIST-IT-048", "Word document opens as read-only unexpectedly", "Software", ["word", "read only", "document", "permission"],
            "Checked file ownership and approved collaboration state, removed the stale lock file, restored the correct folder permission and verified edit and version-save operations.",
        ),
        (
            "HIST-IT-049", "PDF files will not open on the workstation", "Software", ["pdf", "cannot open", "reader", "file"],
            "Validated the file on a protected test device, repaired the approved PDF reader association, updated the signed application and verified multiple known-safe documents.",
        ),
        (
            "HIST-IT-050", "Browser shows a certificate warning for an internal site", "Cybersecurity", ["browser", "certificate warning", "internal site", "tls"],
            "Stopped the user from bypassing the warning, checked the device clock and certificate chain, deployed the approved renewed certificate and verified trusted HTTPS access.",
        ),
        (
            "HIST-IT-051", "Company website works only after clearing browser cache", "Software", ["browser", "cache", "website", "stale"],
            "Confirmed the current site version, removed only the affected site's cached data, updated the supported browser and verified a clean session without deleting unrelated credentials.",
        ),
        (
            "HIST-IT-052", "Employee forgot the corporate account password", "Identity & Access", ["forgot password", "password reset", "account", "login"],
            "Verified the requester through the approved recovery process, issued a time-limited reset, revoked active sessions where required and confirmed successful MFA-protected sign-in.",
        ),
        (
            "HIST-IT-053", "Corporate account is disabled unexpectedly", "Identity & Access", ["account", "disabled", "login", "access"],
            "Verified the employment and security status, identified the approved disabling event, restored the account only after owner approval and confirmed least-privilege access.",
        ),
        (
            "HIST-IT-054", "Single sign-on application returns 401", "Identity & Access", ["sso", "401", "application", "login"],
            "Checked identity-provider health, corrected the application's approved redirect and role mapping, refreshed the user token and completed a successful least-privilege sign-in.",
        ),
        (
            "HIST-IT-055", "ERP desktop client will not launch", "Business Application", ["erp", "client", "not launch", "application"],
            "Checked the service endpoint and licence, repaired the managed client prerequisites, cleared the damaged local cache and verified login plus a read-only transaction.",
        ),
        (
            "HIST-IT-056", "Office printer reports a paper jam after paper removal", "Hardware", ["printer", "paper jam", "sensor", "printing"],
            "Powered down the device safely, removed the remaining paper fragment, cleaned the accessible sensor path, restarted the printer and completed a multi-page test print.",
        ),
        (
            "HIST-IT-057", "Document scanner is not detected by the computer", "Hardware", ["scanner", "not detected", "usb", "driver"],
            "Tested the approved cable and port, removed the stale scanner instance, installed the signed driver and verified image capture to the managed document application.",
        ),
        (
            "HIST-IT-058", "Barcode scanner enters incorrect characters", "Hardware", ["barcode scanner", "incorrect characters", "keyboard layout", "input"],
            "Confirmed the required barcode standard and keyboard locale, reset the scanner to the approved profile, applied the correct suffix configuration and verified known test labels.",
        ),
        (
            "HIST-IT-059", "Meeting-room display is offline from the control panel", "Hardware", ["meeting room", "display", "offline", "control panel"],
            "Checked power and network status, restarted the approved room controller, restored its managed device registration and verified display, audio and panel control.",
        ),
        (
            "HIST-IT-060", "Antivirus quarantined an approved business file", "Endpoint Security", ["antivirus", "quarantine", "business file", "security"],
            "Preserved the alert details, validated the file hash and business source through the security process, submitted it for analysis and restored it only after an approved exception.",
        ),
    ]
    return [
        {
            "_id": case_id,
            "title": title,
            "department": "IT",
            "subcategory": subcategory,
            "tags": tags,
            "resolution": resolution,
            "status": "Resolved",
            "source": "curated-resolution-library",
            "resolvedAt": _utcnow() - timedelta(days=20 + index * 9),
        }
        for index, (case_id, title, subcategory, tags, resolution) in enumerate(cases)
    ]


def _initialize_database() -> None:
    if db is None:
        return
    db.users.create_index("email", unique=True)
    db.tickets.create_index([("createdAt", -1)])
    db.tickets.create_index([("submittedBy", 1), ("createdAt", -1)])
    db.tickets.create_index("sourceMessageId", unique=True, sparse=True)
    # Backfill a safe, sequential display reference for records created before
    # ticketNumber existed. MongoDB's internal _id remains the route key.
    sequence = 0
    unnumbered: list[dict[str, Any]] = []
    for existing in db.tickets.find({}, {"ticketNumber": 1, "createdAt": 1}).sort("createdAt", 1):
        number = existing.get("ticketNumber")
        if isinstance(number, int) and number > 0:
            sequence = max(sequence, number)
        else:
            unnumbered.append(existing)
    for existing in unnumbered:
        sequence += 1
        db.tickets.update_one({"_id": existing["_id"]}, {"$set": {"ticketNumber": sequence}})
    db.counters.update_one(
        {"_id": "ticketNumber"},
        {"$max": {"seq": sequence}},
        upsert=True,
    )
    db.tickets.create_index("ticketNumber", unique=True, sparse=True)
    # Rewrite pre-numbering notification text so legacy MongoDB identifiers are
    # never shown to requesters after an upgrade.
    for existing in db.tickets.find({}, {"ticketNumber": 1}):
        raw_id = str(existing["_id"])
        ticket_reference = _ticket_reference(existing)
        if ticket_reference == "Ticket" or not raw_id:
            continue
        legacy_notifications = db.notifications.find(
            {"$or": [{"title": {"$regex": re.escape(raw_id)}}, {"message": {"$regex": re.escape(raw_id)}}]}
        )
        for notification in legacy_notifications:
            changes: dict[str, str] = {}
            for field in ("title", "message"):
                value = notification.get(field)
                if isinstance(value, str) and raw_id in value:
                    changes[field] = value.replace(raw_id, ticket_reference)
            if changes:
                db.notifications.update_one({"_id": notification["_id"]}, {"$set": changes})
    for notification in db.notifications.find(
        {"$or": [{"title": {"$regex": r"ticket\s+Ticket\s+#", "$options": "i"}}, {"message": {"$regex": r"ticket\s+Ticket\s+#", "$options": "i"}}]}
    ):
        changes: dict[str, str] = {}
        for field in ("title", "message"):
            value = notification.get(field)
            if isinstance(value, str):
                normalized = re.sub(r"\bticket\s+Ticket\s+#", "Ticket #", value, flags=re.IGNORECASE)
                if normalized != value:
                    changes[field] = normalized
        if changes:
            db.notifications.update_one({"_id": notification["_id"]}, {"$set": changes})
    db.comments.create_index([("ticketId", 1), ("createdAt", 1)])
    db.notifications.create_index([("userId", 1), ("createdAt", -1)])
    db.auditLogs.create_index([("createdAt", -1)])
    db.supportNotes.create_index([("userId", 1), ("updatedAt", -1)])
    db.resolutionCases.create_index([("department", 1), ("subcategory", 1)])
    db.assets.create_index("assetId", unique=True)
    if SEED_RESOLUTION_CASES:
        # Versioned product knowledge: add missing curated cases after upgrades
        # while preserving any locally recorded or edited resolutions.
        for resolution_case in _historical_it_resolution_cases():
            db.resolutionCases.update_one(
                {"_id": resolution_case["_id"]},
                {"$setOnInsert": resolution_case},
                upsert=True,
            )
    if not SEED_DEMO_DATA:
        return

    for demo_user in _demo_users():
        password = demo_user.pop("password")
        db.users.update_one(
            {"email": demo_user["email"]},
            {
                "$setOnInsert": {
                    **demo_user,
                    "passwordHash": hash_password(password),
                    "active": True,
                    "createdAt": _utcnow(),
                }
            },
            upsert=True,
        )

    if db.knowledgeBase.count_documents({}) == 0:
        db.knowledgeBase.insert_many(
            [
                {
                    "title": "VPN Troubleshooting Guide",
                    "category": "Network",
                    "content": "Check internet connectivity, restart the VPN client, record the exact error code, and escalate if access is business-critical.",
                    "tags": ["vpn", "network"],
                    "views": 0,
                    "helpfulCount": 0,
                    "createdAt": _utcnow(),
                },
                {
                    "title": "Password Reset Safety",
                    "category": "Security",
                    "content": "Use the approved account-recovery channel. Never share a password or one-time code in a ticket.",
                    "tags": ["password", "security"],
                    "views": 0,
                    "helpfulCount": 0,
                    "createdAt": _utcnow(),
                },
            ]
        )

    if db.assets.count_documents({}) == 0:
        db.assets.insert_one(
            {
                "assetId": "ASSET-DEMO-001",
                "name": "Demonstration Laptop",
                "type": "Laptop",
                "department": "IT",
                "status": "In Use",
                "purchaseDate": "2026-01-15",
                "createdAt": _utcnow(),
            }
        )


try:
    _initialize_database()
except Exception as exc:
    print(f"Database initialization warning: {exc}")


def _next_ticket_number() -> int:
    if db is None:
        return int(_utcnow().timestamp()) % 1_000_000
    counter = db.counters.find_one_and_update(
        {"_id": "ticketNumber"},
        {"$inc": {"seq": 1}},
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return int(counter["seq"])


def _heuristic_triage(payload: str) -> dict[str, Any]:
    text = payload.lower()
    critical_terms = ("emergency", "outage", "all users", "payroll", "breach", "ransomware")
    high_terms = ("unable", "cannot", "blocked", "deadline", "urgent", "vpn")
    if any(term in text for term in critical_terms):
        priority, confidence, eta = "Critical", 0.86, "4 hours"
    elif any(term in text for term in high_terms):
        priority, confidence, eta = "High", 0.78, "8 hours"
    else:
        priority, confidence, eta = "Medium", 0.68, "2 business days"

    department = "IT"
    department_terms = {
        "HR": ("leave", "onboarding", "policy"),
        "Finance": ("invoice", "expense", "budget"),
        "Procurement": ("vendor", "purchase order", "contract"),
        "Facilities": ("cleaning", "meeting room", "maintenance"),
        "Operations": ("logistics", "process", "warehouse"),
    }
    for candidate, terms in department_terms.items():
        if any(term in text for term in terms):
            department = candidate
            break

    return {
        "priority": priority,
        "confidence": confidence,
        "department": department,
        "sentiment": "Urgent" if priority in {"Critical", "High"} else "Neutral",
        "reasoning": "Rule-based fallback used because the external AI service was unavailable.",
        "estimatedResolution": eta,
        "subcategory": "General",
        "tags": [priority.lower(), department.lower()],
    }


_SIMILARITY_STOP_WORDS = {
    "a", "an", "and", "are", "at", "for", "from", "has", "have", "in", "is", "it", "my",
    "not", "of", "on", "or", "our", "the", "this", "to", "user", "users", "with", "will",
    "issue", "issues", "problem", "problems", "please", "help", "support", "ticket", "tickets",
    "office", "entire", "floor", "general", "hardware", "software", "device", "devices",
}

_SIMILARITY_ALIASES = {
    "printing": "printer", "printed": "printer", "print": "printer", "printers": "printer",
    "wireless": "wifi",
    "signin": "login", "logged": "login", "logging": "login",
    "passwords": "password", "credentials": "credential",
    "laptops": "laptop", "notebook": "laptop", "notebooks": "laptop",
    "microphones": "microphone", "mic": "microphone",
    "webpage": "website", "webpages": "website", "sites": "website",
    "emails": "email", "mailbox": "email", "mailboxes": "email",
}

_SIMILARITY_PHRASES = {
    "will not power on": " powerboot ", "does not power on": " powerboot ",
    "won t power on": " powerboot ", "wont power on": " powerboot ",
    "will not start": " powerboot ", "does not start": " powerboot ",
    "access denied": " permissiondenied ", "permission denied": " permissiondenied ",
    "account locked": " accountlock ", "locked out": " accountlock ",
    "no internet": " internetaccess ", "websites do not load": " internetaccess ",
}


def _case_tokens(value: Any) -> set[str]:
    if isinstance(value, list):
        value = " ".join(str(item) for item in value)
    normalized = str(value or "").lower().replace("’", "'").replace("'", " ")
    normalized = normalized.replace("wi-fi", "wifi").replace("wi fi", "wifi").replace("sign-in", "signin")
    for phrase, replacement in _SIMILARITY_PHRASES.items():
        normalized = normalized.replace(phrase, replacement)
    return {
        _SIMILARITY_ALIASES.get(token, token)
        for token in re.findall(r"[a-z0-9]+", normalized)
        if len(token) > 1 and _SIMILARITY_ALIASES.get(token, token) not in _SIMILARITY_STOP_WORDS
    }


def _weighted_case_tokens(case: dict[str, Any]) -> dict[str, float]:
    weights: dict[str, float] = {}
    for field, weight in (("title", 3.0), ("tags", 4.0), ("description", 1.0), ("subcategory", 1.0)):
        for token in _case_tokens(case.get(field)):
            weights[token] = max(weights.get(token, 0.0), weight)
    return weights


def _similar_resolution_matches(
    query: dict[str, Any], cases: list[dict[str, Any]], exclude_id: str | None = None
) -> list[dict[str, Any]]:
    query_weights = _weighted_case_tokens(query)
    query_tokens = set(query_weights)
    query_tags = _case_tokens(query.get("tags", []))
    query_title = _case_tokens(query.get("title"))
    ranked: list[dict[str, Any]] = []
    for case in cases:
        if str(case.get("_id")) == str(exclude_id) or not case.get("resolution"):
            continue
        case_weights = _weighted_case_tokens(case)
        case_tokens = set(case_weights)
        shared = query_tokens & case_tokens
        shared_signal = shared - _SIMILARITY_STOP_WORDS
        same_subcategory = bool(
            query.get("subcategory")
            and str(query.get("subcategory")).strip().lower()
            == str(case.get("subcategory", "")).strip().lower()
        )
        shared_tags = query_tags & _case_tokens(case.get("tags", []))
        # A category alone is not similarity. Require at least two concrete
        # symptoms/technologies, or one tag-backed signal in the same category.
        if len(shared_signal) < 2 and not (same_subcategory and shared_tags):
            continue
        shared_weight = sum(min(query_weights[token], case_weights[token]) for token in shared_signal)
        query_total = sum(query_weights.values()) or 1.0
        case_total = sum(case_weights.values()) or 1.0
        coverage = shared_weight / query_total
        precision = shared_weight / case_total
        score = coverage * 0.65 + precision * 0.35
        reasons: list[str] = []
        if same_subcategory:
            score += 0.10
            reasons.append("same category")
        if shared_signal:
            reasons.append("shared symptoms: " + ", ".join(sorted(shared_signal)[:4]))
        if shared_tags:
            score += min(0.18, 0.09 * len(shared_tags))
        shared_title = query_title & _case_tokens(case.get("title"))
        if shared_title:
            score += min(0.16, 0.08 * len(shared_title))
        if (
            query.get("department")
            and str(query.get("department")).strip().lower()
            == str(case.get("department", "")).strip().lower()
        ):
            score += 0.03
        if score < 0.32:
            continue
        ranked.append(
            {
                "ticketId": str(case.get("_id")),
                "title": case.get("title", "Resolved incident"),
                "subcategory": case.get("subcategory", "General"),
                "resolution": case.get("resolution"),
                "similarity": round(min(score, 0.98) * 100),
                "matchReason": "; ".join(reasons),
                "resolvedAt": _serialize(case.get("resolvedAt") or case.get("updatedAt")),
                "source": case.get("source", "resolved-ticket-history"),
            }
        )
    return sorted(ranked, key=lambda item: (-item["similarity"], item["ticketId"]))[:3]


AI_PROMPTS = {
    "support": (
        "You are QuickDesk's IT support assistant. Answer in at most 180 words with concise, safe, "
        "actionable steps and an escalation point. Never invent an organisation-specific URL, policy, "
        "command, contact, or fact; refer to the approved company portal or service desk instead."
    ),
    "knowledge": (
        "Answer in no more than six short numbered troubleshooting steps and 180 words, ending with "
        "an escalation point. Never invent organisation-specific URLs, policies, commands, or contacts."
    ),
    "department": (
        "Classify the request and return only JSON with department, confidence, reasoning, and subcategory. "
        "Allowed departments: IT, HR, Finance, Procurement, Operations, Facilities."
    ),
    "agent-response": (
        "Write exactly three professional sentences under 100 words. Sentence one acknowledges the issue; "
        "sentence two states only a review or diagnostic action supported by the ticket; sentence three must be: "
        "'We will update this ticket after the review or contact you if more information is needed.' "
        "Do not invent a completed action, duration, deadline, reset link, root cause, or resolution. Ask for no passwords or codes."
    ),
    "triage": (
        "Independently analyse the issue's actual scope, service impact, affected users, security/safety risk, "
        "symptoms, category and urgency. A requester-selected impact or emergency flag is advisory and must not "
        "by itself make the result Critical. Return only JSON with priority (Low, Medium, High or Critical), "
        "confidence, department, subcategory, sentiment, reasoning, estimatedResolution, and tags."
    ),
    "self-help": (
        "Give 3 to 5 short, safe, user-level troubleshooting steps for this ticket while an agent reviews it. "
        "Do not claim that any action already happened; do not request passwords, one-time codes, unsafe hardware "
        "work, administrator commands, policy bypasses, or invented organisation details. End by telling the user "
        "to choose whether the steps fixed the issue and to wait for the support agent if they did not."
    ),
}


def _labelled_value(text: str, label: str, default: str) -> str:
    """Read one simple ``Label: value`` field without trusting it as markup."""
    prefix = f"{label.lower()}:"
    for line in text.splitlines():
        clean = line.strip()
        if clean.lower().startswith(prefix):
            value = clean[len(prefix) :].strip()
            if value:
                return value[:160]
    return default


def _local_assistance(mode: str, prompt: str) -> str:
    """Useful, deterministic guidance when the external provider is unavailable."""
    clean_prompt = " ".join(prompt.split())
    lowered = clean_prompt.lower()

    if mode == "agent-response":
        title = _labelled_value(prompt, "Ticket", "your support request")
        status_value = _labelled_value(prompt, "Status", "under review")
        priority = _labelled_value(prompt, "Priority", "standard")
        return (
            f"Local fallback draft — Thank you for reporting ‘{title}’. "
            f"Your request is recorded as {priority.lower()} priority and is currently "
            f"{status_value.lower()}; the service desk will verify the affected service or device "
            "and contact you if more information is required. Please reply with the exact error "
            "message and any recent change, but never share a password or one-time code."
        )

    if any(word in lowered for word in ("printer", "printing", "print queue")):
        steps = (
            "1. Check that the printer is powered on and shows no paper, toner, or jam warning.\n"
            "2. Confirm the device is on the correct office network, then clear and retry one queued job.\n"
            "3. Restart the printer and your computer only if it is safe to interrupt current work.\n"
            "4. Record the printer name and exact display/error message; escalate if several users are affected."
        )
    elif any(word in lowered for word in ("vpn", "network", "internet", "wi-fi", "wifi")):
        steps = (
            "1. Confirm ordinary internet access works and note whether other users are affected.\n"
            "2. Reconnect to the approved network and restart the official VPN client.\n"
            "3. Sign in again through the organisation's approved method; do not share passwords or codes.\n"
            "4. Capture the exact error and time, then escalate immediately if business-critical access is blocked."
        )
    elif any(word in lowered for word in ("password", "account", "login", "sign in", "locked")):
        steps = (
            "1. Check the email/username and keyboard state, including Caps Lock.\n"
            "2. Use only the organisation's official password-recovery or account-unlock process.\n"
            "3. Never send a password, recovery code, or one-time code in a ticket.\n"
            "4. Record the exact error and escalate repeated lockouts to the authorised account administrator."
        )
    elif any(word in lowered for word in ("laptop", "computer", "power on", "won't start", "will not start")):
        steps = (
            "1. Check the approved charger, cable, and wall socket for visible damage.\n"
            "2. Disconnect non-essential peripherals, connect power, then hold the power button for 10 seconds once.\n"
            "3. Do not open the device or continue if there is heat, swelling, smoke, liquid, or a burning smell.\n"
            "4. Submit the device label and symptoms through the phone/PWA channel and request urgent support if work is blocked."
        )
    else:
        steps = (
            "1. Record the exact error, time, affected device/service, and number of people affected.\n"
            "2. Check the relevant approved knowledge-base article and retry the last safe step once.\n"
            "3. Avoid sharing passwords, one-time codes, personal data, or confidential attachments.\n"
            "4. Escalate the ticket immediately if the issue is business-critical or presents a safety/security risk."
        )

    heading = "Local fallback knowledge guidance" if mode == "knowledge" else "Local fallback guidance"
    return f"{heading} — the live Groq service was not used.\n{steps}"


async def _groq_completion(system_prompt: str, user_prompt: str, max_tokens: int = 400) -> Optional[str]:
    if not GROQ_API_KEY:
        return None

    def request_completion() -> requests.Response:
        return requests.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {GROQ_API_KEY}",
            },
            json={
                "model": GROQ_MODEL,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                "max_tokens": max_tokens,
                "temperature": 0.2,
            },
            timeout=10,
        )

    try:
        response = await asyncio.to_thread(request_completion)
        response.raise_for_status()
        data = response.json()
        return data.get("choices", [{}])[0].get("message", {}).get("content")
    except (requests.RequestException, ValueError, KeyError) as exc:
        print(f"AI provider unavailable: {exc}")
        return None


async def _openai_completion(system_prompt: str, user_prompt: str, max_tokens: int = 400) -> Optional[str]:
    if not OPENAI_API_KEY:
        return None

    def request_completion() -> requests.Response:
        return requests.post(
            "https://api.openai.com/v1/responses",
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {OPENAI_API_KEY}",
            },
            json={
                "model": OPENAI_MODEL,
                "instructions": system_prompt,
                "input": user_prompt,
                "max_output_tokens": max_tokens,
            },
            timeout=15,
        )

    try:
        response = await asyncio.to_thread(request_completion)
        response.raise_for_status()
        data = response.json()
        for output in data.get("output", []):
            if output.get("type") != "message":
                continue
            for content in output.get("content", []):
                if content.get("type") == "output_text" and content.get("text"):
                    return content["text"]
        return None
    except (requests.RequestException, ValueError, KeyError, TypeError) as exc:
        print(f"AI provider unavailable: {exc}")
        return None


async def _provider_completion(
    system_prompt: str, user_prompt: str, max_tokens: int = 400
) -> tuple[Optional[str], Optional[str]]:
    """Try the configured server-side providers in a predictable order."""
    if AI_PROVIDER in {"auto", "groq"} and GROQ_API_KEY:
        content = await _groq_completion(system_prompt, user_prompt, max_tokens)
        if content:
            return content, "groq"
    if AI_PROVIDER in {"auto", "openai"} and OPENAI_API_KEY:
        content = await _openai_completion(system_prompt, user_prompt, max_tokens)
        if content:
            return content, "openai"
    return None, None


def _active_ai_configuration() -> tuple[str, str]:
    if AI_PROVIDER in {"auto", "groq"} and GROQ_API_KEY:
        return "groq", GROQ_MODEL
    if AI_PROVIDER in {"auto", "openai"} and OPENAI_API_KEY:
        return "openai", OPENAI_MODEL
    return "local-fallback", "local-fallback"


async def analyze_ticket_with_ai(payload: str) -> dict[str, Any]:
    fallback = _heuristic_triage(payload)
    raw, source = await _provider_completion(AI_PROMPTS["triage"], payload, 350)
    if raw:
        try:
            parsed = json.loads(raw.replace("```json", "").replace("```", "").strip())
            combined = {**fallback, **parsed}
            priority = str(combined.get("priority", fallback["priority"])).title()
            if priority not in {"Low", "Medium", "High", "Critical"}:
                priority = fallback["priority"]
            lowered = payload.lower()
            objective_critical = any(
                term in lowered
                for term in ("outage", "all users", "payroll", "breach", "ransomware", "data loss", "safety risk", "security incident")
            )
            if priority == "Critical" and not objective_critical:
                priority = fallback["priority"] if fallback["priority"] != "Critical" else "High"
            try:
                confidence = max(0.0, min(float(combined.get("confidence", 0.7)), 1.0))
            except (TypeError, ValueError):
                confidence = 0.7
            return {**combined, "priority": priority, "confidence": confidence, "aiSource": source or "ai"}
        except (json.JSONDecodeError, TypeError):
            pass
    return {**fallback, "aiSource": "rules"}


async def generate_ticket_self_help(payload: str) -> dict[str, str]:
    raw, source = await _provider_completion(AI_PROMPTS["self-help"], payload, 550)
    if raw:
        return {"guidance": raw.strip(), "source": source or "ai"}
    return {"guidance": _local_assistance("support", payload), "source": "rules"}


def _smtp_configured() -> bool:
    return bool(SMTP_HOST and SMTP_FROM)


def _valid_email_address(value: str) -> bool:
    """Apply a conservative mailbox validation without accepting header injection."""
    return bool(
        re.fullmatch(
            r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+",
            value,
        )
    )


def _send_email_message(recipient: str, subject: str, body: str) -> None:
    """Send one plain-text notification; called in a worker thread."""
    message = EmailMessage()
    message["From"] = SMTP_FROM
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body)
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=10) as smtp:
        if SMTP_USE_TLS:
            smtp.starttls()
        if SMTP_USERNAME and SMTP_PASSWORD:
            smtp.login(SMTP_USERNAME, SMTP_PASSWORD)
        smtp.send_message(message)


async def _notify_requester_by_email(
    ticket: dict[str, Any], subject: str, body: str
) -> bool:
    """Best-effort outbound mail: a mail outage never breaks ticket updates."""
    if db is None or not _smtp_configured():
        return False
    requester = db.users.find_one(_id_query(str(ticket.get("submittedBy", ""))))
    recipient = (requester or {}).get("email", "").strip()
    if not _valid_email_address(recipient):
        return False
    try:
        await asyncio.to_thread(_send_email_message, recipient, subject, body)
        return True
    except Exception as exc:
        print(f"Email notification warning: {exc}")
        return False


@app.get("/health")
async def health() -> dict[str, str]:
    provider, model = _active_ai_configuration()
    return {
        "status": "ok",
        "database": "connected" if db is not None else "demo-mode",
        "ai": (
            "configured"
            if provider != "local-fallback"
            else "required-unconfigured"
            if AI_REQUIRE_LIVE
            else "fallback"
        ),
        "aiProvider": provider,
        "aiModel": model,
    }


@app.post("/api/integrations/email/inbound", status_code=201)
async def create_ticket_from_email(
    inbound: InboundEmailTicket,
    request: Request,
) -> dict[str, Any]:
    """Create a ticket from a verified email relay for a known active user."""
    if not INBOUND_EMAIL_SECRET:
        raise HTTPException(status_code=503, detail="Inbound email is not configured")
    supplied_secret = request.headers.get("X-QuickDesk-Email-Secret", "")
    if not hmac.compare_digest(supplied_secret, INBOUND_EMAIL_SECRET):
        raise HTTPException(status_code=401, detail="Invalid inbound email signature")
    if db is None:
        raise HTTPException(status_code=503, detail="Inbound email requires MongoDB")

    sender_email = inbound.senderEmail.strip().lower()
    if not _valid_email_address(sender_email):
        raise HTTPException(status_code=422, detail="A valid sender email is required")

    duplicate = db.tickets.find_one({"sourceMessageId": inbound.messageId})
    if duplicate:
        return {"status": "duplicate", "ticket": _serialize(duplicate)}

    requester = db.users.find_one({"email": sender_email, "active": {"$ne": False}})
    if not requester:
        raise HTTPException(status_code=403, detail="Sender is not an active QuickDesk user")

    ai_payload = f"Title: {inbound.subject}\nDescription: {inbound.plainText}\nSource: Email"
    ai_result = await analyze_ticket_with_ai(ai_payload)
    priority = ai_result.get("priority", "Medium")
    sla_hours = {"Critical": 4, "High": 8, "Medium": 48, "Low": 96}.get(priority, 48)
    now = _utcnow()
    ticket_doc = {
        "ticketNumber": _next_ticket_number(),
        "title": inbound.subject,
        "description": inbound.plainText,
        "department": requester.get("department", "IT"),
        "subcategory": ai_result.get("subcategory", "General"),
        "location": "Remote / email",
        "impactLevel": priority,
        "contactMethod": "Email",
        "isEmergency": priority == "Critical",
        "attachments": [],
        "status": "New",
        "priority": priority,
        "aiConfidence": float(ai_result.get("confidence", 0.7)),
        "sentiment": ai_result.get("sentiment", "Neutral"),
        "estimatedResolution": ai_result.get("estimatedResolution", "TBD"),
        "tags": ai_result.get("tags", []),
        "submittedBy": requester["_id"],
        "assignedDept": ai_result.get("department", "IT"),
        "assignedTo": None,
        "createdAt": now,
        "updatedAt": now,
        "slaDeadline": now + timedelta(hours=sla_hours),
        "source": "email",
        "sourceMessageId": inbound.messageId,
        "senderName": inbound.senderName or requester.get("name", ""),
    }
    result = db.tickets.insert_one(ticket_doc)
    ticket_doc["_id"] = result.inserted_id
    ticket_reference = _ticket_reference(ticket_doc)
    db.auditLogs.insert_one(
        {
            "userId": requester["_id"],
            "action": "EMAIL_TICKET_CREATED",
            "detail": f"Created {ticket_reference} from verified email",
            "createdAt": now,
        }
    )
    db.notifications.insert_one(
        {
            "userId": requester["_id"],
            "title": "Email converted to ticket",
            "message": f"{ticket_reference} was created from your email.",
            "type": "info",
            "read": False,
            "createdAt": now,
        }
    )
    await _notify_requester_by_email(
        ticket_doc,
        f"QuickDesk ticket received: {ticket_reference}",
        f"Your email was received and converted to {ticket_reference}.\n\n"
        f"Subject: {inbound.subject}\nPriority: {priority}\nStatus: New",
    )
    return {"status": "created", "ticket": _serialize(ticket_doc)}


@app.post("/api/auth/login")
async def login(creds: UserLogin) -> dict[str, Any]:
    email = creds.email.strip().lower()
    if db is None:
        user = next(
            (
                candidate
                for candidate in _demo_users()
                if candidate["email"] == email and candidate["password"] == creds.password
            ),
            None,
        )
    else:
        user = db.users.find_one({"email": email})
        valid = False
        if user:
            if user.get("passwordHash"):
                valid = verify_password(creds.password, user["passwordHash"])
            elif user.get("password") == creds.password:
                valid = True
                db.users.update_one(
                    {"_id": user["_id"]},
                    {"$set": {"passwordHash": hash_password(creds.password)}, "$unset": {"password": ""}},
                )
        if not valid:
            user = None

    if user and user.get("active", True) is False:
        user = None

    if not user:
        raise HTTPException(status_code=401, detail="Invalid credentials")

    token = create_token(user)
    if db is not None:
        db.auditLogs.insert_one(
            {
                "userId": str(user["_id"]),
                "action": "LOGIN",
                "detail": f"{user['name']} logged in",
                "createdAt": _utcnow(),
            }
        )
    return {"access_token": token, "token_type": "bearer", "user": _public_user(user)}


@app.post("/api/auth/logout")
async def logout(user: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    if db is not None:
        db.auditLogs.insert_one(
            {
                "userId": user["_id"],
                "action": "LOGOUT",
                "detail": "User logged out",
                "createdAt": _utcnow(),
            }
        )
    return {"status": "logged out"}


@app.get("/api/profile")
async def get_profile(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if db is None:
        demo_user = next(item for item in _demo_users() if item["_id"] == user["_id"])
        return {"user": _public_user(demo_user)}
    profile = db.users.find_one(_id_query(user["_id"]))
    if not profile:
        raise HTTPException(status_code=404, detail="User not found")
    return {"user": _public_user(profile)}


@app.put("/api/profile")
async def update_profile(
    update: ProfileUpdate,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if db is None:
        return {"status": "updated", "user": {"_id": user["_id"], "role": user["role"], **_model_dump(update)}}
    fields = _model_dump(update)
    fields["updatedAt"] = _utcnow()
    profile = db.users.find_one_and_update(
        _id_query(user["_id"]),
        {"$set": fields},
        return_document=ReturnDocument.AFTER,
    )
    if not profile:
        raise HTTPException(status_code=404, detail="User not found")
    return {"status": "updated", "user": _public_user(profile)}


@app.put("/api/profile/password")
async def change_password(
    update: PasswordChange,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, str]:
    if db is None:
        raise HTTPException(status_code=409, detail="Password changes require a persistent database")
    profile = db.users.find_one(_id_query(user["_id"]))
    if not profile:
        raise HTTPException(status_code=404, detail="User not found")
    valid = bool(profile.get("passwordHash")) and verify_password(
        update.currentPassword, profile["passwordHash"]
    )
    if not valid and profile.get("password") == update.currentPassword:
        valid = True
    if not valid:
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    db.users.update_one(
        {"_id": profile["_id"]},
        {
            "$set": {"passwordHash": hash_password(update.newPassword), "updatedAt": _utcnow()},
            "$unset": {"password": ""},
        },
    )
    return {"status": "password updated"}


@app.post("/api/ai/assist")
async def ai_assist(
    request: AIRequest,
    _user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if request.mode in {"triage", "department"}:
        fallback = _heuristic_triage(request.input)
        raw, source = await _provider_completion(AI_PROMPTS[request.mode], request.input, 300)
        if raw:
            return {"content": raw, "source": source}
        if AI_REQUIRE_LIVE:
            raise HTTPException(
                status_code=503,
                detail="Live AI is required but no provider completed the request. Configure a new Groq or OpenAI API key in the backend environment.",
            )
        if request.mode == "department":
            fallback = {
                key: fallback[key]
                for key in ("department", "confidence", "reasoning", "subcategory")
            }
        return {"content": json.dumps(fallback), "source": "rules"}

    max_tokens = 700 if request.mode == "agent-response" else 900
    raw, source = await _provider_completion(AI_PROMPTS[request.mode], request.input, max_tokens)
    if raw:
        return {"content": raw, "source": source}
    if AI_REQUIRE_LIVE:
        raise HTTPException(
            status_code=503,
            detail="Live AI is required but no provider completed the request. Configure a new Groq or OpenAI API key in the backend environment.",
        )
    return {"content": _local_assistance(request.mode, request.input), "source": "local-fallback"}


@app.post("/api/tickets")
async def create_ticket(
    ticket: TicketCreate,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    ticket_data = _model_dump(ticket)
    ticket_data["attachments"] = _prepare_attachments(ticket_data.get("attachments", []))
    ai_payload = "\n".join(
        [
            f"Title: {ticket.title}",
            f"Requester selected category: {ticket.department}",
            f"Requester selected subcategory: {ticket.subcategory or 'Not supplied'}",
            f"Description: {ticket.description}",
            f"Requester selected impact: {ticket.impactLevel}",
            f"Number/scope stated in description must determine severity; urgency checkbox selected: {'yes' if ticket.isEmergency else 'no'}.",
        ]
    )
    ai_result = await analyze_ticket_with_ai(ai_payload)
    self_help = await generate_ticket_self_help(ai_payload)
    priority = ai_result.get("priority", "Medium")
    sla_hours = {"Critical": 4, "High": 8, "Medium": 48, "Low": 96}[priority]
    now = _utcnow()
    ticket_doc = {
        **ticket_data,
        "ticketNumber": _next_ticket_number(),
        "status": "New",
        "priority": priority,
        "reportedImpact": ticket.impactLevel,
        "emergencyRequested": ticket.isEmergency,
        "isEmergency": priority == "Critical",
        "aiConfidence": float(ai_result.get("confidence", 0.7)),
        "aiReasoning": ai_result.get("reasoning", "Issue severity and routing were evaluated from the supplied details."),
        "aiSource": ai_result.get("aiSource", "rules"),
        "sentiment": ai_result.get("sentiment", "Neutral"),
        "estimatedResolution": ai_result.get("estimatedResolution", "TBD"),
        "tags": ai_result.get("tags", []),
        "submittedBy": user["_id"],
        "assignedDept": ai_result.get("department", ticket.department),
        "subcategory": ai_result.get("subcategory") or ticket.subcategory,
        "selfHelpGuidance": self_help["guidance"],
        "selfHelpSource": self_help["source"],
        "selfHelpFeedback": None,
        "assignedTo": None,
        "createdAt": now,
        "updatedAt": now,
        "slaDeadline": now + timedelta(hours=sla_hours),
    }

    if db is None:
        ticket_doc["_id"] = f"TKT-DEMO-{int(now.timestamp())}"
    else:
        result = db.tickets.insert_one(ticket_doc)
        ticket_doc["_id"] = result.inserted_id
        ticket_reference = _ticket_reference(ticket_doc)
        db.auditLogs.insert_one(
            {
                "userId": user["_id"],
                "action": "TICKET_CREATED",
                "detail": f"Created {ticket_reference}: {ticket.title}",
                "createdAt": now,
            }
        )
        db.notifications.insert_one(
            {
                "userId": user["_id"],
                "title": "Ticket submitted",
                "message": f"{ticket_reference} was received with {priority} priority.",
                "type": "info",
                "read": False,
                "createdAt": now,
            }
        )
    return {"status": "created", "ticket": _ticket_for_response(ticket_doc)}


@app.post("/api/tickets/{ticket_id}/self-help-feedback")
async def record_self_help_feedback(
    ticket_id: str,
    feedback: SelfHelpFeedback,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if db is None:
        raise HTTPException(status_code=503, detail="Self-help feedback requires MongoDB")
    ticket = _authorized_ticket(ticket_id, user)
    if user["role"] == "admin" or ticket.get("submittedBy") != user["_id"]:
        raise HTTPException(status_code=403, detail="Only the requester can record self-help feedback")
    now = _utcnow()
    changes: dict[str, Any] = {
        "selfHelpFeedback": "helpful" if feedback.helpful else "not-helpful",
        "selfHelpFeedbackNote": feedback.note,
        "selfHelpFeedbackAt": now,
        "updatedAt": now,
    }
    if feedback.helpful:
        previous_status = ticket.get("status", "New")
        changes.update(
            {
                "status": "Resolved",
                "resolution": "Requester confirmed that the AI-guided self-help steps resolved the issue.",
                "resolvedAt": now,
            }
        )
        db.statusHistory.insert_one(
            {
                "ticketId": ticket_id,
                "from": previous_status,
                "to": "Resolved",
                "changedBy": user["_id"],
                "note": "Requester confirmed AI self-help resolved the issue",
                "createdAt": now,
            }
        )
    db.tickets.update_one(_id_query(ticket_id), {"$set": changes})
    ticket_reference = _ticket_reference(ticket)
    db.auditLogs.insert_one(
        {
            "userId": user["_id"],
            "action": "SELF_HELP_RESOLVED" if feedback.helpful else "SELF_HELP_NOT_HELPFUL",
            "detail": f"Recorded self-help feedback for {ticket_reference}",
            "createdAt": now,
        }
    )
    if feedback.helpful:
        db.notifications.insert_one(
            {
                "userId": user["_id"],
                "title": "Ticket resolved by self-help",
                "message": f"{ticket_reference} was resolved after your confirmation.",
                "type": "success",
                "read": False,
                "createdAt": now,
            }
        )
    return {"status": "recorded", "ticket": _ticket_for_response(db.tickets.find_one(_id_query(ticket_id)))}


@app.get("/api/tickets")
async def get_tickets(
    filter_by: Optional[TicketStatus] = None,
    limit: int = Query(default=100, ge=1, le=100),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if db is None:
        return {
            "tickets": [
                {
                    "_id": "TKT-000001",
                    "title": "VPN not connecting",
                    "priority": "High",
                    "status": "In Progress",
                    "department": "IT",
                    "submittedBy": "u2",
                    "createdAt": _utcnow().isoformat(),
                }
            ]
        }
    query: dict[str, Any] = {} if user["role"] == "admin" else {"submittedBy": user["_id"]}
    if filter_by:
        query["status"] = filter_by
    tickets = list(db.tickets.find(query).sort("createdAt", -1).limit(limit))
    return {"tickets": [_ticket_for_response(ticket) for ticket in tickets]}


@app.get("/api/tickets/{ticket_id}")
async def get_ticket(
    ticket_id: str,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if db is None:
        return {
            "_id": ticket_id,
            "title": "Sample Ticket",
            "description": "Demo-mode ticket",
            "priority": "High",
            "status": "In Progress",
            "submittedBy": user["_id"],
        }
    ticket = _authorized_ticket(ticket_id, user)
    return _ticket_for_response(ticket)


@app.get("/api/tickets/{ticket_id}/attachments/{attachment_index}")
async def download_ticket_attachment(
    ticket_id: str,
    attachment_index: int,
    user: dict[str, Any] = Depends(current_user),
) -> Response:
    """Download a persisted attachment for the ticket owner or an administrator."""
    if db is None:
        raise HTTPException(status_code=503, detail="Attachment storage requires MongoDB")
    ticket = _authorized_ticket(ticket_id, user)
    attachments = ticket.get("attachments", [])
    if attachment_index < 0 or attachment_index >= len(attachments):
        raise HTTPException(status_code=404, detail="Attachment not found")
    attachment = attachments[attachment_index]
    if not isinstance(attachment, dict) or not attachment.get("dataBase64"):
        raise HTTPException(status_code=404, detail="Legacy attachment content is unavailable")
    try:
        content = base64.b64decode(attachment["dataBase64"], validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=500, detail="Stored attachment is invalid") from exc
    filename = Path(str(attachment.get("name", "attachment"))).name.replace('"', "")
    return Response(
        content=content,
        media_type=attachment.get("contentType") or "application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.post("/api/tickets/{ticket_id}/similar-resolutions")
async def get_similar_resolutions(
    ticket_id: str,
    request: SimilarResolutionQuery,
    _user: dict[str, Any] = Depends(admin_user),
) -> dict[str, Any]:
    """Rank sanitised case-library and resolved-ticket solutions for an administrator."""
    query = _model_dump(request)
    cases = _historical_it_resolution_cases()
    if db is not None:
        persisted = db.tickets.find_one(_id_query(ticket_id))
        if not persisted:
            raise HTTPException(status_code=404, detail="Ticket not found")
        query = {
            "title": persisted.get("title", query["title"]),
            "description": persisted.get("description", query.get("description", "")),
            "department": persisted.get("department", query.get("department", "IT")),
            "subcategory": persisted.get("subcategory", query.get("subcategory")),
            "tags": persisted.get("tags", query.get("tags", [])),
        }
        curated = list(db.resolutionCases.find().limit(200))
        resolved_history = list(
            db.tickets.find(
                {
                    "_id": {"$ne": persisted["_id"]},
                    "status": {"$in": ["Resolved", "Closed"]},
                    "resolution": {"$exists": True, "$nin": [None, ""]},
                }
            )
            .sort("updatedAt", -1)
            .limit(200)
        )
        cases = curated + resolved_history
    matches = _similar_resolution_matches(query, cases, exclude_id=ticket_id)
    return {
        "matches": matches,
        "method": "explainable-keyword-and-metadata-ranking",
        "notice": "Suggestions are advisory. Validate the steps for the current asset and environment before use.",
    }


@app.put("/api/tickets/{ticket_id}")
async def update_ticket(
    ticket_id: str,
    update: TicketUpdate,
    user: dict[str, Any] = Depends(admin_user),
) -> dict[str, Any]:
    if db is None:
        return {"status": "updated", "ticket_id": ticket_id, "changes": _model_dump(update)}
    existing = db.tickets.find_one(_id_query(ticket_id))
    if not existing:
        raise HTTPException(status_code=404, detail="Ticket not found")
    ticket_reference = _ticket_reference(existing)
    update_data = {key: value for key, value in _model_dump(update).items() if value is not None}
    if not update_data:
        raise HTTPException(status_code=400, detail="At least one update field is required")
    changed_at = _utcnow()
    update_data["updatedAt"] = changed_at
    result = db.tickets.update_one(_id_query(ticket_id), {"$set": update_data})
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Ticket not found")
    db.auditLogs.insert_one(
        {
            "userId": user["_id"],
            "action": "TICKET_UPDATED",
            "detail": f"Updated {ticket_reference}",
            "createdAt": changed_at,
        }
    )
    if update.status and update.status != existing.get("status"):
        db.statusHistory.insert_one(
            {
                "ticketId": ticket_id,
                "from": existing.get("status"),
                "to": update.status,
                "changedBy": user["_id"],
                "note": f"Status changed to {update.status}",
                "createdAt": changed_at,
            }
        )
        db.notifications.insert_one(
            {
                "userId": existing.get("submittedBy"),
                "title": f"Ticket {update.status}",
                "message": f"Your {ticket_reference} is now {update.status}.",
                "type": "update",
                "read": False,
                "createdAt": changed_at,
            }
        )
        await _notify_requester_by_email(
            existing,
            f"QuickDesk {ticket_reference}: {update.status}",
            f"Your {ticket_reference} is now {update.status}.\n\n"
            "Open QuickDesk on your phone or computer to view the full history.",
        )
    return {"status": "updated", "ticket_id": ticket_id, "changes": _serialize(update_data)}


@app.post("/api/tickets/{ticket_id}/comments")
async def add_comment(
    ticket_id: str,
    comment: CommentCreate,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if comment.type == "internal" and user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Internal comments require administrator access")
    ticket = _authorized_ticket(ticket_id, user) if db is not None else None
    comment_doc = {
        "ticketId": ticket_id,
        "authorId": user["_id"],
        "authorName": "Administrator" if user["role"] == "admin" else "User",
        "content": comment.content.strip(),
        "type": comment.type,
        "createdAt": _utcnow(),
    }
    if db is None:
        comment_doc["_id"] = "demo-comment"
    else:
        result = db.comments.insert_one(comment_doc)
        comment_doc["_id"] = result.inserted_id
        ticket_reference = _ticket_reference(ticket or {"_id": ticket_id})
        db.auditLogs.insert_one(
            {
                "userId": user["_id"],
                "action": "COMMENT_ADDED",
                "detail": f"Comment added to {ticket_reference}",
                "createdAt": _utcnow(),
            }
        )
        if user["role"] == "admin" and comment.type == "public" and ticket:
            db.notifications.insert_one(
                {
                    "userId": ticket.get("submittedBy"),
                    "title": f"New reply on {ticket_reference}",
                    "message": "A service-desk administrator posted a public reply to your ticket.",
                    "type": "reply",
                    "read": False,
                    "ticketId": ticket_id,
                    "createdAt": _utcnow(),
                }
            )
            await _notify_requester_by_email(
                ticket,
                f"QuickDesk reply on {ticket_reference}",
                f"A support agent replied to {ticket_reference}:\n\n{comment.content.strip()}\n\n"
                "Open QuickDesk on your phone or computer to reply and see the full history.",
            )
    return {"status": "added", "comment": _serialize(comment_doc)}


@app.get("/api/tickets/{ticket_id}/comments")
async def get_comments(
    ticket_id: str,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if db is None:
        return {"comments": []}
    _authorized_ticket(ticket_id, user)
    query: dict[str, Any] = {"ticketId": ticket_id}
    if user["role"] != "admin":
        query["type"] = "public"
    comments = list(db.comments.find(query).sort("createdAt", 1))
    return {"comments": _serialize(comments)}


@app.get("/api/notifications")
async def get_notifications(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if db is None:
        return {"notifications": []}
    notifications = list(
        db.notifications.find({"userId": user["_id"]}).sort("createdAt", -1).limit(100)
    )
    return {"notifications": _serialize(notifications)}


@app.put("/api/notifications/{notification_id}/read")
async def mark_notification_read(
    notification_id: str,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, str]:
    if db is None:
        return {"status": "read"}
    result = db.notifications.update_one(
        {**_id_query(notification_id), "userId": user["_id"]},
        {"$set": {"read": True, "readAt": _utcnow()}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Notification not found")
    return {"status": "read"}


@app.get("/api/knowledge-base")
async def get_kb(_user: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    if db is None:
        return {
            "articles": [
                {
                    "_id": "kb1",
                    "title": "VPN Troubleshooting",
                    "category": "Network",
                    "content": "Check connectivity, restart the VPN client, and capture the error code before escalation.",
                    "tags": ["vpn", "network"],
                    "views": 142,
                }
            ]
        }
    return {"articles": _serialize(list(db.knowledgeBase.find().limit(100)))}


def _normalise_knowledge_tags(tags: list[str]) -> list[str]:
    return list(dict.fromkeys(tag.strip().lower() for tag in tags if tag.strip()))[:10]


@app.post("/api/knowledge-base", status_code=201)
async def create_kb_article(
    article: KnowledgeArticleCreate,
    user: dict[str, Any] = Depends(admin_user),
) -> dict[str, Any]:
    if db is None:
        raise HTTPException(status_code=503, detail="Knowledge management requires MongoDB")
    now = _utcnow()
    document = {
        **_model_dump(article),
        "tags": _normalise_knowledge_tags(article.tags),
        "views": 0,
        "helpfulCount": 0,
        "createdBy": user["_id"],
        "createdAt": now,
        "updatedAt": now,
    }
    result = db.knowledgeBase.insert_one(document)
    document["_id"] = result.inserted_id
    db.auditLogs.insert_one(
        {
            "userId": user["_id"],
            "action": "KNOWLEDGE_CREATED",
            "detail": f"Created knowledge article: {document['title']}",
            "createdAt": now,
        }
    )
    return {"status": "created", "article": _serialize(document)}


@app.put("/api/knowledge-base/{article_id}")
async def update_kb_article(
    article_id: str,
    update: KnowledgeArticleUpdate,
    user: dict[str, Any] = Depends(admin_user),
) -> dict[str, Any]:
    if db is None:
        raise HTTPException(status_code=503, detail="Knowledge management requires MongoDB")
    existing = db.knowledgeBase.find_one(_id_query(article_id))
    if not existing:
        raise HTTPException(status_code=404, detail="Knowledge article not found")
    changes = {key: value for key, value in _model_dump(update).items() if value is not None}
    if not changes:
        raise HTTPException(status_code=400, detail="At least one article field is required")
    if "tags" in changes:
        changes["tags"] = _normalise_knowledge_tags(changes["tags"])
    changes["updatedAt"] = _utcnow()
    db.knowledgeBase.update_one(_id_query(article_id), {"$set": changes})
    updated = db.knowledgeBase.find_one(_id_query(article_id))
    db.auditLogs.insert_one(
        {
            "userId": user["_id"],
            "action": "KNOWLEDGE_UPDATED",
            "detail": f"Updated knowledge article: {updated['title']}",
            "createdAt": changes["updatedAt"],
        }
    )
    return {"status": "updated", "article": _serialize(updated)}


@app.delete("/api/knowledge-base/{article_id}")
async def delete_kb_article(
    article_id: str,
    user: dict[str, Any] = Depends(admin_user),
) -> dict[str, str]:
    if db is None:
        raise HTTPException(status_code=503, detail="Knowledge management requires MongoDB")
    existing = db.knowledgeBase.find_one(_id_query(article_id))
    if not existing:
        raise HTTPException(status_code=404, detail="Knowledge article not found")
    db.knowledgeBase.delete_one(_id_query(article_id))
    db.auditLogs.insert_one(
        {
            "userId": user["_id"],
            "action": "KNOWLEDGE_DELETED",
            "detail": f"Deleted knowledge article: {existing['title']}",
            "createdAt": _utcnow(),
        }
    )
    return {"status": "deleted"}


@app.get("/api/my-support-notes")
async def get_support_notes(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if db is None:
        return {"notes": []}
    notes = list(db.supportNotes.find({"userId": user["_id"]}).sort("updatedAt", -1).limit(100))
    return {"notes": _serialize(notes)}


@app.post("/api/my-support-notes", status_code=201)
async def create_support_note(note: SupportNoteCreate, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if db is None:
        raise HTTPException(status_code=503, detail="Personal notes require MongoDB")
    now = _utcnow()
    document = {**_model_dump(note), "userId": user["_id"], "createdAt": now, "updatedAt": now}
    result = db.supportNotes.insert_one(document)
    document["_id"] = result.inserted_id
    return {"status": "created", "note": _serialize(document)}


@app.put("/api/my-support-notes/{note_id}")
async def update_support_note(note_id: str, update: SupportNoteUpdate, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if db is None:
        raise HTTPException(status_code=503, detail="Personal notes require MongoDB")
    changes = {key: value for key, value in _model_dump(update).items() if value is not None}
    if not changes:
        raise HTTPException(status_code=400, detail="At least one note field is required")
    changes["updatedAt"] = _utcnow()
    query = {**_id_query(note_id), "userId": user["_id"]}
    if db.supportNotes.update_one(query, {"$set": changes}).matched_count == 0:
        raise HTTPException(status_code=404, detail="Support note not found")
    return {"status": "updated", "note": _serialize(db.supportNotes.find_one(query))}


@app.delete("/api/my-support-notes/{note_id}")
async def delete_support_note(note_id: str, user: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    if db is None:
        raise HTTPException(status_code=503, detail="Personal notes require MongoDB")
    if db.supportNotes.delete_one({**_id_query(note_id), "userId": user["_id"]}).deleted_count == 0:
        raise HTTPException(status_code=404, detail="Support note not found")
    return {"status": "deleted"}


@app.get("/api/assets")
async def get_assets(_user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if db is None:
        return {"assets": []}
    return {"assets": [_asset_for_response(asset) for asset in db.assets.find().sort("assetId", 1).limit(200)]}


@app.post("/api/assets", status_code=201)
async def create_asset(asset: AssetCreate, user: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    if db is None:
        raise HTTPException(status_code=503, detail="Asset management requires MongoDB")
    now = _utcnow()
    document = _model_dump(asset)
    document["image"] = _prepare_asset_image(document.get("image"))
    document.update({"createdBy": user["_id"], "createdAt": now, "updatedAt": now})
    try:
        result = db.assets.insert_one(document)
    except DuplicateKeyError as exc:
        raise HTTPException(status_code=409, detail="Asset ID already exists") from exc
    document["_id"] = result.inserted_id
    db.auditLogs.insert_one({"userId": user["_id"], "action": "ASSET_CREATED", "detail": f"Created asset {document['assetId']}", "createdAt": now})
    return {"status": "created", "asset": _asset_for_response(document)}


@app.put("/api/assets/{asset_id}")
async def update_asset(asset_id: str, update: AssetUpdate, user: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    if db is None:
        raise HTTPException(status_code=503, detail="Asset management requires MongoDB")
    query = _id_query(asset_id)
    existing = db.assets.find_one(query)
    if not existing:
        raise HTTPException(status_code=404, detail="Asset not found")
    changes = {key: value for key, value in _model_dump(update).items() if value is not None and key != "removeImage"}
    if "image" in changes:
        changes["image"] = _prepare_asset_image(changes["image"])
    changes["updatedAt"] = _utcnow()
    operation: dict[str, Any] = {"$set": changes}
    if update.removeImage:
        operation["$unset"] = {"image": ""}
    try:
        db.assets.update_one(query, operation)
    except DuplicateKeyError as exc:
        raise HTTPException(status_code=409, detail="Asset ID already exists") from exc
    updated = db.assets.find_one(query)
    db.auditLogs.insert_one({"userId": user["_id"], "action": "ASSET_UPDATED", "detail": f"Updated asset {updated['assetId']}", "createdAt": changes["updatedAt"]})
    return {"status": "updated", "asset": _asset_for_response(updated)}


@app.delete("/api/assets/{asset_id}")
async def delete_asset(asset_id: str, user: dict[str, Any] = Depends(admin_user)) -> dict[str, str]:
    if db is None:
        raise HTTPException(status_code=503, detail="Asset management requires MongoDB")
    existing = db.assets.find_one(_id_query(asset_id))
    if not existing:
        raise HTTPException(status_code=404, detail="Asset not found")
    db.assets.delete_one(_id_query(asset_id))
    db.auditLogs.insert_one({"userId": user["_id"], "action": "ASSET_DELETED", "detail": f"Deleted asset {existing['assetId']}", "createdAt": _utcnow()})
    return {"status": "deleted"}


@app.get("/api/assets/{asset_id}/image")
async def get_asset_image(asset_id: str, _user: dict[str, Any] = Depends(current_user)) -> Response:
    if db is None:
        raise HTTPException(status_code=503, detail="Asset images require MongoDB")
    asset = db.assets.find_one(_id_query(asset_id))
    image = (asset or {}).get("image")
    if not isinstance(image, dict) or not image.get("dataBase64"):
        raise HTTPException(status_code=404, detail="Asset image not found")
    try:
        content = base64.b64decode(image["dataBase64"], validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=500, detail="Stored asset image is invalid") from exc
    return Response(content=content, media_type=image.get("contentType", "image/jpeg"), headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@app.get("/api/admin/dashboard")
async def admin_dashboard(_user: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    if db is None:
        return {"total": 4, "open": 3, "closed": 1, "critical": 1, "slaViolations": 0}
    tickets = list(db.tickets.find())
    now = _utcnow()
    return {
        "total": len(tickets),
        "open": sum(ticket.get("status") not in {"Resolved", "Closed"} for ticket in tickets),
        "closed": sum(ticket.get("status") in {"Resolved", "Closed"} for ticket in tickets),
        "critical": sum(ticket.get("priority") == "Critical" for ticket in tickets),
        "slaViolations": sum(
            ticket.get("status") not in {"Resolved", "Closed"}
            and _as_utc(ticket.get("slaDeadline"), now) < now
            for ticket in tickets
        ),
    }


@app.get("/api/admin/report-metrics")
async def report_metrics(
    start: datetime,
    end: datetime,
    bucket: Literal["hourly", "daily", "weekly", "monthly"] = "daily",
    _user: dict[str, Any] = Depends(admin_user),
) -> dict[str, Any]:
    if end < start:
        raise HTTPException(status_code=422, detail="Report end must be after report start")
    if db is None:
        return {"timeline": [], "averageAcknowledgementMinutes": None, "averageResolutionMinutes": None, "acknowledgedCount": 0, "resolvedCount": 0}
    start_utc = _as_utc(start, _utcnow()).replace(tzinfo=None)
    end_utc = _as_utc(end, _utcnow()).replace(tzinfo=None)
    tickets = list(db.tickets.find({"createdAt": {"$gte": start_utc, "$lte": end_utc}}))
    ticket_ids = [str(ticket["_id"]) for ticket in tickets]
    histories = list(db.statusHistory.find({"ticketId": {"$in": ticket_ids}}).sort("createdAt", 1))
    histories_by_ticket: dict[str, list[dict[str, Any]]] = {}
    for event in histories:
        histories_by_ticket.setdefault(str(event.get("ticketId")), []).append(event)

    ack_minutes: list[float] = []
    resolution_minutes: list[float] = []

    def aware_utc(value: datetime | None) -> datetime | None:
        if not value:
            return None
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)

    def bucket_start(value: datetime) -> datetime:
        value = aware_utc(value) or _utcnow()
        if bucket == "hourly":
            return value.replace(minute=0, second=0, microsecond=0)
        if bucket == "weekly":
            day = value.replace(hour=0, minute=0, second=0, microsecond=0)
            return day - timedelta(days=day.weekday())
        if bucket == "monthly":
            return value.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        return value.replace(hour=0, minute=0, second=0, microsecond=0)

    series: dict[datetime, dict[str, int]] = {}
    for ticket in tickets:
        created = aware_utc(ticket.get("createdAt"))
        if not created:
            continue
        series.setdefault(bucket_start(created), {"created": 0, "resolved": 0})["created"] += 1
        events = histories_by_ticket.get(str(ticket["_id"]), [])
        ack_event = next((event for event in events if event.get("to") in {"Acknowledged", "Assigned", "In Progress", "Waiting for User", "Resolved", "Closed"}), None)
        ack_at = aware_utc((ack_event or {}).get("createdAt"))
        if ack_at and ack_at >= created:
            ack_minutes.append((ack_at - created).total_seconds() / 60)
        resolved_at = aware_utc(ticket.get("resolvedAt"))
        if not resolved_at and ticket.get("status") in {"Resolved", "Closed"}:
            resolved_at = aware_utc(ticket.get("updatedAt"))
        if resolved_at and resolved_at >= created:
            resolution_minutes.append((resolved_at - created).total_seconds() / 60)
            series.setdefault(bucket_start(resolved_at), {"created": 0, "resolved": 0})["resolved"] += 1

    label_formats = {"hourly": "%d %b %H:%M", "daily": "%d %b", "weekly": "Week %d %b", "monthly": "%b %Y"}
    timeline = [
        {"label": point.strftime(label_formats[bucket]), **counts}
        for point, counts in sorted(series.items())
    ]
    return {
        "timeline": timeline,
        "averageAcknowledgementMinutes": round(sum(ack_minutes) / len(ack_minutes), 1) if ack_minutes else None,
        "averageResolutionMinutes": round(sum(resolution_minutes) / len(resolution_minutes), 1) if resolution_minutes else None,
        "acknowledgedCount": len(ack_minutes),
        "resolvedCount": len(resolution_minutes),
    }


@app.get("/api/admin/audit-logs")
async def get_audit_logs(_user: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    if db is None:
        return {"logs": []}
    logs = list(db.auditLogs.find().sort("createdAt", -1).limit(100))
    return {"logs": _serialize(logs)}


@app.get("/api/admin/users")
async def get_users(_user: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    if db is None:
        return {"users": [_public_user(user) for user in _demo_users()]}
    users = list(db.users.find().sort("name", 1).limit(200))
    return {"users": [_public_user(user) for user in users]}


@app.get("/")
async def root() -> dict[str, str]:
    return {
        "message": "QuickDesk API v1.1",
        "docs": "/docs",
        "status": "running",
        "database": "connected" if db is not None else "demo-mode",
    }
