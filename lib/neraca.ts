import { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { hitungLabaRugi } from "@/lib/laporan-laba-rugi";
import {
  getKasKasir,
  getKasAdmin,
  getKasBankNonTunai,
} from "@/lib/laporan-keuangan";

export type NeracaSumber = "otomatis" | "manual";

export interface NeracaBaris {
  kode: string;
  label: string;
  jumlah: number;
  sumber: NeracaSumber;
  drill?: string;
  catatan?: string;
}

export interface NeracaKelompok {
  baris: NeracaBaris[];
  total: number;
}

export interface NeracaPenyebab {
  label: string;
  jumlah: number;
}

export interface NeracaDiagnosa {
  penyebab: NeracaPenyebab[];
  belum_teridentifikasi: number;
  catatan: string[];
}

export interface NeracaReport {
  tanggal: string;
  tahun_buku: number;
  aset: {
    lancar: NeracaKelompok;
    tetap: NeracaKelompok;
    total_aset: number;
  };
  kewajiban: {
    lancar: NeracaKelompok;
    jangka_panjang: NeracaKelompok;
    total_kewajiban: number;
  };
  modal: NeracaKelompok;
  total_pasiva: number;
  selisih: number;
  seimbang: boolean;
  diagnosa: NeracaDiagnosa;
  informasi_tambahan: {
    selisih_kas: number;
    pembelian_belum_kas: number;
    modal_awal: number;
    penambahan_modal: number;
    saldo_awal_terisi: boolean;
  };
}

export interface NeracaDetailRow {
  tanggal: string | null;
  dokumen: string;
  keterangan: string;
  jumlah: number;
}

export interface NeracaDetail {
  judul: string;
  total: number;
  rows: NeracaDetailRow[];
  catatan?: string;
}

const KATEGORI_ASET_TETAP = [
  { kode: "TANAH", label: "Tanah" },
  { kode: "BANGUNAN", label: "Bangunan" },
  { kode: "PERLENGKAPAN", label: "Perlengkapan Kantor" },
  { kode: "KENDARAAN", label: "Kendaraan" },
] as const;

const JENIS_KEWAJIBAN_LANCAR = [
  { kode: "BANK", label: "Hutang Bank" },
  { kode: "USAHA", label: "Hutang Usaha" },
  { kode: "PAJAK", label: "Hutang Pajak" },
  { kode: "LAINNYA", label: "Hutang Lain-Lain" },
] as const;

const SALDO_AWAL_LANCAR = [
  {
    kode: "PIUTANG_LAIN",
    label: "Piutang Lain-Lain",
    nama_akun: "Piutang Lain-Lain",
  },
  {
    kode: "PAJAK_DIBAYAR_DIMUKA",
    label: "Pajak Dibayar Dimuka",
    nama_akun: "Pajak Dibayar Dimuka",
  },
  {
    kode: "BIAYA_DIBAYAR_DIMUKA",
    label: "Biaya Dibayar Dimuka",
    nama_akun: "Biaya Dibayar Dimuka",
  },
] as const;

function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("Tanggal laporan tidak valid");
  }
  return date;
}

function prevMonthEnd(dateStr: string) {
  const tahun = Number(dateStr.slice(0, 4));
  const bulan = Number(dateStr.slice(5, 7));
  const d = new Date(Date.UTC(tahun, bulan - 1, 0));
  return d.toISOString().slice(0, 10);
}

function todayWIB() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function sumBy<T>(rows: T[], ambil: (row: T) => number | null | undefined) {
  return rows.reduce((acc, row) => acc + Number(ambil(row) || 0), 0);
}

