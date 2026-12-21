/**
 * 年休計算ユーティリティ
 * 集計対象期間:
 * - 正職員（通常職員）: 1月1日〜12月31日（暦年 / 1日 = 7.75時間）
 * - 会計年度職員: 4月1日〜翌年3月31日（年度 / 1日 = 7.50時間）
 */

import { getDayType, normalizeDateStr } from './dateUtils';
import { getStaffHireDate, isDateBeforeHire, isMonthEntirelyBeforeHire } from './staffUtils';

export const HOURS_PER_DAY = 7.75;
export const FISCAL_YEAR_HOURS_PER_DAY = 7.5;
export const ANNUAL_LEAVE_GRANT_DAYS = 20;
export const MAX_ANNUAL_LEAVE_DAYS = 40;
/** アプリ導入時の年休基準年（正職員: 2026年1/1〜、会計年度: 2026年4/1〜） */
export const DEFAULT_LEAVE_BASE_YEAR = 2026;
/** 無限再帰・過剰遡りを防ぐ最大繰越世代数 */
const MAX_ROLLOVER_GENERATIONS = 5;

// デバッグ用監査ログフラグ（通常時は false にしてメインスレッドのブロッキングを解消）
const DEBUG_LEAVE_AUDIT = false;

interface CalendarDataIndex {
  rejectedIds: Set<string>;
  // isInvalidLeaveRecord のみで除外した年別バケット（年休残数・5日必修・取得率計算用）
  byYearRawValid: Map<number, { rec: any; dateKey: string }[]>;
  // isInvalidLeaveRecord および rejectedIds クロスチェックで除外した日付別バケット（勤務を要しない時間用）
  byDateStrictValid: Map<string, any[]>;
}

const calendarDataIndexCache = new WeakMap<any[], CalendarDataIndex>();

const getCalendarDataIndex = (allCalendarData: any[]): CalendarDataIndex => {
  const cached = calendarDataIndexCache.get(allCalendarData);
  if (cached) return cached;

  const rejectedIds = new Set<string>();
  const rawValidList: { rec: any; dateKey: string; year: number }[] = [];

  for (let i = 0; i < allCalendarData.length; i++) {
    const r = allCalendarData[i];
    if (!r) continue;
    if (isInvalidLeaveRecord(r)) {
      const idStr = String(r.id || '');
      if (idStr) rejectedIds.add(idStr);
      continue;
    }
    if (!r.date) continue;
    const dateKey = normalizeDateStr(r.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;
    const year = parseInt(dateKey.slice(0, 4), 10);
    rawValidList.push({ rec: r, dateKey, year });
  }

  const byYearRawValid = new Map<number, { rec: any; dateKey: string }[]>();
  const byDateStrictValid = new Map<string, any[]>();

  for (let i = 0; i < rawValidList.length; i++) {
    const entry = rawValidList[i];
    let yArr = byYearRawValid.get(entry.year);
    if (!yArr) {
      yArr = [];
      byYearRawValid.set(entry.year, yArr);
    }
    yArr.push({ rec: entry.rec, dateKey: entry.dateKey });

    const r = entry.rec;
    const rId = String(r.id || '');
    const reqId = String(r.requestId || r.request_id || '');
    if ((rId && rejectedIds.has(rId)) || (reqId && rejectedIds.has(reqId))) {
      continue;
    }

    let dArr = byDateStrictValid.get(entry.dateKey);
    if (!dArr) {
      dArr = [];
      byDateStrictValid.set(entry.dateKey, dArr);
    }
    dArr.push(r);
  }

  const index: CalendarDataIndex = {
    rejectedIds,
    byYearRawValid,
    byDateStrictValid,
  };
  calendarDataIndexCache.set(allCalendarData, index);
  return index;
};

export const normalizeName = (name: string): string => {
  if (!name || typeof name !== 'string') return '';
  let n = name.replace(/[\s\u3000\t\n\r()（）/／・.\-_]/g, '');
  n = n.replace(/條/g, '条').replace(/齊/g, '斉').replace(/齋/g, '斎');
  return n.toUpperCase();
};

// イニシャルと実名のエイリアスマッピング表（過去の氏名表記揺れ・UUID未設定レコードの完全救済用）
const STAFF_ALIASES: Record<string, string[]> = {
  'SA': ['SA', '佐久間'],
  'YS': ['YS', '吉田'],
  'SC': ['SC', '坂下'],
  'MI': ['MI', '三井', '三井諒'],
  'AE': ['AE', '阿部'],
  'FU': ['FU', '藤森', '藤森渓', '藤森 渓'],
  'SS': ['SS', '佐藤公貴', '佐藤 公貴', '佐藤公'],
  'SK': ['SK', '佐藤'],
  'NA': ['NA', '中野'],
  'KO': ['KO'],
  'MA': ['MA'],
  '小笠原': ['小笠原'],
  '森田': ['森田'],
  '大沼': ['大沼'],
  '辻': ['辻'],
  '久保田': ['久保田'],
  '鈴木': ['鈴木'],
  '山川': ['山川'],
  '南條': ['南條', '南条'],
};

/**
 * 役職/職種に基づき1日あたりの勤務時間（年休換算率）を取得します
 */
export const getLeaveHoursPerDay = (position?: string): number => {
  if (!position) return HOURS_PER_DAY;
  return position.includes('会計年度') ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY;
};

/**
 * シフトが出勤系（稼働・勤務扱い）であるかを判定します
 * 「出勤」「日勤」「特別出勤」「カスタム（自由入力）」等は出勤扱いとなり、
 * 休暇計算（勤務を要しない時間、有給等）には一切加算されません。
 */
export const isWorkShiftType = (r: any): boolean => {
  if (!r) return false;
  const t = typeof r === 'string' ? r.trim() : String(r.type || r.shiftType || '').trim();
  if (t === '出張') return false; // 出張は勤務を要しない時間への加算対象（出勤系ではない）
  if (['出勤', '日勤', '特別出勤', 'カスタム'].includes(t)) return true;
  if (typeof r === 'object') {
    if (r.details?.isCustomWork || r.isCustomWork) return true;
    if ((r.customType || r.details?.customType) && t === 'カスタム') return true;
  }
  return false;
};


/**
 * 総時間を「〇日〇.〇〇時間」の文字列にフォーマットします
 */
export const formatRemainingLeave = (totalHours: number, positionOrRate?: string | number): string => {
  if (isNaN(totalHours)) return '0日0.00時間';
  
  const rate = typeof positionOrRate === 'number' 
    ? positionOrRate 
    : getLeaveHoursPerDay(positionOrRate);
  
  const isNegative = totalHours < 0;
  const absHours = Math.abs(totalHours);
  
  const days = Math.floor(absHours / rate);
  const rawRemainingHours = absHours - (days * rate);
  const hours = Math.round(rawRemainingHours * 100) / 100;
  
  const formattedStr = `${days}日${hours.toFixed(2)}時間`;
  return isNegative ? `-${formattedStr}` : formattedStr;
};

/**
 * 却下・削除・キャンセル済みの無効なレコードかを判定します
 */
const isInvalidLeaveRecord = (r: any): boolean => {
  if (!r) return true;
  const st = String(r.status || '').trim().toLowerCase();
  const detailSt = String(r.details?.status || '').trim().toLowerCase();
  const invalidList = [
    'deleted', '削除',
    'rejected', '却下',
    'canceled', 'cancelled', 'キャンセル', '取り消し', '申請取消'
  ];
  return invalidList.includes(st) || invalidList.includes(detailSt);
};

/**
 * 年休計算における「会計年度職員」判定（4月〜翌3月・7.5h/日換算）
 */
export const isFiscalYearLeaveStaff = (staffOrId?: any, position?: string): boolean => {
  const pos =
    typeof staffOrId === 'object' && staffOrId
      ? `${staffOrId?.position || ''} ${staffOrId?.role || ''} ${staffOrId?.status || ''} ${position || ''}`
      : String(position || '');
  if (pos.includes('会計年度')) return true;
  if (typeof staffOrId === 'object' && staffOrId) {
    if (staffOrId.isAccountingYear === true || staffOrId.is_accounting_year === true) return true;
  }
  return false;
};

export interface LeavePeriodRange {
  isFiscalYear: boolean;
  startYear: number;
  endYear: number;
  startDateStr: string; // YYYY-MM-DD
  endDateStr: string;   // YYYY-MM-DD
  label: string;        // 例: '2026年1月1日〜12月31日' / '2026年4月1日〜2027年3月31日'
}

/**
 * 雇用形態（正職員 / 会計年度職員）と基準日または対象年から、
 * 年休集計期間（開始日〜終了日）を厳密に算出します。
 * - 正職員: YYYY-01-01 〜 YYYY-12-31
 * - 会計年度職員:
 *   - Date 渡し: 4月〜12月なら YYYY-04-01 〜 (YYYY+1)-03-31、1月〜3月なら (YYYY-1)-04-01 〜 YYYY-03-31
 *   - 数値 targetYear 渡し: targetYear-04-01 〜 (targetYear+1)-03-31
 */
export const getLeavePeriodRange = (
  isFiscalYear: boolean = false,
  referenceDateOrYear: Date | number = new Date()
): LeavePeriodRange => {
  if (!isFiscalYear) {
    const targetYear =
      typeof referenceDateOrYear === 'number' && !isNaN(referenceDateOrYear)
        ? referenceDateOrYear
        : referenceDateOrYear instanceof Date && !isNaN(referenceDateOrYear.getTime())
        ? referenceDateOrYear.getFullYear()
        : new Date().getFullYear();

    return {
      isFiscalYear: false,
      startYear: targetYear,
      endYear: targetYear,
      startDateStr: `${targetYear}-01-01`,
      endDateStr: `${targetYear}-12-31`,
      label: `${targetYear}年1月1日〜12月31日`,
    };
  }

  let fiscalStartYear: number;
  if (typeof referenceDateOrYear === 'number' && !isNaN(referenceDateOrYear)) {
    fiscalStartYear = referenceDateOrYear;
  } else {
    const refDate =
      referenceDateOrYear instanceof Date && !isNaN(referenceDateOrYear.getTime())
        ? referenceDateOrYear
        : new Date();
    const y = refDate.getFullYear();
    const m = refDate.getMonth() + 1; // 1..12
    fiscalStartYear = m >= 4 ? y : y - 1;
  }

  const endYear = fiscalStartYear + 1;
  return {
    isFiscalYear: true,
    startYear: fiscalStartYear,
    endYear,
    startDateStr: `${fiscalStartYear}-04-01`,
    endDateStr: `${endYear}-03-31`,
    label: `${fiscalStartYear}年4月1日〜${endYear}年3月31日`,
  };
};

/**
 * 指定された日付が対象年（targetYear）の暦年（YYYY-01-01 〜 YYYY-12-31）に
 * 厳密に含まれるか判定します。
 * 翌年1月1日（YYYY+1-01-01）以降および前年12月31日以前のレコードは完全に除外されます。
 */
export const isDateInCalendarYear = (
  dateStr?: string,
  targetYear: number = new Date().getFullYear()
): boolean => {
  if (!dateStr) return false;
  const normalized = normalizeDateStr(dateStr);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return false;

  const startStr = `${targetYear}-01-01`;
  const endStr = `${targetYear}-12-31`;
  return normalized >= startStr && normalized <= endStr;
};

/**
 * 指定された日付が対象期間（正職員: 1/1〜12/31、会計年度職員: 4/1〜翌3/31）に
 * 開始日・終了日の両端を含めて厳密に収まるか判定します。
 * 開始日より前のレコードおよび終了日（12/31 または 翌3/31）より後のレコードは完全に除外されます。
 */
export const isDateInFiscalPeriod = (
  dateStr?: string,
  isFiscalYear: boolean = false,
  referenceDateOrYear: Date | number = new Date()
): boolean => {
  if (!dateStr) return false;
  const normalized = normalizeDateStr(dateStr);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return false;

  const { startDateStr, endDateStr } = getLeavePeriodRange(isFiscalYear, referenceDateOrYear);
  return normalized >= startDateStr && normalized <= endDateStr;
};

/**
 * 後方互換エイリアス（isDateInFiscalPeriod と同一の厳密な開始日・終了日チェックを実行）
 */
export const isLeaveDateInFiscalPeriod = isDateInFiscalPeriod;

/**
 * インデックスから指定の年休集計期間（正職員: 暦年 / 会計年度: 4月〜翌3月）に厳密に含まれるレコード群を抽出します
 */
const getRawValidEntriesInLeavePeriod = (
  requests: any[],
  isFiscalYear: boolean,
  referenceDateOrYear: Date | number
): { rec: any; dateKey: string }[] => {
  if (!Array.isArray(requests) || requests.length === 0) return [];
  const { startYear, endYear, startDateStr, endDateStr } = getLeavePeriodRange(isFiscalYear, referenceDateOrYear);
  const byYear = getCalendarDataIndex(requests).byYearRawValid;

  const result: { rec: any; dateKey: string }[] = [];
  const years = startYear === endYear ? [startYear] : [startYear, endYear];
  for (let yIdx = 0; yIdx < years.length; yIdx++) {
    const bucket = byYear.get(years[yIdx]);
    if (!bucket || bucket.length === 0) continue;
    for (let i = 0; i < bucket.length; i++) {
      const entry = bucket[i];
      if (entry.dateKey >= startDateStr && entry.dateKey <= endDateStr) {
        result.push(entry);
      }
    }
  }
  return result;
};

/**
 * スタッフと申請レコードの一致判定 (UUID最優先 ＋ メール/エイリアス/名前照合)
 */
export const isStaffMatchRequest = (staffOrId: any, request: any): boolean => {
  if (!staffOrId || !request) return false;

  const targetId = typeof staffOrId === 'string' ? staffOrId : (staffOrId?.id || staffOrId?.userId || staffOrId?.user_id);
  const targetName = typeof staffOrId === 'object' ? normalizeName(staffOrId?.name || '') : normalizeName(staffOrId);
  const targetEmail = typeof staffOrId === 'object' ? (staffOrId?.email || '').toLowerCase() : '';
  const emailPrefix = targetEmail ? targetEmail.split('@')[0].toUpperCase() : '';

  // 1. UUID マッチング (最優先)
  const rId = request.staffId || request.staff_id || request.userId || request.user_id;
  if (targetId && rId && String(targetId) === String(rId)) {
    return true;
  }

  // レコードID内にUUIDが含まれている場合の判定
  const reqRecordId = String(request.id || '');
  if (targetId && reqRecordId.includes(String(targetId))) {
    return true;
  }

  // 2. 申請側の名前取得
  const rStaffNameRaw = request.staffName || request.staff_name || request.name || '';
  const rStaffName = normalizeName(rStaffNameRaw);
  if (!rStaffName) return false;

  // 3. 名前完全一致
  if (targetName && rStaffName === targetName) {
    return true;
  }

  // 4. メールプレフィックス一致 (例: sa, ys, morita, kubota)
  if (emailPrefix && rStaffName === emailPrefix) {
    return true;
  }

  // 5. エイリアスマッピング照合 (SA <=> 佐久間, YS <=> 吉田, MI <=> 三井 など)
  const rawStaffName = typeof staffOrId === 'object' ? (staffOrId?.name || '') : staffOrId;
  const aliases = STAFF_ALIASES[rawStaffName] || [rawStaffName];
  if (aliases.some(a => normalizeName(a) === rStaffName)) {
    return true;
  }

  return false;
};

/**
 * 承認された申請リストから消化年休時間数を計算します (カレンダー表示と完全一致する日別優先度解決エンジン)
 * 集計対象期間:
 * - 正職員: YYYY-01-01 〜 YYYY-12-31（暦年）
 * - 会計年度職員: YYYY-04-01 〜 (YYYY+1)-03-31（年度）
 */
export const calculateUsedLeaveHours = (
  requests: any[], 
  staffOrId?: any, 
  position?: string,
  targetYearOrDate: number | Date = new Date()
): number => {
  if (!Array.isArray(requests) || !staffOrId) return 0;

  const isFiscalYear = isFiscalYearLeaveStaff(staffOrId, position);
  const hoursPerDay = isFiscalYear ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY;

  // カレンダー画面と同一の日付別最優先レコード解決 (Day Map)
  const dayMap = new Map<string, any>();

  const isManualEntry = (rec: any) => {
    if (!rec) return false;
    if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) return true;
    if (rec.is_manual === false || rec.isManual === false || rec.details?.isManual === false || rec.details?.isAuto === true) return false;
    const idStr = String(rec.id || '');
    return idStr.startsWith('m-') || idStr.startsWith('manual-') || idStr.startsWith('req-');
  };

  const getTime = (i: any) => {
    const t = i?.updatedAt || i?.updated_at || i?.createdAt || i?.created_at || 0;
    return typeof t === 'string' ? new Date(t).getTime() : (typeof t === 'number' ? t : 0);
  };

  const periodEntries = getRawValidEntriesInLeavePeriod(requests, isFiscalYear, targetYearOrDate);
  if (periodEntries.length === 0) return 0;

  for (let idx = 0; idx < periodEntries.length; idx++) {
    const { rec: r, dateKey } = periodEntries[idx];
    if (typeof staffOrId === 'object' && isDateBeforeHire(staffOrId, dateKey)) continue;
    if (!isStaffMatchRequest(staffOrId, r)) continue;

    const existing = dayMap.get(dateKey);

    let isBetter = false;
    if (!existing) {
      isBetter = true;
    } else {
      const isManNew = isManualEntry(r);
      const wasManOld = isManualEntry(existing);

      if (isManNew && !wasManOld) {
        isBetter = true;
      } else if (!isManNew && wasManOld) {
        isBetter = false;
      } else if (isManNew && wasManOld) {
        isBetter = getTime(r) > getTime(existing);
      } else {
        const isOffNew = !isWorkShiftType(r);
        const isOffOld = !isWorkShiftType(existing);
        isBetter = isOffNew && !isOffOld;
      }
    }

    if (isBetter) {
      dayMap.set(dateKey, r);
    }
  }

  let totalUsedHours = 0;

  dayMap.forEach((r) => {
    const rawType = (r.type || r.shiftType || '').trim();
    let type = rawType;
    if (type === '時間給' || type === '時間給2') type = '時間休';

    const hours = Number(r.hours ?? r.duration ?? r.details?.duration ?? r.details?.hours ?? 0);

    // 【1】全日年休
    if (['年休', '有給休暇', '有休', '年給', '有給'].includes(type)) {
      totalUsedHours += hoursPerDay;
    } 
    // 【2】時間休 (0.25h単位、指定時間数)
    else if (type === '時間休') {
      const h = hours > 0 ? hours : 1.0;
      totalUsedHours += (isNaN(h) ? 0 : h);
    } 
    // 【3】特休＋時間休 / 振替＋時間休 (時間休部分のみを年休から消化)
    else if (type === '特休＋時間休' || type === '振替＋時間休') {
      const h = Number(r.details?.hourlyHours ?? r.hourlyHours ?? (type === '振替＋時間休' && r.hours ? Math.max(0, r.hours - 4) : 0));
      totalUsedHours += (isNaN(h) ? 0 : h);
    } 
    // 【4】午前休
    else if (type === '午前休') {
      totalUsedHours += 4.0;
    } 
    // 【5】午後休
    else if (type === '午後休') {
      totalUsedHours += (isFiscalYear ? 3.5 : 3.75);
    }
  });

  return totalUsedHours;
};

