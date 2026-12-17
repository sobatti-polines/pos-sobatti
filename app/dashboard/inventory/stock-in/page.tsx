import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { getTodayWIB } from "@/lib/utils";
import { generateNomorPembelian } from "@/lib/nomor-pembelian";
import StockInClient, { type ReorderPrefill, type StockInStats } from "./stock-in-client";
import { canViewFinancials } from "@/lib/roles";

interface ReorderRawItem {
  id_produk: number;
  supplied_qty: number;
  supplied_unit: string | null;
  total_cost: number;
}

export default async function StockInPage({
  searchParams,
}: {
  searchParams: Promise<{ reorder?: string }>;
}) {
  const supabase = await createClient();
  const params = await searchParams;

  // fetchAllRows: PostgREST memotong di 1000 baris per request — tanpa ini
  // produk ke-1001+ tidak bisa dipilih untuk barang masuk.
  const [products, suppliersRes, satuanRes] = await Promise.all([
    fetchAllRows(supabase, (db, from, to) =>
      db.from("produk")
        .select(
          "id, nama_produk, barcode, default_purchase_unit, conversion_ratio, satuan(id, nama)"
        )
        .eq("hitung_stok", true)
        .is("id_produk_master", null)
        .order("nama_produk")
        .range(from, to)
    ).catch((e) => {
      console.error("Failed to fetch products:", e);
      return [];
    }),
    supabase.from("supplier").select("id, nama_supplier").order("nama_supplier"),
    supabase.from("satuan").select("id, nama").order("nama"),
  ]);

  interface RawStockInProduct {
    id: number;
    nama_produk: string;
    barcode: string | null;
    default_purchase_unit: string | null;
    conversion_ratio: number;
    satuan: { id: number; nama: string } | { id: number; nama: string }[] | null;
  }

  const productsParsed = (products ?? []).map((p: RawStockInProduct) => {
    const satuanNama = (Array.isArray(p.satuan) ? p.satuan[0] ?? null : p.satuan ?? null)?.nama ?? "pcs";
    return {
      id: p.id,
      nama_produk: p.nama_produk,
      barcode: p.barcode,
      inventory_unit: satuanNama,
      default_purchase_unit: p.default_purchase_unit || null,
      conversion_ratio: p.conversion_ratio || 1,
      satuan: Array.isArray(p.satuan) ? p.satuan[0] ?? null : p.satuan ?? null,
    };
  });

  const satuanOptions: { id: number; nama: string }[] = satuanRes.data ?? [];

  const stockInStats = await buildStockInStats(supabase);

  // Nomor Pembelian (no_nota) auto-generate per hari — preview untuk form,
  // nomor final diputuskan lagi di server action saat simpan.
  const nextNoNota = await generateNomorPembelian(supabase, getTodayWIB());

  let initialReorder: ReorderPrefill | null = null;
  const reorderId = params.reorder ? Number(params.reorder) : null;
  if (reorderId && Number.isInteger(reorderId) && reorderId > 0) {
    initialReorder = await buildReorderPrefill(supabase, reorderId, productsParsed);
  }

  // Determine user role
  const { data: { user } } = await supabase.auth.getUser();
  // Tania (Admin Keuangan) boleh mengisi harga beli; Tata (Admin Operasional) tidak.
  const isOwner = canViewFinancials(user?.user_metadata?.role);

  return (
    <StockInClient
      products={productsParsed}
      suppliers={suppliersRes.data ?? []}
      satuanOptions={satuanOptions}
      initialReorder={initialReorder}
      stockInStats={stockInStats}
      isOwner={isOwner}
      nextNoNota={nextNoNota}
    />
  );
}

// Statistik penerimaan per produk (untuk hint "Barang Baru" vs "Restock" di form).
// Jalur cepat: agregasi di DB via 1 RPC. Fallback ke pindai penuh bila RPC
// belum dimigrasi di environment ini.
async function buildStockInStats(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any
): Promise<StockInStats> {
  try {
    const { data, error } = await supabase.rpc("get_stockin_stats");
    if (!error && data) {
      const stats: StockInStats = {};
      for (const row of data as Array<{
        id_produk: number;
        cnt: number | string;
        last_date: string;
      }>) {
        if (!row?.id_produk) continue;
        stats[row.id_produk] = {
          count: Number(row.cnt),
          lastDate: row.last_date,
        };
      }
      return stats;
    }
    if (error) throw error;
  } catch (e) {
    console.error("get_stockin_stats RPC gagal, fallback fetchAllRows:", e);
  }
  try {
    const rows = await fetchAllRows<{ id_produk: number; tgl_masuk: string; status: string }>(
      supabase,
      (db, from, to) =>
        db
          .from("barang_masuk")
          .select("id_produk, tgl_masuk, status")
          .order("tgl_masuk", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
    );

    const stats: StockInStats = {};
    for (const row of rows) {
      if (!row?.id_produk) continue;
      const entry = stats[row.id_produk] ?? { count: 0, lastDate: null };
      entry.count += 1;
      entry.lastDate = row.tgl_masuk;
      stats[row.id_produk] = entry;
    }
    return stats;
  } catch (e) {
    console.error("Failed to fetch stock-in stats:", e);
    return {};
  }
}

async function buildReorderPrefill(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  reorderId: number,
  products: { id: number; default_purchase_unit?: string | null }[]
): Promise<ReorderPrefill | null> {
  const { data: row } = await supabase
    .from("barang_masuk")
    .select("tgl_masuk, no_surat, no_nota, id_supplier, supplier(id, nama_supplier)")
    .eq("id", reorderId)
    .single();

  if (!row?.id_supplier) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supplier = Array.isArray(row.supplier) ? row.supplier[0] ?? null : (row.supplier as any) ?? null;

  let itemsQuery = supabase
    .from("barang_masuk")
    .select("id_produk, supplied_qty, supplied_unit, total_cost")
    .eq("id_supplier", row.id_supplier)
    .eq("tgl_masuk", row.tgl_masuk)
    .eq("status", "AKTIF")
    .order("id", { ascending: true });

  itemsQuery = row.no_surat ? itemsQuery.eq("no_surat", row.no_surat) : itemsQuery.is("no_surat", null);
  itemsQuery = row.no_nota ? itemsQuery.eq("no_nota", row.no_nota) : itemsQuery.is("no_nota", null);

  const { data: items } = await itemsQuery;
  if (!items?.length) return null;

  const productIds = new Set(products.map((p) => p.id));
  const productByUnit = new Map(products.map((p) => [p.id, p.default_purchase_unit ?? ""]));
  const prefilledItems: ReorderPrefill["items"] = [];
  for (const item of items as ReorderRawItem[]) {
    if (!productIds.has(item.id_produk)) continue;
    prefilledItems.push({
      id_produk: item.id_produk,
      supplied_qty: Number(item.supplied_qty) || 1,
      supplied_unit: item.supplied_unit ?? productByUnit.get(item.id_produk) ?? "",
      total_cost: Number(item.total_cost) || 0,
    });
  }
  if (!prefilledItems.length) return null;

  return {
    supplierId: row.id_supplier,
    supplierName: supplier?.nama_supplier ?? "",
    noSurat: row.no_surat,
    noNota: row.no_nota,
    items: prefilledItems,
  };
}
