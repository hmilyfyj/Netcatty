import { netcattyBridge } from './netcattyBridge';

export const wolService = {
  isAvailable(): boolean {
    const bridge = netcattyBridge.get();
    return Boolean(bridge?.wolSend && bridge?.wolWaitPort && bridge?.wolCancelWait);
  },

  async send(options: NetcattyWolSendOptions): Promise<NetcattyWolSendResult> {
    const bridge = netcattyBridge.get();
    if (!bridge?.wolSend) {
      return { ok: false, error: 'Wake-on-LAN bridge is unavailable.' };
    }
    return bridge.wolSend(options);
  },

  async waitForPort(options: NetcattyWolWaitPortOptions): Promise<NetcattyWolWaitPortResult> {
    const bridge = netcattyBridge.get();
    if (!bridge?.wolWaitPort) {
      return {
        reachable: false,
        elapsedMs: 0,
        error: 'Wake-on-LAN bridge is unavailable.',
      };
    }
    return bridge.wolWaitPort(options);
  },

  async cancelWait(requestId: string): Promise<NetcattyWolCancelWaitResult> {
    const bridge = netcattyBridge.get();
    if (!bridge?.wolCancelWait) {
      return { ok: false, cancelled: false };
    }
    return bridge.wolCancelWait(requestId);
  },
};