/**
 * ユーザーの残り年休時間数を算出します (UUID優先)
 * 集計対象期間:
 * - 正職員: YYYY-01-01 〜 YYYY-12-31（暦年）
 * - 会計年度職員: YYYY-04-01 〜 (YYYY+1)-03-31（年度）
 */
export const calculateRemainingLeaveHours = (
  initialDays: number = 20, 
  requests: any[], 
  staffOrId?: any,
  position?: string,
  targetYearOrDate: number | Date = new Date()
): number => {
  const isFiscalYear = isFiscalYearLeaveStaff(staffOrId, position);
  const hoursPerDay = isFiscalYear ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY;
  const parsedInitial = Number(initialDays);
  const safeInitialDays =
    initialDays !== undefined && initialDays !== null && !isNaN(parsedInitial) && Number.isFinite(parsedInitial)
      ? parsedInitial
      : ANNUAL_LEAVE_GRANT_DAYS;
  const initialTotalHours = safeInitialDays * hoursPerDay;
  const usedHours = calculateUsedLeaveHours(requests, staffOrId, position, targetYearOrDate);
  return initialTotalHours - usedHours;
};

export interface MandatoryLeaveStatus {
  usedHours: number;      // 取得済み年休・時間休合計時間
  targetHours: number;    // 目標時間数 (38.75h または 37.50h)
  neededHours: number;    // 残り必要な時間数
  isCompleted: boolean;   // 5日分(目標時間)達成済みか
  displayText: string;    // 個人カード用表示テキスト
}

/**
 * 年休5日必修化のカウント＆判定メイン関数（合計時間判定・要年休〇時間表示）
 * 集計対象期間:
 * - 正職員: YYYY-01-01 〜 YYYY-12-31（暦年）
 * - 会計年度職員: YYYY-04-01 〜 (YYYY+1)-03-31（年度）
 */
