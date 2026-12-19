import type { Host, HostWolConfig } from './models/connection';
import { isPluginHostProtocol } from './pluginConnection';
import { sortByVaultOrder } from './vaultOrder';

export const DEFAULT_WOL_BROADCAST_ADDRESS = '255.255.255.255';
export const DEFAULT_WOL_PORT = 9;
export const DEFAULT_WOL_WAIT_FOR_PORT = true;
export const DEFAULT_WOL_WAIT_TIMEOUT_SECONDS = 60;
export const MIN_WOL_WAIT_TIMEOUT_SECONDS = 5;
export const MAX_WOL_WAIT_TIMEOUT_SECONDS = 300;
export const WOL_MAGIC_PACKET_LENGTH = 102;

const MAC_COLON_RE = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/;
const MAC_HYPHEN_RE = /^([0-9a-fA-F]{2}-){5}[0-9a-fA-F]{2}$/;
const MAC_DOT_RE = /^([0-9a-fA-F]{4}\.){2}[0-9a-fA-F]{4}$/;
const MAC_BARE_RE = /^[0-9a-fA-F]{12}$/;

/**
 * Normalize a MAC address into canonical uppercase colon-separated form (`AA:BB:CC:DD:EE:FF`).
 * Accepts `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF`, `AABB.CCDD.EEFF`, or `AABBCCDDEEFF`.
 * Returns `null` when the input is missing or malformed.
 */
export function normalizeMacAddress(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let hex: string;
  if (MAC_COLON_RE.test(trimmed)) {
    hex = trimmed.replaceAll(':', '');
  } else if (MAC_HYPHEN_RE.test(trimmed)) {
    hex = trimmed.replaceAll('-', '');
  } else if (MAC_DOT_RE.test(trimmed)) {
    hex = trimmed.replaceAll('.', '');
  } else if (MAC_BARE_RE.test(trimmed)) {
    hex = trimmed;
  } else {
    return null;
  }

  const upper = hex.toUpperCase();
  return [
    upper.slice(0, 2),
    upper.slice(2, 4),
    upper.slice(4, 6),
    upper.slice(6, 8),
    upper.slice(8, 10),
    upper.slice(10, 12),
  ].join(':');
}

export function isValidMacAddress(raw: string | null | undefined): boolean {
  return normalizeMacAddress(raw) !== null;
}

export function isValidWolPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function clampWolWaitTimeoutSeconds(seconds: unknown): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return DEFAULT_WOL_WAIT_TIMEOUT_SECONDS;
  }
  return Math.min(
    MAX_WOL_WAIT_TIMEOUT_SECONDS,
    Math.max(MIN_WOL_WAIT_TIMEOUT_SECONDS, Math.round(seconds)),
  );
}

/**
 * Build a 102-byte Wake-on-LAN Magic Packet: 6 bytes of `0xFF` followed by
 * 16 repetitions of the 6-byte target MAC address.
 */
export function buildMagicPacket(mac: string): Uint8Array {
  const normalized = normalizeMacAddress(mac);
  if (!normalized) {
    throw new Error(`Invalid MAC address: "${String(mac ?? '')}"`);
  }

  const macBytes = normalized.split(':').map((octet) => Number.parseInt(octet, 16));
  const packet = new Uint8Array(WOL_MAGIC_PACKET_LENGTH);
  packet.fill(0xff, 0, 6);

  for (let repeat = 0; repeat < 16; repeat += 1) {
    const offset = 6 + repeat * 6;
    for (let i = 0; i < 6; i += 1) {
      packet[offset + i] = macBytes[i];
    }
  }

  return packet;
}

/**
 * Sanitize and apply defaults to a `HostWolConfig`.
 * Returns `undefined` when absent or when `mac` is not a valid MAC address.
 */
