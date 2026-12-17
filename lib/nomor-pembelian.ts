/**
 * Nomor Pembelian (no_nota) auto-generate: PLKMNRH + ddmmyy + "-" + urutan.
 * Contoh 17 Desember 2026, urutan pertama: PLKMNRH171226-001.
 * Urutan dihitung per hari (WIB) dari nomor berformat sama yang sudah ada.
 */

export function prefixNomorPembelian(todayWIB: string): string {
  const [year, month, day] = todayWIB.split("-");
  return `PLKMNRH${day}${month}${year.slice(2)}`;
}

export function formatNomorPembelian(todayWIB: string, seq: number): string {
  return `${prefixNomorPembelian(todayWIB)}-${String(seq).padStart(3, "0")}`;
}

/** Nomor berikutnya dari nomor saat ini, mis. "...-001" -> "...-002". */
export function nomorPembelianBerikutnya(current: string): string {
  const match = current.match(/^(.*-)(\d+)$/);
  if (!match) return current;
  const next = Number(match[2]) + 1;
  return `${match[1]}${String(next).padStart(Math.max(3, match[2].length), "0")}`;
}

function seqTerakhir(docs: string[], prefix: string): number {
  let max = 0;
  for (const doc of docs) {
    if (!doc.startsWith(`${prefix}-`)) continue;
    const seq = Number(doc.slice(prefix.length + 1));
    if (Number.isInteger(seq) && seq > max) max = seq;
  }
  return max;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbLike = any;

async function daftarNomorHariIni(db: DbLike, prefix: string): Promise<string[]> {
  const { data, error } = await db
    .from("barang_masuk")
    .select("no_nota")
    .like("no_nota", `${prefix}-%`);
  if (error || !data) return [];
  return [...new Set<string>(data.map((r: { no_nota: string | null }) => r.no_nota).filter((v: string | null): v is string => !!v))];
}

/** Kandidat nomor berikutnya untuk hari ini (dipakai sebagai preview di form). */
export async function generateNomorPembelian(db: DbLike, todayWIB: string): Promise<string> {
  const prefix = prefixNomorPembelian(todayWIB);
  const existing = await daftarNomorHariIni(db, prefix);
  return formatNomorPembelian(todayWIB, seqTerakhir(existing, prefix) + 1);
}

/**
 * Nomor final saat simpan: pakai nomor dari form bila formatnya untuk
 * hari ini dan belum dipakai, selain itu cari urutan bebas berikutnya.
 * Menutup celah dua form terbuka bersamaan yang sama-sama menampilkan
 * preview yang sama.
 */
export async function resolveNomorPembelian(
  db: DbLike,
  submitted: string | null | undefined,
  todayWIB: string,
): Promise<string> {
  const prefix = prefixNomorPembelian(todayWIB);
  const match = (submitted ?? "").trim().match(new RegExp(`^${prefix}-(\\d+)$`));
  let seq: number;
  if (match) {
    seq = Number(match[1]);
  } else {
    const existing = await daftarNomorHariIni(db, prefix);
    seq = seqTerakhir(existing, prefix) + 1;
  }
  for (let attempt = 0; attempt < 1000; attempt++) {
    const candidate = formatNomorPembelian(todayWIB, seq);
    const { data } = await db
      .from("barang_masuk")
      .select("id")
      .eq("no_nota", candidate)
      .limit(1);
    if (!data || data.length === 0) return candidate;
    seq++;
  }
  return formatNomorPembelian(todayWIB, seq);
}