export const calculateMandatoryLeaveStatus = (
  staff: { id?: string; name?: string; position?: string; role?: string; email?: string; status?: string },
  requests: any[],
  targetYearOrDate: number | Date = new Date()
): MandatoryLeaveStatus => {
  const isFiscalYear = isFiscalYearLeaveStaff(staff);
  
  // 1日あたり年休換算率: 通常 7.75h, 会計年度 7.5h
  const hoursPerDay = isFiscalYear ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY;
  
  // 目標時間数: 通常 38.75h (7.75 × 5), 会計年度 37.50h (7.5 × 5)
  const targetHours = hoursPerDay * 5.0;

  // カレンダー画面と同一の日付別最優先レコード解決 (Day Map)
  const dayMap = new Map<string, any>();

  const isManualEntry = (rec: any) => {
    if (!rec) return false;
    if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) return true;
    if (rec.is_manual === false || rec.isManual === false || rec.details?.isManual === false || rec.details?.isAuto === true) return false;
    const idStr = String(rec.id || '');
    return idStr.startsWith('m-') || idStr.startsWith('manual-') || idStr.startsWith('req-');
  };

  const getTime = (i: any) => {
    const t = i?.updatedAt || i?.updated_at || i?.createdAt || i?.created_at || 0;
    return typeof t === 'string' ? new Date(t).getTime() : (typeof t === 'number' ? t : 0);
  };

  const periodEntries = getRawValidEntriesInLeavePeriod(requests, isFiscalYear, targetYearOrDate);
  if (periodEntries.length > 0) {
    for (let idx = 0; idx < periodEntries.length; idx++) {
      const { rec: r, dateKey } = periodEntries[idx];
      if (typeof staff === 'object' && isDateBeforeHire(staff, dateKey)) continue;
      if (!isStaffMatchRequest(staff, r)) continue;

      const existing = dayMap.get(dateKey);

      let isBetter = false;
      if (!existing) {
        isBetter = true;
      } else {
        const isManNew = isManualEntry(r);
        const wasManOld = isManualEntry(existing);

        if (isManNew && !wasManOld) {
          isBetter = true;
        } else if (!isManNew && wasManOld) {
          isBetter = false;
        } else if (isManNew && wasManOld) {
          isBetter = getTime(r) > getTime(existing);
        } else {
          const isOffNew = !isWorkShiftType(r);
          const isOffOld = !isWorkShiftType(existing);
          isBetter = isOffNew && !isOffOld;
        }
      }

      if (isBetter) {
        dayMap.set(dateKey, r);
      }
    }
  }

  let usedHours = 0;

  dayMap.forEach((r) => {
    const rawType = (r.type || r.shiftType || '').trim();
    let type = rawType;
    if (type === '時間給' || type === '時間給2') type = '時間休';

    const hours = Number(r.hours ?? r.duration ?? r.details?.duration ?? r.details?.hours ?? 0);

    // 【1】年休 (1日分)
    if (['年休', '有給休暇', '年給', '有休', '有給'].includes(type)) {
      usedHours += hoursPerDay;
    }
    // 【2】時間休 (指定時間数)
    else if (type === '時間休') {
      usedHours += (hours > 0 ? hours : 1.0);
    }
    // 【3】特休＋時間休 / 振替＋時間休 (時間休部分のみ)
    else if (type === '特休＋時間休' || type === '振替＋時間休') {
      const h = Number(r.details?.hourlyHours ?? r.hourlyHours ?? (type === '振替＋時間休' && r.hours ? Math.max(0, r.hours - 4) : 0));
      usedHours += (isNaN(h) ? 0 : h);
    }
    // 【4】午前休
    else if (type === '午前休') {
      usedHours += 4.0;
    }
    // 【5】午後休
    else if (type === '午後休') {
      usedHours += (isFiscalYear ? 3.5 : 3.75);
    }
  });

  // 残り必要時間数の計算（目標時間 - 取得合計時間）
  const neededHours = Math.max(0, targetHours - usedHours);
  const isCompleted = neededHours <= 0;

  // カード表示用テキストの生成
  let displayText = '';
  if (isCompleted) {
    displayText = '年休5日取得済み';
  } else {
    // 時間数表示 (小数点以下の不要な0は整理、例: 要年休4.5時間, 要年休7.75時間)
    const formattedNeeded = neededHours % 1 === 0 ? String(neededHours) : neededHours.toFixed(2);
    displayText = `要年休${formattedNeeded}時間`;
  }

  return {
    usedHours,
    targetHours,
    neededHours,
    isCompleted,
    displayText
  };
};

export interface AnnualLeaveRateResult {
  grantedDays: number;       // 付与年休日数 (例: 20)
  usedDays: number;          // 取得日数 (例: 13.5)
  usedFullDays: number;      // 年休(全日)の取得回数 (例: 12)
  usedHourlyHours: number;   // 時間休の取得合計時間 (例: 11.625)
  usedHourlyDays: number;    // 時間休の日数換算 (例: 1.5)
  ratePercent: number;       // 取得率 % (例: 67.5)
  ratePercentStr: string;    // '67.5%' または '0.0%' または '-'
  displayText: string;       // '年休取得率 67.5% (取得 13.5日 / 付与 20日)'
  statusColor: string;       // #34d399, #38bdf8, #f59e0b, #f87171
  isMandatoryMet: boolean;   // 5日必修(5.0日以上)達成済みか
}

export interface AutoGrantedLeaveResult {
  /** 当年度の最終付与日数（上限40日適用済み） */
  totalDays: number;
  /** 当年度の年間新規付与日数（基本20日。基準年に手動で20未満設定時のみその値） */
  annualGrant: number;
  /** 前年度からの繰越日数（端数切り捨て・マイナス時は0） */
  carryOverDays: number;
  /** 上限40日により切り捨てられた超過日数 */
  cappedOutDays: number;
  /** 1日あたりの換算時間数（正職員 7.75h / 会計年度 7.50h） */
  hoursPerDay: number;
  /** 会計年度職員か */
  isFiscalYear: boolean;
  /** 対象期間ラベル（例: '2026年1月1日〜12月31日' / '2026年4月1日〜2027年3月31日'） */
  periodLabel: string;
  /** 対象期間の開始年 */
  periodStartYear: number;
  /** 自動繰越計算が適用された年か（false = 基準年・手動初期値ベース） */
  isAutoRolledOver: boolean;
  /** 基準年（ベース年） */
  baseStartYear: number;
  /** 前年度末の残時間数（自動繰越時のみ算出、基準年は null） */
  prevRemainingHours: number | null;
  /** 当年度に年別付与日数オーバーライドが適用されているか */
  isOverrideApplied: boolean;
}

export interface AutoGrantOptions {
  /** DB/localStorage の初期付与日数を手動上書きしたい場合（プレビュー等） */
  customBaseInitialDays?: number;
  /** 年別付与日数オーバーライドを手動上書きしたい場合（プレビュー等） */
  customGrantOverrides?: Record<string, number> | null;
  /** 基準となる開始年を明示指定したい場合（省略時は入職年または DEFAULT_LEAVE_BASE_YEAR） */
  baseStartYear?: number;
  /** 遡り上限世代数（デフォルト: 5） */
  maxDepth?: number;
}

/**
 * 年別付与日数オーバーライド（{ "2026": 10, "2027": 15 }）を正規化します。
 */
export const normalizeLeaveGrantOverrides = (raw: any): Record<string, number> => {
  if (!raw) return {};
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    const cleanKey = String(k).trim();
    if (!/^\d{4}$/.test(cleanKey)) continue;
    if (v === '' || v === null || v === undefined) continue;
    const num = Number(v);
    if (!isNaN(num) && Number.isFinite(num) && num >= 0) {
      result[cleanKey] = num;
    }
  }
  return result;
};

/**
 * スタッフの年別付与日数オーバーライドを取得します（DB値最優先・未定義時のみ localStorage フォールバック）。
 */
export const getStaffLeaveGrantOverrides = (staff: any): Record<string, number> => {
  if (!staff || typeof staff !== 'object') return {};
  if (staff.leave_grant_overrides !== undefined) {
    return normalizeLeaveGrantOverrides(staff.leave_grant_overrides);
  }
  if (staff.leaveGrantOverrides !== undefined) {
    return normalizeLeaveGrantOverrides(staff.leaveGrantOverrides);
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const s1 = staff.id ? localStorage.getItem(`leave_grant_overrides_${staff.id}`) : null;
      const s2 = staff.email ? localStorage.getItem(`leave_grant_overrides_${staff.email}`) : null;
      const s3 = staff.name ? localStorage.getItem(`leave_grant_overrides_${staff.name}`) : null;
      const raw = s1 || s2 || s3;
      if (raw) return normalizeLeaveGrantOverrides(raw);
    } catch {}
  }
  return {};
};

/**
 * DB / localStorage からスタッフの基準年付与日数（initial_leave_days）を取得します（未設定時は 20）。
 * DB 側（staff.initial_leave_days）に有効な数値がある場合は DB を最優先（Single Source of Truth）とし、
 * DB 未設定時のみ localStorage をフォールバック参照することで古いキャッシュ汚染によるズレを防止します。
 */
export const getStaffBaseInitialLeaveDays = (
  staff: any,
  defaultDays: number = ANNUAL_LEAVE_GRANT_DAYS
): number => {
  if (!staff || typeof staff !== 'object') return defaultDays;
  const raw = staff.initial_leave_days ?? staff.initialLeaveDays;
  if (raw !== undefined && raw !== null && raw !== '' && !isNaN(Number(raw))) {
    return Number(raw);
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const s1 = staff.id ? localStorage.getItem(`initial_leave_days_${staff.id}`) : null;
      const s2 = staff.email ? localStorage.getItem(`initial_leave_days_${staff.email}`) : null;
      const s3 = staff.name ? localStorage.getItem(`initial_leave_days_${staff.name}`) : null;
      if (s1 !== null && !isNaN(parseFloat(s1))) return parseFloat(s1);
      if (s2 !== null && !isNaN(parseFloat(s2))) return parseFloat(s2);
      if (s3 !== null && !isNaN(parseFloat(s3))) return parseFloat(s3);
    } catch {}
  }
  return defaultDays;
};

/**
 * スタッフの基準開始年を決定します（入職日がある場合は入職年度、それ以外は導入基準年 2026）
 */
const resolveStaffLeaveBaseYear = (
  staff: any,
  isFiscalYear: boolean,
  explicitBaseYear?: number
): number => {
  if (typeof explicitBaseYear === 'number' && !isNaN(explicitBaseYear)) {
    return explicitBaseYear;
  }
  const hireDateStr = getStaffHireDate(staff);
  if (hireDateStr && /^\d{4}-\d{2}-\d{2}$/.test(hireDateStr)) {
    const hYear = parseInt(hireDateStr.slice(0, 4), 10);
    const hMonth = parseInt(hireDateStr.slice(5, 7), 10);
    if (!isNaN(hYear) && !isNaN(hMonth)) {
      const hirePeriodStartYear = isFiscalYear ? (hMonth >= 4 ? hYear : hYear - 1) : hYear;
      return Math.max(DEFAULT_LEAVE_BASE_YEAR, hirePeriodStartYear);
    }
  }
  return DEFAULT_LEAVE_BASE_YEAR;
};

/**
 * 年休の自動付与（正職員・会計年度ともに年20日）・前年度繰越（端数切り捨て）・上限40日ルールを
 * 厳密に計算する純粋関数です。
 *
 * - 正職員: 毎年1月1日時点で20日付与（集計期間: 1/1〜12/31 / 7.75h）
 * - 会計年度職員: 毎年4月1日時点で20日付与（集計期間: 4/1〜翌3/31 / 7.50h）
 * - 前年度繰越: Math.max(0, Math.floor(prevRemainingHours / hoursPerDay))（端数切り捨て・マイナス時は0）
 * - 上限キャップ: Math.min(40, 20 + carryOverDays)
 * - 基準年（導入初年度または入職初年度）は DB の initial_leave_days を初期値として尊重し、
 *   翌期間以降に進むと DB を手動更新しなくても自動で繰越＋20日（上限40日）を算出します。
 * - 無限再帰を防ぐため反復ループ＋最大世代数ガードで確実に打ち切ります。
 */
