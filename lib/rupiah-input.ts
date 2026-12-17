/**
 * Helper format input Rupiah: nilai mentah adalah digit polos
 * (desimal memakai titik, contoh "10000.5"), tampilan memakai
 * pemisah ribuan titik dan desimal koma (contoh "10.000,5").
 */
export function formatRupiahInput(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  const text = String(raw).trim();
  if (text === "") return "";
  const sign = text.startsWith("-") ? "-" : "";
  const unsigned = sign ? text.slice(1) : text;
  const dotIndex = unsigned.indexOf(".");
  const hasDecimal = dotIndex >= 0;
  const intDigits = (hasDecimal ? unsigned.slice(0, dotIndex) : unsigned)
    .replace(/\D/g, "")
    .replace(/^0+(?=\d)/, "");
  const decDigits = hasDecimal ? unsigned.slice(dotIndex + 1).replace(/\D/g, "") : "";
  const grouped = (intDigits === "" && hasDecimal ? "0" : intDigits).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ".",
  );
  return sign + grouped + (hasDecimal ? `,${decDigits}` : "");
}

export function parseRupiahInput(display: string, allowDecimal: boolean): string {
  const cleaned = display.replace(/[^\d.,]/g, "");
  if (cleaned === "") return "";
  if (allowDecimal && cleaned.includes(",")) {
    const commaIndex = cleaned.lastIndexOf(",");
    const intDigits = cleaned
      .slice(0, commaIndex)
      .replace(/\D/g, "")
      .replace(/^0+(?=\d)/, "");
    const decDigits = cleaned.slice(commaIndex + 1).replace(/\D/g, "");
    return `${intDigits || "0"}.${decDigits}`;
  }
  return cleaned.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
}
