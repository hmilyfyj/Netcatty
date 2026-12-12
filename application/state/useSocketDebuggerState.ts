import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  encodePayload,
  normalizeSocketPresets,
  validateSocketConfig,
  type SocketConnectedClient,
  type SocketLineEnding,
  type SocketLogEntry,
  type SocketPayloadFormat,
  type SocketPreset,
  type SocketProtocol,
  type SocketSessionStatus,
} from '../../domain/socketDebugger';
import { STORAGE_KEY_SOCKET_DEBUGGER_PRESETS } from '../../infrastructure/config/storageKeys';
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';

const MAX_LOG_ENTRIES = 2000;

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sock-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseOptionalPort(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return Number.NaN;
  return Number.parseInt(trimmed, 10);
}

export interface UseSocketDebuggerStateResult {
  bridgeAvailable: boolean;
  protocol: SocketProtocol;
  setProtocol: (protocol: SocketProtocol) => void;
  host: string;
  setHost: (host: string) => void;
  portText: string;
  setPortText: (port: string) => void;
  localPortText: string;
  setLocalPortText: (localPort: string) => void;
  url: string;
  setUrl: (url: string) => void;
  status: SocketSessionStatus;
  isActive: boolean;
  isBusy: boolean;
  localEndpoint: string | null;
  lastError: string | null;
  connectedClients: SocketConnectedClient[];
  selectedClientId: string;
  setSelectedClientId: (clientId: string) => void;
  logs: SocketLogEntry[];
  txBytes: number;
  rxBytes: number;
  clearLogs: () => void;
  payloadFormat: SocketPayloadFormat;
  setPayloadFormat: (format: SocketPayloadFormat) => void;
  lineEnding: SocketLineEnding;
  setLineEnding: (ending: SocketLineEnding) => void;
  udpTargetHost: string;
  setUdpTargetHost: (host: string) => void;
  udpTargetPortText: string;
  setUdpTargetPortText: (port: string) => void;
  presets: SocketPreset[];
  savePreset: (name: string) => SocketPreset | null;
  loadPreset: (preset: SocketPreset) => void;
  deletePreset: (id: string) => void;
  configValidation: { valid: boolean; error?: string };
  connect: () => Promise<{ ok: boolean; error?: string }>;
  disconnect: () => Promise<void>;
  send: (input: string) => Promise<{ ok: boolean; error?: string; byteLength?: number }>;
}

