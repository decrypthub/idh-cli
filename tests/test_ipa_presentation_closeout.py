import hashlib
import json

import pytest

from idh.artifact_store import ArtifactStore
from idh.process_transport import ProcessReply, response_download_name
from test_artifact_filenames import SOURCE, zip_bytes
from test_panel_dump_source import context, BUNDLE


@pytest.mark.parametrize('magic', [b'PK\x03\x04', b'PK\x05\x06', b'PK\x07\x08'])
def test_actual_safe_ipa_name_survives_zip_container_presentation_in_new_and_cached_records(tmp_path, magic):
    store=ArtifactStore(tmp_path);raw=magic+b'actual-container-bytes'
    receipt=(('X-IDH-Process-Generation',SOURCE['processGeneration']),('X-IDH-Process-Pid',str(SOURCE['pid'])))
    reply=ProcessReply(200,raw,'application/octet-stream',receipt,'CryptoTestHost-decrypted.ipa')
    store.record_bytes(SOURCE,'ipa','ipa',reply)
    item=store.snapshot(SOURCE['ownershipKey'],SOURCE['bundleId'])['artifacts'][0]
    assert item['filename']=='CryptoTestHost-decrypted.ipa'
    restored,body=store.download(item['id'],SOURCE['ownershipKey'],SOURCE['bundleId'])
    assert body==raw and restored['filename']==item['filename']
    assert restored['sha256']==hashlib.sha256(raw).hexdigest() and restored['receipt']==item['receipt']


def test_current_source_receipt_can_update_label_without_changing_identity_or_cache_reads(tmp_path):
    store=ArtifactStore(tmp_path);raw=zip_bytes()
    receipt=(('X-IDH-Process-Generation',SOURCE['processGeneration']),('X-IDH-Process-Pid',str(SOURCE['pid'])))
    store.record_bytes(SOURCE,'ipa','ipa',ProcessReply(200,raw,'application/octet-stream',receipt))
    before=store.snapshot(SOURCE['ownershipKey'],SOURCE['bundleId'])['artifacts'][0]
    assert before['filename']=='ipa.zip'
    store.record_bytes(SOURCE,'ipa','ipa',ProcessReply(200,raw,'application/octet-stream',receipt,'Actual-export.ipa'))
    after=store.snapshot(SOURCE['ownershipKey'],SOURCE['bundleId'])['artifacts'][0]
    assert after['filename']=='Actual-export.ipa' and after['id']==before['id']
    for key in ('source','sourceName','receipt','sha256','bytes','taskId'): assert after[key]==before[key]
    index=store.index.read_bytes();store.snapshot(SOURCE['ownershipKey'],SOURCE['bundleId']);store.download(after['id'],SOURCE['ownershipKey'],SOURCE['bundleId'])
    assert store.index.read_bytes()==index


def test_real_cli_live_and_history_ipa_dispositions_match_after_reload_without_phone_cache_calls(context):
    a,_,send=context;raw=zip_bytes();a['binary_payload']=raw
    a['download_dispositions']=['attachment; filename=CryptoTestHost-decrypted.ipa']
    code,body,headers=send(f'/api/apps/{BUNDLE}/tools/dump/download?kind=ipa&processGeneration=generation-a',a)
    assert code==200 and body==raw
    live_name=response_download_name(headers.get_all('Content-Disposition'))
    code,body,_=send(f'/api/apps/{BUNDLE}/artifacts',a);item=json.loads(body)['artifacts'][0]
    assert code==200 and item['filename']==live_name=='CryptoTestHost-decrypted.ipa'
    count=len(a['calls']);code,body,headers=send(f"/api/apps/{BUNDLE}/artifacts/{item['id']}/download",a)
    assert code==200 and body==raw and len(a['calls'])==count
    assert response_download_name(headers.get_all('Content-Disposition'))==live_name
