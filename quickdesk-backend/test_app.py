"""Comprehensive security, API, MongoDB, and fallback regression tests."""

import base64

from datetime import timedelta

import mongomock
import pytest
from bson import ObjectId
from fastapi.testclient import TestClient

import app as backend
from app import app, hash_password, verify_password


client = TestClient(app)


def _login(email: str, password: str) -> dict[str, str]:
    response = client.post("/api/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.fixture
def demo_mode(monkeypatch):
    """Run an endpoint against the explicit, non-persistent presentation mode."""
    monkeypatch.setattr(backend, "db", None)
    monkeypatch.setattr(backend, "GROQ_API_KEY", None)
    monkeypatch.setattr(backend, "OPENAI_API_KEY", None)
    monkeypatch.setattr(backend, "AI_PROVIDER", "auto")
    monkeypatch.setattr(backend, "AI_REQUIRE_LIVE", False)


@pytest.fixture
def mongo_context(monkeypatch):
    """Provide an isolated in-memory MongoDB and authenticated role headers."""
    test_db = mongomock.MongoClient()["quickdesk_test"]
    test_db.users.insert_many(
        [
            {
                "_id": "admin-1",
                "name": "Test Administrator",
                "email": "admin@test.local",
                "passwordHash": hash_password("admin-password", iterations=1_000),
                "role": "admin",
                "department": "IT",
                "active": True,
            },
            {
                "_id": "user-1",
                "name": "Test Requester",
                "email": "user@test.local",
                "passwordHash": hash_password("user-password", iterations=1_000),
                "role": "user",
                "department": "Finance",
                "active": True,
            },
            {
                "_id": "user-2",
                "name": "Other Requester",
                "email": "other@test.local",
                "passwordHash": hash_password("other-password", iterations=1_000),
                "role": "user",
                "department": "Operations",
                "active": True,
            },
        ]
    )
    monkeypatch.setattr(backend, "db", test_db)
    monkeypatch.setattr(backend, "GROQ_API_KEY", None)
    monkeypatch.setattr(backend, "OPENAI_API_KEY", None)
    monkeypatch.setattr(backend, "AI_PROVIDER", "auto")
    monkeypatch.setattr(backend, "AI_REQUIRE_LIVE", False)
    return {
        "db": test_db,
        "admin": _login("admin@test.local", "admin-password"),
        "user": _login("user@test.local", "user-password"),
        "other": _login("other@test.local", "other-password"),
    }


def _insert_ticket(test_db, ticket_id="ticket-1", submitted_by="user-1", **changes):
    now = backend._utcnow()
    ticket = {
        "_id": ticket_id,
        "title": "VPN access unavailable",
        "description": "The requester cannot connect to the corporate VPN.",
        "department": "IT",
        "assignedDept": "IT",
        "submittedBy": submitted_by,
        "status": "New",
        "priority": "High",
        "createdAt": now,
        "updatedAt": now,
        "slaDeadline": now + timedelta(hours=8),
    }
    ticket.update(changes)
    test_db.tickets.insert_one(ticket)
    return ticket


# Password, serialization, identifier, and triage unit tests


def test_password_hash_round_trip():
    encoded = hash_password("correct-horse-battery-staple", iterations=1_000)
    assert "correct-horse-battery-staple" not in encoded
    assert verify_password("correct-horse-battery-staple", encoded)
    assert not verify_password("wrong-password", encoded)


@pytest.mark.parametrize("encoded", ["", "plain-text", "sha256$1$salt$digest", None])
def test_password_verification_rejects_malformed_hashes(encoded):
    assert not verify_password("password", encoded)


def test_public_user_removes_all_password_fields():
    public = backend._public_user(
        {"_id": "u1", "name": "Ada", "password": "x", "passwordHash": "y", "password_hash": "z"}
    )
    assert not {"password", "passwordHash", "password_hash"}.intersection(public)
    assert public["role"] == "user"


def test_serializer_handles_nested_object_ids_and_dates():
    object_id = ObjectId()
    now = backend._utcnow()
    result = backend._serialize({"id": object_id, "items": [{"at": now}]})
    assert result["id"] == str(object_id)
    assert result["items"][0]["at"] == now.isoformat().replace("+00:00", "Z")


def test_id_query_converts_valid_object_id():
    object_id = ObjectId()
    assert backend._id_query(str(object_id)) == {"_id": object_id}


def test_id_query_preserves_human_readable_id():
    assert backend._id_query("TKT-DEMO-001") == {"_id": "TKT-DEMO-001"}


def test_ticket_reference_never_exposes_a_mongodb_object_id_suffix():
    assert backend._ticket_reference({"_id": ObjectId("66c81287a1b2c3d4e5f60718")}) == "Ticket"


def test_datetime_serialization_marks_mongodb_naive_values_as_utc():
    value = backend._serialize(backend._utcnow().replace(tzinfo=None))
    assert value.endswith("Z")


def test_database_upgrade_seeds_resolution_library_and_migrates_legacy_notifications(monkeypatch):
    test_db = mongomock.MongoClient()["quickdesk_upgrade_test"]
    legacy_id = ObjectId("66c81287a1b2c3d4e5f60718")
    test_db.tickets.insert_one(
        {"_id": legacy_id, "title": "Legacy ticket", "createdAt": backend._utcnow()}
    )
    test_db.notifications.insert_one(
        {
            "_id": "legacy-notification",
            "title": f"New reply on {legacy_id}",
            "message": f"Your ticket {legacy_id} is now Assigned.",
        }
    )
    monkeypatch.setattr(backend, "db", test_db)
    monkeypatch.setattr(backend, "SEED_DEMO_DATA", False)
    monkeypatch.setattr(backend, "SEED_RESOLUTION_CASES", True)
    backend._initialize_database()

    notification = test_db.notifications.find_one({"_id": "legacy-notification"})
    assert test_db.resolutionCases.count_documents({}) == 60
    assert notification["title"] == "New reply on Ticket #000001"
    assert notification["message"] == "Your Ticket #000001 is now Assigned."


def test_rule_triage_detects_critical_outage():
    result = backend._heuristic_triage("Emergency outage affecting all users")
    assert result["priority"] == "Critical"
    assert result["confidence"] >= 0.8
    assert result["sentiment"] == "Urgent"


def test_rule_triage_detects_high_priority_blocker():
    result = backend._heuristic_triage("I am unable to connect to the VPN")
    assert result["priority"] == "High"
    assert result["estimatedResolution"] == "8 hours"


def test_rule_triage_uses_medium_default():
    result = backend._heuristic_triage("Please install the approved browser extension")
    assert result["priority"] == "Medium"
    assert result["sentiment"] == "Neutral"


def test_resolution_similarity_ranks_the_relevant_historical_case_first():
    matches = backend._similar_resolution_matches(
        {
            "title": "Floor two printer is offline",
            "description": "The network printer queue is stuck for everyone",
            "department": "IT",
            "subcategory": "Hardware",
            "tags": ["printer", "offline"],
        },
        backend._historical_it_resolution_cases(),
    )
    assert matches[0]["ticketId"] == "HIST-IT-002"
    assert 1 <= len(matches) <= 3
    assert matches[0]["similarity"] >= 32
    assert "print" in matches[0]["resolution"].lower()


def test_resolution_similarity_rejects_unrelated_low_signal_cases():
    matches = backend._similar_resolution_matches(
        {
            "title": "Assigned laptop will not power on",
            "description": "The laptop does not start even with the approved charger.",
            "department": "IT",
            "subcategory": "Hardware",
            "tags": ["laptop", "powerboot", "charger"],
        },
        backend._historical_it_resolution_cases(),
    )
    assert matches[0]["ticketId"] == "HIST-IT-004"
    assert "HIST-IT-002" not in {match["ticketId"] for match in matches}
    assert "HIST-IT-005" not in {match["ticketId"] for match in matches}
    assert all(match["similarity"] >= 32 for match in matches)


@pytest.mark.parametrize(
    ("title", "description", "subcategory", "tags", "expected_case"),
    [
        ("Blue screen when Windows starts", "Laptop shows a BSOD stop code during startup", "Operating System", ["windows", "bsod"], "HIST-IT-011"),
        ("MFA code never arrives", "Authentication code is missing on my mobile phone", "Identity & Access", ["mfa", "code"], "HIST-IT-012"),
        ("OneDrive sync is stuck", "Cloud files remain pending and do not upload", "Collaboration", ["onedrive", "sync"], "HIST-IT-013"),
        ("Dock has no keyboard or ethernet", "Laptop docking station does not detect peripherals", "Hardware", ["dock", "ethernet"], "HIST-IT-018"),
        ("Suspicious reset email received", "I think this password reset message is phishing", "Cybersecurity", ["phishing", "suspicious email"], "HIST-IT-023"),
        ("Laptop keyboard suddenly not working", "No keys respond on the assigned laptop", "Hardware", ["keyboard", "not working"], "HIST-IT-026"),
    ],
)
def test_resolution_library_matches_additional_it_incident_families(
    title, description, subcategory, tags, expected_case
):
    matches = backend._similar_resolution_matches(
        {
            "title": title,
            "description": description,
            "department": "IT",
            "subcategory": subcategory,
            "tags": tags,
        },
        backend._historical_it_resolution_cases(),
    )
    assert matches
    assert matches[0]["ticketId"] == expected_case
    assert matches[0]["similarity"] >= 32


@pytest.mark.parametrize(
    ("request_text", "expected_department"),
    [
        ("Question about annual leave policy", "HR"),
        ("Please check this expense invoice", "Finance"),
        ("Vendor purchase order is missing", "Procurement"),
        ("Meeting room requires maintenance", "Facilities"),
        ("Warehouse logistics process failed", "Operations"),
    ],
)
def test_rule_triage_routes_business_departments(request_text, expected_department):
    assert backend._heuristic_triage(request_text)["department"] == expected_department


# Demo-mode API tests


def test_health_reports_demo_and_ai_fallback(demo_mode):
    assert client.get("/health").json() == {
        "status": "ok",
        "database": "demo-mode",
        "ai": "fallback",
        "aiProvider": "local-fallback",
        "aiModel": "local-fallback",
    }


def test_root_reports_running_demo_api(demo_mode):
    response = client.get("/")
    assert response.status_code == 200
    assert response.json()["status"] == "running"
    assert response.json()["docs"] == "/docs"


def test_api_responses_include_trace_and_security_headers(demo_mode):
    response = client.get("/health", headers={"X-Request-ID": "assessment-run-001"})
    assert response.headers["X-Request-ID"] == "assessment-run-001"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Cache-Control"] == "no-store"


def _email_payload(**changes):
    payload = {
        "senderEmail": "user@test.local",
        "senderName": "Test Requester",
        "subject": "Laptop will not start",
        "plainText": "My assigned laptop will not power on after charging overnight.",
        "messageId": "mail-001@test.local",
    }
    payload.update(changes)
    return payload


def test_email_intake_is_disabled_without_a_secret(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", None)
    response = client.post("/api/integrations/email/inbound", json=_email_payload())
    assert response.status_code == 503


def test_email_intake_rejects_an_invalid_secret(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "wrong-secret"},
        json=_email_payload(),
    )
    assert response.status_code == 401


def test_email_intake_requires_mongodb(demo_mode, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(),
    )
    assert response.status_code == 503


def test_email_intake_rejects_unknown_senders(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(senderEmail="unknown@test.local"),
    )
    assert response.status_code == 403


def test_email_intake_creates_a_traceable_ticket(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(),
    )
    assert response.status_code == 201
    ticket = response.json()["ticket"]
    assert ticket["source"] == "email"
    assert ticket["contactMethod"] == "Email"
    assert ticket["submittedBy"] == "user-1"
    assert mongo_context["db"].auditLogs.find_one({"action": "EMAIL_TICKET_CREATED"})


def test_email_intake_is_idempotent_by_message_id(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    headers = {"X-QuickDesk-Email-Secret": "test-inbound-secret"}
    first = client.post("/api/integrations/email/inbound", headers=headers, json=_email_payload())
    second = client.post("/api/integrations/email/inbound", headers=headers, json=_email_payload())
    assert first.status_code == 201
    assert second.status_code == 201
    assert second.json()["status"] == "duplicate"
    assert mongo_context["db"].tickets.count_documents({"sourceMessageId": "mail-001@test.local"}) == 1


@pytest.mark.parametrize(
    "sender_email",
    ["invalid-address", "@test.local", "user@", "user.test.local", "   @   "],
)
def test_email_intake_rejects_malformed_sender_addresses(mongo_context, monkeypatch, sender_email):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(senderEmail=sender_email, messageId=f"invalid-{sender_email}"),
    )
    assert response.status_code == 422
    assert mongo_context["db"].tickets.count_documents({}) == 0


@pytest.mark.parametrize(
    "changes",
    [
        {"subject": "abc"},
        {"subject": "x" * 161},
        {"plainText": "too short"},
        {"plainText": "x" * 5001},
        {"unexpectedProviderField": "must be rejected"},
    ],
)
def test_email_intake_enforces_strict_payload_limits(mongo_context, monkeypatch, changes):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(**changes),
    )
    assert response.status_code == 422
    assert mongo_context["db"].tickets.count_documents({}) == 0


