"use server";

import { createClient } from "@/lib/supabase/server";
import { canViewFinancials } from "@/lib/roles";
import { getKartuStok, type KartuStokResult } from "@/lib/kartu-stok";

async function requireFinancial() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase, error: "Sesi Anda telah berakhir. Silakan masuk kembali." };

  const username = user.email?.split("@")[0];
  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("level, aktif")
    .eq("username", username)
    .maybeSingle();

  if (!pengguna || pengguna.aktif === false || !canViewFinancials(pengguna.level)) {
    return { supabase, error: "Anda tidak memiliki akses untuk melihat Kartu Stok." };
  }

  return { supabase, error: null };
}

export async function fetchKartuStok(input: {
  id_produk: number;
  start: string;
  end: string;
}): Promise<{ data?: KartuStokResult; error?: string }> {
  const { supabase, error: authError } = await requireFinancial();
  if (authError) return { error: authError };

  const idProduk = Number(input.id_produk);
  if (!Number.isInteger(idProduk) || idProduk <= 0) {
    return { error: "Pilih barang terlebih dahulu." };
  }

  try {
    const data = await getKartuStok(supabase, {
      idProduk,
      start: input.start,
      end: input.end,
    });
    return { data };
  } catch (err: unknown) {
    const pesan = err instanceof Error ? err.message : "Gagal memuat Kartu Stok.";
    return { error: pesan };
  }
}
