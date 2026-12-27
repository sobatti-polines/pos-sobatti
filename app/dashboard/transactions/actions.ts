"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { logActivity, buildDeskripsi } from "@/lib/activity-log";
import { canViewFinancials, isOwnerLike } from "@/lib/roles";
import { supabaseAdmin } from "@/lib/supabase/admin";

export async function voidTransaction(id: number) {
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

  // 1. Fetch transaction details BEFORE deleting, so stock & AVCO can be restored
  const { data: details, error: fetchErr } = await supabase
    .from("detail_transaksi_keluar")
    .select("id_produk, qty, harga_pokok_satuan")
    .eq("id_transaksi", id);

  // Header transaksi untuk keterangan ledger mutasi stok.
  const { data: txHeader } = await supabase
    .from("transaksi_keluar")
    .select("no_transaksi, id_pelanggan, pelanggan(nama_pelanggan)")
    .eq("id", id)
    .maybeSingle();

  if (fetchErr) {
    console.error("Failed to fetch transaction details:", fetchErr);
    return { error: "Gagal mengambil detail transaksi" };
  }

  // 2. Restore stock & AVCO for each item (reverse of process_checkout)
  for (const d of details ?? []) {
    const { data: product, error: prodErr } = await supabase
      .from("produk")
      .select("stok, stok_gudang, harga_pokok_avco, nilai_persediaan, hitung_stok")
      .eq("id", d.id_produk)
      .single();

    if (prodErr || !product) {
      console.error("Failed to fetch product for void:", prodErr, d.id_produk);
      continue;
    }

    const qty = Number(d.qty ?? 0);
    if (qty <= 0 || product.hitung_stok === false) continue;

    // Re-add qty to display stock first, remainder to warehouse
    const newDisplayStok = Number(product.stok ?? 0) + qty;
    const currentAvco = Number(product.harga_pokok_avco ?? 0);
    const newNilaiPersediaan = (newDisplayStok + Number(product.stok_gudang ?? 0)) * currentAvco;

    const { error: updateErr } = await supabase
      .from("produk")
      .update({
        stok: newDisplayStok,
        nilai_persediaan: newNilaiPersediaan,
      })
      .eq("id", d.id_produk);

    if (updateErr) {
      console.error("Failed to restore stock on void:", updateErr);
      return { error: "Gagal mengembalikan stok produk" };
    }

    // Record AVCO correction so neraca (get_inventory_value_at_date) stays consistent
    await supabase.from("riwayat_avco").insert({
      id_produk: d.id_produk,
      jenis_mutasi: "retur_jual",
      id_referensi: id,
      qty_masuk: qty,
      harga_satuan_transaksi: Number(d.harga_pokok_satuan ?? 0),
      stok_sebelum: Number(product.stok ?? 0) + Number(product.stok_gudang ?? 0),
      avco_sebelum: currentAvco,
      stok_sesudah: newDisplayStok + Number(product.stok_gudang ?? 0),
      avco_sesudah: currentAvco,
      nilai_persediaan_sesudah: newNilaiPersediaan,
    });

    // Catat ledger mutasi stok (Tahap 2). Tulis lewat service role di server
    // karena tabel mutasi_stok hanya mengizinkan SELECT untuk authenticated.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const header = txHeader as any;
    const namaPelanggan = header?.pelanggan?.nama_pelanggan ?? null;
    const noTransaksi = header?.no_transaksi != null ? String(header.no_transaksi) : `TRX-${id}`;
    const { error: ledgerErr } = await supabaseAdmin.from("mutasi_stok").insert({
      tanggal: new Date().toISOString(),
      id_produk: d.id_produk,
      jenis: "PEMBATALAN_PENJUALAN",
      qty,
      qty_gudang: 0,
      qty_display: qty,
      avco_sebelum: currentAvco,
      avco_sesudah: currentAvco,
      no_dokumen: `${noTransaksi} (VOID)`,
      id_referensi: id,
      keterangan: `${namaPelanggan || "UMUM"} (VOID)`,
      id_pelanggan: header?.id_pelanggan ?? null,
    });
    if (ledgerErr) {
      console.error("Gagal mencatat ledger mutasi_stok void penjualan:", ledgerErr);
    }
  }

  // 3. Update status to 'dibatalkan' instead of deleting
  const { error: txError } = await supabase
    .from("transaksi_keluar")
    .update({ status: 'dibatalkan' })
    .eq("id", id);

  if (txError) {
    console.error("Failed to void transaction:", txError);
    return { error: "Gagal membatalkan transaksi" };
  }

  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "transaksi_keluar",
    id_entitas: id,
    deskripsi: buildDeskripsi({ aksi: "UPDATE", entitas: "transaksi_keluar", id_entitas: id }) + " (Void / Dibatalkan)",
  });

  revalidatePath("/dashboard", "layout");
  revalidatePath("/pos", "layout");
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
