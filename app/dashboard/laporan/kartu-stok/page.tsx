import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { canViewFinancials } from "@/lib/roles";
import { getKartuStok, type KartuStokResult } from "@/lib/kartu-stok";
import { getStoreSettings } from "@/lib/store-settings";
import KartuStokClient, { type KartuStokProductOption } from "./kartu-stok-client";

export const dynamic = "force-dynamic";

interface RawProdukOption {
  id: number;
  nama_produk: string;
  sku: string | null;
  barcode: string | null;
  satuan: { nama: string } | null;
}

function tanggalHariIniWib(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export default async function KartuStokPage({
  searchParams,
}: {
  searchParams: Promise<{ produk?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/");

  const username = user.email?.split("@")[0];
  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("level, aktif")
    .eq("username", username)
    .maybeSingle();

  if (!pengguna || pengguna.aktif === false || !canViewFinancials(pengguna.level)) {
    redirect("/dashboard");
  }

  const [rawProducts, store, params] = await Promise.all([
    fetchAllRows<RawProdukOption>(supabase, (db, from, to) =>
      db
        .from("produk")
        .select("id, nama_produk, sku, barcode, satuan(nama)")
        .order("nama_produk", { ascending: true })
        .range(from, to)
    ).catch((err) => {
      console.error("Gagal memuat daftar produk Kartu Stok:", err);
      return [] as RawProdukOption[];
    }),
    getStoreSettings(supabase),
    searchParams,
  ]);

  const products: KartuStokProductOption[] = rawProducts.map((p) => ({
    id: p.id,
    nama_produk: p.nama_produk,
    sku: p.sku,
    barcode: p.barcode,
    satuan: p.satuan?.nama ?? null,
  }));

  const today = tanggalHariIniWib();
  const defaultStart = `${today.slice(0, 8)}01`;
  const defaultEnd = today;

  const produkParam = Number(params.produk);
  let initialReport: KartuStokResult | null = null;
  if (Number.isInteger(produkParam) && produkParam > 0) {
    initialReport = await getKartuStok(supabase, {
      idProduk: produkParam,
      start: defaultStart,
      end: defaultEnd,
    }).catch((err) => {
      console.error("Gagal memuat Kartu Stok awal:", err);
      return null;
    });
  }

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-6 mx-auto md:max-h-screen md:overflow-hidden print:p-0 print:max-h-none print:overflow-visible print:gap-0">
      <header className="shrink-0 print:hidden">
        <h1 className="text-4xl font-light tracking-tighter text-foreground">
          Kartu Stok
        </h1>
        <p className="text-muted-foreground mt-2">
          Lihat pergerakan stok satu barang dari waktu ke waktu: pembelian, penjualan, retur, pindah barang, stok opname, dan pembatalan.
        </p>
      </header>

      <KartuStokClient
        products={products}
        storeName={store?.nama_toko?.trim() || "CV. PUTRA LOGAM KENCANA"}
        defaultStart={defaultStart}
        defaultEnd={defaultEnd}
        initialReport={initialReport}
      />
    </div>
  );
}
