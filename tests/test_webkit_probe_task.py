from __future__ import annotations
from idh import connections, panel_resources
import copy,json,threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from queue import Queue
from urllib.request import Request,urlopen
from urllib.error import HTTPError
import pytest
from idh import cli
from idh.models import AppEndpoint
from idh.contract import DEVICE_PRODUCT_CONTRACT
from idh.panel_tools import AdvancedToolError,read_advanced,write_webkit_probe
from domain_fixture import health,catalogue,success
B='com.example.fixture';G='generation-a';E=AppEndpoint.from_url('http://127.0.0.1:12345');CFG={'enabled':False,'redact':True,'allow':[],'deny':[]}
class Process:
 def __init__(self):self.calls=[];self.config=copy.deepcopy(CFG)
 def __call__(self,endpoint,path,*,body=None):
  if path=='/health':return 200,health()
  assert path=='/api/device'
  q=json.loads(body);name=q['operation'];a=q['arguments']
  if name=='capabilities.list':return 200,success(q,catalogue(['get_process_identity','generate_device_profile'],['get_webkit_probe','set_webkit_probe'],process='bundleId' in a))
  self.calls.append((name,a))
  if name=='generate_device_profile':return 200,success(q,self.profile)
  assert a['bundleId']==B
  if name=='get_process_identity':v={'ok':True,'bundleId':B,'pid':4242,'processGeneration':G,'agentBuild':'fixture'}
  elif name=='get_webkit_probe':v={**self.config,'taskScope':'process','persisted':False,'note':'fixture task'}
  elif name=='set_webkit_probe':
   assert a['processGeneration']==a['process_generation']==G
   self.config={k:copy.deepcopy(a[k]) for k in CFG};v={**self.config,'taskScope':'process','persisted':False,'note':'fixture task'}
  else:raise AssertionError(name)
  return 200,success(q,v)
def test_webkit_read_and_explicit_write_are_generation_fenced_not_app_settings():
 p=Process();r=read_advanced(E,B,'webkit-probe',{},p);assert r['data']['enabled'] is False and r['source']['processGeneration']==G
 r=write_webkit_probe(E,B,G,{**CFG,'enabled':True,'allow':['example.com']},p);assert r['data']['enabled'] is True
 assert [n for n,_ in p.calls]==['get_process_identity','get_webkit_probe','get_process_identity','get_process_identity','set_webkit_probe','get_process_identity']
 assert not any(n in {'set_app_settings','set_injection_scope','relaunch_app'} for n,_ in p.calls)
@pytest.mark.parametrize('change',[{'enabled':1},{'redact':'true'},{'allow':['A.com','a.com']},{'allow':['x']*17},{'deny':['x'*254]},{'allow':['https://example.com']},{'on':True}])
def test_invalid_probe_never_reaches_process(change):
 p=Process()
 with pytest.raises(AdvancedToolError) as e:write_webkit_probe(E,B,G,{**CFG,**change},p)
 assert e.value.status==400 and not p.calls

def test_stale_probe_generation_never_invokes_setter():
 p=Process()
 with pytest.raises(AdvancedToolError) as e:write_webkit_probe(E,B,'replaced-generation',CFG,p)
 assert e.value.status==409 and [n for n,_ in p.calls]==['get_process_identity']

def test_real_pc_http_routes_profile_and_process_task(monkeypatch,tmp_path):
 process=Process();seen=[];original=ThreadingHTTPServer.serve_forever
 profile={'ok':True,'label':'fixture','profile':{'hw_machine':'iPhone14,5','hw_model':'D17AP','os_version':'18.2.1','device_name':'iPhone','idfv':'00000000-0000-4000-8000-000000000001','idfa':'00000000-0000-4000-8000-000000000002'}}
 process.profile=profile
 class Native(BaseHTTPRequestHandler):
  def send(self,v):
   b=json.dumps(v).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
  def do_GET(self):seen.append(self.path);self.send(health())
  def do_POST(self):
   assert self.path=='/api/device';raw=self.rfile.read(int(self.headers['Content-Length']));_,v=process(E,self.path,body=raw);self.send(v)
  def log_message(self,*args):pass
 native=ThreadingHTTPServer(('127.0.0.1',0),Native);threading.Thread(target=original,args=(native,),daemon=True).start();endpoint=f'http://127.0.0.1:{native.server_port}';ready=Queue();panel=None
 def publish(server):ready.put(server);original(server)
 monkeypatch.setattr(ThreadingHTTPServer,'serve_forever',publish);monkeypatch.setattr(connections, "usb_available",lambda *_:[]);monkeypatch.setenv('IDH_CONFIG_PATH',str(tmp_path/'connections.json'))
 thread=threading.Thread(target=cli.main,args=(['--no-auto-update','panel','--endpoint',endpoint,'--no-saved','--bind','127.0.0.1:0'],),daemon=True);thread.start()
 try:
  panel=ready.get(timeout=5);base=f'http://127.0.0.1:{panel.server_port}';identity=endpoint+'/api/device'
  def req(path,body=None,origin=True):
   headers={'X-IDH-Device':identity}
   if body is not None:
    headers['Content-Type']='application/json'
    if origin:headers['Origin']=base
   q=Request(base+path,data=json.dumps(body).encode() if body is not None else None,headers=headers)
   try:
    with urlopen(q,timeout=5) as r:return r.status,json.load(r)
   except HTTPError as e:return e.code,json.load(e)
  assert req('/api/device-profile')==(200,profile);assert any(name=='generate_device_profile' for name,_ in process.calls)
  route=f'/api/apps/{B}/advanced/webkit-probe';status,r=req(route);assert status==200 and r['data']['persisted'] is False
  body={'deviceId':identity,'processGeneration':G,**CFG,'enabled':True}
  assert req(route,body,False)[0]==403
  assert req(route,{**body,'deviceId':'http://127.0.0.1:99/api/device'})[0]==409
  assert req(route,{**body,'processGeneration':'stale'})[0]==409
  assert req(route,{**body,'enabled':1})[0]==400
  status,r=req(route,body);assert status==200 and r['data']['enabled'] is True
  assert len([n for n,_ in process.calls if n=='set_webkit_probe'])==1
 finally:
  if panel is not None:panel.shutdown();panel.server_close();thread.join(timeout=5)
  native.shutdown();native.server_close()
