import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { StyleSheet, View, ScrollView, TouchableOpacity, Modal, ActivityIndicator, Alert, TextInput, Platform } from 'react-native';
import { ThemeText } from './ThemeText';
import { COLORS } from '../theme/theme';
import { ChevronLeft, ChevronRight, X, Printer } from 'lucide-react-native';
import { getMonthInfo, getDayType, getDateStr, normalizeDateStr } from '../utils/dateUtils';
import { getStaffHireDate, isDateBeforeHire, formatHireDateSlash, getPreHireBadgeLabel } from '../utils/staffUtils';
import { cloudStorage, markLocalMutation } from '../utils/cloudStorage';
import { supabase } from '../utils/supabase';
import { recordAuditLog } from '../utils/auditLogger';
import { isAccountingYearStaff } from '../utils/leaveUtils';
import {
  ScheduleIndex,
  createScheduleIndex,
  resolveStaffDaySchedule,
  normalizeScheduleStaffKey,
  resolveRecordHours,
} from '../utils/scheduleResolver';
import { HourStepper } from './HourStepper';

export interface MonthDay {
  day: number;
  dateStr: string;
  isH?: boolean;
  empty: boolean;
}

const SHIFT_TYPES = ['出勤', 'カスタム', '公休', '夏季休暇', '時間休', '振替＋時間休', '振替7.75', '振替7.5', '振替4', '振替3.75', '振替3.5', '特休', '年休', '特休＋時間休', '出張', '空欄'];
const HOUR_SELECTOR_TYPES = ['時間休', '特休', '特休＋時間休', '振替＋時間休', '出張'];

export const normalizeStaffKey = normalizeScheduleStaffKey;

export const getReqHours = (r: any, staff?: any): number => resolveRecordHours(r, staff);

// --- [CALENDAR GRID COMPONENT (MEMOIZED)] ---
interface CalendarGridProps {
  monthInfo: MonthDay[];
  scheduleIndex: ScheduleIndex;
  selectedStaff: any;
  selectedDay: string | null;
  onDayPress: (d: MonthDay) => void;
}

