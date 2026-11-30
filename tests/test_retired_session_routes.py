"""Same-input retirement regressions; no real device is contacted."""
from __future__ import annotations

import inspect
import json
import threading
from http.server import ThreadingHTTPServer
from queue import Queue
from urllib.error import HTTPError
from urllib.request import Request,urlopen
import pytest
from idh import cli,connections,panel_resources
from idh.contract import DEVICE_PRODUCT_CONTRACT
from idh.models import AppEndpoint
from idh.panel_api import PanelAPI


@pytest.mark.parametrize('path',[
    '/api/sessions',
    '/api/sessions/missing',
    '/api/sessions/fd6eb6bd-021b-4915-b1f7-4de4a4f03a80/events?limit=20&after_seq=20',
    '/api/sessions?__idhDevice=http%3A%2F%2F127.0.0.1%3A9%2Fapi%2Fdevice',
])
@pytest.mark.parametrize('method',['GET','POST'])
def test_retired_session_routes_are_404_before_any_device_request(path,method,monkeypatch,tmp_path):
    for key,name in [('IDH_CONFIG_PATH','connections.json'),('IDH_SETTINGS_PATH','settings.json'),('IDH_ARTIFACT_DIR','artifacts')]:monkeypatch.setenv(key,str(tmp_path/name))
    endpoint=AppEndpoint.from_url('http://127.0.0.1:9').with_kind('device').with_properties({'status':'online'})
    monkeypatch.setattr(connections,'manual_endpoints',lambda *_a,**_kw:[endpoint])
    monkeypatch.setattr(connections,'probed_endpoints',lambda *_a,**_kw:[endpoint])
    calls=[]
    def native(e,p,**kw):
        calls.append((p,kw))
        return 200,{'ok':True,'service':'idhjd','productContract':DEVICE_PRODUCT_CONTRACT,'apps':[]}
    monkeypatch.setattr(panel_resources,'request_panel_json',native)
    ready=Queue();original=ThreadingHTTPServer.serve_forever
    def publish(server):ready.put(server);original(server)
    monkeypatch.setattr(ThreadingHTTPServer,'serve_forever',publish)
    thread=threading.Thread(target=cli.main,args=(['--no-auto-update','panel','--endpoint',endpoint.base_url,'--no-saved','--bind','127.0.0.1:0'],),daemon=True);thread.start()
    server=ready.get(timeout=5);base=f'http://127.0.0.1:{server.server_port}';calls.clear()
    try:
        with pytest.raises(HTTPError) as error:urlopen(Request(base+path,method=method),timeout=3)
        assert error.value.code==404
        error.value.read()
        assert calls==[] # Not even /health: refusal precedes pin/transport work.
    finally:server.shutdown();server.server_close();thread.join(timeout=5)


@pytest.mark.parametrize('path',['/api/sessions','/api/sessions/old/events?after_seq=20','/api/unknown'])
def test_panel_facade_has_no_native_rest_fallback_for_unknown_paths(path,monkeypatch):
    calls=[]
    def forbidden(*a,**kw):calls.append((a,kw));raise AssertionError('unknown panel route reached native requester')
    monkeypatch.setattr(panel_resources,'raw_json',forbidden)
    endpoint=AppEndpoint.from_url('http://127.0.0.1:9').with_kind('device')
    code,value=panel_resources.request_panel_json(endpoint,path)
    assert code==404 and value['error']=='unknown_panel_route'
    assert calls==[]
    assert set(inspect.signature(PanelAPI).parameters)=={'application'}


def test_unknown_route_is_refused_before_any_client_or_transport_resolution(monkeypatch):
    def forbidden(*_a,**_kw):raise AssertionError('retired route constructed/resolved a device client')
    monkeypatch.setattr(panel_resources,'DeviceClient',forbidden)
    monkeypatch.setattr(panel_resources,'raw_json',forbidden)
    endpoint=AppEndpoint.from_url('http://127.0.0.1:9').with_kind('device').with_properties({'transport':'usb','usb_udid':'owned-no-real-usb'})
    for path in ('/api/sessions','/api/sessions/old/events','/api/unknown'):
        code,value=panel_resources.request_panel_json(endpoint,path)
        assert code==404 and value['error']=='unknown_panel_route'
