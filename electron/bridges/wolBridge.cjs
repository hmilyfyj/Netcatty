"use strict";

/**
 * Wake-on-LAN (WOL) Bridge
 *
 * Sends 102-byte UDP Magic Packets and polls TCP port reachability with
 * cancellation support for "Wake & Connect".
 */

const crypto = require("node:crypto");
const dgram = require("node:dgram");
const net = require("node:net");

const DEFAULT_BROADCAST_ADDRESS = "255.255.255.255";
const DEFAULT_WOL_PORT = 9;
const DEFAULT_REPEAT_COUNT = 3;
const MAX_REPEAT_COUNT = 10;
const DEFAULT_REPEAT_INTERVAL_MS = 80;
const MAX_REPEAT_INTERVAL_MS = 1_000;
const DEFAULT_WAIT_TIMEOUT_MS = 60_000;
const MIN_WAIT_TIMEOUT_MS = 100;
const MAX_WAIT_TIMEOUT_MS = 300_000;
const DEFAULT_WAIT_INTERVAL_MS = 1_000;
const MIN_WAIT_INTERVAL_MS = 20;
const MAX_WAIT_INTERVAL_MS = 10_000;
const WOL_MAGIC_PACKET_LENGTH = 102;

const MAC_COLON_RE = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/;
const MAC_HYPHEN_RE = /^([0-9a-fA-F]{2}-){5}[0-9a-fA-F]{2}$/;
const MAC_DOT_RE = /^([0-9a-fA-F]{4}\.){2}[0-9a-fA-F]{4}$/;
const MAC_BARE_RE = /^[0-9a-fA-F]{12}$/;

/** @type {Map<string, { cancel: () => void }>} */
const activeWaits = new Map();

function normalizeMacAddress(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let hex;
  if (MAC_COLON_RE.test(trimmed)) {
    hex = trimmed.replaceAll(":", "");
  } else if (MAC_HYPHEN_RE.test(trimmed)) {
    hex = trimmed.replaceAll("-", "");
  } else if (MAC_DOT_RE.test(trimmed)) {
    hex = trimmed.replaceAll(".", "");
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
  ].join(":");
}

function buildMagicPacket(mac) {
  const normalized = normalizeMacAddress(mac);
  if (!normalized) {
    throw new Error(`Invalid MAC address: "${String(mac ?? "")}"`);
  }

  const macBytes = normalized.split(":").map((octet) => Number.parseInt(octet, 16));
  const packet = Buffer.alloc(WOL_MAGIC_PACKET_LENGTH);
  packet.fill(0xff, 0, 6);
  for (let repeat = 0; repeat < 16; repeat += 1) {
    const offset = 6 + repeat * 6;
    for (let i = 0; i < 6; i += 1) {
      packet[offset + i] = macBytes[i];
    }
  }
  return packet;
}

function isValidPort(port) {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bindUdpSocket(socket) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      socket.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      socket.removeListener("error", onError);
      resolve();
    };
    socket.once("error", onError);
    socket.once("listening", onListening);
    socket.bind(0);
  });
}

