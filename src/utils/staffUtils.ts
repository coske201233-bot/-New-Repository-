import { getDateStr, normalizeDateStr } from './dateUtils';

/**
 * 名前の表記（トリミング、全角スペースなど）を統一し、比較を容易にします。
 * @param name スタッフ名
 * @returns 正規化された名前
 */
export const normalizeName = (name: string): string => {
  if (!name || typeof name !== 'string') return '';
  let n = name.replace(/[\s\u3000\t\n\r()（）/／・.\-_]/g, '');
  // 旧字体・異体字の正規化（英字名移行後も互換性のため維持）
  n = n.replace(/條/g, '条').replace(/齊/g, '斉').replace(/齋/g, '斎');
  return n.toUpperCase(); // 比較のため大文字に統一
};

export const sortStaffByName = (staffList: any[]) => {
  return [...staffList].sort((a, b) => {
    const nameA = normalizeName(a.nameReading || a.name);
    const nameB = normalizeName(b.nameReading || b.name);
    return nameA.localeCompare(nameB, 'ja');
  });
};

/**
 * 名前から認証用のダミーメールアドレスを生成します。
 * @param name スタッフ名
 * @returns 形式: [正規化された名前]@app.local
 */
export const getDummyEmail = (name: string): string => {
  if (!name) return '';
  const clean = normalizeName(name).toLowerCase();
  return `${clean}@app.local`;
};

/**
 * 入職日を YYYY-MM-DD 形式に正規化します（未設定・不正値は null）
 */
export const normalizeHireDate = (raw?: any): string | null => {
  if (!raw) return null;
  const norm = normalizeDateStr(raw);
  if (!norm || !/^\d{4}-\d{2}-\d{2}$/.test(norm)) return null;
  return norm;
};

/**
 * スタッフの入職日（YYYY-MM-DD）を取得します（未設定の場合は null）
 */
export const getStaffHireDate = (staff: any): string | null => {
  if (!staff) return null;
  const direct = normalizeHireDate(staff.hire_date ?? staff.hireDate);
  if (direct) return direct;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const candidates = [
        staff.id ? localStorage.getItem(`hire_date_${staff.id}`) : null,
        staff.email ? localStorage.getItem(`hire_date_${staff.email}`) : null,
        staff.name ? localStorage.getItem(`hire_date_${staff.name}`) : null,
      ];
      for (const c of candidates) {
        const norm = normalizeHireDate(c);
        if (norm) return norm;
      }
    } catch {}
  }
  return null;
};

/**
 * スタッフの「入職前のカレンダー表示」オプションを取得します（デフォルト: false = 非表示）
 */
export const getStaffShowBeforeHire = (staff: any): boolean => {
  if (!staff) return false;
  const raw = staff.show_before_hire ?? staff.showBeforeHire;
  if (raw !== undefined && raw !== null) {
    return raw === true || raw === 'true';
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const saved =
        (staff.id ? localStorage.getItem(`show_before_hire_${staff.id}`) : null) ??
        (staff.email ? localStorage.getItem(`show_before_hire_${staff.email}`) : null) ??
        (staff.name ? localStorage.getItem(`show_before_hire_${staff.name}`) : null);
      if (saved === 'true') return true;
    } catch {}
  }
  return false;
};

/**
 * 指定日（targetDateStr: YYYY-MM-DD）が対象スタッフの入職日より前かどうかを判定します。
 * - hireDate が設定されている場合: targetDateStr < hireDate なら true、targetDateStr >= hireDate なら false（入職日以降は自動で稼働扱い）
 * - hireDate が未設定の場合: 既存の status === '入職前' との後方互換を維持（status === '入職前' なら true、それ以外は false）
 */
export const isDateBeforeHire = (staff: any, targetDateStr?: string | Date | null): boolean => {
  if (!staff) return false;
  const hireDate = getStaffHireDate(staff);
  const status = String(staff.status || staff.ステータス || '').trim();
  if (!hireDate) {
    return status === '入職前';
  }
  const targetNorm = targetDateStr ? normalizeDateStr(targetDateStr) : getDateStr(new Date());
  if (!targetNorm || !/^\d{4}-\d{2}-\d{2}$/.test(targetNorm)) {
    return status === '入職前';
  }
  return targetNorm < hireDate;
};

/**
 * 全体カレンダー・ホーム画面・カウント等において、指定日時点で「入職前として非表示（除外）」にすべきか判定します。
 * 「入職前のカレンダー表示（show_before_hire）」がオンの場合は false（表示対象）を返します。
 */
export const isHiddenBeforeHireOnDate = (staff: any, targetDateStr?: string | Date | null): boolean => {
  if (!staff) return false;
  if (!isDateBeforeHire(staff, targetDateStr)) return false;
  return !getStaffShowBeforeHire(staff);
};

/**
 * 対象月（year, month: 1〜12）全体が入職前かどうかを判定します。
 * 月の途中で入職する月（例: 11月15日入職の11月）は false（対象月内で稼働あり）を返します。
 */
export const isMonthEntirelyBeforeHire = (staff: any, year: number, month: number): boolean => {
  if (!staff) return false;
  const hireDate = getStaffHireDate(staff);
  const status = String(staff.status || staff.ステータス || '').trim();
  if (!hireDate) {
    return status === '入職前';
  }
  const lastDay = new Date(year, month, 0).getDate();
  const monthEndStr = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return monthEndStr < hireDate;
};

/**
 * 対象年（暦年: YYYY-01-01 〜 YYYY-12-31）全体が入職前かどうかを判定します。
 */
export const isYearEntirelyBeforeHire = (staff: any, year: number): boolean => {
  if (!staff) return false;
  const hireDate = getStaffHireDate(staff);
  const status = String(staff.status || staff.ステータス || '').trim();
  if (!hireDate) {
    return status === '入職前';
  }
  const yearEndStr = `${year}-12-31`;
  return yearEndStr < hireDate;
};

/**
 * 対象月（year, month: 1〜12）が途中入職月（2日〜末日の間に入職）かどうかを判定します。
 */
export const isMidMonthHire = (staff: any, year: number, month: number): boolean => {
  const hireDate = getStaffHireDate(staff);
  if (!hireDate) return false;
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
  if (!hireDate.startsWith(monthPrefix)) return false;
  const day = parseInt(hireDate.slice(8, 10), 10);
  return !isNaN(day) && day > 1;
};

/**
 * 入職日を YYYY/MM/DD 表記にフォーマットします
 */
export const formatHireDateSlash = (hireDate?: string | null): string => {
  const norm = normalizeHireDate(hireDate);
  if (!norm) return '';
  return norm.replace(/-/g, '/');
};

/**
 * 基準日（デフォルト: 今日）時点で入職前である場合のバッジ文字列を生成します。
 * - hireDate が未来日の場合: '🌱 入職前（YYYY/MM/DD〜）'
 * - hireDate 未設定で status === '入職前' の場合: '🌱 入職前'
 * - 既に入職済みまたは通常スタッフの場合: null
 */
export const getPreHireBadgeLabel = (staff: any, refDateStr?: string | Date | null): string | null => {
  if (!staff) return null;
  const ref = refDateStr ? normalizeDateStr(refDateStr) : getDateStr(new Date());
  if (!isDateBeforeHire(staff, ref)) return null;
  const hireDate = getStaffHireDate(staff);
  if (hireDate) {
    return `🌱 入職前（${formatHireDateSlash(hireDate)}〜）`;
  }
  return '🌱 入職前';
};
