const ZERO = BigInt(0);
export const MAX_DECIMAL_EXPONENT = 4096;

export function scaleDecimals(values: string[]) {
  const parts = values.map(value => {
    const [coefficient, exponent = "0"] = value.toLowerCase().split("e");
    const [whole, fraction = ""] = coefficient.split(".");
    const power = Number(exponent);
    if (!Number.isInteger(power) || Math.abs(power) > MAX_DECIMAL_EXPONENT) throw new RangeError("Decimal exponent is out of range");
    return { coefficient: BigInt(whole + fraction), scale: fraction.length - power };
  });
  const scale = parts.reduce((maximum, part) => Math.max(maximum, part.scale), 0);
  const units = parts.map(part => {
    const shift = scale - part.scale;
    return part.coefficient * BigInt(10) ** BigInt(shift);
  });
  return { scale, units };
}

export function fixedDecimal(units: bigint, scale: number): string {
  const digits = (units < ZERO ? -units : units).toString().padStart(scale + 1, "0");
  const magnitude = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return units < ZERO ? `-${magnitude}` : magnitude;
}

export function sumDecimals(values: string[]): string | null {
  if (!values.length) return null;
  const { units, scale } = scaleDecimals(values);
  return fixedDecimal(units.reduce((sum, value) => sum + value, ZERO), scale);
}
