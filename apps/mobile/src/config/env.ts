export interface ClientConfig {
  apiBaseUrl: string;
  socketUrl: string;
  demo: boolean;
}

type ClientEnv = "development" | "test" | "staging" | "production";

const VALID_CLIENT_ENVS = new Set<ClientEnv>([
  "development",
  "test",
  "staging",
  "production",
]);

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

function readDefaultEnv(): Record<string, string | undefined> {
  return {
    NODE_ENV: process.env.NODE_ENV,
    EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
    EXPO_PUBLIC_DEMO_MODE: process.env.EXPO_PUBLIC_DEMO_MODE,
    EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
    EXPO_PUBLIC_SOCKET_URL: process.env.EXPO_PUBLIC_SOCKET_URL,
    EXPO_PUBLIC_DEV_HOST: process.env.EXPO_PUBLIC_DEV_HOST,
  };
}

function validateUrl(
  rawUrl: string,
  name: string,
  opts: { allowedProtocols: string[]; allowLocalhost: boolean }
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL for ${name}: "${rawUrl}".`);
  }

  if (!opts.allowedProtocols.includes(parsed.protocol)) {
    throw new Error(
      `Invalid protocol for ${name}: expected ${opts.allowedProtocols.join(" or ")}.`
    );
  }

  if (!opts.allowLocalhost && LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Localhost is not allowed for ${name} outside development.`);
  }

  return rawUrl;
}

export function getClientConfig(
  rawEnv: Record<string, string | undefined> = readDefaultEnv()
): ClientConfig {
  const demo = rawEnv.EXPO_PUBLIC_DEMO_MODE === "true";
  const rawApiUrl = rawEnv.EXPO_PUBLIC_API_URL?.trim();
  const rawSocketUrl = rawEnv.EXPO_PUBLIC_SOCKET_URL?.trim();

  if (demo) {
    if (
      (rawApiUrl && rawApiUrl !== "offline://demo") ||
      (rawSocketUrl && rawSocketUrl !== "offline://demo")
    ) {
      throw new Error("Demo builds must never connect to a live API.");
    }
    return {
      apiBaseUrl: "offline://demo",
      socketUrl: "offline://demo",
      demo: true,
    };
  }

  const envName = (rawEnv.EXPO_PUBLIC_APP_ENV ?? rawEnv.NODE_ENV ?? "development").trim();
  if (!VALID_CLIENT_ENVS.has(envName as ClientEnv)) {
    throw new Error(`Invalid client environment "${envName}".`);
  }
  const env = envName as ClientEnv;
  const isDevLike = env === "development" || env === "test";
  const isProd = env === "production";

  if (!isDevLike) {
    if (!rawApiUrl) {
      throw new Error(`Missing required EXPO_PUBLIC_API_URL in ${env}.`);
    }
    if (!rawSocketUrl) {
      throw new Error(`Missing required EXPO_PUBLIC_SOCKET_URL in ${env}.`);
    }
    return {
      apiBaseUrl: validateUrl(rawApiUrl, "EXPO_PUBLIC_API_URL", {
        allowedProtocols: ["https:"],
        allowLocalhost: false,
      }),
      socketUrl: validateUrl(rawSocketUrl, "EXPO_PUBLIC_SOCKET_URL", {
        allowedProtocols: isProd ? ["wss:", "https:"] : ["wss:", "https:"],
        allowLocalhost: false,
      }),
      demo: false,
    };
  }

  const devHost = rawEnv.EXPO_PUBLIC_DEV_HOST?.trim() || "localhost";
  const apiBaseUrl = validateUrl(
    rawApiUrl || `http://${devHost}:4000/v1`,
    "EXPO_PUBLIC_API_URL",
    {
      allowedProtocols: ["http:", "https:"],
      allowLocalhost: true,
    }
  );

  const derivedSocketUrl = rawApiUrl ? new URL(apiBaseUrl).origin : `http://${devHost}:4000`;
  const socketUrl = validateUrl(
    rawSocketUrl || derivedSocketUrl,
    "EXPO_PUBLIC_SOCKET_URL",
    {
      allowedProtocols: ["ws:", "wss:", "http:", "https:"],
      allowLocalhost: true,
    }
  );

  return {
    apiBaseUrl,
    socketUrl,
    demo: false,
  };
}
