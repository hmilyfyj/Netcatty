declare global {
  interface NetcattyWolSendOptions {
    mac: string;
    broadcastAddress?: string;
    port?: number;
    repeatCount?: number;
    intervalMs?: number;
  }

  interface NetcattyWolSendResult {
    ok: boolean;
    mac?: string;
    broadcastAddress?: string;
    port?: number;
    packetsSent?: number;
    error?: string;
  }

  interface NetcattyWolWaitPortOptions {
    host: string;
    port: number;
    timeoutMs?: number;
    intervalMs?: number;
    requestId?: string;
  }

  interface NetcattyWolWaitPortResult {
    reachable: boolean;
    elapsedMs: number;
    cancelled?: boolean;
    error?: string;
  }

  interface NetcattyWolCancelWaitResult {
    ok: boolean;
    cancelled: boolean;
  }

  interface NetcattyBridge {
    wolSend?(options: NetcattyWolSendOptions): Promise<NetcattyWolSendResult>;
    wolWaitPort?(options: NetcattyWolWaitPortOptions): Promise<NetcattyWolWaitPortResult>;
    wolCancelWait?(requestId: string): Promise<NetcattyWolCancelWaitResult>;
  }
}

export {};
