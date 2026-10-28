"use client";

import { useState, useEffect } from "react";

export interface LowStockItem {
  id: number;
  nama_produk: string;
  stok: number;
  stok_gudang: number;
  stok_minimum: number | null;
  stok_minimum_gudang: number | null;
  displayLow: boolean;
  gudangLow: boolean;
  satuan: { nama: string } | null;
}

let sharedItems: LowStockItem[] = [];
const listeners = new Set<() => void>();
let subscriptionCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;

// Publikasi realtime pada tabel produk membuat realtime.list_changes membaca
// setiap perubahan stok. Satu penjualan mengubah banyak baris, dan itulah
// sebagian besar waktu database. Banner boleh telat sampai 60 detik.
const POLL_MS = 60_000;

function notifyAll() {
  listeners.forEach((l) => l());
}

async function fetchItems() {
  try {
    const res = await fetch("/api/low-stock");
    if (res.ok) {
      sharedItems = await res.json();
      notifyAll();
    }
  } catch {
    // Data terakhir tetap. Kegagalan jaringan tidak mengosongkan banner.
  }
}

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPoll() {
  if (pollTimer || subscriptionCount <= 0) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  pollTimer = setInterval(() => {
    if (subscriptionCount > 0 && document.visibilityState === "visible") {
      fetchItems();
    }
  }, POLL_MS);
}

function handleVisibilityChange() {
  if (typeof document === "undefined") return;
  if (document.visibilityState === "visible") {
    if (subscriptionCount > 0) {
      fetchItems();
      startPoll();
    }
  } else {
    stopPoll();
  }
}

export function useLowStockRealtime(initialData?: LowStockItem[]) {
  const [items, setItems] = useState<LowStockItem[]>(() => {
    if (initialData && initialData.length > 0 && sharedItems.length === 0) {
      sharedItems = initialData;
    }
    return [...sharedItems];
  });

  useEffect(() => {
    const listener = () => setItems([...sharedItems]);
    listeners.add(listener);

    const pertama = subscriptionCount === 0;
    subscriptionCount++;

    if (pertama) {
      fetchItems();
      document.addEventListener("visibilitychange", handleVisibilityChange);
      if (document.visibilityState !== "hidden") startPoll();
    }

    if (sharedItems.length > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setItems([...sharedItems]);
    }

    return () => {
      listeners.delete(listener);
      subscriptionCount--;
      if (subscriptionCount <= 0) {
        stopPoll();
        document.removeEventListener("visibilitychange", handleVisibilityChange);
        // sharedItems SENGAJA tidak dikosongkan. Pindah halaman menampilkan
        // data terakhir lebih dulu; refetch jalan saat mount berikutnya.
      }
    };
  }, []);

  return items;
}
