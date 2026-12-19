import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildMagicPacket,
  canHostUseWol,
  clampWolWaitTimeoutSeconds,
  DEFAULT_WOL_BROADCAST_ADDRESS,
  DEFAULT_WOL_PORT,
  DEFAULT_WOL_WAIT_FOR_PORT,
  DEFAULT_WOL_WAIT_TIMEOUT_SECONDS,
  filterWolHosts,
  formatWolTargetSummary,
  getHostsWithoutWol,
  hasWolConfig,
  isValidMacAddress,
  MAX_WOL_WAIT_TIMEOUT_SECONDS,
  MIN_WOL_WAIT_TIMEOUT_SECONDS,
  normalizeMacAddress,
  normalizeWolConfig,
  resolveHostWakeTargetPort,
  WOL_MAGIC_PACKET_LENGTH,
} from './wol.ts';
import type { Host } from './models/connection';

test('normalizeMacAddress accepts colon, hyphen, dot, and bare hex formats', () => {
  assert.equal(normalizeMacAddress('aa:bb:cc:dd:ee:ff'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMacAddress('  AA-bb-CC-dd-EE-ff  '), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMacAddress('aabb.ccdd.eeff'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMacAddress('001122334455'), '00:11:22:33:44:55');
});

test('normalizeMacAddress rejects malformed inputs', () => {
  assert.equal(normalizeMacAddress(undefined), null);
  assert.equal(normalizeMacAddress(null), null);
  assert.equal(normalizeMacAddress(''), null);
  assert.equal(normalizeMacAddress('   '), null);
  assert.equal(normalizeMacAddress('AA:BB:CC:DD:EE'), null);
  assert.equal(normalizeMacAddress('AA:BB:CC:DD:EE:GG'), null);
  assert.equal(normalizeMacAddress('AA:BB-CC:DD-EE:FF'), null);
  assert.equal(normalizeMacAddress('AA:BB:CC:DD:EE:FF:00'), null);
});

test('isValidMacAddress mirrors normalizeMacAddress', () => {
  assert.equal(isValidMacAddress('de:ad:be:ef:01:23'), true);
  assert.equal(isValidMacAddress('not-a-mac'), false);
});

test('buildMagicPacket produces a valid 102-byte Magic Packet', () => {
  const packet = buildMagicPacket('de-ad-be-ef-01-23');
  assert.equal(packet instanceof Uint8Array, true);
  assert.equal(packet.length, WOL_MAGIC_PACKET_LENGTH);
  assert.deepEqual([...packet.slice(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

  const expectedMac = [0xde, 0xad, 0xbe, 0xef, 0x01, 0x23];
  for (let i = 0; i < 16; i += 1) {
    const start = 6 + i * 6;
    assert.deepEqual([...packet.slice(start, start + 6)], expectedMac);
  }
});

test('buildMagicPacket throws on invalid MAC address', () => {
  assert.throws(() => buildMagicPacket('invalid'), /Invalid MAC address/);
});

test('clampWolWaitTimeoutSeconds enforces bounds and defaults', () => {
  assert.equal(clampWolWaitTimeoutSeconds(undefined), DEFAULT_WOL_WAIT_TIMEOUT_SECONDS);
  assert.equal(clampWolWaitTimeoutSeconds(Number.NaN), DEFAULT_WOL_WAIT_TIMEOUT_SECONDS);
  assert.equal(clampWolWaitTimeoutSeconds(1), MIN_WOL_WAIT_TIMEOUT_SECONDS);
  assert.equal(clampWolWaitTimeoutSeconds(999), MAX_WOL_WAIT_TIMEOUT_SECONDS);
  assert.equal(clampWolWaitTimeoutSeconds(45.4), 45);
});

test('normalizeWolConfig applies defaults and strips invalid configs', () => {
  assert.equal(normalizeWolConfig(undefined), undefined);
  assert.equal(normalizeWolConfig({ mac: '' }), undefined);
  assert.equal(normalizeWolConfig({ mac: 'bad-mac' }), undefined);

  assert.deepEqual(normalizeWolConfig({ mac: 'aa-bb-cc-dd-ee-ff' }), {
    mac: 'AA:BB:CC:DD:EE:FF',
    broadcastAddress: DEFAULT_WOL_BROADCAST_ADDRESS,
    port: DEFAULT_WOL_PORT,
    waitForPort: DEFAULT_WOL_WAIT_FOR_PORT,
    waitTimeoutSeconds: DEFAULT_WOL_WAIT_TIMEOUT_SECONDS,
  });

  assert.deepEqual(
    normalizeWolConfig({
      mac: '0011.2233.4455',
      broadcastAddress: ' 192.168.1.255 ',
      port: 7,
      waitForPort: false,
      waitTimeoutSeconds: 120,
    }),
    {
      mac: '00:11:22:33:44:55',
      broadcastAddress: '192.168.1.255',
      port: 7,
      waitForPort: false,
      waitTimeoutSeconds: 120,
    },
  );

  assert.deepEqual(
    normalizeWolConfig({
      mac: '00:11:22:33:44:55',
      broadcastAddress: '192.168.1.1 extra',
      port: 70000,
      waitTimeoutSeconds: 2,
    }),
    {
      mac: '00:11:22:33:44:55',
      broadcastAddress: DEFAULT_WOL_BROADCAST_ADDRESS,
      port: DEFAULT_WOL_PORT,
      waitForPort: true,
      waitTimeoutSeconds: MIN_WOL_WAIT_TIMEOUT_SECONDS,
    },
  );
});

test('hasWolConfig returns true only for hosts with valid WOL MAC', () => {
  assert.equal(hasWolConfig(null), false);
  assert.equal(hasWolConfig({}), false);
  assert.equal(hasWolConfig({ wol: { mac: '' } }), false);
  assert.equal(hasWolConfig({ wol: { mac: 'zz:zz:zz:zz:zz:zz' } }), false);
  assert.equal(hasWolConfig({ wol: { mac: 'aa:bb:cc:dd:ee:ff' } }), true);
});

test('resolveHostWakeTargetPort picks the protocol-appropriate TCP port', () => {
  assert.equal(resolveHostWakeTargetPort({ protocol: 'ssh', port: 2222 }), 2222);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'ssh' }), 22);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'rdp', rdpConfig: { port: 3390 } }), 3390);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'rdp' }), 3389);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'vnc', vncConfig: { port: 5901 } }), 5901);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'vnc' }), 5900);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'telnet', telnetPort: 2323 }), 2323);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'telnet' }), 23);
  assert.equal(resolveHostWakeTargetPort({ protocol: 'ssh', etEnabled: true, etPort: 2022 }), 2022);
});