export const calculateAutoGrantedLeaveDays = (
  staff: any,
  requests: any[],
  targetYearOrDate: number | Date = new Date(),
  options?: AutoGrantOptions
): AutoGrantedLeaveResult => {
  const staffPos = typeof staff === 'object' ? (staff?.position || staff?.role || '') : '';
  const isFiscalYear = isFiscalYearLeaveStaff(staff, staffPos);
  const hoursPerDay = isFiscalYear ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY;
  const periodRange = getLeavePeriodRange(isFiscalYear, targetYearOrDate);
  const targetStartYear = periodRange.startYear;

  const baseInitialDays =
    options?.customBaseInitialDays !== undefined && !isNaN(options.customBaseInitialDays)
      ? Number(options.customBaseInitialDays)
      : getStaffBaseInitialLeaveDays(staff, ANNUAL_LEAVE_GRANT_DAYS);
  const safeBaseDays = Math.max(0, baseInitialDays);

  const overrides =
    options?.customGrantOverrides !== undefined
      ? normalizeLeaveGrantOverrides(options.customGrantOverrides)
      : getStaffLeaveGrantOverrides(staff);

  const baseStartYear = resolveStaffLeaveBaseYear(staff, isFiscalYear, options?.baseStartYear);

  // 基準年（アプリ導入初年度・入職初年度）またはそれ以前：年別オーバーライドがあれば最優先、なければ DB/手動初期値を尊重
  if (targetStartYear <= baseStartYear) {
    const targetOverride = overrides[String(targetStartYear)];
    const hasOverride = targetOverride !== undefined;
    const effectiveBaseDays = hasOverride ? Math.max(0, targetOverride) : safeBaseDays;
    const cappedTotal = Math.min(MAX_ANNUAL_LEAVE_DAYS, effectiveBaseDays);
    const annualGrant = hasOverride
      ? cappedTotal
      : effectiveBaseDays >= ANNUAL_LEAVE_GRANT_DAYS
      ? ANNUAL_LEAVE_GRANT_DAYS
      : effectiveBaseDays;
    const carryOverDays =
      !hasOverride && effectiveBaseDays > ANNUAL_LEAVE_GRANT_DAYS
        ? Math.round((cappedTotal - ANNUAL_LEAVE_GRANT_DAYS) * 10) / 10
        : 0;
    const cappedOutDays = Math.max(0, Math.round((effectiveBaseDays - MAX_ANNUAL_LEAVE_DAYS) * 10) / 10);

    return {
      totalDays: cappedTotal,
      annualGrant,
      carryOverDays,
      cappedOutDays,
      hoursPerDay,
      isFiscalYear,
      periodLabel: periodRange.label,
      periodStartYear: targetStartYear,
      isAutoRolledOver: false,
      baseStartYear,
      prevRemainingHours: null,
      isOverrideApplied: hasOverride,
    };
  }

  // 翌年度以降：最大世代数ガード付き反復ループで前年度残（端数切り捨て）＋新規付与（オーバーライド or 20日・上限40日）を連鎖算出
  const maxDepth = Math.max(1, Math.min(10, options?.maxDepth ?? MAX_ROLLOVER_GENERATIONS));
  const loopStartYear = Math.max(baseStartYear, targetStartYear - maxDepth);

  const loopStartOverride = overrides[String(loopStartYear)];
  let currentGrantDays = Math.min(
    MAX_ANNUAL_LEAVE_DAYS,
    loopStartOverride !== undefined ? Math.max(0, loopStartOverride) : safeBaseDays
  );
  let lastAnnualGrant = ANNUAL_LEAVE_GRANT_DAYS;
  let lastCarryOverDays = 0;
  let lastCappedOutDays = 0;
  let lastPrevRemainingHours: number | null = null;
  let lastIsOverride = false;

  for (let y = loopStartYear; y < targetStartYear; y++) {
    const nextYear = y + 1;
    // 残年休算出関数と100%同一の経路で前年度残時間数を算出（端数切り捨ての不一致を構造的に排除）
    const prevRemainingHours = calculateRemainingLeaveHours(currentGrantDays, requests, staff, staffPos, y);
    // 浮動小数点誤差（例: 18.999999999999996）のみ吸収して厳密に端数切り捨て
    const rawCarryDays = Math.floor((prevRemainingHours + 1e-9) / hoursPerDay);
    const carryOverDays = Math.max(0, rawCarryDays);
    const nextYearOverride = overrides[String(nextYear)];
    const hasNextOverride = nextYearOverride !== undefined;
    const annualGrantForNext = hasNextOverride ? Math.max(0, nextYearOverride) : ANNUAL_LEAVE_GRANT_DAYS;
    const rawTotal = annualGrantForNext + carryOverDays;
    const nextTotalDays = Math.min(MAX_ANNUAL_LEAVE_DAYS, rawTotal);
    const cappedOutDays = Math.max(0, rawTotal - MAX_ANNUAL_LEAVE_DAYS);

    currentGrantDays = nextTotalDays;
    lastAnnualGrant = annualGrantForNext;
    lastCarryOverDays = carryOverDays;
    lastCappedOutDays = cappedOutDays;
    lastPrevRemainingHours = prevRemainingHours;
    lastIsOverride = hasNextOverride;
  }

  return {
    totalDays: currentGrantDays,
    annualGrant: lastAnnualGrant,
    carryOverDays: lastCarryOverDays,
    cappedOutDays: lastCappedOutDays,
    hoursPerDay,
    isFiscalYear,
    periodLabel: periodRange.label,
    periodStartYear: targetStartYear,
    isAutoRolledOver: true,
    baseStartYear,
    prevRemainingHours: lastPrevRemainingHours,
    isOverrideApplied: lastIsOverride,
  };
};

export interface PeriodLeaveSummary {
  autoGrant: AutoGrantedLeaveResult;
  usedHours: number;
  remainingHours: number;
  /** 残年休の整数日数部分（翌年度への繰越日数 carryOverDays と必ず100%一致） */
  remainingFloorDays: number;
  remainingText: string;
  /** 翌年度への繰越日数（Math.max(0, Math.floor(remainingHours / hoursPerDay))） */
  nextCarryOverDays: number;
  /** 翌年度の自動付与見込日数（Math.min(40, 20 + nextCarryOverDays)） */
  nextGrantDays: number;
  /** 当年度の付与内訳ラベル */
  grantBreakdownText: string;
}

/**
 * 【Single Source of Truth】
 * スタッフ・対象期間における「付与日数」「消化時間」「残年休」「翌年度繰越見込」を一括算出します。
 * 必ず「当年度 remainingFloorDays === 翌年度 autoGrant.carryOverDays」となる不変条件を保証します。
 */
export const calculateLeaveSummaryForPeriod = (
  staff: any,
  requests: any[],
  targetYearOrDate: number | Date = new Date(),
  options?: AutoGrantOptions
): PeriodLeaveSummary => {
  const staffPos = typeof staff === 'object' ? (staff?.position || staff?.role || '') : '';
  const autoGrant = calculateAutoGrantedLeaveDays(staff, requests, targetYearOrDate, options);
  const usedHours = calculateUsedLeaveHours(requests, staff, staffPos, targetYearOrDate);
  const remainingHours = autoGrant.totalDays * autoGrant.hoursPerDay - usedHours;
  const remainingFloorDays = Math.max(0, Math.floor((remainingHours + 1e-9) / autoGrant.hoursPerDay));
  const remainingText = formatRemainingLeave(remainingHours, autoGrant.hoursPerDay);
  const nextCarryOverDays = remainingFloorDays;
  const overrides =
    options?.customGrantOverrides !== undefined
      ? normalizeLeaveGrantOverrides(options.customGrantOverrides)
      : getStaffLeaveGrantOverrides(staff);
  const nextYearOverride = overrides[String(autoGrant.periodStartYear + 1)];
  const nextAnnualGrant =
    nextYearOverride !== undefined ? Math.max(0, nextYearOverride) : ANNUAL_LEAVE_GRANT_DAYS;
  const nextGrantDays = Math.min(MAX_ANNUAL_LEAVE_DAYS, nextAnnualGrant + nextCarryOverDays);

  return {
    autoGrant,
    usedHours,
    remainingHours,
    remainingFloorDays,
    remainingText,
    nextCarryOverDays,
    nextGrantDays,
    grantBreakdownText: formatAutoGrantBreakdown(autoGrant),
  };
};

/**
 * 付与日数の内訳表示文字列を生成します（例: '繰越14日＋付与20日' / '繰越23日＋付与20日／上限40日' / '期首設定37日'）
 */
export const formatAutoGrantBreakdown = (grant: AutoGrantedLeaveResult): string => {
  const fmt = (n: number) => (n % 1 === 0 ? String(n) : n.toFixed(1));
  if (grant.isAutoRolledOver) {
    const base = `繰越${fmt(grant.carryOverDays)}日＋付与${fmt(grant.annualGrant)}日`;
    return grant.cappedOutDays > 0 ? `${base}／上限40日` : base;
  }
  if (grant.carryOverDays > 0) {
    return `前期繰越${fmt(grant.carryOverDays)}日＋付与${fmt(grant.annualGrant)}日`;
  }
  return `付与${fmt(grant.totalDays)}日`;
};

/**
 * 年休取得率（付与年休に対する消化率 %）および取得日数・付与日数を計算します
 * 集計対象期間:
 * - 正職員: YYYY-01-01 〜 YYYY-12-31（暦年）
 * - 会計年度職員: YYYY-04-01 〜 (YYYY+1)-03-31（年度）
 * 集計対象は「年休（1.0日）」と「時間休（実時間/所定時間 換算）」のみに限定
 */
