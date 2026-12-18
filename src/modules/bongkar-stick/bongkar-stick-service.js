/**
 * Bongkar Stick (ST saja).
 *   BongkarStick_h            : header transaksi (K.XXXXXX)
 *   BongkarStickBongkaran_d   : label ST yang dibongkar (input) -> ST_h.DateUsage = tanggal transaksi
 *   BongkarStickHasil_d       : label ST hasil (output); keberadaan di tabel ini = penanda "dari bongkar stick"
 * Perilaku mengikuti Bongkar Susun.
 */
const { sql, poolPromise } = require("../../core/config/db");
const { assertPeriodeTerbuka, getKunciPeriode } = require("../../core/utils/periode-lock");
const penjualanStService = require("../penjualan/st/penjualan-st-service");

const INPUT = "BongkarStickBongkaran_d";
const OUTPUT = "BongkarStickHasil_d";

/** Label ST yang sudah dipakai di tempat lain (untuk pesan penolakan). */
const USED_BY = [
  { table: "S4SProduksiInputST", col: "NoProduksi", nama: "Proses Produksi S4S" },
  { table: "AdjustmentInputST", col: "NoAdjustment", nama: "Adjustment ST" },
  { table: "BongkarSusunInputST", col: "NoBongkarSusun", nama: "Bongkar Susun" },
  { table: INPUT, col: "NoBongkarStick", nama: "Bongkar Stick" },
];

const httpError = (status, message) => Object.assign(new Error(message), { status });
const floor4 = (v) => Math.floor(v * 10000) / 10000;
const clean = (label) => String(label || "").trim().toUpperCase();
// Kolom date mssql datang sebagai Date UTC tengah malam.
const ymd = (d) => new Date(d).toISOString().slice(0, 10);

function validTanggal(value) {
  const s = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw httpError(400, "Tanggal harus diisi");
  return s;
}

async function audit(transaction, user, aktivitas) {
  const r = new sql.Request(transaction);
  r.input("nip", sql.VarChar(50), user || "admin");
  r.input("aktivitas", sql.VarChar(500), `${aktivitas} (Web)`);
  await r.query(`INSERT INTO Riwayat ([Nip], [Tgl], [Aktivitas]) VALUES (@nip, GETDATE(), @aktivitas)`);
}

async function inTransaction(fn) {
  const pool = await poolPromise;
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (err) {
    try { await tx.rollback(); } catch { /* sudah dibatalkan server */ }
    throw err;
  }
}

/* ---------------- LIST / DETAIL ---------------- */

async function getAll({ search, top } = {}) {
  const pool = await poolPromise;
  const req = pool.request().input("top", sql.Int, Math.min(parseInt(top, 10) || 50, 200));
  const kw = String(search || "").trim();
  if (kw) req.input("kw", sql.VarChar(50), `%${kw}%`);
  const where = kw
    ? `WHERE h.NoBongkarStick LIKE @kw
        OR EXISTS (SELECT 1 FROM ${INPUT} i WHERE i.NoBongkarStick = h.NoBongkarStick AND i.NoST LIKE @kw)
        OR EXISTS (SELECT 1 FROM ${OUTPUT} o WHERE o.NoBongkarStick = h.NoBongkarStick AND o.NoST LIKE @kw)`
    : "";
  const r = await req.query(`
    SELECT TOP (@top) h.NoBongkarStick, h.Tanggal
    FROM BongkarStick_h h
    ${where}
    ORDER BY h.NoBongkarStick DESC
  `);
  return r.recordset;
}

async function getHeader(tx, no) {
  const req = tx ? new sql.Request(tx) : (await poolPromise).request();
  req.input("no", sql.VarChar(26), no);
  const r = await req.query(
    `SELECT NoBongkarStick, Tanggal FROM BongkarStick_h ${tx ? "WITH (UPDLOCK, HOLDLOCK)" : ""} WHERE NoBongkarStick = @no`,
  );
  return r.recordset[0] || null;
}

