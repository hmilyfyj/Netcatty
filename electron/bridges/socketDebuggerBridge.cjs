"use strict";

/**
 * Lightweight Socket Debugger Bridge
 *
 * Manages TCP Client, TCP Server, UDP (IPv4), and WebSocket Client sessions
 * in the Electron main process, forwarding lifecycle and data events to the
 * owning renderer over `netcatty:socket:event`.
 */

const net = require("node:net");
const dgram = require("node:dgram");
const crypto = require("node:crypto");
const WebSocket = require("ws");

const SOCKET_EVENT_CHANNEL = "netcatty:socket:event";
const DEFAULT_CONNECT_TIMEOUT_MS = 15000;

function isValidPort(port, allowZero) {
  if (typeof port !== "number" || !Number.isInteger(port)) return false;
  return port >= (allowZero ? 0 : 1) && port <= 65535;
}

function formatPeer(address, port) {
  if (!address) return port ? `:${port}` : "";
  const normalized = address.startsWith("::ffff:") ? address.slice(7) : address;
  const bracketed = normalized.includes(":") ? `[${normalized}]` : normalized;
  return port ? `${bracketed}:${port}` : bracketed;
}

function decodeBase64Payload(base64Data) {
  if (typeof base64Data !== "string") {
    throw new Error("Payload base64Data must be a string");
  }
  const cleaned = base64Data.replace(/\s+/g, "");
  if (cleaned.length === 0) return Buffer.alloc(0);
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error("Invalid base64 payload");
  }
  return Buffer.from(cleaned, "base64");
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data.map((part) => toBuffer(part)));
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.from(String(data ?? ""), "utf8");
}

