/**
 * 共通の単一予定解決エンジン（Single Source of Truth）
 *
 * 全体カレンダー（CalendarScreen）と個人カレンダー（StaffScreen / StaffCalendarModal）
 * の双方が必ず同一のロジックで「あるスタッフ・ある日付の確定予定」を解決するための純粋関数群。
 *
 * 主な責務:
 * 1. スタッフ照合の完全統一（UUID / user_id / 旧ID移行救済 / 正規化名 / エイリアス / メールプレフィックス）
 * 2. ステータス除外・クロスチェックの統一（pending / rejected / deleted / superseded / cancelled の完全除外）
 * 3. 複数日連動申請（公休変更 / 休日出勤変更 / 休日出勤＋公休変更）の展開と月またぎ対応
 * 4. 決定論的な優先順位解決（手動確定 > 承認済み申請・展開 > 自動生成、同ランクは最新更新日時 > shifts由来 > 休暇優先 > ID辞書順）
 * 5. 種別・時間数・稼働/休暇カテゴリ（working / off）の完全統一
 */

import { getDayType, normalizeDateStr } from './dateUtils';
import { isAccountingYearStaff, parseHourlyLeaveHours } from './leaveUtils';
import { isDateBeforeHire } from './staffUtils';

export type ScheduleRecordSource = 'shift' | 'request' | 'request_expanded';

export interface StaffLookup {
  byId: Map<string, any>;
  byName: Map<string, any>;
  byEmailPrefix: Map<string, any>;
  sakumaUuid: string;
}

export interface ScheduleIndex {
  /** YYYY-MM-DD -> (canonicalStaffKey -> 正規化済み最優先レコード) */
  byDate: Map<string, Map<string, any>>;
  /** YYYY-MM -> (YYYY-MM-DD -> (canonicalStaffKey -> 正規化済み最優先レコード)) */
  byMonth: Map<string, Map<string, Map<string, any>>>;
  staffLookup: StaffLookup;
  excludedRequestIds: Set<string>;
}

export interface ResolvedStaffDaySchedule {
  dateStr: string;
  dayType: 'weekday' | 'sat' | 'sun' | 'holiday';
  staff: any;
  /** 解決された確定レコード（レコード不在のデフォルト日は null） */
  record: any | null;
  /** 正規化済みの確定種別（例: '出勤', '公休', '休日出勤', '年休', '時間休', '振替7.75' 等） */
  type: string;
  /** レコード上の生種別文字列 */
  rawType: string;
  customType?: string;
  tripTitle?: string;
  /** 解決済みの時間数（休暇・振替・出張等の時間数。通常出勤/公休は 0） */
  hours: number;
  /** 全体カレンダーの分類（'working' = 出勤者一覧 / 'off' = 休暇・休日一覧） */
  category: 'working' | 'off';
  /** レコード不在によるデフォルト推定（平日=出勤 / 土日祝=公休）か */
  isDefault: boolean;
  isManual: boolean;
  isHolidayWork: boolean;
  isFullDayLeave: boolean;
  isCustomWork: boolean;
  isAccountingYear: boolean;
  isHomeVisit: boolean;
  isAssistant: boolean;
  /** 振替＋時間休などの全日振替例外（オレンジ枠 振＋時 表示対象）か */
  isExceptionTransfer: boolean;
  /** 表示対象日が対象スタッフの入職日（hireDate）より前か */
  isBeforeHire: boolean;
  status: 'approved';
  requestId: string;
  details?: any;
}

// 過去のID移行救済マップ（requestUtils.ts と統一）
const LEGACY_STAFF_ID_MAP: Record<string, string> = {
  '70eb22b7-90a1-46b8-b120-0b9e67121e61': '902d91d7-3ae9-4b5e-8db3-a08f33c4ec7b', // 佐藤公貴
  '8b7acf55-bfae-4007-bada-86b06ce264a0': '0f2d8ce4-ccad-471c-9e29-bccec79b1b4e', // 藤森
  'b269fc7b-a386-41c8-b31b-b856a2ff560f': '0f2d8ce4-ccad-471c-9e29-bccec79b1b4e', // 藤森
};

// イニシャル・実名エイリアスマップ（leaveUtils.ts と統一）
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
  '南條': ['南條', '南条'],
};

const EXCLUDED_STATUS_SET = new Set([
  'pending', '申請中',
  'rejected', '却下',
  'deleted', '削除', 'removed',
  'superseded',
  'canceled', 'cancelled', 'キャンセル', '取り消し', '申請取消',
]);

const APPROVED_STATUS_SET = new Set(['approved', '承認']);

