// Grade kayu bulat pada rincian tren bahan baku Dashboard. Tanpa database.
const assert = require("node:assert/strict");
const path = require("path");
const db = path.resolve(__dirname, "../src/core/config/db.js");
require.cache[db] = { id: db, filename: db, loaded: true, exports: { sql: {}, poolPromise: Promise.resolve({}) } };
const { rincianKb } = require("../src/modules/dashboard-home/dashboard-home-service");

const kg = (gradeKg, ton) => ({ date: "2026-12-17", jenis: "RAMBUNG", gradeKg, IdPengukuran: 5, ton });
const log = (IdPengukuran, Tebal, ton, tanda = {}) => ({
  date: "2026-12-18", jenis: "JABON", gradeKg: null, IdPengukuran, Tebal, Lebar: 1, ton, ...tanda,
});

const hasil = rincianKb([
  kg("RAMBUNG - STD", 34.89), kg("RAMBUNG - MC", 0.47), kg("RAMBUNG - SAMSAM", 5), kg("RAMBUNG - AFKIR", 0),
  log(11, 16, 10), log(11, 9, 1), // gol 11: di bawah 16 = afkir
  log(2, 9, 2), log(2, 0, 0.5), // gol 2: di bawah 9 = afkir
  log(11, 16, 3, { IsMCMata: true }), log(2, 16, 4, { IsMC: true, IsBangkang: true }),
  log(2, 16, 5, { IsBangkang: true }), log(2, 16, 0.25, { IsAfkir: true }),
  { ...log(2, 16, 7), date: "2026-12-19" },
]);
assert.deepEqual(hasil["2026-12-17"].grade, [
  { grade: "AFKIR", ton: 0 }, { grade: "MC", ton: 0.47 }, { grade: "STD", ton: 34.89 }, { grade: "SAMSAM", ton: 5 },
]);
assert.deepEqual(hasil["2026-12-18"].grade, [
  { grade: "AFKIR", ton: 1.75 }, { grade: "MC", ton: 7 }, { grade: "STD", ton: 17 },
]);
assert.deepEqual(hasil["2026-12-18"].jenis, [{ jenis: "JABON", ton: 25.75 }]);
assert.deepEqual(hasil["2026-12-19"].grade.map((x) => x.ton), [0, 0, 7]);
console.log("PASS grade kayu bulat: afkir, MC, STD, dan grade lain");
