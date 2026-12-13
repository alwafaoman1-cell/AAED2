const terminalStatuses = new Set([400, 401, 403, 404, 408, 409, 504]);
const canceledRequestCodes = new Set(["57014", "PGRST003", "ABORT_ERR"]);

type RequestError = {
  status?: unknown;
  code?: unknown;
  name?: unknown;
  message?: unknown;
  cause?: unknown;
  context?: unknown;
};

function requestError(value: unknown): RequestError {
  if (typeof value === "string") return { message: value };
  return value && typeof value === "object" ? value as RequestError : {};
}

export function isQueryDatabaseTimeout(error: unknown): boolean {
  const failure = requestError(error);
  return [failure, requestError(failure.cause), requestError(failure.context)].some(({ code, message }) =>
    code === "PGRST003" || /statement timeout|(?:pool|connection) acquisition timeout/i.test(String(message || "")),
  );
}

// A statement canceled at the database deadline or a full connection pool
// should not generate two more expensive requests. Manual retries are still
// available, and transient network failures keep the normal retry policy.
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  const failure = requestError(error);
  return [failure, requestError(failure.cause), requestError(failure.context)].every((details) => {
    const status = Number(details.status || details.code || 0);
    if (terminalStatuses.has(status) || canceledRequestCodes.has(String(details.code))) return false;
    if (details.name === "AbortError" || details.name === "TimeoutError") return false;
    return !/row-level security|permission denied|schema cache|column .* does not exist|not found|statement timeout|(?:pool|connection) acquisition timeout|^AbortError\b/i.test(String(details.message || ""));
  });
}