const makeHost = (overrides: Partial<Host>): Host => ({
  id: 'h1',
  label: 'NAS',
  hostname: '192.168.2.208',
  port: 22,
  username: 'root',
  tags: [],
  os: 'linux',
  ...overrides,
});

test('canHostUseWol, formatWolTargetSummary, filterWolHosts, and getHostsWithoutWol work accurately', () => {
  assert.equal(canHostUseWol({ protocol: 'ssh' }), true);
  assert.equal(canHostUseWol({ protocol: 'vnc' }), true);
  assert.equal(canHostUseWol({ protocol: 'local' }), false);
  assert.equal(canHostUseWol({ protocol: 'serial' }), false);
  assert.equal(canHostUseWol({ protocol: 'plugin:com.acme.db' }), false);

  assert.equal(formatWolTargetSummary(undefined), '255.255.255.255:9');
  assert.equal(formatWolTargetSummary({ broadcastAddress: '192.168.2.255', port: 7 }), '192.168.2.255:7');

  const hosts: Host[] = [
    makeHost({
      id: 'nas',
      label: 'NAS',
      hostname: '192.168.2.208',
      group: 'Home',
      order: 1,
      wol: { mac: '24:5E:BE:58:ED:8C', broadcastAddress: '192.168.2.255', port: 9 },
    }),
    makeHost({
      id: 'pc',
      label: 'Gaming PC',
      hostname: '192.168.2.50',
      pinned: true,
      order: 2,
      wol: { mac: 'AA:BB:CC:DD:EE:FF' },
    }),
    makeHost({
      id: 'no-wol',
      label: 'Router',
      hostname: '192.168.2.1',
      protocol: 'ssh',
      order: 3,
    }),
    makeHost({
      id: 'local',
      label: 'Local',
      hostname: '',
      protocol: 'local',
      order: 4,
    }),
  ];

  assert.deepEqual(
    filterWolHosts(hosts, '').map((h) => h.id),
    ['pc', 'nas'],
  );
  // Matches bare hex MAC without colons
  assert.deepEqual(
    filterWolHosts(hosts, '245ebe58').map((h) => h.id),
    ['nas'],
  );
  assert.deepEqual(
    filterWolHosts(hosts, '192.168.2.50').map((h) => h.id),
    ['pc'],
  );
  assert.deepEqual(
    getHostsWithoutWol(hosts).map((h) => h.id),
    ['no-wol'],
  );
});
