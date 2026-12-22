export const errorCodes = [
  "BAD_REQUEST",
  "VALIDATION_ERROR",
  "UNSUPPORTED_MEDIA_TYPE",
  "PAYLOAD_TOO_LARGE",
  "ORIGIN_NOT_ALLOWED",
  "EMAIL_IN_USE",
  "INVALID_CREDENTIALS",
  "UNAUTHENTICATED",
  "RATE_LIMITED",
  "DEPENDENCY_UNAVAILABLE",
  "SERVICE_BUSY",
  "NOT_FOUND",
  "FORBIDDEN",
  "SHARE_PASSWORD_REQUIRED",
  "SHARE_PASSWORD_INVALID",
  "INVALID_CURSOR",
  "MOVE_CYCLE",
  "PARENT_IN_TRASH",
  "ITEM_NOT_TRASHED",
  "FOLDER_HAS_FILES",
  "QUOTA_EXCEEDED",
  "UPLOAD_TOO_LARGE",
  "UPLOAD_TYPE_MISMATCH",
  "UPLOAD_REQUEST_CONFLICT",
  "UPLOAD_BUSY",
  "UPLOAD_EXPIRED",
  "UPLOAD_STATE_CONFLICT",
  "UPLOAD_TARGET_UNAVAILABLE",
  "INVALID_UPLOAD_PART",
  "UPLOAD_PARTS_INCOMPLETE",
  "UPLOAD_STORAGE_ERROR",
  "VERSION_CURRENT",
  "VERSION_IN_USE",
  "VERSION_STORAGE_ERROR",
  "INTERNAL_ERROR",
] as const;

export type ErrorCode = (typeof errorCodes)[number];

export interface FieldIssue {
  path: string;
  message: string;
}

export interface ErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    issues?: FieldIssue[];
  };
}
