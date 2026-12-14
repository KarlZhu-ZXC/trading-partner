import { TextLink } from "./ui";

export function savedProviderCodes(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(
    (code): code is string => typeof code === "string" && code.trim().length > 0,
  ) : [];
}

export function NoteProviderReference({ codes }: { codes: string[] }) {
  if (!codes.length) return null;
  const isClmain = codes.some(code => code.trim().toUpperCase() === "NYMEX.CLMAIN");
  return <>
    <p>已保存的服务商代码 · {codes.join(", ")}</p>
    {isClmain && <p>
      Moomoo CLmain 是连续的主力合约K线图。滚动日期和历史价格由服务商决定。{" "}
      <TextLink href="https://www.moomoo.com/hans/futures/CLMAIN-US/contract-specs" target="_blank" rel="noreferrer">
        Moomoo CL 主合约规格
      </TextLink>
      {" · "}<TextLink href="https://www.cmegroup.com/markets/energy/crude-oil/light-sweet-crude.calendar.html" target="_blank" rel="noreferrer">
        CME CL 到期日日历
      </TextLink>
    </p>}
  </>;
}
