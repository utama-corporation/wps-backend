const { sql, poolPromise } = require("../../core/config/db");

const HEADER = "POSupplierST_h";
const DETAIL = "POSupplierST_d";
const RECEIPT = "PenerimaanSTPembelian_h";
const RECEIPT_LABEL = "PenerimaanSTPembelian_d";
const { hitungTon } = require("../penerimaan-st-pembelian/penerimaan-st-pembelian-service");

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const round4 = (n) => Math.round(n * 10000) / 10000;

async function inTransaction(fn) {
  const pool = await poolPromise;
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (err) {
    try {
      await tx.rollback();
    } catch (_) {
      /* transaksi sudah dibatalkan server */
    }
    throw err;
  }
}

const request = (tx) => new sql.Request(tx);

/* ============================================================
 * REALISASI
 * ==========================================================*/

/**
 * Hitung realisasi per baris PO (per jenis kayu) dalam TON dari rincian label ST.
 * Ton tiap baris ST_d memakai hitungTon (dibulatkan turun 4 desimal, paritas tablet).
 * Jenis kayu yang tidak ada di PO masuk `outside`.
 */
function computeRealisasi(lines, items) {
  const result = lines.map((l) => ({ ...l, RealTon: 0 }));
  const outsideMap = new Map();

  for (const item of items) {
    const ton = hitungTon(item.Tebal, item.Lebar, item.Panjang, item.JmlhBatang, item.IdUOMTblLebar);
    const line = result.find((l) => Number(l.IdJenisKayu) === Number(item.IdJenisKayu));
    if (line) {
      line.RealTon += ton;
      continue;
    }
    const key = Number(item.IdJenisKayu);
    const cur = outsideMap.get(key) || { IdJenisKayu: key, JenisKayu: item.JenisKayu, Ton: 0 };
    cur.Ton += ton;
    outsideMap.set(key, cur);
  }

  for (const l of result) {
    const target = Number(l.Ton) || 0;
    l.RealTon = round4(l.RealTon);
    l.Sisa = round4(target - l.RealTon); // negatif = melebihi PO
    l.Persen = target > 0 ? Math.round((l.RealTon / target) * 1000) / 10 : 0;
  }

  const progres = !items.length
    ? "BELUM"
    : result.every((l) => l.Sisa <= 0)
      ? "TERPENUHI"
      : "SEBAGIAN";

  const outside = [...outsideMap.values()].map((o) => ({ ...o, Ton: round4(o.Ton) }));
  return { lines: result, outside, progres };
}

async function getLines(no) {
  const pool = await poolPromise;
  const r = await pool.request().input("no", sql.VarChar(13), no).query(`
    SELECT d.NoUrut, d.IdJenisKayu, k.Jenis AS JenisKayu, d.Ton
    FROM ${DETAIL} d
    LEFT JOIN MstJenisKayu k ON k.IdJenisKayu = d.IdJenisKayu
    WHERE d.NoPO = @no
    ORDER BY d.NoUrut
  `);
  return r.recordset;
}

/** Rincian ukuran label ST yang PO efektifnya = PO ini (reject tidak ikut). */
async function getDeliveredItems(no) {
  const pool = await poolPromise;
  const r = await pool.request().input("no", sql.VarChar(13), no).query(`
    SELECT pd.NoPenerimaanST, h.NoST, h.IdJenisKayu, k.Jenis AS JenisKayu,
           h.IdUOMTblLebar, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
    FROM ${RECEIPT_LABEL} pd
    INNER JOIN ST_h h ON h.NoST = pd.NoST
    INNER JOIN ST_d d ON d.NoST = h.NoST
    LEFT JOIN MstJenisKayu k ON k.IdJenisKayu = h.IdJenisKayu
    WHERE pd.NoPO = @no
  `);
  return r.recordset;
}

/** Penerimaan yang punya label ber-PO ini + jumlah labelnya. */
async function getReceipts(no) {
  const pool = await poolPromise;
  const r = await pool.request().input("no", sql.VarChar(13), no).query(`
    SELECT p.NoPenerimaanST, p.TglMasuk, p.NoPlat, p.NoTruk, COUNT(1) AS JmlLabel
    FROM ${RECEIPT_LABEL} x
    INNER JOIN ${RECEIPT} p ON p.NoPenerimaanST = x.NoPenerimaanST
    WHERE x.NoPO = @no
    GROUP BY p.NoPenerimaanST, p.TglMasuk, p.NoPlat, p.NoTruk
    ORDER BY p.NoPenerimaanST
  `);
  return r.recordset;
}