const BASE_WORK_TYPES = new Set(['出勤', '日勤', '休日出勤']);
const CUSTOM_WORK_TYPES = new Set(['特別出勤', 'カスタム']);
const FULL_DAY_FURIKAE_TYPES = new Set(['振替7.75', '振7.75', '振替7.5', '振7.5']);
const PARTIAL_FURIKAE_TYPES = new Set(['振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5']);
const FULL_DAY_OFF_TYPES = new Set([
  '公休', '年休', '有給休暇', '有休', '夏季休暇', '夏期休暇', '夏休',
  '特休', '全休', '休暇', '欠勤', '研修', '年給', '有給',
  '振替7.75', '振7.75', '振替7.5', '振7.5',
]);
const AUTO_ID_PREFIXES = ['auto-', 'af-', 'aw-', 'plan-', 'aw_'];

const DEFAULT_NOTE_EXCLUSIONS = new Set([
  '出張', '手動割当', '管理画面よりクイック変更', '管理画面より更新',
]);

/**
 * スタッフ名の正規化（空白・記号・公費除去、異体字統一、大文字化）
 */
export const normalizeScheduleStaffKey = (name?: string | null): string => {
  if (!name || typeof name !== 'string') return '';
  let n = name.replace(/[\s\u3000\t\n\r()（）/／・.\-_]/g, '').replace(/公費/g, '');
  n = n.replace(/條/g, '条').replace(/齊/g, '斉').replace(/齋/g, '斎');
  return n.toUpperCase();
};

/**
 * レコードIDから埋め込みUUIDを抽出（auto-UUID-... / m-UUID-... / レガシー5連UUID）
 */
export const extractUuidFromRecordId = (idStr?: string | null): string | null => {
  if (!idStr) return null;
  const s = String(idStr).trim();
  const parts = s.split('-');
  if (parts.length >= 6) {
    const candidate = parts.slice(1, 6).join('-');
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate)) {
      return candidate;
    }
  }
  if (parts.length === 5 && !s.includes('req-')) {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) {
      return s;
    }
  }
  return null;
};

const remapLegacyStaffId = (id: string): string => {
  const clean = String(id || '').trim();
  return LEGACY_STAFF_ID_MAP[clean] || clean;
};

/**
 * ローカルタイムゾーンで安全に YYYY-MM-DD を Date へ変換（UTC解釈による日付ズレ防止）
 */
export const parseLocalDate = (dateInput: Date | string): Date => {
  if (dateInput instanceof Date) {
    return new Date(dateInput.getFullYear(), dateInput.getMonth(), dateInput.getDate());
  }
  const norm = normalizeDateStr(dateInput);
  const parts = norm.split('-');
  if (parts.length === 3) {
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const d = parseInt(parts[2], 10);
    if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
      return new Date(y, m - 1, d);
    }
  }
  const fallback = new Date(String(dateInput).replace(/-/g, '/'));
  return isNaN(fallback.getTime()) ? new Date() : fallback;
};

/**
 * カレンダー確定表示から除外すべきステータスか判定
 */
export const isExcludedScheduleStatus = (status: any): boolean => {
  if (status === undefined || status === null) return false;
  const s = String(status).trim().toLowerCase();
  return EXCLUDED_STATUS_SET.has(s);
};

/**
 * 確定表示対象のレコードか判定（未承認 pending / 却下 rejected / 削除 deleted / 上書き superseded は完全除外）
 */
export const isConfirmedScheduleRecord = (rec: any): boolean => {
  if (!rec) return false;
  if (isExcludedScheduleStatus(rec.status) || isExcludedScheduleStatus(rec.details?.status)) {
    return false;
  }

  const st = String(rec.status || '').trim().toLowerCase();
  const detailSt = String(rec.details?.status || '').trim().toLowerCase();
  if (APPROVED_STATUS_SET.has(st) || APPROVED_STATUS_SET.has(detailSt)) {
    return true;
  }
  if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) {
    return true;
  }
  return false;
};

/**
 * 吉田のゴーストデータ（2026-06-11 / 2026-07-01 の 3.75h 時間休）か判定
 */
export const isYoshidaGhostRecord = (rec: any, dateKey?: string): boolean => {
  if (!rec) return false;
  const d = dateKey || normalizeDateStr(rec.date);
  if (d !== '2026-06-11' && d !== '2026-07-01') return false;
  const sId = String(rec.staff_id || rec.staffId || rec.userId || rec.user_id || '').trim();
  const sName = String(rec.staff_name || rec.staffName || '').trim();
  const isYoshida = sId === 'f003cc8e-2e9a-4cb0-8e1f-5c0bb03d024e' || sName === '吉田';
  if (!isYoshida) return false;
  const rawH = rec.hours ?? rec.partialLeaveHours ?? rec.leaveHours ?? rec.details?.partialLeaveHours ?? rec.details?.duration ?? rec.details?.hours;
  const rType = String(rec.type || '').trim();
  return parseFloat(String(rawH)) === 3.75 && rType !== '振替3.75' && rType !== '振3.75';
};

