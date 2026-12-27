import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import net from "node:net";
import tls from "node:tls";

export const RATE_LIMIT_STORE = Symbol("AURA_RATE_LIMIT_STORE");

export interface RateLimitCounter {
  count: number;
  ttlMs: number;
}

export interface RateLimitStore {
  increment(key: string, windowMs: number): Promise<RateLimitCounter>;
}

export interface RateLimitPolicy {
  limit: number;
  windowMs: number;
  failClosed: boolean;
}

export const DEFAULT_RATE_LIMIT_POLICIES: Record<string, RateLimitPolicy> = {
  "auth.session": { limit: 10, windowMs: 60_000, failClosed: true },
  "auth.refresh": { limit: 20, windowMs: 60_000, failClosed: true },
  "auth.logout": { limit: 20, windowMs: 60_000, failClosed: true },
  "invites.create": { limit: 10, windowMs: 60_000, failClosed: true },
  "invites.redeem": { limit: 10, windowMs: 60_000, failClosed: true },
  "conversations.list": { limit: 60, windowMs: 60_000, failClosed: false },
  "conversations.get": { limit: 120, windowMs: 60_000, failClosed: false },
  "conversations.peer_keys": { limit: 60, windowMs: 60_000, failClosed: true },
  "messages.send": { limit: 60, windowMs: 60_000, failClosed: true },
  "messages.edit": { limit: 30, windowMs: 60_000, failClosed: true },
  "messages.delete": { limit: 30, windowMs: 60_000, failClosed: true },
  "messages.sync": { limit: 120, windowMs: 60_000, failClosed: false },
  "messages.receipt": { limit: 120, windowMs: 60_000, failClosed: false },
  "messages.clarify": { limit: 1, windowMs: 30_000, failClosed: true },
  typing: { limit: 30, windowMs: 10_000, failClosed: false },
  "reports.create": { limit: 10, windowMs: 300_000, failClosed: true },
  "account.delete": { limit: 5, windowMs: 300_000, failClosed: true },
  "account.deletion_request": { limit: 5, windowMs: 300_000, failClosed: true },
  "devices.revoke": { limit: 10, windowMs: 60_000, failClosed: true },
  "moods.update": { limit: 20, windowMs: 60_000, failClosed: false },
  "moods.read": { limit: 60, windowMs: 60_000, failClosed: false },
  "push.token": { limit: 20, windowMs: 60_000, failClosed: true },
};

export class RateLimitExceededException extends HttpException {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: "rate_limited",
        message: "Too many requests. Please try again later.",
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS
    );
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * In-memory atomic counter store strictly for unit tests and local dev fallback
 * when REDIS_URL is not configured.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number; expiresAt: number }>();

  async increment(key: string, windowMs: number): Promise<RateLimitCounter> {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.expiresAt <= now) {
      const expiresAt = now + windowMs;
      this.buckets.set(key, { count: 1, expiresAt });
      return { count: 1, ttlMs: windowMs };
    }
    existing.count += 1;
    return { count: existing.count, ttlMs: Math.max(0, existing.expiresAt - now) };
  }

  reset(): void {
    this.buckets.clear();
  }
}

const REDIS_ATOMIC_INCR_SCRIPT =
  "local c = redis.call('INCR', KEYS[1]); " +
  "if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); end; " +
  "local ttl = redis.call('PTTL', KEYS[1]); " +
  "return {c, ttl};";

export function encodeRespCommand(args: string[]): string {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const byteLen = Buffer.byteLength(arg, "utf8");
    out += `$${byteLen}\r\n${arg}\r\n`;
  }
  return out;
}

export function parseRespValue(
  buf: Buffer,
  offset = 0
): { value: unknown; nextOffset: number } | null {
  if (offset >= buf.length) return null;
  const prefixByte = buf[offset];
  if (prefixByte === undefined) return null;
  const prefix = String.fromCharCode(prefixByte);
  const lineEnd = buf.indexOf("\r\n", offset);
  if (lineEnd === -1) return null;
  const line = buf.subarray(offset + 1, lineEnd).toString("utf8");

  if (prefix === "+") return { value: line, nextOffset: lineEnd + 2 };
  if (prefix === "-") throw new Error(`Redis error: ${line}`);
  if (prefix === ":") return { value: Number(line), nextOffset: lineEnd + 2 };
  if (prefix === "$") {
    const len = Number(line);
    if (len === -1) return { value: null, nextOffset: lineEnd + 2 };
    const end = lineEnd + 2 + len;
    if (buf.length < end + 2) return null;
    return { value: buf.subarray(lineEnd + 2, end).toString("utf8"), nextOffset: end + 2 };
  }
  if (prefix === "*") {
    const count = Number(line);
    if (count === -1) return { value: null, nextOffset: lineEnd + 2 };
    const items: unknown[] = [];
    let cursor = lineEnd + 2;
    for (let i = 0; i < count; i += 1) {
      const parsed = parseRespValue(buf, cursor);
      if (!parsed) return null;
      items.push(parsed.value);
      cursor = parsed.nextOffset;
    }
    return { value: items, nextOffset: cursor };
  }
  throw new Error(`Unsupported RESP prefix: ${prefix}`);
}

/**
 * Dependency-free Redis RESP2 rate-limit store executing an atomic INCR + PEXPIRE
 * Lua script over TCP/TLS.
 */
export class RedisRateLimitStore implements RateLimitStore {
  private readonly host: string;
  private readonly port: number;
  private readonly useTls: boolean;
  private readonly username?: string;
  private readonly password?: string;
  private readonly db?: number;
  private readonly timeoutMs: number;