/* ============================================================
 * LIST / DETAIL / MASTER
 * ==========================================================*/

const SELECT_HEADER = `
  SELECT h.NoPO, h.TglPO, h.TglKirim, h.IdSupplier, s.NmSupplier AS Supplier, h.Note,
         STUFF((
           SELECT DISTINCT ', ' + k.Jenis
           FROM ${DETAIL} d
           INNER JOIN MstJenisKayu k ON k.IdJenisKayu = d.IdJenisKayu
           WHERE d.NoPO = h.NoPO
           FOR XML PATH(''), TYPE
         ).value('.', 'nvarchar(max)'), 1, 2, '') AS JenisKayu,
         h.IsClosed, h.TglClose,
         (SELECT COUNT(DISTINCT x.NoPenerimaanST) FROM ${RECEIPT_LABEL} x WHERE x.NoPO = h.NoPO) AS JmlPenerimaan
  FROM ${HEADER} h
  LEFT JOIN MstSupplier s ON s.IdSupplier = h.IdSupplier
`;

async function getAll({ search, idSupplier, status, page, limit } = {}) {
  const pool = await poolPromise;
  const p = Math.max(parseInt(page, 10) || 1, 1);
  const size = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);

  const conditions = [];
  const bind = (req) => {
    const keyword = String(search || "").trim();
    if (keyword) req.input("kw", sql.VarChar(100), `%${keyword}%`);
    if (Number(idSupplier) > 0) req.input("idSupplier", sql.Int, Number(idSupplier));
    return req;
  };
  if (String(search || "").trim()) conditions.push("(h.NoPO LIKE @kw OR s.NmSupplier LIKE @kw)");
  if (Number(idSupplier) > 0) conditions.push("h.IdSupplier = @idSupplier");
  if (status === "open") conditions.push("h.IsClosed = 0");
  if (status === "closed") conditions.push("h.IsClosed = 1");
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const list = await bind(pool.request())
    .input("offset", sql.Int, (p - 1) * size)
    .input("size", sql.Int, size)
    .query(`${SELECT_HEADER} ${where} ORDER BY h.NoPO DESC OFFSET @offset ROWS FETCH NEXT @size ROWS ONLY`);
  const count = await bind(pool.request()).query(`
    SELECT COUNT(1) AS Total FROM ${HEADER} h
    LEFT JOIN MstSupplier s ON s.IdSupplier = h.IdSupplier ${where}
  `);
  const total = count.recordset[0].Total;
  return { data: list.recordset, page: p, limit: size, total, totalPages: Math.ceil(total / size) };
}

async function getHeader(no) {
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("no", sql.VarChar(13), no)
    .query(`${SELECT_HEADER} WHERE h.NoPO = @no`);
  return r.recordset[0] || null;
}

async function getByNo(no) {
  const header = await getHeader(no);
  if (!header) throw httpError(404, "PO tidak ditemukan");
  const [lines, items, receipts] = await Promise.all([getLines(no), getDeliveredItems(no), getReceipts(no)]);
  return { header, ...computeRealisasi(lines, items), receipts };
}

/** PO Open milik satu supplier (pilihan di form ST Pembelian). */
async function getOpenBySupplier(idSupplier) {
  const pool = await poolPromise;
  const r = await pool.request().input("idSupplier", sql.Int, Number(idSupplier) || 0).query(`
    SELECT NoPO, TglPO, TglKirim, Note
    FROM ${HEADER}
    WHERE IsClosed = 0 AND IdSupplier = @idSupplier
    ORDER BY NoPO DESC
  `);
  return r.recordset;
}

async function getMasters() {
  const pool = await poolPromise;
  const [supplier, jenisKayu] = await Promise.all([
    pool.request().query("SELECT IdSupplier, NmSupplier FROM MstSupplier WHERE [Enable] = 1 ORDER BY NmSupplier"),
    pool.request().query("SELECT IdJenisKayu, Jenis FROM MstJenisKayu WHERE IsST = 1 AND [Enable] = 1 ORDER BY Jenis"),
  ]);
  return { supplier: supplier.recordset, jenisKayu: jenisKayu.recordset };
}

/* ============================================================
 * VALIDASI
 * ==========================================================*/

