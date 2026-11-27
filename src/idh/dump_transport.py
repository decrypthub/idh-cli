"""Dump-only HTTP receipts. Never manufacture provenance from request values."""
from __future__ import annotations

import contextlib
from dataclasses import dataclass
from http.client import HTTPConnection
import re
from typing import Any

from .device_api import DeviceError, read_json_bytes
from .models import AppEndpoint
from .usbmux import resolve_endpoint

GENERATION_HEADER = "X-IDH-Process-Generation"
PID_HEADER = "X-IDH-Process-Pid"


@dataclass(frozen=True)
class DumpReply:
    status: int
    body: bytes
    content_type: str
    source_headers: tuple[tuple[str, str], ...] = ()


def valid_generation(value: Any) -> bool:
    return isinstance(value, str) and 0 < len(value) <= 128 and all(0x21 <= ord(c) <= 0x7e for c in value)


def request_dump(endpoint: AppEndpoint, path: str, *, generation: str, pid: int,
                 body: bytes | None = None, binary: bool = False,
                 json_limit: int = 16 * 1024 * 1024) -> DumpReply:
    endpoint = resolve_endpoint(endpoint)
    headers = {"Accept": "application/octet-stream" if binary else "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    with contextlib.closing(HTTPConnection(endpoint.primary_address, endpoint.port,
                                           timeout=30 if binary else 10)) as connection:
        connection.request("GET" if body is None else "POST", path, body=body, headers=headers)
        response = connection.getresponse()
        content_type = response.headers.get_content_type()
        if response.status != 200:
            # A failure is never returned as an artifact, even if the peer labels it binary.
            if content_type != "application/json":
                raise DeviceError("process_tools_failed", status=502)
            payload = response.read(json_limit + 1)
            if len(payload) > json_limit:
                raise DeviceError("response_too_large", status=413)
            value = read_json_bytes(payload)
            if not isinstance(value, dict) or not isinstance(value.get("error"), str) or not value["error"]:
                raise DeviceError("invalid_dump_error_response")
            status = response.status if response.status in {400, 401, 403, 404, 409, 413, 500, 502, 503, 504} else 502
            return DumpReply(status, payload, "application/json")

        generations = response.headers.get_all(GENERATION_HEADER) or []
        pids = response.headers.get_all(PID_HEADER) or []
        if not generations or not pids:
            raise DeviceError("process_source_missing", "Dump response has no actual process receipt", status=409)
        if len(generations) != 1 or len(pids) != 1:
            raise DeviceError("process_source_invalid", "Duplicate process source headers", status=409)
        actual_generation, raw_pid = generations[0], pids[0]
        if (not valid_generation(actual_generation) or not re.fullmatch(r"[1-9][0-9]{0,9}", raw_pid)
                or int(raw_pid) > 2147483647):
            raise DeviceError("process_source_invalid", "Malformed process source headers", status=409)
        if actual_generation != generation or int(raw_pid) != pid:
            raise DeviceError("process_source_mismatch", "Dump response belongs to another process", status=409)

        # These values are taken from the actual response, not copied from generation/pid.
        receipts = tuple((name, value) for name, value in response.getheaders()
                         if name.casefold() in {GENERATION_HEADER.casefold(), PID_HEADER.casefold()})
        # Receipt validation precedes reading any successful JSON or binary body.
        if binary:
            payload = response.read()
        else:
            payload = response.read(json_limit + 1)
            if len(payload) > json_limit:
                raise DeviceError("response_too_large", status=413)
            if content_type != "application/json" or not isinstance(read_json_bytes(payload), dict):
                raise DeviceError("invalid_dump_response")
        return DumpReply(200, payload, content_type, receipts)
