"use client";

import { useCallback, useEffect, useState } from "react";
import { asRecord, textStrict as text } from "./coerce";

export const API_BASE =
  process.env.NEXT_PUBLIC_TRADING_PARTNER_API ?? "/api/console";

const CONSOLE_TOKEN_HEADER = "X-Trading-Partner-Console-Token";
const TRANSIENT_READ_STATUSES = new Set([502, 503, 504]);
const READ_RETRY_DELAYS_MS = [0, 1_000, 3_000, 7_000, 8_000] as const;
let sessionTokenPromise: Promise<string> | null = null;

class NonRetryableReadError extends Error {}

function abortableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => {
      window.clearTimeout(timeout);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

async function readJsonWithRetry<T>(route: string, signal: AbortSignal): Promise<T> {
  let latestError: unknown = new Error("Unable to connect to the local API");
  for (let attempt = 0; attempt < READ_RETRY_DELAYS_MS.length; attempt += 1) {
    await abortableDelay(READ_RETRY_DELAYS_MS[attempt], signal);
    try {
      const url = new URL(`${API_BASE}${route}`, window.location.origin);
      if (process.env.NEXT_PUBLIC_CONSOLE_DESIGN_PREVIEW === "1") {
        const previewState = new URLSearchParams(window.location.search).get("preview_state");
        if (previewState) url.searchParams.set("preview_state", previewState);
      }
      const response = await fetch(url, { signal });
      if (response.ok) return (await response.json()) as T;
      latestError = new Error(await responseErrorMessage(response));
      if (!TRANSIENT_READ_STATUSES.has(response.status)) {
        throw new NonRetryableReadError((latestError as Error).message);
      }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
      if (cause instanceof NonRetryableReadError) throw cause;
      latestError = cause;
      if (attempt === READ_RETRY_DELAYS_MS.length - 1) throw cause;
    }
  }
  throw latestError;
}

async function consoleSessionToken(): Promise<string> {
  if (sessionTokenPromise === null) {
    sessionTokenPromise = fetch(`${API_BASE}/api/session`)
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = (await response.json()) as { token?: unknown };
        if (typeof payload.token !== "string" || payload.token.length < 32) {
          throw new Error("Local Console returned an invalid session token");
        }
        return payload.token;
      })
      .catch((error: unknown) => {
        sessionTokenPromise = null;
        throw error;
      });
  }
  return sessionTokenPromise;
}

export type ApiResult<T> = {
  data: T | null;
  dataRoute?: string | null;
  loading: boolean;
  error: string | null;
  refreshedAt: Date | null;
  refresh: () => void;
};

export function useApi<T>(
  route: string,
  options: { enabled?: boolean } = {},
): ApiResult<T> {
  const enabled = options.enabled ?? true;
  const [data, setData] = useState<T | null>(null);
  const [dataRoute, setDataRoute] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    readJsonWithRetry<T>(route, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setData(value);
        setDataRoute(route);
        setRefreshedAt(new Date());
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) return;
        setError(cause instanceof Error ? cause.message : "Unable to connect to the local API");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [enabled, route, nonce]);

  const refresh = useCallback(() => {
    setLoading(true);
    setError(null);
    setNonce((value) => value + 1);
  }, []);
  return { data, dataRoute, loading, error, refreshedAt, refresh };
}

export function envelopeData<T>(value: unknown): T | null {
  if (!value || typeof value !== "object" || !("data" in value)) return null;
  return (value as { data: T }).data;
}

export function listOf<T>(value: unknown, key: string): T[] {
  if (!value || typeof value !== "object") return [];
  const candidate = (value as Record<string, unknown>)[key];
  return Array.isArray(candidate) ? (candidate as T[]) : [];
}

/**
 * Fetch a Console API route with the current loopback session token.
 *
 * The token is intentionally obtained lazily so ordinary server-rendered
 * pages do not need to know about the Console write boundary.  Only a pre-dispatch session rejection resets
 * the cached token and retries once, which covers a local API restart without
 * turning a stale session into an infinite retry loop.
 */
export async function authenticatedFetch(
  route: string,
  init: RequestInit = {},
): Promise<Response> {
  if (!route.startsWith("/") || /^\/\//u.test(route)) {
    throw new Error("Console API routes must be same-origin relative paths");
  }
  const target = `${API_BASE}${route}`;

  async function send(token: string): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set(CONSOLE_TOKEN_HEADER, token);
    return fetch(target, {
      ...init,
      headers,
    });
  }

  let response = await send(await consoleSessionToken());
  if (response.status === 403) {
    const rejection = await response.clone().json().catch(() => null);
    if (rejection?.code !== "CONSOLE_SESSION_EXPIRED") return response;
    // A renewal may recover safe reads. Mutations must use their own receipt path.
    sessionTokenPromise = null;
    if (["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase())) {
      response = await send(await consoleSessionToken());
    }
  }
  return response;
}

/**
 * Extract a human-readable message from an error response: a JSON detail
 * (string, or {message}), a top-level message, an error.message, or a short
 * plain-text body. Falls back to the HTTP status.
 */
export async function responseErrorMessage(response: Response): Promise<string> {
  const body = await response.text();
  if (body) {
    try {
      const parsed = asRecord(JSON.parse(body));
      const detail = text(parsed.detail)
        || text(asRecord(parsed.detail).message)
        || text(parsed.message)
        || text(asRecord(parsed.error).message);
      if (detail) return detail;
    } catch {
      if (body.length < 240) return body;
    }
  }
  return `HTTP ${response.status}`;
}

/** Authenticated GET returning parsed JSON ({} on 204). */
export async function getJson(route: string, signal?: AbortSignal): Promise<unknown> {
  const response = await authenticatedFetch(route, { method: "GET", signal });
  if (!response.ok) throw new Error(await responseErrorMessage(response));
  if (response.status === 204) return {};
  return response.json() as Promise<unknown>;
}

/** Authenticated JSON POST/PUT returning parsed JSON ({} on 204). */
export async function sendJsonMethod(
  route: string,
  method: "POST" | "PUT",
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await authenticatedFetch(route, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error(await responseErrorMessage(response));
  if (response.status === 204) return {};
  return response.json() as Promise<unknown>;
}

export async function postApi<T>(
  route: string,
  body: unknown,
  init: { signal?: AbortSignal } = {},
): Promise<T> {
  const response = await authenticatedFetch(route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: init.signal,
  });
  let payload: (T & { detail?: string }) | null = null;
  try {
    payload = (await response.json()) as T & { detail?: string };
  } catch {
    // A non-JSON body (empty 204, plain-text gateway error) keeps payload null.
  }
  if (!response.ok) {
    throw new Error(payload?.detail ?? `HTTP ${response.status}`);
  }
  return payload as T;
}