/**
 * スタッフ名簿から O(1) ルックアップ辞書を構築
 */
export const buildStaffLookup = (staffList?: any[]): StaffLookup => {
  const byId = new Map<string, any>();
  const byName = new Map<string, any>();
  const byEmailPrefix = new Map<string, any>();
  let sakumaUuid = '';

  const safeList = Array.isArray(staffList) ? staffList : [];
  for (let i = 0; i < safeList.length; i++) {
    const s = safeList[i];
    if (!s) continue;

    const ids = [s.id, s.userId, s.user_id, s.staff_id, s.staffId].filter(Boolean);
    ids.forEach((idVal: any) => {
      const clean = remapLegacyStaffId(String(idVal));
      if (clean) byId.set(clean, s);
    });

    if (s.name) {
      const norm = normalizeScheduleStaffKey(s.name);
      if (norm && !byName.has(norm)) {
        byName.set(norm, s);
      }
      if (!sakumaUuid && String(s.name).replace(/\s/g, '').includes('佐久間')) {
        sakumaUuid = String(s.id || '');
      }

      // エイリアス双方向登録（SA <-> 佐久間 等）
      const rawNameTrim = String(s.name).trim();
      for (const [aliasKey, aliasList] of Object.entries(STAFF_ALIASES)) {
        const matched =
          normalizeScheduleStaffKey(aliasKey) === norm ||
          aliasList.some(a => normalizeScheduleStaffKey(a) === norm || rawNameTrim === a);
        if (matched) {
          aliasList.forEach(a => {
            const na = normalizeScheduleStaffKey(a);
            if (na && !byName.has(na)) byName.set(na, s);
          });
          const nk = normalizeScheduleStaffKey(aliasKey);
          if (nk && !byName.has(nk)) byName.set(nk, s);
        }
      }
    }

    if (s.email && typeof s.email === 'string' && s.email.includes('@')) {
      const prefix = normalizeScheduleStaffKey(s.email.split('@')[0]);
      if (prefix && !byEmailPrefix.has(prefix)) {
        byEmailPrefix.set(prefix, s);
      }
    }
  }

  return { byId, byName, byEmailPrefix, sakumaUuid };
};

/**
 * スタッフオブジェクトから正規の照合キーを取得
 */
export const getCanonicalStaffKeyForStaff = (staff: any): string => {
  if (!staff) return '';
  const rawId = remapLegacyStaffId(String(staff.id || staff.staff_id || staff.staffId || staff.user_id || staff.userId || '').trim());
  if (rawId) return rawId;
  const sName = normalizeScheduleStaffKey(staff.name || '');
  return sName ? `name_${sName}` : '';
};

/**
 * レコードから正規スタッフおよび正規スタッフキーを解決
 * 優先度: 1. UUID/user_id一致 -> 2. 正規化名・エイリアス一致 -> 3. メールプレフィックス一致
 */
export const resolveStaffForRecord = (
  rec: any,
  lookup: StaffLookup
): { staffEntry: any | null; canonicalKey: string; normalizedName: string } => {
  const extractedId = extractUuidFromRecordId(rec?.id);
  const rawIdCandidate = String(rec?.staff_id || rec?.staffId || rec?.user_id || rec?.userId || extractedId || '').trim();
  const mappedId = rawIdCandidate ? remapLegacyStaffId(rawIdCandidate) : '';
  const sName = normalizeScheduleStaffKey(rec?.staffName || rec?.staff_name || rec?.name || '');

  const staffEntry =
    (mappedId ? lookup.byId.get(mappedId) : null) ||
    (sName ? lookup.byName.get(sName) : null) ||
    (sName ? lookup.byEmailPrefix.get(sName) : null) ||
    null;

  if (staffEntry) {
    const canonicalKey = getCanonicalStaffKeyForStaff(staffEntry);
    return { staffEntry, canonicalKey, normalizedName: normalizeScheduleStaffKey(staffEntry.name || '') || sName };
  }

  const fallbackKey = mappedId || (sName ? `name_${sName}` : '');
  return { staffEntry: null, canonicalKey: fallbackKey, normalizedName: sName };
};

/**
 * 手動確定かどうかの判定（全画面共通）
 */
export const isManualScheduleEntry = (rec: any): boolean => {
  if (!rec) return false;
  if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) return true;
  if (rec.is_manual === false || rec.isManual === false || rec.details?.isManual === false || rec.details?.isAuto === true) return false;
  const idStr = String(rec.id || '');
  return idStr.startsWith('m-') || idStr.startsWith('manual-') || idStr.startsWith('req-');
};

const isAutoGeneratedEntry = (rec: any): boolean => {
  if (!rec) return false;
  if (rec.details?.isAuto === true) return true;
  const idStr = String(rec.id || '');
  return AUTO_ID_PREFIXES.some(p => idStr.startsWith(p));
};

