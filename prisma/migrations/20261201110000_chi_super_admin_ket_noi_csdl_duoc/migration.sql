-- Kết nối / sửa kết nối CSDL Dược chỉ SUPER_ADMIN: thu hồi quyền dqg:connect đã cấp cho ADMIN (và mọi vai trò khác).
DELETE FROM "role_permissions"
WHERE "permissionId" IN (SELECT "id" FROM "permissions" WHERE "code" = 'dqg:connect');