/** Header wajib ada dan periodenya belum dikunci. */
async function requireHeader(tx, no) {
  const header = await getHeader(tx, no);
  if (!header) throw httpError(404, `Bongkar Stick ${no} tidak ditemukan.`);
  if (header.Tanggal) await assertPeriodeTerbuka(header.Tanggal);
  return header;
}

async function fetchLabels(pool, no, table) {
  const r = await pool.request().input("no", sql.VarChar(26), no).query(`
    SELECT x.NoST AS label,
      ISNULL(SUM(FLOOR(CASE WHEN h.IdUOMTblLebar = 1
        THEN (d.Tebal * d.Lebar * d.Panjang * d.JmlhBatang) * 304.8 / 1000000000.0 / 1.416
        ELSE (d.Tebal * d.Lebar * d.Panjang * d.JmlhBatang) / 7200.8 END * 10000) / 10000), 0) AS ton,
      ISNULL(SUM(FLOOR(CASE WHEN h.IdUOMTblLebar = 1
        THEN (d.Tebal * d.Lebar * d.Panjang * d.JmlhBatang) * 304.8 / 1000000000.0
        ELSE (d.Tebal * d.Lebar * d.Panjang * d.JmlhBatang) * 1.416 / 7200.8 END * 10000) / 10000), 0) AS m3
    FROM ${table} x
    INNER JOIN ST_h h ON h.NoST = x.NoST
    LEFT JOIN ST_d d ON d.NoST = x.NoST
    WHERE x.NoBongkarStick = @no
    GROUP BY x.NoST
    ORDER BY x.NoST
  `);
  const sum = (f) => floor4(r.recordset.reduce((a, x) => a + (Number(x[f]) || 0), 0));
  return {
    labels: r.recordset.map((x) => x.label),
    total: { count: r.recordset.length, m3: sum("m3"), ton: sum("ton") },
  };
}

async function getDetail(no) {
  const pool = await poolPromise;
  const [input, output] = await Promise.all([fetchLabels(pool, no, INPUT), fetchLabels(pool, no, OUTPUT)]);
  return { input: input.labels, output: output.labels, inputTotal: input.total, outputTotal: output.total };
}

/** Riwayat dari tabel Riwayat (aktivitas web yang menyebut nomor transaksi ini). */
async function getHistory(no) {
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("kw", sql.VarChar(100), `% ${no} %Bongkar Stick%`)
    .query(`SELECT TOP 100 [Nip] AS oleh, [Tgl] AS waktu, [Aktivitas] AS aktivitas
            FROM Riwayat WHERE [Aktivitas] LIKE @kw ORDER BY [Tgl] DESC`);
  return r.recordset;
}

/* ---------------- HEADER ---------------- */

async function createHeader(data, user) {
  const tanggal = validTanggal(data.tanggal);
  await assertPeriodeTerbuka(tanggal);
  return inTransaction(async (tx) => {
    const g = await new sql.Request(tx).query(`
      SELECT ISNULL(MAX(TRY_CONVERT(int, RIGHT(NoBongkarStick, 6))), 0) AS n
      FROM BongkarStick_h WITH (UPDLOCK, HOLDLOCK) WHERE NoBongkarStick LIKE 'K.%'
    `);
    const no = `K.${String(Number(g.recordset[0].n) + 1).padStart(6, "0")}`;
    await new sql.Request(tx)
      .input("no", sql.VarChar(26), no)
      .input("tanggal", sql.Date, tanggal)
      .query("INSERT INTO BongkarStick_h (NoBongkarStick, Tanggal) VALUES (@no, @tanggal)");
    await audit(tx, user, `Membuat data ${no} pada Bongkar Stick`);
    return { noBongkarStick: no };
  });
}

