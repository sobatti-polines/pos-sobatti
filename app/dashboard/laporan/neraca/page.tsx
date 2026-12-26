import { createClient } from "@/lib/supabase/server";
import { generateNeraca } from "@/lib/neraca";
import { getStoreSettings } from "@/lib/store-settings";
import { canViewFinancials } from "@/lib/roles";
import { getTodayWIB } from "@/lib/utils";
import { redirect } from "next/navigation";
import Link from "next/link";
import { BookOpen, Landmark } from "lucide-react";
import { Button } from "@/components/ui/button";
import NeracaClient from "./neraca-client";

function akhirBulanBerjalan() {
  const today = getTodayWIB();
  const tahun = Number(today.slice(0, 4));
  const bulan = Number(today.slice(5, 7));
  const lastDay = new Date(tahun, bulan, 0).getDate();
  return `${tahun}-${String(bulan).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
}

export default async function NeracaPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/");
  if (!canViewFinancials(user.user_metadata?.role)) redirect("/dashboard");

  const defaultDate = akhirBulanBerjalan();

  let initialData = null;
  try {
    initialData = await generateNeraca(supabase, defaultDate);
  } catch (e) {
    console.error(e);
  }

  const [store, configRes] = await Promise.all([
    getStoreSettings(supabase),
    supabase.from("pengaturan_keuangan").select("npwp").maybeSingle(),
  ]);
  const npwp = configRes?.data?.npwp?.trim() || null;

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full overflow-y-auto print:p-0 print:overflow-visible">
      <header className="shrink-0 print:hidden flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-4xl font-light tracking-tighter text-foreground">
            Neraca Keuangan
          </h1>
          <p className="text-muted-foreground mt-2">
            Posisi aset, kewajiban, dan ekuitas.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="gap-2">
            <Link href="/dashboard/laporan/jurnal">
              <BookOpen className="w-4 h-4" />
              Lihat Buku Jurnal
            </Link>
          </Button>
          <Button asChild variant="outline" className="gap-2">
            <Link href="/dashboard/settings/keuangan/saldo-awal">
              <Landmark className="w-4 h-4" />
              Atur Saldo Awal &amp; Aset Tetap
            </Link>
          </Button>
        </div>
      </header>

      <NeracaClient
        initialData={initialData}
        store={store}
        npwp={npwp}
        defaultDate={defaultDate}
      />
    </div>
  );
}