export const calculateAnnualLeaveRate = (
  staff: { id?: string; name?: string; position?: string; role?: string; email?: string; initial_leave_days?: number; initialLeaveDays?: number } | any,
  requests: any[],
  targetYearOrDate: number | Date = new Date(),
  customInitialDays?: number
): AnnualLeaveRateResult => {
  const isFiscalYear = isFiscalYearLeaveStaff(staff);
  const hoursPerDay = isFiscalYear ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY;

  // 付与日数の取得（customInitialDays 未指定時は自動付与・繰越・上限40日ルールを適用）
  let grantedDays = 0;
  if (customInitialDays !== undefined && !isNaN(customInitialDays)) {
    grantedDays = Number(customInitialDays);
  } else if (staff && typeof staff === 'object') {
    grantedDays = calculateAutoGrantedLeaveDays(staff, requests, targetYearOrDate).totalDays;
  } else {
    grantedDays = ANNUAL_LEAVE_GRANT_DAYS;
  }

  // カレンダー画面と同一の日付別最優先レコード解決 (Day Map)
  const dayMap = new Map<string, any>();

  const isManualEntry = (rec: any) => {
    if (!rec) return false;
    if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) return true;
    if (rec.is_manual === false || rec.isManual === false || rec.details?.isManual === false || rec.details?.isAuto === true) return false;
    const idStr = String(rec.id || '');
    return idStr.startsWith('m-') || idStr.startsWith('manual-') || idStr.startsWith('req-');
  };

  const getTime = (i: any) => {
    const t = i?.updatedAt || i?.updated_at || i?.createdAt || i?.created_at || 0;
    return typeof t === 'string' ? new Date(t).getTime() : (typeof t === 'number' ? t : 0);
  };

  const periodEntries = getRawValidEntriesInLeavePeriod(requests, isFiscalYear, targetYearOrDate);
  if (periodEntries.length > 0) {
    for (let idx = 0; idx < periodEntries.length; idx++) {
      const { rec: r, dateKey } = periodEntries[idx];
      if (typeof staff === 'object' && isDateBeforeHire(staff, dateKey)) continue;
      if (!isStaffMatchRequest(staff, r)) continue;

      const existing = dayMap.get(dateKey);

      let isBetter = false;
      if (!existing) {
        isBetter = true;
      } else {
        const isManNew = isManualEntry(r);
        const wasManOld = isManualEntry(existing);

        if (isManNew && !wasManOld) {
          isBetter = true;
        } else if (!isManNew && wasManOld) {
          isBetter = false;
        } else if (isManNew && wasManOld) {
          isBetter = getTime(r) > getTime(existing);
        } else {
          const isOffNew = !isWorkShiftType(r);
          const isOffOld = !isWorkShiftType(existing);
          isBetter = isOffNew && !isOffOld;
        }
      }

      if (isBetter) {
        dayMap.set(dateKey, r);
      }
    }
  }

  let usedFullDays = 0;
  let usedHourlyHours = 0;

  dayMap.forEach((r) => {
    const rawType = (r.type || r.shiftType || '').trim();
    let type = rawType;
    if (type === '時間給' || type === '時間給2') type = '時間休';

    // 【1】年休 (1回につき 1.0日)
    if (['年休', '有給休暇', '有休', '年給', '有給'].includes(type)) {
      usedFullDays += 1.0;
    }
    // 【2】時間休 (取得時間に応じた日数換算)
    else if (type === '時間休') {
      const hours = Number(r.hours ?? r.duration ?? r.details?.duration ?? r.details?.hours ?? 0);
      const validHours = hours > 0 ? hours : 1.0;
      usedHourlyHours += validHours;
    }
    // 【3】特休＋時間休 / 振替＋時間休 (時間休部分のみを時間単位年休として消化)
    else if (type === '特休＋時間休' || type === '振替＋時間休') {
      const h = Number(r.details?.hourlyHours ?? r.hourlyHours ?? (type === '振替＋時間休' && r.hours ? Math.max(0, r.hours - 4) : 0));
      usedHourlyHours += (isNaN(h) ? 0 : h);
    }
    // ※特休、公休、振替休、振替7.75、振替7.5、振替4、振替3.75、振替3.5、夏季休暇、午前休、午後休等は除外
  });

  const usedHourlyDays = usedHourlyHours / hoursPerDay;
  const rawUsedDays = usedFullDays + usedHourlyDays;
  const usedDays = Math.round(rawUsedDays * 10) / 10;

  let ratePercent = 0;
  let ratePercentStr = '-';
  if (grantedDays > 0) {
    ratePercent = Math.round((rawUsedDays / grantedDays) * 1000) / 10;
    ratePercentStr = `${ratePercent.toFixed(1)}%`;
  } else {
    ratePercent = 0;
    ratePercentStr = '0.0%';
  }

  const isMandatoryMet = rawUsedDays >= 5.0;

  let statusColor = '#f87171'; // 遅れ (赤/ローズ)
  if (ratePercent >= 70 || isMandatoryMet) {
    statusColor = '#34d399'; // グリーン (目標達成・高取得率)
  } else if (ratePercent >= 40) {
    statusColor = '#38bdf8'; // スカイブルー (順調)
  } else if (ratePercent >= 20) {
    statusColor = '#f59e0b'; // アンバー (やや遅れ)
  }

  const formattedUsedDays = usedDays % 1 === 0 ? usedDays.toFixed(0) : usedDays.toFixed(1);
  const formattedGrantedDays = grantedDays % 1 === 0 ? grantedDays.toFixed(0) : grantedDays.toFixed(1);
  const displayText = `年休取得率 ${ratePercentStr} (取得 ${formattedUsedDays}日 / 付与 ${formattedGrantedDays}日)`;

  return {
    grantedDays,
    usedDays,
    usedFullDays,
    usedHourlyHours,
    usedHourlyDays: Math.round(usedHourlyDays * 100) / 100,
    ratePercent,
    ratePercentStr,
    displayText,
    statusColor,
    isMandatoryMet
  };
};

/**
 * 会計年度職員（雇用形態）の判定
 * スタッフの isAssistant、isAccountingYear、雇用形態フラグ、職種/役職定義等を参照
 */
export function isAccountingYearStaff(staff: any): boolean {
  if (!staff) return false;
  if (staff.isAccountingYear === true || staff.is_accounting_year === true) return true;
  if (staff.isAssistant === true) return true;
  
  const pos = String(staff.position || staff.title || '').trim();
  const role = String(staff.role || '').trim();
  const job = String(staff.jobType || staff.profession || staff.job || '').trim();
  const placement = String(staff.placement || '').trim();
  const status = String(staff.status || staff.employmentType || staff.employment_type || '').trim();

  if (pos.includes('会計年度') || role.includes('会計年度') || job.includes('会計年度') || status.includes('会計年度')) return true;
  if (job === '助手' || role === '助手' || pos === '助手' || placement === '助手') return true;

  return false;
}

/**
 * 時間数を「〇〇.〇h」形式にフォーマットします
 */
export function formatNonWorkingHours(hours: number): string {
  if (isNaN(hours) || hours <= 0) return '0.0h';
  const rounded = Math.round(hours * 100) / 100;
  if (rounded % 1 === 0) {
    return `${rounded.toFixed(1)}h`;
  }
  return `${rounded}h`;
}

/**
 * 時間休レコードから正確な時間数をパース・取得します (カレンダー表示・StaffScreen表示と完全一致)
 * 
 * 優先順位:
 * details.hourlyHours -> hourlyHours -> details.partialLeaveHours -> partialLeaveHours ->
 * details.duration -> hours -> duration -> details.hours
 * 
 * ※固定値（7.75h/8.0h/4.0h）の誤混入を完全に防止します
 */
export function parseHourlyLeaveHours(r: any): number {
  if (!r) return 0;

  const rawH = r.details?.hourlyHours ?? 
               r.hourlyHours ?? 
               r.details?.partialLeaveHours ?? 
               r.partialLeaveHours ?? 
               r.details?.duration ?? 
               r.hours ?? 
               r.duration ??
               r.details?.hours;

  if (rawH !== undefined && rawH !== null && rawH !== '') {
    const parsedH = parseFloat(String(rawH));
    if (!isNaN(parsedH) && parsedH > 0) {
      return parsedH;
    }
  }

  return 0;
}

export interface NonWorkingHoursBreakdown {
  annualLeaveHours: number;    // 1. 年休 (常勤: 7.75h, 会計年度: 7.5h)
  specialLeaveHours: number;   // 2. 特休 (登録時間、終日なら 7.75h / 7.5h)
  hourlyLeaveHours: number;    // 3. 時間休 (登録時間)
  summerLeaveHours: number;    // 4. 夏季休暇 (常勤: 7.75h, 会計年度: 0h)
  furikae775Hours: number;     // 5-0. 振替7.75 (7.75h)
  furikae75Hours: number;      // 5-1. 振替7.5 (7.50h)
  furikae4Hours: number;       // 5-2. 振替4 (4.0h)
  furikae375Hours: number;     // 5-3. 振替3.75 (3.75h)
  furikae35Hours: number;      // 5-4. 振替3.5 (3.50h)
  furikaeHourlyHours: number;  // 6. 振替＋時間休 (4.0h ＋ 登録された時間休の時間数)
  specialHourlyHours: number;  // 7. 特休＋時間休 (特休時間数 ＋ 時間休時間数)
  weekdayTripHours: number;    // 8. 平日の出張 (平日の出張のみ登録時間、終日は 7.75h / 7.5h)
  totalHours: number;          // 合計時間
  totalHoursStr: string;       // フォーマット文字列 (例: '31.0h')
}

export interface StaffMonthlyNonWorkingHoursResult {
  staff: any;
  isFiscalYear: boolean;
  totalHours: number;
  totalHoursStr: string;
  breakdown: NonWorkingHoursBreakdown;
  itemCount: number; // 該当日数・件数
}

/**
 * スタッフごとの月別「勤務を要しない時間」を算出します
 * 
 * 【算出ルール】
 * 1. 年休: 常勤: 7.75h / 会計年度: 7.5h
 * 2. 特休: 登録時間（終日の場合は 常勤: 7.75h / 会計年度: 7.5h）
 * 3. 時間休: 登録時間
 * 4. 夏季休暇: 常勤: 7.75h / 会計年度: 0h（加算対象外）
 * 5. 振替4: 4.0h
 * 6. 振替＋時間休: 4.0h ＋ 登録された時間休の時間数
 * 7. 特休＋時間休: 特休時間数 ＋ 時間休時間数
 * 8. 平日の出張: 土日祝は除外。平日の出張のみ登録時間（終日の場合は 常勤: 7.75h / 会計年度: 7.5h）を加算
 * 
 * ※公休（週休）、休日出勤、通常の出勤は対象外
 */
