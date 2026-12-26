import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { canViewFinancials } from "@/lib/roles";
import { Button } from "@/components/ui/button";
import SaldoAwalClient from "./saldo-awal-client";
import {
  loadSaldoAwalData,
  type SaldoAwalData,
} from "./actions";

export default async function SaldoAwalPage() {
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

  const res = await loadSaldoAwalData();
  const initialData: SaldoAwalData =
    "data" in res && res.data
      ? res.data
      : {
          saldo_awal: [],
          aset_tetap: [],
          kewajiban: [],
          migrasi_belum_ada: true,
        };

  return (
    <div className="flex-1 p-4 md:p-6 lg:p-8 w-full flex flex-col gap-4 md:gap-6 mx-auto">
      <header className="shrink-0 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-light tracking-tight text-foreground">
            Saldo Awal &amp; Aset Tetap
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Isi saldo awal akun, aset tetap, dan kewajiban yang tidak lahir
            dari transaksi harian.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link href="/dashboard/settings/keuangan">
            <ArrowLeft className="w-4 h-4" />
            Kembali
          </Link>
        </Button>
      </header>

      <SaldoAwalClient initialData={initialData} />
    </div>
  );
}
