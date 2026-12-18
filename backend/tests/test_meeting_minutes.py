"""
Meeting Minutes feature tests:
- creating HOD meeting minutes with tasks allocates real action items (visible in /action-items)
- resolving a task on time vs late is reflected in the meeting's task_summary
- overdue (unresolved, past due_date) tasks are counted as overdue, not pending
- add-task-to-existing-minutes endpoint
"""
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import requests

BASE = os.environ["EXPO_PUBLIC_BACKEND_URL"].rstrip("/") if os.environ.get("EXPO_PUBLIC_BACKEND_URL") else None
if not BASE:
    with open("/app/frontend/.env") as f:
        for ln in f:
            if ln.startswith("EXPO_PUBLIC_BACKEND_URL="):
                BASE = ln.split("=", 1)[1].strip().strip('"').rstrip("/")
                break
assert BASE, "EXPO_PUBLIC_BACKEND_URL missing"
API = f"{BASE}/api"

ADMIN = {"email": "admin@citypark.com", "password": "CityPark2026!"}


@pytest.fixture(scope="module")
def admin_token():
    r = requests.post(f"{API}/auth/login", json=ADMIN, timeout=15)
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


@pytest.fixture
def admin_hdr(admin_token):
    return {"Authorization": f"Bearer {admin_token}"}


def _past_date(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).date().isoformat()


def _future_date(days: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days)).date().isoformat()


class TestMeetingMinutes:
    minutes_id = None
    task_on_time_id = None
    task_late_id = None
    task_overdue_id = None

    def test_requires_auth(self):
        r = requests.get(f"{API}/meeting-minutes", timeout=10)
        assert r.status_code == 403

    def test_create_with_tasks(self, admin_hdr):
        r = requests.post(f"{API}/meeting-minutes", headers=admin_hdr, json={
            "department": "Housekeeping",
            "title": "TEST_mom Daily HOD Meeting",
            "attendees": ["HOD Housekeeping", "GM"],
            "notes": "Discussed linen shortage on floor 3.",
            "tasks": [
                {"title": "TEST_mom order linen", "assignee": "Asha", "due_date": _future_date(2)},
                {"title": "TEST_mom audit minibar stock", "priority": "high"},
            ],
        }, timeout=15)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["department"] == "Housekeeping"
        assert len(body["tasks"]) == 2
        assert body["task_summary"]["total"] == 2
        assert body["task_summary"]["pending"] == 2
        TestMeetingMinutes.minutes_id = body["id"]
        TestMeetingMinutes.task_on_time_id = body["tasks"][0]["id"]
        TestMeetingMinutes.task_late_id = body["tasks"][1]["id"]

    def test_task_allocated_as_real_action_item(self, admin_hdr):
        r = requests.get(f"{API}/action-items", headers=admin_hdr, timeout=10)
        assert r.status_code == 200
        ids = {i["id"] for i in r.json()}
        assert TestMeetingMinutes.task_on_time_id in ids
        assert TestMeetingMinutes.task_late_id in ids

    def test_add_task_to_existing_minutes(self, admin_hdr):
        r = requests.post(
            f"{API}/meeting-minutes/{TestMeetingMinutes.minutes_id}/tasks",
            headers=admin_hdr,
            json={"title": "TEST_mom follow up with vendor", "due_date": _past_date(1)},
            timeout=10,
        )
        assert r.status_code == 200, r.text
        task = r.json()
        assert task["meeting_minutes_id"] == TestMeetingMinutes.minutes_id
        assert task["department"] == "Housekeeping"  # inherited from the meeting
        TestMeetingMinutes.task_overdue_id = task["id"]

    def test_summary_counts_overdue_task(self, admin_hdr):
        r = requests.get(f"{API}/meeting-minutes/{TestMeetingMinutes.minutes_id}", headers=admin_hdr, timeout=10)
        assert r.status_code == 200
        summary = r.json()["task_summary"]
        assert summary["total"] == 3
        assert summary["overdue"] == 1
        assert summary["pending"] == 2

    def test_resolve_on_time_vs_late(self, admin_hdr):
        # on-time: due in the future, resolved now
        r = requests.patch(f"{API}/action-items/{TestMeetingMinutes.task_on_time_id}", headers=admin_hdr, json={
            "status": "resolved", "resolution_photo_base64": "Zm9vYmFy",
        }, timeout=10)
        assert r.status_code == 200
        assert r.json()["resolved_at"] is not None

        # late: force due_date into the past, then resolve
        requests.patch(f"{API}/action-items/{TestMeetingMinutes.task_late_id}", headers=admin_hdr, json={
            "due_date": _past_date(3),
        }, timeout=10)
        r = requests.patch(f"{API}/action-items/{TestMeetingMinutes.task_late_id}", headers=admin_hdr, json={
            "status": "resolved", "resolution_photo_base64": "Zm9vYmFy",
        }, timeout=10)
        assert r.status_code == 200

        r = requests.get(f"{API}/meeting-minutes/{TestMeetingMinutes.minutes_id}", headers=admin_hdr, timeout=10)
        summary = r.json()["task_summary"]
        assert summary["resolved_on_time"] == 1
        assert summary["resolved_late"] == 1
        assert summary["overdue"] == 1  # the still-open vendor follow-up

    def test_update_minutes_notes(self, admin_hdr):
        r = requests.patch(f"{API}/meeting-minutes/{TestMeetingMinutes.minutes_id}", headers=admin_hdr, json={
            "notes": "Updated: linen ordered, minibar audit in progress.",
        }, timeout=10)
        assert r.status_code == 200
        assert "Updated" in r.json()["notes"]

    def test_list_includes_this_meeting(self, admin_hdr):
        r = requests.get(f"{API}/meeting-minutes", headers=admin_hdr, timeout=10)
        assert r.status_code == 200
        match = [m for m in r.json() if m["id"] == TestMeetingMinutes.minutes_id]
        assert match
        assert match[0]["task_summary"]["total"] == 3

    def test_cleanup(self, admin_hdr):
        requests.delete(f"{API}/action-items/{TestMeetingMinutes.task_on_time_id}", headers=admin_hdr, timeout=10)
        requests.delete(f"{API}/action-items/{TestMeetingMinutes.task_late_id}", headers=admin_hdr, timeout=10)
        requests.delete(f"{API}/action-items/{TestMeetingMinutes.task_overdue_id}", headers=admin_hdr, timeout=10)
        r = requests.delete(f"{API}/meeting-minutes/{TestMeetingMinutes.minutes_id}", headers=admin_hdr, timeout=10)
        assert r.status_code == 200

    def test_delete_missing_minutes_404(self, admin_hdr):
        r = requests.delete(f"{API}/meeting-minutes/{uuid.uuid4()}", headers=admin_hdr, timeout=10)
        assert r.status_code == 404
