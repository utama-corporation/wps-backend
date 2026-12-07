/**
 * Kunci PO untuk Label ST. PO dipilih di Penerimaan ST (boleh lebih dari satu); label tidak memilih PO.
 * Bila penerimaan punya PO: jenis kayu label harus ada di salah satu PO penerimaan, dan tanggal label
 * tidak boleh lebih kecil dari tanggal PO tertua. Ukuran (tebal/lebar/panjang) bebas.
 * - Ton boleh melebihi PO (peringatan hanya di UI); kiriman dibagi otomatis ke PO (SP_AlokasiKirimPOSawnTimber).
 * - Saat edit, jenis kayu lama label boleh dipertahankan.
 */
const { sql, poolPromise } = require("../../core/config/db");
const service = require("./po-supplier-st-service");
const { hitungTon } = require("../penerimaan-st-pembelian/penerimaan-st-pembelian-service");

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const round4 = (n) => Math.round(n * 10000) / 10000;

/** Tanggal kalender "YYYY-MM-DD" dari Date (kolom date mssql) atau string. */
const toYmd = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const fmtTgl = (ymd) => ymd.split("-").reverse().join("-"); // dd-mm-yyyy

async function findReceiptOfLabel(noST) {
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("noST", sql.VarChar(13), noST)
    .query("SELECT TOP 1 NoPenerimaanST FROM PenerimaanSTPembelian_d WHERE NoST = @noST");
  return r.recordset[0] ?? null;
}

async function getReceiptSupplier(noPenerimaan) {
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("no", sql.VarChar(13), noPenerimaan)
    .query("SELECT IdSupplier FROM PenerimaanSTPembelian_h WHERE NoPenerimaanST = @no");
  return r.recordset[0]?.IdSupplier ?? null;
}

/** PO yang dipilih penerimaan (urut nomor). */
async function getReceiptPONos(noPenerimaan) {
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("no", sql.VarChar(13), noPenerimaan)
    .query("SELECT NoPO FROM PenerimaanSTPembelian_PO WHERE NoPenerimaanST = @no ORDER BY NoPO");
  return r.recordset.map((x) => x.NoPO);
}

/** Jenis kayu + total Ton label yang tersimpan sekarang (null bila label tidak ada). */
async function getLabelInfo(noST) {
  const pool = await poolPromise;
  const r = await pool.request().input("noST", sql.VarChar(13), noST).query(`
    SELECT h.IdJenisKayu, k.Jenis AS JenisKayu, h.DateCreate, h.IdUOMTblLebar, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
    FROM ST_h h
    LEFT JOIN ST_d d ON d.NoST = h.NoST
    LEFT JOIN MstJenisKayu k ON k.IdJenisKayu = h.IdJenisKayu
    WHERE h.NoST = @noST
  `);
  if (!r.recordset.length) return null;
  const first = r.recordset[0];
  const ton = r.recordset.reduce(
    (sum, x) => sum + (x.Tebal == null ? 0 : hitungTon(x.Tebal, x.Lebar, x.Panjang, x.JmlhBatang, x.IdUOMTblLebar)),
    0,
  );
  return { IdJenisKayu: first.IdJenisKayu, JenisKayu: first.JenisKayu, DateCreate: toYmd(first.DateCreate), Ton: round4(ton) };
}

/**
 * null = tidak terkunci (bukan penerimaan pembelian, atau penerimaan tidak memilih PO).
 * Selain itu: PO milik penerimaan beserta barisnya (target/terkirim/sisa Ton), dan jenis kayu + Ton
 * label saat ini (`existing`, agar Ton label sendiri tidak terhitung dobel).
 */
async function getPOLock({ noPenerimaan, noST } = {}) {
  let receipt = String(noPenerimaan || "").trim();
  if (noST) {
    const link = await findReceiptOfLabel(noST);
    if (!link) return null;
    receipt = link.NoPenerimaanST;
  }
  if (!receipt) return null;

  const idSupplier = await getReceiptSupplier(receipt);
  if (idSupplier == null) return null;

  const poNos = await getReceiptPONos(receipt);
  if (!poNos.length) return null;

  const [pos, existing] = await Promise.all([
    Promise.all(poNos.map((no) => service.getByNo(no))),
    noST ? getLabelInfo(noST) : Promise.resolve(null),
  ]);
  return {
    noPenerimaanST: receipt,
    idSupplier,
    pos: pos.map((p) => ({
      noPO: p.header.NoPO,
      isClosed: !!p.header.IsClosed,
      tglPO: toYmd(p.header.TglPO),
      lines: p.lines,
    })),
    existing,
  };
}

/**
 * Lempar 400 bila jenis kayu / tanggal label tidak sesuai PO penerimaan. Dipanggil sebelum label ditulis.
 * `dateCreate`: tanggal label; tidak boleh lebih kecil dari tanggal PO tertua penerimaan
 * (diperiksa untuk label baru, atau bila tanggal label diubah).
 */
async function assertLabelSesuaiPO({ noPenerimaan, noST, idJenisKayu, dateCreate }) {
  const lock = await getPOLock({ noPenerimaan, noST });
  if (!lock) return;

  const tglPOs = lock.pos.map((p) => p.tglPO).filter(Boolean).sort();
  const tglTertua = tglPOs[0] ?? null;
  const tglLabel = toYmd(dateCreate);
  if (tglTertua && tglLabel && tglLabel < tglTertua) {
    const berubah = !noST || tglLabel !== (lock.existing?.DateCreate ?? null);
    if (berubah) {
      const po = lock.pos.find((p) => p.tglPO === tglTertua);
      throw httpError(
        400,
        `Tanggal label (${fmtTgl(tglLabel)}) tidak boleh lebih kecil dari tanggal ${po.noPO} (${fmtTgl(tglTertua)}).`,
      );
    }
  }

  const jenis = Number(idJenisKayu ?? lock.existing?.IdJenisKayu);
  const inPO = lock.pos.some((p) => p.lines.some((l) => Number(l.IdJenisKayu) === jenis));
  const keepOld = Number(lock.existing?.IdJenisKayu) === jenis;
  if (!inPO && !keepOld) {
    throw httpError(
      400,
      `Jenis kayu ini tidak ada di PO penerimaan (${lock.pos.map((p) => p.noPO).join(", ")}). Tambahkan jenis kayunya di PO atau pilih PO lain di Penerimaan ST.`,
    );
  }
}

module.exports = { getPOLock, assertLabelSesuaiPO };
