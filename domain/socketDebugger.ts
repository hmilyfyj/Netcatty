/**
 * Pure domain types and helpers for the Lightweight Socket Debugger
 * (TCP Client, TCP Server, UDP, and WebSocket Client).
 */

export type SocketProtocol = 'tcp-client' | 'tcp-server' | 'udp' | 'ws-client';

export type SocketPayloadFormat = 'utf8' | 'hex' | 'base64';

export type SocketLineEnding = 'none' | 'lf' | 'crlf';

export type SocketSessionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'listening'
  | 'closing'
  | 'error';

export interface SocketConfig {
  protocol: SocketProtocol;
  host?: string;
  port?: number;
  localPort?: number;
  url?: string;
}

export interface SocketPreset {
  id: string;
  name: string;
  protocol: SocketProtocol;
  host: string;
  port: number;
  localPort?: number;
  url?: string;
  payloadFormat?: SocketPayloadFormat;
  lineEnding?: SocketLineEnding;
  createdAt: number;
}

export interface SocketLogEntry {
  id: string;
  timestamp: number;
  direction: 'tx' | 'rx' | 'sys';
  peer?: string;
  clientId?: string;
  byteLength: number;
  base64Data?: string;
  text?: string;
  isBinary?: boolean;
}

export interface SocketConnectedClient {
  clientId: string;
  peer: string;
  remoteAddress?: string;
  remotePort?: number;
  connectedAt: number;
}

export interface EncodedSocketPayload {
  base64: string;
  byteLength: number;
}

export interface SocketConfigValidationResult {
  valid: boolean;
  error?: string;
}

export const SOCKET_PROTOCOLS: readonly SocketProtocol[] = [
  'tcp-client',
  'tcp-server',
  'udp',
  'ws-client',
] as const;

export const SOCKET_PAYLOAD_FORMATS: readonly SocketPayloadFormat[] = [
  'utf8',
  'hex',
  'base64',
] as const;

export const SOCKET_LINE_ENDINGS: readonly SocketLineEnding[] = [
  'none',
  'lf',
  'crlf',
] as const;

const PROTOCOL_SET = new Set<string>(SOCKET_PROTOCOLS);
const FORMAT_SET = new Set<string>(SOCKET_PAYLOAD_FORMATS);
const LINE_ENDING_SET = new Set<string>(SOCKET_LINE_ENDINGS);

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;

    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += hasB1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '=';
    out += hasB2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return out;
}

export function base64ToBytes(rawInput: string): Uint8Array {
  const cleaned = rawInput.replace(/\s+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid Base64: length must be a multiple of 4');
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error('Invalid Base64: contains illegal characters');
  }

  let padding = 0;
  if (cleaned.endsWith('==')) padding = 2;
  else if (cleaned.endsWith('=')) padding = 1;

  const byteLen = (cleaned.length / 4) * 3 - padding;
  const out = new Uint8Array(byteLen);
  let outIndex = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
    const v2 = c2 === 61 ? 0 : (c2 < 128 ? BASE64_LOOKUP[c2] : -1);
    const v3 = c3 === 61 ? 0 : (c3 < 128 ? BASE64_LOOKUP[c3] : -1);

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid Base64: contains illegal characters');
    }

    const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIndex < byteLen) out[outIndex++] = (triplet >> 16) & 0xff;
    if (outIndex < byteLen) out[outIndex++] = (triplet >> 8) & 0xff;
    if (outIndex < byteLen) out[outIndex++] = triplet & 0xff;
  }

  return out;
}

function getLineEndingBytes(lineEnding: SocketLineEnding): Uint8Array {
  if (lineEnding === 'lf') return new Uint8Array([0x0a]);
  if (lineEnding === 'crlf') return new Uint8Array([0x0d, 0x0a]);
  return new Uint8Array(0);
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (b.length === 0) return a;
  if (a.length === 0) return b;
  const merged = new Uint8Array(a.length + b.length);
  merged.set(a, 0);
  merged.set(b, a.length);
  return merged;
}

function parseStrictHex(input: string): Uint8Array {
  const cleaned = input.replace(/[\s:]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
    throw new Error('Invalid HEX payload: only hexadecimal digits (0-9, A-F), spaces, and colons are allowed');
  }
  if (cleaned.length % 2 !== 0) {
    throw new Error('Invalid HEX payload: expected an even number of hexadecimal characters');
  }
  const bytes = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < cleaned.length; i += 2) {
    bytes[i / 2] = parseInt(cleaned.slice(i, i + 2), 16);
  }
  return bytes;
}

/**
 * Encode user input according to payload format and optional line ending.
 * Throws a descriptive Error when HEX or Base64 validation fails.
 */
export function encodePayload(
  input: string,
  format: SocketPayloadFormat,
  lineEnding: SocketLineEnding = 'none',
): EncodedSocketPayload {
  const suffix = getLineEndingBytes(lineEnding);
  let body: Uint8Array;

  if (format === 'utf8') {
    body = utf8Encoder.encode(input);
  } else if (format === 'hex') {
    body = parseStrictHex(input);
  } else if (format === 'base64') {
    body = base64ToBytes(input);
  } else {
    throw new Error(`Unsupported payload format: ${String(format)}`);
  }

  const combined = concatBytes(body, suffix);
  return {
    base64: bytesToBase64(combined),
    byteLength: combined.length,
  };
}