function createSocketDebuggerBridge() {
  const sessions = new Map();
  const observedSenders = new WeakSet();

  function emitEvent(session, payload) {
    const sender = session?.sender;
    if (!sender || typeof sender.send !== "function") return;
    if (typeof sender.isDestroyed === "function" && sender.isDestroyed()) return;
    try {
      sender.send(SOCKET_EVENT_CHANNEL, {
        sessionId: session.sessionId,
        timestamp: Date.now(),
        ...payload,
      });
    } catch {
      // Renderer may be tearing down concurrently.
    }
  }

  function observeSender(sender) {
    if (!sender || typeof sender !== "object" || observedSenders.has(sender)) return;
    observedSenders.add(sender);
    sender.once?.("destroyed", () => {
      void closeAllForSender(sender);
    });
  }

  async function closeSessionRecord(session, { suppressEmit = false } = {}) {
    if (!session || session.closed) return false;
    session.closed = true;
    if (sessions.get(session.sessionId) === session) {
      sessions.delete(session.sessionId);
    }

    try {
      if (session.protocol === "tcp-client") {
        if (session.socket) {
          session.socket.removeAllListeners();
          session.socket.destroy();
        }
      } else if (session.protocol === "tcp-server") {
        if (session.clients) {
          for (const client of session.clients.values()) {
            try {
              client.socket.removeAllListeners();
              client.socket.destroy();
            } catch {
              // ignore
            }
          }
          session.clients.clear();
        }
        if (session.server) {
          session.server.removeAllListeners();
          await new Promise((resolve) => {
            try {
              session.server.close(() => resolve());
            } catch {
              resolve();
            }
          });
        }
      } else if (session.protocol === "udp") {
        if (session.socket) {
          session.socket.removeAllListeners();
          await new Promise((resolve) => {
            try {
              session.socket.close(() => resolve());
            } catch {
              resolve();
            }
          });
        }
      } else if (session.protocol === "ws-client") {
        if (session.ws) {
          session.ws.removeAllListeners();
          try {
            if (
              session.ws.readyState === WebSocket.OPEN ||
              session.ws.readyState === WebSocket.CONNECTING
            ) {
              session.ws.terminate();
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // Best-effort resource cleanup.
    }

    if (!suppressEmit) {
      emitEvent(session, { type: "close", status: "idle" });
    }
    return true;
  }

  async function closeAllForSender(sender) {
    const targets = [];
    for (const session of sessions.values()) {
      if (!sender || session.sender === sender) {
        targets.push(session);
      }
    }
    await Promise.all(
      targets.map((session) => closeSessionRecord(session, { suppressEmit: Boolean(sender) })),
    );
    return targets.length;
  }

  async function openTcpClient(sessionId, options, sender) {
    const host = typeof options.host === "string" ? options.host.trim() : "";
    const port = Number(options.port);
    if (!host) return { ok: false, error: "Host is required for TCP Client" };
    if (!isValidPort(port, false)) {
      return { ok: false, error: "Port must be an integer between 1 and 65535" };
    }

    const peer = formatPeer(host, port);
    const session = {
      sessionId,
      protocol: "tcp-client",
      sender,
      socket: null,
      peer,
      closed: false,
    };
    sessions.set(sessionId, session);
    emitEvent(session, { type: "status", status: "connecting", peer });

    return new Promise((resolve) => {
      let settled = false;
      const socket = net.createConnection({ host, port });
      session.socket = socket;

      const timeoutMs = Number.isFinite(options.connectTimeoutMs)
        ? Math.max(1000, Number(options.connectTimeoutMs))
        : DEFAULT_CONNECT_TIMEOUT_MS;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const msg = `Connection timed out after ${timeoutMs}ms`;
        void closeSessionRecord(session, { suppressEmit: true });
        emitEvent(session, { type: "error", error: msg });
        emitEvent(session, { type: "close", status: "error" });
        resolve({ ok: false, error: msg });
      }, timeoutMs);

      const finishTimer = () => clearTimeout(timer);

      socket.once("connect", () => {
        finishTimer();
        if (session.closed) {
          socket.destroy();
          if (!settled) {
            settled = true;
            resolve({ ok: false, error: "Session closed before connect completed" });
          }
          return;
        }
        try {
          socket.setNoDelay(true);
        } catch {
          // ignore
        }
        settled = true;
        const localAddress = socket.localAddress || "";
        const localPort = socket.localPort || 0;
        emitEvent(session, {
          type: "status",
          status: "connected",
          peer,
          localAddress,
          localPort,
        });
        resolve({ ok: true, sessionId, peer, localAddress, localPort });
      });

      socket.on("data", (chunk) => {
        if (session.closed) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        emitEvent(session, {
          type: "data",
          base64Data: buf.toString("base64"),
          byteLength: buf.length,
          peer,
        });
      });

      socket.on("error", (err) => {
        const message = err?.message || String(err);
        if (!settled) {
          finishTimer();
          settled = true;
          void closeSessionRecord(session, { suppressEmit: true });
          emitEvent(session, { type: "error", error: message });
          emitEvent(session, { type: "close", status: "error" });
          resolve({ ok: false, error: message });
          return;
        }
        if (!session.closed) {
          emitEvent(session, { type: "error", error: message });
        }
      });

      socket.on("close", (hadError) => {
        finishTimer();
        if (!settled) {
          settled = true;
          void closeSessionRecord(session, { suppressEmit: true });
          resolve({ ok: false, error: "Connection closed before establishing" });
          return;
        }
        if (!session.closed) {
          session.closed = true;
          if (sessions.get(sessionId) === session) sessions.delete(sessionId);
          emitEvent(session, { type: "close", status: "idle", hadError: Boolean(hadError) });
        }
      });
    });
  }

  async function openTcpServer(sessionId, options, sender) {
    const bindHost = typeof options.host === "string" && options.host.trim().length > 0
      ? options.host.trim()
      : "0.0.0.0";
    const port = Number(options.port);
    if (!isValidPort(port, true)) {
      return { ok: false, error: "Listen port must be an integer between 0 and 65535" };
    }

    let clientSeq = 0;
    const clients = new Map();
    const session = {
      sessionId,
      protocol: "tcp-server",
      sender,
      server: null,
      clients,
      closed: false,
    };
    sessions.set(sessionId, session);

    return new Promise((resolve) => {
      let settled = false;
      const server = net.createServer((clientSocket) => {
        if (session.closed) {
          clientSocket.destroy();
          return;
        }
        const clientId = `client-${++clientSeq}`;
        const remoteAddress = clientSocket.remoteAddress || "";
        const remotePort = clientSocket.remotePort || 0;
        const peer = formatPeer(remoteAddress, remotePort);
        const connectedAt = Date.now();
        try {
          clientSocket.setNoDelay(true);
        } catch {
          // ignore
        }

        clients.set(clientId, {
          clientId,
          socket: clientSocket,
          peer,
          remoteAddress,
          remotePort,
          connectedAt,
        });

        emitEvent(session, {
          type: "client-connected",
          clientId,
          peer,
          remoteAddress,
          remotePort,
          connectedAt,
        });

        clientSocket.on("data", (chunk) => {
          if (session.closed) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          emitEvent(session, {
            type: "data",
            clientId,
            peer,
            base64Data: buf.toString("base64"),
            byteLength: buf.length,
          });
        });

        clientSocket.on("error", (err) => {
          if (session.closed) return;
          emitEvent(session, {
            type: "error",
            clientId,
            peer,
            error: err?.message || String(err),
          });
        });

        clientSocket.on("close", () => {
          clients.delete(clientId);
          if (!session.closed) {
            emitEvent(session, {
              type: "client-disconnected",
              clientId,
              peer,
            });
          }
        });
      });
      session.server = server;

      server.once("listening", () => {
        if (session.closed) {
          server.close();
          if (!settled) {
            settled = true;
            resolve({ ok: false, error: "Server closed before listening" });
          }
          return;
        }
        settled = true;
        const addr = server.address();
        const localAddress = typeof addr === "object" && addr ? addr.address : bindHost;
        const localPort = typeof addr === "object" && addr ? addr.port : port;
        emitEvent(session, {
          type: "status",
          status: "listening",
          localAddress,
          localPort,
        });
        resolve({ ok: true, sessionId, localAddress, localPort });
      });

      server.on("error", (err) => {
        const message = err?.message || String(err);
        if (!settled) {
          settled = true;
          void closeSessionRecord(session, { suppressEmit: true });
          emitEvent(session, { type: "error", error: message });
          emitEvent(session, { type: "close", status: "error" });
          resolve({ ok: false, error: message });
          return;
        }
        if (!session.closed) {
          emitEvent(session, { type: "error", error: message });
        }
      });

      server.on("close", () => {
        if (!session.closed) {
          session.closed = true;
          if (sessions.get(sessionId) === session) sessions.delete(sessionId);
          emitEvent(session, { type: "close", status: "idle" });
        }
      });

      server.listen({ host: bindHost, port });
    });
  }

  async function openUdp(sessionId, options, sender) {
    const localPort = options.localPort === undefined || options.localPort === null || options.localPort === ""
      ? 0
      : Number(options.localPort);
    if (!isValidPort(localPort, true)) {
      return { ok: false, error: "Local port must be an integer between 0 and 65535" };
    }

    const targetHost = typeof options.host === "string" ? options.host.trim() : "";
    const hasTargetPort = options.port !== undefined && options.port !== null && options.port !== "";
    const targetPort = hasTargetPort ? Number(options.port) : 0;
    if (hasTargetPort && !isValidPort(targetPort, false)) {
      return { ok: false, error: "Target port must be an integer between 1 and 65535" };
    }

    const session = {
      sessionId,
      protocol: "udp",
      sender,
      socket: null,
      targetHost,
      targetPort,
      closed: false,
    };
    sessions.set(sessionId, session);

    return new Promise((resolve) => {
      let settled = false;
      const socket = dgram.createSocket("udp4");
      session.socket = socket;

      socket.on("message", (msg, rinfo) => {
        if (session.closed) return;
        const peer = formatPeer(rinfo.address, rinfo.port);
        emitEvent(session, {
          type: "data",
          base64Data: msg.toString("base64"),
          byteLength: msg.length,
          peer,
        });
      });

      socket.once("listening", () => {
        if (session.closed) {
          try { socket.close(); } catch { /* ignore */ }
          if (!settled) {
            settled = true;
            resolve({ ok: false, error: "UDP socket closed before listening" });
          }
          return;
        }
        settled = true;
        const addr = socket.address();
        emitEvent(session, {
          type: "status",
          status: "listening",
          localAddress: addr.address,
          localPort: addr.port,
        });
        resolve({
          ok: true,
          sessionId,
          localAddress: addr.address,
          localPort: addr.port,
        });
      });

      socket.on("error", (err) => {
        const message = err?.message || String(err);
        if (!settled) {
          settled = true;
          void closeSessionRecord(session, { suppressEmit: true });
          emitEvent(session, { type: "error", error: message });
          emitEvent(session, { type: "close", status: "error" });
          resolve({ ok: false, error: message });
          return;
        }
        if (!session.closed) {
          emitEvent(session, { type: "error", error: message });
        }
      });

      socket.on("close", () => {
        if (!session.closed) {
          session.closed = true;
          if (sessions.get(sessionId) === session) sessions.delete(sessionId);
          emitEvent(session, { type: "close", status: "idle" });
        }
      });

      try {
        socket.bind(localPort);
      } catch (err) {
        settled = true;
        const message = err?.message || String(err);
        void closeSessionRecord(session, { suppressEmit: true });
        resolve({ ok: false, error: message });
      }
    });
  }

  async function openWsClient(sessionId, options, sender) {
    const rawUrl = typeof options.url === "string" ? options.url.trim() : "";
    if (!rawUrl) return { ok: false, error: "WebSocket URL is required" };
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, error: "Invalid WebSocket URL" };
    }
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return { ok: false, error: "WebSocket URL must start with ws:// or wss://" };
    }

    const session = {
      sessionId,
      protocol: "ws-client",
      sender,
      ws: null,
      peer: rawUrl,
      closed: false,
    };
    sessions.set(sessionId, session);
    emitEvent(session, { type: "status", status: "connecting", peer: rawUrl });

    return new Promise((resolve) => {
      let settled = false;
      const timeoutMs = Number.isFinite(options.connectTimeoutMs)
        ? Math.max(1000, Number(options.connectTimeoutMs))
        : DEFAULT_CONNECT_TIMEOUT_MS;
      const ws = new WebSocket(rawUrl, { handshakeTimeout: timeoutMs });
      session.ws = ws;

      ws.once("open", () => {
        if (session.closed) {
          try { ws.terminate(); } catch { /* ignore */ }
          if (!settled) {
            settled = true;
            resolve({ ok: false, error: "Session closed before WebSocket opened" });
          }
          return;
        }
        settled = true;
        emitEvent(session, {
          type: "status",
          status: "connected",
          peer: rawUrl,
        });
        resolve({ ok: true, sessionId, peer: rawUrl });
      });

      ws.on("message", (data, isBinary) => {
        if (session.closed) return;
        const buf = toBuffer(data);
        emitEvent(session, {
          type: "data",
          base64Data: buf.toString("base64"),
          byteLength: buf.length,
          isBinary: Boolean(isBinary),
          peer: rawUrl,
        });
      });

      ws.on("error", (err) => {
        const message = err?.message || String(err);
        if (!settled) {
          settled = true;
          void closeSessionRecord(session, { suppressEmit: true });
          emitEvent(session, { type: "error", error: message });
          emitEvent(session, { type: "close", status: "error" });
          resolve({ ok: false, error: message });
          return;
        }
        if (!session.closed) {
          emitEvent(session, { type: "error", error: message });
        }
      });

      ws.on("close", (code, reasonBuf) => {
        const reason = reasonBuf ? reasonBuf.toString("utf8") : "";
        if (!settled) {
          settled = true;
          void closeSessionRecord(session, { suppressEmit: true });
          resolve({ ok: false, error: reason || `WebSocket closed (code ${code})` });
          return;
        }
        if (!session.closed) {
          session.closed = true;
          if (sessions.get(sessionId) === session) sessions.delete(sessionId);
          emitEvent(session, {
            type: "close",
            status: "idle",
            code,
            reason,
          });
        }
      });
    });
  }

  async function open(options = {}, sender = null) {
    if (!options || typeof options !== "object") {
      return { ok: false, error: "Invalid socket options" };
    }
    const protocol = options.protocol;
    const sessionId =
      typeof options.sessionId === "string" && options.sessionId.trim().length > 0
        ? options.sessionId.trim()
        : crypto.randomUUID();

    if (sessions.has(sessionId)) {
      await closeSessionRecord(sessions.get(sessionId), { suppressEmit: true });
    }
    observeSender(sender);

    if (protocol === "tcp-client") return openTcpClient(sessionId, options, sender);
    if (protocol === "tcp-server") return openTcpServer(sessionId, options, sender);
    if (protocol === "udp") return openUdp(sessionId, options, sender);
    if (protocol === "ws-client") return openWsClient(sessionId, options, sender);
    return { ok: false, error: `Unsupported protocol: ${String(protocol)}` };
  }

  async function send(options = {}) {
    const sessionId = typeof options.sessionId === "string" ? options.sessionId : "";
    const session = sessions.get(sessionId);
    if (!session || session.closed) {
      return { ok: false, error: "Socket session is not active" };
    }

    let buf;
    try {
      buf = decodeBase64Payload(options.base64Data ?? "");
    } catch (err) {
      return { ok: false, error: err?.message || "Invalid payload" };
    }

    if (session.protocol === "tcp-client") {
      if (!session.socket || session.socket.destroyed) {
        return { ok: false, error: "TCP connection is closed" };
      }
      return new Promise((resolve) => {
        session.socket.write(buf, (err) => {
          if (err) resolve({ ok: false, error: err.message || String(err) });
          else resolve({ ok: true, byteLength: buf.length, peer: session.peer });
        });
      });
    }

    if (session.protocol === "tcp-server") {
      const targetId = typeof options.clientId === "string" ? options.clientId.trim() : "";
      if (targetId && targetId !== "all") {
        const client = session.clients.get(targetId);
        if (!client || client.socket.destroyed) {
          return { ok: false, error: `Client ${targetId} is not connected` };
        }
        return new Promise((resolve) => {
          client.socket.write(buf, (err) => {
            if (err) resolve({ ok: false, error: err.message || String(err) });
            else {
              resolve({
                ok: true,
                byteLength: buf.length,
                recipients: 1,
                peer: client.peer,
              });
            }
          });
        });
      }

      const activeClients = Array.from(session.clients.values()).filter(
        (c) => c.socket && !c.socket.destroyed,
      );
      if (activeClients.length === 0) {
        return { ok: false, error: "No connected TCP clients" };
      }

      const results = await Promise.all(
        activeClients.map(
          (client) =>
            new Promise((resolve) => {
              client.socket.write(buf, (err) => resolve(!err));
            }),
        ),
      );
      const delivered = results.filter(Boolean).length;
      if (delivered === 0) {
        return { ok: false, error: "Failed to write to connected clients" };
      }
      return {
        ok: true,
        byteLength: buf.length,
        recipients: delivered,
        peer: `all (${delivered})`,
      };
    }

    if (session.protocol === "udp") {
      const targetHost =
        typeof options.targetHost === "string" && options.targetHost.trim().length > 0
          ? options.targetHost.trim()
          : session.targetHost;
      const rawTargetPort =
        options.targetPort !== undefined && options.targetPort !== null && options.targetPort !== ""
          ? Number(options.targetPort)
          : session.targetPort;
      if (!targetHost) {
        return { ok: false, error: "Target host is required for UDP send" };
      }
      if (!isValidPort(rawTargetPort, false)) {
        return { ok: false, error: "Target port must be an integer between 1 and 65535" };
      }
      return new Promise((resolve) => {
        session.socket.send(buf, rawTargetPort, targetHost, (err) => {
          if (err) resolve({ ok: false, error: err.message || String(err) });
          else {
            resolve({
              ok: true,
              byteLength: buf.length,
              peer: formatPeer(targetHost, rawTargetPort),
            });
          }
        });
      });
    }

    if (session.protocol === "ws-client") {
      if (!session.ws || session.ws.readyState !== WebSocket.OPEN) {
        return { ok: false, error: "WebSocket is not open" };
      }
      const isBinary = Boolean(options.isBinary);
      const frameData = isBinary ? buf : buf.toString("utf8");
      return new Promise((resolve) => {
        session.ws.send(frameData, { binary: isBinary }, (err) => {
          if (err) resolve({ ok: false, error: err.message || String(err) });
          else resolve({ ok: true, byteLength: buf.length, peer: session.peer });
        });
      });
    }

    return { ok: false, error: "Unsupported session protocol" };
  }

  async function close(options = {}) {
    const sessionId = typeof options === "string" ? options : options?.sessionId;
    if (!sessionId) return { ok: false, error: "sessionId is required" };
    const session = sessions.get(sessionId);
    if (!session) return { ok: true, alreadyClosed: true };
    await closeSessionRecord(session);
    return { ok: true };
  }

  async function closeAll(sender = null) {
    const closedCount = await closeAllForSender(sender);
    return { ok: true, closedCount };
  }

  function cleanup() {
    void closeAllForSender(null);
  }

  function registerHandlers(ipcMain) {
    if (!ipcMain || typeof ipcMain.handle !== "function") return;
    ipcMain.handle("netcatty:socket:open", (event, options) => open(options, event?.sender));
    ipcMain.handle("netcatty:socket:send", (_event, options) => send(options));
    ipcMain.handle("netcatty:socket:close", (_event, options) => close(options));
    ipcMain.handle("netcatty:socket:close-all", (event) => closeAll(event?.sender || null));
  }

  return {
    open,
    send,
    close,
    closeAll,
    cleanup,
    registerHandlers,
    getActiveSessionCount: () => sessions.size,
  };
}

const defaultBridge = createSocketDebuggerBridge();

module.exports = {
  SOCKET_EVENT_CHANNEL,
  createSocketDebuggerBridge,
  open: defaultBridge.open,
  send: defaultBridge.send,
  close: defaultBridge.close,
  closeAll: defaultBridge.closeAll,
  cleanup: defaultBridge.cleanup,
  registerHandlers: defaultBridge.registerHandlers,
  getActiveSessionCount: defaultBridge.getActiveSessionCount,
};
