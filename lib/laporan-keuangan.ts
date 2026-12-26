import { SupabaseClient } from "@supabase/supabase-js";
import { format, subDays } from "date-fns";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import {
  susunLaporanLabaRugi,
  type LabaRugiReport,
} from "@/lib/laporan-laba-rugi";

/**
 * Pembungkus tipis untuk laporan laba rugi. Rumus dan query ada di
 * `lib/laporan-laba-rugi.ts` agar pemanggil lama tetap berjalan.
 */
export async function generateLabaRugi(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string,
  opsi?: { akumulasiStart?: string }
): Promise<LabaRugiReport> {
  return susunLaporanLabaRugi(supabase, startDate, endDate, opsi);
}

// ─── Helper agregasi Kas (K1-03) ─────────────────────────────────────────────

async function getTunaiId(supabase: SupabaseClient) {
  const { data } = await supabase
    .from("metode_bayar")
    .select("id")
    .eq("nama", "Tunai")
    .maybeSingle();
  return data?.id ?? null;
}

// Kas Kasir (laci) = Σ penjualan tunai neto (bayar − kembali) kumulatif ≤ date.
// Uang awal (float) tidak dihitung sebagai kas usaha di Neraca — float adalah
// uang kembalian milik owner yang tetap berada di laci (dijelaskan di CaLK).
export async function getKasKasir(supabase: SupabaseClient, dateStr: string) {
  const tunaiId = await getTunaiId(supabase);
  if (tunaiId == null) return 0;

  const end = `${dateStr}T23:59:59+07:00`;
  const sales = await fetchAllRows(supabase, (db, from, to) =>
    db
      .from("transaksi_keluar")
      .select("bayar, kembali")
      .eq("status", "berhasil")
      .eq("id_metode_bayar", tunaiId)
      .lte("tgl_transaksi", end)
      .range(from, to)
  );

  return (sales || []).reduce(
    (acc, s) => acc + (Number(s.bayar) - Number(s.kembali)),
    0
  );
}

// Kas Admin (operasional owner) = Σ topup + Σ refund retur pembelian
// − Σ pengeluaran Tunai AKTIF (kumulatif ≤ date).
// Saldo berjalan (rollover): penambahan saldo hanya saat admin meminta ke owner.
export async function getKasAdmin(supabase: SupabaseClient, dateStr: string) {
  // MASUK: penambahan saldo (topup) dari owner
  let topupTotal = 0;
  try {
    const topups = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("kas_admin_topup")
        .select("jumlah")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
    topupTotal = (topups || []).reduce(
      (acc, r) => acc + Number(r.jumlah || 0),
      0
    );
  } catch {
    topupTotal = 0;
  }

  // MASUK: refund retur pembelian (uang kembali ke kas operasional)
  const returs = await fetchAllRows(supabase, (db, from, to) =>
    db
      .from("retur_pembelian")
      .select("total_nilai")
      .lte("tgl_retur", dateStr)
      .range(from, to)
  );
  const returTotal = (returs || []).reduce(
    (acc, r) => acc + Number(r.total_nilai || 0),
    0
  );

  // MASUK: pendapatan di luar usaha Tunai AKTIF
  let pendapatanTunaiTotal = 0;
  try {
    const pendapatan = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("pendapatan_lain")
        .select("jumlah")
        .eq("status", "AKTIF")
        .eq("metode_bayar", "Tunai")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
    pendapatanTunaiTotal = (pendapatan || []).reduce(
      (acc, r) => acc + Number(r.jumlah || 0),
      0
    );
  } catch {
    pendapatanTunaiTotal = 0;
  }

  // KELUAR: refund retur penjualan Tunai AKTIF (dari Kas Admin)
  let returPenjualanTunaiTotal = 0;
  try {
    const returJual = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("retur_penjualan")
        .select("total_nilai")
        .eq("status", "AKTIF")
        .eq("metode_refund", "Tunai")
        .lte("tgl_retur", dateStr)
        .range(from, to)
    );
    returPenjualanTunaiTotal = (returJual || []).reduce(
      (acc, r) => acc + Number(r.total_nilai || 0),
      0
    );
  } catch {
    returPenjualanTunaiTotal = 0;
  }

  // KELUAR: pengeluaran operasional Tunai AKTIF
  const pengeluaranTotal = await sumPengeluaranTunai(supabase, null, dateStr);

  return (
    topupTotal +
    returTotal +
    pendapatanTunaiTotal -
    returPenjualanTunaiTotal -
    pengeluaranTotal
  );
}

