import { createClient } from "@/lib/supabase/server";
import { canViewFinancials } from "@/lib/roles";
import { getTodayWIB } from "@/lib/utils";
import { getDaftarAkun } from "@/lib/akun";
import { getBukuJurnal, type BukuJurnalResult } from "@/lib/buku-jurnal";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import BukuJurnalClient from "./buku-jurnal-client";

export const dynamic = "force-dynamic";

export default async function BukuJurnalPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/");
  if (!canViewFinancials(user.user_metadata?.role)) redirect("/dashboard");

  const today = getTodayWIB();
  const awalBulan = `${today.slice(0, 7)}-01`;

  let initialData: BukuJurnalResult | null = null;
  try {
    initialData = await getBukuJurnal(supabase, awalBulan, today);
  } catch (e) {
    console.error(e);
  }

  const akunList = await getDaftarAkun(supabase);

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full overflow-y-auto print:p-0 print:overflow-visible">
      <header className="shrink-0 print:hidden flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-4xl font-light tracking-tighter text-foreground">
            Buku Jurnal
          </h1>
          <p className="text-muted-foreground mt-2">
            Daftar akun referensi dan jurnal yang dihitung dari data transaksi.
          </p>
        </div>
        <Button asChild variant="outline" className="gap-2">
          <Link href="/dashboard/laporan/neraca">
            <Scale className="w-4 h-4" />
            Lihat Neraca
          </Link>
        </Button>
      </header>

      <BukuJurnalClient
        initialData={initialData}
        initialAkun={akunList}
        defaultStart={awalBulan}
        defaultEnd={today}
      />
    </div>
  );
}
