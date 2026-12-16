import { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export interface BebanKategoriItem {
  nama: string;
  kelompok: string;
  jumlah: number;
}

export interface HppKosongInfo {
  jumlah_item: number;
  jumlah_transaksi: number;
}

export interface LabaRugiBagian {
  pendapatan: {
    penjualan_kotor: number;
    retur_penjualan: number;
    diskon: number;
    pendapatan_bersih: number;
  };
  biaya: {
    hpp: number;
    beban: BebanKategoriItem[];
    total_beban_operasional: number;
  };
  hasil: {
    laba_kotor: number;
    beban_operasional: number;
    laba_bersih: number;
  };
  hpp_kosong: HppKosongInfo;
  pendapatan_lain: number;
}

export interface LabaRugiAkumulasi extends LabaRugiBagian {
  periode: {
    start: string;
    end: string;
  };
}

export interface LabaRugiReport extends LabaRugiBagian {
  periode: {
    start: string;
    end: string;
    bulan: number;
    tahun: number;
  };
  retur_penjualan: number;
  retur_tersedia: boolean;
  pendapatan_lain_tersedia: boolean;
  informasi_tambahan: {
    selisih_kas: number;
  };
  akumulasi: LabaRugiAkumulasi;
}

/**
 * Hitung laba rugi satu periode (perpetual AVCO):
 * pendapatan bersih = penjualan kotor - diskon - retur penjualan
 * HPP bersih = HPP penjualan - HPP barang yang diretur
 * laba kotor = pendapatan bersih - HPP bersih
 * laba bersih = laba kotor - total beban operasional + pendapatan di luar usaha
 */
export async function hitungLabaRugi(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string
): Promise<LabaRugiBagian> {
  // tgl_transaksi is stored in UTC; use WIB (+07:00) day boundaries.
  const start = `${startDate}T00:00:00+07:00`;
  const end = `${endDate}T23:59:59+07:00`;

  // 1. Penjualan berhasil pada periode
  const sales = await fetchAllRows<{
    id: number;
    subtotal: number | null;
    diskon_nominal: number | null;
    total_hpp: number | null;
  }>(supabase, (db, from, to) =>
    db
      .from("transaksi_keluar")
      .select("id, subtotal, diskon_nominal, total_hpp")
      .eq("status", "berhasil")
      .gte("tgl_transaksi", start)
      .lte("tgl_transaksi", end)
      .range(from, to)
  ).catch((salesErr) => {
    console.error("Failed to fetch sales for P&L:", salesErr);
    throw new Error("Terjadi kesalahan saat mengambil data penjualan");
  });

  const summary = (sales || []).reduce(
    (acc, s) => {
      acc.penjualan_kotor += Number(s.subtotal || 0);
      acc.diskon_nominal += Number(s.diskon_nominal || 0);
      acc.total_hpp += Number(s.total_hpp || 0);
      return acc;
    },
    {
      penjualan_kotor: 0,
      diskon_nominal: 0,
      total_hpp: 0,
    }
  );

  // 1b. Retur penjualan aktif pada periode (mengurangi penjualan dan HPP)
  let returPenjualan = 0;
  let returHpp = 0;
  try {
    const returRows = await fetchAllRows<{
      total_nilai: number | null;
      total_hpp: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("retur_penjualan")
        .select("total_nilai, total_hpp")
        .eq("status", "AKTIF")
        .gte("tgl_retur", startDate)
        .lte("tgl_retur", endDate)
        .range(from, to)
    );
    returPenjualan = returRows.reduce((acc, r) => acc + Number(r.total_nilai || 0), 0);
    returHpp = returRows.reduce((acc, r) => acc + Number(r.total_hpp || 0), 0);
  } catch (err) {
    console.error("Failed to fetch sales returns for P&L:", err);
  }

  // 1c. Pendapatan di luar usaha aktif pada periode
  let pendapatanLain = 0;
  try {
    const pendapatanRows = await fetchAllRows<{ jumlah: number | null }>(
      supabase,
      (db, from, to) =>
        db
          .from("pendapatan_lain")
          .select("jumlah")
          .eq("status", "AKTIF")
          .gte("tanggal", startDate)
          .lte("tanggal", endDate)
          .range(from, to)
    );
    pendapatanLain = pendapatanRows.reduce((acc, r) => acc + Number(r.jumlah || 0), 0);
  } catch (err) {
    console.error("Failed to fetch other income for P&L:", err);
  }

  const hppBersih = summary.total_hpp - returHpp;
  const pendapatan_bersih =
    summary.penjualan_kotor - summary.diskon_nominal - returPenjualan;
  const laba_kotor = pendapatan_bersih - hppBersih;

  // 2. Deteksi item terjual yang HPP-nya 0 / kosong
  let hppKosong: HppKosongInfo = { jumlah_item: 0, jumlah_transaksi: 0 };
  try {
    const hppKosongRows = await fetchAllRows<{ id_transaksi: number }>(
      supabase,
      (db, from, to) =>
        db
          .from("detail_transaksi_keluar")
          .select("id_transaksi, transaksi_keluar!inner(status, tgl_transaksi)")
          .eq("transaksi_keluar.status", "berhasil")
          .gte("transaksi_keluar.tgl_transaksi", start)
          .lte("transaksi_keluar.tgl_transaksi", end)
          .or("harga_pokok_satuan.is.null,harga_pokok_satuan.eq.0")
          .range(from, to)
    );
    const transaksiIds = new Set(
      hppKosongRows
        .map((r) => Number(r.id_transaksi))
        .filter((id) => Number.isFinite(id))
    );
    hppKosong = {
      jumlah_item: hppKosongRows.length,
      jumlah_transaksi: transaksiIds.size,
    };
  } catch (err) {
    console.error("Failed to check empty HPP:", err);
  }

  // 3. Beban operasional per kategori
  let bebanPerKategori: BebanKategoriItem[] = [];
  let totalBebanOperasional = 0;

  try {
    const pengeluaran = await fetchAllRows<{
      jumlah: number | null;
      kategori_beban:
        | { nama?: string | null; kelompok?: string | null }
        | { nama?: string | null; kelompok?: string | null }[]
        | null;
    }>(supabase, (db, from, to) =>
      db
        .from("pengeluaran")
        .select("jumlah, kategori_beban(nama, kelompok)")
        .eq("status", "AKTIF")
        .gte("tanggal", startDate)
        .lte("tanggal", endDate)
        .range(from, to)
    );

    if (pengeluaran.length > 0) {
      const kategoriMap = new Map<
        string,
        { nama: string; kelompok: string; jumlah: number }
      >();
      for (const p of pengeluaran) {
        const kategoriRaw = Array.isArray(p.kategori_beban)
          ? p.kategori_beban[0]
          : p.kategori_beban;
        const nama = kategoriRaw?.nama || "Lain-lain";
        const kelompok = kategoriRaw?.kelompok || "Lain-lain";
        const key = `${kelompok}::${nama}`;
        const existing = kategoriMap.get(key);
        const jumlah = Number(p.jumlah || 0);
        if (existing) {
          existing.jumlah += jumlah;
        } else {
          kategoriMap.set(key, { nama, kelompok, jumlah });
        }
      }
      bebanPerKategori = Array.from(kategoriMap.values()).sort((a, b) => {
        const byKelompok = a.kelompok.localeCompare(b.kelompok, "id");
        if (byKelompok !== 0) return byKelompok;
        return a.nama.localeCompare(b.nama, "id");
      });
      totalBebanOperasional = bebanPerKategori.reduce(
        (acc, b) => acc + b.jumlah,
        0
      );
    }
  } catch (err) {
    // Tabel `pengeluaran` belum ada — fallback aman
    console.error("Failed to fetch operating expenses for P&L:", err);
    bebanPerKategori = [];
    totalBebanOperasional = 0;
  }

  const laba_bersih = laba_kotor - totalBebanOperasional + pendapatanLain;

  return {
    pendapatan: {
      penjualan_kotor: summary.penjualan_kotor,
      retur_penjualan: returPenjualan,
      diskon: summary.diskon_nominal,
      pendapatan_bersih,
    },
    biaya: {
      hpp: hppBersih,
      beban: bebanPerKategori,
      total_beban_operasional: totalBebanOperasional,
    },
    hasil: {
      laba_kotor,
      beban_operasional: totalBebanOperasional,
      laba_bersih,
    },
    hpp_kosong: hppKosong,
    pendapatan_lain: pendapatanLain,
  };
}

/** Akumulasi dari 1 Januari tahun berjalan sampai akhir periode. */
export async function hitungAkumulasi(
  supabase: SupabaseClient,
  tahun: number,
  endDate: string
): Promise<LabaRugiAkumulasi> {
  const startDate = `${tahun}-01-01`;
  const bagian = await hitungLabaRugi(supabase, startDate, endDate);
  return {
    ...bagian,
    periode: { start: startDate, end: endDate },
  };
}

/** Susun laporan lengkap: periode bulan terpilih + akumulasi tahun berjalan. */
export async function susunLaporanLabaRugi(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string,
  opsi?: { akumulasiStart?: string }
): Promise<LabaRugiReport> {
  const tahun = Number(endDate.slice(0, 4));
  const bulan = Number(endDate.slice(5, 7));

  const [periode, selisihRows] = await Promise.all([
    hitungLabaRugi(supabase, startDate, endDate),
    fetchAllRows<{ selisih: number | null }>(supabase, (db, from, to) =>
      db
        .from("saldo_kas_harian")
        .select("selisih")
        .gte("tanggal", startDate)
        .lte("tanggal", endDate)
        .range(from, to)
    ).catch((err) => {
      console.error("Failed to fetch cash difference for P&L:", err);
      return [];
    }),
  ]);

  const akumulasiStart = opsi?.akumulasiStart ?? `${tahun}-01-01`;
  const akumulasiBagian = await hitungLabaRugi(
    supabase,
    akumulasiStart,
    endDate
  );

  const selisihKasPeriode = (selisihRows || []).reduce(
    (acc, r) => acc + Number(r.selisih || 0),
    0
  );

  return {
    periode: {
      start: startDate,
      end: endDate,
      bulan,
      tahun,
    },
    ...periode,
    retur_penjualan: periode.pendapatan.retur_penjualan,
    retur_tersedia: true,
    pendapatan_lain_tersedia: true,
    informasi_tambahan: {
      selisih_kas: selisihKasPeriode,
    },
    akumulasi: {
      ...akumulasiBagian,
      periode: { start: akumulasiStart, end: endDate },
    },
  };
}