async function ambilSaldoAwal(supabase: SupabaseClient, dateStr: string) {
  try {
    return await fetchAllRows<{
      id: string;
      tanggal: string;
      kode_akun: string;
      nama_akun: string | null;
      kelompok: string;
      saldo: number | null;
      catatan: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("saldo_awal_akun")
        .select("id, tanggal, kode_akun, nama_akun, kelompok, saldo, catatan")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
  } catch {
    // Tabel belum dimigrasi.
    return [];
  }
}

async function ambilAsetTetap(supabase: SupabaseClient, dateStr: string) {
  try {
    const rows = await fetchAllRows<{
      id: string;
      nama_aset: string;
      kategori: string;
      tanggal_perolehan: string | null;
      nilai_perolehan: number | null;
      umur_ekonomis_tahun: number | null;
      nilai_residu: number | null;
      akumulasi_penyusutan: number | null;
      catatan: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("aset_tetap")
        .select(
          "id, nama_aset, kategori, tanggal_perolehan, nilai_perolehan, umur_ekonomis_tahun, nilai_residu, akumulasi_penyusutan, catatan"
        )
        .range(from, to)
    );
    return rows.filter(
      (r) => !r.tanggal_perolehan || r.tanggal_perolehan <= dateStr
    );
  } catch {
    return [];
  }
}

async function ambilKewajiban(supabase: SupabaseClient, dateStr: string) {
  try {
    const rows = await fetchAllRows<{
      id: string;
      nama: string;
      jenis: string;
      kelompok: string;
      tanggal: string | null;
      saldo: number | null;
      jatuh_tempo: string | null;
      catatan: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("kewajiban")
        .select(
          "id, nama, jenis, kelompok, tanggal, saldo, jatuh_tempo, catatan"
        )
        .range(from, to)
    );
    return rows.filter((r) => !r.tanggal || r.tanggal <= dateStr);
  } catch {
    return [];
  }
}

async function ambilPajakPenjualan(supabase: SupabaseClient, dateStr: string) {
  try {
    const end = `${dateStr}T23:59:59+07:00`;
    const rows = await fetchAllRows<{ pajak_nominal: number | null }>(
      supabase,
      (db, from, to) =>
        db
          .from("transaksi_keluar")
          .select("pajak_nominal")
          .eq("status", "berhasil")
          .lte("tgl_transaksi", end)
          .range(from, to)
    );
    return sumBy(rows, (r) => r.pajak_nominal);
  } catch {
    return 0;
  }
}

async function ambilTotalPembelian(supabase: SupabaseClient, dateStr: string) {
  try {
    const rows = await fetchAllRows<{ total: number | null }>(
      supabase,
      (db, from, to) =>
        db
          .from("barang_masuk")
          .select("total")
          .eq("status", "AKTIF")
          .lte("tgl_masuk", dateStr)
          .range(from, to)
    );
    return sumBy(rows, (r) => r.total);
  } catch {
    return 0;
  }
}

async function ambilSelisihKas(supabase: SupabaseClient, dateStr: string) {
  try {
    const rows = await fetchAllRows<{ selisih: number | null }>(
      supabase,
      (db, from, to) =>
        db
          .from("saldo_kas_harian")
          .select("selisih")
          .lte("tanggal", dateStr)
          .range(from, to)
    );
    return sumBy(rows, (r) => r.selisih);
  } catch {
    return 0;
  }
}

async function ambilTopup(supabase: SupabaseClient, dateStr: string) {
  try {
    return await fetchAllRows<{
      tanggal: string;
      jumlah: number | null;
      keterangan: string | null;
    }>(supabase, (db, from, to) =>
      db
        .from("kas_admin_topup")
        .select("tanggal, jumlah, keterangan")
        .lte("tanggal", dateStr)
        .order("tanggal", { ascending: true })
        .range(from, to)
    );
  } catch {
    return [];
  }
}

async function ambilNilaiPersediaan(
  supabase: SupabaseClient,
  dateStr: string
) {
  try {
    const { data, error } = await supabase.rpc("get_inventory_value_at_date", {
      p_date: dateStr,
    });
    if (error) return 0;
    return Number(data || 0);
  } catch {
    return 0;
  }
}

export async function generateNeraca(
  supabase: SupabaseClient,
  date: string
): Promise<NeracaReport> {
  const dateStr = validDate(date);
  const tahun = Number(dateStr.slice(0, 4));
  const startBulan = `${dateStr.slice(0, 7)}-01`;
  const akhirBulanLalu = prevMonthEnd(dateStr);
  const startTahun = `${tahun}-01-01`;
  const endTahunLalu = `${tahun - 1}-12-31`;

  const [
    kasKasir,
    kasAdmin,
    kasBank,
    persediaan,
    configRes,
    topups,
    pajakPenjualan,
    totalPembelian,
    selisihKas,
    saldoAwalRows,
    asetTetapRows,
    kewajibanRows,
    labaSebelumTahun,
    labaTahunLaluBagian,
    labaBulanIni,
  ] = await Promise.all([
    getKasKasir(supabase, dateStr),
    getKasAdmin(supabase, dateStr),
    getKasBankNonTunai(supabase, dateStr),
    ambilNilaiPersediaan(supabase, dateStr),
    supabase.from("pengaturan_keuangan").select("*").maybeSingle(),
    ambilTopup(supabase, dateStr),
    ambilPajakPenjualan(supabase, dateStr),
    ambilTotalPembelian(supabase, dateStr),
    ambilSelisihKas(supabase, dateStr),
    ambilSaldoAwal(supabase, dateStr),
    ambilAsetTetap(supabase, dateStr),
    ambilKewajiban(supabase, dateStr),
    hitungLabaRugi(supabase, "2000-01-01", endTahunLalu),
    akhirBulanLalu >= startTahun
      ? hitungLabaRugi(supabase, startTahun, akhirBulanLalu)
      : Promise.resolve(null),
    hitungLabaRugi(supabase, startBulan, dateStr),
  ]);

  const config = configRes?.data ?? null;
  const modalAwal = Number(config?.modal_awal || 0);
  const penambahanModal = sumBy(topups, (t) => t.jumlah);
  const modal = modalAwal + penambahanModal;

  const saldoAwalMap = new Map<string, number>();
  for (const row of saldoAwalRows) {
    saldoAwalMap.set(
      row.kode_akun,
      (saldoAwalMap.get(row.kode_akun) || 0) + Number(row.saldo || 0)
    );
  }

  // ─── Aset Lancar ──────────────────────────────────────────────────────────
  const kas = Number(kasKasir) + Number(kasAdmin);
  const bank = Number(kasBank);
  const barisLancar: NeracaBaris[] = [
    {
      kode: "kas",
      label: "Kas",
      jumlah: kas,
      sumber: "otomatis",
      drill: "kas",
      catatan: "Kas kasir (laci) + kas admin (operasional)",
    },
    {
      kode: "bank",
      label: "Bank",
      jumlah: bank,
      sumber: "otomatis",
      drill: "bank",
      catatan: "Penjualan non-tunai dan transaksi bank/QRIS",
    },
    {
      kode: "piutang_usaha",
      label: "Piutang Usaha",
      jumlah: 0,
      sumber: "otomatis",
      drill: "piutang_usaha",
      catatan: "Fitur piutang sudah dihapus",
    },
  ];

  for (const akun of SALDO_AWAL_LANCAR) {
    barisLancar.push({
      kode: akun.kode.toLowerCase(),
      label: akun.label,
      jumlah: saldoAwalMap.get(akun.kode) || 0,
      sumber: "manual",
      drill: `saldo_awal_${akun.kode}`,
      catatan: "Dari Saldo Awal",
    });
  }

  // Akun ASET_LANCAR manual lain (bila ada di database).
  const kodeLancarStandar = new Set<string>(
    SALDO_AWAL_LANCAR.map((a) => a.kode)
  );
  for (const row of saldoAwalRows) {
    if (row.kelompok === "ASET_LANCAR" && !kodeLancarStandar.has(row.kode_akun)) {
      barisLancar.push({
        kode: row.kode_akun.toLowerCase(),
        label: row.nama_akun || row.kode_akun,
        jumlah: Number(row.saldo || 0),
        sumber: "manual",
        drill: `saldo_awal_${row.kode_akun}`,
        catatan: "Dari Saldo Awal",
      });
    }
  }

  barisLancar.push({
    kode: "persediaan",
    label: "Persediaan Barang Jadi",
    jumlah: persediaan,
    sumber: "otomatis",
    drill: "persediaan",
    catatan: "Dinilai dengan AVCO",
  });

  const totalLancar = sumBy(barisLancar, (b) => b.jumlah);

  // ─── Aset Tetap ───────────────────────────────────────────────────────────
  const asetTetapMap = new Map<string, number>();
  for (const row of asetTetapRows) {
    asetTetapMap.set(
      row.kategori,
      (asetTetapMap.get(row.kategori) || 0) + Number(row.nilai_perolehan || 0)
    );
  }
  const akumulasiPenyusutan = sumBy(
    asetTetapRows,
    (r) => r.akumulasi_penyusutan
  );

  const barisTetap: NeracaBaris[] = KATEGORI_ASET_TETAP.map((kategori) => {
    const dariTabel = asetTetapMap.get(kategori.kode) || 0;
    const dariSaldoAwal = saldoAwalMap.get(kategori.kode) || 0;
    const jumlah = dariTabel > 0 ? dariTabel : dariSaldoAwal;
    return {
      kode: kategori.kode.toLowerCase(),
      label: kategori.label,
      jumlah,
      sumber: "manual",
      drill:
        dariTabel > 0
          ? `aset_tetap_${kategori.kode}`
          : `saldo_awal_${kategori.kode}`,
      catatan: "Dari Aset Tetap / Saldo Awal",
    };
  });

  // Akun ASET_TETAP manual lain (di luar 4 kategori standar).
  const kodeTetapStandar = new Set<string>(
    KATEGORI_ASET_TETAP.map((k) => k.kode)
  );
  for (const row of saldoAwalRows) {
    if (row.kelompok === "ASET_TETAP" && !kodeTetapStandar.has(row.kode_akun)) {
      barisTetap.push({
        kode: row.kode_akun.toLowerCase(),
        label: row.nama_akun || row.kode_akun,
        jumlah: Number(row.saldo || 0),
        sumber: "manual",
        drill: `saldo_awal_${row.kode_akun}`,
        catatan: "Dari Saldo Awal",
      });
    }
  }

  barisTetap.push({
    kode: "akumulasi_penyusutan",
    label: "Akumulasi Penyusutan",
    jumlah: -akumulasiPenyusutan,
    sumber: "manual",
    drill: "akumulasi_penyusutan",
    catatan: "Angka manual dari Aset Tetap",
  });

  const totalTetap = sumBy(barisTetap, (b) => b.jumlah);
  const totalAset = totalLancar + totalTetap;

  // ─── Kewajiban ────────────────────────────────────────────────────────────
  const kewajibanLancar = kewajibanRows.filter((r) => r.kelompok === "LANCAR");
  const kewajibanJangkaPanjang = kewajibanRows.filter(
    (r) => r.kelompok === "JANGKA_PANJANG"
  );

  const totalKewajibanJangkaPanjang = sumBy(
    kewajibanJangkaPanjang,
    (r) => r.saldo
  );

  const barisKewajibanLancar: NeracaBaris[] = JENIS_KEWAJIBAN_LANCAR.map(
    (jenis) => {
      const manual = sumBy(
        kewajibanLancar.filter((r) => r.jenis === jenis.kode),
        (r) => r.saldo
      );
      const jumlah = jenis.kode === "PAJAK" ? manual + pajakPenjualan : manual;
      return {
        kode: `hutang_${jenis.kode.toLowerCase()}`,
        label: jenis.label,
        jumlah,
        sumber: jenis.kode === "PAJAK" ? "otomatis" : "manual",
        drill: `hutang_lancar_${jenis.kode}`,
        catatan:
          jenis.kode === "PAJAK"
            ? "Akumulasi pajak penjualan + kewajiban pajak manual"
            : "Dari data Kewajiban / Saldo Awal",
      };
    }
  );

  const totalKewajibanLancar = sumBy(barisKewajibanLancar, (b) => b.jumlah);
  const totalKewajiban =
    totalKewajibanLancar + totalKewajibanJangkaPanjang;

  // ─── Modal ────────────────────────────────────────────────────────────────
  const labaDitahan = labaSebelumTahun.hasil.laba_bersih;
  const labaTahunLalu = labaTahunLaluBagian?.hasil.laba_bersih ?? 0;
  const labaBulanBerjalan = labaBulanIni.hasil.laba_bersih;

  const barisModal: NeracaBaris[] = [
    {
      kode: "modal",
      label: "Modal",
      jumlah: modal,
      sumber: "manual",
      drill: "modal",
      catatan: "Modal awal + top-up owner",
    },
    {
      kode: "laba_ditahan",
      label: "Saldo Laba Ditahan",
      jumlah: labaDitahan,
      sumber: "otomatis",
      drill: "laba_ditahan",
      catatan: "Laba sebelum tahun buku berjalan",
    },
    {
      kode: "laba_tahun_lalu",
      label: "Laba Tahun Ini s/d Bulan Lalu",
      jumlah: labaTahunLalu,
      sumber: "otomatis",
      drill: "laba_tahun_berjalan",
      catatan: `1 Jan ${tahun} s/d ${akhirBulanLalu}`,
    },
    {
      kode: "laba_bulan_berjalan",
      label: "Laba Bulan Berjalan",
      jumlah: labaBulanBerjalan,
      sumber: "otomatis",
      drill: "laba_bulan_berjalan",
      catatan: `${startBulan} s/d ${dateStr}`,
    },
  ];
  const totalEkuitas = sumBy(barisModal, (b) => b.jumlah);

  const totalPasiva = totalKewajiban + totalEkuitas;
  const selisih = totalAset - totalPasiva;
  const seimbang = Math.abs(selisih) < 1;

  // ─── Diagnosa ─────────────────────────────────────────────────────────────
  const penyebab: NeracaPenyebab[] = [];
  if (selisih > 0 && totalPembelian > 0) {
    penyebab.push({
      label: "Pembelian barang belum mengurangi kas atau menambah hutang",
      jumlah: totalPembelian,
    });
  }
  const totalPenyebab = sumBy(penyebab, (p) => p.jumlah);
  const belumTeridentifikasi = seimbang ? 0 : selisih - totalPenyebab;

  const catatanDiagnosa: string[] = [];
  if (selisihKas !== 0) {
    catatanDiagnosa.push(
      "Selisih kas tutup kasir hanya informasi tambahan dan tidak menambah ekuitas."
    );
  }
  if (selisih < 0 && totalPembelian > 0) {
    catatanDiagnosa.push(
      "Pembelian barang belum mengurangi kas atau menambah hutang. Periksa kelengkapan data pembayaran pembelian."
    );
  }
  if (!seimbang) {
    catatanDiagnosa.push(
      "Sisa selisih dapat berasal dari Saldo Awal yang belum diisi, persediaan awal yang belum tercatat, barang masuk bernilai Rp 0, atau arus kas keluar yang belum tercatat."
    );
  }
  if (saldoAwalRows.length === 0 && asetTetapRows.length === 0 && kewajibanRows.length === 0) {
    catatanDiagnosa.push(
      "Saldo Awal, Aset Tetap, dan Kewajiban belum diisi. Isi di Pengaturan Keuangan > Saldo Awal & Aset Tetap."
    );
  }

  return {
    tanggal: dateStr,
    tahun_buku: tahun,
    aset: {
      lancar: { baris: barisLancar, total: totalLancar },
      tetap: { baris: barisTetap, total: totalTetap },
      total_aset: totalAset,
    },
    kewajiban: {
      lancar: { baris: barisKewajibanLancar, total: totalKewajibanLancar },
      jangka_panjang: {
        baris: [
          {
            kode: "hutang_jangka_panjang",
            label: "Hutang Jangka Panjang",
            jumlah: totalKewajibanJangkaPanjang,
            sumber: "manual",
            drill: "hutang_jangka_panjang",
            catatan: "Dari data Kewajiban",
          },
        ],
        total: totalKewajibanJangkaPanjang,
      },
      total_kewajiban: totalKewajiban,
    },
    modal: { baris: barisModal, total: totalEkuitas },
    total_pasiva: totalPasiva,
    selisih,
    seimbang,
    diagnosa: {
      penyebab,
      belum_teridentifikasi: belumTeridentifikasi,
      catatan: catatanDiagnosa,
    },
    informasi_tambahan: {
      selisih_kas: selisihKas,
      pembelian_belum_kas: totalPembelian,
      modal_awal: modalAwal,
      penambahan_modal: penambahanModal,
      saldo_awal_terisi:
        saldoAwalRows.length > 0 ||
        asetTetapRows.length > 0 ||
        kewajibanRows.length > 0,
    },
  };
}

// ─── Drill-down ──────────────────────────────────────────────────────────────

const DETAIL_LIMIT = 150;

async function detailKas(
  supabase: SupabaseClient,
  dateStr: string
): Promise<NeracaDetail> {
  const end = `${dateStr}T23:59:59+07:00`;
  const { data: tunai } = await supabase
    .from("metode_bayar")
    .select("id")
    .eq("nama", "Tunai")
    .maybeSingle();
  const tunaiId = tunai?.id ?? null;

  const rows: NeracaDetailRow[] = [];

  if (tunaiId != null) {
    const sales = await fetchAllRows<{
      no_transaksi: string | null;
      tgl_transaksi: string;
      bayar: number | null;
      kembali: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("transaksi_keluar")
        .select("no_transaksi, tgl_transaksi, bayar, kembali")
        .eq("status", "berhasil")
        .eq("id_metode_bayar", tunaiId)
        .lte("tgl_transaksi", end)
        .range(from, to)
    );
    for (const s of sales) {
      rows.push({
        tanggal: s.tgl_transaksi?.slice(0, 10) ?? null,
        dokumen: s.no_transaksi || "Transaksi",
        keterangan: "Penjualan tunai",
        jumlah: Number(s.bayar || 0) - Number(s.kembali || 0),
      });
    }
  }

  const topups = await ambilTopup(supabase, dateStr);
  for (const t of topups) {
    rows.push({
      tanggal: t.tanggal,
      dokumen: "Top-up owner",
      keterangan: t.keterangan || "Penambahan saldo kas admin",
      jumlah: Number(t.jumlah || 0),
    });
  }

  try {
    const keluar = await fetchAllRows<{
      tanggal: string;
      nama_pengeluaran: string;
      jumlah: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("pengeluaran")
        .select("tanggal, nama_pengeluaran, jumlah")
        .eq("status", "AKTIF")
        .eq("metode_bayar", "Tunai")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
    for (const p of keluar) {
      rows.push({
        tanggal: p.tanggal,
        dokumen: p.nama_pengeluaran,
        keterangan: "Pengeluaran operasional (Tunai)",
        jumlah: -Number(p.jumlah || 0),
      });
    }
  } catch {
    // abaikan
  }

  try {
    const returJual = await fetchAllRows<{
      tgl_retur: string;
      total_nilai: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("retur_penjualan")
        .select("tgl_retur, total_nilai")
        .eq("status", "AKTIF")
        .eq("metode_refund", "Tunai")
        .lte("tgl_retur", dateStr)
        .range(from, to)
    );
    for (const r of returJual) {
      rows.push({
        tanggal: r.tgl_retur,
        dokumen: "Retur penjualan",
        keterangan: "Refund tunai",
        jumlah: -Number(r.total_nilai || 0),
      });
    }
  } catch {
    // abaikan
  }

  try {
    const returBeli = await fetchAllRows<{
      tgl_retur: string;
      total_nilai: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("retur_pembelian")
        .select("tgl_retur, total_nilai")
        .lte("tgl_retur", dateStr)
        .range(from, to)
    );
    for (const r of returBeli) {
      rows.push({
        tanggal: r.tgl_retur,
        dokumen: "Retur pembelian",
        keterangan: "Refund ke kas",
        jumlah: Number(r.total_nilai || 0),
      });
    }
  } catch {
    // abaikan
  }

  try {
    const pendapatan = await fetchAllRows<{
      tanggal: string;
      nama_pendapatan: string | null;
      jumlah: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("pendapatan_lain")
        .select("tanggal, nama_pendapatan, jumlah")
        .eq("status", "AKTIF")
        .eq("metode_bayar", "Tunai")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
    for (const p of pendapatan) {
      rows.push({
        tanggal: p.tanggal,
        dokumen: p.nama_pendapatan || "Pendapatan lain",
        keterangan: "Pendapatan di luar usaha (Tunai)",
        jumlah: Number(p.jumlah || 0),
      });
    }
  } catch {
    // abaikan
  }

  const total = sumBy(rows, (r) => r.jumlah);
  rows.sort((a, b) => (b.tanggal || "").localeCompare(a.tanggal || ""));
  const tampil = rows.slice(0, DETAIL_LIMIT);
  return {
    judul: "Rincian Kas",
    total,
    rows: tampil,
    catatan:
      rows.length > DETAIL_LIMIT
        ? `Menampilkan ${DETAIL_LIMIT} dokumen terbaru dari ${rows.length} dokumen.`
        : undefined,
  };
}

async function detailBank(
  supabase: SupabaseClient,
  dateStr: string
): Promise<NeracaDetail> {
  const end = `${dateStr}T23:59:59+07:00`;
  const { data: tunai } = await supabase
    .from("metode_bayar")
    .select("id")
    .eq("nama", "Tunai")
    .maybeSingle();
  const tunaiId = tunai?.id ?? null;
  const rows: NeracaDetailRow[] = [];

  if (tunaiId != null) {
    const sales = await fetchAllRows<{
      no_transaksi: string | null;
      tgl_transaksi: string;
      total: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("transaksi_keluar")
        .select("no_transaksi, tgl_transaksi, total")
        .eq("status", "berhasil")
        .neq("id_metode_bayar", tunaiId)
        .lte("tgl_transaksi", end)
        .range(from, to)
    );
    for (const s of sales) {
      rows.push({
        tanggal: s.tgl_transaksi?.slice(0, 10) ?? null,
        dokumen: s.no_transaksi || "Transaksi",
        keterangan: "Penjualan non-tunai",
        jumlah: Number(s.total || 0),
      });
    }
  }

  try {
    const keluar = await fetchAllRows<{
      tanggal: string;
      nama_pengeluaran: string;
      jumlah: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("pengeluaran")
        .select("tanggal, nama_pengeluaran, jumlah")
        .eq("status", "AKTIF")
        .neq("metode_bayar", "Tunai")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
    for (const p of keluar) {
      rows.push({
        tanggal: p.tanggal,
        dokumen: p.nama_pengeluaran,
        keterangan: "Pengeluaran operasional (non-tunai)",
        jumlah: -Number(p.jumlah || 0),
      });
    }
  } catch {
    // abaikan
  }

  try {
    const returJual = await fetchAllRows<{
      tgl_retur: string;
      total_nilai: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("retur_penjualan")
        .select("tgl_retur, total_nilai")
        .eq("status", "AKTIF")
        .neq("metode_refund", "Tunai")
        .lte("tgl_retur", dateStr)
        .range(from, to)
    );
    for (const r of returJual) {
      rows.push({
        tanggal: r.tgl_retur,
        dokumen: "Retur penjualan",
        keterangan: "Refund non-tunai",
        jumlah: -Number(r.total_nilai || 0),
      });
    }
  } catch {
    // abaikan
  }

  try {
    const pendapatan = await fetchAllRows<{
      tanggal: string;
      nama_pendapatan: string | null;
      jumlah: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("pendapatan_lain")
        .select("tanggal, nama_pendapatan, jumlah")
        .eq("status", "AKTIF")
        .neq("metode_bayar", "Tunai")
        .lte("tanggal", dateStr)
        .range(from, to)
    );
    for (const p of pendapatan) {
      rows.push({
        tanggal: p.tanggal,
        dokumen: p.nama_pendapatan || "Pendapatan lain",
        keterangan: "Pendapatan di luar usaha (non-tunai)",
        jumlah: Number(p.jumlah || 0),
      });
    }
  } catch {
    // abaikan
  }

  const total = sumBy(rows, (r) => r.jumlah);
  rows.sort((a, b) => (b.tanggal || "").localeCompare(a.tanggal || ""));
  const tampil = rows.slice(0, DETAIL_LIMIT);
  return {
    judul: "Rincian Bank",
    total,
    rows: tampil,
    catatan:
      rows.length > DETAIL_LIMIT
        ? `Menampilkan ${DETAIL_LIMIT} dokumen terbaru dari ${rows.length} dokumen.`
        : undefined,
  };
}

async function detailPersediaan(
  supabase: SupabaseClient,
  dateStr: string
): Promise<NeracaDetail> {
  const rows: NeracaDetailRow[] = [];
  const today = todayWIB();

  if (dateStr >= today) {
    const produk = await fetchAllRows<{
      nama_produk: string | null;
      stok: number | null;
      stok_gudang: number | null;
      harga_pokok_avco: number | null;
      nilai_persediaan: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("produk")
        .select(
          "nama_produk, stok, stok_gudang, harga_pokok_avco, nilai_persediaan"
        )
        .gt("nilai_persediaan", 0)
        .order("nilai_persediaan", { ascending: false })
        .range(from, to)
    );
    for (const p of produk) {
      rows.push({
        tanggal: dateStr,
        dokumen: p.nama_produk || "-",
        keterangan: `Stok ${Number(p.stok || 0)} + gudang ${Number(
          p.stok_gudang || 0
        )} x AVCO ${Number(p.harga_pokok_avco || 0)}`,
        jumlah: Number(p.nilai_persediaan || 0),
      });
    }
  } else {
    const end = `${dateStr}T23:59:59+07:00`;
    const riwayat = await fetchAllRows<{
      id_produk: number;
      tanggal: string;
      nilai_persediaan_sesudah: number | null;
      stok_sesudah: number | null;
      avco_sesudah: number | null;
    }>(supabase, (db, from, to) =>
      db
        .from("riwayat_avco")
        .select(
          "id_produk, tanggal, nilai_persediaan_sesudah, stok_sesudah, avco_sesudah"
        )
        .lte("tanggal", end)
        .order("tanggal", { ascending: true })
        .range(from, to)
    );
    const latest = new Map<number, (typeof riwayat)[number]>();
    for (const r of riwayat) latest.set(Number(r.id_produk), r);

    const produk = await fetchAllRows<{ id: number; nama_produk: string | null }>(
      supabase,
      (db, from, to) =>
        db.from("produk").select("id, nama_produk").range(from, to)
    );
    const namaMap = new Map(produk.map((p) => [Number(p.id), p.nama_produk]));
    for (const r of latest.values()) {
      const nilai = Number(r.nilai_persediaan_sesudah || 0);
      if (nilai <= 0) continue;
      rows.push({
        tanggal: dateStr,
        dokumen: namaMap.get(Number(r.id_produk)) || `Produk #${r.id_produk}`,
        keterangan: `Stok ${Number(r.stok_sesudah || 0)} x AVCO ${Number(
          r.avco_sesudah || 0
        )}`,
        jumlah: nilai,
      });
    }
    rows.sort((a, b) => b.jumlah - a.jumlah);
  }

  const total = sumBy(rows, (r) => r.jumlah);
  const tampil = rows.slice(0, DETAIL_LIMIT);
  return {
    judul: "Rincian Persediaan",
    total,
    rows: tampil,
    catatan:
      rows.length > DETAIL_LIMIT
        ? `Menampilkan ${DETAIL_LIMIT} produk dengan nilai terbesar dari ${rows.length} produk.`
        : undefined,
  };
}

function detailLabaRugi(
  judul: string,
  result: Awaited<ReturnType<typeof hitungLabaRugi>>,
  periode: string
): NeracaDetail {
  const rows: NeracaDetailRow[] = [
    {
      tanggal: null,
      dokumen: "Penjualan bersih",
      keterangan: "Penjualan kotor - diskon - retur penjualan",
      jumlah: result.pendapatan.pendapatan_bersih,
    },
    {
      tanggal: null,
      dokumen: "Harga pokok penjualan",
      keterangan: "HPP AVCO - HPP retur",
      jumlah: -result.biaya.hpp,
    },
    {
      tanggal: null,
      dokumen: "Beban operasional",
      keterangan: "Total beban operasional",
      jumlah: -result.biaya.total_beban_operasional,
    },
    {
      tanggal: null,
      dokumen: "Pendapatan di luar usaha",
      keterangan: "Pendapatan lain",
      jumlah: result.pendapatan_lain,
    },
  ];
  return {
    judul,
    total: result.hasil.laba_bersih,
    rows,
    catatan: `Periode ${periode}`,
  };
}

export async function getNeracaDetail(
  supabase: SupabaseClient,
  kodeInput: string,
  date: string
): Promise<NeracaDetail | null> {
  const dateStr = validDate(date);
  const kode = kodeInput.trim();
  const tahun = Number(dateStr.slice(0, 4));
  const startBulan = `${dateStr.slice(0, 7)}-01`;
  const akhirBulanLalu = prevMonthEnd(dateStr);

  if (kode === "kas") return detailKas(supabase, dateStr);
  if (kode === "bank") return detailBank(supabase, dateStr);
  if (kode === "persediaan") return detailPersediaan(supabase, dateStr);
  if (kode === "piutang_usaha") {
    return {
      judul: "Rincian Piutang Usaha",
      total: 0,
      rows: [],
      catatan: "Fitur piutang sudah dihapus. Saldo piutang usaha = Rp 0.",
    };
  }
  if (kode === "modal") {
    const { data: config } = await supabase
      .from("pengaturan_keuangan")
      .select("*")
      .maybeSingle();
    const modalAwal = Number(config?.modal_awal || 0);
    const topups = await ambilTopup(supabase, dateStr);
    const rows: NeracaDetailRow[] = [];
    if (modalAwal !== 0) {
      rows.push({
        tanggal: config?.tanggal_modal_awal || config?.tanggal_mulai || null,
        dokumen: "Modal Awal",
        keterangan: config?.nama_pemilik
          ? `Modal awal - ${config.nama_pemilik}`
          : "Modal awal pemilik",
        jumlah: modalAwal,
      });
    }
    for (const t of topups) {
      rows.push({
        tanggal: t.tanggal,
        dokumen: "Top-up owner",
        keterangan: t.keterangan || "Penambahan modal",
        jumlah: Number(t.jumlah || 0),
      });
    }
    return {
      judul: "Rincian Modal",
      total: modalAwal + sumBy(topups, (t) => t.jumlah),
      rows,
    };
  }
  if (kode === "laba_ditahan") {
    const r = await hitungLabaRugi(
      supabase,
      "2000-01-01",
      `${tahun - 1}-12-31`
    );
    return detailLabaRugi(
      "Saldo Laba Ditahan",
      r,
      `s/d 31 Des ${tahun - 1}`
    );
  }
  if (kode === "laba_tahun_berjalan") {
    const mulai = `${tahun}-01-01`;
    if (akhirBulanLalu < mulai) {
      return {
        judul: "Laba Tahun Ini s/d Bulan Lalu",
        total: 0,
        rows: [],
        catatan: "Belum ada periode bulan lalu pada tahun buku ini.",
      };
    }
    const r = await hitungLabaRugi(supabase, mulai, akhirBulanLalu);
    return detailLabaRugi(
      "Laba Tahun Ini s/d Bulan Lalu",
      r,
      `${mulai} s/d ${akhirBulanLalu}`
    );
  }
  if (kode === "laba_bulan_berjalan") {
    const r = await hitungLabaRugi(supabase, startBulan, dateStr);
    return detailLabaRugi(
      "Laba Bulan Berjalan",
      r,
      `${startBulan} s/d ${dateStr}`
    );
  }
  if (kode === "akumulasi_penyusutan") {
    const aset = await ambilAsetTetap(supabase, dateStr);
    const rows: NeracaDetailRow[] = aset
      .filter((a) => Number(a.akumulasi_penyusutan || 0) > 0)
      .map((a) => ({
        tanggal: a.tanggal_perolehan,
        dokumen: a.nama_aset,
        keterangan: "Akumulasi penyusutan manual",
        jumlah: -Number(a.akumulasi_penyusutan || 0),
      }));
    return {
      judul: "Rincian Akumulasi Penyusutan",
      total: sumBy(rows, (r) => r.jumlah),
      rows,
    };
  }
  if (kode.startsWith("aset_tetap_")) {
    const kategori = kode.slice("aset_tetap_".length);
    const aset = (await ambilAsetTetap(supabase, dateStr)).filter(
      (a) => a.kategori === kategori
    );
    const rows: NeracaDetailRow[] = aset.map((a) => ({
      tanggal: a.tanggal_perolehan,
      dokumen: a.nama_aset,
      keterangan: `Perolehan - penyusutan ${Number(
        a.akumulasi_penyusutan || 0
      )}`,
      jumlah: Number(a.nilai_perolehan || 0),
    }));
    return {
      judul: "Rincian Aset Tetap",
      total: sumBy(rows, (r) => r.jumlah),
      rows,
    };
  }
  if (kode.startsWith("hutang_lancar_")) {
    const jenis = kode.slice("hutang_lancar_".length);
    const kewajiban = (await ambilKewajiban(supabase, dateStr)).filter(
      (k) => k.kelompok === "LANCAR" && k.jenis === jenis
    );
    const rows: NeracaDetailRow[] = kewajiban.map((k) => ({
      tanggal: k.tanggal,
      dokumen: k.nama,
      keterangan: k.jatuh_tempo
        ? `Jatuh tempo ${k.jatuh_tempo}`
        : "Kewajiban lancar",
      jumlah: Number(k.saldo || 0),
    }));
    if (jenis === "PAJAK") {
      const pajak = await ambilPajakPenjualan(supabase, dateStr);
      if (pajak !== 0) {
        rows.push({
          tanggal: dateStr,
          dokumen: "Pajak penjualan",
          keterangan: "Akumulasi pajak penjualan s/d tanggal laporan",
          jumlah: pajak,
        });
      }
    }
    return {
      judul: "Rincian Hutang Lancar",
      total: sumBy(rows, (r) => r.jumlah),
      rows,
    };
  }
  if (kode === "hutang_jangka_panjang") {
    const kewajiban = (await ambilKewajiban(supabase, dateStr)).filter(
      (k) => k.kelompok === "JANGKA_PANJANG"
    );
    const rows: NeracaDetailRow[] = kewajiban.map((k) => ({
      tanggal: k.tanggal,
      dokumen: k.nama,
      keterangan: k.jatuh_tempo
        ? `Jatuh tempo ${k.jatuh_tempo}`
        : "Kewajiban jangka panjang",
      jumlah: Number(k.saldo || 0),
    }));
    return {
      judul: "Rincian Hutang Jangka Panjang",
      total: sumBy(rows, (r) => r.jumlah),
      rows,
    };
  }
  if (kode.startsWith("saldo_awal_")) {
    const kodeAkun = kode.slice("saldo_awal_".length);
    const rows = (await ambilSaldoAwal(supabase, dateStr)).filter(
      (r) => r.kode_akun === kodeAkun
    );
    const detailRows: NeracaDetailRow[] = rows.map((r) => ({
      tanggal: r.tanggal,
      dokumen: r.nama_akun || r.kode_akun,
      keterangan: r.catatan || "Saldo awal manual",
      jumlah: Number(r.saldo || 0),
    }));
    return {
      judul: "Rincian Saldo Awal",
      total: sumBy(detailRows, (r) => r.jumlah),
      rows: detailRows,
    };
  }

  return null;
}
