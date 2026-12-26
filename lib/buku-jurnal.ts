import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { AKUN, getDaftarAkun, namaAkun } from "@/lib/akun";

/**
 * Buku Jurnal turunan (baca saja).
 * Jurnal tidak disimpan di database. Entri dihitung dari tabel operasional
 * yang sudah ada: penjualan, retur penjualan, barang masuk, retur pembelian,
 * pengeluaran, top-up modal, dan pendapatan di luar usaha.
 * Jalur tulis (checkout, RPC) tidak disentuh.
 */

export type JurnalSumber =
  | "PENJUALAN"
  | "RETUR_PENJUALAN"
  | "BARANG_MASUK"
  | "RETUR_PEMBELIAN"
  | "PENGELUARAN"
  | "TOPUP_MODAL"
  | "PENDAPATAN_LAIN";

export const JURNAL_SUMBER_LABEL: Record<JurnalSumber, string> = {
  PENJUALAN: "Penjualan",
  RETUR_PENJUALAN: "Retur Penjualan",
  BARANG_MASUK: "Barang Masuk",
  RETUR_PEMBELIAN: "Retur Pembelian",
  PENGELUARAN: "Pengeluaran",
  TOPUP_MODAL: "Top-up Modal",
  PENDAPATAN_LAIN: "Pendapatan Lain",
};

export interface JurnalBaris {
  akun_kode: string;
  akun_nama: string;
  debit: number;
  kredit: number;
}

export interface JurnalEntri {
  id: string;
  tanggal: string;
  dokumen: string;
  keterangan: string;
  sumber: JurnalSumber;
  baris: JurnalBaris[];
}

export interface BukuJurnalResult {
  periode: { start: string; end: string };
  entri: JurnalEntri[];
  total_entri: number;
  total_debit: number;
  total_kredit: number;
  terpotong: boolean;
  catatan: string[];
}

export interface SaldoAkun {
  debit: number;
  kredit: number;
}

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

function validDate(date: string) {
  if (!POLA_TANGGAL.test(date)) {
    throw new Error("Tanggal laporan tidak valid");
  }
  return date;
}