export async function getKasBankNonTunai(supabase: SupabaseClient, dateStr: string) {
  // Kas Bank/QRIS = Σ total penjualan non-tunai sampai tanggal laporan
  const tunaiId = await getTunaiId(supabase);
  if (tunaiId == null) return 0;

  const end = `${dateStr}T23:59:59+07:00`;
  const sales = await fetchAllRows(supabase, (db, from, to) =>
    db
      .from("transaksi_keluar")
      .select("total")
      .eq("status", "berhasil")
      .neq("id_metode_bayar", tunaiId)
      .lte("tgl_transaksi", end)
      .range(from, to)
  );

  let bankTotal = (sales || []).reduce(
    (acc, s) => acc + Number(s.total || 0),
    0
  );

  // Pendapatan di luar usaha non-tunai menambah Kas Bank/QRIS
  try {
    const pendapatan = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("pendapatan_lain")
        .select("jumlah")
        .eq("status", "AKTIF")
        .neq("metode_bayar", "Tunai")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
    bankTotal += (pendapatan || []).reduce(
      (acc, r) => acc + Number(r.jumlah || 0),
      0
    );
  } catch {
    // abaikan bila tabel belum tersedia
  }

  // Refund retur penjualan non-tunai mengurangi Kas Bank/QRIS
  try {
    const returJual = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("retur_penjualan")
        .select("total_nilai")
        .eq("status", "AKTIF")
        .neq("metode_refund", "Tunai")
        .lte("tgl_retur", dateStr)
        .range(from, to)
    );
    bankTotal -= (returJual || []).reduce(
      (acc, r) => acc + Number(r.total_nilai || 0),
      0
    );
  } catch {
    // abaikan bila tabel belum tersedia
  }

  // Pengeluaran operasional non-tunai (Transfer/QRIS) mengurangi Kas Bank/QRIS
  bankTotal -= await sumPengeluaranNonTunai(supabase, dateStr);

  return bankTotal;
}

// Helper agregasi pengeluaran operasional metode Tunai (dipakai di K2-07 & K2-08).
// Dibungkus try/catch agar aman bila tabel `pengeluaran` belum ada (Fase B belum dijalankan).
async function sumPengeluaranTunai(
  supabase: SupabaseClient,
  startDate: string | null,
  endDate: string
) {
  try {
    const query = supabase
      .from("pengeluaran")
      .select("jumlah")
      .eq("status", "AKTIF")
      .eq("metode_bayar", "Tunai")
      .lte("tanggal", endDate);
    if (startDate) query.gte("tanggal", startDate);
    const data = await fetchAllRows(supabase, (db, from, to) =>
      query.range(from, to)
    );
    return (data || []).reduce((acc, p) => acc + Number(p.jumlah || 0), 0);
  } catch {
    return 0;
  }
}

async function sumPengeluaranNonTunai(
  supabase: SupabaseClient,
  endDate: string
) {
  try {
    const query = supabase
      .from("pengeluaran")
      .select("jumlah")
      .eq("status", "AKTIF")
      .neq("metode_bayar", "Tunai")
      .lte("tanggal", endDate);
    const data = await fetchAllRows(supabase, (db, from, to) =>
      query.range(from, to)
    );
    return (data || []).reduce((acc, p) => acc + Number(p.jumlah || 0), 0);
  } catch {
    return 0;
  }
}

// ─── K2-08: Laporan Arus Kas ─────────────────────────────────────────────────

