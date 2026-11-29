from __future__ import annotations

import hashlib
import json
import threading
from queue import Queue
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

import pytest

from test_panel_dump_source import BUNDLE, context

READ_PATHS = ["files?path=/", "files/preview?path=/a.txt", "files/download?path=/a.txt",
              "symbols/images", "symbols?image=app&filter=read&limit=50"]


@pytest.mark.parametrize("resource", READ_PATHS)
@pytest.mark.parametrize("explicit", [False, True])
def test_every_process_read_forwards_actual_source_and_preserves_query(context, resource, explicit):
    a, b, request = context
    path = f"/api/apps/{BUNDLE}/tools/{resource}"
    if explicit:
        path += ("&" if "?" in path else "?") + "processGeneration=generation-a"
    code, body, headers = request(path)
    assert code == 200, body
    assert headers.get_all("X-IDH-Process-Generation") == ["generation-a"]
    assert headers.get_all("X-IDH-Process-Pid") == ["101"]
    assert headers.get("Set-Cookie") is None and headers.get("X-Untrusted-Upstream") is None
    original = parse_qs(urlsplit(path).query, keep_blank_values=True)
    forwarded = parse_qs(urlsplit(a["calls"][-1]).query, keep_blank_values=True)
    assert forwarded == {**original, "processGeneration": ["generation-a"]}
    assert not b["calls"]
    code, body, headers = request(path.replace("generation-a", "generation-b"), b)
    assert code == 200 and headers.get("X-IDH-Process-Pid") == "202"
    assert headers.get("X-IDH-Process-Generation") == "generation-b"
    if "download" in resource:
        assert body == b"b-SECRET-ARTIFACT"
    else:
        assert json.loads(body)["marker"] == "b"


@pytest.mark.parametrize("resource", READ_PATHS)
@pytest.mark.parametrize("field,values", [("receipt_generation", []), ("receipt_generation", ["generation-b"]),
    ("receipt_generation", ["generation-a", "generation-a"]),
    ("receipt_generation", ["generation-a, generation-a"]), ("receipt_pid", []),
    ("receipt_pid", ["202"]), ("receipt_pid", ["0101"]), ("receipt_pid", ["101.0"]),
    ("receipt_pid", ["2147483648"]), ("receipt_pid", ["101", "101"]), ("receipt_pid", ["101, 101"])])
def test_all_process_reads_reject_unproven_bodies(context, resource, field, values):
    a, _, request = context
    a[field] = values
    code, body, headers = request(f"/api/apps/{BUNDLE}/tools/{resource}")
    assert code == 409 and b"SECRET-ARTIFACT" not in body
    assert "marker" not in json.loads(body)
    assert headers.get("X-IDH-Process-Generation") is None
    assert headers.get("Content-Type").startswith("application/json")


@pytest.mark.parametrize("resource", READ_PATHS)
@pytest.mark.parametrize("query,error", [("old-generation", "stale_generation"),
    ("generation-a&processGeneration=generation-a", "process_generation_required"),
    ("", "process_generation_required")])
def test_explicit_generation_does_not_fallback_or_hit_a_different_process(context, resource, query, error):
    a, _, request = context
    path = f"/api/apps/{BUNDLE}/tools/{resource}" + ("&" if "?" in resource else "?")
    code, body, _ = request(path + "processGeneration=" + query)
    assert code == 409 and json.loads(body)["error"] == error and not a["calls"]


@pytest.mark.parametrize("resource", READ_PATHS)
def test_implicit_generation_requires_exactly_one_live_process(context, resource):
    a, _, request = context
    a["apps"].append({"bundleId": BUNDLE, "processGeneration": "generation-other", "pid": 303})
    path = f"/api/apps/{BUNDLE}/tools/{resource}"
    code, body, _ = request(path)
    assert code == 409 and json.loads(body)["error"] == "ambiguous_process" and not a["calls"]
    explicit = path + ("&" if "?" in path else "?") + "processGeneration=generation-a"
    code, body, headers = request(explicit)
    assert code == 200 and headers.get("X-IDH-Process-Pid") == "101"
    a["apps"] = []
    code, body, _ = request(path)
    assert code == 409 and json.loads(body)["error"] == "not_online"


