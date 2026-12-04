/* Laporan Outstanding PO Sawn Timber per tanggal.
 * Menampilkan baris PO (per jenis kayu) yang masih punya sisa pada @Tanggal.
 * Pemakaian:
 *   EXEC dbo.SP_LapOutstandingPOSawnTimber @Tanggal = '2026-11-30';
 *   EXEC dbo.SP_LapOutstandingPOSawnTimber;            -- hari ini
 */
CREATE OR ALTER PROCEDURE dbo.SP_LapOutstandingPOSawnTimber
  @Tanggal date = NULL
AS
BEGIN
  SET NOCOUNT ON;

  IF @Tanggal IS NULL SET @Tanggal = CAST(GETDATE() AS date);

  ;WITH Realisasi AS (
    SELECT A.NoPO, B.IdJenisKayu,
           SUM(CASE WHEN B.DateCreate = @Tanggal THEN x.STTon ELSE 0 END) AS TonHariIni,
           SUM(x.STTon)      AS TonTotal,
           MAX(B.DateCreate) AS KirimTerakhir
    FROM dbo.PenerimaanSTPembelian_d A
    INNER JOIN dbo.ST_h B ON B.NoST = A.NoST
    INNER JOIN dbo.ST_d C ON C.NoST = A.NoST
    CROSS APPLY (SELECT CASE
          WHEN B.IdUOMTblLebar = 1 AND B.IdUOMPanjang = 4 THEN
            ROUND((C.Tebal * C.Lebar * C.Panjang * C.JmlhBatang * 215.2542 / 100000) / 10000, 4, 1)
          WHEN B.IdUOMTblLebar = 3 AND B.IdUOMPanjang = 4 THEN
            ROUND((C.Tebal * C.Lebar * C.Panjang * C.JmlhBatang / 7200.8 * 10000) / 10000, 4, 1)
        END AS STTon) x
    WHERE A.NoPO IS NOT NULL
      AND B.DateCreate <= @Tanggal
    GROUP BY A.NoPO, B.IdJenisKayu
  )
  SELECT s.NmSupplier                                     AS Supplier,
         h.NoPO,
         h.TglPO,
         h.TglKirim,
         k.Jenis                                          AS JenisKayu,
         CAST(d.Ton AS decimal(18,4))                     AS TargetTon,
         CAST(ISNULL(r.TonHariIni, 0) AS decimal(18,4))   AS TerkirimHariIni,
         CAST(ISNULL(r.TonTotal, 0) AS decimal(18,4))     AS TotalTerkirim,
         CAST(d.Ton - ISNULL(r.TonTotal, 0) AS decimal(18,4))       AS OutstandingTon,
         CAST(ISNULL(r.TonTotal, 0) / NULLIF(d.Ton, 0) * 100 AS decimal(18,1)) AS Persen,
         r.KirimTerakhir
  FROM dbo.POSupplierST_h h
  INNER JOIN dbo.POSupplierST_d d ON d.NoPO = h.NoPO
  LEFT JOIN Realisasi r           ON r.NoPO = d.NoPO AND r.IdJenisKayu = d.IdJenisKayu
  LEFT JOIN dbo.MstSupplier  s    ON s.IdSupplier  = h.IdSupplier
  LEFT JOIN dbo.MstJenisKayu k    ON k.IdJenisKayu = d.IdJenisKayu
  WHERE h.TglPO <= @Tanggal
    AND (h.IsClosed = 0 OR h.TglClose >= DATEADD(DAY, 1, @Tanggal))   -- masih terbuka pada @Tanggal
    AND d.Ton > ISNULL(r.TonTotal, 0)                                 -- masih ada sisa
  ORDER BY s.NmSupplier, h.TglPO, h.NoPO, k.Jenis;
END