export async function generateArusKas(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string
) {
  const start = `${startDate}T00:00:00+07:00`;
  const end = `${endDate}T23:59:59+07:00`;

  // Kas awal = Kas Kasir (laci) + Kas Admin pada akhir hari sebelum periode
  const dayBeforeStart = format(subDays(new Date(startDate), 1), "yyyy-MM-dd");
  const kasKasirAwal = await getKasKasir(supabase, dayBeforeStart);
  const kasAdminAwal = await getKasAdmin(supabase, dayBeforeStart);
  const saldoAwal = kasKasirAwal + kasAdminAwal;

  // ── Penerimaan ──
  const tunaiId = await getTunaiId(supabase);

  let penerimaanPenjualan = 0;
  if (tunaiId != null) {
    const sales = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("transaksi_keluar")
        .select("bayar, kembali")
      .eq("status", "berhasil")
        .eq("id_metode_bayar", tunaiId)
        .gte("tgl_transaksi", start)
        .lte("tgl_transaksi", end)
        .range(from, to)
    );
    penerimaanPenjualan = (sales || []).reduce(
      (acc, s) => acc + (Number(s.bayar) - Number(s.kembali)),
      0
    );
  }

  const returRefunds = await fetchAllRows(supabase, (db, from, to) =>
    db
      .from("retur_pembelian")
      .select("total_nilai")
      .gte("tgl_retur", startDate)
      .lte("tgl_retur", endDate)
      .range(from, to)
  );
  const penerimaanRetur = (returRefunds || []).reduce(
    (acc, r) => acc + Number(r.total_nilai || 0),
    0
  );

  // Penerimaan pendapatan di luar usaha Tunai
  let penerimaanPendapatanLain = 0;
  try {
    const pendapatan = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("pendapatan_lain")
        .select("jumlah")
        .eq("status", "AKTIF")
        .eq("metode_bayar", "Tunai")
        .gte("tanggal", startDate)
        .lte("tanggal", endDate)
        .range(from, to)
    );
    penerimaanPendapatanLain = (pendapatan || []).reduce(
      (acc, r) => acc + Number(r.jumlah || 0),
      0
    );
  } catch {
    penerimaanPendapatanLain = 0;
  }

  // ── Pembayaran ──
  // Pembelian barang TIDAK dipantau kas (dibayar langsung oleh owner di luar kas)
  const pembayaranPembelian = 0;
  const pembayaranPengeluaran = await sumPengeluaranTunai(supabase, startDate, endDate);

  // Refund retur penjualan Tunai (dari Kas Admin)
  let pembayaranReturPenjualan = 0;
  try {
    const returJual = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("retur_penjualan")
        .select("total_nilai")
        .eq("status", "AKTIF")
        .eq("metode_refund", "Tunai")
        .gte("tgl_retur", startDate)
        .lte("tgl_retur", endDate)
        .range(from, to)
    );
    pembayaranReturPenjualan = (returJual || []).reduce(
      (acc, r) => acc + Number(r.total_nilai || 0),
      0
    );
  } catch {
    pembayaranReturPenjualan = 0;
  }

  const totalPenerimaan =
    penerimaanPenjualan + penerimaanRetur + penerimaanPendapatanLain;
  const totalPembayaran =
    pembayaranPembelian + pembayaranPengeluaran + pembayaranReturPenjualan;
  const kasBersihOperasi = totalPenerimaan - totalPembayaran;

  // ── Pendanaan: penambahan saldo kas admin dari owner ──
  let topupTotal = 0;
  try {
    const topups = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("kas_admin_topup")
        .select("jumlah")
        .gte("tanggal", startDate)
        .lte("tanggal", endDate)
        .range(from, to)
    );
    topupTotal = (topups || []).reduce(
      (acc, r) => acc + Number(r.jumlah || 0),
      0
    );
  } catch {
    topupTotal = 0;
  }

  const totalPendanaan = topupTotal;
  const saldoAkhir = saldoAwal + kasBersihOperasi + totalPendanaan;

  // Cross-check dengan kas sistem (Kas Kasir + Kas Admin) di akhir periode
  const kasKasirAkhir = await getKasKasir(supabase, endDate);
  const kasAdminAkhir = await getKasAdmin(supabase, endDate);
  const saldoAkhirSistem = kasKasirAkhir + kasAdminAkhir;
  const selisihArusKas = saldoAkhir - saldoAkhirSistem;

  return {
    periode: {
      start: startDate,
      end: endDate,
    },
    kas_awal: {
      saldo_awal: saldoAwal,
    },
    arus_operasi: {
      penerimaan_penjualan_tunai: penerimaanPenjualan,
      penerimaan_retur: penerimaanRetur,
      penerimaan_pendapatan_lain: penerimaanPendapatanLain,
      total_penerimaan: totalPenerimaan,
      pembayaran_pembelian: pembayaranPembelian,
      pembayaran_pengeluaran: pembayaranPengeluaran,
      pembayaran_retur_penjualan: pembayaranReturPenjualan,
      total_pembayaran: totalPembayaran,
      kas_bersih_operasi: kasBersihOperasi,
    },
    arus_investasi: {
      total: 0,
    },
    arus_pendanaan: {
      total: totalPendanaan,
      penambahan_kas_admin: topupTotal,
    },
    kas_akhir: {
      saldo_akhir: saldoAkhir,
    },
    konsistensi: {
      saldo_akhir_sistem: saldoAkhirSistem,
      selisih_arus_kas: selisihArusKas,
    },
  };
}
