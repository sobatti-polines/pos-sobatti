import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import StockInHistoryClient from "./history-client";
import { canViewFinancials, isOwnerLike } from "@/lib/roles";

export default async function StockInHistoryPage() {
  const supabase = await createClient();

  const [history, suppliersRes, productsRes, satuanRes] = await Promise.all([
    fetchAllRows(supabase, (db, from, to) =>
      db
        .from("barang_masuk")
        .select(`
          id,
          tgl_masuk,
          tgl_nota,
          tgl_jatuh_tempo,
          harga_beli,
          jumlah,
          total,
          keterangan,
          no_surat,
          no_nota,
          status,
          voided_at,
          voided_by,
          alasan_void,
          created_at,
          supplied_unit,
          supplied_qty,
          applied_conversion_ratio,
          base_qty_added,
          total_cost,
          base_cost_per_piece,
          jenis_masuk,
          produk(id, nama_produk, conversion_ratio),
          supplier(id, nama_supplier)
        `)
        .order("tgl_masuk", { ascending: false })
        .order("created_at", { ascending: false })
        .range(from, to)
    ),
    supabase.from("supplier").select("id, nama_supplier").order("nama_supplier"),
    fetchAllRows(supabase, (db, from, to) =>
      db
        .from("produk")
        .select("id, nama_produk, conversion_ratio")
        .eq("hitung_stok", true)
        .order("nama_produk")
        .range(from, to)
    ).catch((e) => {
      console.error("Failed to fetch products:", e);
      return [];
    }),
    supabase.from("satuan").select("id, nama").order("nama"),
  ]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const historyData = (history ?? []) as any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const suppliers = (suppliersRes.data ?? []) as any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const products = (productsRes ?? []) as any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const satuanOptions = (satuanRes.data ?? []) as any[];

  const { data: { user } } = await supabase.auth.getUser();
  const isOwner = canViewFinancials(user?.user_metadata?.role);
  const canVoid = isOwnerLike(user?.user_metadata?.role);

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full md:max-h-screen md:overflow-hidden">
      <header className="shrink-0">
        <h1 className="text-4xl font-light tracking-tighter text-foreground">
          Riwayat Barang Masuk
        </h1>
        <p className="text-muted-foreground mt-2">
          Daftar semua riwayat pembelian stok barang dari supplier
        </p>
      </header>

      <StockInHistoryClient
        initialHistory={historyData}
        suppliers={suppliers}
        products={products}
        satuanOptions={satuanOptions}
        isOwner={isOwner}
        canVoid={canVoid}
      />
    </div>
  );
}
