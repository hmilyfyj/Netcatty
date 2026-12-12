"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { WebSocketServer } = require("ws");

const {
  SOCKET_EVENT_CHANNEL,
  createSocketDebuggerBridge,
} = require("./socketDebuggerBridge.cjs");

function createFakeSender() {
  const emitter = new EventEmitter();
  const events = [];
  let destroyed = false;

  const sender = {
    send(channel, payload) {
      if (destroyed) return;
      if (channel === SOCKET_EVENT_CHANNEL) {
        events.push(payload);
        emitter.emit("event", payload);
      }
    },
    isDestroyed() {
      return destroyed;
    },
    once(name, listener) {
      emitter.once(name, listener);
    },
    destroy() {
      destroyed = true;
      emitter.emit("destroyed");
    },
    events,
    waitForEvent(predicate, timeoutMs = 3000) {
      const existing = events.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          emitter.removeListener("event", onEvent);
          reject(new Error("Timed out waiting for socket bridge event"));
        }, timeoutMs);
        const onEvent = (payload) => {
          if (predicate(payload)) {
            clearTimeout(timer);
            emitter.removeListener("event", onEvent);
            resolve(payload);
          }
        };
        emitter.on("event", onEvent);
      });
    },
  };
  return sender;
}

test("TCP Server <-> TCP Client loopback supports unicast, broadcast, and clean disconnect", async (t) => {
  const bridge = createSocketDebuggerBridge();
  const serverSender = createFakeSender();
  const clientSenderA = createFakeSender();
  const clientSenderB = createFakeSender();
  t.after(() => bridge.closeAll());

  // 1. Start TCP server on ephemeral loopback port.
  const serverRes = await bridge.open(
    { sessionId: "tcp-srv", protocol: "tcp-server", host: "127.0.0.1", port: 0 },
    serverSender,
  );
  assert.equal(serverRes.ok, true);
  assert.ok(serverRes.localPort > 0);

  // 2. Connect two TCP clients.
  const clientARes = await bridge.open(
    { sessionId: "tcp-cli-a", protocol: "tcp-client", host: "127.0.0.1", port: serverRes.localPort },
    clientSenderA,
  );
  assert.equal(clientARes.ok, true);

  const connA = await serverSender.waitForEvent(
    (e) => e.sessionId === "tcp-srv" && e.type === "client-connected",
  );
  assert.ok(connA.clientId);

  const clientBRes = await bridge.open(
    { sessionId: "tcp-cli-b", protocol: "tcp-client", host: "127.0.0.1", port: serverRes.localPort },
    clientSenderB,
  );
  assert.equal(clientBRes.ok, true);

  const connB = await serverSender.waitForEvent(
    (e) => e.sessionId === "tcp-srv" && e.type === "client-connected" && e.clientId !== connA.clientId,
  );
  assert.ok(connB.clientId);

  // 3. Client A sends data -> Server receives it tagged with clientId.
  const helloB64 = Buffer.from("hello from A", "utf8").toString("base64");
  const sendFromA = await bridge.send({ sessionId: "tcp-cli-a", base64Data: helloB64 });
  assert.equal(sendFromA.ok, true);
  assert.equal(sendFromA.byteLength, 12);

  const srvRx = await serverSender.waitForEvent(
    (e) => e.sessionId === "tcp-srv" && e.type === "data" && e.clientId === connA.clientId,
  );
  assert.equal(Buffer.from(srvRx.base64Data, "base64").toString("utf8"), "hello from A");

  // 4. Server sends unicast to Client B only.
  const unicastB64 = Buffer.from("only-for-B", "utf8").toString("base64");
  const sendUnicast = await bridge.send({
    sessionId: "tcp-srv",
    clientId: connB.clientId,
    base64Data: unicastB64,
  });
  assert.equal(sendUnicast.ok, true);
  assert.equal(sendUnicast.recipients, 1);

  const cliBRx = await clientSenderB.waitForEvent((e) => e.type === "data");
  assert.equal(Buffer.from(cliBRx.base64Data, "base64").toString("utf8"), "only-for-B");
  assert.equal(clientSenderA.events.filter((e) => e.type === "data").length, 0);

  // 5. Server broadcasts to all clients.
  const broadcastB64 = Buffer.from("broadcast-msg", "utf8").toString("base64");
  const sendAll = await bridge.send({
    sessionId: "tcp-srv",
    clientId: "all",
    base64Data: broadcastB64,
  });
  assert.equal(sendAll.ok, true);
  assert.equal(sendAll.recipients, 2);

  const cliARx = await clientSenderA.waitForEvent((e) => e.type === "data");
  assert.equal(Buffer.from(cliARx.base64Data, "base64").toString("utf8"), "broadcast-msg");

  const cliBBroadcast = await clientSenderB.waitForEvent(
    (e) => e.type === "data" && Buffer.from(e.base64Data, "base64").toString("utf8") === "broadcast-msg",
  );
  assert.ok(cliBBroadcast);

  // 6. Close client A -> server sees client-disconnected.
  await bridge.close({ sessionId: "tcp-cli-a" });
  const discA = await serverSender.waitForEvent(
    (e) => e.type === "client-disconnected" && e.clientId === connA.clientId,
  );
  assert.equal(discA.clientId, connA.clientId);

  await bridge.closeAll();
  assert.equal(bridge.getActiveSessionCount(), 0);
});

