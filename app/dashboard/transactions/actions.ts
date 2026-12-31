"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { logActivity, buildDeskripsi } from "@/lib/activity-log";
import { canViewFinancials, isOwnerLike } from "@/lib/roles";
import { supabaseAdmin } from "@/lib/supabase/admin";

export async function voidTransaction(id: number) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Unauthorized" };

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level")
    .eq("username", user.email?.split("@")[0])
    .single();
  if (!pengguna || !isOwnerLike(pengguna.level))
    return { error: "Forbidden" };
  if (!Number.isInteger(id) || id <= 0) {
    return { error: "Transaksi tidak valid" };
  }

  // Void atomik di database: cek status sekali, restore stok/AVCO/ledger
  // sekali saja, lalu ubah status transaksi dalam satu transaksi.
  const { data, error } = await supabaseAdmin.rpc("void_transaction", {
    p_id_transaksi: id,
    p_id_pengguna: pengguna.id,
  });

  if (error) {
    console.error("Failed to void transaction:", error);
    return { error: "Gagal membatalkan transaksi" };
  }

  const result = data as { error?: string; success?: boolean } | null;
  if (result?.error) {
    return { error: result.error };
  }

  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "transaksi_keluar",
    id_entitas: id,
    deskripsi: buildDeskripsi({ aksi: "UPDATE", entitas: "transaksi_keluar", id_entitas: id }) + " (Void / Dibatalkan)",
  });

  revalidatePath("/dashboard", "layout");
  revalidatePath("/pos", "layout");
  revalidateTag("inventory-products", "max");
  return { success: true };
}

export async function updatePaymentMethod(id: number, id_metode_bayar: number) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Unauthorized" };

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("level")
    .eq("username", user.email?.split("@")[0])
    .single();
  
  if (!pengguna || !isOwnerLike(pengguna.level))
    return { error: "Forbidden" };

  const { error } = await supabase
    .from("transaksi_keluar")
    .update({ id_metode_bayar })
    .eq("id", id);

  if (error) {
    console.error("Failed to update payment method:", error);
    return { error: "Gagal mengubah metode pembayaran" };
  }

  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "transaksi_keluar",
    id_entitas: id,
    deskripsi: buildDeskripsi({ aksi: "UPDATE", entitas: "transaksi_keluar", id_entitas: id }) + " (Edit Metode Pembayaran)",
  });

  revalidatePath("/dashboard", "layout");
  revalidatePath("/pos", "layout");
  return { success: true };
}

export async function getTransactionDetails(id: number) {
  const supabase = await createClient();
  
  const { data, error } = await supabase
    .from("detail_transaksi_keluar")
    .select(`
      id,
      qty,
      qty_satuan,
      satuan_jual,
      harga_jual,
      jumlah,
      harga_pokok_satuan,
      total_harga_pokok,
      sumber_hpp,
      alasan_hpp_manual,
      produk(nama_produk, satuan:id_satuan(nama))
    `)
    .eq("id_transaksi", id);
    
  if (error) {
    console.error("Failed to get transaction details:", error);
    return { error: "Gagal mengambil detail transaksi" };
  }
  return { data };
}


export async function updateTransactionHppManual(
  id: number,
  items: { id_detail: number; harga_pokok_satuan: number }[],
  alasan: string
) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level")
    .eq("username", user.email?.split("@")[0])
    .single();

  if (!pengguna) return { error: "Pengguna tidak ditemukan." };
  if (!canViewFinancials(pengguna.level)) {
    return { error: "Hanya Pemilik/Admin Keuangan yang dapat mengoreksi HPP." };
  }
  if (!Number.isInteger(id) || id <= 0) {
    return { error: "Transaksi tidak valid." };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { error: "Tidak ada HPP yang diubah." };
  }
  if (!alasan.trim()) {
    return { error: "Alasan koreksi HPP wajib diisi." };
  }
  for (const item of items) {
    if (
      !Number.isInteger(item.id_detail) ||
      !Number.isFinite(item.harga_pokok_satuan) ||
      item.harga_pokok_satuan < 0
    ) {
      return { error: "Nilai HPP tidak valid." };
    }
  }

  const { data, error } = await supabase.rpc("update_transaction_hpp_manual", {
    p_id_transaksi: id,
    p_items: items,
    p_id_pengguna: pengguna.id,
    p_alasan: alasan.trim(),
  });

  if (error) {
    console.error("Failed to update manual HPP:", error);
    return { error: "Gagal menyimpan koreksi HPP. Silakan coba lagi." };
  }
  const result = data as { error?: string; success?: boolean; total_hpp?: number } | null;
  if (result?.error) return { error: result.error };

  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "detail_transaksi_keluar",
    id_entitas: id,
    deskripsi: `Koreksi HPP manual transaksi #${id}: ${items.length} item, alasan: ${alasan.trim()}`,
    data_baru: { items, alasan: alasan.trim() } as unknown as Record<string, unknown>,
  });

  revalidatePath("/dashboard/transactions");
  revalidatePath("/dashboard/laporan/laba-rugi");
  revalidatePath("/dashboard/laporan/neraca");
  revalidatePath("/dashboard");
  return { success: true, total_hpp: result?.total_hpp ?? 0 };
}