export function calculateStaffMonthlyNonWorkingHours(
  staff: any,
  allCalendarData: any[],
  year: number,
  month: number
): StaffMonthlyNonWorkingHoursResult {
  const isFiscal = isAccountingYearStaff(staff);
  const fullDayHours = isFiscal ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY; // 7.5 or 7.75

  const breakdown: NonWorkingHoursBreakdown = {
    annualLeaveHours: 0,
    specialLeaveHours: 0,
    hourlyLeaveHours: 0,
    summerLeaveHours: 0,
    furikae775Hours: 0,
    furikae75Hours: 0,
    furikae4Hours: 0,
    furikae375Hours: 0,
    furikae35Hours: 0,
    furikaeHourlyHours: 0,
    specialHourlyHours: 0,
    weekdayTripHours: 0,
    totalHours: 0,
    totalHoursStr: '0.0h',
  };

  if (!staff || !Array.isArray(allCalendarData)) {
    return {
      staff,
      isFiscalYear: isFiscal,
      totalHours: 0,
      totalHoursStr: '0.0h',
      breakdown,
      itemCount: 0,
    };
  }

  const daysInMonth = new Date(year, month, 0).getDate();
  const dataIndex = getCalendarDataIndex(allCalendarData);

  const isManualEntry = (rec: any): boolean => {
    if (!rec) return false;
    if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) return true;
    if (rec.is_manual === false || rec.isManual === false || rec.details?.isManual === false || rec.details?.isAuto === true) return false;
    const idStr = String(rec.id || '');
    return idStr.startsWith('m-') || idStr.startsWith('req-');
  };

  const getTime = (i: any): number => {
    const t = i?.updatedAt || i?.updated_at || i?.createdAt || i?.created_at || 0;
    return typeof t === 'string' ? new Date(t).getTime() : (typeof t === 'number' ? t : 0);
  };

  let itemCount = 0;
  const staffName = staff.name || '';
  const isTargetStaffLog = DEBUG_LEAVE_AUDIT && (staffName.includes('TI') || staffName.includes('Ti') || staffName.includes('ti') || String(staff.id || '').includes('TI'));

  if (isTargetStaffLog) {
    console.log(`[NonWorkingHours Audit Start] Staff: ${staffName} (${year}年${month}月)`);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const targetDateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (isDateBeforeHire(staff, targetDateStr)) continue;
    const dDate = new Date(year, month - 1, d);
    const dayType = getDayType(dDate); // 'weekday' | 'sat' | 'sun' | 'holiday'

    // 事前構築インデックスから該当日の有効レコードを O(1) で取得し、対象スタッフで絞り込む
    const dateBucket = dataIndex.byDateStrictValid.get(targetDateStr);
    if (!dateBucket || dateBucket.length === 0) continue;

    const dayRecords = dateBucket.filter(r => isStaffMatchRequest(staff, r));

    if (dayRecords.length === 0) continue;

    // 【StaffScreen.tsx と完全一致する日別最優先確定シフト解決エンジン】
    // 手動入力は自動入力を上書き、手動同士は更新日時が新しい方を優先
    let resolvedShift: any = null;

    for (const r of dayRecords) {
      if (!resolvedShift) {
        resolvedShift = r;
        continue;
      }

      const isManNew = isManualEntry(r);
      const wasManOld = isManualEntry(resolvedShift);

      let isBetter = false;
      if (isManNew && !wasManOld) {
        isBetter = true; // 手動は常に自動を上書き
      } else if (!isManNew && wasManOld) {
        isBetter = false; // 自動は手動を上書きできない
      } else if (isManNew && wasManOld) {
        // 共に手動の場合は更新日時が新しい方を優先
        isBetter = getTime(r) > getTime(resolvedShift);
      } else {
        // 共に自動の場合は休み（出勤系以外）を優先
        const isOffNew = !isWorkShiftType(r);
        const isOffOld = !isWorkShiftType(resolvedShift);
        isBetter = isOffNew && !isOffOld;
      }

      if (isBetter) {
        resolvedShift = r;
      }
    }

    if (!resolvedShift) continue;

    const rawType = String(resolvedShift.type || resolvedShift.shiftType || '').trim();
    let addedHours = 0;
    let counted = false;

    // 1. 出勤・日勤・特別出勤・カスタム出勤・公休（週休）・休日出勤は勤務を要しない時間には加算しない (0h)
    if (['出勤', '日勤', '特別出勤', 'カスタム', '公休', '休日出勤'].includes(rawType) || (rawType !== '出張' && isWorkShiftType(resolvedShift))) {
      addedHours = 0;
    }
    // 2. 年休 (通常: 7.75h, 会計年度: 7.5h)
    else if (['年休', '有給休暇', '有休', '年給', '有給'].includes(rawType)) {
      addedHours = fullDayHours;
      breakdown.annualLeaveHours += fullDayHours;
      counted = true;
    }
    // 3. 特休 (登録時間。終日の場合は 常勤: 7.75h / 会計年度: 7.5h)
    else if (rawType === '特休') {
      const rawH = resolvedShift.details?.specialHours ?? resolvedShift.specialHours ?? resolvedShift.details?.duration ?? resolvedShift.hours ?? resolvedShift.duration ?? resolvedShift.details?.hours;
      const parsedH = (rawH !== undefined && rawH !== null && rawH !== '') ? parseFloat(String(rawH)) : null;
      let h = fullDayHours;
      if (parsedH !== null && !isNaN(parsedH) && parsedH > 0 && parsedH < fullDayHours) {
        h = parsedH;
      }
      addedHours = h;
      breakdown.specialLeaveHours += h;
      counted = true;
    }
    // 4. 時間休 (登録時間: カレンダー表示と完全一致するパース関数を使用)
    else if (['時間休', '時間給', '時間給2'].includes(rawType)) {
      const h = parseHourlyLeaveHours(resolvedShift);
      if (h > 0) {
        addedHours = h;
        breakdown.hourlyLeaveHours += h;
        counted = true;
      }
    }
    // 5. 夏季休暇 (通常: 7.75h, 会計年度: 0h)
    else if (['夏季休暇', '夏期休暇', '夏休'].includes(rawType)) {
      if (!isFiscal) {
        addedHours = HOURS_PER_DAY; // 7.75h
        breakdown.summerLeaveHours += HOURS_PER_DAY;
        counted = true;
      }
    }
    // 6-0. 振替7.75 (7.75h)
    else if (['振替7.75', '振7.75'].includes(rawType)) {
      addedHours = 7.75;
      breakdown.furikae775Hours += 7.75;
      counted = true;
    }
    // 6-1. 振替7.5 (7.50h)
    else if (['振替7.5', '振7.5'].includes(rawType)) {
      addedHours = 7.5;
      breakdown.furikae75Hours += 7.5;
      counted = true;
    }
    // 6-2. 振替4 (4.0h)
    else if (['振替4', '振4'].includes(rawType)) {
      addedHours = 4.0;
      breakdown.furikae4Hours += 4.0;
      counted = true;
    }
    // 6-3. 振替3.75 (3.75h)
    else if (['振替3.75', '振3.75'].includes(rawType)) {
      const rawH = resolvedShift.hours ?? resolvedShift.details?.furikaeHours ?? resolvedShift.details?.duration ?? resolvedShift.details?.hours;
      const parsedH = (rawH !== undefined && rawH !== null && rawH !== '') ? parseFloat(String(rawH)) : null;
      const h = (parsedH !== null && !isNaN(parsedH) && parsedH > 0) ? parsedH : 3.75;
      addedHours = h;
      breakdown.furikae375Hours += h;
      counted = true;
    }
    // 6-4. 振替3.5 (3.50h)
    else if (['振替3.5', '振3.5'].includes(rawType)) {
      addedHours = 3.5;
      breakdown.furikae35Hours += 3.5;
      counted = true;
    }
    // 7. 振替＋時間休 (4.0h ＋ 登録された時間休の時間数)
    else if (rawType === '振替＋時間休') {
      const hrHours = Number(resolvedShift.details?.hourlyHours ?? resolvedShift.hourlyHours ?? (resolvedShift.hours && resolvedShift.hours > 4 ? resolvedShift.hours - 4 : 0));
      const validHr = (!isNaN(hrHours) && hrHours > 0) ? hrHours : 0;
      addedHours = 4.0 + validHr;
      breakdown.furikaeHourlyHours += addedHours;
      counted = true;
    }
    // 8. 特休＋時間休 (特休時間数 ＋ 時間休時間数)
    else if (rawType === '特休＋時間休') {
      const spHours = Number(resolvedShift.details?.specialHours ?? resolvedShift.specialHours ?? 0);
      const hrHours = Number(resolvedShift.details?.hourlyHours ?? resolvedShift.hourlyHours ?? 0);
      let h = 0;
      if (!isNaN(spHours) && !isNaN(hrHours) && (spHours > 0 || hrHours > 0)) {
        h = spHours + hrHours;
      } else if (resolvedShift.hours && !isNaN(Number(resolvedShift.hours)) && Number(resolvedShift.hours) > 0) {
        h = Number(resolvedShift.hours);
      } else {
        h = fullDayHours;
      }
      addedHours = h;
      breakdown.specialHourlyHours += h;
      counted = true;
    }
    // 9. 平日の出張 (土日祝は除外。平日の出張のみ登録時間、終日は 常勤: 7.75h / 会計年度: 7.5h)
    else if (rawType === '出張') {
      if (dayType === 'weekday') {
        const rawH = resolvedShift.details?.duration ?? resolvedShift.hours ?? resolvedShift.duration ?? resolvedShift.details?.hours;
        const parsedH = (rawH !== undefined && rawH !== null && rawH !== '') ? parseFloat(String(rawH)) : null;
        let h = fullDayHours;
        if (parsedH !== null && !isNaN(parsedH) && parsedH > 0 && parsedH < fullDayHours) {
          h = parsedH;
        }
        addedHours = h;
        breakdown.weekdayTripHours += h;
        counted = true;
      }
    }
    // 10. 午前休 / 午後休 (半休対応)
    else if (rawType === '午前休') {
      addedHours = 4.0;
      breakdown.hourlyLeaveHours += 4.0;
      counted = true;
    }
    else if (rawType === '午後休') {
      const h = isFiscal ? 3.5 : 3.75;
      addedHours = h;
      breakdown.hourlyLeaveHours += h;
      counted = true;
    }

    if (counted) itemCount++;

    if (isTargetStaffLog && (addedHours > 0 || ['出勤', '日勤'].includes(rawType))) {
      console.log(`[NonWorkingHours Audit] ${staffName} ${targetDateStr}: type="${rawType}", added=${addedHours}h, isManual=${isManualEntry(resolvedShift)}, id="${resolvedShift.id || ''}"`);
    }
  }

  const rawTotal = breakdown.annualLeaveHours +
    breakdown.specialLeaveHours +
    breakdown.hourlyLeaveHours +
    breakdown.summerLeaveHours +
    breakdown.furikae775Hours +
    breakdown.furikae75Hours +
    breakdown.furikae4Hours +
    breakdown.furikae375Hours +
    breakdown.furikae35Hours +
    breakdown.furikaeHourlyHours +
    breakdown.specialHourlyHours +
    breakdown.weekdayTripHours;

  const totalHours = Math.round(rawTotal * 100) / 100;
  const totalHoursStr = formatNonWorkingHours(totalHours);

  breakdown.totalHours = totalHours;
  breakdown.totalHoursStr = totalHoursStr;

  return {
    staff,
    isFiscalYear: isFiscal,
    totalHours,
    totalHoursStr,
    breakdown,
    itemCount,
  };
}

/**
 * 全スタッフの月別「勤務を要しない時間」を一括集計します
 */
export function calculateAllStaffMonthlyNonWorkingHours(
  staffList: any[],
  allCalendarData: any[],
  year: number,
  month: number
): StaffMonthlyNonWorkingHoursResult[] {
  if (!Array.isArray(staffList)) return [];

  return staffList
    .filter(s => {
      if (!s || s.status === '無効' || isMonthEntirelyBeforeHire(s, year, month)) return false;
      return true;
    })
    .map(s => calculateStaffMonthlyNonWorkingHours(s, allCalendarData, year, month));
}

// ---------------------------------------------------------------------------
// 🏢 週別（平日5日間）フロア別「勤務を要しない時間」集計エンジン（所属ルールの更新）
// ---------------------------------------------------------------------------

export interface FloorAllocation {
  isExcluded: boolean;      // 事務、無効、入職前、対象外など
  floor2Ratio: number;      // 2F按分割合 (0.0 〜 1.0)
  floor4Ratio: number;      // 4F按分割合 (0.0 〜 1.0)
  categoryName: string;     // 'SC(包括)' | 'SA' | 'フォロー' | '2F' | '4F' | '2F/4F兼務' | '事務(除外)' | '対象外'
  matchReason: string;      // 判定の根拠
}

