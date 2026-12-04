const { sql, poolPromise } = require("../../core/config/db");

/* ============================================================
 * Laporan Pengupahan kru stick Label ST.
 *   - Sumber: snapshot upah di ST_h (JumlahTingkat, JenisBundleStick,
 *     TarifUpahStick, UpahStick), bukan hitung ulang dari master tarif.
 *   - Header group: NamaStickBy. Baris: per tanggal + tebal (ST_d, dinormalisasi
 *     ke mm), menjumlahkan label pada tanggal & tebal yang sama.
 *   - Satu label = satu bundle: tingkat & upah masuk kolom pendek ATAU panjang.
 *   - Total upah = tarif x tingkat dari snapshot; grand total = semua label.
 * ==========================================================*/

const UOM_INCH = 3;
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
const angka = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function tebalMm(row) {
  const tebal = angka(row.Tebal);
  return round(Number(row.IdUOMTblLebar) === UOM_INCH ? tebal * 25.4 : tebal, 2);
}

/** Satu baris label: kolom pendek/panjang saling eksklusif. */
function baris(row, no) {
  const bundle = String(row.JenisBundleStick || "").toUpperCase();
  const tingkat = angka(row.JumlahTingkat);
  const upah = round(angka(row.UpahStick), 2);
  const pendek = bundle === "PENDEK";
  const panjang = bundle === "PANJANG";
  return {
    no,
    nomor: row.NoST,
    tanggal: String(row.Tanggal || "").slice(0, 10),
    tebal: tebalMm(row),
    nama: String(row.NamaStickBy || "").trim() || "-",
    tingkatPendek: pendek ? tingkat : 0,
    upahPendek: pendek ? upah : 0,
    tingkatPanjang: panjang ? tingkat : 0,
    upahPanjang: panjang ? upah : 0,
    totalUpah: upah,
    keterangan: row.KeteranganUpahStick || null,
  };
}

function jumlah(rows) {
  return rows.reduce(
    (t, r) => ({
      tingkatPendek: t.tingkatPendek + r.tingkatPendek,
      upahPendek: round(t.upahPendek + r.upahPendek, 2),
      tingkatPanjang: t.tingkatPanjang + r.tingkatPanjang,
      upahPanjang: round(t.upahPanjang + r.upahPanjang, 2),
      totalUpah: round(t.totalUpah + r.totalUpah, 2),
    }),
    {
      tingkatPendek: 0,
      upahPendek: 0,
      tingkatPanjang: 0,
      upahPanjang: 0,
      totalUpah: 0,
    },
  );
}

/**
 * Gabungkan label satu kru menjadi satu baris per tanggal + tebal (mm):
 * tingkat & upah pendek/panjang dijumlahkan; alasan label yang belum
 * terhitung dikumpulkan (unik) untuk catatan baris.
 */
function barisTanggalTebal(labels) {
  const map = new Map();
  for (const r of labels) {
    const key = `${r.tanggal}\u0000${r.tebal}`;
    if (!map.has(key)) {
      map.set(key, { tanggal: r.tanggal, tebal: r.tebal, label: [], keterangan: [] });
    }
    const b = map.get(key);
    b.label.push(r);
    if (r.keterangan && !b.keterangan.includes(r.keterangan)) b.keterangan.push(r.keterangan);
  }
  return [...map.values()]
    .sort((a, b) => (a.tanggal < b.tanggal ? -1 : a.tanggal > b.tanggal ? 1 : a.tebal - b.tebal))
    .map((b) => ({
      tanggal: b.tanggal,
      tebal: b.tebal,
      jumlahLabel: b.label.length,
      ...jumlah(b.label),
      keterangan: b.keterangan.length ? b.keterangan.join("; ") : null,
    }));
}

/** Header group = NamaStickBy; baris = tanggal + tebal; nomor urut per tanggal, diulang per kru; subtotal per kru. */
function grup(labels) {
  const groups = new Map();
  for (const r of labels) {
    if (!groups.has(r.nama)) groups.set(r.nama, []);
    groups.get(r.nama).push(r);
  }
  return [...groups.entries()].map(([nama, isi]) => {
    const nomorTanggal = new Map();
    const rows = barisTanggalTebal(isi).map((b) => {
      if (!nomorTanggal.has(b.tanggal)) nomorTanggal.set(b.tanggal, nomorTanggal.size + 1);
      return { no: nomorTanggal.get(b.tanggal), ...b };
    });
    return { nama, rows, total: jumlah(isi) };
  });
}

