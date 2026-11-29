"""Same-input regressions run against the immutable baseline and the changed copy."""
from __future__ import annotations
import contextlib
import errno
import http.client
from http.server import ThreadingHTTPServer
import json
import socket
import struct
import threading
import time
from queue import Queue
import pytest
from idh.cli import main

@pytest.fixture
def panel(tmp_path, monkeypatch, request):
    from idh import connections
    monkeypatch.setattr(connections, 'usb_available', lambda _timeout: [])
    for key, name in [('IDH_CONFIG_PATH','connections.json'),('IDH_SETTINGS_PATH','settings.json'),('IDH_ARTIFACT_DIR','artifacts')]:
        monkeypatch.setenv(key,str(tmp_path/name))
    ready=Queue();errors=[]
    original=ThreadingHTTPServer.serve_forever
    def publish(server): ready.put(server);original(server)
    def record(server,request,address):
        import sys
        error=sys.exception() if hasattr(sys,'exception') else sys.exc_info()[1]
        errors.append(error)
    monkeypatch.setattr(ThreadingHTTPServer,'serve_forever',publish)
    monkeypatch.setattr(ThreadingHTTPServer,'handle_error',record)
    flags = ['--no-auto-update', 'panel', '--bind', '127.0.0.1:0']
    if getattr(request, 'param', True):
        flags.append('--no-saved')
    thread=threading.Thread(target=main,args=(flags,),daemon=True)
    thread.start();server=ready.get(timeout=5)
    try: yield server,errors
    finally: server.shutdown();server.server_close();thread.join(timeout=5)

def test_no_origin_bounded_delayed_body_gets_403_not_windows_connection_abort(panel):
    server,errors=panel
    payload=b' '*32768
    for _ in range(5):
        connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
        try:
            connection.putrequest('POST','/api/apps/com.example.fixture/settings')
            connection.putheader('Content-Type','application/json')
            connection.putheader('Content-Length',str(len(payload)))
            connection.endheaders()
            # Real browsers/urllib can split headers and body into separate sends.
            # Give the server the same early-rejection window deterministically.
            time.sleep(0.025)
            connection.send(payload)
            response=connection.getresponse()
            assert response.status==403
            assert json.loads(response.read())['error']=='origin_required'
        finally: connection.close()
    assert errors==[]


@pytest.mark.parametrize('path', [
    '/api/session-settings', '/api/devices', '/api/apps/com.example.fixture/settings',
    '/api/apps/com.example.fixture/advanced/webkit-probe',
    '/api/apps/com.example.fixture/tools/dump', '/api/apps/com.example.fixture/export',
])
def test_invalid_content_type_bounded_delayed_body_gets_400_not_windows_connection_abort(panel, monkeypatch, path):
    server, errors = panel
    def forbidden_dispatch(_handler):
        raise AssertionError('rejected request reached device binding')
    monkeypatch.setattr(server.RequestHandlerClass, 'bind_request_device', forbidden_dispatch)
    payload = b' ' * 4096
    for _ in range(5):
        with contextlib.closing(http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)) as connection:
            connection.putrequest('POST', path)
            connection.putheader('Origin', f'http://127.0.0.1:{server.server_port}')
            connection.putheader('Content-Type', 'text/plain')
            connection.putheader('Content-Length', str(len(payload)))
            connection.endheaders()
            time.sleep(0.025)
            connection.send(payload)
            response = connection.getresponse()
            assert response.status == 400
            assert json.loads(response.read())['error'] == 'invalid_settings'
    assert errors == []


@pytest.mark.parametrize('panel', [False], indirect=True)
def test_workspace_restore_invalid_content_type_returns_original_400_without_loading_workspace(panel, monkeypatch):
    from idh import panel_host
    server, errors = panel
    def forbidden_restore(_request):
        raise AssertionError('invalid Content-Type reached configuration restore')
    monkeypatch.setattr(panel_host, 'restore_workspace', forbidden_restore)
    payload = b' ' * 4096
    with contextlib.closing(http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)) as connection:
        connection.putrequest('POST', '/api/host-workspace/restore')
        connection.putheader('Origin', f'http://127.0.0.1:{server.server_port}')
        connection.putheader('Content-Type', 'text/plain')
        connection.putheader('Content-Length', str(len(payload)))
        connection.endheaders()
        time.sleep(0.025)
        connection.send(payload)
        response = connection.getresponse()
        assert response.status == 400
        assert json.loads(response.read())['error'] == 'invalid_host_workspace_request'
    assert errors == []


