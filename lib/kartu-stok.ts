import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { parseDbTimestamp, toWibDateString } from "@/lib/datetime";

/**
 * Penyusun laporan Kartu Stok (Tahap 1, baca saja).
 *
 * Mengambil mutasi satu produk dari tabel sumber yang sudah ada, lalu:
 * - saldo total dihitung tepat dengan tambatan (anchor) ke `produk.stok + produk.stok_gudang`;
 * - saldo gudang dan display dihitung dengan simulasi maju (penjualan memotong display dulu,
 *   sisanya gudang — sama seperti RPC checkout);
 * - HPP diambil dari `riwayat_avco` bila cocok, fallback ke kolom HPP dokumen.
 *
 * Tidak ada tabel baru dan tidak mengubah RPC. Data lama yang tidak lengkap
 * diberi catatan kaki di laporan.
 */

export type ArahMutasi = "MASUK" | "KELUAR" | "PINDAH";

export interface KartuStokProduk {
  id: number;
  sku: string | null;
  nama: string;
  satuan: string | null;
  hitung_stok: boolean;
  stok_display_saat_ini: number;
  stok_gudang_saat_ini: number;
  total_saat_ini: number;
  avco_saat_ini: number;
  updated_at: string | null;
}

export interface KartuStokBaris {
  no: number;
  tanggal: string; // YYYY-MM-DD WIB
  jam: string; // HH:mm WIB
  jenis: string;
  no_dokumen: string;
  keterangan: string;
  pelanggan_supplier: string | null;
  qty: number; // MASUK positif, KELUAR negatif, PINDAH magnitude positif
  arah: ArahMutasi;
  qty_gudang: number; // perubahan gudang (bertanda)
  qty_display: number; // perubahan display/display (bertanda)
  saldo_gudang: number;
  saldo_display: number;
  saldo_total: number;
  hpp_sebelum: number | null;
  hpp_sesudah: number | null;
  sumber: string;
  id_referensi: string | number | null;
  catatan: string | null;
}

export interface KartuStokResult {
  produk: KartuStokProduk;
  periode: { start: string; end: string };
  saldo_awal: { gudang: number; display: number; total: number };
  saldo_akhir: {
    gudang: number;
    display: number;
    total: number;
    nilai: number;
  };
  baris: KartuStokBaris[];
  total_masuk: number;
  total_keluar: number;
  total_bersih: number;
  catatan: string[];
}

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

