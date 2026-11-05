import { createClient } from "@/lib/supabase/server";
import { generateNeraca } from "@/lib/laporan-keuangan";
import { getStoreSettings } from "@/lib/store-settings";
import { canViewFinancials } from "@/lib/roles";
import { format } from "date-fns";
import { redirect } from "next/navigation";
import NeracaClient from "./neraca-client";

export default async function NeracaPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/");
  if (!canViewFinancials(user.user_metadata?.role)) redirect("/dashboard");

  const today = format(new Date(), "yyyy-MM-dd");

  let initialData = null;
  try {
    initialData = await generateNeraca(supabase, today);
  } catch (e) {
    console.error(e);
  }

  const store = await getStoreSettings(supabase);

  return (
    <div className="flex-1 p-8 lg:p-12 w-full flex flex-col gap-8 mx-auto h-full overflow-y-auto print:p-0 print:overflow-visible">
      <header className="shrink-0 print:hidden">
        <h1 className="text-4xl font-light tracking-tighter text-foreground">
          Neraca Keuangan
        </h1>
        <p className="text-muted-foreground mt-2">
          Posisi aset, kewajiban, dan ekuitas.
        </p>
      </header>

      <NeracaClient initialData={initialData} store={store} />
    </div>
  );
}
