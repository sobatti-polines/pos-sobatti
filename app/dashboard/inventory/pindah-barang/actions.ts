"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { z } from "zod";
import { logActivity } from "@/lib/activity-log";
import { isAdminOrOwnerLike } from "@/lib/roles";

async function getAuthUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase: null, pengguna: null };

  const username = user.email?.split("@")[0];
  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level, username, nama")
    .eq("username", username)
    .single();

  return { supabase, pengguna };
}

const itemSchema = z.object({
  id_produk: z.number().int().positive("Produk tidak valid"),
  qty_input: z.number().positive("Jumlah harus lebih dari 0"),
  satuan_input: z.string().trim().min(1, "Satuan wajib diisi"),
  conversion_ratio: z.number().positive("Rasio satuan tidak valid"),
  keterangan: z.string().optional(),
});

const perpindahanSchema = z.object({
  tgl_perpindahan: z
    .string()
    .min(1, "Tanggal harus diisi")
    .refine((v) => !isNaN(new Date(v).getTime()), "Tanggal tidak valid"),
  arah: z.enum(["GUDANG_KE_DISPLAY", "DISPLAY_KE_GUDANG"]),
  id_pelaksana: z.number().int().positive("Pegawai pelaksana wajib dipilih"),
  keterangan: z.string().optional(),
  items: z.array(itemSchema).min(1, "Minimal 1 barang harus diisi"),
});

export type PerpindahanBarangInput = z.infer<typeof perpindahanSchema>;

/**
 * Catat dokumen perpindahan (DO) gudang <-> display.
 * Stok langsung berpindah secara atomik lewat RPC process_perpindahan_barang.
 */
export async function processPerpindahanBarang(input: PerpindahanBarangInput) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  if (!pengguna || !isAdminOrOwnerLike(pengguna.level)) {
    return { error: "Akses ditolak — hanya ADMIN/OWNER yang dapat mencatat perpindahan" };
  }

  const parsed = perpindahanSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues.map((i) => i.message).join(". ") };
  }

  const data = parsed.data;
  const { data: result, error: rpcError } = await supabase.rpc(
    "process_perpindahan_barang",
    {
      p_tgl: data.tgl_perpindahan,
      p_arah: data.arah,
      p_id_pelaksana: data.id_pelaksana,
      p_id_admin: pengguna.id,
      p_keterangan: data.keterangan?.trim() || null,
      p_items: data.items.map((item) => ({
        id_produk: item.id_produk,
        qty_input: item.qty_input,
        satuan_input: item.satuan_input,
        conversion_ratio: item.conversion_ratio,
        keterangan: item.keterangan?.trim() || null,
      })),
    }
  );

  if (rpcError) {
    console.error("process_perpindahan_barang RPC error:", rpcError);
    const msg = rpcError.message ?? "Unknown error";
    if (/does not exist/i.test(msg)) {
      return {
        error:
          "Gagal mencatat perpindahan: fungsi database belum tersedia — pastikan migration 20261212160000_perpindahan_barang.sql sudah dijalankan.",
      };
    }
    return { error: "Gagal mencatat perpindahan: " + msg };
  }

  const res = result as { success?: boolean; id?: number; nomor_do?: string; error?: string } | null;

  if (res?.error) {
    return { error: res.error };
  }

  await logActivity(supabase, {
    aksi: "CREATE",
    entitas: "perpindahan_barang",
    id_entitas: res?.id ?? null,
    deskripsi: `Mencatat perpindahan barang ${res?.nomor_do ?? ""} (${
      data.arah === "GUDANG_KE_DISPLAY" ? "gudang ke display" : "display ke gudang"
    }): ${data.items.length} barang`,
    data_baru: {
      nomor_do: res?.nomor_do ?? null,
      tgl_perpindahan: data.tgl_perpindahan,
      arah: data.arah,
      id_pelaksana: data.id_pelaksana,
    },
  });

  revalidateTag("inventory-products", "max");
  revalidatePath("/dashboard/inventory");
  revalidatePath("/dashboard/inventory/pindah-barang");

  return { success: true, nomor_do: res?.nomor_do ?? null };
}

const voidSchema = z.object({
  id: z.number().int().positive("ID dokumen tidak valid"),
  alasan: z.string().trim().min(1, "Alasan pembatalan wajib diisi"),
});

/** Batalkan DO perpindahan. Stok dikembalikan ke posisi semula. */
export async function voidPerpindahanBarang(id: number, alasan: string) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  if (!pengguna || !isAdminOrOwnerLike(pengguna.level)) {
    return { error: "Akses ditolak — hanya ADMIN/OWNER yang dapat membatalkan perpindahan" };
  }

  const parsed = voidSchema.safeParse({ id, alasan });
  if (!parsed.success) {
    return { error: parsed.error.issues.map((i) => i.message).join(". ") };
  }

  const { data: result, error: rpcError } = await supabase.rpc(
    "void_perpindahan_barang",
    {
      p_id_perpindahan: parsed.data.id,
      p_id_admin: pengguna.id,
      p_alasan: parsed.data.alasan,
    }
  );

  if (rpcError) {
    console.error("void_perpindahan_barang RPC error:", rpcError);
    return { error: "Gagal membatalkan perpindahan: " + (rpcError.message ?? "Unknown error") };
  }

  const res = result as { success?: boolean; error?: string } | null;
  if (res?.error) return { error: res.error };

  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "perpindahan_barang",
    id_entitas: parsed.data.id,
    deskripsi: `Membatalkan perpindahan barang ID ${parsed.data.id}: ${parsed.data.alasan}`,
    data_baru: { status: "DIVOID", alasan_void: parsed.data.alasan },
  });

  revalidateTag("inventory-products", "max");
  revalidatePath("/dashboard/inventory");
  revalidatePath("/dashboard/inventory/pindah-barang");

  return { success: true };
}
