// Sellers ship within 3 business days of payment. The deadline is the end of
// the target business day in the marketplace timezone.
export const MARKETPLACE_TIME_ZONE = "America/Chicago";

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: MARKETPLACE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function localParts(value) {
  return Object.fromEntries(PARTS.formatToParts(new Date(value))
    .filter(({ type }) => type !== "literal")
    .map(({ type, value: part }) => [type, Number(part)]));
}

function localDate(value) {
  const parts = localParts(value);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

function atMarketplaceTime({ year, month, day, hour, minute, second, millisecond = 0 }) {
  const desired = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  let result = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = localParts(result);
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    result = desired + (result - represented);
  }
  return new Date(result);
}

export function addBusinessDays(value, days) {
  const date = localDate(value);
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) left--;
  }
  date.setUTCDate(date.getUTCDate() + 1);
  const parts = {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
  return new Date(atMarketplaceTime({ ...parts, hour: 0, minute: 0, second: 0 }) - 1);
}

export function shipByAt(paidAt) {
  return addBusinessDays(paidAt || new Date(), 3);
}

export function shipByLabel(paidAt) {
  return shipByAt(paidAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: MARKETPLACE_TIME_ZONE,
  });
}
