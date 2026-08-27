"""Idempotently add a realistic QuickDesk IT ticket demonstration dataset."""

from __future__ import annotations

from datetime import timedelta

import app as backend


SAMPLE_DESCRIPTIONS = [
    "The problem started this morning and is preventing normal work. The requester has restarted once and recorded the visible error.",
    "This affects one assigned device. Basic cable and power checks were completed, but the issue continues.",
    "The service worked yesterday. The requester can access other company systems and needs this restored before the next business deadline.",
    "Two users in the same department reported the same behaviour. No password or confidential information was included in the ticket.",
    "The requester supplied the device name, location and time of failure so the support team can reproduce the problem.",
]


def seed_sample_tickets() -> tuple[int, int]:
    if backend.db is None:
        raise RuntimeError("MongoDB is not connected; sample tickets were not inserted.")

    requester = backend.db.users.find_one({"role": {"$ne": "admin"}})
    administrator = backend.db.users.find_one({"role": "admin"})
    if not requester or not administrator:
        raise RuntimeError("An active requester and administrator are required before seeding tickets.")

    cases = backend._historical_it_resolution_cases()[:30]
    statuses = [
        "New", "Acknowledged", "Assigned", "In Progress", "Waiting for User",
        "Resolved", "Closed", "Reopened", "In Progress", "Resolved",
    ]
    priorities = ["High", "Medium", "Low", "Medium", "High", "Medium"]
    now = backend._utcnow()
    inserted = 0

    for index, case in enumerate(cases, start=1):
        sample_key = f"portfolio-it-ticket-{index:02d}"
        if backend.db.tickets.find_one({"sampleKey": sample_key}, {"_id": 1}):
            continue

        status = statuses[(index - 1) % len(statuses)]
        priority = priorities[(index - 1) % len(priorities)]
        created_at = now - timedelta(days=index, hours=(index * 3) % 20)
        is_resolved = status in {"Resolved", "Closed"}
        ticket = {
            "sampleKey": sample_key,
            "source": "portfolio-sample",
            "ticketNumber": backend._next_ticket_number(),
            "title": case["title"],
            "description": SAMPLE_DESCRIPTIONS[(index - 1) % len(SAMPLE_DESCRIPTIONS)],
            "department": "IT",
            "subcategory": case["subcategory"],
            "impactLevel": priority,
            "isEmergency": priority == "Critical",
            "status": status,
            "priority": priority,
            "aiConfidence": round(0.76 + ((index % 9) * 0.02), 2),
            "sentiment": "Urgent" if priority == "High" else "Neutral",
            "estimatedResolution": "8 hours" if priority == "High" else "2 business days",
            "tags": case["tags"],
            "submittedBy": requester["_id"],
            "assignedDept": "IT",
            "assignedTo": administrator["_id"] if status not in {"New", "Acknowledged"} else None,
            "attachments": [],
            "createdAt": created_at,
            "updatedAt": created_at + timedelta(hours=4 if is_resolved else 1),
            "slaDeadline": created_at + timedelta(hours=8 if priority == "High" else 48),
        }
        if is_resolved:
            ticket["resolution"] = case["resolution"]
            ticket["resolvedAt"] = ticket["updatedAt"]
        result = backend.db.tickets.insert_one(ticket)
        backend.db.statusHistory.insert_one(
            {
                "ticketId": str(result.inserted_id),
                "from": None,
                "to": status,
                "changedBy": administrator["_id"],
                "note": "Portfolio demonstration ticket",
                "createdAt": ticket["updatedAt"],
            }
        )
        inserted += 1

    total = backend.db.tickets.count_documents({})
    return inserted, total


if __name__ == "__main__":
    added, total_count = seed_sample_tickets()
    print(f"Sample IT tickets added: {added}; total tickets now: {total_count}")
