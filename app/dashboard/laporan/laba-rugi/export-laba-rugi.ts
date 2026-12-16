import type { LabaRugiReport } from "@/lib/laporan-laba-rugi";
import {
  exportToCSV,
  exportToExcel,
  exportToPDF,
} from "@/lib/export-utils";

export const LABA_RUGI_HEADERS = [
  "Keterangan",
  "Bulan Ini",
  "Akumulasi s/d Bulan Ini",
];

export const NAMA_BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

export type LabaRugiRowKind =
  | "group"
  | "item"
  | "subtotal"
  | "total"
  | "grand";

export interface LabaRugiRow {
  keterangan: string;
  bulanIni: number;
  akumulasi: number;
  kind: LabaRugiRowKind;
}

function formatIDR(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

/**
 * Baris laporan yang dipakai bersama oleh tampilan layar dan export.
 * Kolom angka: Bulan Ini dan Akumulasi s/d Bulan Ini.
 */
export function buildRowsLabaRugi(data: LabaRugiReport): LabaRugiRow[] {
  const rows: LabaRugiRow[] = [];
  const per = data;
  const akum = data.akumulasi;

  rows.push({ keterangan: "PENJUALAN", bulanIni: 0, akumulasi: 0, kind: "group" });
  rows.push({
    keterangan: "Penjualan Barang Dagangan",
    bulanIni: per.pendapatan.penjualan_kotor,
    akumulasi: akum.pendapatan.penjualan_kotor,
    kind: "item",
  });
  rows.push({
    keterangan: "Retur Penjualan",
    bulanIni: per.pendapatan.retur_penjualan,
    akumulasi: akum.pendapatan.retur_penjualan,
    kind: "item",
  });
  rows.push({
    keterangan: "Diskon Penjualan",
    bulanIni: per.pendapatan.diskon,
    akumulasi: akum.pendapatan.diskon,
    kind: "item",
  });
  rows.push({
    keterangan: "JUMLAH PENJUALAN",
    bulanIni: per.pendapatan.pendapatan_bersih,
    akumulasi: akum.pendapatan.pendapatan_bersih,
    kind: "subtotal",
  });

  rows.push({
    keterangan: "HARGA POKOK PENJUALAN",
    bulanIni: 0,
    akumulasi: 0,
    kind: "group",
  });
  rows.push({
    keterangan: "HPP Barang Dagangan",
    bulanIni: per.biaya.hpp,
    akumulasi: akum.biaya.hpp,
    kind: "item",
  });
  rows.push({
    keterangan: "JUMLAH HARGA POKOK PENJUALAN",
    bulanIni: per.biaya.hpp,
    akumulasi: akum.biaya.hpp,
    kind: "subtotal",
  });

  rows.push({
    keterangan: "LABA KOTOR",
    bulanIni: per.hasil.laba_kotor,
    akumulasi: akum.hasil.laba_kotor,
    kind: "total",
  });

  rows.push({ keterangan: "BIAYA USAHA", bulanIni: 0, akumulasi: 0, kind: "group" });

  // Gabungkan kategori beban dari kedua periode agar baris tetap sejajar.
  const bebanMap = new Map<
    string,
    { nama: string; kelompok: string; bulanIni: number; akumulasi: number }
  >();
  for (const b of per.biaya.beban) {
    const key = `${b.kelompok}::${b.nama}`;
    bebanMap.set(key, {
      nama: b.nama,
      kelompok: b.kelompok,
      bulanIni: b.jumlah,
      akumulasi: 0,
    });
  }
  for (const b of akum.biaya.beban) {
    const key = `${b.kelompok}::${b.nama}`;
    const existing = bebanMap.get(key);
    if (existing) {
      existing.akumulasi = b.jumlah;
    } else {
      bebanMap.set(key, {
        nama: b.nama,
        kelompok: b.kelompok,
        bulanIni: 0,
        akumulasi: b.jumlah,
      });
    }
  }
  const bebanRows = Array.from(bebanMap.values()).sort((a, b) => {
    const byKelompok = a.kelompok.localeCompare(b.kelompok, "id");
    if (byKelompok !== 0) return byKelompok;
    return a.nama.localeCompare(b.nama, "id");
  });
  for (const b of bebanRows) {
    rows.push({
      keterangan: b.nama,
      bulanIni: b.bulanIni,
      akumulasi: b.akumulasi,
      kind: "item",
    });
  }
  rows.push({
    keterangan: "JUMLAH BIAYA USAHA",
    bulanIni: per.biaya.total_beban_operasional,
    akumulasi: akum.biaya.total_beban_operasional,
    kind: "subtotal",
  });

  rows.push({
    keterangan: "PENDAPATAN DI LUAR USAHA",
    bulanIni: per.pendapatan_lain,
    akumulasi: akum.pendapatan_lain,
    kind: "item",
  });

  rows.push({
    keterangan: "LABA BERSIH USAHA",
    bulanIni: per.hasil.laba_bersih,
    akumulasi: akum.hasil.laba_bersih,
    kind: "grand",
  });

  return rows;
}

function fileBase(data: LabaRugiReport) {
  const bulan = String(data.periode.bulan).padStart(2, "0");
  return `laba-rugi-${data.periode.tahun}-${bulan}`;
}

function judulLaporan(storeName: string) {
  return `Laporan Laba Rugi - ${storeName || "Putra Logam Kencana"}`;
}

function periodeLabel(data: LabaRugiReport) {
  const namaBulan = NAMA_BULAN[data.periode.bulan - 1] ?? "";
  return `Periode ${namaBulan} ${data.periode.tahun} | Akumulasi s/d ${namaBulan} ${data.periode.tahun}`;
}

export async function exportLabaRugiCSV(data: LabaRugiReport) {
  const rows = buildRowsLabaRugi(data).map((r) => [
    r.keterangan,
    r.bulanIni,
    r.akumulasi,
  ]);
  await exportToCSV(fileBase(data), LABA_RUGI_HEADERS, rows);
}

export async function exportLabaRugiExcel(data: LabaRugiReport) {
  const rows = buildRowsLabaRugi(data).map((r) => [
    r.keterangan,
    r.bulanIni,
    r.akumulasi,
  ]);
  await exportToExcel(
    fileBase(data),
    LABA_RUGI_HEADERS,
    rows,
    `Laba Rugi ${NAMA_BULAN[data.periode.bulan - 1] ?? ""} ${data.periode.tahun}`
  );
}

export async function exportLabaRugiPDF(
  data: LabaRugiReport,
  storeName: string
) {
  const rows = buildRowsLabaRugi(data).map((r) => [
    r.keterangan,
    r.kind === "group" ? "" : formatIDR(r.bulanIni),
    r.kind === "group" ? "" : formatIDR(r.akumulasi),
  ]);
  await exportToPDF(
    fileBase(data),
    judulLaporan(storeName),
    LABA_RUGI_HEADERS,
    rows,
    {
      subtitle: periodeLabel(data),
      footer: `Dicetak dari POS ${storeName || "Putra Logam Kencana"}`,
    }
  );
}
