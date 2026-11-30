import hashlib
import json

import pytest

from idh.process_transport import response_download_name, download_disposition
from test_panel_dump_source import context, BUNDLE


@pytest.mark.parametrize("headers,expected", [
    ([], None),
    (['attachment; filename=CryptoTestHost-decrypted.zip'], 'CryptoTestHost-decrypted.zip'),
    (["attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95.zip"], '测试.zip'),
    (['inline; filename=a.zip'], None),
    (['attachment; filename="../a.zip"'], None),
    (['attachment; filename="a\\\\b.zip"'], None),
    (['attachment; filename="CON.zip"'], None),
    (['attachment; filename="NUL"'], None),
    (['attachment; filename=".a.zip"'], None),
    (['attachment; filename="a.zip "'], None),
    (['attachment; filename="a.zip\r\nInjected: yes"'], None),
    (["attachment; filename*=UTF-8''a%0Db.zip"], None),
    (['attachment; filename=a.zip', 'attachment; filename=b.zip'], None),
    (['attachment; filename=' + 'x' * 181], None),
])
def test_filename_is_only_bounded_safe_presentation(headers, expected):
    assert response_download_name(headers) == expected
    if expected:
        encoded = download_disposition(expected)
        assert '\r' not in encoded and '\n' not in encoded
        assert response_download_name([encoded]) == expected


def test_real_live_and_cached_http_keep_producer_filename_without_changing_bytes_or_receipt(context):
    a, _, send = context
    raw = b'PK\x03\x04fixture-archive-bytes'
    a['binary_payload'] = raw
    a['download_dispositions'] = ['attachment; filename=CryptoTestHost-decrypted.zip']
    path = f'/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a'
    code, body, headers = send(path, a)
    assert code == 200 and body == raw
    assert response_download_name(headers.get_all('Content-Disposition')) == 'CryptoTestHost-decrypted.zip'
    assert headers['X-IDH-Process-Generation'] == 'generation-a'
    assert headers['X-IDH-Process-Pid'] == '101'
    code, body, _ = send(f'/api/apps/{BUNDLE}/artifacts', a)
    item = json.loads(body)['artifacts'][0]
    assert code == 200 and item['filename'] == 'CryptoTestHost-decrypted.zip'
    assert item['sourceName'] == 'bin' and item['sha256'] == hashlib.sha256(raw).hexdigest()
    assert item['receipt']['headers'] == [['X-IDH-Process-Generation', 'generation-a'], ['X-IDH-Process-Pid', '101']]
    assert item['receipt']['bodySha256'] == hashlib.sha256(raw).hexdigest() and item['taskId'] is None
    calls = len(a['calls'])
    code, body, headers = send(f"/api/apps/{BUNDLE}/artifacts/{item['id']}/download", a)
    assert code == 200 and body == raw and len(a['calls']) == calls
    assert response_download_name(headers.get_all('Content-Disposition')) == 'CryptoTestHost-decrypted.zip'


def test_unsafe_or_duplicate_filename_cannot_bypass_process_fence_or_inject_headers(context):
    a, _, send = context
    path = f'/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a'
    a['download_dispositions'] = ['attachment; filename="../unsafe.zip"']
    code, body, headers = send(path, a)
    assert code == 200 and body == b'a-SECRET-ARTIFACT' and headers.get('Content-Disposition') is None
    a['download_dispositions'] = ['attachment; filename=a.zip', 'attachment; filename=b.zip']
    code, _, headers = send(path, a)
    assert code == 200 and headers.get('Content-Disposition') is None
    a['receipt_generation'] = ['wrong-generation']
    code, body, headers = send(path, a)
    assert code == 409 and b'SECRET-ARTIFACT' not in body
    assert headers.get('Content-Disposition') is None
