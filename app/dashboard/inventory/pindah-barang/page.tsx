import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import PindahBarangClient from "./pindah-barang-client";
import type { PenggunaRow, ProdukRow, RiwayatRow } from "./types";

export const metadata = { title: "Pindah Barang" };

interface PerpindahanHead {
  id: number;
  nomor_do: string;
  tgl_perpindahan: string;
  arah: "GUDANG_KE_DISPLAY" | "DISPLAY_KE_GUDANG";
  keterangan: string | null;
  status: string;
  alasan_void: string | null;
  created_at: string;
  id_pelaksana: number;
  id_admin: number;
}

interface PerpindahanDetailRow {
  id: number;
  id_perpindahan: number;
  id_produk: number;
  qty_input: number;
  satuan_input: string;
  conversion_ratio: number;
  qty_base: number;
  keterangan: string | null;
  produk: { nama_produk: string; sku: string | null } | null;
}

export default async function PindahBarangPage() {
  const supabase = await createClient();

  const [produkRes, penggunaRes, headRes] = await Promise.all([
    fetchAllRows(supabase, (db, from, to) =>
      db
        .from("produk")
        .select("id, nama_produk, sku, barcode, hitung_stok, stok, stok_gudang, jual_satuan, conversion_ratio")
        .order("nama_produk")
        .order("id")
        .range(from, to)
    ),
    supabase
      .from("pengguna")
      .select("id, nama, username, level")
      .eq("aktif", true)
      .order("nama"),
    supabase
      .from("perpindahan_barang")
      .select(
        "id, nomor_do, tgl_perpindahan, arah, keterangan, status, alasan_void, created_at, id_pelaksana, id_admin"
      )
      .order("tgl_perpindahan", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(500),
  ]);

  const heads = (headRes.data ?? []) as PerpindahanHead[];
  const headIds = heads.map((h) => h.id);

  let details: PerpindahanDetailRow[] = [];
  if (headIds.length > 0) {
    // fetchAllRows: detail bisa lebih dari 1000 baris (batas per request PostgREST).
    // Tanpa ini, baris barang lama hilang dari riwayat dan tidak ketemu saat dicari.
    details = await fetchAllRows<PerpindahanDetailRow>(supabase, (db, from, to) =>
      db
        .from("detail_perpindahan_barang")
        .select(
          "id, id_perpindahan, id_produk, qty_input, satuan_input, conversion_ratio, qty_base, keterangan, produk(nama_produk, sku)"
        )
        .in("id_perpindahan", headIds)
        .order("id")
        .range(from, to)
    );
  }

  const penggunaMap = new Map<number, PenggunaRow>();
  for (const p of (penggunaRes.data ?? []) as PenggunaRow[]) {
    penggunaMap.set(p.id, p);
  }

  // Riwayat dipecah per baris barang supaya mudah difilter per produk.
  const riwayat: RiwayatRow[] = heads.flatMap((head) =>
    details
      .filter((d) => d.id_perpindahan === head.id)
      .map((d) => ({
        id_dokumen: head.id,
        id_baris: d.id,
        nomor_do: head.nomor_do,
        tgl_perpindahan: head.tgl_perpindahan,
        arah: head.arah,
        status: head.status,
        alasan_void: head.alasan_void,
        keterangan: head.keterangan,
        created_at: head.created_at,
        nama_produk: d.produk?.nama_produk ?? "Produk dihapus",
        qty_input: Number(d.qty_input),
        satuan_input: d.satuan_input,
        qty_base: Number(d.qty_base),
        pelaksana: penggunaMap.get(head.id_pelaksana)?.nama || penggunaMap.get(head.id_pelaksana)?.username || "-",
        admin: penggunaMap.get(head.id_admin)?.nama || penggunaMap.get(head.id_admin)?.username || "-",
      }))
  );

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full md:max-h-screen md:overflow-hidden">
      <header className="shrink-0">
        <h1 className="text-4xl font-light tracking-tighter text-foreground">
          Pindah Barang
        </h1>
        <p className="text-muted-foreground mt-2">
          Catat surat perpindahan barang (DO) dari gudang ke display atau sebaliknya.
        </p>
      </header>

      <PindahBarangClient
        produk={(produkRes ?? []) as ProdukRow[]}
        pegawai={(penggunaRes.data ?? []) as PenggunaRow[]}
        riwayat={riwayat}
      />
    </div>
  );
}
