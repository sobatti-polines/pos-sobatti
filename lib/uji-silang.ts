import type { SupabaseClient } from "@supabase/supabase-js";
import { AKUN, getDaftarAkun, namaAkun } from "@/lib/akun";
import { generateNeraca } from "@/lib/neraca";
import { bangunJurnal, hitungSaldoAkun } from "@/lib/buku-jurnal";

/**
 * Uji silang: bandingkan saldo akun hasil Buku Jurnal turunan
 * (kumulatif sejak 2000-01-01 s/d tanggal laporan) dengan angka Neraca.
 * Hanya membaca. Tidak mengubah data.
 */

export type UjiSilangStatus = "COCOK" | "SELISIH" | "INFO";

export interface UjiSilangBaris {
  akun_kode: string;
  akun_nama: string;
  saldo_jurnal: number;
  saldo_neraca: number;
  selisih: number;
  status: UjiSilangStatus;
  catatan?: string;
}

export interface UjiSilangRingkasan {
  label: string;
  jurnal: number;
  neraca: number;
  selisih: number;
  status: UjiSilangStatus;
  catatan?: string;
}

export interface UjiSilangResult {
  tanggal: string;
  baris: UjiSilangBaris[];
  ringkasan: UjiSilangRingkasan[];
  cocok_semua: boolean;
  catatan: string[];
}

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

function aman(n: number) {
  return Math.round(n * 100) / 100;
}

function debitMinKredit(saldo: Map<string, { debit: number; kredit: number }>, kode: string) {
  const s = saldo.get(kode);
  return s ? s.debit - s.kredit : 0;
}

function kreditMinDebit(saldo: Map<string, { debit: number; kredit: number }>, kode: string) {
  const s = saldo.get(kode);
  return s ? s.kredit - s.debit : 0;
}

export async function getUjiSilang(
  supabase: SupabaseClient,
  date: string
): Promise<UjiSilangResult> {
  if (!POLA_TANGGAL.test(date)) {
    throw new Error("Tanggal laporan tidak valid");
  }

  const [neraca, entri, daftarAkun] = await Promise.all([
    generateNeraca(supabase, date),
    bangunJurnal(supabase, "2000-01-01", date),
    getDaftarAkun(supabase),
  ]);
  const saldo = hitungSaldoAkun(entri);
  const namaMaster = new Map(daftarAkun.map((a) => [a.kode, a.nama]));

  const cariBarisNeraca = (kode: string) => {
    const semua = [
      ...neraca.aset.lancar.baris,
      ...neraca.aset.tetap.baris,
      ...neraca.kewajiban.lancar.baris,
      ...neraca.kewajiban.jangka_panjang.baris,
      ...neraca.modal.baris,
    ];
    return semua.find((b) => b.kode === kode);
  };

  const baris: UjiSilangBaris[] = [];

  const tambahPerbandingan = (
    kodeAkun: string,
    kodeNeraca: string,
    saldoJurnal: number,
    mode: "COCOK" | "INFO",
    catatan?: string
  ) => {
    const saldoNeraca = Number(cariBarisNeraca(kodeNeraca)?.jumlah || 0);
    const selisih = aman(saldoJurnal - saldoNeraca);
    const status: UjiSilangStatus =
      Math.abs(selisih) < 1 ? "COCOK" : mode === "INFO" ? "INFO" : "SELISIH";
    baris.push({
      akun_kode: kodeAkun,
      akun_nama: namaMaster.get(kodeAkun) || namaAkun(kodeAkun),
      saldo_jurnal: aman(saldoJurnal),
      saldo_neraca: aman(saldoNeraca),
      selisih,
      status,
      catatan,
    });
  };

  tambahPerbandingan(
    AKUN.KAS,
    "kas",
    debitMinKredit(saldo, AKUN.KAS),
    "COCOK",
    "Kas kasir + kas admin menurut Neraca"
  );
  tambahPerbandingan(
    AKUN.BANK,
    "bank",
    debitMinKredit(saldo, AKUN.BANK),
    "COCOK",
    "Penjualan non-tunai, pendapatan non-tunai, retur, dan pengeluaran non-tunai"
  );
  tambahPerbandingan(
    AKUN.PERSEDIAAN,
    "persediaan",
    debitMinKredit(saldo, AKUN.PERSEDIAAN),
    "INFO",
    "Persediaan di Neraca memakai nilai AVCO (RPC). Selisih bisa berasal dari saldo awal, penyesuaian opname, dan barang masuk bernilai Rp 0."
  );
  tambahPerbandingan(
    AKUN.HUTANG_PAJAK,
    "hutang_pajak",
    kreditMinDebit(saldo, AKUN.HUTANG_PAJAK),
    "INFO",
    "Saldo Neraca termasuk kewajiban pajak manual dari data Kewajiban."
  );
  tambahPerbandingan(
    AKUN.MODAL,
    "modal",
    kreditMinDebit(saldo, AKUN.MODAL),
    "INFO",
    `Jurnal hanya memuat top-up owner. Modal awal (manual) Rp ${neraca.informasi_tambahan.modal_awal.toLocaleString(
      "id-ID"
    )} tidak masuk jurnal.`
  );

  // Laba bersih menurut jurnal = pendapatan - HPP - beban.
  const pendapatanJurnal =
    kreditMinDebit(saldo, AKUN.PENJUALAN) +
    kreditMinDebit(saldo, AKUN.PENDAPATAN_LAIN) -
    debitMinKredit(saldo, AKUN.RETUR_PENJUALAN) -
    debitMinKredit(saldo, AKUN.DISKON_PENJUALAN);
  const hppJurnal = debitMinKredit(saldo, AKUN.HPP);
  const bebanJurnal = debitMinKredit(saldo, AKUN.BEBAN_OPERASIONAL);
  const labaJurnal = aman(pendapatanJurnal - hppJurnal - bebanJurnal);

  const labaNeraca = aman(
    neraca.modal.baris
      .filter((b) =>
        ["laba_ditahan", "laba_tahun_lalu", "laba_bulan_berjalan"].includes(
          b.kode
        )
      )
      .reduce((acc, b) => acc + b.jumlah, 0)
  );
  const selisihLaba = aman(labaJurnal - labaNeraca);

  const ringkasan: UjiSilangRingkasan[] = [
    {
      label: "Laba bersih menurut Jurnal",
      jurnal: labaJurnal,
      neraca: labaNeraca,
      selisih: selisihLaba,
      status: Math.abs(selisihLaba) < 1 ? "COCOK" : "SELISIH",
      catatan:
        "Dibandingkan dengan jumlah Saldo Laba Ditahan + Laba Tahun Ini s/d Bulan Lalu + Laba Bulan Berjalan di Neraca.",
    },
  ];

  const cocokSemua = [...baris, ...ringkasan].every(
    (b) => b.status !== "SELISIH"
  );

  return {
    tanggal: date,
    baris,
    ringkasan,
    cocok_semua: cocokSemua,
    catatan: [
      "Uji silang hanya membaca data. Tidak ada angka yang diubah.",
      "Akun manual (Aset Tetap, Kewajiban, Saldo Awal, Modal Awal) tidak masuk jurnal, jadi tidak diuji di sini.",
      "Bila ada selisih, lihat Panel Diagnosa di halaman Neraca untuk daftar penyebab.",
    ],
  };
}
