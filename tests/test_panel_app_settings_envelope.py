from __future__ import annotations
from idh import connections, panel_resources
import http.client,json,threading
from pathlib import Path
from queue import Queue
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from idh import cli
from idh.contract import DEVICE_PRODUCT_CONTRACT
from domain_fixture import catalogue,success


def test_complete_settings_has_separate_bounded_utf8_http_envelope(monkeypatch,tmp_path):
    # Public schema2 default document, not an invented tiny partial settings object.
    # This fixture tests the real PC HTTP envelope; native validation has independent tests.
    document=json.loads((Path(__file__).parent/'fixtures/app_settings_v2.json').read_text(encoding='utf-8'))
    document['noise']['crypto']['patterns'].append('完整中文设置回归')
    seen=[];original=ThreadingHTTPServer.serve_forever
    class Native(BaseHTTPRequestHandler):
        def send(self,value):
            body=json.dumps(value,ensure_ascii=False).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
        def do_GET(self):self.send({'ok':True,'service':'idhjd','productContract':DEVICE_PRODUCT_CONTRACT,'apps':[]})
        def do_POST(self):
            raw=self.rfile.read(int(self.headers['Content-Length']));value=json.loads(raw);assert self.path=='/api/device'
            if value['operation']=='capabilities.list':self.send(success(value,catalogue(['set_app_settings'])));return
            assert value['operation']=='set_app_settings';args=value['arguments'];seen.append((self.path,raw,args));self.send(success(value,{'ok':True,'settings':args['settings'],'revision':'saved','processGenerations':[],'status':'offline'}))
        def log_message(self,*args):pass
    native=ThreadingHTTPServer(('127.0.0.1',0),Native);threading.Thread(target=original,args=(native,),daemon=True).start();endpoint=f'http://127.0.0.1:{native.server_port}';ready=Queue();panel=None
    def publish(server):ready.put(server);original(server)
    monkeypatch.setattr(ThreadingHTTPServer,'serve_forever',publish);monkeypatch.setattr(connections, "usb_available",lambda *_:[]);monkeypatch.setenv('IDH_CONFIG_PATH',str(tmp_path/'connections.json'))
    thread=threading.Thread(target=cli.main,args=(['--no-auto-update','panel','--endpoint',endpoint,'--no-saved','--bind','127.0.0.1:0'],),daemon=True);thread.start()
    try:
        panel=ready.get(timeout=5);base=f'http://127.0.0.1:{panel.server_port}';identity=endpoint+'/api/device'
        def post(path,body):
            req=Request(base+path,data=body,headers={'Origin':base,'Content-Type':'application/json','X-IDH-Device':identity})
            try:
                with urlopen(req,timeout=5) as r:return r.status,json.load(r)
            except HTTPError as e:return e.code,json.load(e)
        def reject_headers(path,length):
            # Reject from headers before sending an oversized body. This also avoids
            # platform-dependent TCP resets caused by closing with unread body bytes.
            conn=http.client.HTTPConnection('127.0.0.1',panel.server_port,timeout=5)
            conn.putrequest('POST',path);conn.putheader('Origin',base);conn.putheader('Content-Type','application/json');conn.putheader('Content-Length',str(length));conn.endheaders()
            response=conn.getresponse();result=response.status,json.loads(response.read());conn.close();return result
        request={'deviceId':identity,'revision':'0','settings':document,'processGenerations':[]};raw=json.dumps(request,ensure_ascii=False).encode();assert 4096<len(raw)<24*1024
        for data in [raw,raw+b' '*(32768-len(raw))]:
            status,value=post('/api/apps/com.example.fixture/settings',data);assert status==200 and value['settings']==document
            assert seen[-1][0]=='/api/device' and seen[-1][2]=={**{k:v for k,v in request.items() if k!='deviceId'},'bundleId':'com.example.fixture'}
            assert len(seen[-1][1])<=65536 and '完整中文设置回归'.encode() in seen[-1][1]
        status,value=reject_headers('/api/apps/com.example.fixture/settings',32769);assert status==413 and value['error']=='app_settings_too_large'
        status,value=reject_headers('/api/session-settings',len(raw));assert status==400 and value['error']=='invalid_settings'
        assert len(seen)==2
    finally:
        if panel is not None:panel.shutdown();panel.server_close();thread.join(timeout=5)
        native.shutdown();native.server_close()
