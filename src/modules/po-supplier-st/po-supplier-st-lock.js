/**
 * Kunci PO untuk Label ST. PO dipilih langsung di label (bukan di penerimaan): pilihannya adalah
 * semua PO terbuka milik supplier penerimaan itu. Jenis kayu label harus ada di baris PO terpilih;
 * ukuran (tebal/lebar/panjang) bebas. Label boleh tanpa PO.
 * - Ton boleh melebihi PO (peringatan hanya di UI).
 * - Saat edit, PO label yang sekarang tetap bisa dipakai walau sudah Closed, dan jenis kayu lamanya
 *   boleh dipertahankan selama PO tidak diganti.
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
    .query("SELECT TOP 1 NoPenerimaanST, NoPO FROM PenerimaanSTPembelian_d WHERE NoST = @noST");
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

/** PO terbuka milik supplier (urut nomor). */
async function getOpenPONos(idSupplier) {
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("id", sql.Int, Number(idSupplier))
    .query("SELECT NoPO FROM POSupplierST_h WHERE IdSupplier = @id AND IsClosed = 0 ORDER BY NoPO");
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
 * null = tidak terkunci (bukan penerimaan pembelian, atau supplier tidak punya PO terbuka).
 * Selain itu: PO yang bisa dipilih beserta barisnya (target/terkirim/sisa Ton), PO label saat ini (edit),
 * dan jenis kayu + Ton label saat ini (`existing`, agar Ton label sendiri tidak terhitung dobel).
 */
async function getPOLock({ noPenerimaan, noST } = {}) {
  let receipt = String(noPenerimaan || "").trim();
  let currentNoPO = null;
  if (noST) {
    const link = await findReceiptOfLabel(noST);
    if (!link) return null;
    receipt = link.NoPenerimaanST;
    currentNoPO = link.NoPO ?? null;
  }
  if (!receipt) return null;

  const idSupplier = await getReceiptSupplier(receipt);
  if (idSupplier == null) return null;

  const poNos = await getOpenPONos(idSupplier);
  // PO label sekarang tetap muncul walau sudah Closed.
  if (currentNoPO && !poNos.includes(currentNoPO)) poNos.push(currentNoPO);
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
    currentNoPO,
    existing,
  };
}

/**
 * Lempar 400 bila PO/jenis kayu label tidak sesuai. Dipanggil sebelum label ditulis.
 * `noPO`: undefined = tidak dikirim (update: pertahankan PO sekarang), ""/null = tanpa PO, string = PO pilihan.
 * `dateCreate`: tanggal label; tidak boleh lebih kecil dari tanggal PO terpilih (diperiksa untuk label baru,
 * atau bila PO / tanggal label diubah).
 * @returns {{ noPO: string|null|undefined }} nilai yang harus ditulis ke label (undefined = jangan ubah)
 */
async function assertLabelSesuaiPO({ noPenerimaan, noST, noPO, idJenisKayu, dateCreate }) {
  const sent = noPO !== undefined;
  const requested = sent ? String(noPO ?? "").trim() || null : undefined;

  const lock = await getPOLock({ noPenerimaan, noST });
  if (!lock) {
    if (requested) throw httpError(400, "Tidak ada PO terbuka untuk supplier penerimaan ini");
    return { noPO: sent ? null : undefined };
  }

  const selected = sent ? requested : lock.currentNoPO;
  if (!selected) return { noPO: sent ? null : undefined };

  const po = lock.pos.find((p) => p.noPO === selected);
  if (!po) {
    throw httpError(
      400,
      `PO ${selected} tidak bisa dipakai: bukan PO supplier penerimaan ini, atau sudah ditutup`,
    );
  }

  const tglPO = po.tglPO;
  const tglLabel = toYmd(dateCreate);
  if (tglPO && tglLabel && tglLabel < tglPO) {
    const berubah = !noST || selected !== lock.currentNoPO || tglLabel !== (lock.existing?.DateCreate ?? null);
    if (berubah) {
      throw httpError(
        400,
        `Tanggal label (${fmtTgl(tglLabel)}) tidak boleh lebih kecil dari tanggal ${selected} (${fmtTgl(tglPO)}).`,
      );
    }
  }

  const jenis = Number(idJenisKayu ?? lock.existing?.IdJenisKayu);
  const inPO = po.lines.some((l) => Number(l.IdJenisKayu) === jenis);
  // Jenis lama label hanya dipertahankan bila label tetap berada di PO-nya sekarang.
  const keepOld = selected === lock.currentNoPO && Number(lock.existing?.IdJenisKayu) === jenis;
  if (!inPO && !keepOld) {
    throw httpError(
      400,
      `Jenis kayu ini tidak ada di ${selected}. Tambahkan jenis kayunya di PO, pilih PO lain, atau pilih "Tanpa PO".`,
    );
  }
  return { noPO: sent ? selected : undefined };
}

module.exports = { getPOLock, assertLabelSesuaiPO };
