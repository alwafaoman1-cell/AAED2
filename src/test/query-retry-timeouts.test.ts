import { readFileSync } from "node:fs";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldRetryQuery } from "@/lib/queryRetry";

const statementTimeout = { code: "57014", message: "canceling statement due to statement timeout" };
const clients: QueryClient[] = [];

function makeClient(retry: number | typeof shouldRetryQuery = shouldRetryQuery) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry }, mutations: { retry: 0 } },
  });
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  vi.useRealTimers();
});

describe("application query retries", () => {
  it.each([
    statementTimeout,
    { code: "PGRST003" },
    { status: 504, message: "Gateway Timeout" },
    { status: 408 },
    new DOMException("The user aborted a request.", "AbortError"),
    { message: "AbortError: signal is aborted without reason" },
    { code: "ABORT_ERR" },
    new DOMException("The operation timed out.", "TimeoutError"),
    new Error("canceling statement due to statement timeout"),
    { message: "request failed", cause: statementTimeout },
    { message: "request failed", context: { status: 504 } },
    { status: 403, message: "forbidden" },
    new Error("permission denied for this table"),
  ])("does not retry a completed, canceled or denied request (%o)", (error) => {
    expect(shouldRetryQuery(0, error)).toBe(false);
  });

  it("lets a transient network interruption retry and then succeed", async () => {
    vi.useFakeTimers();
    const query = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ valid: true });
    const result = makeClient().fetchQuery({ queryKey: ["records"], queryFn: query });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toEqual({ valid: true });
    expect(query).toHaveBeenCalledTimes(2);
    expect(shouldRetryQuery(2, new TypeError("Failed to fetch"))).toBe(false);
  });

  it("returns a persistent timeout after one 8-second attempt instead of three attempts over 27 seconds", async () => {
    vi.useFakeTimers();
    const timeout = () => new Promise((_, reject) => setTimeout(() => reject(statementTimeout), 8_000));
    const currentQuery = vi.fn(timeout);
    const previousQuery = vi.fn(timeout);
    const options = { queryKey: ["records"] };
    const current = makeClient();
    const previous = makeClient(2);
    const currentResult = current.fetchQuery({ ...options, queryFn: currentQuery }).catch(error => error);
    const previousResult = previous.fetchQuery({ ...options, queryFn: previousQuery }).catch(error => error);

    await vi.advanceTimersByTimeAsync(8_000);
    expect(current.getQueryState(options.queryKey)?.status).toBe("error");
    expect(previous.getQueryState(options.queryKey)?.fetchStatus).toBe("fetching");
    expect(await currentResult).toEqual(statementTimeout);

    await vi.advanceTimersByTimeAsync(19_000);
    expect(await previousResult).toEqual(statementTimeout);
    expect(currentQuery).toHaveBeenCalledTimes(1);
    expect(previousQuery).toHaveBeenCalledTimes(3);

    const retry = vi.fn().mockResolvedValue({ confirmed: true });
    await expect(current.fetchQuery({ ...options, queryFn: retry })).resolves.toEqual({ confirmed: true });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("retains zero automatic mutation retries in the app", async () => {
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).toContain("retry: shouldRetryQuery");
    expect(app).toContain("mutations: { retry: 0 }");
    const save = vi.fn().mockRejectedValue(statementTimeout);
    const mutation = new MutationObserver(makeClient(), { mutationFn: save });
    await expect(mutation.mutate(undefined)).rejects.toEqual(statementTimeout);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
