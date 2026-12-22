import { DriveError, UploadError, VersionError } from "@cloudvault/db";
import type { ErrorCode, ErrorResponse, FieldIssue } from "@cloudvault/shared";
import type { FastifyReply, FastifyRequest } from "fastify";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly issues?: FieldIssue[],
  ) {
    super(message);
  }
}

export function dependencyUnavailable() {
  return new ApiError(503, "DEPENDENCY_UNAVAILABLE", "A service dependency is unavailable. Try again shortly.");
}

export async function withDependencyDeadline<T>(work: PromiseLike<T>, timeoutMs = 2500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(dependencyUnavailable()), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const uploadStatuses: Partial<Record<UploadError["code"], number>> = {
  NOT_FOUND: 404,
  UPLOAD_TOO_LARGE: 413,
  UPLOAD_TYPE_MISMATCH: 400,
  INVALID_UPLOAD_PART: 400,
  UPLOAD_EXPIRED: 410,
  UPLOAD_STORAGE_ERROR: 503,
};

function normalizeError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof DriveError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "FORBIDDEN" ? 403 : error.code === "INVALID_CURSOR" ? 400 : 409;
    return new ApiError(status, error.code, error.message);
  }

  if (error instanceof UploadError) {
    return new ApiError(uploadStatuses[error.code] ?? 409, error.code, error.message);
  }

  if (error instanceof VersionError) {
    return new ApiError(error.code === "VERSION_STORAGE_ERROR" ? 503 : 409, error.code, error.message);
  }

  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (typeof code === "string") {
    if (code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return new ApiError(413, "PAYLOAD_TOO_LARGE", "The request body is too large.");
    }
    if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      return new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Send the request body as application/json.");
    }
    if (code.startsWith("FST_ERR_CTP_") || code === "FST_ERR_BAD_URL") {
      return new ApiError(400, "BAD_REQUEST", "Send a valid request.");
    }
    if (
      /^08[0-9A-Z]{3}$/.test(code)
      || ["57P01", "57P02", "57P03", "53300", "CONNECT_TIMEOUT", "CONNECTION_CLOSED", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND"].includes(code)
    ) {
      return dependencyUnavailable();
    }
  }
  return new ApiError(500, "INTERNAL_ERROR", "The request could not be completed.");
}

export function sendError(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  const mapped = normalizeError(error);
  if (mapped.status >= 500) {
    request.log.error({ errorCode: mapped.code, status: mapped.status }, "request failed");
  }
  const body: ErrorResponse = {
    error: { code: mapped.code, message: mapped.message, requestId: request.id },
  };
  if (mapped.issues) body.error.issues = mapped.issues;
  if (mapped.code === "UPLOAD_BUSY") reply.header("Retry-After", "1");
  return reply.code(mapped.status).send(body);
}
