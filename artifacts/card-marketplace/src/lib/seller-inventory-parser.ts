export type ParsedInventoryRow = {
  id: string;
  voucherDate: string;
  pin: string;
  holderName: string;
  address: string;
  city: string;
  stateRegion: string;
  country: string;
  postal: string;
  email: string;
  phone: string;
  ip: string;
  userAgent: string;
  rawLine: string;
};

function isVoucherStart(line: string) {
  const voucherNumber = line.split("|", 1)[0].trim();
  return voucherNumber.length > 0
    && voucherNumber.length <= 64
    && voucherNumber.replace(/\D/g, "").length >= 4;
}

export function scanInventoryText(text: string, start: number, maxVouchers: number) {
  const rows: ParsedInventoryRow[] = [];
  let cursor = start;
  let voucherLines: string[] = [];

  function finishVoucher() {
    if (!voucherLines.length) return;
    const tokens = voucherLines.join("|").split("|").map((token) => token.trim());
    rows.push({ ...mapTokens(tokens), rawLine: voucherLines.join("\n") });
    voucherLines = [];
  }

  while (cursor < text.length) {
    const lineStart = cursor;
    const newline = text.indexOf("\n", cursor);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(cursor, lineEnd).replace(/\r$/, "").trim();
    cursor = newline === -1 ? text.length : newline + 1;

    if (!line) continue;
    if (isVoucherStart(line)) {
      if (voucherLines.length) {
        finishVoucher();
        if (rows.length >= maxVouchers) return { rows, cursor: lineStart };
      }
      voucherLines = [line];
    } else if (voucherLines.length) {
      voucherLines.push(line);
    }
  }

  finishVoucher();
  return { rows, cursor };
}

export function mapTokens(tokens: string[]): ParsedInventoryRow {
  const id = tokens[0] || "N/A";
  const voucherDate = [tokens[1], tokens[2]].filter(Boolean).join("/") || "";
  const pin = tokens[3] || "";
  const holderName = tokens[4] || "";
  const address = tokens[5] || "";
  const city = tokens[6] || "";
  const stateRegion = tokens[7] || "";
  const postal = tokens[8] || "";
  const country = tokens[9] || "";
  const email = tokens[10] || "";
  const phone = tokens[11] || "";
  const ip = tokens[12] || "";
  const userAgent = tokens.slice(13).filter(Boolean).join(" | ");
  return {
    id,
    voucherDate,
    pin,
    holderName,
    address,
    city,
    stateRegion,
    country,
    postal,
    email,
    phone,
    ip,
    userAgent,
    rawLine: tokens.join("|"),
  };
}