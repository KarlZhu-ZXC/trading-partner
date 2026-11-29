import type { PlaybookVersion } from "../lib/playbook";
import { DescriptionList, formatDate } from "./ui";

export function PlaybookVersionDetails({ version }: { version: PlaybookVersion }) {
  return <>
    <DescriptionList columns={2} items={[
      { label: "Exact Version", value: version.version_id },
      { label: "Method", value: version.snapshot.method_code },
      { label: "Saved", value: formatDate(version.created_at) },
      { label: "Previous Version", value: version.supersedes_version_id ?? "Initial version" },
      { label: "Applicability", value: version.snapshot.applicability },
      { label: "Instrument Scope", value: version.instrument_ids.join(" · ") || "All Instruments, subject to the stated applicability" },
    ]} />
    <ul>{version.snapshot.rules.map((rule, index) => <li key={index}>{rule}</li>)}</ul>
    <p>{version.snapshot.authorization_note}</p>
  </>;
}