async function updateHeader(no, data, user) {
  const tanggal = validTanggal(data.tanggal);
  await assertPeriodeTerbuka(tanggal);
  return inTransaction(async (tx) => {
    await requireHeader(tx, no);
    await new sql.Request(tx)
      .input("no", sql.VarChar(26), no)
      .input("tanggal", sql.Date, tanggal)
      .query(`
        UPDATE BongkarStick_h SET Tanggal = @tanggal WHERE NoBongkarStick = @no;
        -- Label yang dibongkar mengikuti tanggal transaksi.
        UPDATE s SET s.DateUsage = @tanggal
        FROM ST_h s INNER JOIN ${INPUT} i ON i.NoST = s.NoST
        WHERE i.NoBongkarStick = @no;
      `);
    await audit(tx, user, `Mengubah data ${no} pada Bongkar Stick`);
    return { noBongkarStick: no };
  });
}

/** Hapus transaksi: label input aktif kembali; label output hanya dilepas tautannya (tidak dihapus). */
async function deleteHeader(no, user) {
  return inTransaction(async (tx) => {
    await requireHeader(tx, no);
    const run = (query) => new sql.Request(tx).input("no", sql.VarChar(26), no).query(query);
    await run(`UPDATE s SET s.DateUsage = NULL FROM ST_h s INNER JOIN ${INPUT} i ON i.NoST = s.NoST WHERE i.NoBongkarStick = @no`);
    await run(`DELETE FROM ${INPUT} WHERE NoBongkarStick = @no`);
    const out = await run(`DELETE FROM ${OUTPUT} WHERE NoBongkarStick = @no`);
    await run("DELETE FROM BongkarStick_h WHERE NoBongkarStick = @no");
    await audit(tx, user, `Menghapus data ${no} pada Bongkar Stick`);
    return { noBongkarStick: no, outputDilepas: out.rowsAffected?.[0] || 0 };
  });
}

/* ---------------- LABEL INPUT ---------------- */

async function scanReady(no) {
  const header = await getHeader(null, no);
  if (!header) return { ready: false, message: "Pilih No Bongkar Stick terlebih dahulu!" };
  if (!header.Tanggal) return { ready: false, message: "Tanggal transaksi tidak valid!" };
  const { kunci } = await getKunciPeriode(null, header.Tanggal);
  if (kunci) return { ready: false, message: "Periode transaksi sudah ditutup!" };
  return { ready: true, message: "" };
}

/** @returns {Promise<string|null>} alasan label tidak boleh dibongkar, atau null bila boleh. */
async function alasanDitolak(exec, label, no, tanggal) {
  if (!label.startsWith("E.")) return `Label ${label || "-"} bukan label ST`;
  const q = async (text) => (await exec().input("label", sql.VarChar(13), label).query(text)).recordset;

  const st = await q("SELECT DateUsage, DateCreate FROM ST_h WHERE NoST = @label");
  const detail = await q("SELECT TOP 1 1 AS x FROM ST_d WHERE NoST = @label");
  if (!st.length || !detail.length) return `Label ${label} tidak ditemukan di database`;

  if (st[0].DateUsage == null) {
    if (st[0].DateCreate && tanggal && ymd(st[0].DateCreate) > tanggal) {
      return `Tanggal label ${label} lebih besar dari tanggal Bongkar Stick`;
    }
    return null;
  }
  for (const u of USED_BY) {
    const hit = await q(`SELECT TOP 1 ${u.col} AS v FROM ${u.table} WHERE NoST = @label`);
    if (hit.length) {
      return hit[0].v === no
        ? `Label ${label} sudah dimasukkan ke dalam tabel`
        : `Label ${label} sudah ada pada ${u.nama} : ${hit[0].v}`;
    }
  }
  return `Label ${label} sudah terpakai`;
}