export function normalizeWolConfig(
  raw: Partial<HostWolConfig> | null | undefined,
): HostWolConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }

  const mac = normalizeMacAddress(raw.mac);
  if (!mac) {
    return undefined;
  }

  const trimmedBroadcast =
    typeof raw.broadcastAddress === 'string' ? raw.broadcastAddress.trim() : '';
  const broadcastAddress =
    trimmedBroadcast && !/\s/.test(trimmedBroadcast)
      ? trimmedBroadcast
      : DEFAULT_WOL_BROADCAST_ADDRESS;

  const port = isValidWolPort(raw.port) ? raw.port : DEFAULT_WOL_PORT;
  const waitForPort =
    typeof raw.waitForPort === 'boolean' ? raw.waitForPort : DEFAULT_WOL_WAIT_FOR_PORT;
  const waitTimeoutSeconds = clampWolWaitTimeoutSeconds(raw.waitTimeoutSeconds);

  return {
    mac,
    broadcastAddress,
    port,
    waitForPort,
    waitTimeoutSeconds,
  };
}

export function hasWolConfig(host: Pick<Host, 'wol'> | null | undefined): boolean {
  return Boolean(host?.wol && isValidMacAddress(host.wol.mac));
}

/**
 * Resolve the effective TCP port to poll after waking a host before connecting.
 */
export function resolveHostWakeTargetPort(
  host: Pick<Host, 'protocol' | 'port' | 'telnetPort' | 'rdpConfig' | 'vncConfig' | 'etEnabled' | 'etPort'>,
): number {
  const validOr = (candidate: unknown, fallback: number): number =>
    isValidWolPort(candidate) ? candidate : fallback;

  if (host.protocol === 'rdp') {
    return validOr(host.rdpConfig?.port ?? host.port, 3389);
  }
  if (host.protocol === 'vnc') {
    return validOr(host.vncConfig?.port ?? host.port, 5900);
  }
  if (host.protocol === 'telnet') {
    return validOr(host.telnetPort ?? host.port, 23);
  }
  if (host.protocol === 'et' || host.etEnabled) {
    return validOr(host.etPort ?? host.port, 22);
  }
  return validOr(host.port, 22);
}

export function canHostUseWol(
  host?: Pick<Host, 'protocol'> | null,
): boolean {
  if (!host) return false;
  if (host.protocol === 'local' || host.protocol === 'serial') return false;
  if (
    isPluginHostProtocol(host.protocol) ||
    (typeof host.protocol === 'string' && host.protocol.startsWith('plugin:'))
  ) {
    return false;
  }
  return true;
}

export function formatWolTargetSummary(
  wol: Pick<HostWolConfig, 'broadcastAddress' | 'port'> | null | undefined,
): string {
  const broadcast =
    typeof wol?.broadcastAddress === 'string' && wol.broadcastAddress.trim()
      ? wol.broadcastAddress.trim()
      : DEFAULT_WOL_BROADCAST_ADDRESS;
  const port = isValidWolPort(wol?.port) ? wol.port : DEFAULT_WOL_PORT;
  return `${broadcast}:${port}`;
}

export function filterWolHosts(hosts: readonly Host[], query: string): Host[] {
  const q = query.trim().toLowerCase();
  const normalizedHexQuery = q.replace(/[^0-9a-f]/g, '');
  const candidates = hosts.filter((host) => hasWolConfig(host));
  const filtered = !q
    ? candidates
    : candidates.filter((host) => {
        const wol = normalizeWolConfig(host.wol);
        const macLower = wol?.mac.toLowerCase() ?? '';
        const macHex = macLower.replaceAll(':', '');
        const broadcast = (wol?.broadcastAddress ?? DEFAULT_WOL_BROADCAST_ADDRESS).toLowerCase();
        const port = String(wol?.port ?? DEFAULT_WOL_PORT);
        return (
          (host.label || '').toLowerCase().includes(q) ||
          (host.hostname || '').toLowerCase().includes(q) ||
          (host.group || '').toLowerCase().includes(q) ||
          (host.tags || []).some((tag) => tag.toLowerCase().includes(q)) ||
          macLower.includes(q) ||
          (normalizedHexQuery.length >= 2 && macHex.includes(normalizedHexQuery)) ||
          broadcast.includes(q) ||
          port.includes(q)
        );
      });

  const sorted = sortByVaultOrder(filtered);
  return [...sorted].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
}

export function getHostsWithoutWol(hosts: readonly Host[]): Host[] {
  return sortByVaultOrder(hosts.filter((host) => canHostUseWol(host) && !hasWolConfig(host)));
}
