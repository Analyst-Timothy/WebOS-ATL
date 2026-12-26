"""Exercise the manager PIN boundary, loopback and JS service without a TV."""
import http.client
import json
from pathlib import Path
import subprocess
import sys
import threading

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent / 'manager'))
import nrmgr as m


def post(path, data, headers=None):
    conn = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=10)
    conn.request('POST', path, json.dumps(data), headers or {})
    response = conn.getresponse()
    content = response.read()
    conn.close()
    return response.status, content


def bus(uri, data, **kwargs):
    assert uri.endswith('.service/renewal')
    headers = {'X-ATL-Action': data['action'], 'X-ATL-Ticket': data['ticket']}
    if data['action'] == 'now':
        return 'no reply'
    if data['action'] == 'off':
        assert post('/internal/renewal', {}, dict(headers, **{'X-ATL-Action': 'on'}))[0] == 403
        return '{"returnValue":false,"reason":"auth"}'
    assert post('/internal/renewal', {}, headers)[0] == 204
    assert post('/internal/renewal', {}, headers)[0] == 403
    return json.dumps(dict(data, returnValue=True, enabled=True))


m.session_token = lambda: 'loggedin'
m.lunapub = bus
with m.Server(('127.0.0.1', 0), m.H) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        assert post('/api/renewal', {'action': 'on'})[0] == 403
        assert post('/internal/renewal', {})[0] == 403

        def request(action):
            status, body = post('/api/renewal', {'action': action}, {'Cookie': 'nrsid=loggedin'})
            assert status == 200 and b'ticket' not in body
            assert not m._renew_pending
            return json.loads(body)

        assert request([])['reason'] == 'action'
        assert request('on')['enabled']
        assert request('off')['reason'] == 'auth'
        assert request('now')['reason'] == 'service'
    finally:
        server.shutdown()
assert 'id=renewToggle' in m.PAGE % {'css': m.CSS}
subprocess.run(['node', here / 'renewal.js'], check=True)
