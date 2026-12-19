import type { Host } from './models/connection';
import {
  DEFAULT_VNC_PORT,
  hasCompanionVnc,
  isVncProtocol,
} from './remoteDesktop';
import { sortByVaultOrder } from './vaultOrder';

export type HostVncMode = 'standalone' | 'companion';

export function isVncCapableHost(
  host?: Pick<Host, 'protocol' | 'vncConfig'> | null,
): boolean {
  if (!host) return false;
  return isVncProtocol(host.protocol) || hasCompanionVnc(host);
}

export function getHostVncMode(
  host: Pick<Host, 'protocol' | 'vncConfig'>,
): HostVncMode {
  return isVncProtocol(host.protocol) ? 'standalone' : 'companion';
}

export function getHostVncPort(
  host: Pick<Host, 'protocol' | 'port' | 'vncConfig'>,
): number {
  const raw = isVncProtocol(host.protocol)
    ? host.port ?? host.vncConfig?.port
    : host.vncConfig?.port;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 65535) {
    return raw;
  }
  return DEFAULT_VNC_PORT;
}

export function getVncDisplayNumber(port: number): number | null {
  if (Number.isInteger(port) && port >= 5900 && port <= 5999) {
    return port - 5900;
  }
  return null;
}

export function formatHostVncEndpoint(
  host: Pick<Host, 'hostname' | 'protocol' | 'port' | 'vncConfig'>,
): string {
  const hostname = host.hostname?.trim() || '';
  const port = getHostVncPort(host);
  if (!hostname) return `:${port}`;
  const bracketed =
    hostname.includes(':') && !hostname.startsWith('[')
      ? `[${hostname}]`
      : hostname;
  return `${bracketed}:${port}`;
}

export function filterVncHosts(hosts: readonly Host[], query: string): Host[] {
  const q = query.trim().toLowerCase();
  const candidates = hosts.filter((host) => isVncCapableHost(host));
  const filtered = !q
    ? candidates
    : candidates.filter((host) => {
        const port = String(getHostVncPort(host));
        const mode = getHostVncMode(host);
        const tunnelText = host.vncConfig?.tunnelViaHostSsh ? 'tunnel ssh' : '';
        return (
          (host.label || '').toLowerCase().includes(q) ||
          (host.hostname || '').toLowerCase().includes(q) ||
          (host.group || '').toLowerCase().includes(q) ||
          (host.tags || []).some((tag) => tag.toLowerCase().includes(q)) ||
          port.includes(q) ||
          mode.includes(q) ||
          tunnelText.includes(q)
        );
      });

  const sorted = sortByVaultOrder(filtered);
  return [...sorted].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
}
