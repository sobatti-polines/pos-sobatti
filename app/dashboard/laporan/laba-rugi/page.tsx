import { createClient } from "@/lib/supabase/server";
import { generateLabaRugi } from "@/lib/laporan-keuangan";
import { getStoreSettings } from "@/lib/store-settings";
import { canViewFinancials } from "@/lib/roles";
import { getTodayWIB } from "@/lib/utils";
import { redirect } from "next/navigation";
import LabaRugiClient from "./laba-rugi-client";

export default async function LabaRugiPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/");
  if (!canViewFinancials(user.user_metadata?.role)) redirect("/dashboard");

  const today = getTodayWIB();
  const tahun = Number(today.slice(0, 4));
  const bulan = Number(today.slice(5, 7));
  const bulanStr = String(bulan).padStart(2, "0");
  const lastDay = new Date(tahun, bulan, 0).getDate();
  const start = `${tahun}-${bulanStr}-01`;
  const end = `${tahun}-${bulanStr}-${String(lastDay).padStart(2, "0")}`;

  let initialData = null;
  try {
    initialData = await generateLabaRugi(supabase, start, end);
  } catch (e) {
    console.error(e);
  }

  const store = await getStoreSettings(supabase);

  return (
    <div className="flex-1 p-3 md:p-4 lg:p-5 w-full flex flex-col gap-3 mx-auto print:p-0 print:gap-0">
      <header className="shrink-0 print:hidden">
        <h1 className="text-xl md:text-2xl font-light tracking-tight text-foreground">
          Laporan Laba Rugi
        </h1>
      </header>

      <LabaRugiClient
        initialData={initialData}
        store={store}
        initialBulan={bulan}
        initialTahun={tahun}
      />
    </div>
  );
}
