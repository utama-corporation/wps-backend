/* Laporan Outstanding PO Sawn Timber per tanggal.
 * Menampilkan baris PO (per jenis kayu) yang masih punya sisa pada @Tanggal.
 * Kiriman dibagi ke PO oleh dbo.SP_AlokasiKirimPOSawnTimber (satu sumber kebenaran).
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
  DECLARE @Kemarin date = DATEADD(DAY, -1, @Tanggal);

  CREATE TABLE #Alok    (NoPenerimaanST varchar(13), NoPO varchar(13) NULL, IdJenisKayu int, TonKirim decimal(18,4));
  CREATE TABLE #Kemarin (NoPenerimaanST varchar(13), NoPO varchar(13) NULL, IdJenisKayu int, TonKirim decimal(18,4));
  INSERT #Alok    EXEC dbo.SP_AlokasiKirimPOSawnTimber @Tanggal = @Tanggal;
  INSERT #Kemarin EXEC dbo.SP_AlokasiKirimPOSawnTimber @Tanggal = @Kemarin;

  ;WITH Total AS (
    SELECT NoPO, IdJenisKayu, SUM(TonKirim) AS TonTotal
    FROM #Alok WHERE NoPO IS NOT NULL GROUP BY NoPO, IdJenisKayu
  ),
  KemarinTotal AS (
    SELECT NoPO, IdJenisKayu, SUM(TonKirim) AS TonKemarin
    FROM #Kemarin WHERE NoPO IS NOT NULL GROUP BY NoPO, IdJenisKayu
  ),
  Terakhir AS (
    -- tanggal label terakhir pada penerimaan yang ikut mengisi PO + jenis kayu itu
    SELECT a.NoPO, a.IdJenisKayu, MAX(B.DateCreate) AS KirimTerakhir
    FROM #Alok a
    INNER JOIN dbo.PenerimaanSTPembelian_d A2 ON A2.NoPenerimaanST = a.NoPenerimaanST
    INNER JOIN dbo.ST_h B ON B.NoST = A2.NoST AND B.IdJenisKayu = a.IdJenisKayu
    WHERE a.NoPO IS NOT NULL AND B.DateCreate <= @Tanggal
    GROUP BY a.NoPO, a.IdJenisKayu
  )
  SELECT s.NmSupplier                                     AS Supplier,
         h.NoPO,
         h.TglPO,
         h.TglKirim,
         k.Jenis                                          AS JenisKayu,
         CAST(d.Ton AS decimal(18,4))                     AS TargetTon,
         CAST(ISNULL(t.TonTotal, 0) - ISNULL(kt.TonKemarin, 0) AS decimal(18,4)) AS TerkirimHariIni,
         CAST(ISNULL(t.TonTotal, 0) AS decimal(18,4))     AS TotalTerkirim,
         CAST(d.Ton - ISNULL(t.TonTotal, 0) AS decimal(18,4))       AS OutstandingTon,
         CAST(ISNULL(t.TonTotal, 0) / NULLIF(d.Ton, 0) * 100 AS decimal(18,1)) AS Persen,
         tk.KirimTerakhir
  FROM dbo.POSupplierST_h h
  INNER JOIN dbo.POSupplierST_d d ON d.NoPO = h.NoPO
  LEFT JOIN Total        t  ON t.NoPO  = d.NoPO AND t.IdJenisKayu  = d.IdJenisKayu
  LEFT JOIN KemarinTotal kt ON kt.NoPO = d.NoPO AND kt.IdJenisKayu = d.IdJenisKayu
  LEFT JOIN Terakhir     tk ON tk.NoPO = d.NoPO AND tk.IdJenisKayu = d.IdJenisKayu
  LEFT JOIN dbo.MstSupplier  s ON s.IdSupplier  = h.IdSupplier
  LEFT JOIN dbo.MstJenisKayu k ON k.IdJenisKayu = d.IdJenisKayu
  WHERE h.TglPO <= @Tanggal
    AND (h.IsClosed = 0 OR h.TglClose >= DATEADD(DAY, 1, @Tanggal))   -- masih terbuka pada @Tanggal
    AND d.Ton > ISNULL(t.TonTotal, 0)                                 -- masih ada sisa
  ORDER BY s.NmSupplier, h.TglPO, h.NoPO, k.Jenis;
END