export function useSocketDebuggerState(): UseSocketDebuggerStateResult {
  const bridge = netcattyBridge.get()?.socketDebugger;
  const bridgeAvailable = Boolean(bridge);

  const [protocol, setProtocolState] = useState<SocketProtocol>('tcp-client');
  const [host, setHost] = useState<string>('127.0.0.1');
  const [portText, setPortText] = useState<string>('8080');
  const [localPortText, setLocalPortText] = useState<string>('');
  const [url, setUrl] = useState<string>('ws://127.0.0.1:8080');

  const [status, setStatus] = useState<SocketSessionStatus>('idle');
  const [localEndpoint, setLocalEndpoint] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [connectedClients, setConnectedClients] = useState<SocketConnectedClient[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string>('all');

  const [logs, setLogs] = useState<SocketLogEntry[]>([]);
  const [txBytes, setTxBytes] = useState<number>(0);
  const [rxBytes, setRxBytes] = useState<number>(0);

  const [payloadFormat, setPayloadFormat] = useState<SocketPayloadFormat>('utf8');
  const [lineEnding, setLineEnding] = useState<SocketLineEnding>('none');
  const [udpTargetHost, setUdpTargetHost] = useState<string>('');
  const [udpTargetPortText, setUdpTargetPortText] = useState<string>('');

  const [presets, setPresets] = useState<SocketPreset[]>(() =>
    normalizeSocketPresets(localStorageAdapter.read<unknown>(STORAGE_KEY_SOCKET_DEBUGGER_PRESETS)),
  );

  const activeSessionIdRef = useRef<string | null>(null);

  const appendLog = useCallback((entry: Omit<SocketLogEntry, 'id'>) => {
    setLogs((prev) => {
      const next: SocketLogEntry = { id: createId(), ...entry };
      if (prev.length >= MAX_LOG_ENTRIES) {
        return [...prev.slice(prev.length - MAX_LOG_ENTRIES + 1), next];
      }
      return [...prev, next];
    });
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
    setTxBytes(0);
    setRxBytes(0);
  }, []);

  const setProtocol = useCallback((nextProtocol: SocketProtocol) => {
    setProtocolState(nextProtocol);
    setLastError(null);
    if (nextProtocol === 'tcp-server' && host === '127.0.0.1') {
      setHost('0.0.0.0');
    } else if ((nextProtocol === 'tcp-client' || nextProtocol === 'udp') && host === '0.0.0.0') {
      setHost('127.0.0.1');
    }
  }, [host]);

  const parsedConfig = useMemo(() => {
    const port = parseOptionalPort(portText);
    const localPort = parseOptionalPort(localPortText);
    return {
      protocol,
      host: host.trim(),
      port,
      localPort,
      url: url.trim(),
    };
  }, [host, localPortText, portText, protocol, url]);

  const configValidation = useMemo(
    () => validateSocketConfig(parsedConfig),
    [parsedConfig],
  );

  // Subscribe to Electron main socket events
  useEffect(() => {
    const api = netcattyBridge.get()?.socketDebugger;
    if (!api) return undefined;

    const unsubscribe = api.onEvent((event) => {
      if (!event || event.sessionId !== activeSessionIdRef.current) return;

      if (event.type === 'status') {
        if (event.status) setStatus(event.status);
        if (event.localAddress && event.localPort !== undefined) {
          setLocalEndpoint(`${event.localAddress}:${event.localPort}`);
        }
        if (event.status === 'connected') {
          appendLog({
            timestamp: event.timestamp,
            direction: 'sys',
            peer: event.peer,
            byteLength: 0,
            text: event.peer ? `Connected to ${event.peer}` : 'Connected',
          });
        } else if (event.status === 'listening') {
          const bound =
            event.localAddress && event.localPort !== undefined
              ? `${event.localAddress}:${event.localPort}`
              : '';
          appendLog({
            timestamp: event.timestamp,
            direction: 'sys',
            peer: bound || undefined,
            byteLength: 0,
            text: bound ? `Listening on ${bound}` : 'Listening',
          });
        }
        return;
      }

      if (event.type === 'data') {
        const bytes = event.byteLength ?? 0;
        setRxBytes((prev) => prev + bytes);
        appendLog({
          timestamp: event.timestamp,
          direction: 'rx',
          peer: event.peer,
          clientId: event.clientId,
          byteLength: bytes,
          base64Data: event.base64Data,
          isBinary: event.isBinary,
        });
        return;
      }

      if (event.type === 'client-connected' && event.clientId) {
        const client: SocketConnectedClient = {
          clientId: event.clientId,
          peer: event.peer || event.clientId,
          remoteAddress: event.remoteAddress,
          remotePort: event.remotePort,
          connectedAt: event.connectedAt || event.timestamp,
        };
        setConnectedClients((prev) => [
          ...prev.filter((item) => item.clientId !== client.clientId),
          client,
        ]);
        appendLog({
          timestamp: event.timestamp,
          direction: 'sys',
          clientId: client.clientId,
          peer: client.peer,
          byteLength: 0,
          text: `Client connected (${client.clientId}: ${client.peer})`,
        });
        return;
      }

      if (event.type === 'client-disconnected' && event.clientId) {
        setConnectedClients((prev) => prev.filter((item) => item.clientId !== event.clientId));
        setSelectedClientId((prev) => (prev === event.clientId ? 'all' : prev));
        appendLog({
          timestamp: event.timestamp,
          direction: 'sys',
          clientId: event.clientId,
          peer: event.peer,
          byteLength: 0,
          text: `Client disconnected (${event.clientId}${event.peer ? `: ${event.peer}` : ''})`,
        });
        return;
      }

      if (event.type === 'error') {
        const message = event.error || 'Socket error';
        setLastError(message);
        appendLog({
          timestamp: event.timestamp,
          direction: 'sys',
          clientId: event.clientId,
          peer: event.peer,
          byteLength: 0,
          text: `Error: ${message}`,
        });
        return;
      }

      if (event.type === 'close') {
        activeSessionIdRef.current = null;
        setStatus(event.status === 'error' ? 'error' : 'idle');
        setLocalEndpoint(null);
        setConnectedClients([]);
        setSelectedClientId('all');
        const reasonSuffix =
          event.code !== undefined
            ? ` (code ${event.code}${event.reason ? `: ${event.reason}` : ''})`
            : '';
        appendLog({
          timestamp: event.timestamp,
          direction: 'sys',
          byteLength: 0,
          text: `Disconnected${reasonSuffix}`,
        });
      }
    });

    return () => {
      unsubscribe();
    };
  }, [appendLog]);

  // Ensure open socket sessions are torn down on unmount.
  useEffect(() => {
    return () => {
      const sid = activeSessionIdRef.current;
      if (sid) {
        activeSessionIdRef.current = null;
        void netcattyBridge.get()?.socketDebugger?.close(sid);
      }
    };
  }, []);

  const connect = useCallback(async () => {
    const api = netcattyBridge.get()?.socketDebugger;
    if (!api) {
      const error = 'Socket Debugger requires the Electron desktop runtime';
      setLastError(error);
      return { ok: false, error };
    }

    const validation = validateSocketConfig(parsedConfig);
    if (!validation.valid) {
      setLastError(validation.error || 'Invalid socket configuration');
      return { ok: false, error: validation.error };
    }

    if (activeSessionIdRef.current) {
      await api.close(activeSessionIdRef.current);
      activeSessionIdRef.current = null;
    }

    const sessionId = createId();
    activeSessionIdRef.current = sessionId;
    setLastError(null);
    setConnectedClients([]);
    setSelectedClientId('all');
    setStatus('connecting');

    const res = await api.open({
      sessionId,
      protocol: parsedConfig.protocol,
      host: parsedConfig.host || undefined,
      port: parsedConfig.port,
      localPort: parsedConfig.localPort,
      url: parsedConfig.url || undefined,
    });

    if (!res.ok) {
      if (activeSessionIdRef.current === sessionId) {
        activeSessionIdRef.current = null;
      }
      const errMsg = res.error || 'Failed to open socket';
      setStatus('error');
      setLastError(errMsg);
      return { ok: false, error: errMsg };
    }

    if (res.localAddress && res.localPort !== undefined) {
      setLocalEndpoint(`${res.localAddress}:${res.localPort}`);
    }
    return { ok: true };
  }, [parsedConfig]);

  const disconnect = useCallback(async () => {
    const api = netcattyBridge.get()?.socketDebugger;
    const sid = activeSessionIdRef.current;
    if (!api || !sid) {
      setStatus('idle');
      setLocalEndpoint(null);
      setConnectedClients([]);
      setSelectedClientId('all');
      return;
    }
    setStatus('closing');
    await api.close(sid);
    if (activeSessionIdRef.current === sid) {
      activeSessionIdRef.current = null;
      setStatus('idle');
      setLocalEndpoint(null);
      setConnectedClients([]);
      setSelectedClientId('all');
    }
  }, []);

  const send = useCallback(
    async (input: string) => {
      const api = netcattyBridge.get()?.socketDebugger;
      const sid = activeSessionIdRef.current;
      if (!api || !sid) {
        return { ok: false, error: 'Not connected' };
      }

      let encoded: { base64: string; byteLength: number };
      try {
        encoded = encodePayload(input, payloadFormat, lineEnding);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Invalid payload';
        return { ok: false, error: message };
      }

      const overrideHost = protocol === 'udp' ? udpTargetHost.trim() : '';
      const overridePort = protocol === 'udp' ? parseOptionalPort(udpTargetPortText) : undefined;
      if (protocol === 'udp' && udpTargetPortText.trim() && (overridePort === undefined || Number.isNaN(overridePort))) {
        return { ok: false, error: 'UDP override port must be a valid integer (1-65535)' };
      }

      const res = await api.send({
        sessionId: sid,
        base64Data: encoded.base64,
        clientId: protocol === 'tcp-server' ? selectedClientId : undefined,
        targetHost: overrideHost || undefined,
        targetPort: overridePort,
        isBinary: protocol === 'ws-client' ? payloadFormat !== 'utf8' : undefined,
      });

      if (!res.ok) {
        const error = res.error || 'Failed to send payload';
        appendLog({
          timestamp: Date.now(),
          direction: 'sys',
          byteLength: 0,
          text: `Send failed: ${error}`,
        });
        return { ok: false, error };
      }

      setTxBytes((prev) => prev + encoded.byteLength);
      appendLog({
        timestamp: Date.now(),
        direction: 'tx',
        peer: res.peer,
        clientId: protocol === 'tcp-server' && selectedClientId !== 'all' ? selectedClientId : undefined,
        byteLength: encoded.byteLength,
        base64Data: encoded.base64,
        isBinary: protocol === 'ws-client' ? payloadFormat !== 'utf8' : undefined,
      });
      return { ok: true, byteLength: encoded.byteLength };
    },
    [
      appendLog,
      lineEnding,
      payloadFormat,
      protocol,
      selectedClientId,
      udpTargetHost,
      udpTargetPortText,
    ],
  );

  const persistPresets = useCallback((next: SocketPreset[]) => {
    setPresets(next);
    localStorageAdapter.write(STORAGE_KEY_SOCKET_DEBUGGER_PRESETS, next);
  }, []);

  const savePreset = useCallback(
    (name: string): SocketPreset | null => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const port = parseOptionalPort(portText);
      const localPort = parseOptionalPort(localPortText);
      const preset: SocketPreset = {
        id: createId(),
        name: trimmed,
        protocol,
        host: host.trim(),
        port: typeof port === 'number' && Number.isInteger(port) ? port : 0,
        ...(typeof localPort === 'number' && Number.isInteger(localPort) ? { localPort } : {}),
        ...(protocol === 'ws-client' ? { url: url.trim() } : {}),
        payloadFormat,
        lineEnding,
        createdAt: Date.now(),
      };
      persistPresets([preset, ...presets]);
      return preset;
    },
    [host, lineEnding, localPortText, payloadFormat, persistPresets, portText, presets, protocol, url],
  );

  const loadPreset = useCallback((preset: SocketPreset) => {
    setProtocolState(preset.protocol);
    setHost(preset.host ?? '');
    setPortText(preset.port ? String(preset.port) : preset.protocol === 'tcp-server' ? '0' : '');
    setLocalPortText(preset.localPort !== undefined ? String(preset.localPort) : '');
    if (preset.url !== undefined) setUrl(preset.url);
    if (preset.payloadFormat) setPayloadFormat(preset.payloadFormat);
    if (preset.lineEnding) setLineEnding(preset.lineEnding);
    setLastError(null);
  }, []);

  const deletePreset = useCallback(
    (id: string) => {
      persistPresets(presets.filter((item) => item.id !== id));
    },
    [persistPresets, presets],
  );

  const isActive = status === 'connected' || status === 'listening';
  const isBusy = status === 'connecting' || status === 'closing';

  return {
    bridgeAvailable,
    protocol,
    setProtocol,
    host,
    setHost,
    portText,
    setPortText,
    localPortText,
    setLocalPortText,
    url,
    setUrl,
    status,
    isActive,
    isBusy,
    localEndpoint,
    lastError,
    connectedClients,
    selectedClientId,
    setSelectedClientId,
    logs,
    txBytes,
    rxBytes,
    clearLogs,
    payloadFormat,
    setPayloadFormat,
    lineEnding,
    setLineEnding,
    udpTargetHost,
    setUdpTargetHost,
    udpTargetPortText,
    setUdpTargetPortText,
    presets,
    savePreset,
    loadPreset,
    deletePreset,
    configValidation,
    connect,
    disconnect,
    send,
  };
}
