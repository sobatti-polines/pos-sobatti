import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, BookOpen } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { canViewFinancials } from "@/lib/roles";
import { Button } from "@/components/ui/button";
import AkunClient from "./akun-client";
import { loadAkunList, type AkunMasterData } from "./actions";

export const dynamic = "force-dynamic";

export default async function DaftarAkunPage() {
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

  const res = await loadAkunList();
  const initialData: AkunMasterData =
    "data" in res && res.data
      ? res.data
      : { items: [], migrasi_belum_ada: false };

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full overflow-y-auto">
      <header className="shrink-0 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-4xl font-light tracking-tighter text-foreground">
            Daftar Akun
          </h1>
          <p className="text-muted-foreground mt-2">
            Tambah, ubah, atau hapus akun untuk Buku Jurnal dan laporan.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="gap-2">
            <Link href="/dashboard/laporan/jurnal">
              <BookOpen className="w-4 h-4" />
              Buku Jurnal
            </Link>
          </Button>
          <Button asChild variant="outline" className="gap-2">
            <Link href="/dashboard/settings/keuangan">
              <ArrowLeft className="w-4 h-4" />
              Kembali
            </Link>
          </Button>
        </div>
      </header>

      <AkunClient initialData={initialData} />
    </div>
  );
}