function validDate(date: string) {
  if (!POLA_TANGGAL.test(date)) {
    throw new Error("Tanggal laporan tidak valid");
  }
  return date;
}

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function bersih(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Timestamp (ms) dengan konvensi database: naive = WIB, timestamptz apa adanya. */
function waktuMs(value: string | null | undefined, fallbackDate?: string): number {
  if (!value) {
    return fallbackDate ? parseDbTimestamp(fallbackDate).getTime() : 0;
  }
  return parseDbTimestamp(value).getTime();
}

function tanggalWib(ms: number): string {
  return toWibDateString(new Date(ms).toISOString());
}

function jamWib(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

interface AvcoRow {
  id: string;
  tanggal: string | null;
  jenis_mutasi: string;
  id_referensi: number | null;
  id_referensi_uuid: string | null;
  qty_masuk: number | null;
  qty_keluar: number | null;
  avco_sebelum: number | null;
  avco_sesudah: number | null;
}

interface EventInternal {
  key: string;
  tsMs: number;
  tanggal: string;
  jam: string;
  prioritas: number;
  urutan: number;
  jenis: string;
  no_dokumen: string;
  keterangan: string;
  pelanggan_supplier: string | null;
  arah: ArahMutasi;
  /** Perubahan total stok (gudang + display), bertanda. */
  totalDelta: number;
  /** Magnitude qty untuk kolom Jml pada baris PINDAH. */
  qtyPindah: number;
  /** Exact untuk mode GUDANG/DISPLAY/PINDAH/OPNAME. Null bila memakai display-dulu. */
  gudangDelta: number | null;
  displayDelta: number | null;
  pakaiDisplayDulu: boolean;
  avcoKey: string | null;
  hppSebelum: number | null;
  hppSesudah: number | null;
  avcoLangsung: AvcoRow | null;
  hppFallback?: number | null;
  sumber: string;
  idReferensi: string | number | null;
  catatan: string | null;
  // titik opname: saldo sebelum dan sesudah hitung fisik
  isPivot?: boolean;
  pivotDisplay?: number;
  pivotGudang?: number;
  pivotSnapDisplay?: number;
  pivotSnapGudang?: number;
  // hasil simulasi
  qtyGudang: number;
  qtyDisplay: number;
  saldoGudang: number;
  saldoDisplay: number;
  saldoTotal: number;
  avcoSetelah: number | null;
}

const PRIORITAS: Record<string, number> = {
  pembelian: 1,
  pindah: 2,
  retur_jual: 3,
  penjualan: 4,
  retur_beli: 5,
  opname: 6,
};

function labelJenisMasuk(jenis: string | null | undefined): string {
  if (!jenis) return "";
  const upper = jenis.toUpperCase();
  if (upper === "BARU") return "(BARU)";
  if (upper === "RESTOCK") return "(RESTOCK)";
  return `(${upper})`;
}

function avcoKeyOf(jenis: string, refInt: number | string | null, refUuid: string | null) {
  return `${jenis}|${refInt != null ? String(refInt) : ""}|${refUuid ?? ""}`;
}

export async function getKartuStok(
  supabase: SupabaseClient,
  input: { idProduk: number; start: string; end: string }
): Promise<KartuStokResult> {
  const idProduk = Number(input.idProduk);
  if (!Number.isInteger(idProduk) || idProduk <= 0) {
    throw new Error("Barang tidak valid");
  }
  const start = validDate(input.start);
  const end = validDate(input.end);
  if (start > end) {
    throw new Error("Tanggal mulai tidak boleh lebih besar dari tanggal akhir");
  }

  const { data: produkData, error: produkError } = await supabase
    .from("produk")
    .select(
      "id, nama_produk, sku, hitung_stok, stok, stok_gudang, harga_pokok_avco, harga_modal, id_produk_master, satuan(nama), updated_at"
    )
    .eq("id", idProduk)
    .maybeSingle();

  if (produkError || !produkData) {
    throw new Error("Barang tidak ditemukan");
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const p = produkData as any;
  const produk: KartuStokProduk = {
    id: Number(p.id),
    sku: p.sku ?? null,
    nama: String(p.nama_produk ?? "-"),
    satuan: p.satuan?.nama ?? null,
    hitung_stok: p.hitung_stok !== false,
    stok_display_saat_ini: num(p.stok),
    stok_gudang_saat_ini: num(p.stok_gudang),
    total_saat_ini: num(p.stok) + num(p.stok_gudang),
    avco_saat_ini: num(p.harga_pokok_avco),
    updated_at: p.updated_at ?? null,
  };
  const idProdukMaster: number | null = p.id_produk_master ?? null;
  const hppFallback = num(p.harga_modal) > 0 ? num(p.harga_modal) : null;

  // Tahap 2: baca ledger mutasi_stok lebih dulu bila tersedia dan sudah terisi.
  const ledger = await ambilMutasiStok(supabase, idProduk);
  if (ledger && ledger.length > 0) {
    return susunDariLedger(supabase, produk, idProdukMaster, start, end, ledger, hppFallback);
  }

  const gagal: string[] = [];

  const muat = async <T>(nama: string, fn: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await fn();
    } catch (error) {
      console.error(`Kartu stok: gagal memuat ${nama}:`, error);
      gagal.push(nama);
      return [];
    }
  };

  // ── Ambil semua sumber mutasi satu produk (semua waktu untuk simulasi saldo) ──
  const [avcoRows, bmRows, saleRows, returJualRows, returBeliRows, pindahRows, opnameRows] =
    await Promise.all([
      muat<AvcoRow>("riwayat avco", () =>
        fetchAllRows<AvcoRow>(supabase, (db, from, to) =>
          db
            .from("riwayat_avco")
            .select(
              "id, tanggal, jenis_mutasi, id_referensi, id_referensi_uuid, qty_masuk, qty_keluar, avco_sebelum, avco_sesudah"
            )
            .eq("id_produk", idProduk)
            .order("tanggal", { ascending: true })
            .range(from, to)
        )
      ),
      muat("barang masuk", () =>
        fetchAllRows(supabase, (db, from, to) =>
          db
            .from("barang_masuk")
            .select(
              "id, tgl_masuk, no_surat, status, voided_at, alasan_void, base_qty_added, jumlah, base_cost_per_piece, jenis_masuk, keterangan, id_supplier"
            )
            .eq("id_produk", idProduk)
            .order("id", { ascending: true })
            .range(from, to)
        )
      ),
      muat("penjualan", () =>
        fetchAllRows(supabase, (db, from, to) =>
          db
            .from("detail_transaksi_keluar")
            .select(
              `id, id_transaksi, qty, harga_pokok_satuan, satuan_jual, qty_satuan,
               transaksi_keluar!inner(id, no_transaksi, tgl_transaksi, status, id_pelanggan)`
            )
            .eq("id_produk", idProduk)
            .order("id", { ascending: true })
            .range(from, to)
        )
      ),
      muat("retur penjualan", () =>
        fetchAllRows(supabase, (db, from, to) =>
          db
            .from("detail_retur_penjualan")
            .select(
              `id, id_retur, qty_retur, harga_pokok_satuan,
               retur_penjualan!inner(id, no_retur, tgl_retur, status, id_transaksi, voided_at, alasan_void)`
            )
            .eq("id_produk", idProduk)
            .order("id", { ascending: true })
            .range(from, to)
        )
      ),
      muat("retur pembelian", () =>
        fetchAllRows(supabase, (db, from, to) =>
          db
            .from("detail_retur_pembelian")
            .select(
              `id, id_retur, qty_retur, harga_pokok,
               retur_pembelian!inner(id, no_retur, tgl_retur, id_supplier, id_barang_masuk, keterangan)`
            )
            .eq("id_produk", idProduk)
            .order("id", { ascending: true })
            .range(from, to)
        )
      ),
      muat("pindah barang", () =>
        fetchAllRows(supabase, (db, from, to) =>
          db
            .from("detail_perpindahan_barang")
            .select(
              `id, qty_base, keterangan,
               perpindahan_barang!inner(id, nomor_do, tgl_perpindahan, arah, status, voided_at, alasan_void, created_at, id_pelaksana, keterangan)`
            )
            .eq("id_produk", idProduk)
            .order("id", { ascending: true })
            .range(from, to)
        )
      ),
      muat("stok opname", () =>
        fetchAllRows(supabase, (db, from, to) =>
          db
            .from("stok_opname")
            .select(
              `id, tgl_opname, selisih, selisih_gudang, klasifikasi, keterangan, harga_pokok_snap, id_sesi,
               sesi_stok_opname!inner(id, no_sesi, status, tgl_sesi, applied_at, keterangan)`
            )
            .eq("id_produk", idProduk)
            .eq("sesi_stok_opname.status", "SELESAI")
            .not("id_sesi", "is", null)
            .order("id", { ascending: true })
            .range(from, to)
        )
      ),
    ]);

  // ── Nama supplier, pelanggan, pengguna (lookup terpisah, aman untuk jumlah kecil) ──
  const supplierIds = new Set<number>();
  const pelangganIds = new Set<number>();
  const penggunaIds = new Set<number>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of bmRows as any[]) {
    if (row.id_supplier != null) supplierIds.add(Number(row.id_supplier));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of returBeliRows as any[]) {
    const h = Array.isArray(row.retur_pembelian) ? row.retur_pembelian[0] : row.retur_pembelian;
    if (h?.id_supplier != null) supplierIds.add(Number(h.id_supplier));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of saleRows as any[]) {
    const tx = Array.isArray(row.transaksi_keluar) ? row.transaksi_keluar[0] : row.transaksi_keluar;
    if (tx?.id_pelanggan != null) pelangganIds.add(Number(tx.id_pelanggan));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of pindahRows as any[]) {
    const h = Array.isArray(row.perpindahan_barang) ? row.perpindahan_barang[0] : row.perpindahan_barang;
    if (h?.id_pelaksana != null) penggunaIds.add(Number(h.id_pelaksana));
  }

  const ambilNama = async (
    tabel: string,
    kolomId: string,
    kolomNama: string,
    ids: Set<number>
  ): Promise<Map<number, string>> => {
    const map = new Map<number, string>();
    if (ids.size === 0) return map;
    try {
      const { data } = await supabase
        .from(tabel)
        .select(`${kolomId}, ${kolomNama}`)
        .in(kolomId, [...ids]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const row of (data ?? []) as any[]) {
        map.set(Number(row[kolomId]), String(row[kolomNama] ?? ""));
      }
    } catch (error) {
      console.error(`Kartu stok: gagal memuat nama ${tabel}:`, error);
    }
    return map;
  };

  const [supplierMap, pelangganMap, penggunaMap] = await Promise.all([
    ambilNama("supplier", "id", "nama_supplier", supplierIds),
    ambilNama("pelanggan", "id", "nama_pelanggan", pelangganIds),
    ambilNama("pengguna", "id", "nama", penggunaIds),
  ]);

  // ── Susun event mutasi ────────────────────────────────────────────────────
  const events: EventInternal[] = [];
  let urutan = 0;
  const pushEvent = (
    e: Omit<
      EventInternal,
      | "urutan"
      | "tanggal"
      | "jam"
      | "qtyGudang"
      | "qtyDisplay"
      | "saldoGudang"
      | "saldoDisplay"
      | "saldoTotal"
      | "avcoSetelah"
    >
  ) => {
    events.push({
      ...e,
      urutan: urutan++,
      tanggal: tanggalWib(e.tsMs),
      jam: jamWib(e.tsMs),
      qtyGudang: 0,
      qtyDisplay: 0,
      saldoGudang: 0,
      saldoDisplay: 0,
      saldoTotal: 0,
      avcoSetelah: null,
    });
  };

  // 1. Barang masuk (pembelian + pembatalan)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const raw of bmRows as any[]) {
    const qty = num(raw.base_qty_added ?? raw.jumlah);
    if (qty <= 0) continue;
    const id = Number(raw.id);
    const noDok = (raw.no_surat && String(raw.no_surat).trim()) || `BM-${id}`;
    const supplierName = raw.id_supplier != null ? supplierMap.get(Number(raw.id_supplier)) ?? null : null;
    const ketBagian = [
      supplierName,
      labelJenisMasuk(raw.jenis_masuk),
      raw.keterangan ? String(raw.keterangan) : null,
    ].filter(Boolean);
    const ts = waktuMs(raw.tgl_masuk);
    pushEvent({
      key: `bm-${id}`,
      tsMs: ts,
      prioritas: PRIORITAS.pembelian,
      jenis: "PEMBELIAN",
      no_dokumen: noDok,
      keterangan: ketBagian.join(" · ") || "Pembelian",
      pelanggan_supplier: supplierName,
      arah: "MASUK",
      totalDelta: qty,
      qtyPindah: 0,
      gudangDelta: qty,
      displayDelta: 0,
      pakaiDisplayDulu: false,
      avcoKey: avcoKeyOf("pembelian", id, null),
      hppSebelum: null,
      hppSesudah: null,
      avcoLangsung: null,
      sumber: "barang_masuk",
      idReferensi: id,
      catatan: null,
    });

    if (String(raw.status).toUpperCase() === "DIVOID") {
      const tsv = waktuMs(raw.voided_at, raw.tgl_masuk);
      const ketVoid = [
        supplierName,
        "(VOID)",
        raw.alasan_void ? String(raw.alasan_void) : null,
      ].filter(Boolean);
      pushEvent({
        key: `bm-void-${id}`,
        tsMs: tsv,
        prioritas: PRIORITAS.pembelian,
        jenis: "PEMBATALAN PEMBELIAN",
        no_dokumen: `${noDok} (VOID)`,
        keterangan: ketVoid.join(" · ") || "Pembatalan pembelian",
        pelanggan_supplier: supplierName,
        arah: "KELUAR",
        totalDelta: -qty,
        qtyPindah: 0,
        gudangDelta: -qty,
        displayDelta: 0,
        pakaiDisplayDulu: false,
        avcoKey: avcoKeyOf("retur_beli", id, null),
        hppSebelum: null,
        hppSesudah: null,
        avcoLangsung: null,
        sumber: "barang_masuk",
        idReferensi: id,
        catatan: null,
      });
    }
  }

  // 2. Penjualan (berhasil + asal yang dibatalkan tetap tampil)
  const txById = new Map<number, { no_transaksi: string | number | null; id_pelanggan: number | null }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const raw of saleRows as any[]) {
    const tx = Array.isArray(raw.transaksi_keluar) ? raw.transaksi_keluar[0] : raw.transaksi_keluar;
    if (!tx) continue;
    const txId = Number(tx.id);
    txById.set(txId, {
      no_transaksi: tx.no_transaksi ?? null,
      id_pelanggan: tx.id_pelanggan != null ? Number(tx.id_pelanggan) : null,
    });

    const qty = num(raw.qty);
    if (qty <= 0) continue;
    const pelangganName =
      tx.id_pelanggan != null ? pelangganMap.get(Number(tx.id_pelanggan)) ?? null : null;
    const satuanJual = raw.satuan_jual ? String(raw.satuan_jual) : null;
    const qtySatuan = raw.qty_satuan != null ? num(raw.qty_satuan) : null;
    const suffix = satuanJual && qtySatuan != null ? ` (${qtySatuan} ${satuanJual})` : "";
    const noDok =
      tx.no_transaksi != null && String(tx.no_transaksi).trim() !== ""
        ? String(tx.no_transaksi)
        : `TRX-${txId}`;
    const ts = waktuMs(tx.tgl_transaksi);

    pushEvent({
      key: `jual-${raw.id}`,
      tsMs: ts,
      prioritas: PRIORITAS.penjualan,
      jenis: "PENJUALAN",
      no_dokumen: noDok,
      keterangan: `${pelangganName || "UMUM"}${suffix}`,
      pelanggan_supplier: pelangganName || "UMUM",
      arah: "KELUAR",
      totalDelta: -qty,
      qtyPindah: 0,
      gudangDelta: null,
      displayDelta: null,
      pakaiDisplayDulu: true,
      avcoKey: avcoKeyOf("penjualan", txId, null),
      hppSebelum: null,
      hppSesudah: null,
      avcoLangsung: null,
      hppFallback: nullableNum(raw.harga_pokok_satuan) ?? undefined,
      sumber: "transaksi_keluar",
      idReferensi: txId,
      catatan: null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  }

  // 3. Pembatalan penjualan (void transaksi) dari riwayat_avco jenis retur_jual, ref transaksi, uuid null
  const avcoTerpakai = new Set<string>();

  for (const avco of avcoRows) {
    if (avco.jenis_mutasi !== "retur_jual") continue;
    if (avco.id_referensi_uuid != null) continue; // retur penjualan aktif, ditangani terpisah
    if (avco.id_referensi == null) continue;
    const txId = Number(avco.id_referensi);
    const tx = txById.get(txId);
    const qty = num(avco.qty_masuk) > 0 ? num(avco.qty_masuk) : num(avco.qty_keluar);
    if (qty <= 0) continue;
    const pelangganId = tx?.id_pelanggan ?? null;
    const pelangganName = pelangganId != null ? pelangganMap.get(pelangganId) ?? null : null;
    const noDok =
      tx?.no_transaksi != null && String(tx.no_transaksi).trim() !== ""
        ? `${tx.no_transaksi} (VOID)`
        : `TRX-${txId} (VOID)`;
    avcoTerpakai.add(avco.id);
    pushEvent({
      key: `void-jual-${avco.id}`,
      tsMs: waktuMs(avco.tanggal),
      prioritas: PRIORITAS.penjualan,
      jenis: "PEMBATALAN PENJUALAN",
      no_dokumen: noDok,
      keterangan: `${pelangganName || "UMUM"} (VOID)`,
      pelanggan_supplier: pelangganName || "UMUM",
      arah: "MASUK",
      totalDelta: qty,
      qtyPindah: 0,
      gudangDelta: 0,
      displayDelta: qty,
      pakaiDisplayDulu: false,
      avcoKey: null,
      hppSebelum: nullableNum(avco.avco_sebelum),
      hppSesudah: nullableNum(avco.avco_sesudah) ?? nullableNum(avco.avco_sebelum),
      avcoLangsung: avco,
      hppFallback: undefined,
      sumber: "riwayat_avco",
      idReferensi: txId,
      catatan: null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  }

  // 4. Retur penjualan (aktif dan dibatalkan)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const raw of returJualRows as any[]) {
    const h = Array.isArray(raw.retur_penjualan) ? raw.retur_penjualan[0] : raw.retur_penjualan;
    if (!h) continue;
    const qty = num(raw.qty_retur);
    if (qty <= 0) continue;
    const returId = String(h.id);
    const txId = h.id_transaksi != null ? Number(h.id_transaksi) : null;
    const tx = txId != null ? txById.get(txId) : undefined;
    const pelangganName =
      tx?.id_pelanggan != null ? pelangganMap.get(tx.id_pelanggan) ?? null : null;
    const noDok =
      (h.no_retur && String(h.no_retur).trim()) || `RETUR-JUAL-${returId.slice(0, 8)}`;
    const noTrx = tx?.no_transaksi != null ? String(tx.no_transaksi) : null;
    const ket = [pelangganName || "UMUM", noTrx ? `No. ${noTrx}` : null].filter(Boolean).join(" · ");
    const fallback = nullableNum(raw.harga_pokok_satuan) ?? undefined;
    const status = String(h.status || "").toUpperCase();

    if (status === "AKTIF" || status === "DIBATALKAN") {
      pushEvent({
        key: `retur-jual-${raw.id}`,
        tsMs: waktuMs(h.tgl_retur),
        prioritas: PRIORITAS.retur_jual,
        jenis: "RETUR JUAL",
        no_dokumen: noDok,
        keterangan: ket,
        pelanggan_supplier: pelangganName,
        arah: "MASUK",
        totalDelta: qty,
        qtyPindah: 0,
        gudangDelta: 0,
        displayDelta: qty,
        pakaiDisplayDulu: false,
        avcoKey: avcoKeyOf("retur_jual", txId, returId),
        hppSebelum: null,
        hppSesudah: null,
        avcoLangsung: null,
        hppFallback: fallback,
        sumber: "retur_penjualan",
        idReferensi: returId,
        catatan: null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    }

    if (status === "DIBATALKAN") {
      const tsv = waktuMs(h.voided_at, h.tgl_retur);
      pushEvent({
        key: `retur-jual-void-${raw.id}`,
        tsMs: tsv,
        prioritas: PRIORITAS.retur_jual,
        jenis: "PEMBATALAN RETUR JUAL",
        no_dokumen: `${noDok} (VOID)`,
        keterangan: `${ket} (VOID)`,
        pelanggan_supplier: pelangganName,
        arah: "KELUAR",
        totalDelta: -qty,
        qtyPindah: 0,
        gudangDelta: null,
        displayDelta: null,
        pakaiDisplayDulu: true,
        avcoKey: avcoKeyOf("koreksi", null, returId),
        hppSebelum: null,
        hppSesudah: null,
        avcoLangsung: null,
        hppFallback: fallback,
        sumber: "retur_penjualan",
        idReferensi: returId,
        catatan: null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    }
  }

  // 5. Retur pembelian
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const raw of returBeliRows as any[]) {
    const h = Array.isArray(raw.retur_pembelian) ? raw.retur_pembelian[0] : raw.retur_pembelian;
    if (!h) continue;
    const qty = num(raw.qty_retur);
    if (qty <= 0) continue;
    const returId = String(h.id);
    const supplierName =
      h.id_supplier != null ? supplierMap.get(Number(h.id_supplier)) ?? null : null;
    const noDok =
      (h.no_retur && String(h.no_retur).trim()) || `RETUR-BELI-${returId.slice(0, 8)}`;
    pushEvent({
      key: `retur-beli-${raw.id}`,
      tsMs: waktuMs(h.tgl_retur),
      prioritas: PRIORITAS.retur_beli,
      jenis: "RETUR BELI",
      no_dokumen: noDok,
      keterangan: [supplierName, h.keterangan ? String(h.keterangan) : null]
        .filter(Boolean)
        .join(" · "),
      pelanggan_supplier: supplierName,
      arah: "KELUAR",
      totalDelta: -qty,
      qtyPindah: 0,
      gudangDelta: -qty,
      displayDelta: 0,
      pakaiDisplayDulu: false,
      avcoKey: avcoKeyOf("retur_beli", null, returId),
      hppSebelum: null,
      hppSesudah: null,
      avcoLangsung: null,
      hppFallback: nullableNum(raw.harga_pokok) ?? undefined,
      sumber: "retur_pembelian",
      idReferensi: returId,
      catatan: null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  }

  // 6. Pindah barang (aktif dan dibatalkan)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const raw of pindahRows as any[]) {
    const h = Array.isArray(raw.perpindahan_barang) ? raw.perpindahan_barang[0] : raw.perpindahan_barang;
    if (!h) continue;
    const qty = num(raw.qty_base);
    if (qty <= 0) continue;
    const arahPindah = String(h.arah || "").toUpperCase();
    const keDisplay = arahPindah === "GUDANG_KE_DISPLAY";
    const pelaksana =
      h.id_pelaksana != null ? penggunaMap.get(Number(h.id_pelaksana)) ?? null : null;
    const ketBagian = [
      keDisplay ? "Gudang ke Display" : "Display ke Gudang",
      raw.keterangan ? String(raw.keterangan) : null,
      h.keterangan && h.keterangan !== raw.keterangan ? String(h.keterangan) : null,
      pelaksana,
    ].filter(Boolean);
    const noDok = (h.nomor_do && String(h.nomor_do).trim()) || `DO-${h.id}`;
    const ts = waktuMs(h.created_at, h.tgl_perpindahan);

    pushEvent({
      key: `pindah-${raw.id}`,
      tsMs: ts,
      prioritas: PRIORITAS.pindah,
      jenis: "PINDAH BARANG",
      no_dokumen: noDok,
      keterangan: ketBagian.join(" · "),
      pelanggan_supplier: null,
      arah: "PINDAH",
      totalDelta: 0,
      qtyPindah: qty,
      gudangDelta: keDisplay ? -qty : qty,
      displayDelta: keDisplay ? qty : -qty,
      pakaiDisplayDulu: false,
      avcoKey: null,
      hppSebelum: produk.avco_saat_ini,
      hppSesudah: null,
      avcoLangsung: null,
      sumber: "perpindahan_barang",
      idReferensi: Number(h.id),
      catatan: null,
    });

    if (String(h.status || "").toUpperCase() === "DIVOID") {
      const tsv = waktuMs(h.voided_at, h.created_at);
      const ketVoid = [
        keDisplay ? "Gudang ke Display" : "Display ke Gudang",
        "(VOID)",
        h.alasan_void ? String(h.alasan_void) : null,
      ].filter(Boolean);
      pushEvent({
        key: `pindah-void-${raw.id}`,
        tsMs: tsv,
        prioritas: PRIORITAS.pindah,
        jenis: "PEMBATALAN PINDAH BARANG",
        no_dokumen: `${noDok} (VOID)`,
        keterangan: ketVoid.join(" · "),
        pelanggan_supplier: null,
        arah: "PINDAH",
        totalDelta: 0,
        qtyPindah: qty,
        gudangDelta: keDisplay ? qty : -qty,
        displayDelta: keDisplay ? -qty : qty,
        pakaiDisplayDulu: false,
        avcoKey: null,
        hppSebelum: produk.avco_saat_ini,
        hppSesudah: null,
        avcoLangsung: null,
        sumber: "perpindahan_barang",
        idReferensi: Number(h.id),
        catatan: null,
      });
    }
  }

  // 7. Stok opname (sesi SELESAI)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const raw of opnameRows as any[]) {
    const s = Array.isArray(raw.sesi_stok_opname) ? raw.sesi_stok_opname[0] : raw.sesi_stok_opname;
    if (!s) continue;
    const selisihDisplay = num(raw.selisih);
    const selisihGudang = num(raw.selisih_gudang);
    const delta = selisihDisplay + selisihGudang;
    if (delta === 0) continue;
    const ts = raw.applied_at
      ? waktuMs(raw.applied_at)
      : s.applied_at
        ? waktuMs(s.applied_at)
        : waktuMs(raw.tgl_opname ?? s.tgl_sesi);
    const noDok = (s.no_sesi && String(s.no_sesi).trim()) || `OPNAME-${raw.id}`;
    const ket = [
      raw.klasifikasi ? String(raw.klasifikasi) : null,
      raw.keterangan ? String(raw.keterangan) : s.keterangan ? String(s.keterangan) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    pushEvent({
      key: `opname-${raw.id}`,
      tsMs: ts,
      prioritas: PRIORITAS.opname,
      jenis: "STOK OPNAME",
      no_dokumen: noDok,
      keterangan: ket || "Penyesuaian stok opname",
      pelanggan_supplier: null,
      arah: delta > 0 ? "MASUK" : "KELUAR",
      totalDelta: delta,
      qtyPindah: 0,
      gudangDelta: selisihGudang,
      displayDelta: selisihDisplay,
      pakaiDisplayDulu: false,
      avcoKey: avcoKeyOf("koreksi", Number(raw.id), null),
      hppSebelum: null,
      hppSesudah: null,
      avcoLangsung: null,
      hppFallback: nullableNum(raw.harga_pokok_snap) ?? undefined,
      sumber: "stok_opname",
      idReferensi: Number(raw.id),
      catatan: null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  }

  // 8. Isi stok paket (hanya yang tercatat di riwayat_avco sebagai pembelian tanpa referensi)
  for (const avco of avcoRows) {
    if (avco.jenis_mutasi !== "pembelian" || avco.id_referensi != null) continue;
    const qty = num(avco.qty_masuk);
    if (qty <= 0) continue;
    avcoTerpakai.add(avco.id);
    pushEvent({
      key: `paket-${avco.id}`,
      tsMs: waktuMs(avco.tanggal),
      prioritas: PRIORITAS.pembelian,
      jenis: "ISI STOK PAKET",
      no_dokumen: `PAKET-${avco.id.slice(0, 8)}`,
      keterangan: "Isi stok paket dari master",
      pelanggan_supplier: null,
      arah: "MASUK",
      totalDelta: qty,
      qtyPindah: 0,
      gudangDelta: qty,
      displayDelta: 0,
      pakaiDisplayDulu: false,
      avcoKey: null,
      hppSebelum: nullableNum(avco.avco_sebelum),
      hppSesudah: nullableNum(avco.avco_sesudah) ?? nullableNum(avco.avco_sebelum),
      avcoLangsung: avco,
      sumber: "riwayat_avco",
      idReferensi: avco.id.slice(0, 8),
      catatan: null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  }

  // ── Cocokkan HPP dari riwayat_avco ───────────────────────────────────────
  const buckets = new Map<string, AvcoRow[]>();
  for (const avco of avcoRows) {
    if (avcoTerpakai.has(avco.id)) continue;
    const key = avcoKeyOf(
      avco.jenis_mutasi,
      avco.id_referensi,
      avco.id_referensi_uuid
    );
    const list = buckets.get(key) ?? [];
    list.push(avco);
    buckets.set(key, list);
  }

  const ambilAvco = (key: string, tsMs: number): AvcoRow | null => {
    const list = buckets.get(key);
    if (!list || list.length === 0) return null;
    let bestIdx = 0;
    let bestSelisih = Infinity;
    for (let i = 0; i < list.length; i++) {
      const selisih = Math.abs(waktuMs(list[i].tanggal) - tsMs);
      if (selisih < bestSelisih) {
        bestSelisih = selisih;
        bestIdx = i;
      }
    }
    const [row] = list.splice(bestIdx, 1);
    return row ?? null;
  };

  for (const ev of events) {
    if (ev.hppSebelum != null || ev.hppSesudah != null) continue;
    if (!ev.avcoKey) continue;
    const avco = ambilAvco(ev.avcoKey, ev.tsMs);
    if (avco) {
      ev.hppSebelum = nullableNum(avco.avco_sebelum);
      ev.hppSesudah = nullableNum(avco.avco_sesudah) ?? ev.hppSebelum;
    } else if (ev.hppFallback != null) {
      // fallback ke kolom HPP dokumen (bila ada)
      ev.hppSebelum = ev.hppFallback;
      ev.hppSesudah = null;
    }
  }

  return finalisasiKartuStok(produk, idProdukMaster, start, end, events, gagal, hppFallback);
}

interface MutasiStokRow {
  id: number;
  tanggal: string;
  jenis: string;
  qty: number;
  qty_gudang: number | null;
  qty_display: number | null;
  avco_sebelum: number | null;
  avco_sesudah: number | null;
  no_dokumen: string | null;
  id_referensi: number | null;
  ref_uuid: string | null;
  keterangan: string | null;
  id_pelanggan: number | null;
  id_supplier: number | null;
  id_pengguna: number | null;
}

const JENIS_LEDGER_LABEL: Record<string, string> = {
  PEMBELIAN: "PEMBELIAN",
  PEMBATALAN_PEMBELIAN: "PEMBATALAN PEMBELIAN",
  KOREKSI_PEMBELIAN: "KOREKSI PEMBELIAN",
  PENJUALAN: "PENJUALAN",
  PEMBATALAN_PENJUALAN: "PEMBATALAN PENJUALAN",
  RETUR_JUAL: "RETUR JUAL",
  PEMBATALAN_RETUR_JUAL: "PEMBATALAN RETUR JUAL",
  RETUR_BELI: "RETUR BELI",
  PINDAH_BARANG: "PINDAH BARANG",
  PEMBATALAN_PINDAH_BARANG: "PEMBATALAN PINDAH BARANG",
  STOK_OPNAME: "STOK OPNAME",
  ISI_STOK_PAKET: "ISI STOK PAKET",
};

function prioritasLedger(jenisKode: string): number {
  if (jenisKode === "PEMBELIAN" || jenisKode === "PEMBATALAN_PEMBELIAN" || jenisKode === "KOREKSI_PEMBELIAN" || jenisKode === "ISI_STOK_PAKET") return 1;
  if (jenisKode.includes("PINDAH")) return 2;
  if (jenisKode.includes("RETUR_JUAL")) return 3;
  if (jenisKode.includes("PENJUALAN")) return 4;
  if (jenisKode.includes("RETUR_BELI")) return 5;
  if (jenisKode.includes("OPNAME")) return 6;
  return 7;
}

async function ambilMutasiStok(
  supabase: SupabaseClient,
  idProduk: number
): Promise<MutasiStokRow[] | null> {
  try {
    return await fetchAllRows<MutasiStokRow>(supabase, (db, from, to) =>
      db
        .from("mutasi_stok")
        .select(
          "id, tanggal, jenis, qty, qty_gudang, qty_display, avco_sebelum, avco_sesudah, no_dokumen, id_referensi, ref_uuid, keterangan, id_pelanggan, id_supplier, id_pengguna"
        )
        .eq("id_produk", idProduk)
        .order("tanggal", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    );
  } catch (error) {
    console.warn(
      "Kartu stok: ledger mutasi_stok belum tersedia, memakai penyusun Tahap 1.",
      error
    );
    return null;
  }
}

async function ambilNamaMap(
  supabase: SupabaseClient,
  tabel: string,
  kolomId: string,
  kolomNama: string,
  ids: Set<number>
): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (ids.size === 0) return map;
  try {
    const { data } = await supabase
      .from(tabel)
      .select(`${kolomId}, ${kolomNama}`)
      .in(kolomId, [...ids]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const row of (data ?? []) as any[]) {
      map.set(Number(row[kolomId]), String(row[kolomNama] ?? ""));
    }
  } catch (error) {
    console.error(`Kartu stok: gagal memuat nama ${tabel}:`, error);
  }
  return map;
}

async function susunDariLedger(
  supabase: SupabaseClient,
  produk: KartuStokProduk,
  idProdukMaster: number | null,
  start: string,
  end: string,
  rows: MutasiStokRow[],
  hppFallback: number | null
): Promise<KartuStokResult> {
  const pelangganIds = new Set<number>();
  const supplierIds = new Set<number>();
  const penggunaIds = new Set<number>();
  for (const r of rows) {
    if (r.id_pelanggan != null) pelangganIds.add(Number(r.id_pelanggan));
    if (r.id_supplier != null) supplierIds.add(Number(r.id_supplier));
    if (r.id_pengguna != null) penggunaIds.add(Number(r.id_pengguna));
  }
  const [pelangganMap, supplierMap, penggunaMap, opnameRes] = await Promise.all([
    ambilNamaMap(supabase, "pelanggan", "id", "nama_pelanggan", pelangganIds),
    ambilNamaMap(supabase, "supplier", "id", "nama_supplier", supplierIds),
    ambilNamaMap(supabase, "pengguna", "id", "nama", penggunaIds),
    supabase
      .from("stok_opname")
      .select(
        `id, tgl_opname, selisih, selisih_gudang, klasifikasi, keterangan, harga_pokok_snap,
         created_at, dihitung, stok_sistem, stok_sistem_gudang, stok_fisik, stok_fisik_gudang,
         sesi_stok_opname!inner(id, no_sesi, status, tgl_sesi, applied_at, keterangan)`
      )
      .eq("id_produk", produk.id)
      .eq("sesi_stok_opname.status", "SELESAI")
      .not("id_sesi", "is", null)
      .order("created_at", { ascending: true }),
  ]);

  const hppEfektif = (value: number | null): number | null => {
    if (value != null && value > 0) return value;
    if (hppFallback != null) return hppFallback;
    return value;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const opnameList = (opnameRes.data ?? []) as any[];
  const pivotRaw =
    [...opnameList]
      .reverse()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .find((o: any) => o.dihitung !== false && o.stok_fisik != null && o.stok_fisik_gudang != null) ?? null;
  const pivotSesi = pivotRaw
    ? Array.isArray(pivotRaw.sesi_stok_opname)
      ? pivotRaw.sesi_stok_opname[0]
      : pivotRaw.sesi_stok_opname
    : null;
  const pivotNoSesi = pivotSesi?.no_sesi ? String(pivotSesi.no_sesi) : null;

  const events: EventInternal[] = [];
  let urutan = 0;

  for (const r of rows) {
    const jenisKode = String(r.jenis || "").toUpperCase();
    const isOpname = jenisKode === "STOK_OPNAME" || jenisKode === "STOK OPNAME";
    const isPivotLedger =
      pivotRaw != null &&
      isOpname &&
      ((pivotNoSesi != null && String(r.no_dokumen ?? "").trim() === pivotNoSesi) ||
        Number(r.id_referensi) === Number(pivotRaw.id));
    if (isPivotLedger) continue;

    const tsMs = new Date(r.tanggal).getTime();
    const isPindah = jenisKode.includes("PINDAH");
    const qty = num(r.qty);
    const totalDelta = isPindah ? 0 : qty;
    const punyaSplit = r.qty_gudang != null && r.qty_display != null;
    const splitOnlyOpname =
      isOpname && qty === 0 && (num(r.qty_gudang) !== 0 || num(r.qty_display) !== 0);
    const arah: ArahMutasi =
      isPindah || splitOnlyOpname ? "PINDAH" : qty >= 0 ? "MASUK" : "KELUAR";
    const pakaiDisplayDulu = !isPindah && !punyaSplit && qty < 0;
    const gudangDelta = punyaSplit
      ? num(r.qty_gudang)
      : !isPindah && !pakaiDisplayDulu
        ? 0
        : null;
    const displayDelta = punyaSplit
      ? num(r.qty_display)
      : !isPindah && !pakaiDisplayDulu
        ? totalDelta
        : null;
    const pelangganNama =
      r.id_pelanggan != null ? pelangganMap.get(Number(r.id_pelanggan)) ?? null : null;
    const supplierNama =
      r.id_supplier != null ? supplierMap.get(Number(r.id_supplier)) ?? null : null;
    const penggunaNama =
      r.id_pengguna != null ? penggunaMap.get(Number(r.id_pengguna)) ?? null : null;
    const label = JENIS_LEDGER_LABEL[jenisKode] ?? jenisKode.replace(/_/g, " ");
    const noDok = (r.no_dokumen && String(r.no_dokumen).trim()) || label;
    let keterangan = (r.keterangan && String(r.keterangan).trim()) || "";
    if (!keterangan) {
      keterangan = penggunaNama ? `${label} · ${penggunaNama}` : label;
    }
    let hppSebelum = hppEfektif(nullableNum(r.avco_sebelum));
    const hppSesudah = hppEfektif(nullableNum(r.avco_sesudah));
    if (isPindah && hppSebelum == null && hppSesudah == null) {
      hppSebelum = hppEfektif(produk.avco_saat_ini);
    }
    events.push({
      key: `ledger-${r.id}`,
      tsMs,
      tanggal: tanggalWib(tsMs),
      jam: jamWib(tsMs),
      prioritas: prioritasLedger(jenisKode),
      urutan: urutan++,
      jenis: label,
      no_dokumen: noDok,
      keterangan,
      pelanggan_supplier: pelangganNama ?? supplierNama ?? null,
      arah,
      totalDelta,
      qtyPindah: isPindah ? Math.abs(qty) : 0,
      gudangDelta,
      displayDelta,
      pakaiDisplayDulu,
      avcoKey: null,
      hppSebelum,
      hppSesudah,
      avcoLangsung: null,
      hppFallback: null,
      sumber: "mutasi_stok",
      idReferensi: r.id_referensi ?? r.ref_uuid ?? null,
      catatan: null,
      qtyGudang: 0,
      qtyDisplay: 0,
      saldoGudang: 0,
      saldoDisplay: 0,
      saldoTotal: 0,
      avcoSetelah: null,
    });
  }

  if (pivotRaw && pivotSesi) {
    const snapDisplay = num(pivotRaw.stok_sistem);
    const snapGudang = num(pivotRaw.stok_sistem_gudang);
    const fisikDisplay = num(pivotRaw.stok_fisik);
    const fisikGudang = num(pivotRaw.stok_fisik_gudang);
    const deltaTotal = bersih(fisikDisplay + fisikGudang - snapDisplay - snapGudang);
    const tsMs = waktuMs(
      pivotRaw.created_at ?? pivotRaw.tgl_opname ?? pivotSesi.tgl_sesi
    );
    const noDok = pivotNoSesi || `OPNAME-${pivotRaw.id}`;
    const ket = [
      pivotRaw.klasifikasi ? String(pivotRaw.klasifikasi) : null,
      pivotRaw.keterangan
        ? String(pivotRaw.keterangan)
        : pivotSesi.keterangan
          ? String(pivotSesi.keterangan)
          : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const hppPivot =
      hppEfektif(nullableNum(pivotRaw.harga_pokok_snap)) ??
      hppEfektif(produk.avco_saat_ini);
    events.push({
      key: `opname-pivot-${pivotRaw.id}`,
      tsMs,
      tanggal: tanggalWib(tsMs),
      jam: jamWib(tsMs),
      prioritas: PRIORITAS.opname,
      urutan: urutan++,
      jenis: "STOK OPNAME",
      no_dokumen: noDok,
      keterangan: ket || "Penyesuaian stok opname",
      pelanggan_supplier: null,
      arah: deltaTotal > 0.0001 ? "MASUK" : deltaTotal < -0.0001 ? "KELUAR" : "PINDAH",
      totalDelta: deltaTotal,
      qtyPindah: 0,
      gudangDelta: bersih(fisikGudang - snapGudang),
      displayDelta: bersih(fisikDisplay - snapDisplay),
      pakaiDisplayDulu: false,
      avcoKey: null,
      hppSebelum: hppPivot,
      hppSesudah: hppPivot,
      avcoLangsung: null,
      hppFallback: null,
      sumber: "stok_opname",
      idReferensi: pivotRaw.id,
      catatan: null,
      isPivot: true,
      pivotDisplay: fisikDisplay,
      pivotGudang: fisikGudang,
      pivotSnapDisplay: snapDisplay,
      pivotSnapGudang: snapGudang,
      qtyGudang: 0,
      qtyDisplay: 0,
      saldoGudang: 0,
      saldoDisplay: 0,
      saldoTotal: 0,
      avcoSetelah: null,
    });
  }

  return finalisasiKartuStok(produk, idProdukMaster, start, end, events, [], hppFallback);
}

function finalisasiKartuStok(
  produk: KartuStokProduk,
  idProdukMaster: number | null,
  start: string,
  end: string,
  events: EventInternal[],
  gagal: string[],
  hppFallback: number | null
): KartuStokResult {
  // ── Urutkan & hitung saldo ───────────────────────────────────────────────
  events.sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    if (a.prioritas !== b.prioritas) return a.prioritas - b.prioritas;
    if (a.urutan !== b.urutan) return a.urutan - b.urutan;
    return a.key.localeCompare(b.key);
  });

  const hppEfektif = (value: number | null): number | null => {
    if (value != null && value > 0) return value;
    if (hppFallback != null) return hppFallback;
    return value;
  };

  const pivotIndex = events.findIndex((e) => e.isPivot);
  let openingTotal: number;
  if (pivotIndex >= 0) {
    // Saldo sebelum opname bertambat ke snapshot sistem saat opname dihitung.
    let sumBefore = 0;
    for (let i = 0; i < pivotIndex; i++) sumBefore += events[i].totalDelta;
    const pivotEv = events[pivotIndex];
    const snapTotal = num(pivotEv.pivotSnapDisplay) + num(pivotEv.pivotSnapGudang);
    openingTotal = bersih(snapTotal - sumBefore);
  } else {
    // Saldo total bertambat ke stok terkini: total awal = stok kini - jumlah semua mutasi.
    const sumAll = events.reduce((acc, e) => acc + e.totalDelta, 0);
    openingTotal = bersih(produk.total_saat_ini - sumAll);
  }
  const awalDisplay = Math.max(openingTotal, 0);
  const awalGudang = bersih(openingTotal - awalDisplay);

  let total = openingTotal;
  let gudang = awalGudang;
  let display = awalDisplay;
  let avcoBerjalan: number | null = hppEfektif(produk.avco_saat_ini) ?? produk.avco_saat_ini;

  for (const ev of events) {
    if (ev.isPivot) {
      const prevGudang = gudang;
      const prevDisplay = display;
      const prevTotal = total;
      gudang = bersih(ev.pivotGudang ?? 0);
      display = bersih(ev.pivotDisplay ?? 0);
      total = bersih(gudang + display);
      ev.totalDelta = bersih(total - prevTotal);
      ev.qtyGudang = bersih(gudang - prevGudang);
      ev.qtyDisplay = bersih(display - prevDisplay);
      ev.gudangDelta = ev.qtyGudang;
      ev.displayDelta = ev.qtyDisplay;
      ev.arah =
        ev.totalDelta > 0.0001 ? "MASUK" : ev.totalDelta < -0.0001 ? "KELUAR" : "PINDAH";
      ev.qtyPindah = 0;
      ev.saldoGudang = bersih(gudang);
      ev.saldoDisplay = bersih(display);
      ev.saldoTotal = bersih(total);
      if (ev.hppSesudah != null) avcoBerjalan = ev.hppSesudah;
      ev.avcoSetelah = avcoBerjalan;
      continue;
    }

    if (ev.pakaiDisplayDulu) {
      const q = -ev.totalDelta;
      const dariDisplay = Math.min(Math.max(display, 0), q);
      const dariGudang = q - dariDisplay;
      display -= dariDisplay;
      gudang -= dariGudang;
      ev.qtyDisplay = bersih(-dariDisplay);
      ev.qtyGudang = bersih(-dariGudang);
    } else {
      const dg = ev.gudangDelta ?? 0;
      const dt = ev.displayDelta ?? 0;
      gudang += dg;
      display += dt;
      ev.qtyGudang = bersih(dg);
      ev.qtyDisplay = bersih(dt);
    }

    total += ev.totalDelta;
    ev.saldoGudang = bersih(gudang);
    ev.saldoDisplay = bersih(display);
    ev.saldoTotal = bersih(total);

    if (ev.hppSesudah != null) avcoBerjalan = ev.hppSesudah;
    ev.avcoSetelah = avcoBerjalan;
  }

  // Selisih akibat edit stok manual yang tidak punya dokumen: tampilkan sebagai
  // baris penyesuaian pada waktu update produk, supaya saldo akhir = stok sistem.
  let adaPenyesuaian = false;
  {
    const adjDisplay = bersih(produk.stok_display_saat_ini - display);
    const adjGudang = bersih(produk.stok_gudang_saat_ini - gudang);
    const adjTotal = bersih(adjDisplay + adjGudang);
    if (
      Math.abs(adjDisplay) > 0.01 ||
      Math.abs(adjGudang) > 0.01 ||
      Math.abs(produk.total_saat_ini - total) > 0.01
    ) {
      const lastTs = events.length > 0 ? events[events.length - 1].tsMs : 0;
      const updatedMs = produk.updated_at ? waktuMs(produk.updated_at) : Date.now();
      const nowMs = Math.max(updatedMs, lastTs + 1);
      const adjDate = tanggalWib(nowMs);
      const hppAdj = hppEfektif(produk.avco_saat_ini) ?? avcoBerjalan;
      const adjEvent: EventInternal = {
        key: "penyesuaian-stok-manual",
        tsMs: nowMs,
        tanggal: tanggalWib(nowMs),
        jam: jamWib(nowMs),
        prioritas: 9,
        urutan: urutanTerakhir(events),
        jenis: "PENYESUAIAN STOK",
        no_dokumen: "PENYESUAIAN",
        keterangan: "Selisih stok manual yang belum tercatat di riwayat",
        pelanggan_supplier: null,
        arah: adjTotal > 0.0001 ? "MASUK" : adjTotal < -0.0001 ? "KELUAR" : "PINDAH",
        totalDelta: adjTotal,
        qtyPindah: 0,
        gudangDelta: adjGudang,
        displayDelta: adjDisplay,
        pakaiDisplayDulu: false,
        avcoKey: null,
        hppSebelum: hppAdj,
        hppSesudah: hppAdj,
        avcoLangsung: null,
        hppFallback: null,
        sumber: "penyesuaian",
        idReferensi: null,
        catatan: null,
        qtyGudang: adjGudang,
        qtyDisplay: adjDisplay,
        saldoGudang: bersih(gudang + adjGudang),
        saldoDisplay: bersih(display + adjDisplay),
        saldoTotal: bersih(total + adjTotal),
        avcoSetelah: avcoBerjalan,
      };
      events.push(adjEvent);
      gudang = adjEvent.saldoGudang;
      display = adjEvent.saldoDisplay;
      total = adjEvent.saldoTotal;
      adaPenyesuaian = adjDate >= start && adjDate <= end;
    }
  }

  // ── Susun baris periode ──────────────────────────────────────────────────
  const sebelum = events.filter((e) => e.tanggal < start);
  const dalamPeriode = events.filter((e) => e.tanggal >= start && e.tanggal <= end);
  const sampaiAkhir = events.filter((e) => e.tanggal <= end);

  const keadaan = (ev: EventInternal | undefined) => ({
    gudang: ev ? ev.saldoGudang : awalGudang,
    display: ev ? ev.saldoDisplay : awalDisplay,
    total: ev ? ev.saldoTotal : openingTotal,
    avco: ev
      ? ev.avcoSetelah
      : hppEfektif(produk.avco_saat_ini) ?? produk.avco_saat_ini,
  });

  const awal = keadaan(sebelum[sebelum.length - 1]);
  const akhir = keadaan(sampaiAkhir[sampaiAkhir.length - 1]);

  let totalMasuk = 0;
  let totalKeluar = 0;
  const baris: KartuStokBaris[] = dalamPeriode.map((ev, idx) => {
    const magnitude = Math.abs(ev.totalDelta);
    if (ev.arah === "MASUK") totalMasuk += magnitude;
    if (ev.arah === "KELUAR") totalKeluar += magnitude;
    const qtyTampil = ev.arah === "PINDAH" ? ev.qtyPindah : ev.totalDelta;
    return {
      no: idx + 1,
      tanggal: ev.tanggal,
      jam: ev.jam,
      jenis: ev.jenis,
      no_dokumen: ev.no_dokumen,
      keterangan: ev.keterangan,
      pelanggan_supplier: ev.pelanggan_supplier,
      qty: bersih(qtyTampil),
      arah: ev.arah,
      qty_gudang: ev.qtyGudang,
      qty_display: ev.qtyDisplay,
      saldo_gudang: ev.saldoGudang,
      saldo_display: ev.saldoDisplay,
      saldo_total: ev.saldoTotal,
      hpp_sebelum: ev.hppSebelum,
      hpp_sesudah: ev.hppSesudah,
      sumber: ev.sumber,
      id_referensi: ev.idReferensi,
      catatan: ev.catatan,
    };
  });

  const avcoNilai = num(akhir.avco ?? produk.avco_saat_ini);
  const avcoNilaiEfektif = avcoNilai > 0 ? avcoNilai : hppFallback ?? avcoNilai;
  const nilaiAkhir = bersih(akhir.total * avcoNilaiEfektif);

  // ── Catatan kaki ─────────────────────────────────────────────────────────
  const catatan: string[] = [];
  if (!produk.hitung_stok) {
    catatan.push("Barang ini tidak menghitung stok di sistem POS.");
  }
  if (gagal.length > 0) {
    catatan.push(
      `Sebagian sumber mutasi gagal dimuat (${gagal.join(", ")}). Angka dapat belum lengkap.`
    );
  }
  if (events.some((e) => e.pakaiDisplayDulu && e.tanggal >= start && e.tanggal <= end)) {
    catatan.push(
      "Untuk penjualan lama, stok display dikurangi lebih dulu; bila tidak cukup, sisanya diambil dari gudang (sama seperti saat checkout). Saldo gudang dan display adalah perkiraan."
    );
  }
  if (pivotIndex >= 0) {
    catatan.push(
      "Saldo gudang dan display sejak stok opname mengikuti hasil hitung fisik opname."
    );
  }
  if (adaPenyesuaian) {
    catatan.push(
      "Ada penyesuaian stok manual yang belum tercatat di riwayat; ditampilkan sebagai baris PENYESUAIAN STOK."
    );
  }
  if (openingTotal < 0) {
    catatan.push(
      "Riwayat mutasi lama tidak lengkap. Saldo awal disesuaikan mengikuti stok terkini."
    );
  }
  const selisihSplit =
    Math.abs(gudang - produk.stok_gudang_saat_ini) +
    Math.abs(display - produk.stok_display_saat_ini);
  if (selisihSplit > 0.01) {
    catatan.push(
      "Perkiraan saldo gudang/display dapat berbeda dari stok sistem saat ini karena data lama tidak menyimpan pemisahan gudang dan display per transaksi."
    );
  }
  if (idProdukMaster != null) {
    catatan.push(
      "Produk ini adalah produk paket. Mutasi isi stok paket dari produk master tidak selalu tercatat per transaksi."
    );
  }
  if (events.some((e) => e.arah === "PINDAH" && e.sumber !== "mutasi_stok")) {
    catatan.push(
      "HPP untuk pindah barang ditampilkan satu angka AVCO saat ini karena pindah barang tidak mengubah AVCO."
    );
  }

  return {
    produk,
    periode: { start, end },
    saldo_awal: { gudang: awal.gudang, display: awal.display, total: awal.total },
    saldo_akhir: {
      gudang: akhir.gudang,
      display: akhir.display,
      total: akhir.total,
      nilai: nilaiAkhir,
    },
    baris,
    total_masuk: bersih(totalMasuk),
    total_keluar: bersih(totalKeluar),
    total_bersih: bersih(totalMasuk - totalKeluar),
    catatan,
  };
}

function urutanTerakhir(events: EventInternal[]): number {
  return events.reduce((max, e) => Math.max(max, e.urutan), -1) + 1;
}
