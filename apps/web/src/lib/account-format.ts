const ACCOUNT_LENGTH = 24;

/** Uppercases, strips everything but letters and digits, and groups by four with dashes. */
export function formatAccountInput(raw: string): string {
  const chars = raw
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .slice(0, ACCOUNT_LENGTH);
  return chars.match(/.{1,4}/g)?.join("-") ?? "";
}

export function isCompleteAccountNumber(value: string): boolean {
  return value.replace(/-/g, "").length === ACCOUNT_LENGTH;
}
