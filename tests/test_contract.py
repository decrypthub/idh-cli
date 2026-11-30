from __future__ import annotations
from idh import connections, panel_resources
import copy
import pytest
from idh.contract import DEVICE_PRODUCT_CONTRACT, device_contract_matches
from idh.http_mcp import MCPHTTPClient, MCPTransportError, probe_endpoint
from idh.models import AppEndpoint

ENDPOINT=AppEndpoint.from_url("http://127.0.0.1:18001")

def test_exact_contract_types_and_current_product_release_only():
    assert device_contract_matches(copy.deepcopy(DEVICE_PRODUCT_CONTRACT))
    for value in [None,{}, {**DEVICE_PRODUCT_CONTRACT,"extra":1}, {**DEVICE_PRODUCT_CONTRACT,"ipcProtocol":1},
                  {**DEVICE_PRODUCT_CONTRACT,"contractVersion":2.0}, {**DEVICE_PRODUCT_CONTRACT,"settingsSchemaVersion":True},
                  {**DEVICE_PRODUCT_CONTRACT,"productVersion":"1.28.52"}]:
        assert not device_contract_matches(value)

@pytest.mark.parametrize("contract",[None,{}, {**DEVICE_PRODUCT_CONTRACT,"productVersion":"1.28.52"}, {**DEVICE_PRODUCT_CONTRACT,"ipcProtocol":1}])
def test_old_or_mixed_device_is_rejected_without_stats_fallback(monkeypatch,contract):
    calls=[]
    def get(url,timeout):
        calls.append(url)
        return {"ok":True,"service":"idhjd","apps":[],"productContract":contract}
    monkeypatch.setattr("idh.http_mcp._get_json",get)
    found=probe_endpoint(ENDPOINT)
    assert found.kind=="device" and found.properties["status"]=="unreachable"
    assert found.properties["error"]=="contract_mismatch" and calls==[ENDPOINT.base_url+"/health"]

def test_matching_device_discovery_preserves_actual_bundle_identity(monkeypatch):
    monkeypatch.setattr("idh.http_mcp._get_json",lambda *_:{"ok":True,"service":"idhjd","productContract":DEVICE_PRODUCT_CONTRACT,"apps":[{"bundleId":"com.example.fixture"}]})
    found=probe_endpoint(ENDPOINT)
    assert found.kind=="device" and found.properties["status"]=="online" and found.observed_apps==("com.example.fixture",)

def test_jailbreak_endpoint_never_uses_phone_mcp_even_if_it_was_initialized():
    client = MCPHTTPClient(ENDPOINT.with_kind("device"))
    with pytest.raises(MCPTransportError, match="CLI"):
        client.ensure_initialized()
    client.initialized = True
    with pytest.raises(MCPTransportError, match="CLI"):
        client.send({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})


def test_unclassified_endpoint_cannot_accept_idhjd_mcp_even_with_current_contract():
    client = MCPHTTPClient(ENDPOINT)
    calls = []
    def send(request):
        calls.append(request)
        return {"result": {"serverInfo": {"name": "idhjd", "productContract": DEVICE_PRODUCT_CONTRACT}}}
    client.send = send
    with pytest.raises(MCPTransportError, match="not a phone MCP endpoint"):
        client.ensure_initialized()
    assert len(calls) == 1 and calls[0]["method"] == "initialize" and not client.initialized


def test_frozen_device_contract_and_wire_budgets_match_current_client():
    import json
    from pathlib import Path
    from idh import __version__
    from idh.device_api import PROTOCOL, DEVICE_PATH, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES
    contract = json.loads((Path(__file__).parents[1] / "contracts/idh-device-v1.json").read_text(encoding="utf-8"))
    assert contract["contract"] == DEVICE_PRODUCT_CONTRACT and contract["cliVersion"] == __version__
    assert contract["protocol"] == PROTOCOL and contract["endpoint"] == "POST " + DEVICE_PATH
    assert contract["bounds"] == {"requestBytes": MAX_REQUEST_BYTES, "responseBytes": MAX_RESPONSE_BYTES}


def test_real_panel_cannot_forward_settings_to_mismatched_device(monkeypatch,tmp_path):
    import json,threading
    from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
    from queue import Queue
    from urllib.request import Request,urlopen
    from urllib.error import HTTPError
    from urllib.parse import urlencode
    from idh import cli
    monkeypatch.setenv("IDH_CONFIG_PATH",str(tmp_path/"connections.json"))
    original=ThreadingHTTPServer.serve_forever
    class Phone(BaseHTTPRequestHandler):
        settings_reads=0
        contract=DEVICE_PRODUCT_CONTRACT
        def send(self,status,value):
            data=json.dumps(value).encode();self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
        def do_GET(self):
            if self.path=="/health":self.send(200,{"ok":True,"service":"idhjd","apps":[],"productContract":Phone.contract})
            else:Phone.settings_reads+=1;self.send(200,{"ok":True,"settings":{"schemaVersion":2}})
        def do_POST(self):
            value=json.loads(self.rfile.read(int(self.headers.get("Content-Length","0"))));self.send(200,{"jsonrpc":"2.0","id":value.get("id"),"result":{"serverInfo":{"name":"idhjd","productContract":{}},"protocolVersion":"2025-03-26"}})
        def log_message(self,*args):pass
    phone=ThreadingHTTPServer(("127.0.0.1",0),Phone);threading.Thread(target=original,args=(phone,),daemon=True).start();endpoint=f"http://127.0.0.1:{phone.server_port}";servers=Queue()
    def publish(server):servers.put(server);original(server)
    monkeypatch.setattr(ThreadingHTTPServer,"serve_forever",publish);monkeypatch.setattr(connections, "usb_available",lambda *_:[])
    thread=threading.Thread(target=cli.main,args=(["--no-auto-update","panel","--endpoint",endpoint,"--no-saved","--bind","127.0.0.1:0"],),daemon=True);thread.start();panel=None
    try:
        panel=servers.get(timeout=10)
        # The daemon on an already-registered address is replaced after startup.
        Phone.contract={**DEVICE_PRODUCT_CONTRACT,"productVersion":"1.28.52"}
        base=f"http://127.0.0.1:{panel.server_port}";device=endpoint+"/api/device"
        for headers in [{"Origin":base},{"Origin":base,"X-IDH-Device":device}]:
            request=Request(base+"/api/apps/com.example.fixture/settings?"+urlencode({"deviceId":device}),headers=headers)
            with pytest.raises(HTTPError) as error:urlopen(request,timeout=5)
            assert error.value.code==409 and json.load(error.value)["error"]=="contract_mismatch"
        assert Phone.settings_reads==0
    finally:
        if panel is not None:panel.shutdown();panel.server_close();thread.join(timeout=5)
        phone.shutdown();phone.server_close()