const KOLOM_LABEL = `
        A.NoST,
        CONVERT(VARCHAR(10), A.DateCreate, 23) AS Tanggal,
        D.Tebal,
        A.IdUOMTblLebar,
        A.JenisBundleStick,
        CAST(A.TarifUpahStick AS FLOAT) AS TarifUpahStick,
        A.KeteranganUpahStick`;
const DARI_LABEL = `
      FROM ST_h A
      LEFT JOIN (
        SELECT NoST, MIN(Tebal) AS Tebal FROM ST_d GROUP BY NoST
      ) D ON D.NoST = A.NoST`;
const PERIODE = `A.DateCreate >= @awal AND A.DateCreate < DATEADD(DAY, 1, @akhir)`;

/** Sebelum V13: satu baris per label, kru = Stick By label. */
const QUERY_PER_LABEL = `
      SELECT ${KOLOM_LABEL},
        ISNULL(E.NamaStickBy, '-') AS NamaStickBy,
        A.JumlahTingkat,
        CAST(A.UpahStick AS FLOAT) AS UpahStick
      ${DARI_LABEL}
      LEFT JOIN MstStickBy E ON E.IdStickBy = A.IdStickBy
      WHERE ${PERIODE} AND A.JumlahTingkat IS NOT NULL
      ORDER BY ISNULL(E.NamaStickBy, '-'), A.DateCreate, D.Tebal, A.NoST`;

/**
 * V13: satu baris per kru per label (tingkat & upah milik kru itu, bundle &
 * tarif milik label). Label bertingkat tanpa baris kru (data lama tanpa
 * Stick By) tetap ikut dari ST_h agar tidak hilang dari rangkuman.
 */
const QUERY_PER_KRU = `
      SELECT * FROM (
        SELECT ${KOLOM_LABEL},
          ISNULL(E.NamaStickBy, '-') AS NamaStickBy,
          K.JumlahTingkat,
          CAST(K.UpahStick AS FLOAT) AS UpahStick
        ${DARI_LABEL}
        INNER JOIN dbo.ST_UpahStickKru K ON K.NoST = A.NoST
        LEFT JOIN MstStickBy E ON E.IdStickBy = K.IdStickBy
        WHERE ${PERIODE}
        UNION ALL
        SELECT ${KOLOM_LABEL},
          ISNULL(E.NamaStickBy, '-') AS NamaStickBy,
          A.JumlahTingkat,
          CAST(A.UpahStick AS FLOAT) AS UpahStick
        ${DARI_LABEL}
        LEFT JOIN MstStickBy E ON E.IdStickBy = A.IdStickBy
        WHERE ${PERIODE} AND A.JumlahTingkat IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM dbo.ST_UpahStickKru K WHERE K.NoST = A.NoST)
      ) X
      ORDER BY NamaStickBy, Tanggal, Tebal, NoST`;

async function getLaporan(awal, akhir) {
  const pool = await poolPromise;
  const adaTabelKru =
    (await pool.request().query(
      `SELECT CASE WHEN OBJECT_ID(N'dbo.ST_UpahStickKru', N'U') IS NOT NULL THEN 1 ELSE 0 END AS ok`,
    )).recordset[0]?.ok === 1;
  const result = await pool
    .request()
    .input("awal", sql.Date, awal)
    .input("akhir", sql.Date, akhir)
    .query(adaTabelKru ? QUERY_PER_KRU : QUERY_PER_LABEL);
  const rows = (result.recordset || []).map((row, i) => baris(row, i + 1));
  return {
    awal,
    akhir,
    groups: grup(rows),
    grandTotal: jumlah(rows),
  };
}

module.exports = {
  QUERY_PER_KRU,
  UOM_INCH,
  tebalMm,
  baris,
  jumlah,
  grup,
  getLaporan,
};