/**
 * 優先度ランク:
 * 3: 手動確定（管理者による手動設定 / 承認時に shifts へ確定反映されたレコード）
 * 2: 承認済み申請 / 複数日連動申請からの展開レコード
 * 1: 自動生成シフト
 */
const getPriorityRank = (rec: any, source: ScheduleRecordSource): number => {
  if (source === 'request_expanded') return 2;
  if (isManualScheduleEntry(rec)) return 3;
  if (isAutoGeneratedEntry(rec)) return 1;

  // スタッフ提出→承認済みの休暇申請（onSubmitRequest は is_manual: false で保存される）
  const rType = String(rec?.type || '').trim();
  const isBaseAuto = BASE_WORK_TYPES.has(rType) || rType === '公休';
  if (source === 'request' && !isBaseAuto && isConfirmedScheduleRecord(rec)) {
    return 2;
  }
  return 1;
};

const getRecordTimestamp = (rec: any): number => {
  if (!rec) return 0;
  const t = rec.updatedAt || rec.details?.updatedAt || rec.updated_at || rec.createdAt || rec.created_at || 0;
  if (typeof t === 'number') return isNaN(t) ? 0 : t;
  if (typeof t === 'string') {
    const ms = new Date(t).getTime();
    return isNaN(ms) ? 0 : ms;
  }
  return 0;
};

const isNonBaseWorkType = (rec: any): boolean => {
  const t = String(rec?.type || '').trim();
  return !BASE_WORK_TYPES.has(t);
};

/**
 * 同一スタッフ・同一日付の2レコードから、決定論的に最優先レコードを選択
 * （配列の順序に一切依存せず、どの画面から呼んでも100%同一の結果になる）
 */
const pickHigherPriorityRecord = (candidate: any, existing: any): any => {
  if (!existing) return candidate;
  if (!candidate) return existing;

  const candSource: ScheduleRecordSource = candidate._scheduleSource || 'request';
  const existSource: ScheduleRecordSource = existing._scheduleSource || 'request';

  const candRank = getPriorityRank(candidate, candSource);
  const existRank = getPriorityRank(existing, existSource);

  if (candRank !== existRank) {
    return candRank > existRank ? candidate : existing;
  }

  // 同ランク同士（Rank 3 同士、または Rank 2 同士）
  if (candRank >= 2) {
    const candTime = getRecordTimestamp(candidate);
    const existTime = getRecordTimestamp(existing);
    if (candTime !== existTime) {
      return candTime > existTime ? candidate : existing;
    }

    // タイムスタンプ完全一致時の決定論的タイブレーク:
    // 1. shifts テーブル由来の確定レコードを優先
    const sourceWeight = (s: ScheduleRecordSource) => (s === 'shift' ? 3 : s === 'request' ? 2 : 1);
    if (sourceWeight(candSource) !== sourceWeight(existSource)) {
      return sourceWeight(candSource) > sourceWeight(existSource) ? candidate : existing;
    }

    // 2. 休暇/特殊種別を基本出勤より優先
    const candNonBase = isNonBaseWorkType(candidate);
    const existNonBase = isNonBaseWorkType(existing);
    if (candNonBase !== existNonBase) {
      return candNonBase ? candidate : existing;
    }

    // 3. ID の辞書順で完全に決定論化
    const candId = String(candidate.id || '');
    const existId = String(existing.id || '');
    return candId >= existId ? candidate : existing;
  }

  // Rank 1 同士（自動生成シフト同士）: 非出勤（公休・休暇系）を優先
  const candNonBase = isNonBaseWorkType(candidate);
  const existNonBase = isNonBaseWorkType(existing);
  if (candNonBase !== existNonBase) {
    return candNonBase ? candidate : existing;
  }
  const candTime = getRecordTimestamp(candidate);
  const existTime = getRecordTimestamp(existing);
  if (candTime !== existTime) {
    return candTime > existTime ? candidate : existing;
  }
  return String(candidate.id || '') >= String(existing.id || '') ? candidate : existing;
};

/**
 * 複数日連動申請（公休変更・休日出勤変更・休日出勤＋公休変更）の展開対象日付一覧を取得
 * （削除・却下時の関連シフト全削除にも共通利用可能）
 */
export const getRelatedDatesForRequest = (req: any): string[] => {
  if (!req) return [];
  const dates = new Set<string>();
  const add = (d?: string) => {
    const norm = normalizeDateStr(d);
    if (norm && /^\d{4}-\d{2}-\d{2}$/.test(norm)) dates.add(norm);
  };

  const rType = String(req.type || '').trim();
  if (rType === '公休変更' || rType === '休日出勤変更') {
    add(req.details?.originalDate || req.originalDate || req.old_date);
    add(req.details?.targetDate || req.targetDate || req.new_date || req.date);
  } else if (rType === '休日出勤＋公休変更') {
    add(req.details?.workOriginalDate || req.workOriginalDate);
    add(req.details?.workTargetDate || req.workTargetDate);
    add(req.details?.offOriginalDate || req.offOriginalDate);
    add(req.details?.offTargetDate || req.offTargetDate);
  }
  add(req.date);
  return Array.from(dates);
};

