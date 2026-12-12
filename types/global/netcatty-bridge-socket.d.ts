declare global {
  interface SocketDebuggerOpenOptions {
    sessionId?: string;
    protocol: import("../../domain/socketDebugger").SocketProtocol;
    host?: string;
    port?: number;
    localPort?: number;
    url?: string;
    connectTimeoutMs?: number;
  }

  interface SocketDebuggerOpenResult {
    ok: boolean;
    sessionId?: string;
    localAddress?: string;
    localPort?: number;
    peer?: string;
    error?: string;
  }

  interface SocketDebuggerSendOptions {
    sessionId: string;
    base64Data: string;
    clientId?: string;
    targetHost?: string;
    targetPort?: number;
    isBinary?: boolean;
  }

  interface SocketDebuggerSendResult {
    ok: boolean;
    byteLength?: number;
    recipients?: number;
    peer?: string;
    error?: string;
  }

  interface SocketDebuggerCloseResult {
    ok: boolean;
    alreadyClosed?: boolean;
    closedCount?: number;
    error?: string;
  }

  interface SocketDebuggerEvent {
    sessionId: string;
    type:
      | "status"
      | "data"
      | "error"
      | "close"
      | "client-connected"
      | "client-disconnected";
    timestamp: number;
    status?: import("../../domain/socketDebugger").SocketSessionStatus;
    peer?: string;
    clientId?: string;
    remoteAddress?: string;
    remotePort?: number;
    connectedAt?: number;
    localAddress?: string;
    localPort?: number;
    base64Data?: string;
    byteLength?: number;
    isBinary?: boolean;
    error?: string;
    hadError?: boolean;
    code?: number;
    reason?: string;
  }

  interface SocketDebuggerBridgeApi {
    open(options: SocketDebuggerOpenOptions): Promise<SocketDebuggerOpenResult>;
    send(options: SocketDebuggerSendOptions): Promise<SocketDebuggerSendResult>;
    close(sessionId: string): Promise<SocketDebuggerCloseResult>;
    closeAll(): Promise<SocketDebuggerCloseResult>;
    onEvent(cb: (event: SocketDebuggerEvent) => void): () => void;
  }

  interface NetcattyBridge {
    socketDebugger?: SocketDebuggerBridgeApi;
  }
}

export {};
