import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Daftar akun (COA) sebagai data referensi saja.
 * Tidak ada posting otomatis ke tabel jurnal. Buku Jurnal dihitung dari
 * data operasional memakai kode akun di bawah (satu tempat pemetaan).
 */

export type KelompokAkun =
  | "ASET_LANCAR"
  | "ASET_TETAP"
  | "KEWAJIBAN_LANCAR"
  | "KEWAJIBAN_JANGKA_PANJANG"
  | "EKUITAS"
  | "PENDAPATAN"
  | "HPP"
  | "BEBAN"
  | "LAINNYA";

export type SaldoNormal = "DEBIT" | "KREDIT";

export interface Akun {
  kode: string;
  nama: string;
  kelompok: KelompokAkun;
  saldo_normal: SaldoNormal;
  urutan: number;
  keterangan?: string | null;
}

export const KELOMPOK_AKUN_LABEL: Record<KelompokAkun, string> = {
  ASET_LANCAR: "Aset Lancar",
  ASET_TETAP: "Aset Tetap",
  KEWAJIBAN_LANCAR: "Kewajiban Lancar",
  KEWAJIBAN_JANGKA_PANJANG: "Kewajiban Jangka Panjang",
  EKUITAS: "Ekuitas",
  PENDAPATAN: "Pendapatan",
  HPP: "Harga Pokok Penjualan",
  BEBAN: "Beban",
  LAINNYA: "Akun Sementara / Belum Tercatat",
};

export const URUTAN_KELOMPOK: KelompokAkun[] = [
  "ASET_LANCAR",
  "ASET_TETAP",
  "KEWAJIBAN_LANCAR",
  "KEWAJIBAN_JANGKA_PANJANG",
  "EKUITAS",
  "PENDAPATAN",
  "HPP",
  "BEBAN",
  "LAINNYA",
];

/** Kode akun yang dipakai aturan pemetaan dan laporan. */
export const AKUN = {
  KAS: "1001",
  BANK: "1002",
  PIUTANG_USAHA: "1101",
  PIUTANG_LAIN: "1102",
  PERSEDIAAN: "1103",
  PAJAK_DIBAYAR_DIMUKA: "1104",
  BIAYA_DIBAYAR_DIMUKA: "1105",
  TANAH: "1201",
  BANGUNAN: "1202",
  PERLENGKAPAN: "1203",
  KENDARAAN: "1204",
  AKUMULASI_PENYUSUTAN: "1205",
  HUTANG_BANK: "2001",
  HUTANG_USAHA: "2002",
  HUTANG_PAJAK: "2003",
  HUTANG_LAINNYA: "2004",
  HUTANG_JANGKA_PANJANG: "2101",
  MODAL: "3001",
  LABA_DITAHAN: "3002",
  LABA_TAHUN_LALU: "3003",
  LABA_BULAN_BERJALAN: "3004",
  PENJUALAN: "4001",
  RETUR_PENJUALAN: "4002",
  DISKON_PENJUALAN: "4003",
  PENDAPATAN_LAIN: "4101",
  HPP: "5001",
  BEBAN_OPERASIONAL: "6001",
  SELISIH_PEMBULATAN: "9001",
  PEMBELIAN_BELUM_TERCATAT: "9002",
} as const;

