// Upah stick per kru (V13): satu Label ST bisa beberapa kru, tarif & bundle per
// label, upah kru = tarif x tingkat kru, ST_h menyimpan total. Tanpa database.
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const plain = (v) => JSON.parse(JSON.stringify(v));

/** DB tiruan: tarif 819/910, MaxTingkat `max`; mencatat tulisan ke tabel kru & ST_h. */
function load({ max = 20, tabelKru = true, header, detail, kruTersimpan = [] } = {}) {
  const writes = [];
  const kru = [...kruTersimpan];
  class Request {
    constructor() {
      this.p = {};
    }
    input(name, _t, value) {
      this.p[name] = value;
      return this;
    }
    async query(q) {
      const p = this.p;
      if (q.includes("OBJECT_ID(N'dbo.MstTarifUpahStick'")) return { recordset: [{ ok: 1 }] };
      if (q.includes("OBJECT_ID(N'dbo.ST_UpahStickKru'")) return { recordset: [{ ok: tabelKru ? 1 : 0 }] };
      if (q.includes("FROM dbo.MstTarifUpahStick")) {
        return { recordset: [{ TarifBundlePendek: 819, TarifBundlePanjang: 910, MaxTingkat: max }] };
      }
      if (q.includes("FROM ST_h WHERE NoST")) return { recordset: header ? [header] : [] };
      if (q.includes("FROM ST_d WHERE NoST")) return { recordset: detail };
      if (q.includes("SELECT") && q.includes("FROM dbo.ST_UpahStickKru WHERE NoST")) return { recordset: kru };
      if (q.includes("DELETE FROM dbo.ST_UpahStickKru")) {
        kru.length = 0;
        writes.push(["hapus kru"]);
      } else if (q.includes("INSERT INTO dbo.ST_UpahStickKru")) {
        kru.push({ idStickBy: p.kru, jumlahTingkat: p.t });
        writes.push(["kru", p.urut, p.kru, p.t]);
      } else if (q.includes("UPDATE dbo.ST_UpahStickKru")) {
        writes.push(["upah kru", p.tarif]);
      } else if (q.includes("UPDATE ST_h SET JumlahTingkat")) {
        writes.push(["total tingkat", p.t]);
      } else if (q.includes("UPDATE ST_h SET")) {
        writes.push(["upah label", p.jenis, p.tarif, p.upah, p.ket]);
      }
      return { recordset: [] };
    }
  }
  const t = () => "t";
  const sql = { Request, Transaction: class {}, VarChar: t, Int: "Int", Date: "Date", Decimal: t };
  const db = { sql, poolPromise: Promise.resolve({ request: () => new Request() }) };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, "src/modules/label/st/upah-stick.js"), "utf8"), {
    module,
    exports: module.exports,
    console,
    Date,
    Math,
    Number,
    String,
    Object,
    Set,
    Array,
    Promise,
    require: (n) =>
      n.includes("/db")
        ? db
        : n.includes("http-error")
          ? { badReq: (m) => Object.assign(new Error(m), { statusCode: 400 }) }
          : require(n),
  });
  return { up: module.exports, writes, kru };
}

// Bundle panjang (66 batang >= 4 ft vs 89 < 4 ft = 74%), tebal 44 mm.
const detail = [
  { Tebal: 44, Panjang: 4, JmlhBatang: 66 },
  { Tebal: 44, Panjang: 2, JmlhBatang: 89 },
];
const header = { DateCreate: "2026-12-01", JumlahTingkat: null, IdJenisKayu: 5, IdUOMTblLebar: 1, IdUOMPanjang: 4, IdStickBy: 177 };

