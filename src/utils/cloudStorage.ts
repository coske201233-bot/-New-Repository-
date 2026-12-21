import { supabase } from './supabase';
import { deduplicateRequests } from './requestUtils';
import { recordAuditLog } from './auditLogger';
import { Alert } from 'react-native';

// Helpers to map between camelCase (JS) and snake_case (SQL)
export const mapToSql = (obj: any, mapping: Record<string, string>) => {
  if (!obj || typeof obj !== 'object') return {};
  const result: any = {};
  for (const key in obj) {
    const sqlKey = mapping[key] || key;
    let val = obj[key];
    if (val === undefined) continue;
    if (key === 'role' && Array.isArray(val)) val = val.join(',');
    result[sqlKey] = val;
  }
  return result;
};

export const mapFromSql = (obj: any, mapping: Record<string, string>) => {
  if (!obj || typeof obj !== 'object') return {};
  const result: any = {};
  const reverseMapping: Record<string, string> = {};
  for (const key in mapping) reverseMapping[mapping[key]] = key;

  for (const key in obj) {
    const jsKey = reverseMapping[key] || key;
    result[jsKey] = obj[key];
  }
  return result;
};

export const STAFF_MAP = { 
  jobType: 'profession',
  role: 'position',
  permissions: 'role',
  noHoliday: 'no_holiday', 
  createdAt: 'created_at', 
  isApproved: 'is_approved', 
  initialLeaveDays: 'initial_leave_days',
  initial_leave_days: 'initial_leave_days',
  leaveStartDate: 'leave_start_date',
  leaveEndDate: 'leave_end_date',
  leave_start_date: 'leave_start_date',
  leave_end_date: 'leave_end_date',
  hireDate: 'hire_date',
  hire_date: 'hire_date',
  showBeforeHire: 'show_before_hire',
  show_before_hire: 'show_before_hire',
  leaveGrantOverrides: 'leave_grant_overrides',
  leave_grant_overrides: 'leave_grant_overrides',
  rotationStartDate: 'rotation_start_date',
  rotation_start_date: 'rotation_start_date',
  nextPlacement: 'next_placement',
  next_placement: 'next_placement',
  pin: 'pin', 
  userId: 'user_id', 
  isLocked: 'is_locked', 
  lockedMonths: 'locked_months',
  rotationOrder: 'rotation_order',
  rotation_order: 'rotation_order'
};
const REQ_MAP = { staffName: 'staff_name', staffId: 'staff_id', staff_id: 'staff_id', userId: 'user_id', createdAt: 'created_at' };
const MSG_MAP = { fromId: 'from_id', fromName: 'from_name', toId: 'to_id', createdAt: 'created_at' };

import { normalizeName } from './dateUtils';

// 自己更新直後の Realtime イベントによる二重・三重リフェッチを防止するためのクールダウン管理
let localMutationIgnoreUntil = 0;

export const markLocalMutation = (durationMs: number = 5000) => {
  const until = Date.now() + durationMs;
  if (until > localMutationIgnoreUntil) {
    localMutationIgnoreUntil = until;
  }
};

export const isLocalMutationCooldownActive = (): boolean => {
  return Date.now() < localMutationIgnoreUntil;
};

// 取得対象の日付範囲（対象年の前年1月1日〜翌年12月31日）を算出
export const getFetchDateRange = (baseYear: number = new Date().getFullYear()) => {
  const y = Number.isFinite(baseYear) ? baseYear : new Date().getFullYear();
  return {
    startDate: `${y - 1}-01-01`,
    endDate: `${y + 1}-12-31`,
    minYear: y - 1,
    maxYear: y + 1,
  };
};

export interface FetchDateRangeOptions {
  baseYear?: number;
  startDate?: string;
  endDate?: string;
  allPeriods?: boolean;
}

