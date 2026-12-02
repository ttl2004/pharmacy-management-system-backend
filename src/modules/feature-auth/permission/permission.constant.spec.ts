import { AuthRole } from 'src/common/types/common.enum';
import { ErrorCode } from 'src/common/types/error-code';
import { PERMISSION_CODES } from './permission.constant';
import { DEFAULT_ROLE_GRANTS } from './role.constant';

describe('Danh mục quyền và mã lỗi', () => {
  it('có đủ 5 mã quyền của module user', () => {
    const userCodes = PERMISSION_CODES.filter((code) => code.startsWith('user:'));
    expect([...userCodes].sort()).toEqual([
      'user:create',
      'user:delete',
      'user:read',
      'user:role:update',
      'user:update',
    ]);
  });

  it('ADMIN được cấp đủ 5 quyền người dùng (đợt 1 tích hợp: được tạo người dùng và đổi vai trò)', () => {
    const granted = DEFAULT_ROLE_GRANTS[AuthRole.ADMIN] ?? [];
    for (const code of ['user:read', 'user:create', 'user:update', 'user:delete', 'user:role:update']) {
      expect(granted).toContain(code);
    }
  });

  it('chỉ ADMIN và PHARMACY_MANAGER được cấp user:create và user:role:update; SALES_STAFF, CUSTOMER thì không', () => {
    for (const role of [AuthRole.ADMIN, AuthRole.PHARMACY_MANAGER]) {
      expect(DEFAULT_ROLE_GRANTS[role] ?? []).toEqual(expect.arrayContaining(['user:create', 'user:role:update']));
    }
    for (const role of [AuthRole.SALES_STAFF, AuthRole.CUSTOMER]) {
      const granted = DEFAULT_ROLE_GRANTS[role] ?? [];
      expect(granted).not.toContain('user:create');
      expect(granted).not.toContain('user:role:update');
    }
  });

  it('PHARMACY_MANAGER quản lý được nhân viên chi nhánh mình (đủ 5 quyền người dùng); SALES_STAFF không được đọc', () => {
    const manager = DEFAULT_ROLE_GRANTS[AuthRole.PHARMACY_MANAGER] ?? [];
    for (const code of ['user:read', 'user:create', 'user:update', 'user:delete', 'user:role:update']) {
      expect(manager).toContain(code);
    }
    expect(DEFAULT_ROLE_GRANTS[AuthRole.SALES_STAFF] ?? []).not.toContain('user:read');
  });

  it('có đủ 4 mã quyền của module branch', () => {
    const branchCodes = PERMISSION_CODES.filter((code) => code.startsWith('branch:'));
    expect([...branchCodes].sort()).toEqual(['branch:create', 'branch:delete', 'branch:read', 'branch:update']);
  });

  it('ADMIN được cấp đủ 4 quyền chi nhánh', () => {
    const granted = DEFAULT_ROLE_GRANTS[AuthRole.ADMIN] ?? [];
    expect([...granted]).toEqual(
      expect.arrayContaining(['branch:read', 'branch:create', 'branch:update', 'branch:delete']),
    );
  });

  it('PHARMACY_MANAGER và SALES_STAFF chỉ được đọc chi nhánh', () => {
    for (const role of [AuthRole.PHARMACY_MANAGER, AuthRole.SALES_STAFF]) {
      const granted = DEFAULT_ROLE_GRANTS[role] ?? [];
      expect(granted).toContain('branch:read');
      expect(granted).not.toContain('branch:create');
      expect(granted).not.toContain('branch:update');
      expect(granted).not.toContain('branch:delete');
    }
  });

  it('CUSTOMER không có quyền chi nhánh nào', () => {
    const granted = DEFAULT_ROLE_GRANTS[AuthRole.CUSTOMER] ?? [];
    expect(granted.filter((code) => code.startsWith('branch:'))).toEqual([]);
  });

  it('có đủ 16 mã quyền của bốn module danh mục và sản phẩm', () => {
    const catalogCodes = PERMISSION_CODES.filter((code) => /^(category|manufacturer|unit|product):/.test(code));
    expect([...catalogCodes].sort()).toEqual([
      'category:create',
      'category:delete',
      'category:read',
      'category:update',
      'manufacturer:create',
      'manufacturer:delete',
      'manufacturer:read',
      'manufacturer:update',
      'product:create',
      'product:delete',
      'product:read',
      'product:update',
      'unit:create',
      'unit:delete',
      'unit:read',
      'unit:update',
    ]);
  });

  it('ADMIN được cấp đủ CRUD trên cả bốn nhóm danh mục và sản phẩm', () => {
    const granted = DEFAULT_ROLE_GRANTS[AuthRole.ADMIN] ?? [];
    for (const module of ['category', 'manufacturer', 'unit', 'product']) {
      for (const action of ['read', 'create', 'update', 'delete']) {
        expect(granted).toContain(`${module}:${action}`);
      }
    }
  });

  it('PHARMACY_MANAGER và SALES_STAFF chỉ được đọc danh mục và sản phẩm', () => {
    for (const role of [AuthRole.PHARMACY_MANAGER, AuthRole.SALES_STAFF]) {
      const granted = DEFAULT_ROLE_GRANTS[role] ?? [];
      for (const module of ['category', 'manufacturer', 'unit', 'product']) {
        expect(granted).toContain(`${module}:read`);
        expect(granted).not.toContain(`${module}:create`);
        expect(granted).not.toContain(`${module}:update`);
        expect(granted).not.toContain(`${module}:delete`);
      }
    }
  });

  it('CUSTOMER không có quyền danh mục nào', () => {
    const granted = DEFAULT_ROLE_GRANTS[AuthRole.CUSTOMER] ?? [];
    expect(granted.filter((code) => /^(category|manufacturer|unit|product):/.test(code))).toEqual([]);
  });

  it('danh mục thuốc CSDL Dược (2026-10-29): ADMIN đọc + đồng bộ; PM, SS chỉ đọc; CUSTOMER không có', () => {
    const grants = (role: AuthRole) => [...(DEFAULT_ROLE_GRANTS[role] ?? [])] as string[];
    expect(grants(AuthRole.ADMIN)).toEqual(expect.arrayContaining(['drug:read', 'drug:conflict:read', 'drug:conflict:resolve']));
    expect(grants(AuthRole.ADMIN)).not.toContain('drug:sync');
    for (const role of [AuthRole.PHARMACY_MANAGER, AuthRole.SALES_STAFF]) {
      expect(grants(role)).toContain('drug:read');
      expect(grants(role)).not.toContain('drug:sync');
    }
    expect(grants(AuthRole.CUSTOMER).filter((code) => code.startsWith('drug:'))).toEqual([]);
  });

  it('liên thông (2026-12-02): chỉ ADMIN gửi / kiểm tra phiếu (dqg:send); PM vẫn xem + ghép mã nhưng không gửi', () => {
    const grants = (role: AuthRole) => [...(DEFAULT_ROLE_GRANTS[role] ?? [])] as string[];
    expect(grants(AuthRole.ADMIN)).toEqual(expect.arrayContaining(['dqg:read', 'dqg:write', 'dqg:send']));
    expect(grants(AuthRole.PHARMACY_MANAGER)).toEqual(expect.arrayContaining(['dqg:read', 'dqg:write']));
    for (const role of [AuthRole.PHARMACY_MANAGER, AuthRole.SALES_STAFF, AuthRole.CUSTOMER]) {
      expect(grants(role)).not.toContain('dqg:send');
    }
  });

  describe('ma trận quyền kho (duyệt 2026-10-14) — nhà cung cấp và phiếu nhập', () => {
    const grants = (role: AuthRole) => [...(DEFAULT_ROLE_GRANTS[role] ?? [])] as string[];

    it('ADMIN có đủ CRUD nhà cung cấp và mọi quyền phiếu nhập', () => {
      expect(grants(AuthRole.ADMIN)).toEqual(
        expect.arrayContaining([
          'supplier:read',
          'supplier:create',
          'supplier:update',
          'supplier:delete',
          'goods-receipt:read',
          'goods-receipt:create',
          'goods-receipt:confirm',
          'goods-receipt:cancel',
        ]),
      );
    });

    it('PHARMACY_MANAGER chỉ đọc nhà cung cấp, làm được trọn vòng phiếu nhập (phạm vi chi nhánh do service ép)', () => {
      const granted = grants(AuthRole.PHARMACY_MANAGER);
      expect(granted).toContain('supplier:read');
      expect(granted.filter((code) => /^supplier:(create|update|delete)$/.test(code))).toEqual([]);
      expect(granted).toEqual(
        expect.arrayContaining([
          'goods-receipt:read',
          'goods-receipt:create',
          'goods-receipt:confirm',
          'goods-receipt:cancel',
        ]),
      );
    });

    it('SALES_STAFF chỉ đọc (K9: không lập, không xác nhận phiếu nhập)', () => {
      const kho = grants(AuthRole.SALES_STAFF).filter((code) => /^(supplier|goods-receipt):/.test(code));
      expect(kho.sort()).toEqual(['goods-receipt:read', 'supplier:read']);
    });

    it('CUSTOMER không đụng dữ liệu kho', () => {
      expect(
        grants(AuthRole.CUSTOMER).filter((code) =>
          /^(supplier|goods-receipt|stock|branch-product|audit-log):/.test(code),
        ),
      ).toEqual([]);
    });

    it('tồn kho + ngưỡng + nhật ký: PM đọc/đặt ngưỡng/xem nhật ký; SALES_STAFF chỉ đọc tồn và ngưỡng', () => {
      expect(grants(AuthRole.PHARMACY_MANAGER)).toEqual(
        expect.arrayContaining(['stock:read', 'branch-product:read', 'branch-product:update', 'audit-log:read']),
      );
      const staff = grants(AuthRole.SALES_STAFF).filter((code) => /^(stock|branch-product|audit-log):/.test(code));
      expect(staff.sort()).toEqual(['branch-product:read', 'stock:read']);
    });

    it('điều chuyển: PM có đủ 5 quyền (gửi/nhận do service ép theo chi nhánh); SALES_STAFF chỉ đọc', () => {
      const all = ['transfer:read', 'transfer:create', 'transfer:ship', 'transfer:receive', 'transfer:cancel'];
      expect(grants(AuthRole.ADMIN)).toEqual(expect.arrayContaining(all));
      expect(grants(AuthRole.PHARMACY_MANAGER)).toEqual(expect.arrayContaining(all));
      expect(grants(AuthRole.SALES_STAFF).filter((code) => code.startsWith('transfer:'))).toEqual(['transfer:read']);
      expect(grants(AuthRole.CUSTOMER).filter((code) => code.startsWith('transfer:'))).toEqual([]);
    });

    it('điều chỉnh + khoá lô: PM đủ quyền; SALES_STAFF chỉ đọc phiếu điều chỉnh, không khoá lô', () => {
      const all = [
        'stock-adjustment:read',
        'stock-adjustment:create',
        'stock-adjustment:confirm',
        'stock-adjustment:cancel',
        'stock-batch:block',
      ];
      expect(grants(AuthRole.ADMIN)).toEqual(expect.arrayContaining(all));
      expect(grants(AuthRole.PHARMACY_MANAGER)).toEqual(expect.arrayContaining(all));
      expect(grants(AuthRole.SALES_STAFF).filter((code) => /^stock-(adjustment|batch):/.test(code))).toEqual([
        'stock-adjustment:read',
      ]);
    });

    it('mọi mã quyền kho đều có ít nhất một vai trò được cấp — không có quyền chết', () => {
      const granted = new Set(Object.values(DEFAULT_ROLE_GRANTS).flat());
      const inventoryCodes = PERMISSION_CODES.filter((code) =>
        /^(supplier|goods-receipt|stock|stock-batch|stock-adjustment|branch-product|transfer|audit-log):/.test(code),
      );
      expect(inventoryCodes.filter((code) => !granted.has(code))).toEqual([]);
    });
  });

  it('danh mục quyền không có mã trùng nhau', () => {
    expect(new Set(PERMISSION_CODES).size).toBe(PERMISSION_CODES.length);
  });

  it('mọi mã trong DEFAULT_ROLE_GRANTS đều tồn tại trong danh mục quyền', () => {
    const valid = new Set<string>(PERMISSION_CODES);
    for (const codes of Object.values(DEFAULT_ROLE_GRANTS)) {
      for (const code of codes ?? []) expect(valid.has(code)).toBe(true);
    }
  });

  it('nhóm mã lỗi 16xx có đủ 6 mã', () => {
    expect(ErrorCode.RECORD_NOT_FOUND).toBe(1600);
    expect(ErrorCode.DUPLICATE_CODE).toBe(1601);
    expect(ErrorCode.INVALID_REFERENCE).toBe(1602);
    expect(ErrorCode.ROLE_NOT_ASSIGNABLE).toBe(1603);
    expect(ErrorCode.SUPER_ADMIN_PROTECTED).toBe(1604);
    expect(ErrorCode.SELF_OPERATION_FORBIDDEN).toBe(1605);
  });

  it('security-event:read có trong danh mục, chỉ ADMIN được cấp (PM, SS, CUSTOMER → 403)', () => {
    expect(PERMISSION_CODES).toContain('security-event:read');
    expect(DEFAULT_ROLE_GRANTS[AuthRole.ADMIN] ?? []).toContain('security-event:read');
    for (const role of [AuthRole.PHARMACY_MANAGER, AuthRole.SALES_STAFF, AuthRole.CUSTOMER]) {
      expect(DEFAULT_ROLE_GRANTS[role] ?? []).not.toContain('security-event:read');
    }
  });
});

describe('Quyền quản lý loại xuất dùng nội bộ', () => {
  it('chỉ ADMIN được cấp internal-use-type:manage; PM và SS không', () => {
    expect(PERMISSION_CODES).toContain('internal-use-type:manage');
    expect(DEFAULT_ROLE_GRANTS[AuthRole.ADMIN] ?? []).toContain('internal-use-type:manage');
    for (const role of [AuthRole.PHARMACY_MANAGER, AuthRole.SALES_STAFF]) {
      expect(DEFAULT_ROLE_GRANTS[role] ?? []).not.toContain('internal-use-type:manage');
    }
  });
});