/**
 * スタッフの所属・役職からフロア振り分けおよび按分比率を判定します
 * 
 * 【ルール】
 * 1. 除外基準:
 *    - 「事務」のみを除外（役職・職種・所属等に「事務」が含まれるスタッフは集計外）
 *    - 「管理職（管理者・主任等）」であっても、2Fまたは4Fに所属している、あるいはフォローを担当している場合は集計対象に含める
 * 2. フロア振り分け・按分ルール:
 *    - SC（包括）: 全て「2Fスタッフ」として加算 (2F: 1.0)
 *    - SA: 「2F」に 0.5、「4F」に 0.5 で半分ずつ按分 (2F: 0.5, 4F: 0.5)
 *    - フォロー（所属や役職に「フォロー」が含まれるスタッフ）: 「2F」に 0.5、「4F」に 0.5 で半分ずつ按分
 *    - 2F所属スタッフ: 全て「2F」へ加算 (2F: 1.0)
 *    - 4F所属スタッフ: 全て「4F」へ加算 (4F: 1.0)
 */
export function getStaffFloorAllocation(staff: any): FloorAllocation {
  if (!staff || staff.status === '無効' || (!getStaffHireDate(staff) && staff.status === '入職前')) {
    return { isExcluded: true, floor2Ratio: 0, floor4Ratio: 0, categoryName: '無効/入職前', matchReason: 'status' };
  }

  const name = String(staff.name || '').trim();
  const normalizedName = normalizeName(name);

  // 全角英数を半角化して大文字へ変換
  const toHalfUpper = (v: any): string =>
    String(v || '')
      .replace(/[Ａ-Ｚａ-ｚ０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))
      .toUpperCase()
      .trim();

  const placement = toHalfUpper(staff.placement);
  const department = toHalfUpper(staff.department);
  const affiliation = toHalfUpper(staff.affiliation);
  const role = toHalfUpper(staff.role);
  const jobType = toHalfUpper(staff.jobType);
  const profession = toHalfUpper(staff.profession);
  const position = toHalfUpper(staff.position);

  // 全属性を結合
  const combined = [placement, department, affiliation, role, jobType, profession, position].join(' ');

  // 1. 除外基準: 「事務」のみを除外（役職・職種・所属等に「事務」が含まれるスタッフは集計外）
  // ※管理職（管理者・主任等）は除外しない
  if (combined.includes('事務') || name.includes('事務')) {
    return { isExcluded: true, floor2Ratio: 0, floor4Ratio: 0, categoryName: '事務(除外)', matchReason: '事務' };
  }

  // 2. フロア振り分け・按分ルール
  // (a) SC（包括）: 全て「2Fスタッフ」として加算 (2F: 1.0)
  const isSC =
    normalizedName === 'SC' ||
    STAFF_ALIASES['SC']?.some(alias => name.includes(alias) || alias.includes(name)) ||
    combined.includes('包括') ||
    combined.includes('SC') ||
    placement.includes('包括') ||
    placement.includes('SC') ||
    role.includes('包括') ||
    role.includes('SC');

  if (isSC) {
    return { isExcluded: false, floor2Ratio: 1.0, floor4Ratio: 0.0, categoryName: 'SC(包括)', matchReason: 'SC/包括' };
  }

  // (b) SA: 「2F」に 0.5、「4F」に 0.5 で半分ずつ按分
  const isSA =
    normalizedName === 'SA' ||
    STAFF_ALIASES['SA']?.some(alias => name.includes(alias) || alias.includes(name)) ||
    name.includes('佐久間') ||
    placement === 'SA' ||
    role === 'SA' ||
    combined.includes('SA');

  if (isSA) {
    return { isExcluded: false, floor2Ratio: 0.5, floor4Ratio: 0.5, categoryName: 'SA', matchReason: 'SA' };
  }

  // (c) フォロー（所属や役職に「フォロー」が含まれるスタッフ）: 「2F」に 0.5、「4F」に 0.5 で半分ずつ按分
  const isFollow = combined.includes('フォロー') || name.includes('フォロー');
  if (isFollow) {
    return { isExcluded: false, floor2Ratio: 0.5, floor4Ratio: 0.5, categoryName: 'フォロー', matchReason: 'フォロー' };
  }

  // 2F / 4F の所属判定
  const has2F = combined.includes('2F') || combined.includes('2階');
  const has4F = combined.includes('4F') || combined.includes('4階');

  if (has2F && has4F) {
    // 2Fと4Fの兼務
    return { isExcluded: false, floor2Ratio: 0.5, floor4Ratio: 0.5, categoryName: '2F/4F兼務', matchReason: '2F+4F' };
  }

  // (d) 2F所属スタッフ: 全て「2F」へ加算 (2F: 1.0)
  if (has2F) {
    return { isExcluded: false, floor2Ratio: 1.0, floor4Ratio: 0.0, categoryName: '2F', matchReason: '2F' };
  }

  // (e) 4F所属スタッフ: 全て「4F」へ加算 (4F: 1.0)
  if (has4F) {
    return { isExcluded: false, floor2Ratio: 0.0, floor4Ratio: 1.0, categoryName: '4F', matchReason: '4F' };
  }

  // 2F・4Fいずれにも該当しない場合
  return { isExcluded: true, floor2Ratio: 0, floor4Ratio: 0, categoryName: '集計対象外', matchReason: 'フロア対象外' };
}

/**
 * 特定スタッフ・特定日（targetDateStr: 'YYYY-MM-DD'）の勤務を要しない時間を算出します
 * (確定シフト解決エンジン: 手動入力優先、最新更新日時優先、自動は休み優先)
 */
export function calculateStaffDailyNonWorkingHours(
  staff: any,
  allCalendarData: any[],
  targetDateStr: string,
  precomputedRejectedIds?: Set<string>
): { hours: number; rawType: string; resolvedShift: any } {
  if (!staff || !Array.isArray(allCalendarData) || !targetDateStr) {
    return { hours: 0, rawType: '', resolvedShift: null };
  }

  const isFiscal = isAccountingYearStaff(staff);
  const fullDayHours = isFiscal ? FISCAL_YEAR_HOURS_PER_DAY : HOURS_PER_DAY; // 7.5 or 7.75

  const normTarget = normalizeDateStr(targetDateStr);
  const parts = normTarget.split('-');
  if (parts.length < 3) return { hours: 0, rawType: '', resolvedShift: null };

  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const d = parseInt(parts[2], 10);
  const dDate = new Date(y, m - 1, d);
  const dayType = getDayType(dDate);

  const dataIndex = getCalendarDataIndex(allCalendarData);
  const dateBucket = dataIndex.byDateStrictValid.get(normTarget);
  if (!dateBucket || dateBucket.length === 0) {
    return { hours: 0, rawType: '', resolvedShift: null };
  }

  const dayRecords = precomputedRejectedIds
    ? dateBucket.filter(r => {
        const rId = String(r.id || '');
        const reqId = String(r.requestId || r.request_id || '');
        if (rId && precomputedRejectedIds.has(rId)) return false;
        if (reqId && precomputedRejectedIds.has(reqId)) return false;
        return isStaffMatchRequest(staff, r);
      })
    : dateBucket.filter(r => isStaffMatchRequest(staff, r));

  if (dayRecords.length === 0) {
    return { hours: 0, rawType: '', resolvedShift: null };
  }

  const isManualEntry = (rec: any): boolean => {
    if (!rec) return false;
    if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) return true;
    if (rec.is_manual === false || rec.isManual === false || rec.details?.isManual === false || rec.details?.isAuto === true) return false;
    const idStr = String(rec.id || '');
    return idStr.startsWith('m-') || idStr.startsWith('req-');
  };

  const getTime = (i: any): number => {
    const t = i?.updatedAt || i?.updated_at || i?.createdAt || i?.created_at || 0;
    return typeof t === 'string' ? new Date(t).getTime() : (typeof t === 'number' ? t : 0);
  };

  let resolvedShift: any = null;
  for (const r of dayRecords) {
    if (!resolvedShift) {
      resolvedShift = r;
      continue;
    }

    const isManNew = isManualEntry(r);
    const wasManOld = isManualEntry(resolvedShift);

    let isBetter = false;
    if (isManNew && !wasManOld) {
      isBetter = true;
    } else if (!isManNew && wasManOld) {
      isBetter = false;
    } else if (isManNew && wasManOld) {
      isBetter = getTime(r) > getTime(resolvedShift);
    } else {
      const isOffNew = !isWorkShiftType(r);
      const isOffOld = !isWorkShiftType(resolvedShift);
      isBetter = isOffNew && !isOffOld;
    }

    if (isBetter) {
      resolvedShift = r;
    }
  }

  if (!resolvedShift) {
    return { hours: 0, rawType: '', resolvedShift: null };
  }

  const rawType = String(resolvedShift.type || resolvedShift.shiftType || '').trim();
  let addedHours = 0;

  // 1. 出勤・日勤・特別出勤・カスタム出勤・公休（週休）・休日出勤は勤務を要しない時間には加算しない (0h)
  if (['出勤', '日勤', '特別出勤', 'カスタム', '公休', '休日出勤'].includes(rawType) || (rawType !== '出張' && isWorkShiftType(resolvedShift))) {
    addedHours = 0;
  }
  // 2. 年休 (通常: 7.75h, 会計年度: 7.5h)
  else if (['年休', '有給休暇', '有休', '年給', '有給'].includes(rawType)) {
    addedHours = fullDayHours;
  }
  // 3. 特休 (登録時間。終日の場合は 常勤: 7.75h / 会計年度: 7.5h)
  else if (rawType === '特休') {
    const rawH = resolvedShift.details?.specialHours ?? resolvedShift.specialHours ?? resolvedShift.details?.duration ?? resolvedShift.hours ?? resolvedShift.duration ?? resolvedShift.details?.hours;
    const parsedH = (rawH !== undefined && rawH !== null && rawH !== '') ? parseFloat(String(rawH)) : null;
    let h = fullDayHours;
    if (parsedH !== null && !isNaN(parsedH) && parsedH > 0 && parsedH < fullDayHours) {
      h = parsedH;
    }
    addedHours = h;
  }
  // 4. 時間休 (登録時間: カレンダー表示と完全一致するパース関数を使用)
  else if (['時間休', '時間給', '時間給2'].includes(rawType)) {
    const h = parseHourlyLeaveHours(resolvedShift);
    if (h > 0) {
      addedHours = h;
    }
  }
  // 5. 夏季休暇 (通常: 7.75h, 会計年度: 0h)
  else if (['夏季休暇', '夏期休暇', '夏休'].includes(rawType)) {
    if (!isFiscal) {
      addedHours = HOURS_PER_DAY; // 7.75h
    }
  }
  // 6-0. 振替7.75 (7.75h)
  else if (['振替7.75', '振7.75'].includes(rawType)) {
    addedHours = 7.75;
  }
  // 6-1. 振替7.5 (7.50h)
  else if (['振替7.5', '振7.5'].includes(rawType)) {
    addedHours = 7.5;
  }
  // 6-2. 振替4 (4.0h)
  else if (['振替4', '振4'].includes(rawType)) {
    addedHours = 4.0;
  }
  // 6-3. 振替3.75 (3.75h)
  else if (['振替3.75', '振3.75'].includes(rawType)) {
    const rawH = resolvedShift.hours ?? resolvedShift.details?.furikaeHours ?? resolvedShift.details?.duration ?? resolvedShift.details?.hours;
    const parsedH = (rawH !== undefined && rawH !== null && rawH !== '') ? parseFloat(String(rawH)) : null;
    addedHours = (parsedH !== null && !isNaN(parsedH) && parsedH > 0) ? parsedH : 3.75;
  }
  // 6-4. 振替3.5 (3.50h)
  else if (['振替3.5', '振3.5'].includes(rawType)) {
    addedHours = 3.5;
  }
  // 7. 振替＋時間休 (4.0h ＋ 登録された時間休の時間数)
  else if (rawType === '振替＋時間休') {
    const hrHours = Number(resolvedShift.details?.hourlyHours ?? resolvedShift.hourlyHours ?? (resolvedShift.hours && resolvedShift.hours > 4 ? resolvedShift.hours - 4 : 0));
    const validHr = (!isNaN(hrHours) && hrHours > 0) ? hrHours : 0;
    addedHours = 4.0 + validHr;
  }
  // 8. 特休＋時間休 (特休時間数 ＋ 時間休時間数)
  else if (rawType === '特休＋時間休') {
    const spHours = Number(resolvedShift.details?.specialHours ?? resolvedShift.specialHours ?? 0);
    const hrHours = Number(resolvedShift.details?.hourlyHours ?? resolvedShift.hourlyHours ?? 0);
    let h = 0;
    if (!isNaN(spHours) && !isNaN(hrHours) && (spHours > 0 || hrHours > 0)) {
      h = spHours + hrHours;
    } else if (resolvedShift.hours && !isNaN(Number(resolvedShift.hours)) && Number(resolvedShift.hours) > 0) {
      h = Number(resolvedShift.hours);
    } else {
      h = fullDayHours;
    }
    addedHours = h;
  }
  // 9. 平日の出張 (土日祝は除外。平日の出張のみ登録時間、終日は 常勤: 7.75h / 会計年度: 7.5h)
  else if (rawType === '出張') {
    if (dayType === 'weekday') {
      const rawH = resolvedShift.details?.duration ?? resolvedShift.hours ?? resolvedShift.duration ?? resolvedShift.details?.hours;
      const parsedH = (rawH !== undefined && rawH !== null && rawH !== '') ? parseFloat(String(rawH)) : null;
      let h = fullDayHours;
      if (parsedH !== null && !isNaN(parsedH) && parsedH > 0 && parsedH < fullDayHours) {
        h = parsedH;
      }
      addedHours = h;
    }
  }
  // 10. 午前休 / 午後休 (半休対応)
  else if (rawType === '午前休') {
    addedHours = 4.0;
  }
  else if (rawType === '午後休') {
    const h = isFiscal ? 3.5 : 3.75;
    addedHours = h;
  }

  return {
    hours: addedHours,
    rawType,
    resolvedShift,
  };
}

