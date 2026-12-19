import assert from 'node:assert/strict';
import test from 'node:test';

import type { Host } from './models/connection';
import {
  filterVncHosts,
  formatHostVncEndpoint,
  getHostVncMode,
  getHostVncPort,
  getVncDisplayNumber,
  isVncCapableHost,
} from './vncHosts';

const makeHost = (overrides: Partial<Host>): Host => ({
  id: 'h1',
  label: 'Test Host',
  hostname: '192.168.2.10',
  port: 22,
  username: 'root',
  tags: [],
  os: 'linux',
  ...overrides,
});

test('isVncCapableHost detects standalone VNC and companion VNC while excluding SSH-only, local, and serial', () => {
  const sshOnly = makeHost({ id: 'ssh', protocol: 'ssh' });
  const standalone = makeHost({ id: 'vnc', protocol: 'vnc', port: 5901 });
  const companion = makeHost({
    id: 'comp',
    protocol: 'ssh',
    vncConfig: { enabled: true, port: 5902, tunnelViaHostSsh: true },
  });
  const disabledCompanion = makeHost({
    id: 'comp-off',
    protocol: 'ssh',
    vncConfig: { enabled: false, port: 5902 },
  });
  const localHost = makeHost({
    id: 'local',
    protocol: 'local',
    vncConfig: { enabled: true },
  });

  assert.equal(isVncCapableHost(sshOnly), false);
  assert.equal(isVncCapableHost(standalone), true);
  assert.equal(isVncCapableHost(companion), true);
  assert.equal(isVncCapableHost(disabledCompanion), false);
  assert.equal(isVncCapableHost(localHost), false);
});

test('getHostVncMode, getHostVncPort, getVncDisplayNumber, and formatHostVncEndpoint handle IPv4, IPv6, and defaults', () => {
  const standalone = makeHost({ id: 'v1', protocol: 'vnc', hostname: '10.0.0.5', port: 5901 });
  assert.equal(getHostVncMode(standalone), 'standalone');
  assert.equal(getHostVncPort(standalone), 5901);
  assert.equal(getVncDisplayNumber(5901), 1);
  assert.equal(getVncDisplayNumber(5900), 0);
  assert.equal(getVncDisplayNumber(6000), null);
  assert.equal(formatHostVncEndpoint(standalone), '10.0.0.5:5901');

  const companion = makeHost({
    id: 'v2',
    protocol: 'ssh',
    hostname: 'fe80::1',
    port: 22,
    vncConfig: { enabled: true, port: 5905 },
  });
  assert.equal(getHostVncMode(companion), 'companion');
  assert.equal(getHostVncPort(companion), 5905);
  assert.equal(formatHostVncEndpoint(companion), '[fe80::1]:5905');

  const fallback = makeHost({ id: 'v3', protocol: 'vnc', hostname: 'desktop.local', port: undefined });
  assert.equal(getHostVncPort(fallback), 5900);
  assert.equal(formatHostVncEndpoint(fallback), 'desktop.local:5900');
});

test('filterVncHosts filters by name, ip, port, group, tunnel keyword and puts pinned hosts first', () => {
  const hosts: Host[] = [
    makeHost({ id: 'ssh', label: 'SSH Only', protocol: 'ssh' }),
    makeHost({ id: 'v1', label: 'Mac Studio', hostname: '192.168.2.50', protocol: 'vnc', port: 5900, group: 'Office', order: 0 }),
    makeHost({
      id: 'v2',
      label: 'Ubuntu Desktop',
      hostname: '192.168.2.88',
      protocol: 'ssh',
      pinned: true,
      order: 1,
      vncConfig: { enabled: true, port: 5901, tunnelViaHostSsh: true },
    }),
  ];

  assert.deepEqual(
    filterVncHosts(hosts, '').map((h) => h.id),
    ['v2', 'v1'],
  );
  assert.deepEqual(
    filterVncHosts(hosts, '5901').map((h) => h.id),
    ['v2'],
  );
  assert.deepEqual(
    filterVncHosts(hosts, 'tunnel').map((h) => h.id),
    ['v2'],
  );
  assert.deepEqual(
    filterVncHosts(hosts, 'office').map((h) => h.id),
    ['v1'],
  );
});