test("UDP loopback supports default target and per-send target override", async (t) => {
  const bridge = createSocketDebuggerBridge();
  const sender1 = createFakeSender();
  const sender2 = createFakeSender();
  t.after(() => bridge.closeAll());

  const sock1 = await bridge.open(
    { sessionId: "udp-1", protocol: "udp", localPort: 0 },
    sender1,
  );
  assert.equal(sock1.ok, true);
  assert.ok(sock1.localPort > 0);

  const sock2 = await bridge.open(
    {
      sessionId: "udp-2",
      protocol: "udp",
      host: "127.0.0.1",
      port: sock1.localPort,
      localPort: 0,
    },
    sender2,
  );
  assert.equal(sock2.ok, true);
  assert.ok(sock2.localPort > 0);

  // Send from udp-2 using default target -> udp-1 receives with sender peer.
  const pingB64 = Buffer.from("udp-ping", "utf8").toString("base64");
  const send1 = await bridge.send({ sessionId: "udp-2", base64Data: pingB64 });
  assert.equal(send1.ok, true);

  const rx1 = await sender1.waitForEvent((e) => e.type === "data");
  assert.equal(Buffer.from(rx1.base64Data, "base64").toString("utf8"), "udp-ping");
  assert.match(rx1.peer, new RegExp(`:${sock2.localPort}$`));

  // Reply from udp-1 using per-send target override -> udp-2 receives it.
  const pongB64 = Buffer.from("udp-pong", "utf8").toString("base64");
  const send2 = await bridge.send({
    sessionId: "udp-1",
    base64Data: pongB64,
    targetHost: "127.0.0.1",
    targetPort: sock2.localPort,
  });
  assert.equal(send2.ok, true);

  const rx2 = await sender2.waitForEvent((e) => e.type === "data");
  assert.equal(Buffer.from(rx2.base64Data, "base64").toString("utf8"), "udp-pong");
  assert.match(rx2.peer, new RegExp(`:${sock1.localPort}$`));
});

test("WebSocket Client connects to local ws.WebSocketServer and exchanges text & binary frames", async (t) => {
  const bridge = createSocketDebuggerBridge();
  const sender = createFakeSender();

  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => wss.once("listening", resolve));
  const { port } = wss.address();

  wss.on("connection", (ws) => {
    ws.on("message", (data, isBinary) => {
      // Echo back preserving binary flag
      ws.send(data, { binary: isBinary });
    });
  });

  t.after(async () => {
    await bridge.closeAll();
    await new Promise((resolve) => wss.close(resolve));
  });

  const openRes = await bridge.open(
    { sessionId: "ws-1", protocol: "ws-client", url: `ws://127.0.0.1:${port}` },
    sender,
  );
  assert.equal(openRes.ok, true);

  // Text frame
  const textRes = await bridge.send({
    sessionId: "ws-1",
    base64Data: Buffer.from("hello ws", "utf8").toString("base64"),
    isBinary: false,
  });
  assert.equal(textRes.ok, true);

  const textRx = await sender.waitForEvent((e) => e.type === "data" && e.isBinary === false);
  assert.equal(Buffer.from(textRx.base64Data, "base64").toString("utf8"), "hello ws");

  // Binary frame
  const binBuf = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
  const binRes = await bridge.send({
    sessionId: "ws-1",
    base64Data: binBuf.toString("base64"),
    isBinary: true,
  });
  assert.equal(binRes.ok, true);

  const binRx = await sender.waitForEvent((e) => e.type === "data" && e.isBinary === true);
  assert.deepEqual(Buffer.from(binRx.base64Data, "base64"), binBuf);
});

test("window close (sender destroyed) and registerHandlers clean up all sessions", async (t) => {
  const bridge = createSocketDebuggerBridge();
  const handlers = new Map();
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn);
    },
  };
  bridge.registerHandlers(fakeIpcMain);
  t.after(() => bridge.closeAll());

  assert.ok(handlers.has("netcatty:socket:open"));
  assert.ok(handlers.has("netcatty:socket:send"));
  assert.ok(handlers.has("netcatty:socket:close"));
  assert.ok(handlers.has("netcatty:socket:close-all"));

  const senderA = createFakeSender();
  const senderB = createFakeSender();

  const openA = await handlers.get("netcatty:socket:open")(
    { sender: senderA },
    { sessionId: "owner-a", protocol: "tcp-server", host: "127.0.0.1", port: 0 },
  );
  const openB = await handlers.get("netcatty:socket:open")(
    { sender: senderB },
    { sessionId: "owner-b", protocol: "udp", localPort: 0 },
  );
  assert.equal(openA.ok, true);
  assert.equal(openB.ok, true);
  assert.equal(bridge.getActiveSessionCount(), 2);

  // Destroying senderA closes only senderA's session.
  senderA.destroy();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(bridge.getActiveSessionCount(), 1);

  // close-all IPC from senderB closes senderB's session.
  const closeAllRes = await handlers.get("netcatty:socket:close-all")({ sender: senderB });
  assert.equal(closeAllRes.ok, true);
  assert.equal(closeAllRes.closedCount, 1);
  assert.equal(bridge.getActiveSessionCount(), 0);
});
