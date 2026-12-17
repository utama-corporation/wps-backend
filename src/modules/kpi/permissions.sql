-- Izin menu KPI & Rasio. Admin, PowerUser, dan Kadiv PBB sudah bisa membuka
-- lewat dashboard_sawmill:read; grup lain diatur lewat UI Role.
-- Aman dijalankan ulang.
INSERT INTO dbo.MstPermissionList (NoPermission, Permission)
SELECT 'kpi:read', 'Read KPI & Rasio'
WHERE NOT EXISTS (SELECT 1 FROM dbo.MstPermissionList WHERE NoPermission = 'kpi:read');

INSERT INTO dbo.MstUserGroupPermission (IdUGroup, NoPermission, Allow)
SELECT G.IdUGroup, 'kpi:read', 1
FROM dbo.MstUserGroup G
WHERE G.UGroupName = 'Supervisor'
  AND NOT EXISTS (
    SELECT 1 FROM dbo.MstUserGroupPermission P
    WHERE P.IdUGroup = G.IdUGroup AND P.NoPermission = 'kpi:read'
  );
