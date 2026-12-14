/**
 * Ubah nilai waktu dari database menjadi Date yang benar.
 *
 * Aturan konvensi di database:
 * - Nilai berzona (ada `Z` atau `+07:00`, biasanya dari kolom timestamptz)
 *   dibaca apa adanya.
 * - Nilai tanpa zona pada kolom jam bisnis (`transaksi_keluar.tgl_transaksi`,
 *   `absensi.jam_masuk`, `absensi.jam_pulang`) adalah jam dinding WIB,
 *   jadi dibaca sebagai WIB (+07:00).
 *
 * Selalu tampilkan hasilnya dengan `timeZone: "Asia/Jakarta"` agar tampilan
 * sama di server dan di browser.
 */
export function parseDbTimestamp(value: string): Date {
  const normalized = value.trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return new Date(`${normalized}T00:00:00+07:00`);
  }
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
    return new Date(normalized);
  }
  return new Date(`${normalized}+07:00`);
}

/** Tanggal (YYYY-MM-DD) menurut WIB dari sebuah nilai waktu database. */
export function toWibDateString(value: string): string {
  const date = parseDbTimestamp(value);
  if (isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
  }).format(date);
}