/**
 * 承認済みの複数日連動申請を各日付の仮想シフトレコードへ展開
 * （requestApi.ts の approveShiftRequest と100%同一の変換仕様）
 */
const expandMultiDayRequest = (req: any): any[] | null => {
  const rType = String(req?.type || '').trim();
  if (rType !== '公休変更' && rType !== '休日出勤変更' && rType !== '休日出勤＋公休変更') {
    return null;
  }

  const expanded: any[] = [];
  const pushVirtual = (rawDate: string | undefined, resolvedType: string, note: string) => {
    const d = normalizeDateStr(rawDate);
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    expanded.push({
      ...req,
      date: d,
      type: resolvedType,
      hours: null,
      details: {
        ...(req.details || {}),
        note: req.details?.note || note,
        expandedFromType: rType,
        sourceRequestId: req.id,
      },
      _scheduleSource: 'request_expanded' as ScheduleRecordSource,
    });
  };

  if (rType === '公休変更') {
    const originalDate = req.details?.originalDate || req.originalDate || req.old_date;
    const targetDate = req.details?.targetDate || req.targetDate || req.new_date || req.date;
    pushVirtual(originalDate, '出勤', '公休変更に伴う出勤化');
    pushVirtual(targetDate, '公休', '公休変更に伴う公休化');
  } else if (rType === '休日出勤変更') {
    const originalDate = req.details?.originalDate || req.originalDate || req.old_date;
    const targetDate = req.details?.targetDate || req.targetDate || req.new_date || req.date;
    pushVirtual(originalDate, '公休', '休日出勤変更に伴う公休化');
    pushVirtual(targetDate, '休日出勤', '休日出勤変更に伴う休出化');
  } else if (rType === '休日出勤＋公休変更') {
    const workOriginalDate = req.details?.workOriginalDate || req.workOriginalDate;
    const workTargetDate = req.details?.workTargetDate || req.workTargetDate;
    const offOriginalDate = req.details?.offOriginalDate || req.offOriginalDate;
    const offTargetDate = req.details?.offTargetDate || req.offTargetDate;
    pushVirtual(workOriginalDate, '公休', '休日出勤＋公休変更（元休出→公休）');
    pushVirtual(workTargetDate, '休日出勤', '休日出勤＋公休変更（新休出→休日出勤）');
    pushVirtual(offOriginalDate, '出勤', '休日出勤＋公休変更（元公休→出勤）');
    pushVirtual(offTargetDate, '公休', '休日出勤＋公休変更（新公休→公休）');
  }

  return expanded;
};

/**
 * requests / shifts / staffList から共通の予定インデックスを構築（O(N)）
 * 全体カレンダー・個人カレンダーの両方がこの同一インデックスを参照する。
 */