function sendUdpPacket(socket, packet, port, address) {
  return new Promise((resolve, reject) => {
    socket.send(packet, 0, packet.length, port, address, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

async function sendMagicPacket(options = {}, deps = {}) {
  const normalizedMac = normalizeMacAddress(options?.mac);
  if (!normalizedMac) {
    return { ok: false, error: "Invalid MAC address." };
  }

  const rawBroadcast = options?.broadcastAddress;
  const broadcastAddress =
    rawBroadcast === undefined || rawBroadcast === null || rawBroadcast === ""
      ? DEFAULT_BROADCAST_ADDRESS
      : typeof rawBroadcast === "string"
        ? rawBroadcast.trim()
        : "";
  if (!broadcastAddress || /\s/.test(broadcastAddress)) {
    return { ok: false, error: "Invalid broadcast address." };
  }

  const port = options?.port === undefined || options?.port === null
    ? DEFAULT_WOL_PORT
    : Number(options.port);
  if (!isValidPort(port)) {
    return { ok: false, error: "Invalid UDP port (expected 1-65535)." };
  }

  const rawRepeat = options?.repeatCount;
  const repeatCount = rawRepeat === undefined || rawRepeat === null
    ? DEFAULT_REPEAT_COUNT
    : Number(rawRepeat);
  if (!Number.isInteger(repeatCount) || repeatCount < 1) {
    return { ok: false, error: "Invalid repeatCount (expected integer >= 1)." };
  }
  const effectiveRepeat = Math.min(MAX_REPEAT_COUNT, repeatCount);

  const rawInterval = options?.intervalMs;
  const intervalMs = rawInterval === undefined || rawInterval === null
    ? DEFAULT_REPEAT_INTERVAL_MS
    : Number.isFinite(Number(rawInterval))
      ? Math.min(MAX_REPEAT_INTERVAL_MS, Math.max(0, Math.round(Number(rawInterval))))
      : DEFAULT_REPEAT_INTERVAL_MS;

  const dgramModule = deps.dgram || dgram;
  const packet = buildMagicPacket(normalizedMac);
  let socket = null;
  try {
    socket = dgramModule.createSocket("udp4");
    await bindUdpSocket(socket);
    socket.setBroadcast(true);

    for (let i = 0; i < effectiveRepeat; i += 1) {
      await sendUdpPacket(socket, packet, port, broadcastAddress);
      if (i + 1 < effectiveRepeat && intervalMs > 0) {
        await sleep(intervalMs);
      }
    }

    return {
      ok: true,
      mac: normalizedMac,
      broadcastAddress,
      port,
      packetsSent: effectiveRepeat,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (socket) {
      try {
        socket.close();
      } catch {
        // Ignore already-closed socket errors.
      }
    }
  }
}

function waitForPort(options = {}, deps = {}) {
  const host = typeof options?.host === "string" ? options.host.trim() : "";
  if (!host || /\s/.test(host)) {
    return Promise.resolve({
      reachable: false,
      elapsedMs: 0,
      error: "Invalid host.",
    });
  }

  const port = Number(options?.port);
  if (!isValidPort(port)) {
    return Promise.resolve({
      reachable: false,
      elapsedMs: 0,
      error: "Invalid TCP port (expected 1-65535).",
    });
  }

  const rawTimeout = options?.timeoutMs;
  const timeoutMs = rawTimeout === undefined || rawTimeout === null
    ? DEFAULT_WAIT_TIMEOUT_MS
    : Number.isFinite(Number(rawTimeout))
      ? Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(MIN_WAIT_TIMEOUT_MS, Math.round(Number(rawTimeout))))
      : DEFAULT_WAIT_TIMEOUT_MS;

  const rawInterval = options?.intervalMs;
  const intervalMs = rawInterval === undefined || rawInterval === null
    ? DEFAULT_WAIT_INTERVAL_MS
    : Number.isFinite(Number(rawInterval))
      ? Math.min(MAX_WAIT_INTERVAL_MS, Math.max(MIN_WAIT_INTERVAL_MS, Math.round(Number(rawInterval))))
      : DEFAULT_WAIT_INTERVAL_MS;

  const requestId =
    typeof options?.requestId === "string" && options.requestId.trim()
      ? options.requestId.trim()
      : crypto.randomUUID();

  // Cancel any superseded wait sharing the same requestId to avoid leaked sockets/timers.
  if (activeWaits.has(requestId)) {
    activeWaits.get(requestId)?.cancel();
  }

  const netModule = deps.net || net;
  const startedAt = Date.now();
  const deadlineAt = startedAt + timeoutMs;

  return new Promise((resolve) => {
    let settled = false;
    /** @type {import("node:net").Socket | null} */
    let currentSocket = null;
    /** @type {NodeJS.Timeout | null} */
    let sleepTimer = null;
    /** @type {NodeJS.Timeout | null} */
    let deadlineTimer = null;

    const cleanupCurrentSocket = () => {
      if (!currentSocket) return;
      const sock = currentSocket;
      currentSocket = null;
      try {
        sock.removeAllListeners();
        sock.destroy();
      } catch {
        // Ignore teardown errors.
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (sleepTimer) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      cleanupCurrentSocket();
      if (activeWaits.get(requestId) === handle) {
        activeWaits.delete(requestId);
      }
      resolve(result);
    };

    const handle = {
      cancel: () => {
        finish({
          reachable: false,
          elapsedMs: Math.max(0, Date.now() - startedAt),
          cancelled: true,
        });
      },
    };
    activeWaits.set(requestId, handle);

    deadlineTimer = setTimeout(() => {
      finish({
        reachable: false,
        elapsedMs: Math.max(0, Date.now() - startedAt),
      });
    }, timeoutMs);

    const scheduleNextProbe = () => {
      if (settled) return;
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        finish({
          reachable: false,
          elapsedMs: Math.max(0, Date.now() - startedAt),
        });
        return;
      }
      const delayMs = Math.min(intervalMs, remainingMs);
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        attemptProbe();
      }, delayMs);
    };

    const attemptProbe = () => {
      if (settled) return;
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        finish({
          reachable: false,
          elapsedMs: Math.max(0, Date.now() - startedAt),
        });
        return;
      }

      let probeDone = false;
      const onProbeFailure = () => {
        if (probeDone || settled) return;
        probeDone = true;
        cleanupCurrentSocket();
        scheduleNextProbe();
      };

      try {
        const socket = netModule.createConnection({ host, port });
        currentSocket = socket;
        const attemptTimeoutMs = Math.max(
          50,
          Math.min(remainingMs, Math.max(1_500, intervalMs * 2)),
        );
        socket.setTimeout(attemptTimeoutMs);

        socket.once("connect", () => {
          if (probeDone || settled) return;
          probeDone = true;
          finish({
            reachable: true,
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
        });
        socket.once("timeout", onProbeFailure);
        socket.once("error", onProbeFailure);
        socket.once("close", onProbeFailure);
      } catch {
        onProbeFailure();
      }
    };

    attemptProbe();
  });
}

function cancelWait(requestId) {
  const id = typeof requestId === "string" ? requestId.trim() : "";
  if (!id) {
    return { ok: true, cancelled: false };
  }
  const entry = activeWaits.get(id);
  if (!entry) {
    return { ok: true, cancelled: false };
  }
  entry.cancel();
  return { ok: true, cancelled: true };
}

function cancelAllWaits() {
  for (const entry of [...activeWaits.values()]) {
    entry.cancel();
  }
  activeWaits.clear();
}

function registerHandlers(ipcMain) {
  ipcMain.handle("netcatty:wol:send", (_event, payload) => sendMagicPacket(payload));
  ipcMain.handle("netcatty:wol:wait-port", (_event, payload) => waitForPort(payload));
  ipcMain.handle("netcatty:wol:cancel-wait", (_event, payload) =>
    cancelWait(typeof payload === "string" ? payload : payload?.requestId),
  );
}

module.exports = {
  DEFAULT_BROADCAST_ADDRESS,
  DEFAULT_WOL_PORT,
  DEFAULT_REPEAT_COUNT,
  DEFAULT_REPEAT_INTERVAL_MS,
  WOL_MAGIC_PACKET_LENGTH,
  normalizeMacAddress,
  buildMagicPacket,
  sendMagicPacket,
  waitForPort,
  cancelWait,
  cancelAllWaits,
  registerHandlers,
};
