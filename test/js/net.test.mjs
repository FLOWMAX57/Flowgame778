import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJoinCode, parseJoinCode, randomRoomId } from '../../www/js/net.js';
import { markerPayload, parseMarker } from '../../www/js/ar.js';

test('join code: LAN round trip', () => {
  const code = buildJoinCode({ mode: 'lan', roomId: '7426', ip: '192.168.1.23', port: 47800 });
  assert.equal(code, 'RS1|lan|7426|192.168.1.23|47800');
  assert.deepEqual(parseJoinCode(code), { mode: 'lan', roomId: '7426', ip: '192.168.1.23', port: 47800 });
  assert.deepEqual(parseJoinCode('  ' + code + '\n'), parseJoinCode(code));
});

test('join code: Wi-Fi Direct round trip carries the group credentials', () => {
  const code = buildJoinCode({ mode: 'p2p', roomId: '7426', ip: '192.168.49.1', port: 47800, ssid: 'DIRECT-RS-7426', pass: 'k3x9abQ2mz' });
  assert.deepEqual(parseJoinCode(code), { mode: 'p2p', roomId: '7426', ip: '192.168.49.1', port: 47800, ssid: 'DIRECT-RS-7426', pass: 'k3x9abQ2mz' });
});

test('join code: rejects junk', () => {
  for (const bad of [null, undefined, 42, '', 'hello', 'RS2|lan|7426|1.2.3.4|47800', 'RS1|lan|7426|1.2.3.4', 'RS1|lan|7426|1.2.3.4|99999',
    'RS1|lan|7426|not-an-ip|47800', 'RS1|lan|!!|1.2.3.4|47800', 'RS1|p2p|7426|192.168.49.1|47800|evil-ssid|longenoughpass',
    'RS1|p2p|7426|192.168.49.1|47800|DIRECT-RS-7426|short', 'RS1|lan|7426|1.2.3.4|47800|extra']) {
    assert.equal(parseJoinCode(bad), null, String(bad));
  }
});

test('room ids are 4 digits, never starting with 0', () => {
  for (let i = 0; i < 500; i++) assert.match(randomRoomId(), /^[1-9]\d{3}$/);
});

test('marker payload round trip and validation', () => {
  const p = markerPayload('abc234', 'p3');
  assert.equal(p, 'RSM1|abc234|p3');
  assert.deepEqual(parseMarker(p), { mk: 'abc234', pid: 'p3' });
  for (const bad of ['', 'RSM1|abc|', 'RSM2|abc234|p3', 'http://evil.example', 'RSM1|abc234|p3|x', null]) assert.equal(parseMarker(bad), null);
});
