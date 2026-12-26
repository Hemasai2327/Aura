import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import net from "node:net";
import tls from "node:tls";
import { test } from "node:test";
import { ServiceUnavailableException } from "@nestjs/common";
import { SanitizedExceptionFilter } from "../dist/common/schema-validation.pipe.js";
import {
  encodeRespCommand,
  parseRespValue,
  RateLimitExceededException,
  RedisRateLimitStore,
} from "../dist/auth/rate-limit.service.js";

test("encodeRespCommand formats RESP2 array commands with UTF-8 byte length", () => {
  assert.equal(encodeRespCommand(["PING"]), "*1\r\n$4\r\nPING\r\n");
  assert.equal(
    encodeRespCommand(["AUTH", "user", "päss"]),
    "*3\r\n$4\r\nAUTH\r\n$4\r\nuser\r\n$5\r\npäss\r\n"
  );
});

test("parseRespValue decodes simple strings, integers, bulk strings, nulls, arrays, chunked frames, and errors", () => {
  assert.deepEqual(parseRespValue(Buffer.from("+OK\r\n")), { value: "OK", nextOffset: 5 });
  assert.deepEqual(parseRespValue(Buffer.from(":42\r\n")), { value: 42, nextOffset: 5 });
  assert.deepEqual(parseRespValue(Buffer.from("$-1\r\n")), { value: null, nextOffset: 5 });
  assert.deepEqual(parseRespValue(Buffer.from("$5\r\nhello\r\n")), {
    value: "hello",
    nextOffset: 11,
  });
  assert.deepEqual(parseRespValue(Buffer.from("*2\r\n:3\r\n:59000\r\n")), {
    value: [3, 59000],
    nextOffset: 16,
  });
  assert.deepEqual(parseRespValue(Buffer.from("*-1\r\n")), { value: null, nextOffset: 5 });

  // Incomplete / chunked frames return null
  assert.equal(parseRespValue(Buffer.from("*2\r\n:3\r\n")), null);
  assert.equal(parseRespValue(Buffer.from("$5\r\nhel")), null);
  assert.equal(parseRespValue(Buffer.from("+O")), null);

  // Error replies throw
  assert.throws(
    () => parseRespValue(Buffer.from("-ERR wrong number of arguments\r\n")),
    /Redis error: ERR wrong number of arguments/
  );
  assert.throws(() => parseRespValue(Buffer.from("?bad\r\n")), /Unsupported RESP prefix/);
});

test("RedisRateLimitStore handles chunked RESP frames over plain TCP and waits for secureConnect on TLS", async () => {
  const createFakeSocket = () => {
    const sock = new EventEmitter();
    sock.written = [];
    sock.destroyed = false;
    sock.setTimeout = () => {};
    sock.write = (data) => {
      sock.written.push(data);
    };
    sock.destroy = () => {
      sock.destroyed = true;
    };
    return sock;
  };

  // Plain TCP: emits "connect", receives chunked array reply
  const origNetConnect = net.createConnection;
  let tcpSock;
  net.createConnection = () => {
    tcpSock = createFakeSocket();
    queueMicrotask(() => {
      tcpSock.emit("connect");
      queueMicrotask(() => {
        tcpSock.emit("data", Buffer.from("*2\r\n:2\r\n"));
        tcpSock.emit("data", Buffer.from(":45000\r\n"));
      });
    });
    return tcpSock;
  };

  try {
    const store = new RedisRateLimitStore("redis://localhost:6379");
    const counter = await store.increment("aura:rl:test", 60_000);
    assert.deepEqual(counter, { count: 2, ttlMs: 45_000 });
    assert.equal(tcpSock.written.length, 1);
    assert.equal(tcpSock.destroyed, true);
  } finally {
    net.createConnection = origNetConnect;
  }

  // TLS (rediss://): must wait for "secureConnect", NOT plain "connect"
  const origTlsConnect = tls.connect;
  let tlsSock;
  let wroteOnPlainConnect = false;
  tls.connect = () => {
    tlsSock = createFakeSocket();
    queueMicrotask(() => {
      tlsSock.emit("connect");
      wroteOnPlainConnect = tlsSock.written.length > 0;
      queueMicrotask(() => {
        tlsSock.emit("secureConnect");
        queueMicrotask(() => {
          tlsSock.emit("data", Buffer.from("*2\r\n:1\r\n:60000\r\n"));
        });
      });
    });
    return tlsSock;
  };

  try {
    const tlsStore = new RedisRateLimitStore("rediss://cache.aura.example:6380");
    const counter = await tlsStore.increment("aura:rl:tls", 60_000);
    assert.equal(wroteOnPlainConnect, false, "Must not write commands before secureConnect");
    assert.deepEqual(counter, { count: 1, ttlMs: 60_000 });
    assert.equal(tlsSock.written.length, 1);
    assert.equal(tlsSock.destroyed, true);
  } finally {
    tls.connect = origTlsConnect;
  }
});

test("RedisRateLimitStore rejects on Redis error reply", async () => {
  const origNetConnect = net.createConnection;
  net.createConnection = () => {
    const sock = new EventEmitter();
    sock.setTimeout = () => {};
    sock.write = () => {};
    sock.destroy = () => {};
    queueMicrotask(() => {
      sock.emit("connect");
      queueMicrotask(() => {
        sock.emit("data", Buffer.from("-NOAUTH Authentication required.\r\n"));
      });
    });
    return sock;
  };

  try {
    const store = new RedisRateLimitStore("redis://localhost:6379");
    await assert.rejects(() => store.increment("aura:rl:err", 60_000), /NOAUTH/);
  } finally {
    net.createConnection = origNetConnect;
  }
});

test("SanitizedExceptionFilter serializes RateLimitExceededException (429) and ServiceUnavailableException (503)", () => {
  const filter = new SanitizedExceptionFilter();
  const makeHost = () => {
    const captured = { status: 0, body: null };
    const host = {
      getType: () => "http",
      switchToHttp: () => ({
        getResponse: () => ({
          status: (code) => {
            captured.status = code;
            return {
              json: (payload) => {
                captured.body = payload;
              },
            };
          },
        }),
      }),
    };
    return { host, captured };
  };

  const res429 = makeHost();
  filter.catch(new RateLimitExceededException(17), res429.host);
  assert.equal(res429.captured.status, 429);
  assert.equal(res429.captured.body.statusCode, 429);
  assert.equal(res429.captured.body.error, "rate_limited");
  assert.equal(res429.captured.body.retryAfterSeconds, 17);

  const res503 = makeHost();
  filter.catch(new ServiceUnavailableException("Rate limit service unavailable."), res503.host);
  assert.equal(res503.captured.status, 503);
  assert.equal(res503.captured.body.statusCode, 503);
  assert.equal(res503.captured.body.message, "Rate limit service unavailable.");
});