/** timestamp tanpa zona di DB disimpan UTC; tampilkan tanggal WIB. */
function tanggalWIB(nilai: string | null | undefined): string {
  if (!nilai) return "";
  const raw = nilai.includes("T") ? nilai : nilai.replace(" ", "T");
  const iso = /(Z|[+-]\d\d:\d\d)$/.test(raw) ? raw : `${raw}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function baris(akun_kode: string, debit: number, kredit: number): JurnalBaris {
  return {
    akun_kode,
    akun_nama: namaAkun(akun_kode),
    debit: Math.round(debit * 100) / 100,
    kredit: Math.round(kredit * 100) / 100,
  };
}

async function ambilTunaiId(supabase: SupabaseClient) {
  const { data } = await supabase
    .from("metode_bayar")
    .select("id")
    .eq("nama", "Tunai")
    .maybeSingle();
  return data?.id ?? null;
}

function akunKasAtauBank(tunai: boolean) {
  return tunai ? AKUN.KAS : AKUN.BANK;
}

/**
 * Susun seluruh entri jurnal turunan pada periode [start, end].
 * Tanpa batas jumlah; pemotongan untuk tampilan dilakukan pemanggil.
 */
export async function bangunJurnal(
  supabase: SupabaseClient,
  startInput: string,
  endInput: string
): Promise<JurnalEntri[]> {
  const start = validDate(startInput);
  const end = validDate(endInput);
  const startTs = `${start}T00:00:00+07:00`;
  const endTs = `${end}T23:59:59+07:00`;
  const entri: JurnalEntri[] = [];

  const tunaiId = await ambilTunaiId(supabase);

  // ── 1. Penjualan berhasil ────────────────────────────────────────────────
  try {
    const sales = await fetchAllRows<{
      id: number;
      no_transaksi: number | string | null;
      tgl_transaksi: string;
      id_metode_bayar: number | null;
      subtotal: number | null;
      diskon_nominal: number | null;
      pajak_nominal: number | null;
      total: number | null;
      bayar: number | null;
      kembali: number | null;
      total_hpp: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("transaksi_keluar")
        .select(
          "id, no_transaksi, tgl_transaksi, id_metode_bayar, subtotal, diskon_nominal, pajak_nominal, total, bayar, kembali, total_hpp"
        )
        .eq("status", "berhasil")
        .gte("tgl_transaksi", startTs)
        .lte("tgl_transaksi", endTs)
        .range(from, to)
    );

    for (const s of sales) {
      const tunai =
        tunaiId != null && Number(s.id_metode_bayar) === Number(tunaiId);
      const kasMasuk = tunai
        ? Number(s.bayar || 0) - Number(s.kembali || 0)
        : Number(s.total || 0);
      const penjualan = Number(s.subtotal || 0);
      const diskon = Number(s.diskon_nominal || 0);
      const pajak = Number(s.pajak_nominal || 0);
      const hpp = Number(s.total_hpp || 0);

      const lines: JurnalBaris[] = [];
      lines.push(baris(akunKasAtauBank(tunai), kasMasuk, 0));
      if (diskon !== 0) lines.push(baris(AKUN.DISKON_PENJUALAN, diskon, 0));
      lines.push(baris(AKUN.PENJUALAN, 0, penjualan));
      if (pajak !== 0) lines.push(baris(AKUN.HUTANG_PAJAK, 0, pajak));
      if (hpp !== 0) {
        lines.push(baris(AKUN.HPP, hpp, 0));
        lines.push(baris(AKUN.PERSEDIAAN, 0, hpp));
      }
      // Uang diterima vs nilai transaksi (pembulatan kembalian).
      const selisih =
        kasMasuk + diskon - penjualan - pajak;
      if (Math.abs(selisih) >= 0.01) {
        if (selisih > 0) {
          lines.push(baris(AKUN.SELISIH_PEMBULATAN, 0, selisih));
        } else {
          lines.push(baris(AKUN.SELISIH_PEMBULATAN, -selisih, 0));
        }
      }

      entri.push({
        id: `jual-${s.id}`,
        tanggal: tanggalWIB(s.tgl_transaksi),
        dokumen: s.no_transaksi != null ? String(s.no_transaksi) : `Transaksi #${s.id}`,
        keterangan: tunai ? "Penjualan tunai" : "Penjualan non-tunai",
        sumber: "PENJUALAN",
        baris: lines,
      });
    }
  } catch {
    // tabel belum tersedia / query gagal: lewati sumber ini
  }

  // ── 2. Retur penjualan aktif ─────────────────────────────────────────────
  try {
    const returs = await fetchAllRows<{
      id: string;
      no_retur: string | null;
      tgl_retur: string;
      metode_refund: string | null;
      total_nilai: number | null;
      total_hpp: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("retur_penjualan")
        .select("id, no_retur, tgl_retur, metode_refund, total_nilai, total_hpp")
        .eq("status", "AKTIF")
        .gte("tgl_retur", start)
        .lte("tgl_retur", end)
        .range(from, to)
    );

    for (const r of returs) {
      const tunai = (r.metode_refund || "Tunai") === "Tunai";
      const nilai = Number(r.total_nilai || 0);
      const hpp = Number(r.total_hpp || 0);
      const lines: JurnalBaris[] = [];
      lines.push(baris(AKUN.RETUR_PENJUALAN, nilai, 0));
      lines.push(baris(akunKasAtauBank(tunai), 0, nilai));
      if (hpp !== 0) {
        lines.push(baris(AKUN.PERSEDIAAN, hpp, 0));
        lines.push(baris(AKUN.HPP, 0, hpp));
      }
      entri.push({
        id: `retur-jual-${r.id}`,
        tanggal: r.tgl_retur,
        dokumen: r.no_retur || "Retur penjualan",
        keterangan: `Refund ${tunai ? "tunai" : "non-tunai"}`,
        sumber: "RETUR_PENJUALAN",
        baris: lines,
      });
    }
  } catch {
    // abaikan
  }

  // ── 3. Barang masuk AKTIF ────────────────────────────────────────────────
  try {
    const masuk = await fetchAllRows<{
      id: number;
      tgl_masuk: string;
      no_surat: string | null;
      total: number | null;
      total_cost: number | null;
      keterangan: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("barang_masuk")
        .select("id, tgl_masuk, no_surat, total, total_cost, keterangan")
        .eq("status", "AKTIF")
        .gte("tgl_masuk", start)
        .lte("tgl_masuk", end)
        .range(from, to)
    );

    for (const b of masuk) {
      const nilai = Number(b.total_cost ?? b.total ?? 0);
      if (nilai === 0) continue;
      entri.push({
        id: `masuk-${b.id}`,
        tanggal: b.tgl_masuk,
        dokumen: b.no_surat ? `Barang masuk ${b.no_surat}` : `Barang masuk #${b.id}`,
        keterangan:
          b.keterangan ||
          "Pembelian barang. Pembayaran belum tercatat di kas atau hutang.",
        sumber: "BARANG_MASUK",
        baris: [
          baris(AKUN.PERSEDIAAN, nilai, 0),
          baris(AKUN.PEMBELIAN_BELUM_TERCATAT, 0, nilai),
        ],
      });
    }
  } catch {
    // abaikan
  }

  // ── 4. Retur pembelian (refund masuk kas admin) ──────────────────────────
  try {
    const returBeli = await fetchAllRows<{
      id: string;
      no_retur: string | null;
      tgl_retur: string;
      total_nilai: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("retur_pembelian")
        .select("id, no_retur, tgl_retur, total_nilai")
        .gte("tgl_retur", start)
        .lte("tgl_retur", end)
        .range(from, to)
    );

    for (const r of returBeli) {
      const nilai = Number(r.total_nilai || 0);
      if (nilai === 0) continue;
      entri.push({
        id: `retur-beli-${r.id}`,
        tanggal: r.tgl_retur,
        dokumen: r.no_retur || "Retur pembelian",
        keterangan: "Refund retur pembelian ke kas",
        sumber: "RETUR_PEMBELIAN",
        baris: [
          baris(AKUN.KAS, nilai, 0),
          baris(AKUN.PERSEDIAAN, 0, nilai),
        ],
      });
    }
  } catch {
    // abaikan
  }

  // ── 5. Pengeluaran operasional AKTIF ─────────────────────────────────────
  try {
    const keluar = await fetchAllRows<{
      id: string;
      tanggal: string;
      nama_pengeluaran: string;
      jumlah: number | null;
      metode_bayar: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("pengeluaran")
        .select("id, tanggal, nama_pengeluaran, jumlah, metode_bayar")
        .eq("status", "AKTIF")
        .gte("tanggal", start)
        .lte("tanggal", end)
        .range(from, to)
    );

    for (const p of keluar) {
      const nilai = Number(p.jumlah || 0);
      const tunai = (p.metode_bayar || "Tunai") === "Tunai";
      entri.push({
        id: `beban-${p.id}`,
        tanggal: p.tanggal,
        dokumen: p.nama_pengeluaran || "Pengeluaran",
        keterangan: "Pengeluaran operasional",
        sumber: "PENGELUARAN",
        baris: [
          baris(AKUN.BEBAN_OPERASIONAL, nilai, 0),
          baris(akunKasAtauBank(tunai), 0, nilai),
        ],
      });
    }
  } catch {
    // abaikan
  }

  // ── 6. Top-up owner (penambahan modal) ───────────────────────────────────
  try {
    const topups = await fetchAllRows<{
      id: string;
      tanggal: string;
      jumlah: number | null;
      keterangan: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("kas_admin_topup")
        .select("id, tanggal, jumlah, keterangan")
        .gte("tanggal", start)
        .lte("tanggal", end)
        .range(from, to)
    );

    for (const t of topups) {
      const nilai = Number(t.jumlah || 0);
      if (nilai === 0) continue;
      entri.push({
        id: `topup-${t.id}`,
        tanggal: t.tanggal,
        dokumen: "Top-up owner",
        keterangan: t.keterangan || "Penambahan saldo kas admin",
        sumber: "TOPUP_MODAL",
        baris: [
          baris(AKUN.KAS, nilai, 0),
          baris(AKUN.MODAL, 0, nilai),
        ],
      });
    }
  } catch {
    // abaikan
  }

  // ── 7. Pendapatan di luar usaha AKTIF ────────────────────────────────────
  try {
    const pendapatan = await fetchAllRows<{
      id: string;
      tanggal: string;
      nama_pendapatan: string | null;
      jumlah: number | null;
      metode_bayar: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("pendapatan_lain")
        .select("id, tanggal, nama_pendapatan, jumlah, metode_bayar")
        .eq("status", "AKTIF")
        .gte("tanggal", start)
        .lte("tanggal", end)
        .range(from, to)
    );

    for (const p of pendapatan) {
      const nilai = Number(p.jumlah || 0);
      if (nilai === 0) continue;
      const tunai = (p.metode_bayar || "Tunai") === "Tunai";
      entri.push({
        id: `pendapatan-${p.id}`,
        tanggal: p.tanggal,
        dokumen: p.nama_pendapatan || "Pendapatan lain",
        keterangan: "Pendapatan di luar usaha",
        sumber: "PENDAPATAN_LAIN",
        baris: [
          baris(akunKasAtauBank(tunai), nilai, 0),
          baris(AKUN.PENDAPATAN_LAIN, 0, nilai),
        ],
      });
    }
  } catch {
    // abaikan
  }

  // Nama akun mengikuti master `akun` bila tersedia, agar perubahan nama
  // di halaman Daftar Akun ikut tampil di Buku Jurnal.
  try {
    const daftar = await getDaftarAkun(supabase);
    const namaMaster = new Map(daftar.map((a) => [a.kode, a.nama]));
    for (const e of entri) {
      for (const b of e.baris) {
        const namaBaru = namaMaster.get(b.akun_kode);
        if (namaBaru) b.akun_nama = namaBaru;
      }
    }
  } catch {
    // abaikan
  }

  entri.sort((a, b) => {
    const byDate = b.tanggal.localeCompare(a.tanggal);
    if (byDate !== 0) return byDate;
    return b.id.localeCompare(a.id);
  });

  return entri;
}

