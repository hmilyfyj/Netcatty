"use strict";

const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const net = require("node:net");
const test = require("node:test");

const {
  buildMagicPacket,
  cancelAllWaits,
  cancelWait,
  normalizeMacAddress,
  registerHandlers,
  sendMagicPacket,
  waitForPort,
  WOL_MAGIC_PACKET_LENGTH,
} = require("./wolBridge.cjs");

function bindUdpReceiver() {
  return new Promise((resolve, reject) => {
    const server = dgram.createSocket("udp4");
    const packets = [];
    server.on("message", (msg) => {
      packets.push(Buffer.from(msg));
    });
    server.once("error", reject);
    server.bind(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port, packets });
    });
  });
}

function reserveUnusedTcpPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function startTcpServer(port = 0) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((socket) => {
      socket.end();
    });
    srv.once("error", reject);
    srv.listen(port, "127.0.0.1", () => {
      resolve({ server: srv, port: srv.address().port });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

test("normalizeMacAddress and buildMagicPacket construct a 102-byte payload", () => {
  assert.equal(normalizeMacAddress("aa-bb-cc-dd-ee-ff"), "AA:BB:CC:DD:EE:FF");
  const packet = buildMagicPacket("aa-bb-cc-dd-ee-ff");
  assert.equal(packet.length, WOL_MAGIC_PACKET_LENGTH);
  assert.deepEqual([...packet.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  assert.deepEqual([...packet.subarray(6, 12)], [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  assert.deepEqual([...packet.subarray(96, 102)], [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
});

test("sendMagicPacket delivers 102-byte Magic Packets to a real loopback UDP receiver", async () => {
  const receiver = await bindUdpReceiver();
  try {
    const expected = buildMagicPacket("12:34:56:78:9a:bc");
    const result = await sendMagicPacket({
      mac: "12-34-56-78-9a-bc",
      broadcastAddress: "127.0.0.1",
      port: receiver.port,
      repeatCount: 3,
      intervalMs: 25,
    });

    assert.equal(result.ok, true);
    assert.equal(result.mac, "12:34:56:78:9A:BC");
    assert.equal(result.port, receiver.port);
    assert.equal(result.packetsSent, 3);

    // Give loopback kernel buffers a brief moment to deliver all datagrams.
    const deadline = Date.now() + 1_000;
    while (receiver.packets.length < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }

    assert.equal(receiver.packets.length, 3);
    for (const pkt of receiver.packets) {
      assert.equal(pkt.length, WOL_MAGIC_PACKET_LENGTH);
      assert.equal(pkt.equals(expected), true);
    }
  } finally {
    receiver.server.close();
  }
});

test("sendMagicPacket rejects invalid MAC, port, and broadcast address", async () => {
  const badMac = await sendMagicPacket({ mac: "not-a-mac" });
  assert.equal(badMac.ok, false);
  assert.match(badMac.error, /MAC/i);

  const badPort = await sendMagicPacket({ mac: "aa:bb:cc:dd:ee:ff", port: 0 });
  assert.equal(badPort.ok, false);
  assert.match(badPort.error, /port/i);

  const badBroadcast = await sendMagicPacket({
    mac: "aa:bb:cc:dd:ee:ff",
    broadcastAddress: "192.168.1.255 extra",
  });
  assert.equal(badBroadcast.ok, false);
  assert.match(badBroadcast.error, /broadcast/i);
});

test("waitForPort resolves reachable once a loopback TCP server starts listening", async () => {
  const port = await reserveUnusedTcpPort();
  let tcpServer = null;

  const startTimer = setTimeout(async () => {
    try {
      const started = await startTcpServer(port);
      tcpServer = started.server;
    } catch {
      // Ignore if test ended early.
    }
  }, 120);

  try {
    const result = await waitForPort({
      host: "127.0.0.1",
      port,
      timeoutMs: 3_000,
      intervalMs: 40,
      requestId: "test-wait-delayed-server",
    });

    assert.equal(result.reachable, true);
    assert.equal(result.cancelled, undefined);
    assert.equal(result.elapsedMs >= 50, true);
  } finally {
    clearTimeout(startTimer);
    if (tcpServer) await closeServer(tcpServer);
  }
});

test("waitForPort returns reachable: false after timeout when port never opens", async () => {
  const port = await reserveUnusedTcpPort();
  const result = await waitForPort({
    host: "127.0.0.1",
    port,
    timeoutMs: 220,
    intervalMs: 40,
    requestId: "test-wait-timeout",
  });

  assert.equal(result.reachable, false);
  assert.equal(result.cancelled, undefined);
  assert.equal(result.elapsedMs >= 150, true);
});

test("cancelWait aborts an in-flight waitForPort promptly", async () => {
  const port = await reserveUnusedTcpPort();
  const requestId = "test-wait-cancel";
  const waitPromise = waitForPort({
    host: "127.0.0.1",
    port,
    timeoutMs: 10_000,
    intervalMs: 50,
    requestId,
  });

  await new Promise((r) => setTimeout(r, 80));
  const cancelResult = cancelWait(requestId);
  assert.deepEqual(cancelResult, { ok: true, cancelled: true });

  const result = await waitPromise;
  assert.equal(result.reachable, false);
  assert.equal(result.cancelled, true);
  assert.equal(result.elapsedMs < 3_000, true);

  assert.deepEqual(cancelWait(requestId), { ok: true, cancelled: false });
});

test("registerHandlers wires all three IPC channels", async () => {
  const handlers = new Map();
  registerHandlers({
    handle(channel, fn) {
      handlers.set(channel, fn);
    },
  });

  assert.equal(handlers.has("netcatty:wol:send"), true);
  assert.equal(handlers.has("netcatty:wol:wait-port"), true);
  assert.equal(handlers.has("netcatty:wol:cancel-wait"), true);

  const started = await startTcpServer(0);
  try {
    const res = await handlers.get("netcatty:wol:wait-port")(null, {
      host: "127.0.0.1",
      port: started.port,
      timeoutMs: 2_000,
      intervalMs: 30,
    });
    assert.equal(res.reachable, true);
  } finally {
    cancelAllWaits();
    await closeServer(started.server);
  }
});
