/* ============================================================
 * Daftar divisi dan warna stick untuk SO Stick Patah (di-hardcode di sini
 * saja; tablet mengambilnya lewat GET /api/operasional/stick-patah/config).
 *
 * - `kode` disimpan di database (StickPatah_d.KodeDivisi) dan TIDAK BOLEH
 *   diubah setelah ada data. Nama tampilan boleh diubah kapan saja.
 * - Divisi baru: tambahkan baris dengan kode baru.
 * - Divisi tidak dipakai lagi: set `aktif: false` (data lama tetap tampil
 *   di laporan, tapi tidak muncul di form input baru).
 * ==========================================================*/

/** Warna stick: kolom di StickPatah_d. Urutan = urutan kolom laporan. */
const WARNA = [
  { kode: "HIJAU", nama: "Hijau", kolom: "Hijau", hex: "#2E7D32" },
  { kode: "BIRU", nama: "Biru", kolom: "Biru", hex: "#1565C0" },
  { kode: "HITAM", nama: "Hitam", kolom: "Hitam", hex: "#212121" },
  { kode: "MERAH", nama: "Merah", kolom: "Merah", hex: "#C62828" },
  { kode: "KUNING", nama: "Kuning", kolom: "Kuning", hex: "#F9A825" },
];

/** Divisi sesuai format SO Stick Patah. `singkat` dipakai di kolom rangkuman. */
const DIVISI = [
  { kode: "SAWMILL", nama: "Sawmill", singkat: "Sawmill", aktif: true },
  { kode: "SLP", nama: "SLP", singkat: "SLP", aktif: true },
  { kode: "STICK", nama: "Kru Stick (SGR)", singkat: "Stick (SGR)", aktif: true },
  { kode: "S4S", nama: "Blanking S4S", singkat: "S4S", aktif: true },
  { kode: "FJ1", nama: "Finger Joint 1", singkat: "FJ 1", aktif: true },
  { kode: "FJ2", nama: "Finger Joint 2", singkat: "FJ 2", aktif: true },
  { kode: "FJ3", nama: "Finger Joint 3", singkat: "FJ 3", aktif: true },
  { kode: "MLD1", nama: "Moulding 1", singkat: "MLD 1", aktif: true },
  { kode: "MLD2", nama: "Moulding 2", singkat: "MLD 2", aktif: true },
  { kode: "ROTARI1", nama: "Rotari 1", singkat: "Rotari 1", aktif: true },
  { kode: "ROTARI2", nama: "Rotari 2", singkat: "Rotari 2", aktif: true },
  { kode: "CCA", nama: "CCA dan Double Cutter", singkat: "CCA", aktif: true },
  { kode: "SANDING", nama: "Sanding", singkat: "Sanding", aktif: true },
  { kode: "PACKING", nama: "Barang Jadi / Packing", singkat: "Packing", aktif: true },
];

/**
 * Kelompok kolom Rangkuman per bulan (sesuai format): tiap warna hanya
 * menampilkan divisi yang memang memakai warna itu. Divisi lain yang ternyata
 * punya data untuk warna tersebut di tahun yang dilaporkan ikut ditampilkan
 * otomatis, supaya tidak ada angka yang hilang dari rangkuman.
 */
const RANGKUMAN = [
  { warna: "HITAM", divisi: ["SAWMILL", "SLP", "STICK"] },
  {
    warna: "MERAH",
    divisi: ["S4S", "FJ1", "FJ2", "FJ3", "MLD1", "MLD2", "ROTARI1", "ROTARI2", "CCA", "SANDING", "PACKING"],
  },
  { warna: "KUNING", divisi: ["STICK", "S4S"] },
];

/** Keterangan warna di bawah tabel SO (sesuai format). */
const KETERANGAN_WARNA = [
  "Stick Merah dari pemakaian harian oleh produksi PHI dan PHU",
  "Stick Hitam dari pemakaian produksi oleh Sawmill dan SLP",
  "Stick Kuning dari pemakaian produksi oleh Stick",
];

/** Pilihan cepat keterangan di form (tetap boleh teks bebas). */
const PILIHAN_KETERANGAN = ["Patah", "Pendek", "Patah dan Pendek"];

const MAX_FOTO_PER_DIVISI = 4;

const divisiByKode = new Map(DIVISI.map((d) => [d.kode, d]));

module.exports = {
  WARNA,
  DIVISI,
  RANGKUMAN,
  KETERANGAN_WARNA,
  PILIHAN_KETERANGAN,
  MAX_FOTO_PER_DIVISI,
  divisiByKode,
};
