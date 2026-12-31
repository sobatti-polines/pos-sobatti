import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { requireStockOpnameOwner } from "@/lib/stock-opname-access";
import StockOpnameClient from "./stock-opname-client";

export default async function StockOpnamePage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const searchParams = await props.searchParams;
  const id_sesi = typeof searchParams.id_sesi === "string" ? searchParams.id_sesi : undefined;

  const { supabase } = await requireStockOpnameOwner();

  // fetchAllRows: PostgREST memotong di 1000 baris per request — tanpa ini
  // produk ke-1001+ tidak ikut dihitung stok opname.
  const rawProducts = await fetchAllRows(supabase, (db, from, to) =>
    db.from("produk")
      .select("id, nama_produk, stok, stok_gudang, barcode, sku, hitung_stok, harga_pokok_avco, lokasi_area(nama), merk(nama), kategori(nama)")
      .order("nama_produk")
      .range(from, to)
  ).catch((e) => {
    console.error("Failed to fetch products:", e);
    return [];
  });

  const products = (rawProducts ?? []).map((p) => ({
    ...p,
    lokasi_area: Array.isArray(p.lokasi_area) ? (p.lokasi_area[0] ?? null) : p.lokasi_area,
    merk: Array.isArray(p.merk) ? (p.merk[0] ?? null) : p.merk,
    kategori: Array.isArray(p.kategori) ? (p.kategori[0] ?? null) : p.kategori,
  }));

  type SesiType = { id: string, no_sesi: string, tgl_sesi: string, status: string, keterangan: string | null };
  type ItemType = { id: number, id_produk: number, stok_sistem: number, stok_sistem_gudang: number, stok_fisik: number, stok_fisik_gudang: number, klasifikasi: string, keterangan: string, dihitung: boolean };
  
  let initialSesi: SesiType | null = null;
  let initialItems: ItemType[] = [];

  if (id_sesi) {
    const { data: sesiInfo } = await supabase
      .from("sesi_stok_opname")
      .select("id, no_sesi, tgl_sesi, status, keterangan")
      .eq("id", id_sesi)
      .single();

    if (sesiInfo && sesiInfo.status === "DRAFT") {
      initialSesi = sesiInfo;
      // Sesi bisa berisi >1000 produk (semua produk); ambil semua baris.
      const opnameItems = await fetchAllRows(supabase, (db, from, to) =>
        db
          .from("stok_opname")
          .select("id, id_produk, stok_sistem, stok_sistem_gudang, stok_fisik, stok_fisik_gudang, klasifikasi, keterangan, dihitung")
          .eq("id_sesi", id_sesi)
          .order("id")
          .range(from, to)
      ).catch((e) => {
        console.error("Failed to fetch opname items:", e);
        return [];
      });

      if (opnameItems && opnameItems.length > 0) {
        initialItems = opnameItems.map(item => ({
          id: item.id,
          id_produk: item.id_produk,
          stok_sistem: item.stok_sistem ?? 0,
          stok_sistem_gudang: item.stok_sistem_gudang ?? 0,
          stok_fisik: item.stok_fisik ?? 0,
          stok_fisik_gudang: item.stok_fisik_gudang ?? 0,
          klasifikasi: item.klasifikasi || "",
          keterangan: item.keterangan || "",
          dihitung: item.dihitung !== false
        }));
      } else {
        initialItems = [
          { id: 0, id_produk: 0, stok_sistem: 0, stok_sistem_gudang: 0, stok_fisik: 0, stok_fisik_gudang: 0, klasifikasi: "", keterangan: "", dihitung: false },
        ];
      }
    }
  }

  return (
    <StockOpnameClient 
      products={products} 
      initialSesi={initialSesi} 
      initialItems={initialItems} 
    />
  );
}
