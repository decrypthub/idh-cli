"""Bounded PC receipt ledger. Never a substitute for the phone's task state.

Only source-fenced replies can confirm tasks/files. Cache files are immutable
copies of actual response bytes; a stale process may only use that local copy.
No retention/cleanup operation here deletes a user's original device or PC file.
"""
from __future__ import annotations

import contextlib
import copy
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
import threading
import time
import unicodedata
import uuid
import weakref
from urllib.parse import unquote

from .config import config_path
from .device_api import DeviceError, read_json_bytes
from .process_transport import ProcessReply, GENERATION_HEADER, PID_HEADER, valid_generation

MAX_INDEX_BYTES = 2 * 1024 * 1024
MAX_TASKS = 256
MAX_ARTIFACTS = 512
MAX_CACHE_BYTES = 256 * 1024 * 1024
MAX_ARTIFACT_BYTES = 128 * 1024 * 1024
CONFIRM_SECONDS = 15
INDEX_LOCK_TIMEOUT = 5.0
_LOCAL_LOCKS = weakref.WeakValueDictionary()
_LOCAL_LOCKS_GUARD = threading.Lock()
_ID = re.compile(r"[0-9a-f]{32}\Z")
_SHA = re.compile(r"[0-9a-f]{64}\Z")
_BUNDLE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,254}\Z")


def artifact_directory() -> Path:
    override = os.environ.get("IDH_ARTIFACT_DIR")
    return Path(override).expanduser() if override else config_path().parent / "artifacts"


def _source(value: dict) -> dict:
    if (not isinstance(value, dict) or not isinstance(value.get("deviceId"), str)
            or not 0 < len(value["deviceId"]) <= 2048
            or not isinstance(value.get("ownershipKey"), str)
            or not 0 < len(value["ownershipKey"]) <= 2048
            or not isinstance(value.get("bundleId"), str) or not _BUNDLE.fullmatch(value["bundleId"])
            or not valid_generation(value.get("processGeneration"))
            or type(value.get("pid")) is not int or not 0 < value["pid"] <= 2147483647):
        raise DeviceError("artifact_source_invalid", status=409)
    return {key: value[key] for key in ("deviceId", "ownershipKey", "bundleId", "processGeneration", "pid")}


def _same(a: dict, b: dict) -> bool:
    return a == b


def _file_identity(source: dict, kind: str, name: str, digest: str) -> list:
    # A known USB owner survives port changes. A LAN owner remains only its
    # registered connection ID; no physical LAN identity is inferred.
    return [source["ownershipKey"], source["bundleId"], source["processGeneration"], source["pid"], kind, name, digest]


def _receipt(reply: ProcessReply, source: dict) -> dict:
    generations = [v for k, v in reply.source_headers if k.casefold() == GENERATION_HEADER.casefold()]
    pids = [v for k, v in reply.source_headers if k.casefold() == PID_HEADER.casefold()]
    if generations != [source["processGeneration"]] or pids != [str(source["pid"])]:
        raise DeviceError("artifact_source_mismatch", status=409)
    return {"headers": list(reply.source_headers), "bodySha256": hashlib.sha256(reply.body).hexdigest(),
            "httpStatus": reply.status}


