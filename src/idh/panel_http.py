"""Socket-only handling for the loopback panel HTTP host.

A disconnected browser is not a device/domain success or failure. Only reads and
writes on this handler's client socket translate known peer-disconnect errors;
filesystem, registry and device business errors are never blanket-suppressed.
"""
from __future__ import annotations

import errno
import re
from http.server import BaseHTTPRequestHandler


class ClientDisconnected(Exception):
    """The local HTTP peer closed its own request/response stream."""


def is_peer_disconnect(error: OSError) -> bool:
    return (isinstance(error, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError))
            or error.errno in {errno.EPIPE, errno.ECONNRESET, errno.ECONNABORTED}
            or getattr(error, "winerror", None) in {10053, 10054, 10058})


class PanelHTTPHandler(BaseHTTPRequestHandler):
    timeout = 5

    def _client_io(self, function, *args):
        try:
            return function(*args)
        except OSError as error:
            if is_peer_disconnect(error):
                raise ClientDisconnected() from error
            raise

    def handle(self) -> None:
        try:
            super().handle()
        except ClientDisconnected:
            self.close_connection = True

    def handle_one_request(self) -> None:
        self.dispatch_started = False
        try:
            super().handle_one_request()
        except OSError as error:
            # Before dispatch, only BaseHTTPRequestHandler's socket parsing ran.
            # After dispatch, an uncaught OSError may be a real business failure.
            if not self.dispatch_started and is_peer_disconnect(error):
                self.close_connection = True
                return
            raise

    def end_headers(self) -> None:
        self._client_io(super().end_headers)

    def send_error(self, *args, **kwargs) -> None:
        self._client_io(lambda: super(PanelHTTPHandler, self).send_error(*args, **kwargs))

    def write_bytes(self, payload: bytes) -> None:
        self._client_io(self.wfile.write, payload)

    def flush_body(self) -> None:
        self._client_io(self.wfile.flush)

    def read_body(self, length: int) -> bytes:
        return self._client_io(self.rfile.read, length)

    def discard_rejected_body(self, limit: int) -> None:
        """Drain only trusted, bounded framing; never dispatch a rejected POST.

        Closing Windows TCP with a valid unread body can reset the socket before
        the caller receives the 403. This is discard-only, bounded by that route's
        unchanged size fence and a one-second deadline, not relaxed Origin policy.
        Ambiguous/chunked/oversize framing is never read speculatively.
        """
        self.close_connection = True
        lengths = self.headers.get_all("Content-Length") or []
        if (len(lengths) != 1 or re.fullmatch(r"[0-9]{1,6}", lengths[0]) is None
                or self.headers.get("Transfer-Encoding")):
            return
        length = int(lengths[0])
        if not 0 < length <= limit:
            return
        timeout = self.connection.gettimeout()
        try:
            self.connection.settimeout(min(timeout or 5.0, 1.0))
            self.read_body(length)
        except TimeoutError:
            # The refusal is still valid; a partial body cannot authorize work.
            pass
        finally:
            self.connection.settimeout(timeout)