@pytest.mark.parametrize('panel', [False], indirect=True)
@pytest.mark.parametrize('path,length,error', [
    ('/api/apps/com.example.fixture/settings', 32769, 'invalid_settings'),
    ('/api/host-workspace/restore', 999999, 'invalid_host_workspace_request'),
])
def test_wrong_media_type_keeps_original_error_precedence_and_size_fence(panel, monkeypatch, path, length, error):
    server, errors = panel
    def forbidden_read(_handler, _length):
        raise AssertionError('oversize refusal tried to consume request bytes')
    monkeypatch.setattr(server.RequestHandlerClass, 'read_body', forbidden_read)
    # Advertise an oversize body but do not upload it: this checks rejection
    # precedence and proves the discard helper does not widen its byte fence.
    with contextlib.closing(http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)) as connection:
        connection.request('POST', path, headers={
            'Origin': f'http://127.0.0.1:{server.server_port}',
            'Content-Type': 'text/plain', 'Content-Length': str(length),
        })
        response = connection.getresponse()
        assert response.status == 400
        assert json.loads(response.read())['error'] == error
    assert errors == []

def test_client_cancellation_is_not_a_server_business_failure(panel):
    server,errors=panel
    for _ in range(5):
        connection=socket.create_connection(('127.0.0.1',server.server_port),timeout=3)
        connection.sendall(f'GET / HTTP/1.1\r\nHost: 127.0.0.1:{server.server_port}\r\n\r\n'.encode())
        connection.setsockopt(socket.SOL_SOCKET,socket.SO_LINGER,struct.pack('hh' if __import__('os').name=='nt' else 'ii',1,0))
        connection.close()
    time.sleep(0.2)
    with contextlib.closing(http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)) as connection:
        connection.request('GET','/')
        response=connection.getresponse()
        assert response.status==200 and b'id="app"' in response.read()
    assert errors==[]

@pytest.mark.parametrize('number',[errno.EIO,errno.EPIPE,errno.ECONNRESET])
def test_business_oserror_even_with_disconnect_errno_is_not_suppressed(panel,monkeypatch,number):
    server,errors=panel
    failure=OSError(number,'original business storage failure')
    def broken_business(_self):
        raise failure
    # do_GET has already marked dispatch_started. This is not a client socket I/O.
    monkeypatch.setattr(server.RequestHandlerClass,'bind_request_device',broken_business)
    with contextlib.closing(http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)) as connection:
        connection.request('GET','/api/apps')
        with pytest.raises(http.client.RemoteDisconnected):
            connection.getresponse()
    deadline=time.monotonic()+2
    while not errors and time.monotonic()<deadline:time.sleep(0.01)
    assert errors==[failure]


def test_unexpected_client_socket_io_error_is_not_treated_as_cancellation():
    from idh.panel_http import PanelHTTPHandler
    handler=object.__new__(PanelHTTPHandler)
    failure=OSError(errno.ENOSPC,'not a disconnected peer')
    def fail():raise failure
    with pytest.raises(OSError) as error:handler._client_io(fail)
    assert error.value is failure


@pytest.mark.parametrize('headers,limit',[
    ('Content-Length: 32769\r\n',32768),
    ('Content-Length: 1\r\nContent-Length: 1\r\n',32768),
    ('Content-Length: 1\r\nTransfer-Encoding: chunked\r\n',32768),
    ('Content-Length: -1\r\n',32768),
    ('Content-Length: 9999999999\r\n',32768),
])
def test_rejected_body_drain_never_reads_oversize_or_ambiguous_framing(headers,limit):
    from email.parser import Parser
    from idh.panel_http import PanelHTTPHandler
    handler=object.__new__(PanelHTTPHandler)
    handler.headers=Parser().parsestr(headers)
    def forbidden(_length):raise AssertionError('rejected-body size/framing fence was widened')
    handler.read_body=forbidden
    handler.discard_rejected_body(limit)
    assert handler.close_connection is True