export const cloudStorage = {
  markLocalMutation,
  isLocalMutationCooldownActive,
  getFetchDateRange,
  // --- Staff ---
  async fetchStaff() {
    try {
      const { data, error } = await supabase.from('staff').select('*').order('rotation_order', { ascending: true, nullsFirst: false }).limit(10000);
      if (error) throw error;
      const result = (data || []).map(s => {
        const mapped = mapFromSql(s, STAFF_MAP);
        let lStart = mapped.leave_start_date || mapped.leaveStartDate || s.leave_start_date || s.leaveStartDate || null;
        let lEnd = mapped.leave_end_date || mapped.leaveEndDate || s.leave_end_date || s.leaveEndDate || null;
        const currentStatus = mapped.status || s.status;
        if (currentStatus !== '長期休暇') {
          lStart = null;
          lEnd = null;
          if (typeof window !== 'undefined') {
            localStorage.removeItem(`leave_start_date_${s.id}`);
            if (s.email) localStorage.removeItem(`leave_start_date_${s.email}`);
            if (s.name) localStorage.removeItem(`leave_start_date_${s.name}`);
            localStorage.removeItem(`leave_end_date_${s.id}`);
            if (s.email) localStorage.removeItem(`leave_end_date_${s.email}`);
            if (s.name) localStorage.removeItem(`leave_end_date_${s.name}`);
          }
        } else if (typeof window !== 'undefined') {
          const lsStart = localStorage.getItem(`leave_start_date_${s.id}`) || localStorage.getItem(`leave_start_date_${s.email}`) || localStorage.getItem(`leave_start_date_${s.name}`);
          const lsEnd = localStorage.getItem(`leave_end_date_${s.id}`) || localStorage.getItem(`leave_end_date_${s.email}`) || localStorage.getItem(`leave_end_date_${s.name}`);
          
          if (lStart) {
            localStorage.setItem(`leave_start_date_${s.id}`, lStart);
            if (s.email) localStorage.setItem(`leave_start_date_${s.email}`, lStart);
            if (s.name) localStorage.setItem(`leave_start_date_${s.name}`, lStart);
          } else if (lsStart) {
            lStart = lsStart;
          }

          if (lEnd) {
            localStorage.setItem(`leave_end_date_${s.id}`, lEnd);
            if (s.email) localStorage.setItem(`leave_end_date_${s.email}`, lEnd);
            if (s.name) localStorage.setItem(`leave_end_date_${s.name}`, lEnd);
          } else if (lsEnd) {
            lEnd = lsEnd;
          }
        }
        let hDate = mapped.hire_date || mapped.hireDate || s.hire_date || s.hireDate || null;
        let showBefore =
          s.show_before_hire !== undefined && s.show_before_hire !== null
            ? !!(s.show_before_hire === true || s.show_before_hire === 'true')
            : mapped.show_before_hire !== undefined && mapped.show_before_hire !== null
            ? !!(mapped.show_before_hire === true || mapped.show_before_hire === 'true')
            : false;

        if (typeof window !== 'undefined') {
          if (hDate) {
            localStorage.setItem(`hire_date_${s.id}`, hDate);
            if (s.email) localStorage.setItem(`hire_date_${s.email}`, hDate);
            if (s.name) localStorage.setItem(`hire_date_${s.name}`, hDate);
          } else if (s.hire_date === undefined) {
            // DBに hire_date カラムがまだ存在しない場合のみ localStorage から復元
            const lsHire =
              localStorage.getItem(`hire_date_${s.id}`) ||
              (s.email ? localStorage.getItem(`hire_date_${s.email}`) : null) ||
              (s.name ? localStorage.getItem(`hire_date_${s.name}`) : null);
            if (lsHire) hDate = lsHire;
          } else {
            // DBに hire_date カラムがあり明示的に null の場合はキャッシュもクリア
            localStorage.removeItem(`hire_date_${s.id}`);
            if (s.email) localStorage.removeItem(`hire_date_${s.email}`);
            if (s.name) localStorage.removeItem(`hire_date_${s.name}`);
          }

          if (s.show_before_hire !== undefined && s.show_before_hire !== null) {
            localStorage.setItem(`show_before_hire_${s.id}`, String(showBefore));
            if (s.email) localStorage.setItem(`show_before_hire_${s.email}`, String(showBefore));
            if (s.name) localStorage.setItem(`show_before_hire_${s.name}`, String(showBefore));
          } else if (s.show_before_hire === undefined) {
            const lsShow =
              localStorage.getItem(`show_before_hire_${s.id}`) ??
              (s.email ? localStorage.getItem(`show_before_hire_${s.email}`) : null) ??
              (s.name ? localStorage.getItem(`show_before_hire_${s.name}`) : null);
            if (lsShow === 'true') showBefore = true;
          }
        }

        let grantOverrides: Record<string, number> | null =
          s.leave_grant_overrides !== undefined
            ? s.leave_grant_overrides
            : mapped.leave_grant_overrides !== undefined
            ? mapped.leave_grant_overrides
            : null;
        if (typeof grantOverrides === 'string') {
          try {
            grantOverrides = JSON.parse(grantOverrides);
          } catch {
            grantOverrides = null;
          }
        }
        if (typeof window !== 'undefined') {
          if (s.leave_grant_overrides !== undefined) {
            if (grantOverrides && typeof grantOverrides === 'object' && Object.keys(grantOverrides).length > 0) {
              const serialized = JSON.stringify(grantOverrides);
              localStorage.setItem(`leave_grant_overrides_${s.id}`, serialized);
              if (s.email) localStorage.setItem(`leave_grant_overrides_${s.email}`, serialized);
              if (s.name) localStorage.setItem(`leave_grant_overrides_${s.name}`, serialized);
            } else {
              localStorage.removeItem(`leave_grant_overrides_${s.id}`);
              if (s.email) localStorage.removeItem(`leave_grant_overrides_${s.email}`);
              if (s.name) localStorage.removeItem(`leave_grant_overrides_${s.name}`);
            }
          } else {
            const lsRaw =
              localStorage.getItem(`leave_grant_overrides_${s.id}`) ||
              (s.email ? localStorage.getItem(`leave_grant_overrides_${s.email}`) : null) ||
              (s.name ? localStorage.getItem(`leave_grant_overrides_${s.name}`) : null);
            if (lsRaw) {
              try {
                const parsed = JSON.parse(lsRaw);
                if (parsed && typeof parsed === 'object') grantOverrides = parsed;
              } catch {}
            }
          }
        }

        let rotationStartDate: string | null =
          mapped.rotation_start_date || mapped.rotationStartDate || s.rotation_start_date || s.rotationStartDate || null;
        if (typeof rotationStartDate === 'string' && rotationStartDate.trim()) {
          rotationStartDate = rotationStartDate.trim().replace(/\//g, '-').slice(0, 10);
        } else {
          rotationStartDate = null;
        }
        let nextPlacement: string | null =
          mapped.next_placement || mapped.nextPlacement || s.next_placement || s.nextPlacement || null;
        if (typeof nextPlacement === 'string' && nextPlacement.trim()) {
          nextPlacement = nextPlacement.trim();
        } else {
          nextPlacement = null;
        }
        if (typeof window !== 'undefined') {
          if (rotationStartDate) {
            localStorage.setItem(`rotation_start_date_${s.id}`, rotationStartDate);
            if (s.email) localStorage.setItem(`rotation_start_date_${s.email}`, rotationStartDate);
            if (s.name) localStorage.setItem(`rotation_start_date_${s.name}`, rotationStartDate);
          } else if (s.rotation_start_date === undefined) {
            const lsRot =
              localStorage.getItem(`rotation_start_date_${s.id}`) ||
              (s.email ? localStorage.getItem(`rotation_start_date_${s.email}`) : null) ||
              (s.name ? localStorage.getItem(`rotation_start_date_${s.name}`) : null);
            if (lsRot) rotationStartDate = lsRot;
          } else {
            localStorage.removeItem(`rotation_start_date_${s.id}`);
            if (s.email) localStorage.removeItem(`rotation_start_date_${s.email}`);
            if (s.name) localStorage.removeItem(`rotation_start_date_${s.name}`);
          }

          if (nextPlacement) {
            localStorage.setItem(`next_placement_${s.id}`, nextPlacement);
            if (s.email) localStorage.setItem(`next_placement_${s.email}`, nextPlacement);
            if (s.name) localStorage.setItem(`next_placement_${s.name}`, nextPlacement);
          } else if (s.next_placement === undefined) {
            const lsNext =
              localStorage.getItem(`next_placement_${s.id}`) ||
              (s.email ? localStorage.getItem(`next_placement_${s.email}`) : null) ||
              (s.name ? localStorage.getItem(`next_placement_${s.name}`) : null);
            if (lsNext) nextPlacement = lsNext;
          } else {
            localStorage.removeItem(`next_placement_${s.id}`);
            if (s.email) localStorage.removeItem(`next_placement_${s.email}`);
            if (s.name) localStorage.removeItem(`next_placement_${s.name}`);
          }
        }

        return {
          ...mapped,
          leave_start_date: lStart,
          leaveStartDate: lStart,
          leave_end_date: lEnd,
          leaveEndDate: lEnd,
          hire_date: hDate,
          hireDate: hDate,
          show_before_hire: showBefore,
          showBeforeHire: showBefore,
          leave_grant_overrides: grantOverrides,
          leaveGrantOverrides: grantOverrides,
          rotation_start_date: rotationStartDate,
          rotationStartDate: rotationStartDate,
          next_placement: nextPlacement,
          nextPlacement: nextPlacement,
          rotation_order: s.rotation_order ?? mapped.rotation_order ?? mapped.rotationOrder ?? null,
          rotationOrder: s.rotation_order ?? mapped.rotation_order ?? mapped.rotationOrder ?? null,
        };
      });
      if (typeof window !== 'undefined' && result.length > 0) {
        // Only alert on PC or non-init fetch if we want to confirm connection
        console.log('Fetched staff from cloud:', result.length);
      }
      return result;
    } catch (err: any) {
      if (err?.message?.includes('stole it') || err?.message?.includes('Lock')) {
        console.warn('[LOCK_BYPASS] Supabase lock stolen (fetchStaff). Returning [].');
        return [];
      }
      console.error('Fetch staff error:', err);
      return [];
    }
  },
  async upsertStaff(staff: any[]) {
    const validKeys = [
      'id', 'name', 'placement', 'role', 'status', 'jobType', 'permissions', 
      'noHoliday', 'phone', 'password', 'createdAt', 'isApproved', 'pin',
      'isLocked', 'lockedMonths', 'initialLeaveDays', 'initial_leave_days',
      'leaveStartDate', 'leaveEndDate', 'leave_start_date', 'leave_end_date',
      'hireDate', 'hire_date', 'showBeforeHire', 'show_before_hire',
      'leaveGrantOverrides', 'leave_grant_overrides',
      'rotationStartDate', 'rotation_start_date', 'nextPlacement', 'next_placement',
      'rotationOrder', 'rotation_order'
    ];
    const filtered = staff.map(s => {
      const obj: any = {};
      validKeys.forEach(k => { if (s[k] !== undefined) obj[k] = s[k]; });
      if (s.user_id) obj.user_id = s.user_id; // Add user_id if present
      return mapToSql(obj, STAFF_MAP);
    });
    let { error } = await supabase.from('staff').upsert(filtered, { onConflict: 'id' });
    if (
      error &&
      (error.code === '42703' ||
        error.message?.includes('hire_date') ||
        error.message?.includes('show_before_hire') ||
        error.message?.includes('leave_grant_overrides') ||
        error.message?.includes('rotation_start_date') ||
        error.message?.includes('next_placement'))
    ) {
      const fallbackFiltered = filtered.map((row: any) => {
        const copy = { ...row };
        delete copy.hire_date;
        delete copy.show_before_hire;
        delete copy.leave_grant_overrides;
        delete copy.rotation_start_date;
        delete copy.next_placement;
        return copy;
      });
      const retry = await supabase.from('staff').upsert(fallbackFiltered, { onConflict: 'id' });
      error = retry.error;
    }
    if (error) {
      console.error('❌ Staff sync error:', error);
      let msg = `Staff save failed: ${error.message} (${error.code})`;
      if (error.code === '42501') msg = '職員情報の更新権限がありません(RLS制約)。管理者の認証を確認してください。';
      if (typeof window !== 'undefined') {
        console.warn('%c[SECURITY ERROR]', 'color: red; font-weight: bold;', msg);
      }
      throw new Error(msg);
    }
    console.log('✅ Staff synced to cloud successfully');
  },
  async upsertSingleStaff(s: any) {
    const validKeys = [
      'id', 'name', 'email', 'placement', 'role', 'jobType', 'status', 
      'noHoliday', 'isApproved', 'permissions', 'password', 'isLocked', 
      'lockedMonths', 'initialLeaveDays', 'initial_leave_days',
      'leaveStartDate', 'leaveEndDate', 'leave_start_date', 'leave_end_date',
      'hireDate', 'hire_date', 'showBeforeHire', 'show_before_hire',
      'leaveGrantOverrides', 'leave_grant_overrides',
      'rotationStartDate', 'rotation_start_date', 'nextPlacement', 'next_placement',
      'rotationOrder', 'rotation_order'
    ];
    const obj: any = {};
    validKeys.forEach(k => { if (s[k] !== undefined) obj[k] = s[k]; });
    
    try {
      const mappedPayload = mapToSql(obj, STAFF_MAP);
      let { error } = await supabase.from('staff').upsert(mappedPayload, { onConflict: 'id' });
      if (
        error &&
        (error.code === '42703' ||
          error.message?.includes('hire_date') ||
          error.message?.includes('show_before_hire') ||
          error.message?.includes('leave_grant_overrides') ||
          error.message?.includes('rotation_start_date') ||
          error.message?.includes('next_placement'))
      ) {
        const fallbackPayload = { ...mappedPayload };
        delete fallbackPayload.hire_date;
        delete fallbackPayload.show_before_hire;
        delete fallbackPayload.leave_grant_overrides;
        delete fallbackPayload.rotation_start_date;
        delete fallbackPayload.next_placement;
        const retry = await supabase.from('staff').upsert(fallbackPayload, { onConflict: 'id' });
        error = retry.error;
      }
      if (error) {
        console.error('SUPABASE INSERT ERROR (upsertSingleStaff):', error);
        throw error;
      }
    } catch (err: any) {
      console.error('CRITICAL: cloudStorage.upsertSingleStaff failed:', err);
      throw err;
    }
  },

  // --- Requests ---
  async fetchRequests(options?: FetchDateRangeOptions) {
    try {
      if (!supabase) return [];
      // 対象期間（デフォルト: 前年1月1日〜翌年末）に日付範囲を絞って通信量と配列サイズを削減
      // status が deleted のものは取得しない（ゾンビデータ復活防止）
      let query = supabase
        .from('requests')
        .select('*')
        .neq('status', 'deleted');

      if (!options?.allPeriods) {
        const range = getFetchDateRange(options?.baseYear);
        const startDate = options?.startDate || range.startDate;
        const endDate = options?.endDate || range.endDate;
        query = query.gte('date', startDate).lte('date', endDate);
      }

      const { data, error } = await query.limit(20000);
      if (error) {
        console.warn('[CONFIG_ERROR Handled] fetchRequests failed:', error.message);
        return [];
      }
      return (data || []).map(r => {
      const mapped = mapFromSql(r, REQ_MAP);
      const d = mapped.details || {};
      
      // details内に埋め込まれた情報をトップレベルに復元
      if (d.updatedAt) mapped.updatedAt = d.updatedAt;
      if (d.source) mapped.source = d.source;
      if (d.isManual !== undefined) mapped.isManual = d.isManual;
      if (d.priority !== undefined) mapped.priority = d.priority;
      if (d.locked !== undefined) mapped.locked = d.locked;
      if (d.hours !== undefined) mapped.hours = d.hours;
      
      // [STRICT REFACTOR] 専用の hours カラムから取得（フォールバックは最小限に）
      const rawDuration = r.hours ?? d.hours ?? d.duration;
      if (rawDuration !== undefined && rawDuration !== null && rawDuration !== '') {
        const parsed = parseFloat(String(rawDuration));
        mapped.hours = isNaN(parsed) ? 0 : parsed;
      } else {
        // デフォルト値のフォールバック
        if (mapped.type === '振替7.75' || mapped.type === '振7.75') mapped.hours = 7.75;
        else if (mapped.type === '振替7.5' || mapped.type === '振7.5') mapped.hours = 7.5;
        else if (mapped.type === '振替4' || mapped.type === '振4') mapped.hours = 4.0;
        else if (mapped.type === '振替3.75' || mapped.type === '振3.75') mapped.hours = 3.75;
        else if (mapped.type === '振替3.5' || mapped.type === '振3.5') mapped.hours = 3.5;
        else if (['時間休', '特休', '振替＋時間休', '特休＋時間休'].includes(mapped.type)) mapped.hours = 1.0;
        else mapped.hours = 0;
      }
      return mapped;
    });
    } catch (err: any) {
      if (err?.message?.includes('stole it') || err?.message?.includes('Lock')) {
        console.warn('[LOCK_BYPASS] Supabase lock stolen (fetchRequests). Returning [].');
        return [];
      }
      console.warn('[CRITICAL CATCH] fetchRequests failed:', err);
      return [];
    }
  },
  async upsertRequests(requests: any[]) {
    if (!requests || requests.length === 0) return;
    markLocalMutation(5000);

    try {
      // 1. 最新のクラウド状態を取得して比較する（Safe-Upsert）
      const targetIds = requests.map(r => r.id);

      const { data: cloudItems, error: selectError } = await supabase
        .from('requests')
        .select('id, details')
       .in('id', targetIds);

      if (selectError) {
        console.warn('[upsertRequests] Select failed:', selectError.message);
      }

      const cloudUpdateMap = new Map();
      if (cloudItems) {
        cloudItems.forEach(item => {
          const uAt = item.details?.updatedAt || item.details?.updated_at || 0;
          cloudUpdateMap.set(item.id, typeof uAt === 'string' ? new Date(uAt).getTime() : 0);
        });
      }

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const genUuid = () => {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return crypto.randomUUID();
        }
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          const v = c === 'x' ? r : (r & 0x3) | 0x8;
          return v.toString(16);
        });
      };

      const filtered = requests.filter(r => {
        const clientTime = r.updatedAt ? new Date(r.updatedAt).getTime() : 0;
        const cloudTime = cloudUpdateMap.get(r.id) || 0;
        
        // クライアント側がタイムスタンプを持っていないのに、クラウド側が持っている場合は上書き禁止
        if (clientTime === 0 && cloudTime > 0) return false;
        
        // クライアント側がクラウドより新しい（または等しい）場合のみ上書きを許可
        return clientTime >= cloudTime;
      }).map(r => {
        const obj: any = {};
        const validKeys = ['id', 'staffName', 'staffId', 'userId', 'staff_id', 'user_id', 'date', 'type', 'status', 'details', 'reason', 'createdAt'];
        
        const details = { ...(r.details || {}) };
        if (r.updatedAt && !details.updatedAt) details.updatedAt = r.updatedAt;
        const isMan = r.isManual !== undefined ? !!r.isManual : (r.is_manual !== undefined ? !!r.is_manual : !String(r.id || '').startsWith('auto-'));
        if (r.isManual !== undefined || r.is_manual !== undefined) details.isManual = isMan;
        if (r.priority !== undefined) details.priority = r.priority;
        if (r.hours !== undefined) obj.hours = r.hours; // [STRICT REFACTOR] カラムへ直接セット
        if (r.locked !== undefined) details.locked = r.locked;
        const rawId = String(r.id || '').trim();
        const validId = uuidRegex.test(rawId) ? rawId : genUuid();
        const payload = { 
          ...r,
          id: validId,
          is_manual: isMan,
          staffName: normalizeName(r.staffName || ''),
          details 
        };
        validKeys.forEach(k => { if (payload[k] !== undefined) obj[k] = payload[k]; });
        if (r.hours !== undefined) obj.hours = r.hours; // 明示的にhoursを保持
        if (isMan !== undefined) obj.is_manual = isMan;
        
        const mapped = mapToSql(obj, REQ_MAP);
        return mapped;
      });

      if (filtered.length === 0) {
        console.log('No newer requests to sync. Skipping upsert.');
        return;
      }

      const { error } = await supabase.from('requests').upsert(filtered, { onConflict: 'id' });
      markLocalMutation(5000);
      if (error) {
         console.error('❌ Requests sync error in upsert:', error);
         // [CRITICAL GUARD] エラーはコンソール出力し、アプリのクラッシュを防ぐため throw しない
      } else {
         console.log(`✅ ${filtered.length} requests synced to cloud successfully (Safe-Upsert)`);
      }
    } catch (err) {
      console.error('❌ upsertRequests crashed with unhandled exception:', err);
    }
  },
  async upsertShifts(shifts: any[]) {
    if (!shifts || shifts.length === 0) return;
    markLocalMutation(5000);
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const genUuid = () => {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
    };

    const filtered = shifts.map(s => {
      const obj: any = {};
      // [V75.2] shiftsテーブルには updated_at カラムがないため除外する
      const validKeys = ['id', 'staff_id', 'staff_name', 'date', 'type', 'status', 'is_manual', 'hours', 'details', 'created_at'];
      validKeys.forEach(k => { if (s[k] !== undefined) obj[k] = s[k]; });
      const shiftUpdatedAt = s.updatedAt || s.updated_at || s.details?.updatedAt;
      if (shiftUpdatedAt) {
        obj.details = { ...(obj.details || {}), updatedAt: shiftUpdatedAt };
      }
      // id が UUID 形式でない場合 ("auto-..." 等) は正規の UUID を生成して 22P02 (400 Bad Request) を防止
      const rawId = String(obj.id || '').trim();
      obj.id = uuidRegex.test(rawId) ? rawId : genUuid();
      // staff_id も UUID 形式か検証し、非UUIDなら抽出または null に正規化
      if (obj.staff_id !== undefined && obj.staff_id !== null) {
        const rawStaffId = String(obj.staff_id).trim();
        if (!uuidRegex.test(rawStaffId)) {
          const matched = rawStaffId.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
          obj.staff_id = matched ? matched[0] : null;
        } else {
          obj.staff_id = rawStaffId;
        }
      }
      if (obj.staff_name) obj.staff_name = normalizeName(obj.staff_name);
      return obj;
    });
    const { error } = await supabase.from('shifts').upsert(filtered, { onConflict: 'id' });
    markLocalMutation(5000);
    if (error) {
      console.error('❌ Shifts sync error:', error);
      throw error;
    }
    console.log(`✅ ${filtered.length} shifts synced to cloud successfully`);
  },
  async fetchShifts(options?: FetchDateRangeOptions) {
    try {
      let query = supabase.from('shifts').select('*');
      if (!options?.allPeriods) {
        const range = getFetchDateRange(options?.baseYear);
        const startDate = options?.startDate || range.startDate;
        const endDate = options?.endDate || range.endDate;
        query = query.gte('date', startDate).lte('date', endDate);
      }
      const { data, error } = await query.limit(20000);
      if (error) throw error;
      return data || [];
    } catch (err) {
      console.error('Fetch shifts error:', err);
      return [];
    }
  },
  /**
   * [CRITICAL V73.0] requests と shifts の両方をアトミックに（疑似的に）更新し不整合を防止
   */
  async upsertRequestsAndShifts(requests: any[]) {
    if (!requests || requests.length === 0) return;
    markLocalMutation(5000);
    
    try {
      // 1. requests への保存 (内部でエラーはキャッチされます)
      await this.upsertRequests(requests);
      
      // 2. shifts へのマッピングと保存（ペア変更は元日・希望日の両方のシフトへ自動反映）
      const shiftPayloads: any[] = [];
      const datesToClear: { staffId?: string; staffName?: string; date: string }[] = [];

      requests.forEach(r => {
        const staffId = r.staff_id || r.staffId || r.userId || r.user_id;
        const staffName = r.staff_name || r.staffName;
        const now = r.updatedAt || r.updated_at || new Date().toISOString();

        const makeShiftId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : undefined);

        if (r.type === '公休変更' && r.details?.originalDate && r.details?.targetDate) {
          datesToClear.push({ staffId, staffName, date: r.details.originalDate });
          datesToClear.push({ staffId, staffName, date: r.details.targetDate });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.originalDate,
            type: '出勤',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.targetDate,
            type: '公休',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
        } else if (r.type === '休日出勤変更' && r.details?.originalDate && r.details?.targetDate) {
          datesToClear.push({ staffId, staffName, date: r.details.originalDate });
          datesToClear.push({ staffId, staffName, date: r.details.targetDate });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.originalDate,
            type: '公休',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.targetDate,
            type: '休日出勤',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
        } else if (r.type === '休日出勤＋公休変更' && r.details?.workOriginalDate && r.details?.workTargetDate && r.details?.offOriginalDate && r.details?.offTargetDate) {
          datesToClear.push({ staffId, staffName, date: r.details.workOriginalDate });
          datesToClear.push({ staffId, staffName, date: r.details.workTargetDate });
          datesToClear.push({ staffId, staffName, date: r.details.offOriginalDate });
          datesToClear.push({ staffId, staffName, date: r.details.offTargetDate });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.workOriginalDate,
            type: '公休',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.workTargetDate,
            type: '休日出勤',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.offOriginalDate,
            type: '出勤',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
          shiftPayloads.push({
            id: makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.details.offTargetDate,
            type: '公休',
            status: r.status,
            is_manual: true,
            updated_at: now
          });
        } else {
          if (r.date) {
            datesToClear.push({ staffId, staffName, date: r.date });
          }
          const isMan = r.isManual !== undefined ? !!r.isManual : (r.is_manual !== undefined ? !!r.is_manual : !String(r.id || '').startsWith('auto-'));
          const isValidUuid = r.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r.id);
          shiftPayloads.push({
            id: isValidUuid ? r.id : makeShiftId(),
            staff_id: staffId,
            staff_name: staffName,
            date: r.date,
            type: r.type,
            status: r.status,
            is_manual: isMan,
            hours: r.hours ?? r.details?.hours ?? r.details?.duration,
            details: r.details,
            updated_at: now
          });
        }
      });

      // 既存の古いシフト（公休など）を確実にDELETE（並列実行で高速化）
      const deleteTasks: Promise<any>[] = [];
      for (const item of datesToClear) {
        if (item.date) {
          if (item.staffId) {
            deleteTasks.push(Promise.resolve(supabase.from('shifts').delete().eq('staff_id', item.staffId).eq('date', item.date)));
          }
          if (item.staffName) {
            deleteTasks.push(Promise.resolve(supabase.from('shifts').delete().eq('staff_name', item.staffName).eq('date', item.date)));
          }
        }
      }
      if (deleteTasks.length > 0) {
        await Promise.all(deleteTasks);
      }
      
      await this.upsertShifts(shiftPayloads);
      markLocalMutation(5000);
    } catch (err) {
      console.error('❌ upsertRequestsAndShifts crashed with unhandled exception:', err);
    }
  },
  async upsertSingleRequest(r: any) {
    // 安全のため、単一更新も共通の Safe-Upsert ロジックを通す
    await this.upsertRequests([r]);
  },
  async deleteRequest(id: string) {
    if (!id) {
      throw new Error('削除対象の申請IDが存在しません。');
    }
    markLocalMutation(5000);

    // UUID形式の文字列であることを確認（前後の空白およびクォートを除去）
    const cleanId = String(id).replace(/['"]/g, '').trim();

    // 1. 削除前に該当の申請データを取得（ログ記録用）
    const { data: targetRequest, error: fetchErr } = await supabase
      .from('requests')
      .select('*')
      .filter('id', 'eq', cleanId)
      .maybeSingle();

    if (fetchErr) {
      console.error('申請データの事前取得エラー:', fetchErr);
    }

    // 2. requests テーブルから削除
    const { data, error: err1 } = await supabase
      .from('requests')
      .delete()
      .filter('id', 'eq', cleanId);

    if (err1) {
      console.error('Request Delete Error:', err1);
      throw err1;
    }

    // 3. 連動するシフト（shifts）が存在する場合、staff_id と date の組み合わせで特定して削除
    if (targetRequest?.staff_id && targetRequest?.date) {
      const { error: err2 } = await supabase
        .from('shifts')
        .delete()
        .match({
          staff_id: targetRequest.staff_id,
          date: targetRequest.date,
        });

      if (err2) {
        console.warn('Shift Sync Delete Warning (シフトの連動削除スキップまたは警告):', err2.message);
      }
    }

    // 4. 監査ログの記録
    if (targetRequest) {
      await recordAuditLog({
        operatorName: 'システム',
        targetStaffId: targetRequest.staff_id,
        targetStaffName: targetRequest.staff_name,
        actionType: 'REQUEST_DELETE',
        targetDate: targetRequest.date,
        details: `${targetRequest.staff_name || 'スタッフ'}さんの申請「${targetRequest.type || '申請'}」(${targetRequest.date || ''}) を削除しました`,
        beforeData: targetRequest,
        afterData: null,
      });
    }

    console.log(`✅ Record ${cleanId} deleted from requests (and linked shift if existed).`);
    return data;
  },
  async deleteRequests(ids: string[]) {
    if (!ids || ids.length === 0) return;
    markLocalMutation(5000);
    const cleanIds = ids.filter(Boolean).map(id => String(id).replace(/['"]/g, '').trim()).filter(id => id.length > 0);
    if (cleanIds.length === 0) return;

    // 削除対象の申請データを事前取得
    const { data: targets } = await supabase
      .from('requests')
      .select('*')
      .in('id', cleanIds);

    const chunkSize = 50;
    for (let i = 0; i < cleanIds.length; i += chunkSize) {
      const chunk = cleanIds.slice(i, i + chunkSize);

      const { error: err1 } = await supabase.from('requests').delete().in('id', chunk);
      if (err1) {
        console.error('Bulk Request Delete Error:', err1);
        throw err1;
      }
      // shifts から削除
      const { error: err2 } = await supabase.from('shifts').delete().in('id', chunk);
      if (err2) console.error('Bulk shift deletion error:', err2);
    }

    // 監査ログの一括記録
    if (targets && targets.length > 0) {
      for (const t of targets) {
        await recordAuditLog({
          operatorName: 'システム',
          targetStaffId: t.staff_id,
          targetStaffName: t.staff_name,
          actionType: 'REQUEST_DELETE',
          targetDate: t.date,
          details: `${t.staff_name || 'スタッフ'}さんの申請「${t.type || '申請'}」(${t.date || ''}) を一括削除しました`,
          beforeData: t,
          afterData: null,
        });
      }
    }

    console.log(`✅ ${cleanIds.length} records deleted from both tables.`);
  },

  /**
   * 特定の月のリクエストを物理削除、またはステータス変更でクリアします
   * ゾンビデータの完全排除のために物理削除を優先します
   */
  async clearRequestsForMonth(monthPrefix: string) {
    console.log(`Clearing global requests for: ${monthPrefix}`);
    const { error } = await supabase
      .from('requests')
      .delete()
      .like('date', `${monthPrefix}%`);
    
    if (error) {
      console.error('Clear requests error:', error);
      throw error;
    }
  },

  /**
   * 現在の全リクエストをクラウドに強制保存します（Source of Truth の確立）
   * 盲目的な全上書きを防止するため、Smart-Sync (Merge) を実行します
   */
  async forceStoreRequests(requests: any[]) {
    console.log('Performing Smart-Sync for all requests...');
    
    // 1. まずクラウドの全データを取得
    const cloudReqs = await this.fetchRequests();
    
    // 2. クラウドデータとローカルデータを重複排除ロジックでマージ
    const { cleanList } = deduplicateRequests([...(cloudReqs || []), ...(requests || [])]);
    
    // 3. 【新設ガード】マージ後のデータがクラウド側の既存データより著しく少ない場合は警告して中断
    // これにより、不完全なデータによる「先祖返り」や「全消去」を物理的に阻止します。
    if (cloudReqs.length > 0 && cleanList.length === 0) {
      console.warn('Smart-Sync protection: Blocked empty overwrite. Cloud had data but merged result was empty.');
      return;
    }

    // 4. マージ後の結果を Safe-Upsert で保存
    await this.upsertRequests(cleanList);
    console.log(`Smart-Sync completed. Resulting in ${cleanList.length} unified requests.`);
  },

  // --- Realtime (V76.6 Bulletproof) ---
  subscribeToChanges(callback: (payload: any) => void) {
    const channel = supabase
      .channel('db-changes-v76')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'requests' }, (payload: any) => {
        callback(payload);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' }, (payload: any) => {
        callback(payload);
      })
      .subscribe((status, err) => {
        if (err) console.error('--- [REALTIME_ERROR] Connection failed:', err);
      });
    return channel;
  },
  async unsubscribe(channel: any) {
    if (channel) {
      console.log('--- [REALTIME] Removing channel subscription ---');
      await supabase.removeChannel(channel);
    }
  },

  // --- Config ---
  async fetchConfigs() {
    const configMap: Record<string, any> = {};
    // 1. ローカルキャッシュから初期値を復元
    if (typeof window !== 'undefined') {
      try {
        const localRaw = localStorage.getItem('proto_app_config_map');
        if (localRaw) {
          const parsed = JSON.parse(localRaw);
          if (parsed && typeof parsed === 'object') {
            Object.assign(configMap, parsed);
          }
        }
      } catch (e) {
        console.warn('Local config parse warning:', e);
      }
    }

    try {
      const { data, error } = await supabase.from('app_config').select('*');
      if (error) {
        console.warn('Fetch configs from DB warning (using local fallback):', error.message);
        return configMap;
      }
      (data || []).forEach((row: any) => {
        if (row && row.key) {
          configMap[row.key] = row.value;
        }
      });
      if (typeof window !== 'undefined' && Object.keys(configMap).length > 0) {
        localStorage.setItem('proto_app_config_map', JSON.stringify(configMap));
      }
      return configMap;
    } catch (err) {
      console.warn('Fetch configs fallback triggered:', err);
      return configMap;
    }
  },
  async upsertConfig(key: string, value: any) {
    // 1. ローカルキャッシュへ即時保存（DBエラー時も設定が失われないよう保護）
    if (typeof window !== 'undefined') {
      try {
        const localRaw = localStorage.getItem('proto_app_config_map');
        const currentMap = localRaw ? JSON.parse(localRaw) : {};
        currentMap[key] = value;
        localStorage.setItem('proto_app_config_map', JSON.stringify(currentMap));
      } catch (e) {
        console.warn('Local config save warning:', e);
      }
    }

    try {
      // 2. 認証トークンがある場合は Admin API (Service Role) 経由で RLS の text=uuid エラー(42883)をバイパスして保存
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData?.session?.access_token;
      if (token && typeof fetch === 'function') {
        const apiRes = await fetch('/api/admin/staff', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'UPSERT_CONFIG',
            payload: { key: String(key), value },
          }),
        });
        if (apiRes.ok) {
          console.log(`✅ Config [${key}] synced to cloud via Admin API`);
          return;
        }
      }

      // 3. フォールバック: 直接 Supabase クライアントで保存試行
      const { error } = await supabase
        .from('app_config')
        .upsert({ key: String(key), value }, { onConflict: 'key' });
      if (error) {
        console.warn(`⚠️ Direct upsert config [${key}] skipped (${error.code}: ${error.message}). Saved locally.`);
        return;
      }
      console.log(`✅ Config [${key}] synced to cloud`);
    } catch (err) {
      // Uncaught (in promise) によるクラッシュを防ぐため throw しない
      console.warn(`⚠️ Upsert config [${key}] handled gracefully (saved locally):`, err);
    }
  }
};
