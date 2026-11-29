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
    <p>Saved Provider Codes · {codes.join(", ")}</p>
    {isClmain && <p>
      Moomoo CLmain is a continuous main-contract chart. Roll dates and historical prices are provider-specific.{" "}
      <TextLink href="https://www.moomoo.com/hans/futures/CLMAIN-US/contract-specs" target="_blank" rel="noreferrer">
        Moomoo CLmain Contract Specs
      </TextLink>
      {" · "}<TextLink href="https://www.cmegroup.com/markets/energy/crude-oil/light-sweet-crude.calendar.html" target="_blank" rel="noreferrer">
        CME CL Expiration Calendar
      </TextLink>
    </p>}
  </>;
}