def test_email_intake_rejects_an_inactive_known_sender(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    mongo_context["db"].users.update_one({"_id": "user-1"}, {"$set": {"active": False}})
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(),
    )
    assert response.status_code == 403
    assert mongo_context["db"].tickets.count_documents({}) == 0


def test_email_intake_normalizes_sender_case_and_whitespace(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(senderEmail="  USER@TEST.LOCAL  ", messageId="mail-normalized@test.local"),
    )
    assert response.status_code == 201
    assert response.json()["ticket"]["submittedBy"] == "user-1"


def test_email_intake_records_reference_notification_and_requester_name(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(senderName=None, messageId="mail-notification@test.local"),
    )
    ticket = response.json()["ticket"]
    notification = mongo_context["db"].notifications.find_one({"userId": "user-1"})
    assert response.status_code == 201
    assert ticket["ticketNumber"] == 1
    assert ticket["senderName"] == "Test Requester"
    assert notification["title"] == "Email converted to ticket"
    assert "Ticket #000001" in notification["message"]
    assert notification["read"] is False


def test_email_intake_sends_one_acknowledgement_with_human_reference(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    delivered = []

    async def capture(ticket, subject, body):
        delivered.append((ticket, subject, body))
        return True

    monkeypatch.setattr(backend, "_notify_requester_by_email", capture)
    response = client.post(
        "/api/integrations/email/inbound",
        headers={"X-QuickDesk-Email-Secret": "test-inbound-secret"},
        json=_email_payload(messageId="mail-ack@test.local"),
    )
    assert response.status_code == 201
    assert len(delivered) == 1
    assert "Ticket #000001" in delivered[0][1]
    assert "Status: New" in delivered[0][2]


def test_duplicate_email_does_not_repeat_acknowledgement_or_notification(mongo_context, monkeypatch):
    monkeypatch.setattr(backend, "INBOUND_EMAIL_SECRET", "test-inbound-secret")
    delivered = []

    async def capture(*args):
        delivered.append(args)
        return True

    monkeypatch.setattr(backend, "_notify_requester_by_email", capture)
    headers = {"X-QuickDesk-Email-Secret": "test-inbound-secret"}
    first = client.post("/api/integrations/email/inbound", headers=headers, json=_email_payload())
    second = client.post("/api/integrations/email/inbound", headers=headers, json=_email_payload())
    assert first.status_code == 201
    assert second.json()["status"] == "duplicate"
    assert len(delivered) == 1
    assert mongo_context["db"].notifications.count_documents({"userId": "user-1"}) == 1


@pytest.mark.parametrize(
    ("host", "sender", "expected"),
    [("smtp.test", "help@test.local", True), (None, "help@test.local", False), ("smtp.test", "", False), (None, "", False)],
)
def test_smtp_configuration_requires_both_host_and_sender(monkeypatch, host, sender, expected):
    monkeypatch.setattr(backend, "SMTP_HOST", host)
    monkeypatch.setattr(backend, "SMTP_FROM", sender)
    assert backend._smtp_configured() is expected


def test_demo_administrator_login_returns_safe_bearer_session(demo_mode):
    response = client.post(
        "/api/auth/login", json={"email": "ADMIN@quickdesk.io", "password": "admin123"}
    )
    payload = response.json()
    assert response.status_code == 200
    assert payload["token_type"] == "bearer"
    assert payload["user"]["role"] == "admin"
    assert "password" not in payload["user"]


def test_demo_requester_login_returns_user_role(demo_mode):
    response = client.post(
        "/api/auth/login", json={"email": "sarah@quickdesk.io", "password": "user123"}
    )
    assert response.status_code == 200
    assert response.json()["user"]["role"] == "user"


def test_login_rejects_wrong_credentials(demo_mode):
    response = client.post(
        "/api/auth/login", json={"email": "sarah@quickdesk.io", "password": "wrong123"}
    )
    assert response.status_code == 401


def test_login_validates_short_password(demo_mode):
    response = client.post(
        "/api/auth/login", json={"email": "sarah@quickdesk.io", "password": "123"}
    )
    assert response.status_code == 422


def test_login_rejects_unexpected_payload_fields(demo_mode):
    response = client.post(
        "/api/auth/login",
        json={"email": "sarah@quickdesk.io", "password": "user123", "role": "admin"},
    )
    assert response.status_code == 422


def test_protected_endpoint_requires_authentication(demo_mode):
    response = client.get("/api/tickets")
    assert response.status_code == 401
    assert response.json()["detail"] == "Authentication required"


def test_protected_endpoint_rejects_invalid_token(demo_mode):
    response = client.get(
        "/api/tickets", headers={"Authorization": "Bearer definitely-not-a-valid-token"}
    )
    assert response.status_code == 401


def test_demo_profile_excludes_password(demo_mode):
    response = client.get("/api/profile", headers=_login("sarah@quickdesk.io", "user123"))
    assert response.status_code == 200
    assert response.json()["user"]["name"] == "Sarah Connor"
    assert "password" not in response.json()["user"]


def test_demo_password_change_requires_persistent_database(demo_mode):
    response = client.put(
        "/api/profile/password",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={"currentPassword": "user123", "newPassword": "new-password-123"},
    )
    assert response.status_code == 409


def test_ai_triage_uses_rules_when_groq_is_unconfigured(demo_mode):
    response = client.post(
        "/api/ai/assist",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={"mode": "triage", "input": "Emergency payroll outage for all users"},
    )
    assert response.status_code == 200
    assert response.json()["source"] == "rules"
    assert '"priority": "Critical"' in response.json()["content"]


def test_ai_support_returns_safe_fallback_when_groq_is_unconfigured(demo_mode):
    response = client.post(
        "/api/ai/assist",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={"mode": "support", "input": "The printer is offline"},
    )
    assert response.status_code == 200
    assert response.json()["source"] == "local-fallback"
    assert "printer" in response.json()["content"].lower()
    assert "password" not in response.json()["content"].lower()
    assert "escalate" in response.json()["content"].lower()


def test_ai_agent_response_returns_useful_local_draft_when_groq_is_unconfigured(demo_mode):
    response = client.post(
        "/api/ai/assist",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={
            "mode": "agent-response",
            "input": "Ticket: Payroll portal is unavailable\nStatus: In Progress\nPriority: High",
        },
    )
    assert response.status_code == 200
    assert response.json()["source"] == "local-fallback"
    assert "Payroll portal is unavailable" in response.json()["content"]
    assert "high priority" in response.json()["content"]
    assert "password" in response.json()["content"]


def test_live_ai_required_mode_returns_clear_configuration_error(demo_mode, monkeypatch):
    monkeypatch.setattr(backend, "AI_REQUIRE_LIVE", True)
    response = client.post(
        "/api/ai/assist",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={"mode": "support", "input": "VPN shows error 619"},
    )
    assert response.status_code == 503
    assert "Live AI is required" in response.json()["detail"]


@pytest.mark.parametrize("mode", ["support", "knowledge", "agent-response", "department", "triage"])
def test_every_ai_mode_uses_the_configured_provider(demo_mode, monkeypatch, mode):
    async def fake_completion(_system_prompt, _user_prompt, _max_tokens=400):
        return "Provider-generated assistance", "openai"

    monkeypatch.setattr(backend, "_provider_completion", fake_completion)
    response = client.post(
        "/api/ai/assist",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={"mode": mode, "input": "VPN shows error 619"},
    )
    assert response.status_code == 200
    assert response.json() == {
        "content": "Provider-generated assistance",
        "source": "openai",
    }


def test_admin_receives_similar_resolution_suggestions_in_demo_mode(demo_mode):
    response = client.post(
        "/api/tickets/TKT-000003/similar-resolutions",
        headers=_login("admin@quickdesk.io", "admin123"),
        json={
            "title": "Office printer is offline",
            "description": "Floor two network printer queue is not moving",
            "department": "IT",
            "subcategory": "Hardware",
            "tags": ["printer", "offline"],
        },
    )
    assert response.status_code == 200
    assert response.json()["matches"][0]["ticketId"] == "HIST-IT-002"
    assert "advisory" in response.json()["notice"].lower()


def test_requester_cannot_access_resolution_intelligence(demo_mode):
    response = client.post(
        "/api/tickets/TKT-000003/similar-resolutions",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={"title": "Office printer is offline", "department": "IT"},
    )
    assert response.status_code == 403


def test_mongo_resolution_intelligence_includes_real_closed_ticket_history(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(
        test_db,
        ticket_id="ticket-printer-current",
        title="Printer offline on Finance floor",
        description="The network print queue is stuck for all Finance users.",
        subcategory="Hardware",
        tags=["printer", "offline", "queue"],
    )
    _insert_ticket(
        test_db,
        ticket_id="ticket-printer-resolved",
        title="Network printer queue stopped",
        description="Shared printer appeared offline.",
        subcategory="Hardware",
        tags=["printer", "offline", "queue"],
        status="Closed",
        resolution="Restarted the approved print service, cleared the stalled queue and verified a test page.",
    )
    response = client.post(
        "/api/tickets/ticket-printer-current/similar-resolutions",
        headers=mongo_context["admin"],
        json={"title": "Printer offline on Finance floor", "department": "IT"},
    )
    assert response.status_code == 200
    assert response.json()["matches"][0]["ticketId"] == "ticket-printer-resolved"


def test_demo_emergency_ticket_receives_critical_priority(demo_mode):
    response = client.post(
        "/api/tickets",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={
            "title": "Payroll unavailable",
            "description": "Emergency payroll outage affecting every user.",
            "department": "Finance",
            "impactLevel": "Critical",
            "isEmergency": True,
        },
    )
    assert response.status_code == 200
    assert response.json()["ticket"]["priority"] == "Critical"
    assert response.json()["ticket"]["status"] == "New"


def test_mongo_ticket_uses_sequential_human_reference(mongo_context):
    response = client.post(
        "/api/tickets",
        headers=mongo_context["user"],
        json={
            "title": "VPN access unavailable",
            "description": "The approved VPN client cannot connect.",
            "department": "IT",
            "impactLevel": "High",
            "isEmergency": False,
        },
    )
    assert response.status_code == 200
    assert response.json()["ticket"]["ticketNumber"] == 1
    notification = mongo_context["db"].notifications.find_one({"type": "info"})
    assert "Ticket #000001" in notification["message"]


def test_requester_emergency_checkbox_does_not_force_harmless_issue_to_critical(mongo_context):
    response = client.post(
        "/api/tickets",
        headers=mongo_context["user"],
        json={
            "title": "Single mouse needs a new battery",
            "description": "One wireless mouse is still usable but the battery warning appeared.",
            "department": "IT",
            "impactLevel": "Critical",
            "isEmergency": True,
        },
    )
    assert response.status_code == 200
    ticket = response.json()["ticket"]
    assert ticket["priority"] != "Critical"
    assert ticket["isEmergency"] is False
    assert ticket["emergencyRequested"] is True
    assert ticket["selfHelpGuidance"]


def test_helpful_self_help_feedback_resolves_requester_ticket(mongo_context):
    _insert_ticket(
        mongo_context["db"], "self-help-ticket", "user-1",
        selfHelpGuidance="Restart the approved client and test again.", selfHelpFeedback=None,
    )
    response = client.post(
        "/api/tickets/self-help-ticket/self-help-feedback",
        headers=mongo_context["user"],
        json={"helpful": True},
    )
    assert response.status_code == 200
    assert response.json()["ticket"]["status"] == "Resolved"
    assert response.json()["ticket"]["selfHelpFeedback"] == "helpful"
    assert mongo_context["db"].statusHistory.find_one({"ticketId": "self-help-ticket"})["to"] == "Resolved"


def test_unhelpful_self_help_feedback_keeps_ticket_in_agent_queue(mongo_context):
    _insert_ticket(mongo_context["db"], "needs-agent", "user-1", selfHelpGuidance="Try one safe check.")
    response = client.post(
        "/api/tickets/needs-agent/self-help-feedback",
        headers=mongo_context["user"],
        json={"helpful": False},
    )
    assert response.status_code == 200
    assert response.json()["ticket"]["status"] == "New"
    assert response.json()["ticket"]["selfHelpFeedback"] == "not-helpful"


def test_ticket_creation_validates_required_lengths(demo_mode):
    response = client.post(
        "/api/tickets",
        headers=_login("sarah@quickdesk.io", "user123"),
        json={"title": "x", "description": "short", "department": "IT"},
    )
    assert response.status_code == 422


def test_requester_cannot_access_administrator_dashboard(demo_mode):
    response = client.get(
        "/api/admin/dashboard", headers=_login("sarah@quickdesk.io", "user123")
    )
    assert response.status_code == 403


# Persistent MongoDB-mode API tests


def test_database_login_creates_audit_records(mongo_context):
    assert mongo_context["db"].auditLogs.count_documents({"action": "LOGIN"}) == 3


def test_database_login_rejects_wrong_password(mongo_context):
    response = client.post(
        "/api/auth/login", json={"email": "user@test.local", "password": "not-the-password"}
    )
    assert response.status_code == 401


def test_disabled_database_account_cannot_log_in(mongo_context):
    mongo_context["db"].users.update_one({"_id": "user-1"}, {"$set": {"active": False}})
    response = client.post(
        "/api/auth/login", json={"email": "user@test.local", "password": "user-password"}
    )
    assert response.status_code == 401


def test_disabling_account_invalidates_existing_token(mongo_context):
    mongo_context["db"].users.update_one({"_id": "user-1"}, {"$set": {"active": False}})
    response = client.get("/api/profile", headers=mongo_context["user"])
    assert response.status_code == 401
    assert response.json()["detail"] == "Account is unavailable"


def test_role_change_is_enforced_for_existing_token(mongo_context):
    mongo_context["db"].users.update_one({"_id": "admin-1"}, {"$set": {"role": "user"}})
    response = client.get("/api/admin/dashboard", headers=mongo_context["admin"])
    assert response.status_code == 403


def test_legacy_plaintext_password_is_migrated_to_hash(mongo_context):
    test_db = mongo_context["db"]
    test_db.users.insert_one(
        {"_id": "legacy-1", "name": "Legacy User", "email": "legacy@test.local", "password": "legacy-password", "role": "user", "active": True}
    )
    response = client.post(
        "/api/auth/login", json={"email": "legacy@test.local", "password": "legacy-password"}
    )
    migrated = test_db.users.find_one({"_id": "legacy-1"})
    assert response.status_code == 200
    assert "password" not in migrated
    assert verify_password("legacy-password", migrated["passwordHash"])


def test_profile_update_is_persisted_and_sanitized(mongo_context):
    response = client.put(
        "/api/profile",
        headers=mongo_context["user"],
        json={"name": "Updated Requester", "contact": "+94 77 555 0101", "department": "Finance", "position": "Analyst"},
    )
    payload = response.json()["user"]
    assert response.status_code == 200
    assert payload["name"] == "Updated Requester"
    assert payload["position"] == "Analyst"
    assert "passwordHash" not in payload


def test_password_change_rejects_incorrect_current_password(mongo_context):
    response = client.put(
        "/api/profile/password",
        headers=mongo_context["user"],
        json={"currentPassword": "incorrect", "newPassword": "replacement-password"},
    )
    assert response.status_code == 400


def test_password_change_allows_login_with_new_password(mongo_context):
    response = client.put(
        "/api/profile/password",
        headers=mongo_context["user"],
        json={"currentPassword": "user-password", "newPassword": "replacement-password"},
    )
    new_login = client.post(
        "/api/auth/login", json={"email": "user@test.local", "password": "replacement-password"}
    )
    old_login = client.post(
        "/api/auth/login", json={"email": "user@test.local", "password": "user-password"}
    )
    assert response.status_code == 200
    assert new_login.status_code == 200
    assert old_login.status_code == 401


def test_ticket_creation_persists_audit_and_notification(mongo_context):
    test_db = mongo_context["db"]
    response = client.post(
        "/api/tickets",
        headers=mongo_context["user"],
        json={
            "title": "Payroll unavailable for all users",
            "description": "Emergency outage blocks the monthly payroll run for all users.",
            "department": "Finance",
            "impactLevel": "Critical",
            "isEmergency": True,
        },
    )
    ticket_id = response.json()["ticket"]["_id"]
    assert response.status_code == 200
    assert test_db.tickets.count_documents({"_id": ObjectId(ticket_id)}) == 1
    assert test_db.auditLogs.count_documents({"action": "TICKET_CREATED"}) == 1
    assert test_db.notifications.count_documents({"userId": "user-1"}) == 1


def test_requester_ticket_list_is_limited_to_ownership(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(test_db, "mine", "user-1")
    _insert_ticket(test_db, "theirs", "user-2")
    response = client.get("/api/tickets", headers=mongo_context["user"])
    assert response.status_code == 200
    assert [ticket["_id"] for ticket in response.json()["tickets"]] == ["mine"]


def test_requester_cannot_read_another_users_ticket(mongo_context):
    _insert_ticket(mongo_context["db"], "private-ticket", "user-2")
    response = client.get("/api/tickets/private-ticket", headers=mongo_context["user"])
    assert response.status_code == 403


def test_administrator_can_read_any_ticket(mongo_context):
    _insert_ticket(mongo_context["db"], "admin-visible", "user-2")
    response = client.get("/api/tickets/admin-visible", headers=mongo_context["admin"])
    assert response.status_code == 200


def test_requester_cannot_update_ticket_status(mongo_context):
    _insert_ticket(mongo_context["db"])
    response = client.put(
        "/api/tickets/ticket-1", headers=mongo_context["user"], json={"status": "In Progress"}
    )
    assert response.status_code == 403


def test_administrator_status_update_creates_history_and_notification(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(test_db)
    response = client.put(
        "/api/tickets/ticket-1",
        headers=mongo_context["admin"],
        json={"status": "In Progress", "assignedTo": "Test Administrator"},
    )
    assert response.status_code == 200
    assert test_db.statusHistory.count_documents({"ticketId": "ticket-1", "from": "New", "to": "In Progress"}) == 1
    assert test_db.notifications.count_documents({"userId": "user-1", "title": "Ticket In Progress"}) == 1


def test_administrator_status_update_sends_requester_email(mongo_context, monkeypatch):
    _insert_ticket(mongo_context["db"], ticketNumber=27)
    delivered = []

    async def capture(ticket, subject, body):
        delivered.append((ticket, subject, body))
        return True

    monkeypatch.setattr(backend, "_notify_requester_by_email", capture)
    response = client.put(
        "/api/tickets/ticket-1",
        headers=mongo_context["admin"],
        json={"status": "Resolved", "resolution": "Reset the VPN profile and verified connectivity."},
    )
    assert response.status_code == 200
    assert len(delivered) == 1
    assert delivered[0][1] == "QuickDesk Ticket #000027: Resolved"
    assert "is now Resolved" in delivered[0][2]


def test_non_status_ticket_update_does_not_send_requester_email(mongo_context, monkeypatch):
    _insert_ticket(mongo_context["db"])
    delivered = []

    async def capture(*args):
        delivered.append(args)
        return True

    monkeypatch.setattr(backend, "_notify_requester_by_email", capture)
    response = client.put(
        "/api/tickets/ticket-1",
        headers=mongo_context["admin"],
        json={"assignedTo": "Test Administrator"},
    )
    assert response.status_code == 200
    assert delivered == []


def test_administrator_update_of_missing_ticket_returns_not_found(mongo_context):
    response = client.put(
        "/api/tickets/does-not-exist", headers=mongo_context["admin"], json={"status": "Closed"}
    )
    assert response.status_code == 404


def test_ticket_update_rejects_unknown_status(mongo_context):
    _insert_ticket(mongo_context["db"])
    response = client.put(
        "/api/tickets/ticket-1", headers=mongo_context["admin"], json={"status": "Deleted"}
    )
    assert response.status_code == 422


def test_ticket_update_rejects_empty_change(mongo_context):
    _insert_ticket(mongo_context["db"])
    response = client.put(
        "/api/tickets/ticket-1", headers=mongo_context["admin"], json={}
    )
    assert response.status_code == 400


def test_requester_can_add_public_comment_to_own_ticket(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(test_db)
    response = client.post(
        "/api/tickets/ticket-1/comments",
        headers=mongo_context["user"],
        json={"content": "The error remains after a restart.", "type": "public"},
    )
    assert response.status_code == 200
    assert test_db.comments.count_documents({"ticketId": "ticket-1", "type": "public"}) == 1


def test_administrator_public_comment_notifies_ticket_requester(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(test_db)
    response = client.post(
        "/api/tickets/ticket-1/comments",
        headers=mongo_context["admin"],
        json={"content": "Please retry the approved VPN connection.", "type": "public"},
    )
    notification = test_db.notifications.find_one(
        {"userId": "user-1", "ticketId": "ticket-1", "type": "reply"}
    )
    assert response.status_code == 200
    assert notification["read"] is False
    assert notification["title"] == "New reply on Ticket #000001"


def test_administrator_public_comment_sends_requester_email(mongo_context, monkeypatch):
    _insert_ticket(mongo_context["db"], ticketNumber=12)
    delivered = []

    async def capture(ticket, subject, body):
        delivered.append((ticket, subject, body))
        return True

    monkeypatch.setattr(backend, "_notify_requester_by_email", capture)
    response = client.post(
        "/api/tickets/ticket-1/comments",
        headers=mongo_context["admin"],
        json={"content": "Please reconnect after the approved profile reset.", "type": "public"},
    )
    assert response.status_code == 200
    assert len(delivered) == 1
    assert delivered[0][1] == "QuickDesk reply on Ticket #000012"
    assert "approved profile reset" in delivered[0][2]


def test_administrator_internal_comment_does_not_notify_requester(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(test_db)
    response = client.post(
        "/api/tickets/ticket-1/comments",
        headers=mongo_context["admin"],
        json={"content": "Internal diagnostic note only.", "type": "internal"},
    )
    assert response.status_code == 200
    assert test_db.notifications.count_documents({"userId": "user-1"}) == 0


def test_administrator_internal_comment_does_not_send_requester_email(mongo_context, monkeypatch):
    _insert_ticket(mongo_context["db"])
    delivered = []

    async def capture(*args):
        delivered.append(args)
        return True

    monkeypatch.setattr(backend, "_notify_requester_by_email", capture)
    response = client.post(
        "/api/tickets/ticket-1/comments",
        headers=mongo_context["admin"],
        json={"content": "Private diagnostic note for technicians.", "type": "internal"},
    )
    assert response.status_code == 200
    assert delivered == []


def test_requester_cannot_add_internal_comment(mongo_context):
    _insert_ticket(mongo_context["db"])
    response = client.post(
        "/api/tickets/ticket-1/comments",
        headers=mongo_context["user"],
        json={"content": "Requester must not create this.", "type": "internal"},
    )
    assert response.status_code == 403


def test_requester_comment_list_hides_internal_notes(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(test_db)
    for comment_type in ("public", "internal"):
        test_db.comments.insert_one(
            {"_id": f"comment-{comment_type}", "ticketId": "ticket-1", "authorId": "admin-1", "content": f"{comment_type} note", "type": comment_type, "createdAt": backend._utcnow()}
        )
    response = client.get("/api/tickets/ticket-1/comments", headers=mongo_context["user"])
    assert response.status_code == 200
    assert [comment["type"] for comment in response.json()["comments"]] == ["public"]


def test_administrator_comment_list_includes_internal_notes(mongo_context):
    test_db = mongo_context["db"]
    _insert_ticket(test_db)
    test_db.comments.insert_one(
        {"_id": "internal-1", "ticketId": "ticket-1", "authorId": "admin-1", "content": "Internal diagnostic note", "type": "internal", "createdAt": backend._utcnow()}
    )
    response = client.get("/api/tickets/ticket-1/comments", headers=mongo_context["admin"])
    assert response.status_code == 200
    assert response.json()["comments"][0]["type"] == "internal"


def test_user_can_mark_owned_notification_as_read(mongo_context):
    test_db = mongo_context["db"]
    test_db.notifications.insert_one(
        {"_id": "notification-1", "userId": "user-1", "read": False, "createdAt": backend._utcnow()}
    )
    response = client.put("/api/notifications/notification-1/read", headers=mongo_context["user"])
    assert response.status_code == 200
    assert test_db.notifications.find_one({"_id": "notification-1"})["read"] is True


def test_user_cannot_mark_another_users_notification(mongo_context):
    mongo_context["db"].notifications.insert_one(
        {"_id": "notification-2", "userId": "user-2", "read": False, "createdAt": backend._utcnow()}
    )
    response = client.put("/api/notifications/notification-2/read", headers=mongo_context["user"])
    assert response.status_code == 404


def test_knowledge_base_returns_persisted_articles(mongo_context):
    mongo_context["db"].knowledgeBase.insert_one(
        {"_id": "kb-1", "title": "VPN Guide", "category": "Network", "content": "Restart safely."}
    )
    response = client.get("/api/knowledge-base", headers=mongo_context["admin"])
    assert response.status_code == 200
    assert response.json()["articles"][0]["title"] == "VPN Guide"


def test_administrator_can_create_edit_and_delete_knowledge_article(mongo_context):
    created = client.post(
        "/api/knowledge-base",
        headers=mongo_context["admin"],
        json={
            "title": "Safe VPN Recovery",
            "category": "Network",
            "content": "Verify internet access, record the error, and follow the approved VPN recovery steps.",
            "tags": [" VPN ", "network", "vpn"],
        },
    )
    assert created.status_code == 201
    article = created.json()["article"]
    assert article["tags"] == ["vpn", "network"]

    updated = client.put(
        f"/api/knowledge-base/{article['_id']}",
        headers=mongo_context["admin"],
        json={"content": "Verify internet access, record the exact error, renew the approved profile, and test two internal services."},
    )
    assert updated.status_code == 200
    assert "exact error" in updated.json()["article"]["content"]

    deleted = client.delete(f"/api/knowledge-base/{article['_id']}", headers=mongo_context["admin"])
    assert deleted.status_code == 200
    assert mongo_context["db"].knowledgeBase.count_documents({}) == 0
    actions = [record["action"] for record in mongo_context["db"].auditLogs.find()]
    assert {"KNOWLEDGE_CREATED", "KNOWLEDGE_UPDATED", "KNOWLEDGE_DELETED"}.issubset(actions)


@pytest.mark.parametrize("method", ["post", "put", "delete"])
def test_requester_cannot_manage_knowledge_articles(mongo_context, method):
    mongo_context["db"].knowledgeBase.insert_one(
        {"_id": "kb-secure", "title": "Protected article", "category": "Security", "content": "This article is long enough for the validation contract."}
    )
    payload = {"title": "Changed article", "category": "Security", "content": "A requester must not be able to publish this changed article."}
    path = "/api/knowledge-base" if method == "post" else "/api/knowledge-base/kb-secure"
    response = client.request(method.upper(), path, headers=mongo_context["user"], json=payload if method != "delete" else None)
    assert response.status_code == 403


def test_requester_cannot_view_company_knowledge_base(mongo_context):
    response = client.get("/api/knowledge-base", headers=mongo_context["user"])
    assert response.status_code == 403


def test_personal_support_notes_are_private_and_editable(mongo_context):
    created = client.post(
        "/api/my-support-notes",
        headers=mongo_context["user"],
        json={"title": "Laptop details", "content": "Asset label is FIN-LT-04. Never store a password here."},
    )
    assert created.status_code == 201
    note_id = created.json()["note"]["_id"]
    assert client.get("/api/my-support-notes", headers=mongo_context["other"]).json()["notes"] == []
    assert client.put(f"/api/my-support-notes/{note_id}", headers=mongo_context["other"], json={"content": "Trying to read another user's note."}).status_code == 404
    updated = client.put(f"/api/my-support-notes/{note_id}", headers=mongo_context["user"], json={"content": "Asset label FIN-LT-04; ask support about the approved VPN profile."})
    assert updated.status_code == 200
    assert "VPN profile" in updated.json()["note"]["content"]
    assert client.delete(f"/api/my-support-notes/{note_id}", headers=mongo_context["user"]).status_code == 200


def test_ticket_attachment_is_persisted_and_available_to_owner_and_admin(mongo_context):
    raw = b"QuickDesk attachment evidence"
    payload = {
        "title": "Screenshot of printer error",
        "description": "The requester attached a safe text evidence file for the administrator.",
        "department": "IT",
        "attachments": [{
            "name": "printer-error.txt",
            "contentType": "text/plain",
            "size": len(raw),
            "dataBase64": base64.b64encode(raw).decode("ascii"),
        }],
    }
    created = client.post("/api/tickets", headers=mongo_context["user"], json=payload)
    assert created.status_code == 200
    ticket = created.json()["ticket"]
    assert ticket["attachments"] == [{"index": 0, "name": "printer-error.txt", "contentType": "text/plain", "size": len(raw), "available": True}]
    assert "dataBase64" not in ticket["attachments"][0]

    for headers in (mongo_context["user"], mongo_context["admin"]):
        downloaded = client.get(f"/api/tickets/{ticket['_id']}/attachments/0", headers=headers)
        assert downloaded.status_code == 200
        assert downloaded.content == raw
        assert "no-store" in downloaded.headers["cache-control"]

    forbidden = client.get(f"/api/tickets/{ticket['_id']}/attachments/0", headers=mongo_context["other"])
    assert forbidden.status_code == 403


def test_ticket_rejects_invalid_attachment_size(mongo_context):
    response = client.post(
        "/api/tickets",
        headers=mongo_context["user"],
        json={
            "title": "Invalid evidence upload",
            "description": "The declared file size does not match the uploaded content.",
            "department": "IT",
            "attachments": [{"name": "evidence.txt", "contentType": "text/plain", "size": 999, "dataBase64": base64.b64encode(b"short").decode("ascii")}],
        },
    )
    assert response.status_code == 422


def test_assets_are_sorted_by_asset_identifier(mongo_context):
    mongo_context["db"].assets.insert_many(
        [
            {"_id": "asset-2", "assetId": "ASSET-002", "name": "Monitor"},
            {"_id": "asset-1", "assetId": "ASSET-001", "name": "Laptop"},
        ]
    )
    response = client.get("/api/assets", headers=mongo_context["user"])
    assert response.status_code == 200
    assert [asset["assetId"] for asset in response.json()["assets"]] == ["ASSET-001", "ASSET-002"]


def test_administrator_can_manage_asset_with_protected_image(mongo_context):
    raw = b"safe-image-bytes"
    created = client.post(
        "/api/assets",
        headers=mongo_context["admin"],
        json={
            "assetId": "ASSET-IMG-001", "name": "Finance Laptop", "type": "Laptop",
            "department": "Finance", "status": "In Use", "purchaseDate": "2026-08-01",
            "image": {"name": "laptop.jpg", "contentType": "image/jpeg", "size": len(raw), "dataBase64": base64.b64encode(raw).decode("ascii")},
        },
    )
    assert created.status_code == 201
    asset = created.json()["asset"]
    assert asset["image"]["available"] is True
    assert "dataBase64" not in asset["image"]
    image = client.get(f"/api/assets/{asset['_id']}/image", headers=mongo_context["admin"])
    assert image.status_code == 200 and image.content == raw
    updated = client.put(f"/api/assets/{asset['_id']}", headers=mongo_context["admin"], json={"status": "Under Maintenance", "removeImage": True})
    assert updated.status_code == 200
    assert updated.json()["asset"]["image"] is None
    assert client.delete(f"/api/assets/{asset['_id']}", headers=mongo_context["admin"]).status_code == 200


def test_requester_cannot_create_asset(mongo_context):
    response = client.post(
        "/api/assets", headers=mongo_context["user"],
        json={"assetId": "NO-ACCESS", "name": "Blocked asset", "type": "Laptop", "department": "IT", "status": "Available"},
    )
    assert response.status_code == 403


def test_administrator_dashboard_calculates_operational_counts(mongo_context):
    test_db = mongo_context["db"]
    now = backend._utcnow()
    _insert_ticket(test_db, "open-critical", priority="Critical", slaDeadline=now - timedelta(hours=1))
    _insert_ticket(test_db, "closed", status="Closed", priority="Low", slaDeadline=now - timedelta(hours=2))
    response = client.get("/api/admin/dashboard", headers=mongo_context["admin"])
    assert response.status_code == 200
    assert response.json() == {"total": 2, "open": 1, "closed": 1, "critical": 1, "slaViolations": 1}


def test_report_metrics_calculate_acknowledgement_resolution_and_timeline(mongo_context):
    created = backend._utcnow() - timedelta(hours=5)
    _insert_ticket(
        mongo_context["db"], "report-ticket", status="Resolved", createdAt=created,
        updatedAt=created + timedelta(hours=3), resolvedAt=created + timedelta(hours=3),
    )
    mongo_context["db"].statusHistory.insert_one(
        {"ticketId": "report-ticket", "from": "New", "to": "Acknowledged", "createdAt": created + timedelta(hours=1)}
    )
    response = client.get(
        "/api/admin/report-metrics",
        headers=mongo_context["admin"],
        params={"start": (created - timedelta(hours=1)).isoformat(), "end": (created + timedelta(hours=6)).isoformat(), "bucket": "hourly"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["averageAcknowledgementMinutes"] == 60.0
    assert data["averageResolutionMinutes"] == 180.0
    assert sum(point["created"] for point in data["timeline"]) == 1
    assert sum(point["resolved"] for point in data["timeline"]) == 1


def test_administrator_audit_log_endpoint_returns_records(mongo_context):
    response = client.get("/api/admin/audit-logs", headers=mongo_context["admin"])
    assert response.status_code == 200
    assert len(response.json()["logs"]) == 3


def test_administrator_user_list_never_exposes_password_hashes(mongo_context):
    response = client.get("/api/admin/users", headers=mongo_context["admin"])
    assert response.status_code == 200
    assert len(response.json()["users"]) == 3
    assert all("passwordHash" not in user for user in response.json()["users"])


def test_logout_creates_audit_record(mongo_context):
    response = client.post("/api/auth/logout", headers=mongo_context["user"])
    assert response.status_code == 200
    assert mongo_context["db"].auditLogs.count_documents({"action": "LOGOUT"}) == 1