function normalizeLines(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw httpError(400, "Minimal 1 baris jenis kayu PO");
  const lines = raw.map((d, i) => {
    const baris = `Baris ${i + 1}`;
    const idJenisKayu = Number(d.idJenisKayu);
    if (!Number.isInteger(idJenisKayu) || idJenisKayu <= 0) {
      throw httpError(400, `${baris}: jenis kayu wajib dipilih`);
    }
    const ton = round4(Number(d.ton));
    if (!(ton > 0)) throw httpError(400, `${baris}: Ton harus lebih dari 0`);
    return { idJenisKayu, ton };
  });

  // Satu jenis kayu satu baris (juga dijaga unique index di database).
  const seen = new Set();
  lines.forEach((l, i) => {
    if (seen.has(l.idJenisKayu)) throw httpError(400, `Baris ${i + 1}: jenis kayu sudah ada di baris lain`);
    seen.add(l.idJenisKayu);
  });
  return lines;
}

function validateHeader(d) {
  if (!d.tglPO) throw httpError(400, "Tanggal PO wajib diisi");
  if (d.tglKirim && String(d.tglKirim) < String(d.tglPO)) {
    throw httpError(400, "Tanggal kirim tidak boleh sebelum tanggal PO");
  }
  if (!Number.isInteger(Number(d.idSupplier)) || Number(d.idSupplier) <= 0) {
    throw httpError(400, "Supplier wajib dipilih");
  }
}

function bindHeader(req, d) {
  req.input("tglPO", sql.Date, d.tglPO);
  req.input("tglKirim", sql.Date, d.tglKirim || null);
  req.input("idSupplier", sql.Int, Number(d.idSupplier));
  req.input("note", sql.NVarChar(100), d.note ? String(d.note).slice(0, 100) : null);
}

async function assertSupplierAktif(tx, idSupplier) {
  const r = await request(tx)
    .input("id", sql.Int, Number(idSupplier))
    .query("SELECT 1 AS x FROM MstSupplier WHERE IdSupplier = @id AND [Enable] = 1");
  if (!r.recordset.length) throw httpError(400, "Supplier tidak ditemukan atau tidak aktif");
}

/** Kunci baris PO sampai transaksi selesai. */
async function lockPO(tx, no) {
  const r = await request(tx).input("no", sql.VarChar(13), no).query(`
    SELECT NoPO, IdSupplier, IsClosed FROM ${HEADER} WITH (UPDLOCK, HOLDLOCK) WHERE NoPO = @no
  `);
  if (!r.recordset.length) throw httpError(404, "PO tidak ditemukan");
  return r.recordset[0];
}

/** Jumlah label ST yang memakai PO ini. */
async function countReceipts(tx, no) {
  const r = await request(tx)
    .input("no", sql.VarChar(13), no)
    .query(`SELECT COUNT(1) AS n FROM ${RECEIPT_LABEL} WHERE NoPO = @no`);
  return r.recordset[0].n;
}

/**
 * Pastikan PO boleh dipilih untuk sebuah label (mengunci baris PO).
 * PO Closed hanya boleh bila label itu memang sudah memakainya (alreadyLinked).
 */
async function assertPOUsable(tx, noPO, idSupplier, alreadyLinked = false) {
  if (!noPO) return;
  const r = await request(tx).input("no", sql.VarChar(13), noPO).query(`
    SELECT IdSupplier, IsClosed FROM ${HEADER} WITH (UPDLOCK, HOLDLOCK) WHERE NoPO = @no
  `);
  const po = r.recordset[0];
  if (!po) throw httpError(400, `PO ${noPO} tidak ditemukan`);
  if (Number(po.IdSupplier) !== Number(idSupplier)) {
    throw httpError(400, `PO ${noPO} milik supplier lain`);
  }
  if (po.IsClosed && !alreadyLinked) throw httpError(409, `PO ${noPO} sudah ditutup`);
}

/* ============================================================
 * CREATE / UPDATE / DELETE / CLOSE
 * ==========================================================*/

async function nextNo(tx) {
  const r = await request(tx).query(`
    SELECT TOP 1 NoPO FROM ${HEADER} WITH (UPDLOCK, HOLDLOCK)
    WHERE NoPO LIKE 'PO.%'
    ORDER BY NoPO DESC
  `);
  const last = r.recordset[0]?.NoPO;
  const n = last ? parseInt(String(last).slice(3), 10) : 0;
  return `PO.${String((Number.isFinite(n) ? n : 0) + 1).padStart(6, "0")}`;
}