const CalendarGrid: React.FC<CalendarGridProps> = React.memo(({
  monthInfo,
  scheduleIndex,
  selectedStaff,
  selectedDay,
  onDayPress,
}) => {
  const days = ['日', '月', '火', '水', '木', '金', '土'];

  const rows: MonthDay[][] = useMemo(() => {
    const res: MonthDay[][] = [];
    let currentRow: MonthDay[] = [];
    monthInfo.forEach((d, i) => {
      currentRow.push(d);
      if (currentRow.length === 7 || i === monthInfo.length - 1) {
        while (currentRow.length < 7) {
          currentRow.push({ day: 0, dateStr: `empty-${i}-${currentRow.length}`, empty: true, isH: false });
        }
        res.push(currentRow);
        currentRow = [];
      }
    });
    return res;
  }, [monthInfo]);

  const isFiscal = isAccountingYearStaff(selectedStaff);
  const defaultWorkH = isFiscal ? 7.5 : 7.75;
  const staffHireDate = getStaffHireDate(selectedStaff);

  return (
    <View style={styles.calendarContainer}>
      <View style={styles.calendarRow}>
        {days.map(d => (
          <View key={d} style={styles.calendarHeaderCell}>
            <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 12 }}>{d}</ThemeText>
          </View>
        ))}
      </View>

      {rows.map((row, rowIndex) => (
        <View key={`row-${rowIndex}`} style={styles.calendarRow}>
          {row.map((d, colIndex) => {
            if (!d || d.empty) {
              return <View key={`empty-${rowIndex}-${colIndex}`} style={styles.calendarDayCell} />;
            }

            const isSelected = selectedDay === d.dateStr;
            const resolved = resolveStaffDaySchedule(selectedStaff, d.dateStr, scheduleIndex);
            const rType = resolved.type;
            const h = resolved.hours;
            const req = resolved.record;
            const isBeforeHire = resolved.isBeforeHire || isDateBeforeHire(selectedStaff, d.dateStr);
            const isHireDay = !!staffHireDate && d.dateStr === staffHireDate;

            let displayLabel = '';
            let labelColor = 'white';

            if (isBeforeHire && !req) {
              displayLabel = '入職前';
              labelColor = '#64748b';
            } else if (rType === '入職前') {
              displayLabel = '入職前';
              labelColor = '#64748b';
            } else if (rType === '出勤' || rType === '日勤') {
              displayLabel = '出勤';
              labelColor = '#38bdf8';
            } else if (rType === '休日出勤') {
              displayLabel = '休出';
              labelColor = '#38bdf8';
            } else if (rType === '出張') {
              const tripName = resolved.tripTitle || '';
              const displayH = (h && h > 0) ? h : defaultWorkH;
              if (tripName) {
                const shortTrip = tripName.length > 3 ? tripName.slice(0, 3) : tripName;
                displayLabel = `${shortTrip}(${displayH}h)`;
              } else {
                displayLabel = `出張(${displayH}h)`;
              }
              labelColor = '#f97316';
            } else if (rType === '特別出勤') {
              displayLabel = '特出';
              labelColor = '#38bdf8';
            } else if (resolved.isCustomWork) {
              const cName = resolved.customType || 'カスタム';
              displayLabel = cName.length > 3 ? cName.slice(0, 3) : cName;
              labelColor = '#38bdf8';
            } else if (rType === '公休') {
              displayLabel = '公休';
              labelColor = '#ef4444';
            } else if (rType === '夏季休暇' || rType === '夏期休暇' || rType === '夏休') {
              displayLabel = '夏季';
              labelColor = '#ef4444';
            } else if (['年休', '有給休暇', '年給', '有給', '有休'].includes(rType)) {
              displayLabel = '年休';
              labelColor = '#ef4444';
            } else if (rType === '振替7.75' || rType === '振7.75') {
              displayLabel = '振7.75';
              labelColor = '#ef4444';
            } else if (rType === '振替7.5' || rType === '振7.5') {
              displayLabel = '振7.5';
              labelColor = '#ef4444';
            } else if (rType === '振替4' || rType === '振4') {
              displayLabel = '振4';
              labelColor = '#ef4444';
            } else if (rType === '振替3.75' || rType === '振3.75') {
              displayLabel = '振3.75';
              labelColor = '#ef4444';
            } else if (rType === '振替3.5' || rType === '振3.5') {
              displayLabel = '振3.5';
              labelColor = '#ef4444';
            } else if (rType === '特休＋時間休') {
              const sp = req?.details?.specialHours ?? 0;
              const hr = req?.details?.hourlyHours ?? 0;
              displayLabel = `特${sp}+${hr}`;
              labelColor = '#ef4444';
            } else if (rType === '振替＋時間休') {
              const hr = req?.details?.hourlyHours ?? (req?.hours ? Math.max(0, req.hours - 4) : 0);
              displayLabel = hr > 0 ? `振+時${hr}` : '振＋時';
              labelColor = '#ef4444';
            } else if (['時間休', '時間給', '時間給2', '特休', '午前休', '午後休'].includes(rType)) {
              displayLabel = `${rType.charAt(0)}(${h}h)`;
              labelColor = '#ef4444';
            } else {
              displayLabel = rType.slice(0, 2);
              if (resolved.category === 'off' || ['公休', '欠勤', '休暇', '全休', '研修'].includes(rType)) {
                labelColor = '#ef4444';
              }
            }

            return (
              <TouchableOpacity
                key={d.dateStr}
                style={[
                  styles.calendarDayCell,
                  isBeforeHire && styles.calendarDayBeforeHire,
                  isHireDay && styles.calendarDayHireStart,
                  isSelected && styles.calendarDaySelected,
                ]}
                onPress={() => onDayPress(d)}
                activeOpacity={0.6}
              >
                <ThemeText
                  bold={isSelected || isHireDay}
                  color={isBeforeHire ? '#64748b' : isHireDay ? '#34d399' : d.isH ? '#ef4444' : 'white'}
                  style={{ fontSize: 13, marginBottom: 2 }}
                >
                  {d.day}
                </ThemeText>
                <View style={styles.statusLabelContainer}>
                  {displayLabel ? (
                    <ThemeText
                      numberOfLines={1}
                      style={[styles.statusLabel, { color: labelColor }]}
                      adjustsFontSizeToFit={true}
                      minimumFontScale={0.5}
                    >
                      {displayLabel}
                    </ThemeText>
                  ) : null}
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ))}
    </View>
  );
});

// --- [MAIN CALENDAR MODAL COMPONENT] ---
export interface StaffCalendarModalProps {
  visible: boolean;
  onClose: () => void;
  selectedStaff: any;
  activeDate: Date;
  setActiveDate: (d: Date | ((prev: Date) => Date)) => void;
  requests: any[];
  setRequests: (requests: any[] | ((prev: any[]) => any[])) => void;
  shifts?: any[];
  setShifts?: (shifts: any[] | ((prev: any[]) => any[])) => void;
  upsertLocalShifts?: (items: any[]) => void;
  removeLocalShifts?: (criteria: { id?: string; staffId?: string; staffName?: string; date?: string }[]) => void;
  fetchShifts?: () => Promise<void>;
  isPrivileged?: boolean;
  isAdminAuthenticated?: boolean;
  profile: any;
  onDeleteRequest?: (id: string) => void;
  scheduleIndex?: ScheduleIndex;
  requestMap?: Map<string, Map<string, any>>;
  leaveStats: { workDays: number; holidayWorkDays: number; leaveHours: string };
}

export const StaffCalendarModal: React.FC<StaffCalendarModalProps> = React.memo(({
  visible,
  onClose,
  selectedStaff,
  activeDate,
  setActiveDate,
  requests,
  setRequests,
  shifts,
  setShifts,
  upsertLocalShifts,
  removeLocalShifts,
  fetchShifts,
  isPrivileged,
  isAdminAuthenticated,
  profile,
  onDeleteRequest,
  scheduleIndex: externalScheduleIndex,
  leaveStats,
}) => {
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState('出勤');
  const [staffCustomTitle, setStaffCustomTitle] = useState('');
  const [staffTripTitle, setStaffTripTitle] = useState('');
  const [selectedHours, setSelectedHours] = useState(1.0);
  const [specialHours, setSpecialHours] = useState(1.0);
  const [hourlyHours, setHourlyHours] = useState(1.0);
  const [isSaving, setIsSaving] = useState(false);

  // 親から共通インデックスが渡されない場合でも同一ロジックでフォールバック構築（Hooks順序厳守）
  const fallbackScheduleIndex = useMemo(
    () => (externalScheduleIndex ? null : createScheduleIndex(requests, shifts, selectedStaff ? [selectedStaff] : [])),
    [externalScheduleIndex, requests, shifts, selectedStaff]
  );
  const scheduleIndex = externalScheduleIndex || fallbackScheduleIndex!;

  // 上限所定労働時間の計算 (会計年度または助手: 7.5h, その他通常職員: 7.75h)
  const isFiscal = isAccountingYearStaff(selectedStaff);
  const maxWorkingHours = isFiscal ? 7.5 : 7.75;
  // 振替+時間休における時間休の上限: 所定労働時間 - 振替4h (7.75h -> 3.75h, 7.5h -> 3.5h)
  const maxFurikaeHourly = Math.max(0.25, Math.round((maxWorkingHours - 4.0) * 100) / 100);

  const monthInfo = useMemo(() => {
    return (getMonthInfo(activeDate.getFullYear(), activeDate.getMonth()) || []) as MonthDay[];
  }, [activeDate]);

  // モーダルが閉じられた際やスタッフ変更時に選択日をリセット
  useEffect(() => {
    if (!visible) {
      setSelectedDay(null);
    }
  }, [visible, selectedStaff?.id]);

  const handleDayPress = useCallback((d: MonthDay) => {
    if (!d || d.empty) return;
    setSelectedDay(d.dateStr);

    const resolved = resolveStaffDaySchedule(selectedStaff, d.dateStr, scheduleIndex);
    const existing = resolved.record;
    const defaultH = maxWorkingHours;

    if (existing) {
      const isTrip = resolved.type === '出張';
      const existingCustom = !isTrip ? (resolved.customType || '') : '';
      const existingTrip = isTrip ? (resolved.tripTitle || '') : '';

      setStaffCustomTitle(existingCustom);
      setStaffTripTitle(existingTrip);
      setSelectedType(
        resolved.type === '特別出勤'
          ? 'カスタム'
          : (['日勤', '出勤', '休日出勤'].includes(resolved.type) ? '出勤' : resolved.type)
      );
      setSelectedHours(resolved.hours || (isTrip ? defaultH : 1.0));
      setSpecialHours(existing.details?.specialHours || 1.0);
      setHourlyHours(existing.details?.hourlyHours || (resolved.type === '振替＋時間休' && existing.hours ? Math.max(0.25, existing.hours - 4.0) : 1.0));
    } else {
      setStaffCustomTitle('');
      setStaffTripTitle('');
      setSelectedType(resolved.type === '公休' ? '公休' : '出勤');
      setSelectedHours(1.0);
      setSpecialHours(1.0);
      setHourlyHours(1.0);
    }
  }, [selectedStaff, scheduleIndex, maxWorkingHours]);

  const handleDeleteCurrentDay = useCallback(async (showConfirm = true) => {
    if (!selectedDay || !selectedStaff || isSaving) return;
    const sT = normalizeStaffKey(selectedStaff.name);
    const emailPrefix = selectedStaff.email ? selectedStaff.email.split('@')[0].toUpperCase() : null;
    const targetDay = selectedDay;
    const targetStaff = selectedStaff;
    const targetId = String(targetStaff.id || '').trim();
    const targetUserId = String(targetStaff.user_id || targetStaff.userId || '').trim();
    const isTargetStaffRec = (r: any) => {
      if (!r) return false;
      const rId = String(r.staffId || r.staff_id || r.userId || r.user_id || '').trim();
      const rName = normalizeStaffKey(r.staffName || r.staff_name || '');
      return (
        (!!targetId && rId === targetId) ||
        (!!targetUserId && rId === targetUserId) ||
        (!!sT && rName === sT) ||
        (!!emailPrefix && rName === emailPrefix)
      );
    };

    const existing = requests.filter((r: any) => r && isTargetStaffRec(r) && normalizeDateStr(r.date) === normalizeDateStr(targetDay) && r.status !== 'deleted');

    const hasShiftRecord = (shifts || []).some((s: any) => s && isTargetStaffRec(s) && normalizeDateStr(s.date) === normalizeDateStr(targetDay));

    if (existing.length === 0 && !hasShiftRecord) {
      if (showConfirm) Alert.alert('情報', '削除する予定がありません。');
      return;
    }

    const performDelete = async () => {
      // ロールバック用スナップショット
      const prevRequestsSnap = requests;
      const prevShiftsSnap = shifts || [];
      const cleanStaffId = targetStaff?.id ? String(targetStaff.id).trim() : '';

      markLocalMutation(5000);

      // 1. 楽観的UI更新: requests と shifts の両方から対象日のレコードを即座に除外
      setRequests((prev: any[]) => prev.filter((r: any) => !(isTargetStaffRec(r) && normalizeDateStr(r.date) === normalizeDateStr(targetDay))));

      if (removeLocalShifts) {
        removeLocalShifts([{ staffId: cleanStaffId, staffName: targetStaff.name, date: targetDay }]);
      } else if (setShifts) {
        setShifts((prev: any[]) => prev.filter((s: any) => !(isTargetStaffRec(s) && normalizeDateStr(s.date) === normalizeDateStr(targetDay))));
      }

      setSelectedType('出勤');
      setSelectedHours(1.0);

      // 2. バックグラウンドでDB削除＆監査ログ記録（フルリフェッチ廃止・失敗時のみロールバック）
      (async () => {
        try {
          const deleteTasks: Promise<any>[] = [];
          for (const r of existing) {
            if (r.id) {
              if (onDeleteRequest) {
                deleteTasks.push(Promise.resolve(onDeleteRequest(r.id)));
              } else {
                deleteTasks.push(cloudStorage.upsertRequests([{ ...r, status: 'deleted', updatedAt: new Date().toISOString() }]));
              }
            }
          }

          if (cleanStaffId) {
            deleteTasks.push(
              Promise.resolve(
                supabase.from('shifts').delete()
                  .eq('staff_id', cleanStaffId)
                  .eq('date', targetDay)
              )
            );
          }
          if (targetStaff.name) {
            deleteTasks.push(
              Promise.resolve(
                supabase.from('shifts').delete()
                  .eq('staff_name', targetStaff.name)
                  .eq('date', targetDay)
              )
            );
          }

          await Promise.all(deleteTasks);
          markLocalMutation(5000);

          await recordAuditLog({
            operatorId: profile?.id,
            operatorName: profile?.name || '管理者',
            targetStaffId: targetStaff.id,
            targetStaffName: targetStaff.name,
            actionType: 'SHIFT_UPDATE',
            targetDate: targetDay,
            details: `${targetStaff.name}さんの予定（${targetDay}）を削除しました`,
            beforeData: existing
          });
        } catch (e) {
          console.error('DeleteCurrentDay background sync error (rolling back):', e);
          setRequests(prevRequestsSnap);
          if (setShifts) setShifts(prevShiftsSnap);
          Alert.alert('エラー', '削除の保存に失敗したため元に戻しました。');
        }
      })();
    };

    if (showConfirm) {
      Alert.alert('予定の削除', `${selectedDay} の予定を完全に削除しますか？`, [
        { text: 'キャンセル', style: 'cancel' },
        { text: '削除する', style: 'destructive', onPress: performDelete }
      ]);
    } else {
      await performDelete();
    }
  }, [selectedDay, selectedStaff, isSaving, requests, shifts, onDeleteRequest, setRequests, setShifts, removeLocalShifts, profile]);

  const handleConfirmShift = useCallback(async () => {
    if (!selectedDay || !selectedStaff || isSaving) return;

    if (selectedType === '空欄') {
      await handleDeleteCurrentDay(false);
      return;
    }

    const targetDay = selectedDay;
    const targetStaff = selectedStaff;
    const prevRequestsSnap = requests;
    const prevShiftsSnap = shifts || [];

    const type = selectedType;
    const now = new Date().toISOString();
    const isCustom = type === 'カスタム';
    const customName = staffCustomTitle.trim() || 'カスタム';
    const isTrip = type === '出張';
    const tripTitle = staffTripTitle.trim();
    const tripHours = (selectedHours && selectedHours > 0) ? selectedHours : maxWorkingHours;

    const newReq = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
      staffId: targetStaff.id,
      staff_id: targetStaff.id,
      staffName: targetStaff.name,
      staff_name: targetStaff.name,
      date: targetDay,
      type: type,
      customType: isCustom ? customName : (isTrip ? (tripTitle || undefined) : undefined),
      customTitle: isTrip ? (tripTitle || undefined) : undefined,
      hours: isCustom
        ? 0
        : isTrip
          ? tripHours
          : type === '特休＋時間休'
            ? (specialHours + hourlyHours)
            : type === '振替＋時間休'
              ? (4.0 + hourlyHours)
              : (type === '振替7.75' || type === '振7.75')
                ? 7.75
                : (type === '振替7.5' || type === '振7.5')
                  ? 7.5
                  : (type === '振替4' || type === '振4')
                    ? 4.0
                    : (type === '振替3.75' || type === '振3.75')
                      ? 3.75
                      : (type === '振替3.5' || type === '振3.5')
                        ? 3.5
                        : (HOUR_SELECTOR_TYPES.includes(type) ? selectedHours : null),
      details: isCustom
        ? { note: customName, customType: customName, isCustomWork: true, isManual: true, updatedAt: now }
        : isTrip
          ? { note: tripTitle || '出張', customTitle: tripTitle, customType: tripTitle, duration: tripHours, hours: tripHours, isManual: true, updatedAt: now }
          : type === '特休＋時間休'
            ? { note: '管理画面より更新', specialHours, hourlyHours, isManual: true, updatedAt: now }
            : type === '振替＋時間休'
              ? { note: '管理画面より更新', furikaeHours: 4.0, hourlyHours, isManual: true, updatedAt: now }
              : (type === '振替7.75' || type === '振7.75')
                ? { note: '振替7.75時間', furikaeHours: 7.75, duration: 7.75, hours: 7.75, isManual: true, updatedAt: now }
                : (type === '振替7.5' || type === '振7.5')
                  ? { note: '振替7.5時間', furikaeHours: 7.5, duration: 7.5, hours: 7.5, isManual: true, updatedAt: now }
                  : (type === '振替4' || type === '振4')
                    ? { note: '振替4時間', furikaeHours: 4.0, isManual: true, updatedAt: now }
                    : (type === '振替3.75' || type === '振3.75')
                      ? { note: '振替3.75時間', furikaeHours: 3.75, duration: 3.75, hours: 3.75, isManual: true, updatedAt: now }
                      : (type === '振替3.5' || type === '振3.5')
                        ? { note: '振替3.5時間', furikaeHours: 3.5, duration: 3.5, hours: 3.5, isManual: true, updatedAt: now }
                        : { note: '管理画面より更新', isManual: true, updatedAt: now },
      status: 'approved',
      createdAt: now,
      updatedAt: now,
      isShift: true,
      isManual: true,
      is_manual: true
    };

    const sT = normalizeStaffKey(targetStaff.name);
    const emailPrefix = targetStaff.email ? targetStaff.email.split('@')[0].toUpperCase() : null;
    const targetId = String(targetStaff.id || '').trim();
    const targetUserId = String(targetStaff.user_id || targetStaff.userId || '').trim();
    const isTargetStaffRec = (r: any) => {
      if (!r) return false;
      const rId = String(r.staffId || r.staff_id || r.userId || r.user_id || '').trim();
      const rName = normalizeStaffKey(r.staffName || r.staff_name || '');
      return (
        (!!targetId && rId === targetId) ||
        (!!targetUserId && rId === targetUserId) ||
        (!!sT && rName === sT) ||
        (!!emailPrefix && rName === emailPrefix)
      );
    };

    markLocalMutation(5000);

    // 1. 楽観的UI更新: requests と shifts のメモリ上ステートを即座に更新（0ms即時反映）
    setRequests((prev: any[]) => {
      const without = prev.filter((r: any) => r && !(
        isTargetStaffRec(r) && normalizeDateStr(r.date) === normalizeDateStr(targetDay)
      ));
      return [newReq, ...without];
    });

    const newShiftRecord = {
      id: newReq.id,
      staff_id: targetStaff.id,
      staff_name: targetStaff.name,
      date: targetDay,
      type: type,
      status: 'approved',
      is_manual: true,
      hours: newReq.hours,
      details: newReq.details,
      created_at: now,
      updatedAt: now,
    };

    if (upsertLocalShifts) {
      upsertLocalShifts([newShiftRecord]);
    } else if (setShifts) {
      setShifts((prev: any[]) => {
        const without = prev.filter((s: any) => s && !(
          isTargetStaffRec(s) && normalizeDateStr(s.date) === normalizeDateStr(targetDay)
        ));
        return [...without, newShiftRecord];
      });
    }

    setStaffTripTitle('');

    // 2. バックグラウンドでDB保存＆監査ログ記録（フルリフェッチ廃止・失敗時のみロールバック）
    (async () => {
      try {
        await cloudStorage.upsertRequestsAndShifts([newReq]);
        markLocalMutation(5000);

        await recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          targetStaffId: targetStaff.id,
          targetStaffName: targetStaff.name,
          actionType: 'SHIFT_UPDATE',
          targetDate: targetDay,
          details: isCustom
            ? `${targetStaff.name}さんの予定（${targetDay}）を「${customName}（カスタム出勤）」に設定しました`
            : isTrip
              ? `${targetStaff.name}さんの予定（${targetDay}）を「${tripTitle || '出張'}」に設定しました${newReq.hours ? ` (${newReq.hours}h)` : ''}`
              : `${targetStaff.name}さんの予定（${targetDay}）を「${type}」に設定しました${newReq.hours ? ` (${newReq.hours}h)` : ''}`,
          afterData: newReq
        });
      } catch (e) {
        console.error('Confirm Shift background sync error (rolling back):', e);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        Alert.alert('エラー', '保存に失敗したため変更を元に戻しました。');
      }
    })();
  }, [selectedDay, selectedStaff, isSaving, selectedType, staffCustomTitle, staffTripTitle, maxWorkingHours, selectedHours, specialHours, hourlyHours, requests, shifts, setRequests, setShifts, upsertLocalShifts, profile, handleDeleteCurrentDay]);

  const handlePrint = useCallback(() => {
    if (Platform.OS !== 'web' || !selectedStaff) return;

    try {
      const year = activeDate.getFullYear();
      const month = activeDate.getMonth() + 1;
      const dayNames = ['日', '月', '火', '水', '木', '金', '土'];

      let rowsHtml = '';
      monthInfo.forEach((d: MonthDay) => {
        if (d.empty) return;
        const resolved = resolveStaffDaySchedule(selectedStaff, d.dateStr, scheduleIndex);
        const r = resolved.record;
        const type = resolved.type;
        const h = resolved.hours;
        const dDate = new Date(d.dateStr.replace(/-/g, '/'));

        let shiftDisplay = type;
        if (resolved.isBeforeHire && !r) {
          shiftDisplay = '入職前';
        } else if (type === '出勤' || type === '日勤') {
          shiftDisplay = '出勤';
        } else if (type === '休日出勤') {
          shiftDisplay = '休日出勤';
        } else if (resolved.isCustomWork) {
          shiftDisplay = resolved.customType || type;
        } else if (type === '出張') {
          shiftDisplay = `${resolved.tripTitle || '出張'}(${h}h)`;
        } else if (type === '特休＋時間休') {
          const spHrs = r?.details?.specialHours ?? 0;
          const hrHrs = r?.details?.hourlyHours ?? 0;
          shiftDisplay = `特休${spHrs}h＋時間休${hrHrs}h`;
        } else if (type === '振替＋時間休') {
          const hrHrs = r?.details?.hourlyHours ?? (r?.hours ? Math.max(0, r.hours - 4) : 0);
          shiftDisplay = `振替4h＋時間休${hrHrs}h`;
        } else if (type === '振替7.75' || type === '振7.75') {
          shiftDisplay = '振替7.75';
        } else if (type === '振替7.5' || type === '振7.5') {
          shiftDisplay = '振替7.5';
        } else if (type === '振替3.75' || type === '振3.75') {
          shiftDisplay = '振替3.75';
        } else if (type === '振替3.5' || type === '振3.5') {
          shiftDisplay = '振替3.5';
        } else if (type === '振替4' || type === '振4') {
          shiftDisplay = '振替4';
        } else if (HOUR_SELECTOR_TYPES.includes(type) && h > 0) {
          shiftDisplay = `${type}(${h}h)`;
        }

        const dayIdx = isNaN(dDate.getTime()) ? 0 : dDate.getDay();
        const style = resolved.isBeforeHire && !r
          ? 'color: #94a3b8; background-color: #f1f5f9;'
          : (d.isH || dayIdx === 0) ? 'color: #ef4444; background-color: #fef2f2;' : (dayIdx === 6 ? 'color: #3b82f6; background-color: #eff6ff;' : '');

        rowsHtml += `
          <tr style="${style}">
            <td style="text-align: center;">${d.day}</td>
            <td style="text-align: center;">${dayNames[dayIdx]}</td>
            <td style="font-weight: bold; text-align: center;">${shiftDisplay}</td>
            <td>${r?.details?.note || ''}</td>
          </tr>
        `;
      });

      const html = `<html><head><title>個人別勤務実績表</title><style>@page { size: A4 portrait; margin: 10mm; } body { font-family: sans-serif; padding: 20px; color: #1e293b; } .header { border-bottom: 2px solid #38bdf8; padding-bottom: 15px; margin-bottom: 25px; display: flex; justify-content: space-between; align-items: center; } h1 { margin: 0; font-size: 20px; } .meta { font-size: 14px; text-align: right; } table { width: 100%; border-collapse: collapse; margin-top: 10px; } th, td { border: 1px solid #cbd5e1; padding: 10px; text-align: center; } th { background-color: #f8fafc; font-size: 13px; font-weight: bold; }</style></head><body><div class="header"><div><h1>個人別勤務実績表 (${month}月)</h1><div style="margin-top: 5px;">氏名: <strong style="font-size: 18px;">${selectedStaff.name}</strong></div></div><div class="meta">${year}年${month}月分<br/>職種: ${selectedStaff.jobType || selectedStaff.profession || ''}</div></div><table><thead><tr><th style="width: 50px;">日</th><th style="width: 50px;">曜</th><th>勤務実績 / 申請</th><th>特記事項</th></tr></thead><tbody>${rowsHtml}</tbody></table><script>window.onload=function(){window.print();};<\\/script></body></html>`;

      const printWindow = window.open('', '_blank');
      if (printWindow) {
        printWindow.document.write(html);
        printWindow.document.close();
      } else {
        Alert.alert('ポップアップ制限', '実績表のプレビューが開けませんでした。ブラウザ設定でポップアップを許可してください。');
      }
    } catch (e) {
      console.error('Print Error:', e);
      Alert.alert('エラー', 'データの生成中に問題が発生しました。');
    }
  }, [activeDate, selectedStaff, monthInfo, scheduleIndex]);

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={styles.calendarModal}>
          {/* Header */}
          <View style={styles.modalHeader}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <ThemeText variant="h2">{selectedStaff?.name || ''}</ThemeText>
                {(() => {
                  const preHireLabel = getPreHireBadgeLabel(selectedStaff);
                  const hireDateVal = getStaffHireDate(selectedStaff);
                  if (preHireLabel) {
                    return (
                      <View style={{ backgroundColor: 'rgba(168, 85, 247, 0.16)', borderColor: '#a855f7', borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                        <ThemeText variant="caption" color="#c084fc" bold style={{ fontSize: 10 }}>
                          {preHireLabel}
                        </ThemeText>
                      </View>
                    );
                  }
                  if (hireDateVal) {
                    return (
                      <View style={{ backgroundColor: 'rgba(52, 211, 153, 0.12)', borderColor: 'rgba(52, 211, 153, 0.35)', borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                        <ThemeText variant="caption" color="#34d399" bold style={{ fontSize: 10 }}>
                          🌱 入職: {formatHireDateSlash(hireDateVal)}
                        </ThemeText>
                      </View>
                    );
                  }
                  return null;
                })()}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}>
                <ThemeText variant="caption" color={COLORS.textSecondary}>
                  {activeDate.getFullYear()}年 {activeDate.getMonth() + 1}月
                </ThemeText>
                {selectedStaff && (
                  <View style={{ backgroundColor: 'rgba(56, 189, 248, 0.1)', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                    <ThemeText variant="caption" color="#38bdf8" bold>
                      休暇合計: {leaveStats.leaveHours}h
                    </ThemeText>
                  </View>
                )}
              </View>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
              {Platform.OS === 'web' && (
                <TouchableOpacity onPress={handlePrint} style={styles.iconBtn} activeOpacity={0.6}>
                  <Printer size={22} color="#38bdf8" />
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={onClose} activeOpacity={0.6}>
                <X size={24} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>

          {/* Body */}
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
            {/* Month Nav */}
            <View style={styles.calendarNav}>
              <TouchableOpacity
                onPress={() => {
                  setActiveDate(new Date(activeDate.getFullYear(), activeDate.getMonth() - 1, 1));
                  setSelectedDay(null);
                }}
                activeOpacity={0.6}
              >
                <ChevronLeft color="white" />
              </TouchableOpacity>
              <ThemeText bold>{activeDate.getMonth() + 1}月</ThemeText>
              <TouchableOpacity
                onPress={() => {
                  setActiveDate(new Date(activeDate.getFullYear(), activeDate.getMonth() + 1, 1));
                  setSelectedDay(null);
                }}
                activeOpacity={0.6}
              >
                <ChevronRight color="white" />
              </TouchableOpacity>
            </View>

            {/* Memoized Calendar Grid */}
            <CalendarGrid
              monthInfo={monthInfo}
              scheduleIndex={scheduleIndex}
              selectedStaff={selectedStaff}
              selectedDay={selectedDay}
              onDayPress={handleDayPress}
            />

            {/* Shift Editor Section */}
            {selectedDay ? (
              <View style={styles.editorSection}>
                <ThemeText bold style={{ marginBottom: 12 }}>{selectedDay} の確定</ThemeText>
                {isDateBeforeHire(selectedStaff, selectedDay) && (
                  <View style={styles.preHireWarningBox}>
                    <ThemeText variant="caption" color="#c084fc" bold>
                      🌱 この日付は入職日（{formatHireDateSlash(getStaffHireDate(selectedStaff)) || '未定'}）より前です
                    </ThemeText>
                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, marginTop: 2 }}>
                      入職日より前の日付は全体カレンダー・集計から自動除外されます（入職日以降の日付は事前にシフト登録可能です）。
                    </ThemeText>
                  </View>
                )}
                <View style={styles.typeGrid}>
                  {SHIFT_TYPES.map(type => (
                    <TouchableOpacity
                      key={type}
                      style={[styles.typeBtn, selectedType === type && styles.typeBtnActive]}
                      onPress={() => {
                        setSelectedType(type);
                        if (type === '振替7.75') {
                          setSelectedHours(7.75);
                        } else if (type === '振替7.5') {
                          setSelectedHours(7.5);
                        } else if (type === '振替3.75') {
                          setSelectedHours(3.75);
                        } else if (type === '振替3.5') {
                          setSelectedHours(3.5);
                        } else if (type === '振替4') {
                          setSelectedHours(4.0);
                        } else if (type === '出張' && (!selectedHours || selectedHours <= 1.0)) {
                          setSelectedHours(maxWorkingHours);
                        }
                      }}
                      activeOpacity={0.6}
                    >
                      <ThemeText bold={selectedType === type} color={selectedType === type ? 'white' : COLORS.textSecondary}>
                        {type}
                      </ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                {selectedType === 'カスタム' && (
                  <View style={{ marginTop: 12 }}>
                    <ThemeText variant="label" style={{ marginBottom: 6 }}>項目名 (出勤扱い・時間計算なし)</ThemeText>
                    <TextInput
                      style={styles.input}
                      placeholder="項目名を入力 (例: 外部研修)"
                      placeholderTextColor="rgba(255,255,255,0.3)"
                      value={staffCustomTitle}
                      onChangeText={setStaffCustomTitle}
                    />
                  </View>
                )}

                {selectedType === '出張' && (
                  <View style={{ marginTop: 12 }}>
                    <ThemeText variant="label" style={{ marginBottom: 6 }}>出張・研修名 (任意・未入力時は「出張」)</ThemeText>
                    <TextInput
                      style={styles.input}
                      placeholder="出張・研修名を入力 (例: 〇〇学会)"
                      placeholderTextColor="rgba(255,255,255,0.3)"
                      value={staffTripTitle}
                      onChangeText={setStaffTripTitle}
                    />
                  </View>
                )}

                {HOUR_SELECTOR_TYPES.includes(selectedType) && (
                  <View style={{ marginTop: 12 }}>
                    <ThemeText variant="label" style={{ marginBottom: 12 }}>
                      時間設定 (0.25h単位 / 上限: {maxWorkingHours}h)
                    </ThemeText>

                    {selectedType === '特休＋時間休' ? (
                      <View style={{ gap: 16 }}>
                        <View>
                          <ThemeText variant="caption" style={{ marginBottom: 6 }}>特休の時間数</ThemeText>
                          <HourStepper
                            value={specialHours}
                            onChange={setSpecialHours}
                            min={0.25}
                            max={maxWorkingHours}
                            step={0.25}
                          />
                        </View>
                        <View>
                          <ThemeText variant="caption" style={{ marginBottom: 6 }}>時間休の時間数</ThemeText>
                          <HourStepper
                            value={hourlyHours}
                            onChange={setHourlyHours}
                            min={0.25}
                            max={maxWorkingHours}
                            step={0.25}
                          />
                        </View>
                        <ThemeText variant="caption" bold style={{ marginTop: 4 }}>
                          合計時間: {(specialHours + hourlyHours).toFixed(2)}h
                        </ThemeText>
                      </View>
                    ) : selectedType === '振替＋時間休' ? (
                      <View style={{ gap: 12 }}>
                        <View style={{ backgroundColor: 'rgba(56, 189, 248, 0.12)', padding: 10, borderRadius: 8, borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.3)' }}>
                          <ThemeText variant="caption" color={COLORS.primary} bold>
                            ※ 振替4時間 ＋ 時間休 {hourlyHours.toFixed(2)}時間（合計: {(4.0 + hourlyHours).toFixed(2)}h）
                          </ThemeText>
                          <ThemeText variant="caption" style={{ color: COLORS.textSecondary, fontSize: 11, marginTop: 2 }}>
                            ※ 時間休 {hourlyHours.toFixed(2)}h が年休から消化されます（上限: {maxFurikaeHourly}h）
                          </ThemeText>
                        </View>

                        <View>
                          <ThemeText variant="caption" style={{ marginBottom: 6 }}>時間休の時間数を選択</ThemeText>
                          <View style={{ flexDirection: 'row', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                            {[1.0, 2.0, 3.0, 3.5, 3.75].filter(preset => preset <= maxFurikaeHourly).map((preset) => (
                              <TouchableOpacity
                                key={preset}
                                style={[
                                  { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: COLORS.border, backgroundColor: 'rgba(255,255,255,0.05)' },
                                  hourlyHours === preset && { backgroundColor: COLORS.primary, borderColor: COLORS.primary }
                                ]}
                                onPress={() => setHourlyHours(preset)}
                                activeOpacity={0.6}
                              >
                                <ThemeText variant="caption" bold={hourlyHours === preset} color={hourlyHours === preset ? 'white' : COLORS.text}>
                                  {preset}h
                                </ThemeText>
                              </TouchableOpacity>
                            ))}
                          </View>

                          <HourStepper
                            value={hourlyHours}
                            onChange={setHourlyHours}
                            min={0.25}
                            max={maxFurikaeHourly}
                            step={0.25}
                          />
                        </View>
                      </View>
                    ) : (
                      <HourStepper
                        value={selectedHours}
                        onChange={setSelectedHours}
                        min={0.25}
                        max={maxWorkingHours}
                        step={0.25}
                      />
                    )}
                  </View>
                )}

                {(isPrivileged || isAdminAuthenticated) && (
                  <View style={{ marginTop: 20 }}>
                    <TouchableOpacity style={styles.confirmBtn} onPress={handleConfirmShift} disabled={isSaving} activeOpacity={0.7}>
                      {isSaving ? <ActivityIndicator color="white" /> : <ThemeText bold color="white">確定</ThemeText>}
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            ) : (
              <View style={styles.placeholderSection}>
                <ThemeText color={COLORS.textSecondary}>日付をタップ</ThemeText>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  calendarModal: { backgroundColor: '#1e293b', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, maxHeight: '90%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  calendarNav: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 16, backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 8, marginBottom: 12 },
  calendarContainer: { backgroundColor: 'rgba(255,255,255,0.02)', borderRadius: 12, padding: 8, marginBottom: 16 },
  calendarRow: { flexDirection: 'row', justifyContent: 'space-around', marginBottom: 4 },
  calendarHeaderCell: { width: 44, alignItems: 'center', paddingVertical: 4 },
  calendarDayCell: { width: 44, minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 8, padding: 2 },
  calendarDayBeforeHire: { backgroundColor: 'rgba(148, 163, 184, 0.08)', opacity: 0.55, borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.16)' },
  calendarDayHireStart: { borderWidth: 1, borderColor: 'rgba(52, 211, 153, 0.55)', backgroundColor: 'rgba(52, 211, 153, 0.08)' },
  calendarDaySelected: { backgroundColor: 'rgba(56, 189, 248, 0.2)', borderWidth: 1, borderColor: '#38bdf8', opacity: 1 },
  preHireWarningBox: { backgroundColor: 'rgba(168, 85, 247, 0.12)', borderWidth: 1, borderColor: 'rgba(168, 85, 247, 0.35)', borderRadius: 10, padding: 10, marginBottom: 12 },
  statusLabelContainer: { minHeight: 18, alignItems: 'center', justifyContent: 'center', width: '100%' },
  statusLabel: { fontSize: 10, textAlign: 'center', width: '100%' },
  editorSection: { backgroundColor: 'rgba(255,255,255,0.05)', padding: 16, borderRadius: 12, marginTop: 8 },
  typeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  typeBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  typeBtnActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  input: { backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 8, padding: 12, color: 'white', fontSize: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  confirmBtn: { backgroundColor: COLORS.primary, paddingVertical: 14, borderRadius: 8, alignItems: 'center' },
  placeholderSection: { padding: 24, alignItems: 'center', justifyContent: 'center' },
  iconBtn: { padding: 4 },
});
