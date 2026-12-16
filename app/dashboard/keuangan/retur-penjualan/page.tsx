import { redirect } from "next/navigation";
import { getReturPenjualanList, getTransaksiReturOptions } from "./actions";
import ReturPenjualanClient from "./retur-penjualan-client";

export default async function ReturPenjualanPage() {
  const [listRes, optionsRes] = await Promise.all([
    getReturPenjualanList(),
    getTransaksiReturOptions(),
  ]);

  if (listRes.error || optionsRes.error) {
    redirect("/dashboard");
  }

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full md:max-h-screen md:overflow-hidden">
      <header className="shrink-0">
        <h1 className="text-4xl font-light tracking-tighter text-foreground">
          Retur Penjualan
        </h1>
        <p className="text-muted-foreground mt-2">
          Catat barang yang dikembalikan pelanggan. Stok kembali ke display dan nilai retur mengurangi penjualan di laporan laba rugi.
        </p>
      </header>

      <ReturPenjualanClient
        initialData={listRes.data ?? []}
        transaksiOptions={optionsRes.data ?? []}
      />
    </div>
  );
}
