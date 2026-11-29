import type { PlaybookVersion } from "../app/lib/playbook";

export function syntheticPlaybookVersion(): PlaybookVersion {
  return {
    version_id: "journal_00000000-0000-7000-8000-000000009001",
    supersedes_version_id: null, created_at: "2026-10-01T10:00:00Z",
    title: "Synthetic reusable process", instrument_ids: [],
    snapshot: { format: "playbook_v1", method_code: "playbook:" + "a".repeat(64),
      applicability: "Review a dated company release.", status: "ACTIVE",
      rules: ["Read the original release.", "State the invalidation condition."],
      authorization_note: "Owner reviewed this synthetic version." },
  };
}
