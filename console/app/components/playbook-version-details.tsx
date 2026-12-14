import type { PlaybookVersion } from "../lib/playbook";
import { DescriptionList, formatDate } from "./ui";

export function PlaybookVersionDetails({ version }: { version: PlaybookVersion }) {
  return <>
    <DescriptionList columns={2} items={[
      { label: "指定版本", value: version.version_id },
      { label: "方法", value: version.snapshot.method_code },
      { label: "已保存", value: formatDate(version.created_at) },
      { label: "前一版本", value: version.supersedes_version_id ?? "初始版本" },
      { label: "适用范围", value: version.snapshot.applicability },
      { label: "标的范围", value: version.instrument_ids.join(" · ") || "所有标的，受所述适用性限制" },
    ]} />
    <ul>{version.snapshot.rules.map((rule, index) => <li key={index}>{rule}</li>)}</ul>
    <p>{version.snapshot.authorization_note}</p>
  </>;
}