async function lookup(no, rawLabel) {
  const header = await getHeader(null, no);
  if (!header) return { ok: false, message: "Pilih No Bongkar Stick terlebih dahulu!" };
  const pool = await poolPromise;
  const label = clean(rawLabel);
  const alasan = await alasanDitolak(() => pool.request(), label, no, header.Tanggal ? ymd(header.Tanggal) : null);
  return alasan ? { ok: false, message: alasan } : { ok: true, label };
}

/** Simpan label yang discan (satu transaksi: satu ditolak = semua batal). */
async function saveDetail(no, body, user) {
  const labels = [...new Set((Array.isArray(body?.st) ? body.st : []).map(clean).filter(Boolean))];
  if (!labels.length) return { total: 0, message: "Tidak ada data baru untuk disimpan." };

  return inTransaction(async (tx) => {
    const header = await requireHeader(tx, no);
    if (!header.Tanggal) throw httpError(400, "Tanggal transaksi tidak valid!");
    const tanggal = ymd(header.Tanggal);

    for (const label of labels) {
      const alasan = await alasanDitolak(() => new sql.Request(tx), label, no, tanggal);
      if (alasan) throw httpError(409, alasan);
      const upd = await new sql.Request(tx)
        .input("label", sql.VarChar(13), label)
        .input("tgl", sql.Date, tanggal)
        .query("UPDATE ST_h SET DateUsage = @tgl WHERE NoST = @label AND DateUsage IS NULL");
      if (!upd.rowsAffected?.[0]) throw httpError(409, `Label ${label} sudah terpakai`);
      await new sql.Request(tx)
        .input("no", sql.VarChar(26), no)
        .input("label", sql.VarChar(13), label)
        .query(`INSERT INTO ${INPUT} (NoBongkarStick, NoST) VALUES (@no, @label)`);
    }
    await audit(tx, user, `Menyimpan ${labels.length} label input pada data ${no} Bongkar Stick`);
    return { total: labels.length, message: "Berhasil menyimpan data" };
  });
}

/** Lepas satu label input: label aktif kembali. */
async function deleteLabel(no, rawLabel, user) {
  const label = clean(rawLabel);
  return inTransaction(async (tx) => {
    await requireHeader(tx, no);
    const run = (query) =>
      new sql.Request(tx).input("no", sql.VarChar(26), no).input("label", sql.VarChar(13), label).query(query);
    const del = await run(`DELETE FROM ${INPUT} WHERE NoBongkarStick = @no AND NoST = @label`);
    if (!del.rowsAffected?.[0]) throw httpError(404, `Label ${label} tidak ada pada Bongkar Stick ${no}.`);
    await run("UPDATE ST_h SET DateUsage = NULL WHERE NoST = @label");
    await audit(tx, user, `Menghapus label ${label} dari data ${no} Bongkar Stick`);
    return { noBongkarStick: no, label };
  });
}

/** Lepas tautan satu label output; labelnya tidak dihapus. */
async function deleteOutputLabel(no, rawLabel, user) {
  const label = clean(rawLabel);
  return inTransaction(async (tx) => {
    await requireHeader(tx, no);
    const del = await new sql.Request(tx)
      .input("no", sql.VarChar(26), no)
      .input("label", sql.VarChar(13), label)
      .query(`DELETE FROM ${OUTPUT} WHERE NoBongkarStick = @no AND NoST = @label`);
    if (!del.rowsAffected?.[0]) throw httpError(404, `Label ${label} bukan label output ${no}.`);
    await audit(tx, user, `Melepas label output ${label} dari data ${no} Bongkar Stick`);
    return { noBongkarStick: no, label };
  });
}

function getLabelInfo(label) {
  if (!clean(label).startsWith("E.")) throw httpError(400, "Label bukan label ST");
  return penjualanStService.getLabelInfo(clean(label));
}

module.exports = {
  getAll,
  getDetail,
  getHistory,
  createHeader,
  updateHeader,
  deleteHeader,
  scanReady,
  lookup,
  saveDetail,
  deleteLabel,
  deleteOutputLabel,
  getLabelInfo,
};
