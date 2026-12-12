import assert from 'node:assert/strict';
import test from 'node:test';

import {
  base64ToBytes,
  bytesToBase64,
  encodePayload,
  formatBytes,
  normalizeSocketPresets,
  validateSocketConfig,
} from './socketDebugger';

test('encodePayload encodes UTF-8 with none, lf, and crlf line endings', () => {
  const plain = encodePayload('hello', 'utf8', 'none');
  assert.equal(plain.byteLength, 5);
  assert.equal(plain.base64, Buffer.from('hello', 'utf8').toString('base64'));

  const withLf = encodePayload('PING', 'utf8', 'lf');
  assert.equal(withLf.byteLength, 5);
  assert.equal(withLf.base64, Buffer.from('PING\n', 'utf8').toString('base64'));

  const withCrlf = encodePayload('GET / HTTP/1.1', 'utf8', 'crlf');
  assert.equal(withCrlf.byteLength, 16);
  assert.equal(
    withCrlf.base64,
    Buffer.from('GET / HTTP/1.1\r\n', 'utf8').toString('base64'),
  );

  // Multibyte UTF-8 characters count actual bytes, not UTF-16 code units.
  const utf8Multi = encodePayload('你好', 'utf8', 'none');
  assert.equal(utf8Multi.byteLength, 6);
  assert.equal(formatBytes(utf8Multi.base64, 'utf8'), '你好');
});

test('encodePayload parses strict HEX ignoring spaces and colons and rejects invalid HEX', () => {
  const spaced = encodePayload('48 65 6c 6c 6f', 'hex', 'none');
  assert.equal(spaced.byteLength, 5);
  assert.equal(formatBytes(spaced.base64, 'utf8'), 'Hello');
  assert.equal(formatBytes(spaced.base64, 'hex'), '48 65 6C 6C 6F');

  const colonDelimited = encodePayload('de:ad:be:ef\n00:ff', 'hex', 'none');
  assert.equal(colonDelimited.byteLength, 6);
  assert.equal(formatBytes(colonDelimited.base64, 'hex'), 'DE AD BE EF 00 FF');

  const withCrlf = encodePayload('01 02', 'hex', 'crlf');
  assert.equal(withCrlf.byteLength, 4);
  assert.equal(formatBytes(withCrlf.base64, 'hex'), '01 02 0D 0A');

  assert.equal(encodePayload('  :  ', 'hex', 'none').byteLength, 0);

  // Odd length rejected
  assert.throws(() => encodePayload('abc', 'hex', 'none'), /even number/i);
  // Non-hex characters rejected
  assert.throws(() => encodePayload('0x12 34', 'hex', 'none'), /hexadecimal/i);
  assert.throws(() => encodePayload('GG HH', 'hex', 'none'), /hexadecimal/i);
});

test('encodePayload validates Base64 and appends optional line ending', () => {
  const rawB64 = Buffer.from('Netcatty!', 'utf8').toString('base64');
  const encoded = encodePayload(rawB64, 'base64', 'none');
  assert.equal(encoded.byteLength, 9);
  assert.equal(encoded.base64, rawB64);
  assert.equal(formatBytes(encoded.base64, 'utf8'), 'Netcatty!');

  const withLf = encodePayload(`  ${rawB64}\n`, 'base64', 'lf');
  assert.equal(withLf.byteLength, 10);
  assert.equal(formatBytes(withLf.base64, 'utf8'), 'Netcatty!\n');

  assert.throws(() => encodePayload('abc', 'base64', 'none'), /multiple of 4/i);
  assert.throws(() => encodePayload('!!!!', 'base64', 'none'), /illegal characters/i);
});

test('formatBytes formats empty, utf8, spaced uppercase HEX, and canonical Base64', () => {
  assert.equal(formatBytes(undefined, 'utf8'), '');
  assert.equal(formatBytes('', 'hex'), '');

  const raw = new Uint8Array([0x00, 0x0a, 0x41, 0x7f, 0xff]);
  const b64 = bytesToBase64(raw);
  assert.deepEqual(base64ToBytes(b64), raw);
  assert.equal(formatBytes(b64, 'hex'), '00 0A 41 7F FF');
  assert.equal(formatBytes(b64, 'base64'), b64);
});

test('validateSocketConfig enforces protocol-specific rules', () => {
  // TCP Client
  assert.equal(validateSocketConfig({ protocol: 'tcp-client', host: '127.0.0.1', port: 8080 }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'tcp-client', host: '', port: 8080 }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'tcp-client', host: '127.0.0.1', port: 0 }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'tcp-client', host: '127.0.0.1', port: 70000 }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'tcp-client', host: '127.0.0.1', port: 80.5 }).valid, false);

  // TCP Server
  assert.equal(validateSocketConfig({ protocol: 'tcp-server', port: 9000 }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'tcp-server', host: '0.0.0.0', port: 0 }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'tcp-server', port: -1 }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'tcp-server' }).valid, false);

  // UDP
  assert.equal(validateSocketConfig({ protocol: 'udp', host: '127.0.0.1', port: 5000, localPort: 0 }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'udp', localPort: 5001 }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'udp' }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'udp', host: '127.0.0.1', port: 0 }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'udp', port: 5000 }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'udp', localPort: 70000 }).valid, false);

  // WebSocket Client
  assert.equal(validateSocketConfig({ protocol: 'ws-client', url: 'ws://127.0.0.1:8080/ws' }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'ws-client', url: 'wss://echo.example.com' }).valid, true);
  assert.equal(validateSocketConfig({ protocol: 'ws-client', url: 'https://example.com' }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'ws-client', url: 'not-a-url' }).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'ws-client', url: '' }).valid, false);

  // Invalid config
  assert.equal(validateSocketConfig(null).valid, false);
  assert.equal(validateSocketConfig({ protocol: 'ftp' as never }).valid, false);
});

test('normalizeSocketPresets filters invalid entries and deduplicates ids', () => {
  const normalized = normalizeSocketPresets([
    null,
    { id: '', name: 'Bad', protocol: 'tcp-client', host: 'localhost', port: 80 },
    { id: '1', name: 'Local TCP', protocol: 'tcp-client', host: '127.0.0.1', port: 8080, payloadFormat: 'hex', lineEnding: 'crlf', createdAt: 100 },
    { id: '1', name: 'Duplicate', protocol: 'udp', host: '127.0.0.1', port: 9000, createdAt: 200 },
    { id: '2', name: 'WS Echo', protocol: 'ws-client', host: '', port: 0, url: 'ws://localhost:8080', createdAt: 300 },
  ]);

  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].id, '1');
  assert.equal(normalized[0].payloadFormat, 'hex');
  assert.equal(normalized[0].lineEnding, 'crlf');
  assert.equal(normalized[1].id, '2');
  assert.equal(normalized[1].url, 'ws://localhost:8080');
});