async function insertLines(tx, no, lines) {
  for (let i = 0; i < lines.length; i++) {
    const d = lines[i];
    await request(tx)
      .input("no", sql.VarChar(13), no)
      .input("noUrut", sql.Int, i + 1)
      .input("idJenisKayu", sql.Int, d.idJenisKayu)
      .input("ton", sql.Decimal(18, 4), d.ton).query(`
        INSERT INTO ${DETAIL} (NoPO, NoUrut, IdJenisKayu, Ton)
        VALUES (@no, @noUrut, @idJenisKayu, @ton)
      `);
  }
}

async function linesChanged(tx, no, lines) {
  const r = await request(tx).input("no", sql.VarChar(13), no).query(`
    SELECT IdJenisKayu, Ton FROM ${DETAIL} WHERE NoPO = @no ORDER BY NoUrut
  `);
  const before = r.recordset.map((x) => [Number(x.IdJenisKayu), round4(Number(x.Ton))].join("|"));
  const after = lines.map((x) => [x.idJenisKayu, x.ton].join("|"));
  return before.join(";") !== after.join(";");
}

async function create(data, idUser) {
  validateHeader(data);
  const lines = normalizeLines(data.details);
  return inTransaction(async (tx) => {
    await assertSupplierAktif(tx, data.idSupplier);
    const noPO = await nextNo(tx);
    const req = request(tx).input("no", sql.VarChar(13), noPO).input("idUser", sql.Int, Number(idUser) || null);
    bindHeader(req, data);
    await req.query(`
      INSERT INTO ${HEADER} (NoPO, TglPO, TglKirim, IdSupplier, Note, IdUserCreate)
      VALUES (@no, @tglPO, @tglKirim, @idSupplier, @note, @idUser)
    `);
    await insertLines(tx, noPO, lines);
    return { noPO };
  });
}

async function update(no, data) {
  validateHeader(data);
  const lines = normalizeLines(data.details);
  return inTransaction(async (tx) => {
    const po = await lockPO(tx, no);
    if (po.IsClosed) throw httpError(409, "PO sudah ditutup. Buka kembali sebelum diubah.");
    if (Number(po.IdSupplier) !== Number(data.idSupplier)) {
      if ((await countReceipts(tx, no)) > 0) {
        throw httpError(409, "Supplier tidak bisa diganti karena PO sudah dipakai label ST");
      }
      await assertSupplierAktif(tx, data.idSupplier);
    }
    const req = request(tx).input("no", sql.VarChar(13), no);
    bindHeader(req, data);
    await req.query(`
      UPDATE ${HEADER}
      SET TglPO = @tglPO, TglKirim = @tglKirim, IdSupplier = @idSupplier, Note = @note
      WHERE NoPO = @no
    `);
    if (await linesChanged(tx, no, lines)) {
      await request(tx).input("no", sql.VarChar(13), no).query(`DELETE FROM ${DETAIL} WHERE NoPO = @no`);
      await insertLines(tx, no, lines);
    }
    return { noPO: no };
  });
}

async function remove(no) {
  return inTransaction(async (tx) => {
    await lockPO(tx, no);
    const n = await countReceipts(tx, no);
    if (n > 0) {
      throw httpError(409, `PO ${no} sudah dipakai ${n} label ST. Gunakan Tutup PO.`);
    }
    for (const table of [DETAIL, HEADER]) {
      await request(tx).input("no", sql.VarChar(13), no).query(`DELETE FROM ${table} WHERE NoPO = @no`);
    }
    return { noPO: no };
  });
}

async function setClosed(no, closed, idUser) {
  return inTransaction(async (tx) => {
    const po = await lockPO(tx, no);
    if (Boolean(po.IsClosed) === closed) {
      throw httpError(409, closed ? "PO sudah ditutup" : "PO masih terbuka");
    }
    await request(tx)
      .input("no", sql.VarChar(13), no)
      .input("closed", sql.Bit, closed ? 1 : 0)
      .input("idUser", sql.Int, closed ? Number(idUser) || null : null).query(`
        UPDATE ${HEADER}
        SET IsClosed = @closed,
            TglClose = CASE WHEN @closed = 1 THEN GETDATE() ELSE NULL END,
            IdUserClose = @idUser
        WHERE NoPO = @no
      `);
    return { noPO: no };
  });
}

module.exports = {
  computeRealisasi,
  assertPOUsable,
  getAll,
  getByNo,
  getOpenBySupplier,
  getMasters,
  create,
  update,
  remove,
  setClosed,
};