/** Ambil buku jurnal untuk tampilan (dibatasi `limit` entri terbaru). */
export async function getBukuJurnal(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string,
  opsi?: { limit?: number }
): Promise<BukuJurnalResult> {
  const start = validDate(startDate);
  const end = validDate(endDate);
  if (start > end) {
    throw new Error("Tanggal mulai tidak boleh lebih besar dari tanggal akhir");
  }

  const limit = opsi?.limit ?? 200;
  const semua = await bangunJurnal(supabase, start, end);
  const totalDebit = semua.reduce(
    (acc, e) => acc + e.baris.reduce((a, b) => a + b.debit, 0),
    0
  );
  const totalKredit = semua.reduce(
    (acc, e) => acc + e.baris.reduce((a, b) => a + b.kredit, 0),
    0
  );

  return {
    periode: { start, end },
    entri: semua.slice(0, limit),
    total_entri: semua.length,
    total_debit: totalDebit,
    total_kredit: totalKredit,
    terpotong: semua.length > limit,
    catatan: [
      "Buku Jurnal dihitung dari data transaksi. Jurnal tidak disimpan di database.",
      "Barang masuk dikreditkan ke akun 9002 Pembelian Belum Tercatat karena pembayaran pembelian belum tercatat di kas atau hutang.",
    ],
  };
}

/** Saldo debit/kredit per akun dari daftar entri. */
export function hitungSaldoAkun(entri: JurnalEntri[]): Map<string, SaldoAkun> {
  const map = new Map<string, SaldoAkun>();
  for (const e of entri) {
    for (const b of e.baris) {
      const cur = map.get(b.akun_kode) || { debit: 0, kredit: 0 };
      cur.debit += b.debit;
      cur.kredit += b.kredit;
      map.set(b.akun_kode, cur);
    }
  }
  return map;
}
