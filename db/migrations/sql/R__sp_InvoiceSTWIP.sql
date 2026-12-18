/* Data cetak Surat Jalan Penjualan ST / WIP (web): ST + S4S, FJ, Moulding, Laminating, Cross Cut,
 * Sanding. Satu baris per baris detail label.
 *
 * sp_InvoiceSTSND (hanya ST) sengaja tidak diubah.
 *
 * Aturan:
 *  - ST  : rumus M3 dan Ton sama persis dengan sp_InvoiceSTSND.
 *  - WIP : ukuran dalam mm, M3 = Tebal x Lebar x Panjang x Pcs / 1e9 dibulatkan turun 4 desimal
 *          per baris (sama dengan info label di aplikasi). Ton = NULL.
 *
 * Pemakaian: EXEC dbo.sp_InvoiceSTWIP @NoJual = '...'; */
CREATE OR ALTER PROCEDURE dbo.sp_InvoiceSTWIP
  @NoJual varchar(20)
AS
BEGIN
  SET NOCOUNT ON;

  WITH Muatan AS (
    SELECT C.DateCreate, C.NoST AS NoLabel, C.IdJenisKayu, E.Tebal, E.Lebar, E.Panjang, E.JmlhBatang,
           F.UOM AS UOMTblLebar, G.UOM AS UOMPanjang,
           ROUND(X.Ton * 1.416, 4, 0) AS M3,
           X.Ton
    FROM PenjualanST B
    INNER JOIN ST_h C ON C.NoST = B.NoST
    INNER JOIN ST_d E ON E.NoST = C.NoST
    INNER JOIN MstUOM F ON F.IdUOM = C.IdUOMTblLebar
    INNER JOIN MstUOM G ON G.IdUOM = C.IdUOMPanjang
    CROSS APPLY (
      SELECT CASE
        WHEN C.IdUOMTblLebar = '1' AND C.IdUOMPanjang = '4'
          THEN FLOOR(E.Tebal * E.Lebar * E.Panjang * E.JmlhBatang * 215.2542 / 100000) / 10000
        WHEN C.IdUOMTblLebar = '3' AND C.IdUOMPanjang = '4'
          THEN FLOOR(E.Tebal * E.Lebar * E.Panjang * E.JmlhBatang / 7200.8 * 10000) / 10000
      END AS Ton
    ) X
    WHERE B.NoJual = @NoJual

    UNION ALL

    SELECT W.DateCreate, W.NoLabel, W.IdJenisKayu, W.Tebal, W.Lebar, W.Panjang, W.JmlhBatang,
           'mm', 'mm',
           FLOOR(CAST(W.Tebal AS decimal(12,4)) * CAST(W.Lebar AS decimal(12,4))
                 * CAST(W.Panjang AS decimal(12,4)) * W.JmlhBatang / 100000) / 10000,
           NULL
    FROM (
      SELECT h.DateCreate, h.NoS4S AS NoLabel, h.IdJenisKayu, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
      FROM PenjualanS4S p
      INNER JOIN S4S_h h ON h.NoS4S = p.NoS4S
      INNER JOIN S4S_d d ON d.NoS4S = h.NoS4S
      WHERE p.NoJual = @NoJual

      UNION ALL
      SELECT h.DateCreate, h.NoFJ, h.IdJenisKayu, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
      FROM PenjualanFJ p
      INNER JOIN FJ_h h ON h.NoFJ = p.NoFJ
      INNER JOIN FJ_d d ON d.NoFJ = h.NoFJ
      WHERE p.NoJual = @NoJual

      UNION ALL
      SELECT h.DateCreate, h.NoMoulding, h.IdJenisKayu, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
      FROM PenjualanMoulding p
      INNER JOIN Moulding_h h ON h.NoMoulding = p.NoMoulding
      INNER JOIN Moulding_d d ON d.NoMoulding = h.NoMoulding
      WHERE p.NoJual = @NoJual

      UNION ALL
      SELECT h.DateCreate, h.NoLaminating, h.IdJenisKayu, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
      FROM PenjualanLaminating p
      INNER JOIN Laminating_h h ON h.NoLaminating = p.NoLaminating
      INNER JOIN Laminating_d d ON d.NoLaminating = h.NoLaminating
      WHERE p.NoJual = @NoJual

      UNION ALL
      SELECT h.DateCreate, h.NoCCAkhir, h.IdJenisKayu, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
      FROM PenjualanCCAkhir p
      INNER JOIN CCAkhir_h h ON h.NoCCAkhir = p.NoCCAkhir
      INNER JOIN CCAkhir_d d ON d.NoCCAkhir = h.NoCCAkhir
      WHERE p.NoJual = @NoJual

      UNION ALL
      SELECT h.DateCreate, h.NoSanding, h.IdJenisKayu, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
      FROM PenjualanSanding p
      INNER JOIN Sanding_h h ON h.NoSanding = p.NoSanding
      INNER JOIN Sanding_d d ON d.NoSanding = h.NoSanding
      WHERE p.NoJual = @NoJual
    ) W
  )
  SELECT M.DateCreate, M.NoLabel, J.Jenis, M.Tebal, M.Lebar, A.NoSJ, A.NoPlat, Y.Buyer, K.Model,
         M.UOMTblLebar, M.Panjang, M.UOMPanjang, M.JmlhBatang, M.M3, M.Ton
  FROM Muatan M
  INNER JOIN Penjualan_h A ON A.NoJual = @NoJual
  LEFT JOIN MstJenisKayu J ON J.IdJenisKayu = M.IdJenisKayu
  LEFT JOIN MstBuyer Y ON Y.IdBuyer = A.IdBuyer
  LEFT JOIN MstJenisKendaraan K ON K.IdJenisKendaraan = A.IdJenisKendaraan
  ORDER BY J.Jenis, M.NoLabel;
END
