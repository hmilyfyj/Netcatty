import type { Host } from '../../domain/models';
import {
  DEFAULT_WOL_BROADCAST_ADDRESS,
  DEFAULT_WOL_PORT,
  DEFAULT_WOL_WAIT_TIMEOUT_SECONDS,
  normalizeWolConfig,
  resolveHostWakeTargetPort,
} from '../../domain/wol';
import { wolService } from '../../infrastructure/services/wolService';
import { notify } from '../notification';

type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

const activeWaitRequestByHostId = new Map<string, string>();

const resolveHostDisplayName = (host: Pick<Host, 'label' | 'hostname'>): string =>
  host.label?.trim() || host.hostname?.trim() || 'Host';

/**
 * Send a Wake-on-LAN Magic Packet to the host and report the outcome via toast.
 */
export async function wakeHost(host: Host, t: TranslateFn): Promise<boolean> {
  const wol = normalizeWolConfig(host.wol);
  const label = resolveHostDisplayName(host);
  if (!wol) {
    notify.error(t('wol.toast.invalidConfig', { label }));
    return false;
  }

  const sendResult = await wolService.send({
    mac: wol.mac,
    broadcastAddress: wol.broadcastAddress ?? DEFAULT_WOL_BROADCAST_ADDRESS,
    port: wol.port ?? DEFAULT_WOL_PORT,
  });

  if (!sendResult.ok) {
    notify.error(
      t('wol.toast.sendFailed', {
        label,
        error: sendResult.error || t('common.error'),
      }),
    );
    return false;
  }

  notify.success(t('wol.toast.sent', { label, mac: wol.mac }));
  return true;
}

/**
 * Send a Wake-on-LAN Magic Packet, optionally wait for the host's service TCP
 * port to become reachable (with cancel support), and then trigger `onConnect`.
 */
export async function wakeAndConnectHost(
  host: Host,
  onConnect: (host: Host) => void,
  t: TranslateFn,
): Promise<boolean> {
  const wol = normalizeWolConfig(host.wol);
  const label = resolveHostDisplayName(host);
  if (!wol) {
    notify.error(t('wol.toast.invalidConfig', { label }));
    return false;
  }

  const sendResult = await wolService.send({
    mac: wol.mac,
    broadcastAddress: wol.broadcastAddress ?? DEFAULT_WOL_BROADCAST_ADDRESS,
    port: wol.port ?? DEFAULT_WOL_PORT,
  });

  if (!sendResult.ok) {
    notify.error(
      t('wol.toast.sendFailed', {
        label,
        error: sendResult.error || t('common.error'),
      }),
    );
    return false;
  }

  const waitForPort = wol.waitForPort !== false;
  const hostname = host.hostname?.trim() || '';
  if (!waitForPort || !hostname) {
    notify.success(t('wol.toast.sent', { label, mac: wol.mac }));
    onConnect(host);
    return true;
  }

  // Cancel any existing in-flight wait for this same host so duplicate clicks don't stack.
  const previousRequestId = activeWaitRequestByHostId.get(host.id);
  if (previousRequestId) {
    void wolService.cancelWait(previousRequestId);
  }

  const requestId =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `wol-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  activeWaitRequestByHostId.set(host.id, requestId);

  const targetPort = resolveHostWakeTargetPort(host);
  const timeoutSeconds = wol.waitTimeoutSeconds ?? DEFAULT_WOL_WAIT_TIMEOUT_SECONDS;

  notify.info(
    t('wol.toast.waiting', {
      label,
      host: hostname,
      port: targetPort,
      timeout: timeoutSeconds,
    }),
    {
      duration: Math.min(timeoutSeconds * 1000, 15_000),
      actionLabel: t('common.cancel'),
      onClick: () => {
        void wolService.cancelWait(requestId);
      },
    },
  );

  try {
    const waitResult = await wolService.waitForPort({
      host: hostname,
      port: targetPort,
      timeoutMs: timeoutSeconds * 1000,
      requestId,
    });

    if (activeWaitRequestByHostId.get(host.id) === requestId) {
      activeWaitRequestByHostId.delete(host.id);
    }

    if (waitResult.cancelled) {
      notify.info(t('wol.toast.cancelled', { label }));
      return false;
    }

    if (waitResult.reachable) {
      notify.success(t('wol.toast.ready', { label }));
      onConnect(host);
      return true;
    }

    notify.warning(
      t('wol.toast.timeout', { label, timeout: timeoutSeconds }),
      {
        duration: 6000,
        actionLabel: t('vault.hosts.connect'),
        onClick: () => onConnect(host),
      },
    );
    return false;
  } catch (err) {
    if (activeWaitRequestByHostId.get(host.id) === requestId) {
      activeWaitRequestByHostId.delete(host.id);
    }
    notify.error(
      t('wol.toast.sendFailed', {
        label,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return false;
  }
}
