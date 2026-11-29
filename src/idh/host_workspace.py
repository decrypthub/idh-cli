"""Local CLI configuration transfer and read-only device diagnostics.

This is PC configuration, not device settings, capture history or artifact bytes.
Import never contacts a phone. A revision fence and recoverable original-byte
backup prevent one browser from silently replacing another browser's edits.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.client import HTTPException
import hashlib
import json
import math
import os
from pathlib import Path
import stat
import tempfile
import threading
from urllib.parse import urlsplit
import uuid

from . import __version__
from .config import config_path
from .configuration_io import locked_paths, prepare_transaction, recover_pending, finish_transaction
from .contract import DEVICE_PRODUCT_CONTRACT, device_contract_matches
from .device_identity import connection_label
from .device_api import DeviceError
from .models import AppEndpoint
from .settings import DEFAULTS, settings_path

FORMAT = "idh.host-workspace/1"
MAX_BYTES = 256 * 1024
_LOCK = threading.RLock()


class HostWorkspaceError(ValueError):
    def __init__(self, code: str, status: int = 400):
        super().__init__(code)
        self.code, self.status = code, status


def _read(path: Path) -> bytes | None:
    if path.is_symlink():
        raise HostWorkspaceError("linked_configuration", 409)
    if not path.exists():
        return None
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise HostWorkspaceError("linked_configuration", 409)
    with path.open("rb") as handle:
        raw = handle.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HostWorkspaceError("configuration_too_large", 413)
    return raw


def _json(raw: bytes) -> dict:
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise HostWorkspaceError("duplicate_configuration_key")
            result[key] = value
        return result
    try:
        result = json.loads(raw.decode("utf-8"), object_pairs_hook=pairs,
                            parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    except (ValueError, UnicodeError) as error:
        if isinstance(error, HostWorkspaceError):
            raise
        raise HostWorkspaceError("invalid_configuration_json") from error
    if not isinstance(result, dict):
        raise HostWorkspaceError("invalid_configuration_json")
    return result


def _snapshot() -> tuple[bytes | None, bytes | None]:
    paths = config_path(), settings_path()
    if paths[0].absolute() == paths[1].absolute():
        raise HostWorkspaceError("configuration_paths_overlap", 409)
    recover_pending(*paths)
    return _read(paths[0]), _read(paths[1])


def _revision(parts: tuple[bytes | None, bytes | None]) -> str:
    h = hashlib.sha256()
    for part in parts:
        h.update(b"absent\0" if part is None else b"present\0" + len(part).to_bytes(8, "big") + part)
    return h.hexdigest()


def _validate(connections: dict, settings: dict) -> None:
    if set(connections) - {"version", "endpoints", "selected"} or type(connections.get("version")) is not int or connections["version"] != 2:
        raise HostWorkspaceError("invalid_connection_configuration")
    endpoints = connections.get("endpoints")
    if not isinstance(endpoints, list) or len(endpoints) > 256:
        raise HostWorkspaceError("invalid_connection_configuration")
    ids = set()
    for item in endpoints:
        if not isinstance(item, dict) or set(item) - {"url", "kind", "usb", "label"}:
            raise HostWorkspaceError("invalid_connection_configuration")
        url = item.get("url")
        if item.get("kind") is not None and item["kind"] not in {"device", "app"}:
            raise HostWorkspaceError("invalid_connection_configuration")
        if "usb" in item and (not isinstance(item["usb"], str) or not 1 <= len(item["usb"]) <= 128 or not all(c.isascii() and (c.isalnum() or c in "-_") for c in item["usb"])):
            raise HostWorkspaceError("invalid_connection_configuration")
        if "label" in item:
            try:
                connection_label(item["label"])
            except (TypeError, ValueError) as error:
                raise HostWorkspaceError("invalid_connection_configuration") from error
        if not isinstance(url, str) or len(url) > 2048:
            raise HostWorkspaceError("invalid_connection_configuration")
        try:
            parsed = urlsplit(url)
            if parsed.scheme != "http" or parsed.username or parsed.password or parsed.query or parsed.fragment:
                raise ValueError()
            kind = item.get("kind") if isinstance(item, dict) else None
            endpoint = AppEndpoint.from_url(url).with_kind(kind)
            if kind == "device" and url.rstrip("/").casefold() != endpoint.device_url.casefold():
                raise ValueError("device configuration must use /api/device")
            if endpoint.port < 1 or endpoint.port > 65535:
                raise ValueError()
        except ValueError as error:
            raise HostWorkspaceError("invalid_connection_configuration") from error
        identity = endpoint.connection_id.casefold()
        if identity in ids:
            raise HostWorkspaceError("duplicate_connection")
        ids.add(identity)
    selected = connections.get("selected")
    if selected is not None and (not isinstance(selected, str) or selected.casefold() not in ids):
        raise HostWorkspaceError("invalid_selected_connection")
    if set(settings) != set(DEFAULTS) or type(settings.get("version")) is not int or settings["version"] != 1:
        raise HostWorkspaceError("invalid_cli_settings")
    for key, default in DEFAULTS.items():
        value = settings[key]
        if isinstance(default, bool):
            valid = type(value) is bool
        elif isinstance(default, (int, float)):
            valid = type(value) in {int, float} and 0 <= value <= 10**12 and math.isfinite(value)
        else:
            valid = isinstance(value, str) and len(value) <= 4096
        if not valid:
            raise HostWorkspaceError("invalid_cli_settings")
    registry = urlsplit(settings["prompt_registry"])
    if registry.scheme not in {"http", "https"} or not registry.hostname or registry.username or registry.password:
        raise HostWorkspaceError("invalid_cli_settings")


def _document(parts: tuple[bytes | None, bytes | None]) -> dict:
    connections = _json(parts[0]) if parts[0] is not None else {"version": 2, "endpoints": []}
    settings = {**DEFAULTS, **(_json(parts[1]) if parts[1] is not None else {})}
    _validate(connections, settings)
    return {"format": FORMAT, "createdAt": datetime.now(timezone.utc).isoformat(),
            "cliVersion": __version__, "revision": _revision(parts),
            "connections": connections, "settings": settings}


def export_workspace() -> dict:
    with _LOCK, locked_paths((config_path(), settings_path())):
        document = _document(_snapshot())
        if len(json.dumps(document, ensure_ascii=False).encode("utf-8")) > MAX_BYTES:
            raise HostWorkspaceError("configuration_too_large", 413)
        return document


def _atomic_write(path: Path, raw: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="." + path.name + ".", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def restore_workspace(request: dict) -> dict:
    if not isinstance(request, dict) or set(request) != {"confirmed", "expectedRevision", "document"} or request["confirmed"] is not True:
        raise HostWorkspaceError("restore_confirmation_required", 403)
    document = request["document"]
    if not isinstance(document, dict) or set(document) != {"format", "createdAt", "cliVersion", "revision", "connections", "settings"} or document.get("format") != FORMAT:
        raise HostWorkspaceError("invalid_workspace_backup")
    if not isinstance(document["connections"], dict) or not isinstance(document["settings"], dict):
        raise HostWorkspaceError("invalid_workspace_backup")
    _validate(document["connections"], document["settings"])
    raw = json.dumps(document, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(raw) > MAX_BYTES:
        raise HostWorkspaceError("configuration_too_large", 413)
    with _LOCK, locked_paths((config_path(), settings_path())):
        previous = _snapshot()
        if request["expectedRevision"] != _revision(previous):
            raise HostWorkspaceError("host_configuration_conflict", 409)
        recovery = config_path().parent / ("host-recovery-" + uuid.uuid4().hex + ".json")
        recovery_data = {"format": "idh.host-recovery/1", "revision": _revision(previous),
                         "connectionsUtf8": previous[0].decode("utf-8") if previous[0] is not None else None,
                         "settingsUtf8": previous[1].decode("utf-8") if previous[1] is not None else None}
        _atomic_write(recovery, json.dumps(recovery_data, ensure_ascii=False, indent=2).encode("utf-8"))
        paths = config_path(), settings_path()
        after = tuple((json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
                      for value in (document["connections"], document["settings"]))
        prepare_transaction(*paths, previous, after, recovery)
        try:
            for path, value in zip(paths, after):
                _atomic_write(path, value)
        except OSError as error:
            try:
                recover_pending(*paths, prefer_previous=True)
            except (OSError, ValueError) as rollback_error:
                raise HostWorkspaceError("host_restore_recovery_required", 500) from rollback_error
            raise HostWorkspaceError("host_restore_failed_original_restored", 500) from error
        finish_transaction(*paths)
        return {"ok": True, "revision": _revision(_snapshot()), "recoveryFile": str(recovery),
                "requiresReload": True, "phoneStateChanged": False}


def diagnostics(endpoints: list[AppEndpoint], requester) -> dict:
    def check(endpoint: AppEndpoint):
        row = {"connectionId": endpoint.connection_id, "label": endpoint.properties.get("display_name") or endpoint.base_url,
               "deviceApi": endpoint.device_url, "transport": "usb" if endpoint.properties.get("usb_udid") else "lan"}
        try:
            status, data = requester(endpoint, "/health")
            if status != 200 or not isinstance(data, dict) or data.get("service") != "idhjd":
                return {**row, "online": False, "error": "device_unavailable"}
            return {**row, "online": data.get("ok") is True,
                    "contractMatches": device_contract_matches(data.get("productContract")),
                    "productContract": data.get("productContract"),
                    "registeredProcesses": len(data.get("apps", [])) if isinstance(data.get("apps"), list) else None}
        except (HTTPException, OSError, ValueError, DeviceError) as error:
            return {**row, "online": False, "error": type(error).__name__}
    with ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(check, endpoints[:256]))
    return {"ok": True, "cliVersion": __version__, "mcpProvider": "CLI", "deviceProtocol": "idh.device/1",
            "requiredContract": DEVICE_PRODUCT_CONTRACT, "devices": rows,
            "checkedAt": datetime.now(timezone.utc).isoformat()}