/**
 * Format raw base64-encoded bytes into UTF-8 text, spaced uppercase HEX, or canonical Base64.
 */
export function formatBytes(
  base64Data: string | undefined,
  format: SocketPayloadFormat,
): string {
  if (!base64Data) return '';
  const bytes = base64ToBytes(base64Data);
  if (bytes.length === 0) return '';

  if (format === 'utf8') {
    return utf8Decoder.decode(bytes);
  }
  if (format === 'hex') {
    const parts = new Array<string>(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) {
      parts[i] = bytes[i].toString(16).toUpperCase().padStart(2, '0');
    }
    return parts.join(' ');
  }
  if (format === 'base64') {
    return bytesToBase64(bytes);
  }
  return '';
}

function isValidPort(port: unknown, allowZero: boolean): port is number {
  if (typeof port !== 'number' || !Number.isInteger(port)) return false;
  const min = allowZero ? 0 : 1;
  return port >= min && port <= 65535;
}

/**
 * Validate a socket configuration prior to opening a connection or listener.
 */
export function validateSocketConfig(
  config: Partial<SocketConfig> | null | undefined,
): SocketConfigValidationResult {
  if (!config || typeof config !== 'object') {
    return { valid: false, error: 'Socket configuration is required' };
  }

  const { protocol, host, port, localPort, url } = config;
  if (!protocol || !PROTOCOL_SET.has(protocol)) {
    return { valid: false, error: 'Unsupported protocol' };
  }

  if (protocol === 'tcp-client') {
    if (typeof host !== 'string' || host.trim().length === 0) {
      return { valid: false, error: 'Host is required for TCP Client' };
    }
    if (!isValidPort(port, false)) {
      return { valid: false, error: 'Port must be an integer between 1 and 65535' };
    }
    return { valid: true };
  }

  if (protocol === 'tcp-server') {
    if (!isValidPort(port, true)) {
      return { valid: false, error: 'Listen port must be an integer between 0 and 65535' };
    }
    return { valid: true };
  }

  if (protocol === 'udp') {
    if (localPort !== undefined && !isValidPort(localPort, true)) {
      return { valid: false, error: 'Local port must be an integer between 0 and 65535' };
    }
    const hasHost = typeof host === 'string' && host.trim().length > 0;
    const hasPort = port !== undefined && port !== null;
    if (hasHost && !isValidPort(port, false)) {
      return { valid: false, error: 'Target port must be an integer between 1 and 65535' };
    }
    if (hasPort && !isValidPort(port, false)) {
      return { valid: false, error: 'Target port must be an integer between 1 and 65535' };
    }
    if (hasPort && !hasHost) {
      return { valid: false, error: 'Target host is required when target port is set' };
    }
    return { valid: true };
  }

  // ws-client
  if (typeof url !== 'string' || url.trim().length === 0) {
    return { valid: false, error: 'WebSocket URL is required' };
  }
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { valid: false, error: 'Invalid WebSocket URL' };
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { valid: false, error: 'WebSocket URL must start with ws:// or wss://' };
  }
  if (!parsed.hostname) {
    return { valid: false, error: 'WebSocket URL must include a hostname' };
  }
  return { valid: true };
}

/**
 * Safely parse and normalize saved socket presets from untrusted storage.
 */
export function normalizeSocketPresets(raw: unknown): SocketPreset[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const presets: SocketPreset[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id : null;
    const name = typeof rec.name === 'string' && rec.name.trim().length > 0 ? rec.name.trim() : null;
    const protocol =
      typeof rec.protocol === 'string' && PROTOCOL_SET.has(rec.protocol)
        ? (rec.protocol as SocketProtocol)
        : null;
    if (!id || !name || !protocol || seenIds.has(id)) continue;

    seenIds.add(id);
    const host = typeof rec.host === 'string' ? rec.host : '';
    const port = typeof rec.port === 'number' && Number.isInteger(rec.port) ? rec.port : 0;
    const localPort =
      typeof rec.localPort === 'number' && Number.isInteger(rec.localPort)
        ? rec.localPort
        : undefined;
    const url = typeof rec.url === 'string' ? rec.url : undefined;
    const payloadFormat =
      typeof rec.payloadFormat === 'string' && FORMAT_SET.has(rec.payloadFormat)
        ? (rec.payloadFormat as SocketPayloadFormat)
        : undefined;
    const lineEnding =
      typeof rec.lineEnding === 'string' && LINE_ENDING_SET.has(rec.lineEnding)
        ? (rec.lineEnding as SocketLineEnding)
        : undefined;
    const createdAt =
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
        ? rec.createdAt
        : 0;

    presets.push({
      id,
      name,
      protocol,
      host,
      port,
      ...(localPort !== undefined ? { localPort } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(payloadFormat !== undefined ? { payloadFormat } : {}),
      ...(lineEnding !== undefined ? { lineEnding } : {}),
      createdAt,
    });
  }

  return presets;
}
