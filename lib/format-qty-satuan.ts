const MAX_UNIT_LEN = 8;

function resolveUnit(
  satuanJual?: string | null,
  baseSatuan?: string | null
): string {
  const raw = (satuanJual ?? baseSatuan ?? "").trim();
  if (!raw) return "";
  return raw.length > MAX_UNIT_LEN ? raw.slice(0, MAX_UNIT_LEN) : raw;
}

/**
 * Format qty + satuan jual untuk nota/bukti.
 * - compact: "1pcs" (struk thermal 58mm)
 * - non-compact: "1 pcs" (invoice A4 / riwayat)
 * Fallback: satuan_jual → satuan master produk → kosong.
 */
export function formatQtySatuan(
  qty: number | string | null | undefined,
  satuanJual?: string | null,
  baseSatuan?: string | null,
  opts?: { compact?: boolean }
): string {
  const q = qty == null || qty === "" ? "" : String(qty);
  const unit = resolveUnit(satuanJual, baseSatuan);
  if (!q) return unit;
  if (!unit) return q;
  return opts?.compact ? `${q}${unit}` : `${q} ${unit}`;
}
