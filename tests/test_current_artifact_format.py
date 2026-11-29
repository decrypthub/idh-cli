import json
import pytest
from idh.artifact_store import ArtifactStore
from idh.device_api import DeviceError
from idh.process_transport import ProcessReply

S={'deviceId':'http://fixture:8088/api/device','ownershipKey':'fixture-owner','bundleId':'org.owned.fixture','processGeneration':'g-fixture','pid':123}

@pytest.mark.parametrize('edit', [
 lambda d:d.update(schemaVersion=1),
 lambda d:d['artifacts'][0].update(unverifiedPcTaskId='a'*32),
 lambda d:d['artifacts'][0].update(taskId='a'*32),
 lambda d:d['artifacts'][0].pop('taskCorrelation'),
 lambda d:d['artifacts'][0].pop('downloadCount'),
 lambda d:d['tasks'][0].update(evidence='device-file-receipt'),
])
def test_only_current_format_is_read_and_no_conversion_or_data_loss(tmp_path,edit):
 store=ArtifactStore(tmp_path);store.begin(S,'bin')
 raw=b'owned-current-file';headers=(('X-IDH-Process-Generation',S['processGeneration']),('X-IDH-Process-Pid','123'))
 store.record_bytes(S,'bin','bin',ProcessReply(200,raw,'application/octet-stream',headers))
 data=json.loads(store.index.read_bytes());assert data['schemaVersion']==2;edit(data)
 store.index.write_text(json.dumps(data),encoding='utf8');original=store.index.read_bytes();cache={p.name:p.read_bytes() for p in store.cache.glob('*.blob')}
 with pytest.raises(DeviceError) as error:store.snapshot(S['ownershipKey'],S['bundleId'])
 assert error.value.code=='artifact_index_corrupt'
 with pytest.raises(DeviceError):store.begin(S,'bin')
 assert store.index.read_bytes()==original and {p.name:p.read_bytes() for p in store.cache.glob('*.blob')}==cache

def test_current_format_reentry_preserves_receipts_names_and_has_no_obsolete_fields(tmp_path):
 store=ArtifactStore(tmp_path);headers=(('X-IDH-Process-Generation',S['processGeneration']),('X-IDH-Process-Pid','123'))
 store.record_bytes(S,'bin','bin',ProcessReply(200,b'PK\x03\x04owned','application/octet-stream',headers,'Owned.zip'))
 before=store.index.read_bytes();again=ArtifactStore(tmp_path);state=again.snapshot(S['ownershipKey'],S['bundleId'])
 assert 'legacyPcFileReceiptRows' not in state
 item=state['artifacts'][0];assert item['filename']=='Owned.zip' and item['taskId'] is None and 'unverifiedPcTaskId' not in item
 recovered,raw=again.download(item['id'],S['ownershipKey'],S['bundleId'])
 assert recovered['filename']=='Owned.zip' and raw==b'PK\x03\x04owned' and again.index.read_bytes()==before
