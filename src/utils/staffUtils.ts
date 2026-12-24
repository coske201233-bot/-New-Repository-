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

/**
 * 休日ローテーション開始日・終了日を YYYY-MM-DD 形式に正規化します（未設定・不正値は null）
 */
export const normalizeRotationStartDate = (raw?: any): string | null => {
  if (!raw) return null;
  const norm = normalizeDateStr(raw);
  if (!norm || !/^\d{4}-\d{2}-\d{2}$/.test(norm)) return null;
  return norm;
};

export const normalizeRotationEndDate = (raw?: any): string | null => {
  return normalizeRotationStartDate(raw);
};

/**
 * スタッフの休日ローテーション開始日（配置転換予定日: YYYY-MM-DD）を取得します（未設定の場合は null）
 * DB未作成カラム時の localStorage フォールバックにも対応します。
 */
export const getStaffRotationStartDate = (staff: any): string | null => {
  if (!staff) return null;
  const direct = normalizeRotationStartDate(staff.rotation_start_date ?? staff.rotationStartDate);
  if (direct) return direct;
  // 明示的に null がセットされている場合（かつDBカラムが存在する場合）は localStorage を読まない
  if (staff.rotation_start_date === null && staff.rotationStartDate === null) return null;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const candidates = [
        staff.id ? localStorage.getItem(`rotation_start_date_${staff.id}`) : null,
        staff.email ? localStorage.getItem(`rotation_start_date_${staff.email}`) : null,
        staff.name ? localStorage.getItem(`rotation_start_date_${staff.name}`) : null,
      ];
      for (const c of candidates) {
        const norm = normalizeRotationStartDate(c);
        if (norm) return norm;
      }
    } catch {}
  }
  return null;
};

/**
 * スタッフの休日ローテーション終了日（YYYY-MM-DD）を取得します（未設定の場合は null）
 * DB未作成カラム時の localStorage フォールバックにも対応します。
 */
export const getStaffRotationEndDate = (staff: any): string | null => {
  if (!staff) return null;
  const direct = normalizeRotationEndDate(staff.rotation_end_date ?? staff.rotationEndDate);
  if (direct) return direct;
  // 明示的に null がセットされている場合（かつDBカラムが存在する場合）は localStorage を読まない
  if (staff.rotation_end_date === null && staff.rotationEndDate === null) return null;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const candidates = [
        staff.id ? localStorage.getItem(`rotation_end_date_${staff.id}`) : null,
        staff.email ? localStorage.getItem(`rotation_end_date_${staff.email}`) : null,
        staff.name ? localStorage.getItem(`rotation_end_date_${staff.name}`) : null,
      ];
      for (const c of candidates) {
        const norm = normalizeRotationEndDate(c);
        if (norm) return norm;
      }
    } catch {}
  }
  return null;
};

/**
 * スタッフの異動先所属メモ（next_placement）を取得します（未設定の場合は null）
 */
export const getStaffNextPlacement = (staff: any): string | null => {
  if (!staff) return null;
  const raw = staff.next_placement ?? staff.nextPlacement;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (staff.next_placement === null && staff.nextPlacement === null) return null;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const candidates = [
        staff.id ? localStorage.getItem(`next_placement_${staff.id}`) : null,
        staff.email ? localStorage.getItem(`next_placement_${staff.email}`) : null,
        staff.name ? localStorage.getItem(`next_placement_${staff.name}`) : null,
      ];
      for (const c of candidates) {
        if (typeof c === 'string' && c.trim()) return c.trim();
      }
    } catch {}
  }
  return null;
};

/**
 * 休日ローテーション開始日を YYYY/MM/DD 表記にフォーマットします
 */
export const formatRotationStartDateSlash = (dateStr?: string | null): string => {
  const norm = normalizeRotationStartDate(dateStr);
  if (!norm) return '';
  return norm.replace(/-/g, '/');
};

/**
 * 休日ローテーション終了日を YYYY/MM/DD 表記にフォーマットします（staffオブジェクトまたは日付文字列の双方に対応）
 */
export const formatRotationEndDateSlash = (staffOrDate?: any): string => {
  if (!staffOrDate) return '';
  const norm =
    typeof staffOrDate === 'string' || staffOrDate instanceof Date
      ? normalizeRotationEndDate(staffOrDate)
      : getStaffRotationEndDate(staffOrDate);
  if (!norm) return '';
  return norm.replace(/-/g, '/');
};

