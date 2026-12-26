import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canViewFinancials } from "@/lib/roles";
import { Button } from "@/components/ui/button";
import FinanceSettingsForm from "./finance-settings-form";
import KategoriBebanManager from "./kategori-beban-manager";
import { getKategoriBebanList } from "./actions";

export default async function FinanceSettingsPage() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/");

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("level")
    .eq("username", user.email?.split("@")[0])
    .single();

  if (!canViewFinancials(pengguna?.level)) redirect("/dashboard");

  const [{ data: settings }, kategoriRes] = await Promise.all([
    supabase.from("pengaturan_keuangan").select("*").maybeSingle(),
    getKategoriBebanList(),
  ]);

  return (
    <div className="flex-1 p-4 md:p-6 lg:p-8 w-full flex flex-col gap-4 md:gap-6 mx-auto">
      <header className="shrink-0 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-light tracking-tight text-foreground">
            Pengaturan Keuangan
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Konfigurasi saldo awal, identitas usaha, dan kategori beban untuk
            laporan keuangan.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/dashboard/settings/keuangan/akun">
              Daftar Akun
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/settings/keuangan/saldo-awal">
              Saldo Awal &amp; Aset Tetap
            </Link>
          </Button>
        </div>
      </header>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <div className="bg-background border border-border rounded-xl shadow-[0_1px_3px_rgba(0,55,112,0.08)] p-6">
          <FinanceSettingsForm initialData={settings} />
        </div>

        <div className="bg-background border border-border rounded-xl shadow-[0_1px_3px_rgba(0,55,112,0.08)] p-6">
          <KategoriBebanManager initialData={kategoriRes.data ?? []} />
        </div>
      </div>
    </div>
  );
}