def _filename(name: str, kind: str, bundle: str, prefix: bytes = b"") -> str:
    base = unquote(name).replace("\\", "/").rsplit("/", 1)[-1]
    base = "".join(c if c.isalnum() or c in "._-" else "-" for c in unicodedata.normalize("NFKC", base))
    base = base.strip(".-")[:120] or bundle[:120]
    # Dump kind is a locator, not a format/task identity. The native transport
    # commonly reports generic octet-stream; only actual known magic can refine
    # its safe extension. IPA is a ZIP container: retain an actual safe .ipa
    # filename for ZIP bytes, never infer it from a locator or MIME alone.
    magic = prefix[:4]
    extension = (".zip" if magic in {b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"}
                 else ".macho" if magic in {b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xfe\xed\xfa\xce"}
                 else ".bin")
    if extension == ".zip" and base.lower().endswith(".ipa"):
        extension = ".ipa"
    for suffix in (".macho", ".zip", ".ipa", ".bin"):
        if base.lower().endswith(suffix):
            base = base[:-len(suffix)].rstrip(".-") or bundle[:120]
            break
    if base.split(".", 1)[0].upper() in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}:
        base = "artifact-" + base
    return base + extension


class ArtifactStore:
    def __init__(self, directory: Path | None = None, *, max_cache_bytes: int = MAX_CACHE_BYTES,
                 max_artifact_bytes: int = MAX_ARTIFACT_BYTES):
        self.directory = Path(directory) if directory is not None else artifact_directory()
        self.index = self.directory / "ledger.json"
        self.cache = self.directory / "cache"
        self.session = uuid.uuid4().hex
        self.max_cache_bytes, self.max_artifact_bytes = max_cache_bytes, max_artifact_bytes
        self.last_error = ""
        # Different ApplicationService/CLI instances in this process share one
        # queue before taking the OS lock. This prevents spin-lock starvation.
        key = os.path.normcase(str(self.directory.resolve()))
        with _LOCAL_LOCKS_GUARD:
            lock = _LOCAL_LOCKS.get(key)
            if lock is None:
                lock = threading.RLock(); _LOCAL_LOCKS[key] = lock
            self._thread_lock = lock

    @contextlib.contextmanager
    def _locked(self):
        # A persistent lock inode avoids replace/delete races across CLI processes.
        deadline = time.monotonic() + INDEX_LOCK_TIMEOUT
        if not self._thread_lock.acquire(timeout=INDEX_LOCK_TIMEOUT):
            raise DeviceError("artifact_index_busy", status=503)
        try:
            self.directory.mkdir(parents=True, exist_ok=True)
            with (self.directory / ".lock").open("a+b") as lock:
                # Windows byte-range locks may cover an empty file. Never write
                # an initialization byte: another instance may already lock it
                # between our empty-size read and flush (PermissionError race).
                while True:
                    try:
                        lock.seek(0)
                        if os.name == "nt":
                            import msvcrt
                            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                        else:
                            import fcntl
                            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                        break
                    except OSError as error:
                        if time.monotonic() >= deadline:
                            raise DeviceError("artifact_index_busy", status=503) from error
                        time.sleep(.02)
                try:
                    yield
                finally:
                    lock.seek(0)
                    if os.name == "nt":
                        import msvcrt
                        msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
                    else:
                        import fcntl
                        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        finally:
            self._thread_lock.release()

    def _load(self) -> dict:
        if not self.index.exists():
            return {"schemaVersion": 2, "tasks": [], "artifacts": []}
        try:
            if self.index.is_symlink() or self.index.stat().st_size > MAX_INDEX_BYTES:
                raise ValueError("index size/link")
            data = read_json_bytes(self.index.read_bytes())
            if (not isinstance(data, dict) or set(data) != {"schemaVersion", "tasks", "artifacts"}
                    or type(data["schemaVersion"]) is not int or data["schemaVersion"] != 2 or not isinstance(data["tasks"], list)
                    or not isinstance(data["artifacts"], list) or len(data["tasks"]) > MAX_TASKS
                    or len(data["artifacts"]) > MAX_ARTIFACTS):
                raise ValueError("index shape")
            ids = set()
            for task in data["tasks"]:
                if (not isinstance(task, dict) or not _ID.fullmatch(task.get("id", "")) or task["id"] in ids
                        or task.get("mode") not in {"bin", "ipa"}
                        or task.get("state") not in {"running", "done", "failed", "unconfirmed", "idle"}
                        or not isinstance(task.get("ready"), dict)
                        or set(task["ready"]) - {"bin", "ipa"}
                        or any(not isinstance(v, str) or len(v) > 256 for v in task["ready"].values())
                        or type(task.get("deviceAccepted")) is not bool
                        or task.get("evidence") not in {"pc-request-intent", "device-start-receipt", "device-rejected-request", "device-status-observation"}
                        or not _ID.fullmatch(task.get("observedSession", ""))
                        or any(k in task and (not isinstance(task[k], str) or len(task[k]) > 512) for k in ("stage", "error"))
                        or ("progress" in task and (type(task["progress"]) is not int or not 0 <= task["progress"] <= 100))
                        or type(task.get("observedAt")) not in {int, float}
                        or type(task.get("createdAt")) not in {int, float}
                        or not math.isfinite(task["observedAt"]) or not math.isfinite(task["createdAt"])):
                    raise ValueError("task shape")
                _source(task["source"]); ids.add(task["id"])
            artifact_ids = set()
            for item in data["artifacts"]:
                if (not isinstance(item, dict) or not _ID.fullmatch(item.get("id", ""))
                        or item["id"] in artifact_ids or item.get("taskId") is not None
                        or item.get("taskCorrelation") != "not-provided-by-device"
                        or set(item) != {"id", "taskId", "taskCorrelation", "source", "kind", "sourceName", "filename", "sha256", "bytes", "receipt", "contentType", "cacheFile", "cacheState", "downloadedAt", "lastDownloadedAt", "downloadCount"}
                        or not _SHA.fullmatch(item.get("sha256", ""))
                        or type(item.get("bytes")) is not int or item["bytes"] <= 0
                        or item.get("kind") not in {"bin", "ipa", "image"}
                        or not isinstance(item.get("filename"), str)
                        or not 0 < len(item["filename"]) <= 140 or any(c in item["filename"] for c in "\r\n/\\\"")
                        or not isinstance(item.get("sourceName"), str) or len(item["sourceName"]) > 512
                        or item.get("cacheState") not in {"cached", "item_budget_exceeded", "cache_budget_exceeded", "existing_cache_corrupt"}
                        or type(item.get("downloadCount")) is not int or not 1 <= item["downloadCount"] <= 2**53-1
                        or any(type(item.get(k)) not in {int, float} or not math.isfinite(item[k]) for k in ("downloadedAt", "lastDownloadedAt"))
                        or not isinstance(item.get("receipt"), dict)
                        or item.get("cacheFile") not in {None, item["sha256"] + ".blob"}):
                    raise ValueError("artifact shape")
                source = _source(item["source"])
                if item.get("contentType") not in {"application/octet-stream", "application/zip", "application/x-mach-binary"}:
                    raise ValueError("artifact source/content type")
                headers = item["receipt"].get("headers")
                if item["receipt"].get("bodySha256") != item["sha256"] or item["receipt"].get("httpStatus") != 200:
                    raise ValueError("artifact body receipt")
                if (not isinstance(headers, list) or len(headers) != 2 or any(not isinstance(pair, list) or len(pair) != 2
                        or not all(isinstance(v, str) and "\r" not in v and "\n" not in v for v in pair)
                        or pair[0].casefold() not in {GENERATION_HEADER.casefold(), PID_HEADER.casefold()} for pair in headers)):
                    raise ValueError("artifact receipt")
                _receipt(ProcessReply(200, b"", item["contentType"], tuple(tuple(p) for p in headers)), source)
                artifact_ids.add(item["id"])
            return data
        except (ValueError, KeyError, TypeError, OSError, DeviceError) as error:
            # Preserve the damaged index and all cache bytes. Never infer provenance
            # by scanning filenames or silently overwrite a user's historical index.
            raise DeviceError("artifact_index_corrupt", "PC artifact index unreadable; original bytes preserved", {
                "path": str(self.index), "cause": str(error)}, status=409) from error

    def _save(self, data: dict):
        raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        if len(raw) > MAX_INDEX_BYTES or len(data["tasks"]) > MAX_TASKS or len(data["artifacts"]) > MAX_ARTIFACTS:
            raise DeviceError("artifact_index_budget_exceeded", status=507)
        fd, temporary = tempfile.mkstemp(prefix=".ledger-", suffix=".tmp", dir=self.directory)
        try:
            with os.fdopen(fd, "wb") as output:
                output.write(raw); output.flush(); os.fsync(output.fileno())
            os.replace(temporary, self.index)
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(temporary)

    def _task(self, data: dict, source: dict, mode: str, *, evidence: str) -> dict:
        if len(data["tasks"]) >= MAX_TASKS:
            raise DeviceError("artifact_index_budget_exceeded", status=507)
        now = time.time()
        task = {"id": uuid.uuid4().hex, "source": source, "mode": mode,
                "state": "unconfirmed", "deviceAccepted": False, "evidence": evidence,
                "createdAt": now, "observedAt": now, "observedSession": self.session, "ready": {}}
        data["tasks"].append(task)
        return task

    def begin(self, source: dict, mode: str) -> str:
        source = _source(source)
        if mode not in {"bin", "ipa"}:
            raise DeviceError("invalid_dump_mode", status=400)
        with self._locked():
            data = self._load()
            task = self._task(data, source, mode, evidence="pc-request-intent")
            self._save(data)
            return task["id"]

    def start_reply(self, task_id: str, reply: ProcessReply):
        with self._locked():
            data = self._load()
            task = next(t for t in data["tasks"] if t["id"] == task_id)
            receipt = _receipt(reply, task["source"])
            payload = read_json_bytes(reply.body)
            accepted = reply.status == 200 and isinstance(payload, dict) and payload.get("started") is True
            task.update(state="running" if accepted else "failed", deviceAccepted=accepted,
                        evidence="device-start-receipt" if accepted else "device-rejected-request",
                        observedAt=time.time(), observedSession=self.session, receipt=receipt)
            if not accepted:
                task["error"] = str(payload.get("error", "invalid_dump_start_response"))[:512]
            self._save(data)

    def unconfirmed(self, task_id: str, error: str):
        with self._locked():
            data = self._load()
            task = next(t for t in data["tasks"] if t["id"] == task_id)
            task.update(state="unconfirmed", error=error[:512], observedAt=time.time())
            self._save(data)

    def observe_status(self, source: dict, reply: ProcessReply):
        source = _source(source); receipt = _receipt(reply, source)
        if reply.status != 200:
            return
        value = read_json_bytes(reply.body)
        if (not isinstance(value, dict) or value.get("state") not in {"idle", "running", "dumping", "done", "error", "failed"}
                or ("progress" in value and (type(value["progress"]) is not int or not 0 <= value["progress"] <= 100))
                or any(k in value and type(value[k]) is not bool for k in ("binReady", "ipaReady"))):
            raise DeviceError("invalid_dump_status", status=502)
        with self._locked():
            data = self._load()
            candidates = [t for t in data["tasks"] if _same(t["source"], source) and t["mode"] != "image"]
            task = candidates[-1] if candidates else None
            mode = value.get("mode") if value.get("mode") in {"bin", "ipa"} else (task["mode"] if task else "bin")
            state = {"dumping": "running", "error": "failed"}.get(value["state"], value["state"])
            if state == "idle" and task is None:
                return
            if (task is None or task["mode"] != mode
                    or (state == "running" and task["state"] in {"done", "failed"})
                    or (task["state"] == "failed" and not task["deviceAccepted"] and state == "done")):
                task = self._task(data, source, mode, evidence="device-status-observation")
            if state == "idle" and task["state"] in {"running", "unconfirmed"}:
                state = "unconfirmed"
            task.update(state=state, observedAt=time.time(), observedSession=self.session,
                        receipt=receipt, lastDeviceState=value["state"], ready={})
            for key in ("stage", "error"):
                task[key] = str(value.get(key) or "")[:512]
            if "progress" in value:
                task["progress"] = value["progress"]
            for kind in ("bin", "ipa"):
                if value.get(kind + "Ready") is True:
                    task["ready"][kind] = str(value.get(kind + "Name") or kind)[:256]
            self._save(data)

    def _cache_bytes(self, digest: str, raw: bytes) -> tuple[str | None, str]:
        if len(raw) > self.max_artifact_bytes:
            return None, "item_budget_exceeded"
        self.cache.mkdir(parents=True, exist_ok=True)
        target = self.cache / (digest + ".blob")
        if target.exists() or target.is_symlink():
            if target.is_symlink() or hashlib.sha256(target.read_bytes()).hexdigest() != digest:
                return None, "existing_cache_corrupt"
            return target.name, "cached"
        used = sum(p.stat().st_size for p in self.cache.glob("*.blob") if p.is_file())
        if used + len(raw) > self.max_cache_bytes:
            return None, "cache_budget_exceeded"
        fd, temporary = tempfile.mkstemp(prefix=".artifact-", suffix=".tmp", dir=self.cache)
        try:
            with os.fdopen(fd, "wb") as output:
                output.write(raw); output.flush(); os.fsync(output.fileno())
            if hashlib.sha256(Path(temporary).read_bytes()).hexdigest() != digest:
                raise DeviceError("artifact_cache_write_mismatch")
            os.replace(temporary, target)
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(temporary)
        return target.name, "cached"

    def record_bytes(self, source: dict, kind: str, name: str, reply: ProcessReply):
        source = _source(source); receipt = _receipt(reply, source)
        if (reply.status != 200 or not reply.body or kind not in {"bin", "ipa", "image"}
                or reply.content_type.split(";", 1)[0] not in {"application/octet-stream", "application/zip", "application/x-mach-binary"}):
            raise DeviceError("artifact_not_binary", status=502)
        digest = hashlib.sha256(reply.body).hexdigest()
        with self._locked():
            data = self._load()
            # Native binary resources expose no task ID. Neither a latest task,
            # readiness/name, nor matching bytes can prove which task made a file.
            identity_key = _file_identity(source, kind, name[:512], digest)
            identity = json.dumps(identity_key, ensure_ascii=False).encode()
            artifact_id = hashlib.sha256(identity).hexdigest()[:32]
            found = next((a for a in data["artifacts"] if _file_identity(a["source"], a["kind"], a["sourceName"], a["sha256"]) == identity_key), None)
            if found is not None:
                if reply.download_name:
                    # Presentation changes require a fresh source-fenced reply.
                    found["filename"] = _filename(reply.download_name, kind, source["bundleId"], reply.body[:4])
                found["lastDownloadedAt"] = time.time()
                found["downloadCount"] = min(found["downloadCount"] + 1, 2**53-1)
                found["cacheFile"], found["cacheState"] = self._cache_bytes(digest, reply.body)
                self._save(data); return
            if len(data["artifacts"]) >= MAX_ARTIFACTS:
                raise DeviceError("artifact_index_budget_exceeded", status=507)
            cache_file, cache_state = self._cache_bytes(digest, reply.body)
            data["artifacts"].append({"id": artifact_id, "taskId": None, "taskCorrelation": "not-provided-by-device", "source": source,
                "kind": kind, "sourceName": name[:512], "filename": _filename(reply.download_name or name, kind, source["bundleId"], reply.body[:4]),
                "sha256": digest, "bytes": len(reply.body), "receipt": receipt,
                "contentType": reply.content_type, "cacheFile": cache_file, "cacheState": cache_state,
                "downloadedAt": time.time(), "lastDownloadedAt": time.time(), "downloadCount": 1})
            self._save(data)

    def snapshot(self, ownership_key: str, bundle: str) -> dict:
        """Scope is derived by the server from a registered endpoint, not browser input."""
        with self._locked():
            data = self._load()
        tasks = []
        for task in reversed(data["tasks"]):
            if task["source"]["ownershipKey"] != ownership_key or task["source"]["bundleId"] != bundle:
                continue
            row = copy.deepcopy(task)
            if row["state"] == "running" and (row["observedSession"] != self.session or time.time() - row["observedAt"] > CONFIRM_SECONDS):
                row["lastConfirmedState"] = "running"; row["state"] = "unconfirmed"
            row["artifacts"] = []
            tasks.append(row)
        artifacts = []
        for artifact in reversed(data["artifacts"]):
            if artifact["source"]["ownershipKey"] != ownership_key or artifact["source"]["bundleId"] != bundle:
                continue
            item = copy.deepcopy(artifact)
            cached = self.cache / item["cacheFile"] if item["cacheFile"] else None
            item["cacheAvailable"] = bool(cached and not cached.is_symlink() and cached.is_file() and cached.stat().st_size == item["bytes"])
            item["cacheAvailability"] = ("present-unchecked" if item["cacheAvailable"] else "missing-or-changed") if cached else "not-cached"
            artifacts.append(item)
        return {"ok": True, "origin": "pc-observed-receipts", "phoneStateAuthoritative": False,
                "indexPath": str(self.index.resolve()), "cachePath": str(self.cache.resolve()),
                "tasks": tasks, "artifacts": artifacts, "warning": self.last_error,
                "taskCorrelation": "not-provided-by-device",
                "budget": {"maxTasks": MAX_TASKS, "maxArtifacts": MAX_ARTIFACTS, "maxIndexBytes": MAX_INDEX_BYTES,
                           "maxLockWaitMs": int(INDEX_LOCK_TIMEOUT * 1000),
                           "maxCacheBytes": self.max_cache_bytes, "maxArtifactBytes": self.max_artifact_bytes}}

    def download(self, artifact_id: str, ownership_key: str, bundle: str) -> tuple[dict, bytes]:
        if not _ID.fullmatch(artifact_id):
            raise DeviceError("artifact_not_found", status=404)
        with self._locked():
            data = self._load()
            item = next((a for a in data["artifacts"] if a["id"] == artifact_id and a["source"]["ownershipKey"] == ownership_key
                         and a["source"]["bundleId"] == bundle), None)
            if not item:
                raise DeviceError("artifact_not_found", status=404)
            if not item["cacheFile"]:
                raise DeviceError("artifact_not_cached", "No verified PC copy; never retry against a different process", status=409)
            target = self.cache / item["cacheFile"]
            if target.is_symlink() or not target.is_file():
                raise DeviceError("artifact_cache_missing", status=404)
            if target.stat().st_size > self.max_artifact_bytes or target.stat().st_size != item["bytes"]:
                raise DeviceError("artifact_cache_corrupt", status=409)
            raw = target.read_bytes()
            if hashlib.sha256(raw).hexdigest() != item["sha256"]:
                raise DeviceError("artifact_cache_corrupt", status=409)
            result = copy.deepcopy(item)
            return result, raw
