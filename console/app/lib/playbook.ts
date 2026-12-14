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
  CHECKED: "已检查此决策", SKIP: "本次不适用", REVISE: "需要方法修订",
};

export function playbookReviewText(version: PlaybookVersion, choices: string[]): string | null {
  if (choices.length !== version.snapshot.rules.length || choices.some(choice => !(choice in PLAYBOOK_CHOICES))) return null;
  return [`经验手册 · ${version.title}`, `指定版本 · ${version.version_id}`,
    `适用性 · ${version.snapshot.applicability}`,
    ...version.snapshot.rules.map((rule, index) => `${PLAYBOOK_CHOICES[choices[index] as keyof typeof PLAYBOOK_CHOICES]} · ${rule}`),
  ].join("\n");
}