  constructor(redisUrl: string, timeoutMs = 1_500) {
    const parsed = new URL(redisUrl);
    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
      throw new Error(`Unsupported Redis protocol: ${parsed.protocol}`);
    }
    this.host = parsed.hostname;
    this.port = parsed.port ? Number(parsed.port) : 6379;
    this.useTls = parsed.protocol === "rediss:";
    this.username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    this.password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    const dbPath = parsed.pathname.replace(/^\//, "");
    this.db = dbPath && /^\d+$/.test(dbPath) ? Number(dbPath) : undefined;
    this.timeoutMs = timeoutMs;
  }

  async increment(key: string, windowMs: number): Promise<RateLimitCounter> {
    const commands: string[][] = [];
    if (this.password) {
      if (this.username) {
        commands.push(["AUTH", this.username, this.password]);
      } else {
        commands.push(["AUTH", this.password]);
      }
    }
    if (this.db !== undefined && this.db > 0) {
      commands.push(["SELECT", String(this.db)]);
    }
    commands.push(["EVAL", REDIS_ATOMIC_INCR_SCRIPT, "1", key, String(Math.max(1, windowMs))]);

    const replies = await this.executePipeline(commands);
    const result = replies[replies.length - 1];
    if (!Array.isArray(result) || result.length < 2) {
      throw new Error("Unexpected Redis rate-limit response.");
    }
    const count = Number(result[0]);
    const rawTtl = Number(result[1]);
    return {
      count,
      ttlMs: rawTtl > 0 ? rawTtl : windowMs,
    };
  }

  private executePipeline(commands: string[][]): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let buffer = Buffer.alloc(0);
      const replies: unknown[] = [];

      const finish = (err: Error | null, value?: unknown[]) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (err) {
          reject(err);
        } else {
          resolve(value ?? []);
        }
      };

      const socket = this.useTls
        ? tls.connect({ host: this.host, port: this.port, servername: this.host })
        : net.createConnection({ host: this.host, port: this.port });

      socket.setTimeout(this.timeoutMs);

      socket.on("timeout", () => finish(new Error("Redis rate-limit request timed out.")));
      socket.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
      socket.on("close", () => {
        if (!settled) {
          finish(new Error("Redis connection closed before reply."));
        }
      });

      socket.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        try {
          let offset = 0;
          while (replies.length < commands.length) {
            const parsed = parseRespValue(buffer, offset);
            if (!parsed) break;
            replies.push(parsed.value);
            offset = parsed.nextOffset;
          }
          if (offset > 0) {
            buffer = buffer.subarray(offset);
          }
          if (replies.length === commands.length) {
            finish(null, replies);
          }
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });

      const readyEvent = this.useTls ? "secureConnect" : "connect";
      socket.on(readyEvent, () => {
        const payload = commands.map(encodeRespCommand).join("");
        socket.write(payload);
      });
    });
  }
}

export function buildRateLimitKey(
  policyKey: string,
  parts: { userId?: string; deviceId?: string; ip?: string }
): string {
  const segments = ["aura:rl", policyKey];
  if (parts.userId) segments.push(`u:${parts.userId}`);
  if (parts.deviceId) segments.push(`d:${parts.deviceId}`);
  if (parts.ip) segments.push(`ip:${parts.ip}`);
  if (segments.length === 2) segments.push("anon");
  return segments.join(":");
}

export function extractClientIp(request?: {
  ip?: string;
  socket?: { remoteAddress?: string };
}): string {
  const raw = request?.ip ?? request?.socket?.remoteAddress ?? "unknown";
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : "unknown";
}

function resolveDefaultStore(): RateLimitStore {
  const envName = (process.env.AURA_ENV ?? process.env.NODE_ENV ?? "development").trim();
  const isDevLike = envName === "development" || envName === "test";
  const redisUrl = process.env.REDIS_URL?.trim();
  if (redisUrl && (!isDevLike || process.env.AURA_USE_REDIS_RATE_LIMIT === "true")) {
    return new RedisRateLimitStore(redisUrl);
  }
  if (!isDevLike) {
    return {
      increment: async () => {
        throw new Error("REDIS_URL is required for rate limiting outside development.");
      },
    };
  }
  return new InMemoryRateLimitStore();
}

@Injectable()
export class RateLimitService {
  private readonly store: RateLimitStore;
  private readonly policies: Record<string, RateLimitPolicy>;

  constructor(
    @Optional() @Inject(RATE_LIMIT_STORE) store?: RateLimitStore,
    @Optional() policies?: Record<string, RateLimitPolicy>
  ) {
    this.store = store ?? resolveDefaultStore();
    this.policies = {
      ...DEFAULT_RATE_LIMIT_POLICIES,
      ...(policies ?? {}),
    };
  }

  async consume(
    policyKey: string,
    subject: { userId?: string; deviceId?: string; ip?: string }
  ): Promise<{ remaining: number; retryAfterSeconds: number }> {
    const policy = this.policies[policyKey] ?? {
      limit: 60,
      windowMs: 60_000,
      failClosed: true,
    };
    const key = buildRateLimitKey(policyKey, subject);

    let counter: RateLimitCounter;
    try {
      counter = await this.store.increment(key, policy.windowMs);
    } catch {
      if (policy.failClosed) {
        throw new ServiceUnavailableException("Rate limit service unavailable.");
      }
      return { remaining: policy.limit, retryAfterSeconds: 0 };
    }

    const retryAfterSeconds = Math.max(1, Math.ceil(counter.ttlMs / 1000));
    if (counter.count > policy.limit) {
      throw new RateLimitExceededException(retryAfterSeconds);
    }

    return {
      remaining: Math.max(0, policy.limit - counter.count),
      retryAfterSeconds,
    };
  }
}
