export type PlaybookVersion = {
  version_id: string; supersedes_version_id: string | null; created_at: string;
  title: string; instrument_ids: string[];
  snapshot: { format: "playbook_v1"; method_code: string; applicability: string;
    rules: string[]; status: "ACTIVE" | "RETIRED"; authorization_note: string };
};
export type PlaybookHistory = {
  as_of: string; offset: number; has_more: boolean; unavailable_count: number; items: PlaybookVersion[];
};
export const PLAYBOOK_CHOICES = {
  CHECKED: "Checked for this Decision", SKIP: "Not applicable this time", REVISE: "Needs a method revision",
};

export function playbookReviewText(version: PlaybookVersion, choices: string[]): string | null {
  if (choices.length !== version.snapshot.rules.length || choices.some(choice => !(choice in PLAYBOOK_CHOICES))) return null;
  return [`Playbook · ${version.title}`, `Exact version · ${version.version_id}`,
    `Applicability · ${version.snapshot.applicability}`,
    ...version.snapshot.rules.map((rule, index) => `${PLAYBOOK_CHOICES[choices[index] as keyof typeof PLAYBOOK_CHOICES]} · ${rule}`),
  ].join("\n");
}