(async () => {
  // parseUpahKru: format baru, tablet lama, dan penolakan.
  {
    const { up } = load();
    assert.deepEqual(plain(up.parseUpahKru({ upahKru: [{ idStickBy: "177", jumlahTingkat: "6" }, { idStickBy: 180, jumlahTingkat: 5 }] })), [
      { idStickBy: 177, jumlahTingkat: 6 },
      { idStickBy: 180, jumlahTingkat: 5 },
    ]);
    assert.deepEqual(plain(up.parseUpahKru({ upahKru: [] })), [], "kosong = hapus kru");
    assert.deepEqual(plain(up.parseUpahKru({ upahKru: null })), []);
    assert.equal(up.parseUpahKru({}), undefined, "tidak dikirim = biarkan");
    // Tablet lama: jumlahTingkat + idStickBy label -> satu kru.
    assert.deepEqual(plain(up.parseUpahKru({ jumlahTingkat: 11, idStickBy: 177 })), [{ idStickBy: 177, jumlahTingkat: 11 }]);
    assert.deepEqual(plain(up.parseUpahKru({ jumlahTingkat: "" })), []);
    const tolak = [
      [{ upahKru: [{ idStickBy: 177, jumlahTingkat: 1 }, { idStickBy: 177, jumlahTingkat: 2 }] }, /dobel/],
      [{ upahKru: [{ jumlahTingkat: 2 }] }, /Stick By wajib/],
      [{ upahKru: [{ idStickBy: 177 }] }, /tingkat wajib/],
      [{ upahKru: [{ idStickBy: 177, jumlahTingkat: 1000 }] }, /0-999/],
      [{ upahKru: "x" }, /tidak valid/],
      [{ jumlahTingkat: 5 }, /Pilih Stick By/],
    ];
    for (const [data, pesan] of tolak) {
      assert.throws(() => up.parseUpahKru(data), (e) => e.statusCode === 400 && pesan.test(e.message), JSON.stringify(data));
    }
    assert.equal(up.totalTingkat([{ jumlahTingkat: 6 }, { jumlahTingkat: 5 }]), 11);
    assert.equal(up.totalTingkat([]), null);
    console.log("PASS parseUpahKru: format kru, tablet lama, dobel/kosong ditolak");
  }

  // Preview: tarif per label, upah dibagi per kru.
  {
    const { up } = load();
    const p = await up.previewUpah({
      idJenisKayu: 5,
      dateCreate: "2026-12-01",
      idUOMTebal: 1,
      idUOMPanjang: 4,
      details: detail.map((d) => ({ tebal: d.Tebal, panjang: d.Panjang, jmlhBatang: d.JmlhBatang })),
      upahKru: [{ idStickBy: 177, jumlahTingkat: 6 }, { idStickBy: 180, jumlahTingkat: 5 }],
    });
    assert.equal(p.jenisBundle, "PANJANG");
    assert.equal(p.tingkat, 11);
    assert.equal(p.tarif, 910);
    assert.equal(p.upah, 10010);
    assert.deepEqual(plain(p.kru), [
      { idStickBy: 177, jumlahTingkat: 6, upah: 5460 },
      { idStickBy: 180, jumlahTingkat: 5, upah: 4550 },
    ]);
    console.log("PASS preview: upah total 10.010 = NORTA 5.460 + SARI 4.550");
  }

  // Simpan: baris kru ditulis ulang, total di ST_h, upah kru = tarif x tingkat.
  {
    const { up, writes } = load({ header, detail });
    const out = await up.simpanUpahStick({}, "E.1", [{ idStickBy: 177, jumlahTingkat: 6 }, { idStickBy: 180, jumlahTingkat: 5 }]);
    assert.deepEqual(writes, [
      ["hapus kru"],
      ["kru", 1, 177, 6],
      ["kru", 2, 180, 5],
      ["total tingkat", 11],
      ["upah kru", 910],
      ["upah label", "PANJANG", 910, 10010, null],
    ]);
    assert.equal(out.upah, 10010);
    assert.deepEqual(plain(out.kru).map((k) => k.upah), [5460, 4550]);
    console.log("PASS simpan: dua kru, total 11 tingkat, upah per kru");
  }

  // Batas MaxTingkat berlaku untuk TOTAL kru.
  {
    const { up, writes } = load({ header, detail, max: 10 });
    await assert.rejects(
      () => up.simpanUpahStick({}, "E.1", [{ idStickBy: 177, jumlahTingkat: 6 }, { idStickBy: 180, jumlahTingkat: 5 }]),
      (e) => e.statusCode === 400 && /tidak boleh melebihi 10/.test(e.message),
    );
    assert.ok(!writes.some((w) => w[0] === "kru"), "tidak ada yang ditulis");
    console.log("PASS MaxTingkat: total 11 kru > 10 ditolak sebelum menulis");
  }

  // Hitung ulang tanpa kiriman kru: pakai kru tersimpan, tidak menulis ulang kru.
  {
    const { up, writes } = load({
      header: { ...header, JumlahTingkat: 11 },
      detail,
      kruTersimpan: [{ idStickBy: 177, jumlahTingkat: 6 }, { idStickBy: 180, jumlahTingkat: 5 }],
      max: 1,
    });
    const out = await up.simpanUpahStick({}, "E.1", undefined);
    assert.ok(!writes.some((w) => w[0] === "hapus kru" || w[0] === "kru"), "kru tidak ditulis ulang");
    assert.equal(out.upah, 10010, "MaxTingkat tidak memblokir hitung ulang");
    console.log("PASS hitung ulang: kru tersimpan dipakai, tidak ditulis ulang");
  }

  // Kosongkan kru: label tanpa upah.
  {
    const { up, writes } = load({ header: { ...header, JumlahTingkat: 11 }, detail });
    const out = await up.simpanUpahStick({}, "E.1", []);
    assert.deepEqual(writes.slice(0, 2), [["hapus kru"], ["total tingkat", null]]);
    assert.equal(out.upah, null);
    console.log("PASS kosongkan kru: total & upah NULL");
  }

  // Database belum V13: satu kru tetap jalan (ke ST_h), lebih dari satu ditolak.
  {
    const satu = load({ header, detail, tabelKru: false });
    const out = await satu.up.simpanUpahStick({}, "E.1", [{ idStickBy: 177, jumlahTingkat: 11 }]);
    assert.equal(out.upah, 10010);
    assert.ok(!satu.writes.some((w) => w[0] === "kru"), "tanpa tabel kru tidak menulis kru");
    const dua = load({ header, detail, tabelKru: false });
    await assert.rejects(
      () => dua.up.simpanUpahStick({}, "E.1", [{ idStickBy: 177, jumlahTingkat: 6 }, { idStickBy: 180, jumlahTingkat: 5 }]),
      /migrasi V13/,
    );
    console.log("PASS tanpa V13: satu kru jalan, dua kru ditolak");
  }

  // Migrasi V13: tabel, FK cascade, pindah data lama.
  {
    const mig = fs.readFileSync(path.join(root, "db/migrations/sql/V13__upah_stick_per_kru.sql"), "utf8");
    assert.ok(mig.includes("CREATE TABLE dbo.ST_UpahStickKru"));
    assert.ok(mig.includes("ON DELETE CASCADE"), "hapus label dari aplikasi mana pun ikut menghapus kru");
    assert.ok(mig.includes("UNIQUE (NoST, IdStickBy)"));
    assert.ok(/INSERT INTO dbo\.ST_UpahStickKru[\s\S]*FROM dbo\.ST_h/.test(mig), "data lama dipindah");
    assert.ok(mig.includes("NOT EXISTS (SELECT 1 FROM dbo.ST_UpahStickKru"), "aman dijalankan ulang");
    console.log("PASS migrasi V13: tabel kru, cascade, data lama dipindah");
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