/**
 * 無効・土日祝休み設定・事務・助手など、配置転換予定日に関わらずローテーション対象外となる条件かを判定します
 */
const isStaffPermanentlyExcludedFromRotation = (s: any): boolean => {
  if (!s) return true;
  const status = String(s.status || '').trim();
  if (status === '無効') return true;

  const noHoliday =
    s.no_holiday === true ||
    s.no_holiday === 'true' ||
    s.noHoliday === true ||
    s.holidaySetting === true;
  if (noHoliday) return true;

  const placement = String(s.placement || '').trim();
  const profession = String(s.profession || s.jobType || s.job_type || '').trim();
  const role = String(s.role || s.position || '').trim();

  if (placement.includes('事務') || placement.includes('助手')) return true;
  if (profession.includes('助手') || profession.includes('事務')) return true;
  if (role.includes('助手')) return true;

  return false;
};

/**
 * 現在の所属（placement）等のみに基づく従来のローテーション対象判定（rotation_start_date を考慮しない）
 */
export const isStaffBaseRotationTarget = (s: any): boolean => {
  if (isStaffPermanentlyExcludedFromRotation(s)) return false;
  const placement = String(s.placement || '').trim();
  if (placement.includes('訪問リハ')) return false;
  return true;
};

/**
 * スタッフが休日出勤ローテーション枠（rotation_order の連番管理）の対象かどうかを判定します。
 * - 従来の対象スタッフは true
 * - rotation_end_date が設定されており、基準日（デフォルト: 今日）時点で既に終了日を過ぎている場合は false
 * - 未来または当日までの rotation_end_date 設定中は、終了日まで連番枠を保持するため true
 * - 訪問リハ所属でも rotation_start_date（配置転換予定日）が設定されている場合は、
 *   事前に rotation_order の枠を保持できるよう true を返します。
 * - 無効・土日祝休み・事務・助手は常に false。
 */
export const isStaffRotationTarget = (s: any, refDateStr?: string | Date | null): boolean => {
  if (isStaffPermanentlyExcludedFromRotation(s)) return false;

  const rotationEndDate = getStaffRotationEndDate(s);
  if (rotationEndDate) {
    const refNorm = refDateStr ? normalizeDateStr(refDateStr) : getDateStr(new Date());
    if (refNorm && /^\d{4}-\d{2}-\d{2}$/.test(refNorm) && refNorm > rotationEndDate) {
      return false;
    }
  }

  const placement = String(s.placement || '').trim();
  if (placement.includes('訪問リハ')) {
    const rotationStartDate = getStaffRotationStartDate(s);
    if (!rotationStartDate) return false;
    if (rotationEndDate && rotationStartDate > rotationEndDate) return false;
    return true;
  }
  return true;
};

/**
 * 指定日（targetDateStr: YYYY-MM-DD）時点でスタッフが休日ローテーション対象かどうかを判定します。
 * - rotation_end_date が設定されており targetDateStr > rotation_end_date の場合は false（終了後は対象外）
 * - rotation_start_date と rotation_end_date の両方が設定されている場合は start <= target <= end を対象とする
 * - rotation_start_date のみ設定されている場合：
 *   - targetDateStr < rotation_start_date: 現在の所属通り（訪問リハなら対象外）
 *   - targetDateStr >= rotation_start_date: 所属が訪問リハであってもローテーション対象（true）
 * - いずれも未設定の場合：従来通り現在の所属に基づく判定を維持
 */
export const isStaffRotationTargetOnDate = (
  staff: any,
  targetDateStr?: string | Date | null
): boolean => {
  if (isStaffPermanentlyExcludedFromRotation(staff)) return false;

  const rotationStartDate = getStaffRotationStartDate(staff);
  const rotationEndDate = getStaffRotationEndDate(staff);
  if (!rotationStartDate && !rotationEndDate) {
    return isStaffBaseRotationTarget(staff);
  }

  const targetNorm = targetDateStr ? normalizeDateStr(targetDateStr) : getDateStr(new Date());
  if (!targetNorm || !/^\d{4}-\d{2}-\d{2}$/.test(targetNorm)) {
    return isStaffBaseRotationTarget(staff);
  }

  if (rotationEndDate && targetNorm > rotationEndDate) {
    return false;
  }

  if (rotationStartDate && rotationEndDate) {
    return targetNorm >= rotationStartDate && targetNorm <= rotationEndDate;
  }

  if (rotationStartDate) {
    if (targetNorm >= rotationStartDate) {
      return true;
    }
    return isStaffBaseRotationTarget(staff);
  }

  // rotationEndDate のみ設定されており targetNorm <= rotationEndDate
  return isStaffBaseRotationTarget(staff);
};