@pytest.mark.parametrize("resource", READ_PATHS)
def test_non200_only_preserves_bounded_errors_from_the_bound_actual_process(context, resource):
    a, _, request = context
    a["status"] = 403
    a["json_payload"] = {"ok": False, "error": "permission_denied", "message": "fixture permission", "marker": "a"}
    path = f"/api/apps/{BUNDLE}/tools/{resource}"
    code, body, headers = request(path)
    assert code == 403 and json.loads(body)["error"] == "permission_denied"
    assert headers.get("X-IDH-Process-Generation") == "generation-a"
    a["receipt_generation"] = ["generation-b"]
    a["json_payload"]["marker"] = "b-SECRET"
    code, body, _ = request(path)
    assert code == 409 and b"b-SECRET" not in body
    a["receipt_generation"] = []
    code, body, _ = request(path)
    assert code == 409 and b"b-SECRET" not in body


@pytest.mark.parametrize("resource", READ_PATHS)
def test_process_resource_is_pinned_even_when_another_window_selects_b(context, resource):
    a, b, request = context
    a["hold"] = threading.Event()
    result = Queue()
    worker = threading.Thread(target=lambda: result.put(request(f"/api/apps/{BUNDLE}/tools/{resource}")), daemon=True)
    worker.start()
    assert a["entered"].wait(3)
    code, _, _ = request("/api/devices", body=json.dumps({"action": "select", "id": b["id"]}).encode())
    assert code == 200
    a["hold"].set()
    code, body, headers = result.get(timeout=3)
    assert code == 200 and headers.get("X-IDH-Process-Generation") == "generation-a"
    assert headers.get("X-IDH-Process-Pid") == "101" and not b["calls"]
    if "download" in resource:
        assert body == b"a-SECRET-ARTIFACT"
    else:
        assert json.loads(body)["marker"] == "a"
    worker.join(timeout=3)


def test_binary_download_keeps_all_bytes_beyond_json_budget_and_preview_retains_16mib_budget(context):
    a, _, request = context
    a["binary_payload"] = bytes(range(256)) * (65536 + 1) + b"end\x00\xff"
    expected = hashlib.sha256(a["binary_payload"]).hexdigest()
    code, body, headers = request(f"/api/apps/{BUNDLE}/tools/files/download?path=/large.bin")
    assert code == 200 and len(body) == len(a["binary_payload"])
    assert hashlib.sha256(body).hexdigest() == expected
    assert headers.get_content_type() == "application/octet-stream"
    a["json_payload"] = {"text": "x" * (4 * 1024 * 1024 + 17), "marker": "a"}
    code, body, _ = request(f"/api/apps/{BUNDLE}/tools/files/preview?path=/large.txt")
    assert code == 200 and json.loads(body) == a["json_payload"]


@pytest.mark.parametrize("resource", ["files", "files/preview", "files/download"])
@pytest.mark.parametrize("query_identity", [False, True])
def test_native_percent_only_path_decoding_preserves_spaces_plus_percent_ampersand_and_unicode(context, resource, query_identity):
    a, _, request = context
    literal = "/Documents/空 格+plus%percent&尾.txt"
    a["expected_path"] = literal
    query = {"path": literal}
    if query_identity:
        query["__idhDevice"] = a["id"]
    path = f"/api/apps/{BUNDLE}/tools/{resource}?" + urlencode(query, quote_via=quote)
    code, body, headers = request(path)
    assert code == 200, body
    forwarded = urlsplit(a["calls"][-1]).query
    assert "__idhDevice" not in forwarded and "%20" in forwarded and "+" not in forwarded
    assert "%2B" in forwarded and "%25" in forwarded and "%26" in forwarded
    decoded = [unquote(part.partition("=")[2]) for part in forwarded.split("&") if part.startswith("path=")]
    assert decoded == [literal]
    assert headers.get("X-IDH-Process-Generation") == "generation-a"
    if "download" not in resource:
        assert json.loads(body)["path"] == literal
