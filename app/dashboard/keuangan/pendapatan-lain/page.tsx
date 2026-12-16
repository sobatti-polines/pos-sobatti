import { redirect } from "next/navigation";
import { getPendapatanLainList } from "./actions";
import PendapatanLainClient from "./pendapatan-lain-client";

export default async function PendapatanLainPage() {
  const listRes = await getPendapatanLainList();
  if (listRes.error) redirect("/dashboard");

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full md:max-h-screen md:overflow-hidden">
      <header className="shrink-0">
        <h1 className="text-4xl font-light tracking-tighter text-foreground">
          Pendapatan Lain
        </h1>
        <p className="text-muted-foreground mt-2">
          Catat pendapatan di luar usaha toko, misalnya penjualan barang bekas, bunga bank, atau pendapatan lain. Tunai masuk ke Kas Admin, non-tunai menambah Kas Bank.
        </p>
      </header>

      <PendapatanLainClient initialData={listRes.data ?? []} />
    </div>
  );
}