export const createScheduleIndex = (
  requests?: any[],
  shifts?: any[],
  staffList?: any[]
): ScheduleIndex => {
  const staffLookup = buildStaffLookup(staffList);
  const excludedRequestIds = new Set<string>();

  const reqList = Array.isArray(requests) ? requests : [];
  const shiftList = Array.isArray(shifts) ? shifts : [];

  // 1. requests 側から除外対象ID（pending/rejected/deleted/superseded/cancelled）をすべて収集
  for (let i = 0; i < reqList.length; i++) {
    const r = reqList[i];
    if (!r) continue;
    if (isExcludedScheduleStatus(r.status) || isExcludedScheduleStatus(r.details?.status)) {
      const cleanId = String(r.id || '').replace(/['"]/g, '').trim();
      if (cleanId) excludedRequestIds.add(cleanId);
    }
  }

  const byDate = new Map<string, Map<string, any>>();
  const byMonth = new Map<string, Map<string, Map<string, any>>>();

  const registerRecord = (rec: any, source: ScheduleRecordSource) => {
    if (!rec || !rec.date) return;
    const dateKey = normalizeDateStr(rec.date);
    if (!dateKey || dateKey.length < 7) return;

    if (isYoshidaGhostRecord(rec, dateKey)) return;

    const { staffEntry, canonicalKey } = resolveStaffForRecord(rec, staffLookup);
    if (!canonicalKey) return;

    const normalizedRec = {
      ...rec,
      date: dateKey,
      type: rec.type === '日勤' ? '出勤' : rec.type,
      staff_id: staffEntry?.id || rec.staff_id || rec.staffId || canonicalKey,
      staffId: staffEntry?.id || rec.staffId || rec.staff_id || canonicalKey,
      staffName: staffEntry?.name || rec.staffName || rec.staff_name || '',
      staff_name: staffEntry?.name || rec.staff_name || rec.staffName || '',
      _scheduleSource: source,
    };

    let dayMap = byDate.get(dateKey);
    if (!dayMap) {
      dayMap = new Map<string, any>();
      byDate.set(dateKey, dayMap);
    }

    const existing = dayMap.get(canonicalKey);
    const winner = pickHigherPriorityRecord(normalizedRec, existing);
    if (winner !== existing) {
      dayMap.set(canonicalKey, winner);
    }

    const ym = dateKey.slice(0, 7);
    let monthMap = byMonth.get(ym);
    if (!monthMap) {
      monthMap = new Map<string, Map<string, any>>();
      byMonth.set(ym, monthMap);
    }
    if (!monthMap.has(dateKey)) {
      monthMap.set(dateKey, dayMap);
    }
  };

  // 2. requests の取り込み（確定済みのみ・複数日連動申請は展開して各日付へ配置）
  for (let i = 0; i < reqList.length; i++) {
    const r = reqList[i];
    if (!r) continue;
    const cleanId = String(r.id || '').replace(/['"]/g, '').trim();
    if (cleanId && excludedRequestIds.has(cleanId)) continue;
    if (!isConfirmedScheduleRecord(r)) continue;

    const expanded = expandMultiDayRequest(r);
    if (expanded) {
      for (let j = 0; j < expanded.length; j++) {
        registerRecord(expanded[j], 'request_expanded');
      }
    } else {
      registerRecord(r, 'request');
    }
  }

  // 3. shifts の取り込み（確定済み・除外IDクロスチェック通過のみ）
  for (let i = 0; i < shiftList.length; i++) {
    const s = shiftList[i];
    if (!s) continue;
    const cleanId = String(s.id || '').replace(/['"]/g, '').trim();
    const linkedReqId = String(s.requestId || s.request_id || s.details?.sourceRequestId || '').replace(/['"]/g, '').trim();
    if ((cleanId && excludedRequestIds.has(cleanId)) || (linkedReqId && excludedRequestIds.has(linkedReqId))) {
      continue;
    }
    if (!isConfirmedScheduleRecord(s)) continue;

    // 仮に shifts テーブルに生の複数日種別が混入していても展開して整合性を保つ
    const expanded = expandMultiDayRequest(s);
    if (expanded) {
      for (let j = 0; j < expanded.length; j++) {
        registerRecord({ ...expanded[j], _scheduleSource: 'shift' }, 'shift');
      }
    } else {
      registerRecord(s, 'shift');
    }
  }

  return { byDate, byMonth, staffLookup, excludedRequestIds };
};

/**
 * 確定レコードの時間数を統一ルールで算出（常勤 7.75h / 会計年度・助手 7.5h）
 */
export const resolveRecordHours = (rec: any, staff?: any): number => {
  if (!rec) return 0;
  if (isYoshidaGhostRecord(rec)) return 0;

  const isFiscal = isAccountingYearStaff(staff);
  const fullDayHours = isFiscal ? 7.5 : 7.75;
  const rType = String(rec.type || rec.shiftType || '').trim();

  // 出勤・カスタム・公休は時間計算なし
  if (BASE_WORK_TYPES.has(rType) || rType === '公休') return 0;
  if (
    rType !== '出張' &&
    (CUSTOM_WORK_TYPES.has(rType) || rec.customType || rec.details?.customType || rec.details?.isCustomWork)
  ) {
    return 0;
  }

  // 固定振替種別
  if (rType === '振替7.75' || rType === '振7.75') return 7.75;
  if (rType === '振替7.5' || rType === '振7.5') return 7.5;
  if (rType === '振替4' || rType === '振4') return 4.0;
  if (rType === '振替3.75' || rType === '振3.75') return 3.75;
  if (rType === '振替3.5' || rType === '振3.5') return 3.5;

  // 振替＋時間休
  if (rType === '振替＋時間休') {
    const hr = Number(rec.details?.hourlyHours ?? rec.hourlyHours ?? (rec.hours && rec.hours > 4 ? rec.hours - 4 : 0));
    if (!isNaN(hr) && hr > 0) {
      return Math.round((4.0 + hr) * 100) / 100;
    }
    return fullDayHours;
  }

  // 特休＋時間休
  if (rType === '特休＋時間休') {
    const sp = Number(rec.details?.specialHours ?? rec.specialHours ?? 0);
    const hr = Number(rec.details?.hourlyHours ?? rec.hourlyHours ?? 0);
    if (!isNaN(sp) && !isNaN(hr) && (sp > 0 || hr > 0)) {
      return Math.round((sp + hr) * 100) / 100;
    }
  }

  // 時間休
  if (rType === '時間休' || rType === '時間給' || rType === '時間給2') {
    return parseHourlyLeaveHours(rec);
  }

  // 出張
  if (rType === '出張') {
    const raw = rec.hours ?? rec.details?.duration ?? rec.details?.hours;
    const parsed = parseFloat(String(raw));
    if (raw !== undefined && raw !== null && raw !== '' && !isNaN(parsed) && parsed > 0) {
      return parsed;
    }
    return fullDayHours;
  }

  // 午前休 / 午後休
  if (rType === '午前休') return 4.0;
  if (rType === '午後休') return isFiscal ? 3.5 : 3.75;

  // 特休・その他
  const rawH = rec.hours ?? rec.partialLeaveHours ?? rec.leaveHours ?? rec.details?.partialLeaveHours ?? rec.details?.duration ?? rec.details?.hours;
  const parsedH = parseFloat(String(rawH));
  if (rawH !== undefined && rawH !== null && rawH !== '' && !isNaN(parsedH)) {
    if (parsedH === 0 && FULL_DAY_OFF_TYPES.has(rType)) return fullDayHours;
    return parsedH;
  }

  if (FULL_DAY_OFF_TYPES.has(rType)) return fullDayHours;
  return 0;
};

/**
 * 出張タイトルの抽出（共通）
 */
export const extractTripTitle = (rec: any): string => {
  if (!rec) return '';
  const direct = rec.customTitle || rec.customType || rec.details?.customTitle || rec.details?.customType;
  if (direct && String(direct).trim()) return String(direct).trim();
  const note = String(rec.details?.note || '').trim();
  if (note && !DEFAULT_NOTE_EXCLUSIONS.has(note)) return note;
  return '';
};

/**
 * インデックスから指定スタッフ・指定日の確定レコードを取得
 */
export const lookupStaffDayRecord = (
  staff: any,
  dateStr: string,
  index: ScheduleIndex
): any | null => {
  if (!staff || !dateStr || !index) return null;
  const dayMap = index.byDate.get(dateStr);
  if (!dayMap || dayMap.size === 0) return null;

  // 1. 正規スタッフキー（staff.id）で O(1) 検索
  const canonicalKey = getCanonicalStaffKeyForStaff(staff);
  if (canonicalKey) {
    const exact = dayMap.get(canonicalKey);
    if (exact) return exact;
  }

  // 2. フォールバック（staffList に含まれない一時的な staff オブジェクト向け）
  const altIds = [staff.user_id, staff.userId, staff.staff_id, staff.staffId].filter(Boolean);
  for (let i = 0; i < altIds.length; i++) {
    const mapped = remapLegacyStaffId(String(altIds[i]));
    const found = dayMap.get(mapped);
    if (found) return found;
  }
  const normName = normalizeScheduleStaffKey(staff.name || '');
  if (normName) {
    const byName = dayMap.get(`name_${normName}`);
    if (byName) return byName;
  }
  return null;
};

/**
 * 【Single Source of Truth】
 * あるスタッフ・ある日付の「最終的な確定予定」を解決する純粋関数。
 * 全体カレンダー・個人カレンダー・個人別月次統計・個人別印刷のすべてが本関数のみを参照する。
 */
export const resolveStaffDaySchedule = (
  staff: any,
  dateInput: Date | string,
  indexOrData: ScheduleIndex | { requests?: any[]; shifts?: any[]; staffList?: any[] }
): ResolvedStaffDaySchedule => {
  const localDate = parseLocalDate(dateInput);
  const dateStr = normalizeDateStr(localDate);
  const dayType = getDayType(localDate);

  const index: ScheduleIndex =
    indexOrData && 'byDate' in indexOrData && indexOrData.byDate instanceof Map
      ? (indexOrData as ScheduleIndex)
      : createScheduleIndex(
          (indexOrData as any)?.requests,
          (indexOrData as any)?.shifts,
          (indexOrData as any)?.staffList || (staff ? [staff] : [])
        );

  const jobType = staff?.jobType || staff?.profession || '';
  const placement = staff?.placement || '';
  const role = staff?.role || staff?.position || '';
  const isHomeVisit = placement === '訪問' || placement === '訪問リハ' || role === '訪問リハ';
  const isAssistant = jobType === '助手' || role === '助手';
  const isAccountingYear = isAccountingYearStaff(staff);
  const fullDayHours = isAccountingYear ? 7.5 : 7.75;
  const isBeforeHire = isDateBeforeHire(staff, dateStr);

  const rec = lookupStaffDayRecord(staff, dateStr, index);

  // レコードが存在しない場合：入職日前は「入職前」、それ以外は平日=出勤 / 土日祝=公休
  if (!rec) {
    if (isBeforeHire) {
      return {
        dateStr,
        dayType,
        staff,
        record: null,
        type: '入職前',
        rawType: '入職前',
        hours: 0,
        category: 'off',
        isDefault: true,
        isManual: false,
        isHolidayWork: false,
        isFullDayLeave: true,
        isCustomWork: false,
        isAccountingYear,
        isHomeVisit,
        isAssistant,
        isExceptionTransfer: false,
        isBeforeHire: true,
        status: 'approved',
        requestId: `prehire-${staff?.id || ''}`,
      };
    }

    const isWeekday = dayType === 'weekday';
    return {
      dateStr,
      dayType,
      staff,
      record: null,
      type: isWeekday ? '出勤' : '公休',
      rawType: isWeekday ? '出勤' : '公休',
      hours: 0,
      category: isWeekday ? 'working' : 'off',
      isDefault: true,
      isManual: false,
      isHolidayWork: false,
      isFullDayLeave: !isWeekday,
      isCustomWork: false,
      isAccountingYear,
      isHomeVisit,
      isAssistant,
      isExceptionTransfer: false,
      isBeforeHire: false,
      status: 'approved',
      requestId: `auto-${staff?.id || ''}`,
    };
  }

  const rawType = String(rec.type || rec.shiftType || '').trim();
  const normalizedType = rawType === '日勤' ? '出勤' : rawType;
  const isTrip = normalizedType === '出張';
  const customType = !isTrip
    ? (rec.customType || rec.details?.customType || (normalizedType === '特別出勤' ? '特別出勤' : undefined))
    : undefined;
  const tripTitle = isTrip ? extractTripTitle(rec) : undefined;
  const isCustomWork = !isTrip && (CUSTOM_WORK_TYPES.has(normalizedType) || !!customType || !!rec.details?.isCustomWork);
  const hours = resolveRecordHours(rec, staff);
  const isManual = isManualScheduleEntry(rec);

  // 振替＋時間休 および 時間指定なしの単独振替（振替 / 振休）は全日休み例外扱い
  const isTransferGeneric =
    (normalizedType.includes('振替') || normalizedType.includes('振休')) &&
    !FULL_DAY_FURIKAE_TYPES.has(normalizedType) &&
    !PARTIAL_FURIKAE_TYPES.has(normalizedType);

  const isExceptionTransfer =
    normalizedType === '振替＋時間休' ||
    (isTransferGeneric && (hours >= fullDayHours || hours === 0));

  // working / off の確定分類
  let category: 'working' | 'off';
  let isFullDayLeave = false;

  if (BASE_WORK_TYPES.has(normalizedType) || isCustomWork) {
    category = 'working';
    isFullDayLeave = false;
  } else if (normalizedType === '公休') {
    category = 'off';
    isFullDayLeave = true;
  } else if (FULL_DAY_FURIKAE_TYPES.has(normalizedType) || isExceptionTransfer) {
    category = 'off';
    isFullDayLeave = true;
  } else if (PARTIAL_FURIKAE_TYPES.has(normalizedType) || normalizedType === '午前休' || normalizedType === '午後休') {
    category = 'working';
    isFullDayLeave = false;
  } else if (isTrip) {
    isFullDayLeave = hours >= fullDayHours;
    category = isFullDayLeave ? 'off' : 'working';
  } else if (normalizedType === '時間休' || normalizedType === '時間給' || normalizedType === '時間給2' || normalizedType === '特休＋時間休') {
    isFullDayLeave = hours >= fullDayHours;
    category = isFullDayLeave ? 'off' : 'working';
  } else if (normalizedType === '特休') {
    isFullDayLeave = hours >= fullDayHours || hours === 0;
    category = isFullDayLeave ? 'off' : 'working';
  } else if (FULL_DAY_OFF_TYPES.has(normalizedType) || hours >= fullDayHours) {
    category = 'off';
    isFullDayLeave = true;
  } else if (normalizedType.includes('振') || normalizedType.includes('時')) {
    category = 'working';
    isFullDayLeave = false;
  } else {
    category = 'off';
    isFullDayLeave = true;
  }

  const isHolidayWork =
    category === 'working' &&
    (normalizedType === '休日出勤' ||
      !!rec.isHolidayWork ||
      !!rec.details?.isHolidayWork ||
      dayType !== 'weekday');

  return {
    dateStr,
    dayType,
    staff,
    record: rec,
    type: normalizedType,
    rawType,
    customType,
    tripTitle,
    hours,
    category,
    isDefault: false,
    isManual,
    isHolidayWork,
    isFullDayLeave,
    isCustomWork,
    isAccountingYear,
    isHomeVisit,
    isAssistant,
    isExceptionTransfer,
    isBeforeHire,
    status: 'approved',
    requestId: String(rec.id || `auto-${staff?.id || ''}`),
    details: rec.details,
  };
};
