import type { ActivityEvent } from "@cloudvault/shared";

export const activityLabels: Record<ActivityEvent["action"], string> = {
  folder_created: "Created folder", item_renamed: "Renamed item", item_moved: "Moved item", item_starred: "Starred item",
  item_unstarred: "Removed star", item_trashed: "Moved to Trash", item_restored: "Restored item", item_purged: "Permanently deleted item",
  folder_copied: "Copied folder", folder_purged: "Permanently deleted folder", file_uploaded: "Uploaded file",
  version_uploaded: "Uploaded new version", version_restored: "Restored version", version_deleted: "Deleted version",
  collaborator_added: "Added collaborator", collaborator_changed: "Changed collaborator access", collaborator_removed: "Removed collaborator",
  share_link_created: "Created share link", share_link_revoked: "Revoked share link",
};