/**
 * 対象月（year, month: 1〜12）において、休日ローテーション対象となる日が1日でもあるか判定します。
 * - 月初（YYYY-MM-01）時点で既に rotation_end_date を過ぎている（monthStartStr > rotation_end_date）場合は当月全体を対象外（false）とします。
 * - 月途中で終了する場合（例: 3月15日終了）は当月対象（true）とし、Pass 1の日別判定で16日以降を除外します。
 * - 開始日と終了日の両方が設定されている場合は、当月と [start, end] に重なりがあれば true を返します。
 */
export const isStaffRotationTargetForMonth = (
  staff: any,
  year: number,
  month: number
): boolean => {
  if (isStaffPermanentlyExcludedFromRotation(staff)) return false;

  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
  const monthStartStr = `${monthPrefix}-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const monthEndStr = `${monthPrefix}-${String(lastDay).padStart(2, '0')}`;

  const rotationStartDate = getStaffRotationStartDate(staff);
  const rotationEndDate = getStaffRotationEndDate(staff);

  if (rotationEndDate && monthStartStr > rotationEndDate) {
    return false;
  }

  if (rotationStartDate && rotationEndDate) {
    if (rotationStartDate > rotationEndDate) return false;
    return rotationStartDate <= monthEndStr && monthStartStr <= rotationEndDate;
  }

  if (rotationEndDate) {
    return isStaffBaseRotationTarget(staff);
  }

  return isStaffRotationTargetOnDate(staff, monthEndStr);
};

/**
 * 対象月（year, month: 1〜12）の途中（2日〜末日）から配置転換でローテーション対象になるかを判定します。
 */
export const isMidMonthRotationStart = (
  staff: any,
  year: number,
  month: number
): boolean => {
  if (!staff || isStaffBaseRotationTarget(staff)) return false;
  const startDate = getStaffRotationStartDate(staff);
  if (!startDate) return false;
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
  if (!startDate.startsWith(monthPrefix)) return false;
  const day = parseInt(startDate.slice(8, 10), 10);
  return !isNaN(day) && day > 1;
};

/**
 * 対象月（year, month: 1〜12）の途中（1日〜末日の前日）で休日ローテーションが終了するかを判定します。
 * 当月時点でローテーション対象となっているスタッフのみ true を返します。
 */
export const isMidMonthRotationEnd = (
  staff: any,
  year: number,
  month: number
): boolean => {
  if (!staff) return false;
  if (!isStaffRotationTargetForMonth(staff, year, month)) return false;
  const endDate = getStaffRotationEndDate(staff);
  if (!endDate) return false;
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
  if (!endDate.startsWith(monthPrefix)) return false;
  const lastDay = new Date(year, month, 0).getDate();
  const day = parseInt(endDate.slice(8, 10), 10);
  return !isNaN(day) && day >= 1 && day < lastDay;
};

/**
 * ローテーション対象外となる理由ラベルを取得（対象枠に含まれる場合は null）
 */
export const getStaffRotationExclusionReason = (s: any): string | null => {
  if (!s) return 'データなし';
  const status = String(s.status || '').trim();
  if (status === '無効') return '無効（退職・停止）';

  const placement = String(s.placement || '').trim();
  const profession = String(s.profession || s.jobType || s.job_type || '').trim();
  const role = String(s.role || s.position || '').trim();

  const noHoliday =
    s.no_holiday === true ||
    s.no_holiday === 'true' ||
    s.noHoliday === true ||
    s.holidaySetting === true;
  if (noHoliday) return '土日祝休み設定';

  if (profession.includes('助手') || placement.includes('助手') || role.includes('助手')) return '助手（対象外）';
  if (placement.includes('事務') || profession.includes('事務')) return '事務（対象外）';

  const rotEndDate = getStaffRotationEndDate(s);
  const todayStr = getDateStr(new Date());
  if (rotEndDate && todayStr > rotEndDate) {
    return `ローテーション終了済み（〜${formatRotationEndDateSlash(rotEndDate)}）`;
  }

  if (placement.includes('訪問リハ') && !getStaffRotationStartDate(s)) return '訪問リハ（専従・対象外）';

  return null;
};