export const DAFTAR_AKUN: Akun[] = [
  { kode: AKUN.KAS, nama: "Kas", kelompok: "ASET_LANCAR", saldo_normal: "DEBIT", urutan: 10, keterangan: "Kas kasir (laci) + kas admin (operasional)" },
  { kode: AKUN.BANK, nama: "Bank", kelompok: "ASET_LANCAR", saldo_normal: "DEBIT", urutan: 20, keterangan: "Penjualan non-tunai dan transaksi bank/QRIS" },
  { kode: AKUN.PIUTANG_USAHA, nama: "Piutang Usaha", kelompok: "ASET_LANCAR", saldo_normal: "DEBIT", urutan: 30, keterangan: "Fitur piutang sudah dihapus" },
  { kode: AKUN.PIUTANG_LAIN, nama: "Piutang Lain-Lain", kelompok: "ASET_LANCAR", saldo_normal: "DEBIT", urutan: 40, keterangan: "Dari Saldo Awal" },
  { kode: AKUN.PERSEDIAAN, nama: "Persediaan Barang Jadi", kelompok: "ASET_LANCAR", saldo_normal: "DEBIT", urutan: 50, keterangan: "Dinilai dengan AVCO" },
  { kode: AKUN.PAJAK_DIBAYAR_DIMUKA, nama: "Pajak Dibayar Dimuka", kelompok: "ASET_LANCAR", saldo_normal: "DEBIT", urutan: 60, keterangan: "Dari Saldo Awal" },
  { kode: AKUN.BIAYA_DIBAYAR_DIMUKA, nama: "Biaya Dibayar Dimuka", kelompok: "ASET_LANCAR", saldo_normal: "DEBIT", urutan: 70, keterangan: "Dari Saldo Awal" },

  { kode: AKUN.TANAH, nama: "Tanah", kelompok: "ASET_TETAP", saldo_normal: "DEBIT", urutan: 110, keterangan: "Dari Aset Tetap / Saldo Awal" },
  { kode: AKUN.BANGUNAN, nama: "Bangunan", kelompok: "ASET_TETAP", saldo_normal: "DEBIT", urutan: 120, keterangan: "Dari Aset Tetap / Saldo Awal" },
  { kode: AKUN.PERLENGKAPAN, nama: "Perlengkapan Kantor", kelompok: "ASET_TETAP", saldo_normal: "DEBIT", urutan: 130, keterangan: "Dari Aset Tetap / Saldo Awal" },
  { kode: AKUN.KENDARAAN, nama: "Kendaraan", kelompok: "ASET_TETAP", saldo_normal: "DEBIT", urutan: 140, keterangan: "Dari Aset Tetap / Saldo Awal" },
  { kode: AKUN.AKUMULASI_PENYUSUTAN, nama: "Akumulasi Penyusutan", kelompok: "ASET_TETAP", saldo_normal: "KREDIT", urutan: 150, keterangan: "Angka manual dari Aset Tetap" },

  { kode: AKUN.HUTANG_BANK, nama: "Hutang Bank", kelompok: "KEWAJIBAN_LANCAR", saldo_normal: "KREDIT", urutan: 210, keterangan: "Dari data Kewajiban" },
  { kode: AKUN.HUTANG_USAHA, nama: "Hutang Usaha", kelompok: "KEWAJIBAN_LANCAR", saldo_normal: "KREDIT", urutan: 220, keterangan: "Dari data Kewajiban" },
  { kode: AKUN.HUTANG_PAJAK, nama: "Hutang Pajak", kelompok: "KEWAJIBAN_LANCAR", saldo_normal: "KREDIT", urutan: 230, keterangan: "Akumulasi pajak penjualan + kewajiban pajak manual" },
  { kode: AKUN.HUTANG_LAINNYA, nama: "Hutang Lain-Lain", kelompok: "KEWAJIBAN_LANCAR", saldo_normal: "KREDIT", urutan: 240, keterangan: "Dari data Kewajiban" },
  { kode: AKUN.HUTANG_JANGKA_PANJANG, nama: "Hutang Jangka Panjang", kelompok: "KEWAJIBAN_JANGKA_PANJANG", saldo_normal: "KREDIT", urutan: 250, keterangan: "Dari data Kewajiban" },

  { kode: AKUN.MODAL, nama: "Modal", kelompok: "EKUITAS", saldo_normal: "KREDIT", urutan: 310, keterangan: "Modal awal + top-up owner" },
  { kode: AKUN.LABA_DITAHAN, nama: "Saldo Laba Ditahan", kelompok: "EKUITAS", saldo_normal: "KREDIT", urutan: 320, keterangan: "Laba sebelum tahun buku berjalan" },
  { kode: AKUN.LABA_TAHUN_LALU, nama: "Laba Tahun Ini s/d Bulan Lalu", kelompok: "EKUITAS", saldo_normal: "KREDIT", urutan: 330, keterangan: "1 Januari s/d akhir bulan lalu" },
  { kode: AKUN.LABA_BULAN_BERJALAN, nama: "Laba Bulan Berjalan", kelompok: "EKUITAS", saldo_normal: "KREDIT", urutan: 340, keterangan: "Awal bulan s/d tanggal laporan" },

  { kode: AKUN.PENJUALAN, nama: "Penjualan", kelompok: "PENDAPATAN", saldo_normal: "KREDIT", urutan: 410, keterangan: "Penjualan kotor (subtotal)" },
  { kode: AKUN.RETUR_PENJUALAN, nama: "Retur Penjualan", kelompok: "PENDAPATAN", saldo_normal: "DEBIT", urutan: 420, keterangan: "Pengurang penjualan" },
  { kode: AKUN.DISKON_PENJUALAN, nama: "Diskon Penjualan", kelompok: "PENDAPATAN", saldo_normal: "DEBIT", urutan: 430, keterangan: "Pengurang penjualan" },
  { kode: AKUN.PENDAPATAN_LAIN, nama: "Pendapatan di Luar Usaha", kelompok: "PENDAPATAN", saldo_normal: "KREDIT", urutan: 440, keterangan: "Pendapatan lain" },

  { kode: AKUN.HPP, nama: "Harga Pokok Penjualan", kelompok: "HPP", saldo_normal: "DEBIT", urutan: 510, keterangan: "HPP AVCO - HPP retur" },

  { kode: AKUN.BEBAN_OPERASIONAL, nama: "Beban Operasional", kelompok: "BEBAN", saldo_normal: "DEBIT", urutan: 610, keterangan: "Pengeluaran operasional AKTIF" },

  { kode: AKUN.SELISIH_PEMBULATAN, nama: "Selisih Pembulatan", kelompok: "LAINNYA", saldo_normal: "DEBIT", urutan: 910, keterangan: "Selisih uang diterima vs nilai transaksi" },
  { kode: AKUN.PEMBELIAN_BELUM_TERCATAT, nama: "Pembelian Belum Tercatat", kelompok: "LAINNYA", saldo_normal: "KREDIT", urutan: 920, keterangan: "Barang masuk yang pembayarannya belum tercatat di kas atau hutang" },
];

export function namaAkun(kode: string): string {
  return DAFTAR_AKUN.find((a) => a.kode === kode)?.nama || kode;
}

/** Ambil COA dari tabel `akun`; bila migration belum diterapkan, pakai daftar bawaan. */
export async function getDaftarAkun(supabase: SupabaseClient): Promise<Akun[]> {
  try {
    const { data, error } = await supabase
      .from("akun")
      .select("kode, nama, kelompok, saldo_normal, urutan, keterangan")
      .eq("aktif", true)
      .order("urutan", { ascending: true })
      .order("kode", { ascending: true });
    if (!error && data && data.length > 0) {
      return data as Akun[];
    }
  } catch {
    // tabel `akun` belum ada
  }
  return DAFTAR_AKUN;
}