export interface WeekPeriod {
  weekIndex: number;
  startDate: Date;
  endDate: Date;
  startDateStr: string; // 'YYYY-MM-DD'
  endDateStr: string;   // 'YYYY-MM-DD'
  label: string;       // 例: '8/31(月) 〜 9/4(金)'
  days: string[];      // 平日5日間の 'YYYY-MM-DD' 配列 (月〜金)
}

/**
 * 選択された月において、その月に少なくとも1日以上の平日が含まれる週（月曜〜金曜の5日間）をすべて抽出します
 * 月またぎの週（例: 8/31(月)〜9/4(金)）も、1つの週（月〜金の5日間）として抽出します
 */
export function getWeekdayWeeksForMonth(year: number, month: number): WeekPeriod[] {
  const daysInMonth = new Date(year, month, 0).getDate();
  const mondayMap = new Map<string, Date>();

  for (let d = 1; d <= daysInMonth; d++) {
    const curDate = new Date(year, month - 1, d);
    const dow = curDate.getDay(); // 0: 日, 1: 月, 2: 火, 3: 水, 4: 木, 5: 金, 6: 土
    if (dow >= 1 && dow <= 5) {
      // 平日
      const offsetToMon = dow - 1; // 月曜日からの経過日数
      const monDate = new Date(year, month - 1, d - offsetToMon);
      const monKey = `${monDate.getFullYear()}-${String(monDate.getMonth() + 1).padStart(2, '0')}-${String(monDate.getDate()).padStart(2, '0')}`;
      if (!mondayMap.has(monKey)) {
        mondayMap.set(monKey, monDate);
      }
    }
  }

  const sortedMondayKeys = Array.from(mondayMap.keys()).sort();

  return sortedMondayKeys.map((monKey, idx) => {
    const monDate = mondayMap.get(monKey)!;
    const days: string[] = [];
    for (let i = 0; i < 5; i++) {
      const d = new Date(monDate.getFullYear(), monDate.getMonth(), monDate.getDate() + i);
      days.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    }

    const friDate = new Date(monDate.getFullYear(), monDate.getMonth(), monDate.getDate() + 4);
    const friKey = `${friDate.getFullYear()}-${String(friDate.getMonth() + 1).padStart(2, '0')}-${String(friDate.getDate()).padStart(2, '0')}`;

    const label = `${monDate.getMonth() + 1}/${monDate.getDate()}(月) 〜 ${friDate.getMonth() + 1}/${friDate.getDate()}(金)`;

    return {
      weekIndex: idx + 1,
      startDate: monDate,
      endDate: friDate,
      startDateStr: monKey,
      endDateStr: friKey,
      label,
      days,
    };
  });
}

export interface StaffWeeklyFloorItem {
  staffId: string;
  staffName: string;
  categoryName: string;
  placement: string;
  role: string;
  floor2Ratio: number;
  floor4Ratio: number;
  rawTotalHours: number;
  floor2Hours: number;
  floor4Hours: number;
  floor2HoursStr: string;
  floor4HoursStr: string;
  totalHoursStr: string;
  dayDetails: { date: string; hours: number; rawType: string }[];
}

export interface WeeklyFloorSummaryResult {
  weekIndex: number;
  label: string;
  startDateStr: string;
  endDateStr: string;
  days: string[];
  floor2Total: number;
  floor4Total: number;
  weekTotal: number;
  floor2TotalStr: string;
  floor4TotalStr: string;
  weekTotalStr: string;
  staffBreakdown: StaffWeeklyFloorItem[];
}

/**
 * 週別（平日5日間）フロア別（2Fスタッフ合計・4Fスタッフ合計）の「勤務を要しない時間」を集計します
 */
export function calculateWeeklyFloorNonWorkingHours(
  staffList: any[],
  allCalendarData: any[],
  year: number,
  month: number
): WeeklyFloorSummaryResult[] {
  if (!Array.isArray(staffList) || !Array.isArray(allCalendarData)) return [];

  const weeks = getWeekdayWeeksForMonth(year, month);
  const { rejectedIds } = getCalendarDataIndex(allCalendarData);

  // 対象スタッフと按分情報の判定（除外基準：事務、無効、入職前などを除外）
  const eligibleStaffWithAlloc = staffList
    .map(staff => {
      const alloc = getStaffFloorAllocation(staff);
      return { staff, alloc };
    })
    .filter(item => !item.alloc.isExcluded && (item.alloc.floor2Ratio > 0 || item.alloc.floor4Ratio > 0));

  return weeks.map(week => {
    let weekFloor2Total = 0;
    let weekFloor4Total = 0;
    const staffBreakdown: StaffWeeklyFloorItem[] = [];

    for (const { staff, alloc } of eligibleStaffWithAlloc) {
      let staffRawTotal = 0;
      const dayDetails: { date: string; hours: number; rawType: string }[] = [];

      for (const dayStr of week.days) {
        if (isDateBeforeHire(staff, dayStr)) continue;
        const { hours, rawType } = calculateStaffDailyNonWorkingHours(staff, allCalendarData, dayStr, rejectedIds);
        if (hours > 0) {
          staffRawTotal += hours;
          dayDetails.push({ date: dayStr, hours, rawType });
        }
      }

      if (staffRawTotal > 0) {
        const f2 = Math.round(staffRawTotal * alloc.floor2Ratio * 100) / 100;
        const f4 = Math.round(staffRawTotal * alloc.floor4Ratio * 100) / 100;
        weekFloor2Total += f2;
        weekFloor4Total += f4;

        staffBreakdown.push({
          staffId: String(staff.id || staff.email || staff.name),
          staffName: staff.name || '名称未設定',
          categoryName: alloc.categoryName,
          placement: staff.placement || staff.department || '-',
          role: staff.role || staff.position || '-',
          floor2Ratio: alloc.floor2Ratio,
          floor4Ratio: alloc.floor4Ratio,
          rawTotalHours: Math.round(staffRawTotal * 100) / 100,
          floor2Hours: f2,
          floor4Hours: f4,
          floor2HoursStr: formatNonWorkingHours(f2),
          floor4HoursStr: formatNonWorkingHours(f4),
          totalHoursStr: formatNonWorkingHours(staffRawTotal),
          dayDetails,
        });
      }
    }

    // スタッフの内訳を合計時間の多い順にソート
    staffBreakdown.sort((a, b) => b.rawTotalHours - a.rawTotalHours);

    const f2Rounded = Math.round(weekFloor2Total * 100) / 100;
    const f4Rounded = Math.round(weekFloor4Total * 100) / 100;
    const totalRounded = Math.round((f2Rounded + f4Rounded) * 100) / 100;

    return {
      weekIndex: week.weekIndex,
      label: week.label,
      startDateStr: week.startDateStr,
      endDateStr: week.endDateStr,
      days: week.days,
      floor2Total: f2Rounded,
      floor4Total: f4Rounded,
      weekTotal: totalRounded,
      floor2TotalStr: formatNonWorkingHours(f2Rounded),
      floor4TotalStr: formatNonWorkingHours(f4Rounded),
      weekTotalStr: formatNonWorkingHours(totalRounded),
      staffBreakdown,
    };
  });
}

/**
 * 休暇申請が許可されている未来の上限日（月末）を取得
 * 締め切り制限は持たず、前々月15日解禁ルールによる上限のみを返す
 * 
 * - 今日の日付が 15日未満: 翌月末日まで申請可能
 * - 今日の日付が 15日以降: 翌々月末日まで申請可能
 */
export function getLeaveApplicationMaxDate(baseDate: Date = new Date()): Date {
  const year = baseDate.getFullYear();
  const month = baseDate.getMonth(); // 0-indexed
  const day = baseDate.getDate();

  // 15日未満なら翌月末（month + 2 の 0日目）
  // 15日以降なら翌々月末（month + 3 の 0日目）
  const offset = day >= 15 ? 3 : 2;
  return new Date(year, month + offset, 0, 23, 59, 59, 999);
}

/**
 * 指定された日付が休暇申請の解禁範囲内（未来上限日以前）かどうかを判定
 * （締め切り制限なし、過去日はすべて許可）
 */
export function isLeaveApplicationDateAllowed(dateStrOrDate: string | Date, baseDate: Date = new Date()): boolean {
  if (!dateStrOrDate) return false;
  const maxDate = getLeaveApplicationMaxDate(baseDate);
  const targetDate = typeof dateStrOrDate === 'string' ? new Date(dateStrOrDate.replace(/-/g, '/')) : dateStrOrDate;
  const compareTarget = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 0, 0, 0);
  const compareMax = new Date(maxDate.getFullYear(), maxDate.getMonth(), maxDate.getDate(), 23, 59, 59, 999);
  return compareTarget.getTime() <= compareMax.getTime();
}






