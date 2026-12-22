import React, { useState, useRef, useEffect, useCallback } from 'react';
import { StyleSheet, View, SafeAreaView, ScrollView, TouchableOpacity, Modal, Alert, ActivityIndicator, Platform, TextInput } from 'react-native';
import { ThemeText } from '../components/ThemeText';
import { ThemeCard } from '../components/ThemeCard';
import { COLORS, SPACING, BORDER_RADIUS } from '../theme/theme';
import { ChevronLeft, ChevronRight, Users, Shield, UserMinus, XCircle, Check, LogOut, Edit3, Trash2, Move, Copy, Calendar as CalendarIcon, ArrowRight, RotateCcw, X } from 'lucide-react-native';
import { getDayType, formatDate, getDateStr, normalizeName } from '../utils/dateUtils';
import { isHiddenBeforeHireOnDate, isDateBeforeHire, getStaffHireDate, formatHireDateSlash } from '../utils/staffUtils';
import { cloudStorage, markLocalMutation } from '../utils/cloudStorage';
import { supabase } from '../utils/supabase';
import { recordAuditLog } from '../utils/auditLogger';
import { checkIsAdmin } from '../utils/authUtils';
import {
  createScheduleIndex,
  resolveStaffDaySchedule,
  normalizeScheduleStaffKey,
  getRelatedDatesForRequest,
  parseLocalDate,
} from '../utils/scheduleResolver';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const generateSafeUuid = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

const ensureValidUuid = (rawId?: string | null): string => {
  const clean = String(rawId || '').trim();
  return UUID_REGEX.test(clean) ? clean : generateSafeUuid();
};

const formatShortMonthDay = (dateStr: string): string => {
  if (!dateStr) return '';
  const parts = String(dateStr).split('T')[0].split('-');
  if (parts.length !== 3) return dateStr;
  return `${parseInt(parts[1], 10)}/${parseInt(parts[2], 10)}`;
};

const renderWebPortal = (node: React.ReactNode): React.ReactNode => {
  if (Platform.OS === 'web' && typeof document !== 'undefined' && document.body) {
    try {
      const reactDom = require('react-dom');
      if (reactDom && typeof reactDom.createPortal === 'function') {
        return reactDom.createPortal(node, document.body);
      }
    } catch {
      // フォールバック: 通常描画
    }
  }
  return node;
};

const formatShiftDisplayType = (item: any): string => {
  if (!item) return 'シフト';
  const type = String(item.type || '出勤').trim();
  const customName = item.customType || item.details?.customType;
  const tripName =
    type === '出張'
      ? (item.customTitle ||
          item.customType ||
          item.details?.customTitle ||
          item.details?.customType ||
          (item.details?.note &&
          !['出張', '手動割当', '管理画面よりクイック変更', '管理画面より更新'].includes(item.details?.note)
            ? item.details?.note
            : ''))
      : '';
  const hours = item.hours ?? item.details?.duration ?? item.details?.hours ?? null;

  if (type === 'カスタム' || (type !== '出張' && customName)) {
    return `${customName || 'カスタム'}`;
  }
  if (type === '出張') {
    const base = tripName || '出張';
    return hours ? `${base}(${hours}h)` : base;
  }
  if ((type === '時間休' || type === '時間給' || type === '特休') && hours && Number(hours) > 0) {
    return `${type}(${hours}h)`;
  }
  return type;
};

const toDbShiftRow = (row: any) => ({
  id: ensureValidUuid(row.id),
  staff_id: String(row.staff_id || row.staffId || '').trim(),
  staff_name: row.staff_name || row.staffName || '',
  date: String(row.date || '').split('T')[0],
  type: row.type || '出勤',
  status: row.status || 'approved',
  is_manual: row.is_manual !== undefined ? !!row.is_manual : (row.isManual !== undefined ? !!row.isManual : true),
  hours: row.hours ?? null,
  details: row.details || {},
});

const toDbRequestRow = (row: any) => ({
  id: ensureValidUuid(row.id),
  staff_id: String(row.staff_id || row.staffId || '').trim(),
  staff_name: row.staff_name || row.staffName || '',
  date: String(row.date || '').split('T')[0],
  type: row.type || '出勤',
  status: row.status || 'approved',
  reason: row.reason || '管理者による調整',
  hours: row.hours ?? null,
  details: row.details || {},
  is_manual: row.is_manual !== undefined ? !!row.is_manual : (row.isManual !== undefined ? !!row.isManual : true),
});

interface DraggingShiftState {
  itemObj: any;
  fromDateStr: string;
  staffId: string;
  staffName: string;
  chipKey: string;
}

interface UndoMovePayload {
  staff: any;
  staffId: string;
  staffName: string;
  fromDateStr: string;
  toDateStr: string;
  shiftType: string;
  shiftLabel: string;
  hours: number | null;
  details: any;
  customType?: string;
  customTitle?: string;
  isApprovedStaffRequest: boolean;
  movedShiftId: string;
  fromOverrideShiftId?: string;
  prevFromShifts: any[];
  prevFromRequests: any[];
  prevToShifts: any[];
  prevToRequests: any[];
}

interface CalendarToastState {
  type: 'success' | 'error' | 'warning';
  message: string;
  undoPayload?: UndoMovePayload;
}

const getSeasonalTheme = (month: number) => {
  const themes: Record<number, { icon: string, color: string }> = {
    0: { icon: '🎍', color: '#be123c' }, // Jan
    1: { icon: '❄️', color: '#0ea5e9' }, // Feb
    2: { icon: '🌸', color: '#f472b6' }, // Mar
    3: { icon: '🌱', color: '#10b981' }, // Apr
    4: { icon: '🎏', color: '#3b82f6' }, // May
    5: { icon: '☔', color: '#6366f1' }, // Jun
    6: { icon: '🎋', color: '#fbbf24' }, // Jul
    7: { icon: '🌻', color: '#f59e0b' }, // Aug
    8: { icon: '🎑', color: '#8b5cf6' }, // Sep
    9: { icon: '🎃', color: '#f97316' }, // Oct
    10: { icon: '🍁', color: '#ea580c' }, // Nov
    11: { icon: '🎄', color: '#ef4444' }, // Dec
  };
  return themes[month] || { icon: '📅', color: COLORS.primary };
};

interface CalendarScreenProps {
  requests: any[];
  setRequests: (requests: any[] | ((prev: any[]) => any[])) => void;
  weekdayLimit: number;
  holidayLimit: number;
  saturdayLimit: number;
  sundayLimit: number;
  publicHolidayLimit: number;
  profile: any;
  staffList: any[];
  isAdminAuthenticated: boolean;
  monthlyLimits: Record<string, { weekday: number, sat: number, sun: number, pub: number }>;
  staffViewMode?: boolean;
  currentDate: Date;
  setCurrentDate: (d: Date | ((prev: Date) => Date)) => void;
  onDeleteRequest: (id: string) => void;
  onDeleteRequests?: (ids: string[]) => void;
  approveRequest?: (id: string, status: string) => void;
  onLogout?: () => void;
}

// ─────────────────────────────────────────────
// [BUILD: VERSION 55.0 - UNIFIED SYNC LOGIC]
// ─────────────────────────────────────────────

export const CalendarScreen: React.FC<any> = ({ 
  requests, setRequests,
  profile, staffList, isAdminAuthenticated, monthlyLimits, staffViewMode = false,
  currentDate, setCurrentDate, onDeleteRequest, onDeleteRequests, approveRequest,
  onLogout,
  shifts, setShifts, fetchShifts, isLoadingShifts, upsertLocalShifts, removeLocalShifts, // [V77.0] 楽観的UI更新用ハンドラを受け取る
  weekdayLimit, saturdayLimit, sundayLimit, publicHolidayLimit
}) => {
  const [selectedDate, setSelectedDate] = useState(currentDate);
  const [isAddStaffModalVisible, setIsAddStaffModalVisible] = useState(false);
  const [selectedStaffToAdd, setSelectedStaffToAdd] = useState<string[]>([]);
  const [selectedType, setSelectedType] = useState('出勤');
  const [customTitle, setCustomTitle] = useState('');
  const [tripTitle, setTripTitle] = useState('');
  const [hourlyDuration, setHourlyDuration] = useState(1.0);
  const [adminSpecialHours, setAdminSpecialHours] = useState(1.0);
  const [adminHourlyHours, setAdminHourlyHours] = useState(1.0);
  const [isTypeModalVisible, setIsTypeModalVisible] = useState(false);

  // --- クイック編集・アクションモーダル用 State ---
  const [selectedShiftToEdit, setSelectedShiftToEdit] = useState<any | null>(null);
  const [editActionTab, setEditActionTab] = useState<'type' | 'move' | 'copy' | 'delete'>('type');
  const [newEditType, setNewEditType] = useState<string>('出勤');
  const [editCustomTitle, setEditCustomTitle] = useState('');
  const [editTripTitle, setEditTripTitle] = useState('');
  const [newEditHours, setNewEditHours] = useState<number>(1.0);
  const [newEditSpecialHours, setNewEditSpecialHours] = useState<number>(1.0);
  const [newEditHourlyHours, setNewEditHourlyHours] = useState<number>(1.0);
  const [targetMoveDate, setTargetMoveDate] = useState<string>('');
  const [moveTargetMonth, setMoveTargetMonth] = useState<Date>(currentDate);
  const [targetCopyDate, setTargetCopyDate] = useState<string>('');
  const [copyTargetMonth, setCopyTargetMonth] = useState<Date>(currentDate);
  const [isProcessingShift, setIsProcessingShift] = useState<boolean>(false);

  // --- ドラッグ＆ドロップ移動 & Undoトースト用 State / Ref (トップレベル配置厳守) ---
  const [draggingShift, setDraggingShift] = useState<DraggingShiftState | null>(null);
  const [dragOverDateStr, setDragOverDateStr] = useState<string | null>(null);
  const [calendarToast, setCalendarToast] = useState<CalendarToastState | null>(null);
  const [isUndoingMove, setIsUndoingMove] = useState<boolean>(false);
  const toastTimerRef = useRef<any>(null);
  const justDraggedAtRef = useRef<number>(0);

  const showCalendarToast = useCallback((toast: CalendarToastState, durationMs: number = 7000) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setCalendarToast(toast);
    if (durationMs > 0) {
      toastTimerRef.current = setTimeout(() => {
        setCalendarToast(null);
        toastTimerRef.current = null;
      }, durationMs);
    }
  }, []);

  const dismissCalendarToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setCalendarToast(null);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const currentMonthKey = `${currentDate.getFullYear()}-${currentDate.getMonth()}`;
  const currentMonthPrefix = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;

  React.useEffect(() => {
    // If current selected date is not in the active month, reset it to the 1st of that month
    if (selectedDate.getMonth() !== currentDate.getMonth() || selectedDate.getFullYear() !== currentDate.getFullYear()) {
      setSelectedDate(new Date(currentDate.getFullYear(), currentDate.getMonth(), 1));
    }
  }, [currentMonthKey]);

  const normalize = normalizeScheduleStaffKey;

  const normalizeDate = (d: string) => {
    if (!d) return '';
    const clean = String(d).split('T')[0];
    const parts = clean.split('-');
    if (parts.length !== 3) return clean;
    return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  };

  // 【Single Source of Truth】個人カレンダーと100%同一の共通予定インデックスを構築
  const scheduleIndex = React.useMemo(
    () => createScheduleIndex(requests, shifts, staffList),
    [requests, shifts, staffList]
  );

  const isPrivileged = ((checkIsAdmin(undefined, profile) || isAdminAuthenticated) && !staffViewMode);
  const isAdmin = isPrivileged;

  const getDetailedDayInfo = (date: Date) => {
    const dateStr = normalizeDate(getDateStr(date)); // YYYY-MM-DD (正規化)
    const working: any[] = [];
    const off: any[] = [];

    (staffList || []).forEach(staff => {
      if (!staff || !staff.name) return;

      const status = staff.status?.trim() || '通常';
      const start = (staff.leave_start_date || staff.leaveStartDate || '').trim();
      const end = (staff.leave_end_date || staff.leaveEndDate || '').trim();
      const isLeavePeriod = (start && end) ? (start <= dateStr && dateStr <= end) : start ? (start <= dateStr) : end ? (dateStr <= end) : true;
      const isPreHireHidden = isHiddenBeforeHireOnDate(staff, dateStr);
      const isInactive = (status === '長期休暇' && isLeavePeriod) || status === '無効' || isPreHireHidden;
      if (isInactive) return;

      const resolved = resolveStaffDaySchedule(staff, date, scheduleIndex);
      const item = {
        staff,
        type: resolved.type,
        customType: resolved.customType,
        customTitle: resolved.tripTitle,
        requestId: resolved.requestId,
        isManual: resolved.isManual,
        isHomeVisit: resolved.isHomeVisit,
        isAssistant: resolved.isAssistant,
        isExceptionTransfer: resolved.isExceptionTransfer,
        status: resolved.status,
        hours: resolved.hours,
        details: resolved.details,
        rawItem: resolved.record || resolved,
        date: resolved.dateStr,
      };

      if (resolved.category === 'working') {
        working.push(item);
      } else {
        off.push(item);
      }
    });

    return { working, off };
  };

  const TARGET_UUID = scheduleIndex.staffLookup.sakumaUuid;

  // 表示対象月の全日の出勤/休暇情報を事前キャッシュ（日付タップ・モーダル開閉時の31日分再計算をゼロ化）
  const monthDayInfoMap = React.useMemo(() => {
    const cache = new Map<string, { working: any[]; off: any[] }>();
    const y = currentDate.getFullYear();
    const m = currentDate.getMonth();
    const totalDays = new Date(y, m + 1, 0).getDate();
    for (let day = 1; day <= totalDays; day++) {
      const d = new Date(y, m, day);
      const dKey = normalizeDate(getDateStr(d));
      cache.set(dKey, getDetailedDayInfo(d));
    }
    return cache;
  }, [currentMonthPrefix, scheduleIndex, staffList]);

  const selectedDateKey = normalizeDate(getDateStr(selectedDate));
  const { working: workingStaffRaw, off: offStaffRaw } = monthDayInfoMap.get(selectedDateKey) || getDetailedDayInfo(selectedDate);

  // 振替＋時間休でかつ最大制限に達しているスタッフを特定するヘルパー (共通リゾルバ結果を利用)
  const isTargetException = (item: any) => {
    if (!item || !item.staff) return false;
    if (typeof item.isExceptionTransfer === 'boolean') return item.isExceptionTransfer;
    const itemType = String(item.type || item.details?.type || '').trim();
    if (['振替7.75', '振7.75', '振替7.5', '振7.5', '振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5', '午前休', '午後休', '時間休', '時間給'].includes(itemType)) {
      return false;
    }
    const isTransferType = itemType.includes('振替') ||
                           (item.status || '').includes('振替') ||
                           itemType.includes('振休') ||
                           (item.status || '').includes('振休');
    const isAs = item.isAssistant || item.staff?.jobType === '助手' || item.staff?.role === '助手';
    const limit = isAs ? 7.5 : 7.75;
    let duration = item.hours ??
                   item.partialLeaveHours ??
                   item.leaveHours ??
                   item.details?.partialLeaveHours ??
                   item.details?.duration ??
                   item.details?.hours ?? 0;
    if (isTransferType && !['振替7.75', '振7.75', '振替7.5', '振7.5', '振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5', '振替＋時間休'].includes(itemType)) {
      duration = limit;
    }
    return isTransferType && duration >= limit;
  };

  // workingStaff から対象を除外
  const workingStaff = workingStaffRaw.filter(w => !isTargetException(w));

  // offStaff に対象が含まれていなければ追加（workingStaffRaw から移動）
  const exceptionFromWorking = workingStaffRaw.filter(w => isTargetException(w));
  const offStaff = [...offStaffRaw];
  
  exceptionFromWorking.forEach(w => {
    // 既に offStaff に同じ staff.id がいなければ追加
    if (!offStaff.some(o => o.staff.id === w.staff.id)) {
      offStaff.push(w);
    }
  });
  const currentDayType = getDayType(selectedDate);
  const monthStr = `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, '0')}`;
  const currentMonthly = monthlyLimits[monthStr] || { weekday: weekdayLimit, sat: saturdayLimit, sun: sundayLimit, pub: publicHolidayLimit };
  const rawLimit = currentDayType === 'weekday' ? currentMonthly.weekday : 
                   currentDayType === 'sat' ? currentMonthly.sat :
                   currentDayType === 'sun' ? currentMonthly.sun :
                   currentMonthly.pub;
  const currentLimit = Number(rawLimit) || (currentDayType === 'weekday' ? 12 : 1);

  const handleDeleteShift = async (staffName: string, requestId: string, isManual: boolean, wasWorking: boolean) => {
    Alert.alert(
      'シフトの解除・調整',
      `${staffName} さんの当日の予定を削除または変更しますか？`,
      [
        { text: 'キャンセル', style: 'cancel' },
        { 
          text: '実行する', 
          style: 'destructive', 
          onPress: async () => {
            const dateStr = normalizeDate(getDateStr(selectedDate));
            const staff = staffList.find((s: any) => normalize(s.name) === normalize(staffName));
            const cleanStaffId = staff?.id ? String(staff.id).trim() : '';
            const normTargetName = normalize(staffName);

            const isMatchStaffRecord = (r: any) => {
              if (!r || normalizeDate(r.date) !== dateStr) return false;
              const rStaffId = String(r.staff_id || r.staffId || r.user_id || r.userId || '').trim();
              const rStaffName = normalize(r.staff_name || r.staffName || '');
              return (!!cleanStaffId && rStaffId === cleanStaffId) || (!!normTargetName && rStaffName === normTargetName);
            };

            // 1. 対象スタッフ・対象日のリクエストをすべて特定
            const manualRequestIds = requests
              .filter((r: any) => isMatchStaffRecord(r) && !String(r.id).startsWith('auto-'))
              .map((r: any) => r.id);

            const prevRequestsSnap = requests;
            const prevShiftsSnap = shifts || [];
            markLocalMutation(5000);

            // 2. 楽観的UI更新: requests と shifts を即座に更新（フルリフェッチ廃止）
            setRequests((prev: any[]) => prev.filter(r => !isMatchStaffRecord(r)));
            if (removeLocalShifts) {
              removeLocalShifts([{ staffId: cleanStaffId, staffName, date: dateStr }]);
            } else if (setShifts) {
              setShifts((prev: any[]) => prev.filter(s => !isMatchStaffRecord(s)));
            }

            // 3. バックグラウンドでDB削除＆監査ログ記録（失敗時のみロールバック）
            (async () => {
              try {
                const tasks: Promise<any>[] = [];
                if (manualRequestIds.length > 0) {
                  if (onDeleteRequests) {
                    tasks.push(Promise.resolve(onDeleteRequests(manualRequestIds)));
                  } else {
                    for (const id of manualRequestIds) {
                      tasks.push(Promise.resolve(onDeleteRequest(id)));
                    }
                  }
                }
                if (cleanStaffId) {
                  tasks.push(
                    Promise.resolve(
                      supabase.from('shifts').delete()
                        .eq('staff_id', cleanStaffId)
                        .eq('date', dateStr)
                    )
                  );
                }
                if (staffName) {
                  tasks.push(
                    Promise.resolve(
                      supabase.from('shifts').delete()
                        .eq('staff_name', staffName)
                        .eq('date', dateStr)
                    )
                  );
                }
                await Promise.all(tasks);
                markLocalMutation(5000);

                await recordAuditLog({
                  operatorId: profile?.id,
                  operatorName: profile?.name || '管理者',
                  targetStaffId: staff?.id,
                  targetStaffName: staffName,
                  actionType: 'SHIFT_UPDATE',
                  targetDate: dateStr,
                  details: `${staffName}さんのシフト（${dateStr}）を解除・リセットしました`,
                });
              } catch (e: any) {
                console.error('handleDeleteShift background sync error (rolling back):', e);
                setRequests(prevRequestsSnap);
                if (setShifts) setShifts(prevShiftsSnap);
                Alert.alert('エラー', 'シフトの解除保存に失敗したため元に戻しました。');
              }
            })();
          }
        }
      ]
    );
  };

  const handleAddStaff = async (staffNames: string[]) => {
    if (!isAdmin) {
      Alert.alert('権限エラー', 'シフトの追加・変更は管理者のみ可能です。');
      return;
    }
    const dateStr = normalizeDate(getDateStr(selectedDate));
    const prevRequestsSnap = requests;
    const prevShiftsSnap = shifts || [];

    if (selectedType === '空欄') {
      const staffs = staffNames.map(name => staffList.find((s: any) => normalize(s.name) === normalize(name) || s.id === name));
      const staffIds = staffs.filter(Boolean).map((s: any) => String(s.id).trim()).filter((id: string) => id.length > 0);
      const staffIdSet = new Set(staffIds);
      const nameSet = new Set(staffNames.map(n => normalize(n)));

      const isTargetClearRecord = (r: any) => {
        if (!r || normalizeDate(r.date) !== dateStr) return false;
        const rStaffId = String(r.staff_id || r.staffId || r.user_id || r.userId || '').trim();
        const rStaffName = normalize(r.staff_name || r.staffName || '');
        return (!!rStaffId && staffIdSet.has(rStaffId)) || (!!rStaffName && nameSet.has(rStaffName));
      };

      const idsToDelete = requests
        .filter((r: any) => isTargetClearRecord(r) && !String(r.id).startsWith('auto-'))
        .map((r: any) => r.id);

      markLocalMutation(5000);

      // 1. 楽観的UI更新: 即座にモーダルを閉じ、requests & shifts から対象を除外
      setRequests((prev: any[]) => prev.filter(r => !idsToDelete.includes(r.id) && !isTargetClearRecord(r)));
      if (removeLocalShifts) {
        removeLocalShifts(staffNames.map((name, i) => ({ staffId: staffs[i]?.id, staffName: staffs[i]?.name || name, date: dateStr })));
      } else if (setShifts) {
        setShifts((prev: any[]) => prev.filter(s => !isTargetClearRecord(s)));
      }

      setIsAddStaffModalVisible(false);
      setIsTypeModalVisible(false);
      setSelectedStaffToAdd([]);

      // 2. バックグラウンドでDB削除＆監査ログ記録（フルリフェッチ廃止）
      (async () => {
        try {
          const tasks: Promise<any>[] = [];
          if (idsToDelete.length > 0) {
            if (onDeleteRequests) {
              tasks.push(Promise.resolve(onDeleteRequests(idsToDelete)));
            } else {
              for (const id of idsToDelete) {
                tasks.push(Promise.resolve(onDeleteRequest(id)));
              }
            }
          }
          if (staffIds.length > 0) {
            tasks.push(
              Promise.resolve(
                supabase.from('shifts').delete()
                  .in('staff_id', staffIds)
                  .eq('date', dateStr)
              )
            );
          }
          const rawNames = staffs.map((st, idx) => st?.name || staffNames[idx]).filter(Boolean);
          if (rawNames.length > 0) {
            tasks.push(
              Promise.resolve(
                supabase.from('shifts').delete()
                  .in('staff_name', rawNames)
                  .eq('date', dateStr)
              )
            );
          }
          await Promise.all(tasks);
          markLocalMutation(5000);

          for (const name of staffNames) {
            const st = staffList.find((s: any) => normalizeName(s.name) === normalizeName(name) || s.id === name);
            await recordAuditLog({
              operatorId: profile?.id,
              operatorName: profile?.name || '管理者',
              targetStaffId: st?.id,
              targetStaffName: st?.name || name,
              actionType: 'SHIFT_UPDATE',
              targetDate: dateStr,
              details: `${st?.name || name}さんのシフト（${dateStr}）をクリアしました`,
            });
          }
        } catch (err: any) {
          console.error('[Optimistic] Clear shift failed (rolling back):', err);
          setRequests(prevRequestsSnap);
          if (setShifts) setShifts(prevShiftsSnap);
          Alert.alert('エラー', 'シフトのクリア保存に失敗したため元に戻しました。');
        }
      })();
      return;
    }

    const isCustom = selectedType === 'カスタム';
    const cTitle = customTitle.trim() || 'カスタム';
    const isTrip = selectedType === '出張';
    const tTitle = tripTitle.trim();
    const nowIso = new Date().toISOString();

    const newReqs = staffNames.map(nameOrId => {
      const staff = staffList.find((s: any) => s.id === nameOrId || normalizeName(s.name) === normalizeName(nameOrId));
      const finalName = staff ? staff.name : nameOrId;
      const sId = staff ? staff.id : undefined;
      const newId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
      const customVal = isCustom ? cTitle : (isTrip && tTitle ? tTitle : undefined);
      return {
        id: newId,
        staffId: sId,
        staff_id: sId,
        staffName: finalName,
        staff_name: finalName,
        date: dateStr,
        type: selectedType,
        customType: customVal,
        customTitle: customVal,
        status: 'approved',
        reason: isCustom ? `カスタム出勤: ${cTitle}` : (isTrip && tTitle ? `出張: ${tTitle}` : '管理者による調整'),
        isManual: true,
        is_manual: true,
        hours: isCustom
          ? 0
          : isTrip
            ? (hourlyDuration && hourlyDuration > 0 ? hourlyDuration : (staff?.jobType === '助手' || staff?.role === '助手' ? 7.5 : 7.75))
            : selectedType === '特休＋時間休'
              ? (adminSpecialHours + adminHourlyHours)
              : selectedType === '振替＋時間休'
                ? (4.0 + adminHourlyHours)
                : (selectedType === '振替7.75' || selectedType === '振7.75')
                  ? 7.75
                  : (selectedType === '振替7.5' || selectedType === '振7.5')
                    ? 7.5
                    : (selectedType === '振替4' || selectedType === '振4')
                      ? 4.0
                      : (selectedType === '振替3.75' || selectedType === '振3.75')
                        ? 3.75
                        : (selectedType === '振替3.5' || selectedType === '振3.5')
                          ? 3.5
                          : (['時間休', '時間給', '特休'].includes(selectedType))
                            ? hourlyDuration
                            : null,
        details: isCustom
          ? { note: cTitle, customType: cTitle, isCustomWork: true, isManual: true }
          : isTrip
            ? { 
                note: tTitle || '出張', 
                customTitle: tTitle, 
                customType: tTitle, 
                duration: (hourlyDuration && hourlyDuration > 0 ? hourlyDuration : (staff?.jobType === '助手' || staff?.role === '助手' ? 7.5 : 7.75)), 
                hours: (hourlyDuration && hourlyDuration > 0 ? hourlyDuration : (staff?.jobType === '助手' || staff?.role === '助手' ? 7.5 : 7.75)), 
                isManual: true 
              }
            : selectedType === '特休＋時間休'
              ? { note: '手動割当', specialHours: adminSpecialHours, hourlyHours: adminHourlyHours, isManual: true }
              : selectedType === '振替＋時間休'
                ? { note: '手動割当', furikaeHours: 4.0, hourlyHours: adminHourlyHours, isManual: true }
                : (selectedType === '振替7.75' || selectedType === '振7.75')
                  ? { note: '振替7.75時間', furikaeHours: 7.75, duration: 7.75, hours: 7.75, isManual: true }
                  : (selectedType === '振替7.5' || selectedType === '振7.5')
                    ? { note: '振替7.5時間', furikaeHours: 7.5, duration: 7.5, hours: 7.5, isManual: true }
                    : (selectedType === '振替4' || selectedType === '振4')
                      ? { note: '振替4時間', furikaeHours: 4.0, isManual: true }
                      : (selectedType === '振替3.75' || selectedType === '振3.75')
                        ? { note: '振替3.75時間', furikaeHours: 3.75, duration: 3.75, hours: 3.75, isManual: true }
                        : (selectedType === '振替3.5' || selectedType === '振3.5')
                          ? { note: '振替3.5時間', furikaeHours: 3.5, duration: 3.5, hours: 3.5, isManual: true }
                          : { note: '手動割当', isManual: true },
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    });

    // UUID解決チェック
    const validReqs = newReqs.filter(r => {
      if (!r.staff_id) {
        console.error('[V75.2] Failed to resolve UUID for staff:', r.staffName);
        Alert.alert('保存エラー', `${r.staffName}さんのUUIDを特定できません。名簿を確認してください。`);
        return false;
      }
      return true;
    });
    if (validReqs.length === 0) return;

    markLocalMutation(5000);

    // 1. 楽観的UI更新: モーダルを即閉じ、requests & shifts を即座に差分反映
    const targetStaffIdSet = new Set(validReqs.map(r => String(r.staff_id).trim()));
    const targetNameSet = new Set(validReqs.map(r => normalize(r.staffName)));
    setRequests((prev: any[]) => {
      const without = prev.filter(r => !(normalizeDate(r.date) === dateStr && (targetStaffIdSet.has(String(r.staff_id || r.staffId || '').trim()) || targetNameSet.has(normalize(r.staff_name || r.staffName || '')))));
      return [...without, ...validReqs];
    });

    const shiftPayloads = validReqs.map(r => ({
      id: r.id,
      staff_id: r.staff_id,
      staff_name: r.staffName,
      date: r.date,
      type: r.type,
      status: 'approved',
      is_manual: true,
      hours: r.hours,
      details: r.details,
      created_at: nowIso,
      updatedAt: nowIso,
    }));

    if (upsertLocalShifts) {
      upsertLocalShifts(shiftPayloads);
    } else if (setShifts) {
      setShifts((prev: any[]) => {
        const without = prev.filter(s => !(normalizeDate(s.date) === dateStr && (targetStaffIdSet.has(String(s.staff_id || s.staffId || '').trim()) || targetNameSet.has(normalize(s.staff_name || s.staffName || '')))));
        return [...without, ...shiftPayloads];
      });
    }

    setIsAddStaffModalVisible(false);
    setIsTypeModalVisible(false);
    setSelectedStaffToAdd([]);
    setSelectedType('出勤');
    setCustomTitle('');
    setTripTitle('');

    // 2. バックグラウンドでDB保存＆監査ログ記録（フルリフェッチ廃止・失敗時のみロールバック）
    (async () => {
      try {
        const dbShiftRows = validReqs.map(r => ({
          id: r.id,
          staff_id: r.staff_id,
          staff_name: r.staffName,
          date: r.date,
          type: r.type,
          status: 'approved',
          is_manual: true,
          hours: r.hours,
          details: { ...r.details, isManual: true, updatedAt: r.updatedAt }
        }));
        const dbReqRows = validReqs.map(r => ({
          id: r.id,
          staff_id: r.staff_id,
          staff_name: r.staffName,
          date: r.date,
          type: r.type,
          status: 'approved',
          reason: r.reason,
          hours: r.hours,
          details: { ...r.details, isManual: true, updatedAt: r.updatedAt },
          is_manual: true
        }));

        const [{ error: sErr }, { error: rErr }] = await Promise.all([
          supabase.from('shifts').upsert(dbShiftRows),
          supabase.from('requests').upsert(dbReqRows),
        ]);
        markLocalMutation(5000);

        if (sErr) throw sErr;
        if (rErr) throw rErr;

        for (const r of validReqs) {
          await recordAuditLog({
            operatorId: profile?.id,
            operatorName: profile?.name || '管理者',
            targetStaffId: r.staff_id || r.staffId,
            targetStaffName: r.staffName,
            actionType: 'SHIFT_UPDATE',
            targetDate: r.date,
            details: r.type === 'カスタム'
              ? `${r.staffName}さんのシフト（${r.date}）を「${r.customType || 'カスタム'}（カスタム出勤）」に設定しました`
              : r.type === '出張'
                ? `${r.staffName}さんのシフト（${r.date}）を「${r.customTitle || '出張'}」(${r.hours}h)に設定しました`
                : `${r.staffName}さんのシフト（${r.date}）を「${r.type}」に設定しました${r.hours ? ` (${r.hours}h)` : ''}`,
            afterData: r,
          });
        }
      } catch (err: any) {
        console.error('[V75.2] Critical Save Failure (rolling back):', err);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        Alert.alert('DB保存失敗', `保存に失敗したため変更を元に戻しました: ${err?.message || '不明なエラー'}`);
      }
    })();
  };

  // --- 1. シフト移動処理 (ドラッグ＆ドロップ・モーダル共通 / 楽観的UI更新 + 安全ガード + Undo対応) ---
  const handleMoveShift = async (
    item: any,
    fromDateStr: string,
    toDateStr: string,
    options?: { source?: 'drag' | 'modal' }
  ) => {
    if (!isAdmin) {
      Alert.alert('権限エラー', 'シフトの移動は管理者のみ可能です。');
      return;
    }
    if (!item || !fromDateStr || !toDateStr || fromDateStr === toDateStr) {
      return;
    }

    const staff = staffList.find(
      (s: any) =>
        s.id === item.staff?.id ||
        s.id === item.staffId ||
        normalizeName(s.name) === normalizeName(item.staff?.name || item.staffName || item.name)
    );
    if (!staff || !staff.id) {
      showCalendarToast({ type: 'error', message: '対象スタッフの情報を特定できませんでした。' }, 4500);
      return;
    }

    // 1. 入職前ガード
    if (isDateBeforeHire(staff, toDateStr)) {
      const hireDate = getStaffHireDate(staff);
      const msg = hireDate
        ? `⛔ ${staff.name} さんは入職日（${formatHireDateSlash(hireDate)}）より前には移動できません`
        : `⛔ ${staff.name} さんは入職前のため ${formatShortMonthDay(toDateStr)} へ移動できません`;
      showCalendarToast({ type: 'error', message: msg }, 5000);
      return;
    }

    const cleanStaffId = String(staff.id).trim();
    const staffName = staff.name;
    const normStaffName = normalize(staffName);
    const shiftType = item.type || '出勤';
    const customType = item.customType || item.details?.customType;
    const customTitle = item.customTitle || item.rawItem?.customTitle || item.details?.customTitle;
    const hours = item.hours ?? item.details?.duration ?? item.details?.hours ?? null;
    const baseDetails = item.details ? { ...item.details } : { note: options?.source === 'drag' ? 'カレンダーよりドラッグ移動' : '管理画面より日付移動' };
    const shiftLabel = formatShiftDisplayType({ ...item, type: shiftType, customType, customTitle, hours, details: baseDetails });

    const isMatchStaffOnDate = (rec: any, targetDate: string) => {
      if (!rec || normalizeDate(rec.date) !== targetDate) return false;
      const rStaffId = String(rec.staff_id || rec.staffId || rec.user_id || rec.userId || '').trim();
      const rStaffName = normalize(rec.staff_name || rec.staffName || rec.name || '');
      return (!!cleanStaffId && rStaffId === cleanStaffId) || (!!normStaffName && rStaffName === normStaffName);
    };

    const excludedStatusSet = new Set([
      'pending', '申請中', 'rejected', '却下', 'deleted', '削除', 'removed',
      'superseded', 'canceled', 'cancelled', 'キャンセル', '取り消し', '申請取消',
    ]);

    // 2. 承認済み申請（requests 由来）かどうかの判定
    const sourceRecord = item.rawItem?.rawItem || item.rawItem || null;
    const matchingSourceApprovedReqs = (requests || []).filter((r: any) => {
      if (!r) return false;
      const st = String(r.status || '').trim().toLowerCase();
      if (excludedStatusSet.has(st)) return false;
      const rStaffId = String(r.staff_id || r.staffId || r.user_id || r.userId || '').trim();
      const rStaffName = normalize(r.staff_name || r.staffName || r.name || '');
      if (!((!!cleanStaffId && rStaffId === cleanStaffId) || (!!normStaffName && rStaffName === normStaffName))) {
        return false;
      }
      if (normalizeDate(r.date) === fromDateStr) return true;
      return getRelatedDatesForRequest(r).includes(fromDateStr);
    });

    const isExpandedMultiDay =
      sourceRecord?._scheduleSource === 'request_expanded' ||
      matchingSourceApprovedReqs.some((r: any) =>
        ['公休変更', '休日出勤変更', '休日出勤＋公休変更'].includes(String(r.type || '').trim())
      );

    const isApprovedStaffRequest =
      isExpandedMultiDay ||
      sourceRecord?._scheduleSource === 'request' ||
      matchingSourceApprovedReqs.some(
        (r: any) => !(r.is_manual === true || r.isManual === true || r.details?.isManual === true)
      );

    const fromDayType = getDayType(parseLocalDate(fromDateStr));
    const fromDefaultType = fromDayType === 'weekday' ? '出勤' : '公休';

    if (isApprovedStaffRequest && Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const okApproved = window.confirm(
        `${staffName} さんの ${formatShortMonthDay(fromDateStr)} の「${shiftLabel}」は承認済み申請に紐づいています。\n` +
          `${formatShortMonthDay(toDateStr)} へ移動すると、申請データの整合性を保ったまま shifts 側の手動確定（上書き）として反映します（元日は「${fromDefaultType}」で手動上書き）。\n\n移動してよろしいですか？`
      );
      if (!okApproved) return;
    }

    // 3. 移動先の重複・上書き確認
    const existingTargetResolved = resolveStaffDaySchedule(staff, toDateStr, scheduleIndex);
    const toDayType = getDayType(parseLocalDate(toDateStr));
    const toDefaultType = toDayType === 'weekday' ? '出勤' : '公休';
    const hasExistingTargetShift =
      !!existingTargetResolved.record &&
      (existingTargetResolved.type !== toDefaultType || existingTargetResolved.isManual);

    if (hasExistingTargetShift) {
      const existingLabel = formatShiftDisplayType(existingTargetResolved);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        const okOverwrite = window.confirm(
          `${staffName} さんの ${formatShortMonthDay(toDateStr)} には既に「${existingLabel}」が登録されています。\n` +
            `「${shiftLabel}」で上書きして移動しますか？`
        );
        if (!okOverwrite) return;
      }
    }

    const nowIso = new Date().toISOString();
    const newId = generateSafeUuid();
    const fromOverrideShiftId = isApprovedStaffRequest ? generateSafeUuid() : undefined;

    const newMovedShift = {
      id: newId,
      staff_id: cleanStaffId,
      staffId: cleanStaffId,
      staff_name: staffName,
      staffName: staffName,
      date: toDateStr,
      type: shiftType,
      customType,
      customTitle,
      status: 'approved',
      is_manual: true,
      isManual: true,
      hours: hours,
      details: {
        ...baseDetails,
        ...(customType ? { customType } : {}),
        ...(customTitle ? { customTitle } : {}),
        isManual: true,
        movedFrom: fromDateStr,
        ...(isApprovedStaffRequest ? { overrideApprovedRequest: true } : {}),
        updatedAt: nowIso,
      },
      created_at: nowIso,
      updatedAt: nowIso,
    };

    const fromOverrideShift = fromOverrideShiftId
      ? {
          id: fromOverrideShiftId,
          staff_id: cleanStaffId,
          staffId: cleanStaffId,
          staff_name: staffName,
          staffName: staffName,
          date: fromDateStr,
          type: fromDefaultType,
          status: 'approved',
          is_manual: true,
          isManual: true,
          hours: null,
          details: {
            note: `${formatShortMonthDay(toDateStr)}へ移動による手動上書き`,
            movedTo: toDateStr,
            overrideApprovedRequest: true,
            isManual: true,
            updatedAt: nowIso,
          },
          created_at: nowIso,
          updatedAt: nowIso,
        }
      : null;

    // スナップショット保存（ロールバック & Undo 復元用）
    const prevRequestsSnap = requests || [];
    const prevShiftsSnap = shifts || [];
    const prevFromShifts = prevShiftsSnap.filter((s: any) => isMatchStaffOnDate(s, fromDateStr));
    const prevFromManualRequests = prevRequestsSnap.filter(
      (r: any) =>
        isMatchStaffOnDate(r, fromDateStr) &&
        (r.is_manual === true || r.isManual === true || r.details?.isManual === true)
    );
    const prevToShifts = prevShiftsSnap.filter((s: any) => isMatchStaffOnDate(s, toDateStr));
    const prevToManualRequests = prevRequestsSnap.filter(
      (r: any) =>
        isMatchStaffOnDate(r, toDateStr) &&
        (r.is_manual === true || r.isManual === true || r.details?.isManual === true)
    );

    const undoPayload: UndoMovePayload = {
      staff,
      staffId: cleanStaffId,
      staffName,
      fromDateStr,
      toDateStr,
      shiftType,
      shiftLabel,
      hours,
      details: baseDetails,
      customType,
      customTitle,
      isApprovedStaffRequest,
      movedShiftId: newId,
      fromOverrideShiftId,
      prevFromShifts,
      prevFromRequests: prevFromManualRequests,
      prevToShifts,
      prevToRequests: prevToManualRequests,
    };

    markLocalMutation(5000);

    // 4. 楽観的UI更新: モーダルを即閉じ、移動元と移動先のステートを即座に反映
    setSelectedShiftToEdit(null);

    if (isApprovedStaffRequest) {
      // 承認済み申請由来: requests の原本は壊さず、shifts 側で手動オーバーライド（Rank 3）を適用
      const shiftsToUpsert = fromOverrideShift ? [fromOverrideShift, newMovedShift] : [newMovedShift];
      if (upsertLocalShifts) {
        upsertLocalShifts(shiftsToUpsert);
      } else if (setShifts) {
        setShifts((prev: any[]) => {
          const filtered = (prev || []).filter(
            (s) => !isMatchStaffOnDate(s, fromDateStr) && !isMatchStaffOnDate(s, toDateStr)
          );
          return [...filtered, ...shiftsToUpsert];
        });
      }
    } else {
      // 通常シフト: 移動元を削除して移動先へ is_manual: true で配置
      setRequests((prev: any[]) => {
        const filtered = (prev || []).filter((r) => {
          if (!r) return false;
          const rDate = normalizeDate(r.date);
          if (rDate !== fromDateStr && rDate !== toDateStr) return true;
          const isManualReq = r.is_manual === true || r.isManual === true || r.details?.isManual === true;
          if (!isManualReq) return true; // スタッフ申請レコードは保全
          const rId = String(r.id || '');
          const isMatchId = item.requestId && rId === String(item.requestId);
          return !(isMatchId || isMatchStaffOnDate(r, rDate));
        });
        return [...filtered, newMovedShift];
      });

      if (removeLocalShifts && upsertLocalShifts) {
        removeLocalShifts([{ id: item.requestId, staffId: cleanStaffId, staffName, date: fromDateStr }]);
        upsertLocalShifts([newMovedShift]);
      } else if (setShifts) {
        setShifts((prev: any[]) => {
          const filtered = (prev || []).filter(
            (s) => !isMatchStaffOnDate(s, fromDateStr) && !isMatchStaffOnDate(s, toDateStr)
          );
          return [...filtered, newMovedShift];
        });
      }
    }

    // Undo トーストを即時表示
    showCalendarToast(
      {
        type: 'success',
        message: `✅ ${staffName} の ${shiftLabel} を ${formatShortMonthDay(fromDateStr)} → ${formatShortMonthDay(toDateStr)} へ移動しました`,
        undoPayload,
      },
      8000
    );

    // 5. バックグラウンドでDB更新＆監査ログ記録（失敗時のみロールバック）
    (async () => {
      try {
        if (isApprovedStaffRequest) {
          // 移動元・移動先の既存 shifts を整理してから手動オーバーライドを upsert（requests は保全）
          await Promise.all([
            Promise.resolve(supabase.from('shifts').delete().eq('staff_id', cleanStaffId).eq('date', fromDateStr)),
            Promise.resolve(supabase.from('shifts').delete().eq('staff_name', staffName).eq('date', fromDateStr)),
            Promise.resolve(supabase.from('shifts').delete().eq('staff_id', cleanStaffId).eq('date', toDateStr)),
            Promise.resolve(supabase.from('shifts').delete().eq('staff_name', staffName).eq('date', toDateStr)),
          ]);
          const rowsToUpsert = fromOverrideShift
            ? [toDbShiftRow(fromOverrideShift), toDbShiftRow(newMovedShift)]
            : [toDbShiftRow(newMovedShift)];
          const { error: sErr } = await supabase.from('shifts').upsert(rowsToUpsert);
          markLocalMutation(5000);
          if (sErr) throw sErr;
        } else {
          // 通常シフト: 移動元と移動先の既存 shifts / 手動 requests を整理してから移動先へ upsert
          const deleteTasks: Promise<any>[] = [
            Promise.resolve(supabase.from('shifts').delete().eq('staff_id', cleanStaffId).eq('date', fromDateStr)),
            Promise.resolve(supabase.from('shifts').delete().eq('staff_name', staffName).eq('date', fromDateStr)),
            Promise.resolve(supabase.from('shifts').delete().eq('staff_id', cleanStaffId).eq('date', toDateStr)),
            Promise.resolve(supabase.from('shifts').delete().eq('staff_name', staffName).eq('date', toDateStr)),
          ];
          // 移動元・移動先の手動 requests のみ削除（スタッフ申請レコードは保全）
          const manualReqIdsToDelete = [...prevFromManualRequests, ...prevToManualRequests]
            .map((r: any) => String(r?.id || '').trim())
            .filter((id) => id && !id.startsWith('auto-'));
          for (const reqId of Array.from(new Set(manualReqIdsToDelete))) {
            deleteTasks.push(Promise.resolve(supabase.from('requests').delete().eq('id', reqId)));
          }
          await Promise.all(deleteTasks);

          const [{ error: sErr }, { error: rErr }] = await Promise.all([
            supabase.from('shifts').upsert(toDbShiftRow(newMovedShift)),
            supabase.from('requests').upsert({
              ...toDbRequestRow(newMovedShift),
              reason: options?.source === 'drag' ? 'カレンダーよりドラッグ移動' : '管理画面より日付移動',
            }),
          ]);
          markLocalMutation(5000);
          if (sErr) throw sErr;
          if (rErr) console.warn('Requests sync warning:', rErr.message);
        }

        await recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          targetStaffId: cleanStaffId,
          targetStaffName: staffName,
          actionType: 'SHIFT_MOVE',
          targetDate: toDateStr,
          details: `${staffName}さんのシフトを ${fromDateStr} から ${toDateStr} へ移動しました（${shiftLabel}${isApprovedStaffRequest ? ' / 承認済み申請手動上書き' : ''}）`,
          beforeData: { date: fromDateStr, type: shiftType, hours },
          afterData: newMovedShift,
        });
      } catch (err: any) {
        console.error('❌ [handleMoveShift] Error during move (rolling back):', err);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        showCalendarToast(
          {
            type: 'error',
            message: `❌ シフトの移動保存に失敗したため元に戻しました: ${err?.message || '不明なエラー'}`,
          },
          5500
        );
      }
    })();
  };

  // --- 1-1. 直前の移動を「元に戻す（Undo）」処理 ---
  const handleUndoMove = async (payload: UndoMovePayload) => {
    if (!isAdmin || !payload || isUndoingMove) return;
    setIsUndoingMove(true);

    const {
      staffId,
      staffName,
      fromDateStr,
      toDateStr,
      shiftType,
      shiftLabel,
      hours,
      details,
      customType,
      customTitle,
      isApprovedStaffRequest,
      movedShiftId,
      fromOverrideShiftId,
      prevFromShifts,
      prevFromRequests,
      prevToShifts,
      prevToRequests,
    } = payload;

    const normStaffName = normalize(staffName);
    const isMatchStaffOnDate = (rec: any, targetDate: string) => {
      if (!rec || normalizeDate(rec.date) !== targetDate) return false;
      const rStaffId = String(rec.staff_id || rec.staffId || rec.user_id || rec.userId || '').trim();
      const rStaffName = normalize(rec.staff_name || rec.staffName || rec.name || '');
      return (!!staffId && rStaffId === staffId) || (!!normStaffName && rStaffName === normStaffName);
    };

    const prevRequestsSnap = requests || [];
    const prevShiftsSnap = shifts || [];
    const nowIso = new Date().toISOString();

    // 移動元に元のレコードが存在しなかった場合のフォールバック復元行
    const fallbackRestoredFromShift = {
      id: generateSafeUuid(),
      staff_id: staffId,
      staffId,
      staff_name: staffName,
      staffName,
      date: fromDateStr,
      type: shiftType,
      customType,
      customTitle,
      status: 'approved',
      is_manual: true,
      isManual: true,
      hours,
      details: { ...details, isManual: true, restoredByUndo: true, updatedAt: nowIso },
      created_at: nowIso,
      updatedAt: nowIso,
    };

    const rawShiftsToRestore = isApprovedStaffRequest
      ? [...prevFromShifts, ...prevToShifts]
      : [...(prevFromShifts.length > 0 ? prevFromShifts : [fallbackRestoredFromShift]), ...prevToShifts];

    const normalizedRestoreShifts = rawShiftsToRestore.map((row: any) => {
      const safeId = ensureValidUuid(row.id);
      return { ...row, id: safeId };
    });

    const rawRequestsToRestore = isApprovedStaffRequest ? [] : [...prevFromRequests, ...prevToRequests];
    const normalizedRestoreRequests = rawRequestsToRestore.map((row: any) => {
      const safeId = ensureValidUuid(row.id);
      return { ...row, id: safeId };
    });

    markLocalMutation(5000);

    // 1. 楽観的UI更新: 即座に元の配置へ戻す
    if (removeLocalShifts && upsertLocalShifts) {
      removeLocalShifts([
        { id: movedShiftId, staffId, staffName, date: toDateStr },
        { id: fromOverrideShiftId, staffId, staffName, date: fromDateStr },
      ]);
      if (normalizedRestoreShifts.length > 0) {
        upsertLocalShifts(normalizedRestoreShifts);
      }
    } else if (setShifts) {
      setShifts((prev: any[]) => {
        const filtered = (prev || []).filter(
          (s) => !isMatchStaffOnDate(s, toDateStr) && !isMatchStaffOnDate(s, fromDateStr)
        );
        return [...filtered, ...normalizedRestoreShifts];
      });
    }

    if (!isApprovedStaffRequest) {
      setRequests((prev: any[]) => {
        const filtered = (prev || []).filter((r) => {
          if (!r) return false;
          if (String(r.id || '') === movedShiftId) return false;
          const rDate = normalizeDate(r.date);
          if (rDate !== toDateStr && rDate !== fromDateStr) return true;
          const isManualReq = r.is_manual === true || r.isManual === true || r.details?.isManual === true;
          if (!isManualReq) return true;
          return !isMatchStaffOnDate(r, rDate);
        });
        return [...filtered, ...normalizedRestoreRequests];
      });
    }

    showCalendarToast(
      {
        type: 'success',
        message: `↩️ ${staffName} の ${shiftLabel} を ${formatShortMonthDay(toDateStr)} → ${formatShortMonthDay(fromDateStr)} へ戻しました`,
      },
      4500
    );

    // 2. バックグラウンドでDB復元
    (async () => {
      try {
        const deleteTasks: Promise<any>[] = [
          Promise.resolve(supabase.from('shifts').delete().eq('staff_id', staffId).eq('date', toDateStr)),
          Promise.resolve(supabase.from('shifts').delete().eq('staff_name', staffName).eq('date', toDateStr)),
          Promise.resolve(supabase.from('shifts').delete().eq('staff_id', staffId).eq('date', fromDateStr)),
          Promise.resolve(supabase.from('shifts').delete().eq('staff_name', staffName).eq('date', fromDateStr)),
        ];
        if (!isApprovedStaffRequest) {
          deleteTasks.push(Promise.resolve(supabase.from('requests').delete().eq('id', movedShiftId)));
        }
        await Promise.all(deleteTasks);

        const upsertTasks: Promise<any>[] = [];
        const dbShiftsToRestore = normalizedRestoreShifts.map(toDbShiftRow);
        if (dbShiftsToRestore.length > 0) {
          upsertTasks.push(Promise.resolve(supabase.from('shifts').upsert(dbShiftsToRestore)));
        }
        if (!isApprovedStaffRequest) {
          const dbReqsToRestore = normalizedRestoreRequests.map(toDbRequestRow);
          if (dbReqsToRestore.length > 0) {
            upsertTasks.push(Promise.resolve(supabase.from('requests').upsert(dbReqsToRestore)));
          }
        }

        if (upsertTasks.length > 0) {
          const results = await Promise.all(upsertTasks);
          const firstErr = results.find((res: any) => res?.error)?.error;
          if (firstErr) throw firstErr;
        }

        markLocalMutation(5000);

        await recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          targetStaffId: staffId,
          targetStaffName: staffName,
          actionType: 'SHIFT_MOVE',
          targetDate: fromDateStr,
          details: `${staffName}さんのシフト移動を取り消し、${toDateStr} から ${fromDateStr} へ戻しました（${shiftLabel} / Undo）`,
          beforeData: { date: toDateStr, type: shiftType, hours },
          afterData: { date: fromDateStr, type: shiftType, hours },
        });
      } catch (err: any) {
        console.error('❌ [handleUndoMove] Error during undo (rolling back):', err);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        showCalendarToast(
          {
            type: 'error',
            message: `❌ 元に戻す処理に失敗しました: ${err?.message || '不明なエラー'}`,
          },
          5500
        );
      } finally {
        setIsUndoingMove(false);
      }
    })();
  };

  // --- 1-2. シフト複製処理 (楽観的UI更新 + バックグラウンド同期) ---
  const handleCopyShift = async (item: any, targetDateStr: string) => {
    if (!isAdmin) {
      Alert.alert('権限エラー', 'シフトの複製は管理者のみ可能です。');
      return;
    }
    if (!item || !targetDateStr) return;

    const staff = staffList.find((s: any) => s.id === item.staff?.id || s.id === item.staffId || normalizeName(s.name) === normalizeName(item.staff?.name || item.staffName || item.name));
    if (!staff || !staff.id) {
      Alert.alert('エラー', '対象スタッフの情報を特定できませんでした。');
      return;
    }

    const cleanStaffId = String(staff.id).trim();
    const staffName = staff.name;
    const shiftType = item.type || '出勤';
    const hours = item.hours ?? item.details?.duration ?? item.details?.hours ?? null;
    const details = item.details || { note: '管理画面より複製' };
    const nowIso = new Date().toISOString();

    const newId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const newReq = {
      id: newId,
      staff_id: cleanStaffId,
      staffId: cleanStaffId,
      staff_name: staffName,
      staffName: staffName,
      date: targetDateStr,
      type: shiftType,
      status: 'approved',
      is_manual: true,
      isManual: true,
      hours: hours,
      details: { ...details, isManual: true, copiedFrom: item.date, updatedAt: nowIso },
      created_at: nowIso,
      updatedAt: nowIso,
    };

    const prevRequestsSnap = requests;
    const prevShiftsSnap = shifts || [];
    const normStaffName = normalizeName(staffName);

    markLocalMutation(5000);

    // 1. 楽観的UI更新: モーダルを即閉じ、複製先をステートに即反映
    setSelectedShiftToEdit(null);
    setRequests((prev: any[]) => {
      const filtered = (prev || []).filter(r => {
        if (!r) return false;
        const rDate = normalizeDate(r.date);
        if (rDate !== targetDateStr) return true;
        const rStaffId = String(r.staff_id || r.staffId || '').trim();
        const rStaffName = normalizeName(r.staff_name || r.staffName || r.name || '');
        return !(rStaffId === cleanStaffId || rStaffName === normStaffName);
      });
      return [...filtered, newReq];
    });

    if (upsertLocalShifts) {
      upsertLocalShifts([newReq]);
    } else if (setShifts) {
      setShifts((prev: any[]) => {
        const filtered = (prev || []).filter(s => !(normalizeDate(s.date) === targetDateStr && (String(s.staff_id || s.staffId || '').trim() === cleanStaffId || normalizeName(s.staff_name || s.staffName || '') === normStaffName)));
        return [...filtered, newReq];
      });
    }

    // 2. バックグラウンドでDB保存＆監査ログ記録（フルリフェッチ廃止・失敗時のみロールバック）
    (async () => {
      try {
        const [{ error: sErr }, { error: rErr }] = await Promise.all([
          supabase.from('shifts').upsert({
            id: newId,
            staff_id: cleanStaffId,
            staff_name: staffName,
            date: targetDateStr,
            type: shiftType,
            status: 'approved',
            is_manual: true,
            hours: hours,
            details: newReq.details,
          }),
          supabase.from('requests').upsert({
            id: newId,
            staff_id: cleanStaffId,
            staff_name: staffName,
            date: targetDateStr,
            type: shiftType,
            status: 'approved',
            reason: '管理画面より複製',
            hours: hours,
            details: newReq.details,
            is_manual: true,
          }),
        ]);
        markLocalMutation(5000);
        if (sErr) throw sErr;
        if (rErr) console.warn('Requests sync warning:', rErr.message);

        await recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          targetStaffId: cleanStaffId,
          targetStaffName: staffName,
          actionType: 'SHIFT_UPDATE',
          targetDate: targetDateStr,
          details: `${staffName}さんのシフト（${item.date}の${shiftType}${hours ? ` ${hours}h` : ''}）を ${targetDateStr} へ複製しました`,
          afterData: newReq,
        });
      } catch (err: any) {
        console.error('❌ [handleCopyShift] Error during copy (rolling back):', err);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        Alert.alert('エラー', 'シフトの複製に失敗したため元に戻しました: ' + (err.message || '不明なエラー'));
      }
    })();
  };

  // --- 2. クイック編集モーダルを開く ---
  const openQuickEditModal = (item: any, dateStr: string) => {
    if (!isAdmin) return;
    const staff = staffList.find(s => s.id === item.staff?.id || s.id === item.staffId || normalizeName(s.name) === normalizeName(item.staff?.name || item.name));
    setSelectedShiftToEdit({
      ...item,
      staff: staff || item.staff,
      date: dateStr,
    });
    const isAs = staff?.jobType === '助手' || staff?.role === '助手' || item.isAssistant;
    const defaultHours = isAs ? 7.5 : 7.75;
    const existingCustom = item.customType || item.details?.customType || (item.type === '特別出勤' ? '特別出勤' : '');
    setEditCustomTitle(existingCustom);
    const existingTrip = item.type === '出張' ? (item.customTitle || item.customType || item.details?.customTitle || item.details?.customType || (item.details?.note && item.details?.note !== '出張' && item.details?.note !== '手動割当' && item.details?.note !== '管理画面よりクイック変更' ? item.details?.note : '')) : '';
    setEditTripTitle(existingTrip || '');
    setNewEditType(item.type === '特別出勤' ? 'カスタム' : (item.type || '出勤'));
    const itemHours = item.hours ?? item.details?.duration ?? item.details?.hours;
    const initialHours = (itemHours !== undefined && itemHours !== null && itemHours > 0) ? itemHours : (item.type === '出張' ? defaultHours : 1.0);
    setNewEditHours(initialHours);
    setNewEditSpecialHours(item.details?.specialHours ?? 1.0);
    setNewEditHourlyHours(item.details?.hourlyHours ?? (item.type === '振替＋時間休' && item.hours ? Math.max(0.25, item.hours - 4.0) : 1.0));
    setTargetMoveDate(dateStr);
    setTargetCopyDate(dateStr);
    
    // 対象シフトの年月で移動先・複製先選択カレンダーを初期化
    if (dateStr) {
      const parts = dateStr.split('-');
      if (parts.length >= 2) {
        const initMonth = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, 1);
        setMoveTargetMonth(initMonth);
        setCopyTargetMonth(initMonth);
      } else {
        const initMonth = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1);
        setMoveTargetMonth(initMonth);
        setCopyTargetMonth(initMonth);
      }
    } else {
      const initMonth = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1);
      setMoveTargetMonth(initMonth);
      setCopyTargetMonth(initMonth);
    }

    setEditActionTab('type');
  };

  // --- 3. クイック種別変更確定 (楽観的UI更新 + バックグラウンド同期) ---
  const handleQuickEditType = async () => {
    if (!isAdmin) {
      Alert.alert('権限エラー', 'シフトの変更は管理者のみ可能です。');
      return;
    }
    if (!selectedShiftToEdit) return;

    const editingTarget = selectedShiftToEdit;
    const staff = editingTarget.staff;
    const cleanStaffId = String(staff?.id || editingTarget.staffId).trim();
    const staffName = staff?.name || editingTarget.staffName;
    const dateStr = editingTarget.date;
    const newType = newEditType;
    const isCustom = newType === 'カスタム';
    const cTitle = editCustomTitle.trim() || 'カスタム';
    const isTrip = newType === '出張';
    const tTitle = editTripTitle.trim();
    const isAs = staff?.jobType === '助手' || staff?.role === '助手' || editingTarget.isAssistant;
    const defaultH = isAs ? 7.5 : 7.75;

    let calcHours = null;
    let details: any = { note: '管理画面よりクイック変更', isManual: true };

    if (isCustom) {
      calcHours = 0;
      details = { note: cTitle, customType: cTitle, isCustomWork: true, isManual: true };
    } else if (newType === '特休＋時間休') {
      calcHours = newEditSpecialHours + newEditHourlyHours;
      details = { note: '管理画面よりクイック変更', specialHours: newEditSpecialHours, hourlyHours: newEditHourlyHours, isManual: true };
    } else if (newType === '振替＋時間休') {
      calcHours = 4.0 + newEditHourlyHours;
      details = { note: '管理画面よりクイック変更', furikaeHours: 4.0, hourlyHours: newEditHourlyHours, isManual: true };
    } else if (newType === '振替7.75' || newType === '振7.75') {
      calcHours = 7.75;
      details = { note: '振替7.75時間', furikaeHours: 7.75, duration: 7.75, hours: 7.75, isManual: true };
    } else if (newType === '振替7.5' || newType === '振7.5') {
      calcHours = 7.5;
      details = { note: '振替7.5時間', furikaeHours: 7.5, duration: 7.5, hours: 7.5, isManual: true };
    } else if (newType === '振替4' || newType === '振4') {
      calcHours = 4.0;
      details = { note: '振替4時間', furikaeHours: 4.0, isManual: true };
    } else if (newType === '振替3.75' || newType === '振3.75') {
      calcHours = 3.75;
      details = { note: '振替3.75時間', furikaeHours: 3.75, duration: 3.75, hours: 3.75, isManual: true };
    } else if (newType === '振替3.5' || newType === '振3.5') {
      calcHours = 3.5;
      details = { note: '振替3.5時間', furikaeHours: 3.5, duration: 3.5, hours: 3.5, isManual: true };
    } else if (['時間休', '時間給', '特休'].includes(newType)) {
      calcHours = newEditHours;
      details = { note: '管理画面よりクイック変更', duration: newEditHours, isManual: true };
    } else if (newType === '出張') {
      const tripH = (newEditHours && newEditHours > 0) ? newEditHours : defaultH;
      calcHours = tripH;
      details = { note: tTitle || '出張', customTitle: tTitle, customType: tTitle, duration: tripH, hours: tripH, isManual: true };
    }

    const nowIso = new Date().toISOString();
    details = { ...details, isManual: true, updatedAt: nowIso };
    const newId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const customVal = isCustom ? cTitle : (isTrip && tTitle ? tTitle : undefined);
    const updatedReq = {
      id: editingTarget.requestId && !String(editingTarget.requestId).startsWith('auto-') ? editingTarget.requestId : newId,
      staff_id: cleanStaffId,
      staffId: cleanStaffId,
      staff_name: staffName,
      staffName: staffName,
      date: dateStr,
      type: newType,
      customType: customVal,
      customTitle: customVal,
      status: 'approved',
      reason: isCustom ? `カスタム出勤: ${cTitle}` : (isTrip && tTitle ? `出張: ${tTitle}` : '管理者による変更'),
      is_manual: true,
      isManual: true,
      hours: calcHours,
      details: details,
      updatedAt: nowIso,
    };

    const prevRequestsSnap = requests;
    const prevShiftsSnap = shifts || [];
    const normStaffName = normalize(staffName);

    markLocalMutation(5000);

    // 1. 楽観的UI更新: モーダルを即閉じ、requests & shifts を即時更新（0ms反映）
    setSelectedShiftToEdit(null);
    setEditCustomTitle('');
    setEditTripTitle('');

    setRequests((prev: any[]) => {
      const without = prev.filter(r => {
        if (!r || normalizeDate(r.date) !== dateStr) return true;
        const rStaffId = String(r.staff_id || r.staffId || r.user_id || r.userId || '').trim();
        const rStaffName = normalize(r.staff_name || r.staffName || '');
        const isMatch =
          (editingTarget.requestId && r.id === editingTarget.requestId) ||
          (cleanStaffId && rStaffId === cleanStaffId) ||
          (normStaffName && rStaffName === normStaffName);
        return !isMatch;
      });
      return [...without, updatedReq];
    });

    if (upsertLocalShifts) {
      upsertLocalShifts([updatedReq]);
    } else if (setShifts) {
      setShifts((prev: any[]) => {
        const without = prev.filter(s => {
          if (!s || normalizeDate(s.date) !== dateStr) return true;
          const sStaffId = String(s.staff_id || s.staffId || s.user_id || s.userId || '').trim();
          const sStaffName = normalize(s.staff_name || s.staffName || '');
          const isMatch =
            (editingTarget.requestId && s.id === editingTarget.requestId) ||
            (cleanStaffId && sStaffId === cleanStaffId) ||
            (normStaffName && sStaffName === normStaffName);
          return !isMatch;
        });
        return [...without, updatedReq];
      });
    }

    // 2. バックグラウンドでDB保存＆監査ログ記録（フルリフェッチ廃止・失敗時のみロールバック）
    (async () => {
      try {
        const [{ error: sErr }, { error: rErr }] = await Promise.all([
          supabase.from('shifts').upsert({
            id: updatedReq.id,
            staff_id: cleanStaffId,
            staff_name: staffName,
            date: dateStr,
            type: newType,
            status: 'approved',
            is_manual: true,
            hours: calcHours,
            details: details,
          }),
          supabase.from('requests').upsert({
            id: updatedReq.id,
            staff_id: cleanStaffId,
            staff_name: staffName,
            date: dateStr,
            type: newType,
            status: 'approved',
            reason: updatedReq.reason,
            hours: calcHours,
            details: details,
            is_manual: true,
          }),
        ]);
        markLocalMutation(5000);
        if (sErr) throw sErr;
        if (rErr) console.warn('Requests sync error:', rErr);

        const newTypeDisplay = isCustom ? `${cTitle}（カスタム出勤）` : (isTrip && tTitle ? `${tTitle}(${calcHours}h)` : newType);
        await recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          targetStaffId: cleanStaffId,
          targetStaffName: staffName,
          actionType: 'SHIFT_UPDATE',
          targetDate: dateStr,
          details: `${staffName}さんの ${dateStr} のシフトを「${editingTarget.type || '未設定'}」から【${newTypeDisplay}】に変更しました`,
          beforeData: editingTarget,
          afterData: updatedReq,
        });
      } catch (err: any) {
        console.error('Quick edit background sync error (rolling back):', err);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        Alert.alert('エラー', '変更の保存に失敗したため元に戻しました: ' + (err.message || '不明なエラー'));
      }
    })();
  };

  // --- 4. クイック削除処理 (楽観的UI更新 + バックグラウンド同期) ---
  const handleQuickDelete = async () => {
    if (!isAdmin) {
      Alert.alert('権限エラー', 'シフトの削除は管理者のみ可能です。');
      return;
    }
    if (!selectedShiftToEdit) return;

    const shiftToDelete = selectedShiftToEdit;
    const staff = shiftToDelete.staff;
    const cleanStaffId = String(staff?.id || shiftToDelete.staffId || '').trim();
    const staffName = (staff?.name || shiftToDelete.staffName || '').trim();
    const dateStr = shiftToDelete.date;
    const shiftType = shiftToDelete.type || 'シフト';
    const reqId = shiftToDelete.requestId ? String(shiftToDelete.requestId).trim() : '';

    const prevRequestsSnap = requests;
    const prevShiftsSnap = shifts || [];

    markLocalMutation(5000);

    // 1. 楽観的UI更新: モーダルを即座に閉じ、requests & shifts の両方から即座に除外
    setSelectedShiftToEdit(null);
    const normTargetName = normalize(staffName);
    setRequests((prev: any[]) =>
      (prev || []).filter(r => {
        if (!r || normalizeDate(r.date) !== dateStr) return true;
        const rId = String(r.id || '').trim();
        const rStaffId = String(r.staff_id || r.staffId || '').trim();
        const rStaffName = normalize(r.staff_name || r.staffName || '');

        const isIdMatch = !!reqId && (rId === reqId);
        const isStaffIdMatch = !!cleanStaffId && (rStaffId === cleanStaffId);
        const isStaffNameMatch = !!normTargetName && (rStaffName === normTargetName);

        return !(isIdMatch || isStaffIdMatch || isStaffNameMatch);
      })
    );

    if (removeLocalShifts) {
      removeLocalShifts([{ id: reqId || undefined, staffId: cleanStaffId || undefined, staffName: staffName || undefined, date: dateStr }]);
    } else if (setShifts) {
      setShifts((prev: any[]) =>
        (prev || []).filter(s => {
          if (!s || normalizeDate(s.date) !== dateStr) return true;
          const sId = String(s.id || '').trim();
          const sStaffId = String(s.staff_id || s.staffId || '').trim();
          const sStaffName = normalize(s.staff_name || s.staffName || '');
          return !((!!reqId && sId === reqId) || (!!cleanStaffId && sStaffId === cleanStaffId) || (!!normTargetName && sStaffName === normTargetName));
        })
      );
    }

    // 2. バックグラウンドでDB削除＆監査ログ記録（フルリフェッチ廃止・失敗時のみロールバック）
    (async () => {
      try {
        const deleteTasks: Promise<any>[] = [];
        if (cleanStaffId) {
          deleteTasks.push(Promise.resolve(supabase.from('shifts').delete().eq('staff_id', cleanStaffId).eq('date', dateStr)));
          deleteTasks.push(Promise.resolve(supabase.from('requests').delete().eq('staff_id', cleanStaffId).eq('date', dateStr)));
        }
        if (staffName) {
          deleteTasks.push(Promise.resolve(supabase.from('shifts').delete().eq('staff_name', staffName).eq('date', dateStr)));
          deleteTasks.push(Promise.resolve(supabase.from('requests').delete().eq('staff_name', staffName).eq('date', dateStr)));
        }
        if (reqId) {
          deleteTasks.push(Promise.resolve(supabase.from('shifts').delete().eq('id', reqId)));
          if (!reqId.startsWith('auto-')) {
            deleteTasks.push(Promise.resolve(supabase.from('requests').delete().eq('id', reqId)));
          }
        }
        await Promise.all(deleteTasks);
        markLocalMutation(5000);

        await recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          targetStaffId: cleanStaffId || undefined,
          targetStaffName: staffName,
          actionType: 'SHIFT_DELETE',
          targetDate: dateStr,
          details: `${staffName}さんの ${dateStr} のシフト（${shiftType}）を削除しました`,
          beforeData: shiftToDelete,
          afterData: null,
        });
      } catch (err: any) {
        console.error('Delete shift background sync error (rolling back):', err);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        Alert.alert('エラー', 'シフトの削除保存に失敗したため元に戻しました: ' + (err.message || '不明なエラー'));
      }
    })();
  };

  const getDaysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
  const getFirstDayOfMonth = (year: number, month: number) => new Date(year, month, 1).getDay();

  const daysInMonth = getDaysInMonth(currentDate.getFullYear(), currentDate.getMonth());
  const firstDayOfMonth = getFirstDayOfMonth(currentDate.getFullYear(), currentDate.getMonth());

  const days: (number | null)[] = [];
  for (let i = 0; i < firstDayOfMonth; i++) days.push(null);
  for (let i = 1; i <= daysInMonth; i++) days.push(i);

  const renderCalendar = () => {
    const rows: any[] = [];
    let cells: any[] = [];

    days.forEach((day, i) => {
      if (i > 0 && i % 7 === 0) {
        rows.push(<View key={`row-${i}`} style={styles.calendarRow}>{cells}</View>);
        cells = [];
      }

      const isSelected = day === selectedDate.getDate() && currentDate.getMonth() === selectedDate.getMonth() && currentDate.getFullYear() === selectedDate.getFullYear();
      const isToday = day === new Date().getDate() && 
                      currentDate.getMonth() === new Date().getMonth() && 
                      currentDate.getFullYear() === new Date().getFullYear();
      
      const d = day ? new Date(currentDate.getFullYear(), currentDate.getMonth(), day) : null;
      const dayType = d ? getDayType(d) : 'weekday';
      // currentDate ベースの monthStr を使用（表示月と一致させるため）
      const cellMonthStr = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;
      const monthly = monthlyLimits[cellMonthStr] || {};
      const rawLimit = dayType === 'weekday' ? (monthly.weekday ?? weekdayLimit) : 
                    dayType === 'sat' ? (monthly.sat ?? saturdayLimit) :
                    dayType === 'sun' ? (monthly.sun ?? sundayLimit) :
                    (monthly.pub ?? publicHolidayLimit);
      const limit = Number(rawLimit) || (dayType === 'weekday' ? 12 : 1);

      let dateColor = COLORS.text;
      if (dayType === 'sun' || dayType === 'holiday') dateColor = '#ef4444';
      if (dayType === 'sat') dateColor = '#3b82f6';

      let workingCount = 0;
      let holidayWorkers: any[] = [];
      let offWorkers: any[] = [];
      let cellExceptions: any[] = [];
      if (day) {
        const cellDateKey = d ? normalizeDate(getDateStr(d)) : '';
        const info = monthDayInfoMap.get(cellDateKey) || getDetailedDayInfo(d!);
        
        // 1日休み（満額休み）は出勤者数にはカウントしない
        workingCount = info.working.filter(w => !w.isHomeVisit && !w.isAssistant).length;

        const cellDateStr = cellDateKey;

        // セル内表示用オブジェクトを生成するヘルパー
        const getDisplayLabelObj = (item: any, isException = false) => {
          const name = item.staff.name;
          const type = item.type || item.details?.type || item.status || '';
          const customName = item.customType || item.details?.customType;
          
          const isTarget = TARGET_UUID && item.staff?.id === TARGET_UUID;
          const isAs = item.isAssistant || item.staff?.jobType === '助手' || item.staff?.role === '助手';
          const limit = isAs ? 7.5 : 7.75;

          let duration = item.hours ?? item.partialLeaveHours ?? item.leaveHours ?? item.details?.partialLeaveHours ?? item.details?.duration ?? item.details?.hours ?? 0;
          if (isTarget && (type.includes('振替') || type.includes('振休')) && !['振替7.75', '振7.75', '振替7.5', '振7.5', '振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5', '振替＋時間休'].includes(type)) {
            duration = limit;
          }
          if (type === '出張' && (!duration || duration === 0)) {
            const fallback = item.details?.duration ?? item.details?.hours ?? item.rawItem?.hours ?? item.rawItem?.details?.duration ?? item.rawItem?.details?.hours ?? limit;
            duration = parseFloat(String(fallback)) || limit;
          }
          
          let label = '';
          if (type === '振替7.75' || type === '振7.75') {
            label = ' 振7.75';
          } else if (type === '振替7.5' || type === '振7.5') {
            label = ' 振7.5';
          } else if (isException || type === '振替＋時間休') {
            label = ' 振＋時';
          } else if (type === '振替4' || type === '振4') {
            label = ' 振4';
          } else if (type === '振替3.75' || type === '振3.75') {
            label = ' 振3.75';
          } else if (type === '振替3.5' || type === '振3.5') {
            label = ' 振3.5';
          } else if (type === '出張') {
            const tripName = item.customTitle || item.customType || item.details?.customTitle || item.details?.customType || (item.details?.note && !['出張', '手動割当', '管理画面よりクイック変更', '管理画面より更新'].includes(item.details?.note) ? item.details?.note : '');
            if (tripName) {
              const shortTrip = tripName.length > 3 ? tripName.slice(0, 3) : tripName;
              label = ` ${shortTrip}(${duration}h)`;
            } else {
              label = ` 出(${duration}h)`;
            }
          } else if (type === 'カスタム' || (type !== '出張' && customName)) {
            const cName = customName || 'カスタム';
            const shortName = cName.length > 3 ? cName.slice(0, 3) : cName;
            label = ` (${shortName})`;
          } else if (type === '特別出勤') {
            label = ' (特出)';
          } else if (type === '休日出勤') {
            label = ' (休出)';
          } else {
            if (type === '時間休' || type === '時間給') label = `(${duration}h)`;
            else if (type === '特休＋時間休') {
              const sp = item.details?.specialHours ?? 0;
              const hr = item.details?.hourlyHours ?? 0;
              label = `特${sp}+${hr}`;
            }
            else if (type === '午前休') label = `(前)`;
            else if (type === '午後休') label = `(後)`;
            else if (type.includes('振替') || type.includes('振休')) label = `(振)`;
            else if (type === '年休' || type === '有給休暇') label = `(年)`;
            else if (type === '特休') label = `(特)`;
            else if (type === '公休') label = ``;
            else if (type === '入職前') label = `(入職前)`;
            else label = `(${type.substring(0, 1)})`;
          }

          return {
            name,
            label,
            isException,
            staff: item.staff,
            type: type,
            customType: customName,
            hours: duration,
            details: item.details,
            requestId: item.requestId,
            isAssistant: isAs,
            isHomeVisit: item.isHomeVisit,
            rawItem: item,
          };
        };

        // 例外スタッフ（振替＋時間休7.75h / 7.5h）を検出するヘルパー（共通リゾルバ結果を利用）
        const isCellException = isTargetException;

        // info.off と info.working の両方から例外スタッフを抽出する
        const allItems = [...info.off, ...info.working];
        const exceptionItems = allItems.filter(isCellException);
        
        // 重複排除してオブジェクト化
        const uniqueExceptions: any[] = [];
        exceptionItems.forEach(item => {
          if (!uniqueExceptions.some(u => u.staff.id === item.staff.id)) {
            uniqueExceptions.push(item);
          }
        });
        cellExceptions = uniqueExceptions.map(o => getDisplayLabelObj(o, true));

        if (dayType !== 'weekday') {
          // 休日の場合：出勤者を表示（例外スタッフは除外する）
          holidayWorkers = info.working
            .filter(w => !w.isHomeVisit && !w.isAssistant && !isCellException(w))
            .map(w => getDisplayLabelObj(w));
          // 【要件追加】休日でも、公休以外の「特別な休暇」（有休、特休、振替＋時間休、出張など）を取得しているスタッフを抽出
          offWorkers = info.off
            .filter(o => o.type !== '公休' && o.type !== '入職前' && !isCellException(o))
            .map(o => getDisplayLabelObj(o));
        } else {
          // 平日の場合：休みスタッフを表示（例外スタッフは除外する）
          const isAfterJune2026 = (d!.getFullYear() > 2026) || (d!.getFullYear() === 2026 && d!.getMonth() >= 5);
          offWorkers = info.off
            .filter(o => o.type !== '入職前' && (isAfterJune2026 || o.type !== '公休') && !isCellException(o))
            .map(o => getDisplayLabelObj(o));

          // 平日でもカスタム出勤者（および特別出勤者）を表示
          const customWorkers = info.working
            .filter(w => (w.type === 'カスタム' || w.type === '特別出勤' || !!w.customType || !!w.details?.customType) && !isCellException(w))
            .map(w => getDisplayLabelObj(w));
          offWorkers = [...offWorkers, ...customWorkers];
        }
      }

      const isUnderLimit = workingCount < limit;
      const cellDateStr = d ? normalizeDate(getDateStr(d)) : '';
      const isWebAdminDragEnabled = Platform.OS === 'web' && isAdmin && !!day;
      const isDropHighlighted =
        isWebAdminDragEnabled &&
        !!draggingShift &&
        dragOverDateStr === cellDateStr &&
        draggingShift.fromDateStr !== cellDateStr;
      const isBeforeHireDropTarget =
        isDropHighlighted && !!draggingShift?.itemObj?.staff && isDateBeforeHire(draggingShift.itemObj.staff, cellDateStr);

      const cellContent = (
        <TouchableOpacity 
          key={isWebAdminDragEnabled ? undefined : `day-${i}`} 
          style={[
            styles.dayCell, 
            isSelected && styles.selectedDay, 
            isToday && !isSelected && styles.todayCell,
            (!isSelected && !isToday && !!day && isUnderLimit) ? { backgroundColor: 'rgba(59, 130, 246, 0.05)', borderRadius: BORDER_RADIUS.sm } : null,
            isDropHighlighted && (isBeforeHireDropTarget ? styles.dropTargetBlockedCell : styles.dropTargetCell),
          ]}
          onPress={() => {
            if (Date.now() - justDraggedAtRef.current < 200) return;
            if (day) {
              const targetD = new Date(currentDate.getFullYear(), currentDate.getMonth(), day);
              setSelectedDate(targetD);
              if (isSelected && isAdmin) {
                setIsAddStaffModalVisible(true);
              }
            }
          }}
          disabled={!day}
        >
          {day && (
            <>
              {/* セル上部ヘッダー（日付と人数カウントの左右配置） */}
              <View style={styles.cellHeaderRow}>
                <ThemeText 
                  variant="caption" 
                  style={{ color: dateColor, fontWeight: isSelected || isToday ? 'bold' : '600', fontSize: 10.5 }}
                >
                  {day}
                </ThemeText>

                <ThemeText 
                  variant="caption" 
                  style={[
                    styles.dayCount, 
                    { color: workingCount > limit ? '#ef4444' : isUnderLimit ? '#3b82f6' : COLORS.textSecondary }
                  ]}
                >
                  {dayType === 'weekday' ? workingCount : `${workingCount}/${limit}`}
                </ThemeText>
              </View>

              {/* シフト・休暇バッジ一覧 */}
              {(holidayWorkers.length > 0 || offWorkers.length > 0 || cellExceptions.length > 0) && (
                <View style={styles.holidayWorkersBox}>
                  {(() => {
                    const displayList = dayType === 'weekday' 
                      ? [...offWorkers, ...cellExceptions] 
                      : [...holidayWorkers, ...offWorkers, ...cellExceptions];
                      
                    return (
                      <>
                        {displayList.slice(0, 3).map((itemObj, idx) => {
                          const isCustom = itemObj.type === 'カスタム' || itemObj.type === '特別出勤' || !!itemObj.customType || !!itemObj.details?.customType;
                          const chipKey = `${cellDateStr}_${itemObj.staff?.id || itemObj.name}_${itemObj.type}_${idx}`;
                          const isDraggingThis = draggingShift?.chipKey === chipKey;
                          const badgeBgColor = itemObj.isException
                            ? 'rgba(245, 158, 11, 0.15)'
                            : isCustom
                              ? 'rgba(56, 189, 248, 0.12)'
                              : (dayType === 'weekday'
                                  ? 'rgba(239, 68, 68, 0.12)'
                                  : 'rgba(56, 189, 248, 0.12)');
                          const badgeTextColor = itemObj.isException
                            ? COLORS.accent
                            : isCustom
                              ? '#38bdf8'
                              : (dayType === 'weekday' ? '#ef4444' : '#38bdf8');

                          const badgeLabelNode = (
                            <ThemeText 
                              style={[
                                styles.holidayWorkerName, 
                                itemObj.isException 
                                  ? { color: badgeTextColor, fontWeight: 'bold' } 
                                  : { color: badgeTextColor }
                              ]} 
                              numberOfLines={1}
                              adjustsFontSizeToFit
                            >
                              {itemObj.name}{itemObj.label}
                            </ThemeText>
                          );

                          if (isWebAdminDragEnabled && itemObj.type !== '入職前') {
                            return (
                              <div
                                key={idx}
                                draggable={true}
                                title={`${itemObj.name}（${formatShiftDisplayType(itemObj)}）: ドラッグで別日へ移動 / クリックで編集`}
                                style={{
                                  width: '98%',
                                  paddingTop: 2,
                                  paddingBottom: 2,
                                  paddingLeft: 3,
                                  paddingRight: 3,
                                  borderRadius: 4,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  boxSizing: 'border-box',
                                  backgroundColor: badgeBgColor,
                                  border: isDraggingThis
                                    ? '1px dashed #22d3ee'
                                    : itemObj.isException
                                      ? `0.5px solid ${COLORS.accent}`
                                      : 'none',
                                  opacity: isDraggingThis ? 0.45 : 1,
                                  cursor: isDraggingThis ? 'grabbing' : 'grab',
                                  userSelect: 'none',
                                  transition: 'opacity 0.15s ease',
                                }}
                                onDragStart={(e) => {
                                  e.stopPropagation();
                                  if (e.dataTransfer) {
                                    e.dataTransfer.effectAllowed = 'move';
                                    try {
                                      e.dataTransfer.setData(
                                        'text/plain',
                                        JSON.stringify({
                                          staffId: itemObj.staff?.id || '',
                                          staffName: itemObj.name,
                                          fromDateStr: cellDateStr,
                                          type: itemObj.type,
                                        })
                                      );
                                    } catch {}
                                  }
                                  setDraggingShift({
                                    itemObj,
                                    fromDateStr: cellDateStr,
                                    staffId: String(itemObj.staff?.id || '').trim(),
                                    staffName: itemObj.name,
                                    chipKey,
                                  });
                                }}
                                onDragEnd={(e) => {
                                  e.stopPropagation();
                                  justDraggedAtRef.current = Date.now();
                                  setDraggingShift(null);
                                  setDragOverDateStr(null);
                                }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (Date.now() - justDraggedAtRef.current < 200) return;
                                  openQuickEditModal(itemObj, cellDateStr);
                                }}
                              >
                                {badgeLabelNode}
                              </div>
                            );
                          }

                          return (
                            <TouchableOpacity
                              key={idx}
                              disabled={!isAdmin}
                              style={[
                                styles.badgeItem,
                                itemObj.isException 
                                  ? { backgroundColor: badgeBgColor, borderColor: COLORS.accent, borderWidth: 0.5 }
                                  : { backgroundColor: badgeBgColor },
                                !isAdmin && { cursor: 'default' } as any
                              ]}
                              onPress={(e) => {
                                e?.stopPropagation?.();
                                if (isAdmin) {
                                  openQuickEditModal(itemObj, cellDateStr);
                                }
                              }}
                            >
                              {badgeLabelNode}
                            </TouchableOpacity>
                          );
                        })}
                        {displayList.length > 3 && (
                          <View style={styles.moreWorkersBadge}>
                            <ThemeText style={styles.moreWorkersText}>
                              他{displayList.length - 3}名
                            </ThemeText>
                          </View>
                        )}
                      </>
                    );
                  })()}
                </View>
              )}
            </>
          )}
        </TouchableOpacity>
      );

      if (isWebAdminDragEnabled) {
        cells.push(
          <div
            key={`day-${i}`}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 0,
              height: '100%',
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (e.dataTransfer) {
                e.dataTransfer.dropEffect = draggingShift?.fromDateStr === cellDateStr ? 'none' : 'move';
              }
              if (draggingShift && draggingShift.fromDateStr !== cellDateStr && dragOverDateStr !== cellDateStr) {
                setDragOverDateStr(cellDateStr);
              }
            }}
            onDragEnter={(e) => {
              e.preventDefault();
              if (draggingShift && draggingShift.fromDateStr !== cellDateStr) {
                setDragOverDateStr(cellDateStr);
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setDragOverDateStr((prev) => (prev === cellDateStr ? null : prev));
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragOverDateStr(null);
              const activeDrag = draggingShift;
              setDraggingShift(null);
              justDraggedAtRef.current = Date.now();
              if (!activeDrag || activeDrag.fromDateStr === cellDateStr) return;
              handleMoveShift(activeDrag.itemObj, activeDrag.fromDateStr, cellDateStr, { source: 'drag' });
            }}
          >
            {cellContent}
          </div>
        );
      } else {
        cells.push(cellContent);
      }
    });

    if (cells.length > 0) {
      while (cells.length < 7) cells.push(<View key={`empty-${cells.length}`} style={styles.dayCell} />);
      rows.push(<View key="last-row" style={styles.calendarRow}>{cells}</View>);
    }
    return rows;
  };

  if (!profile) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center', padding: 20 }]}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <ThemeText style={{ marginTop: 24, marginBottom: 8 }} variant="h2">プロフィールを取得中...</ThemeText>
        <ThemeText style={{ marginBottom: 40, color: COLORS.textSecondary, textAlign: 'center' }}>
          名簿情報との照合を行っています。{"\n"}しばらくお待ちください。
        </ThemeText>
        <TouchableOpacity 
          style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: '#ef4444' }}
          onPress={() => onLogout ? onLogout() : supabase.auth.signOut()}
        >
          <ThemeText color="#ef4444" bold>ログアウトして戻る</ThemeText>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 160 }} showsVerticalScrollIndicator={true}>
        <View style={styles.header}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <View>
              <ThemeText variant="h1">カレンダー [V76.6]</ThemeText>
              <ThemeText variant="caption" style={{ fontSize: 9, opacity: 0.3, color: COLORS.textSecondary }}>[BUILD: VERSION 76.6 - REMOVE DELETE ALL UI]</ThemeText>
            </View>
            <TouchableOpacity 
              style={{ padding: 8 }} 
              onPress={() => onLogout ? onLogout() : supabase.auth.signOut()}
            >
              <LogOut size={24} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>

      <ThemeCard style={styles.calendarContainer}>
        <View style={styles.monthHeader}>
          <TouchableOpacity onPress={() => setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() - 1))}>
            <ChevronLeft color={COLORS.text} size={24} />
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <ThemeText style={{ fontSize: 24 }}>{getSeasonalTheme(currentDate.getMonth()).icon}</ThemeText>
            <ThemeText variant="h2">{currentDate.getFullYear()}年 {currentDate.getMonth() + 1}月</ThemeText>
          </View>
          <TouchableOpacity onPress={() => setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() + 1))}>
            <ChevronRight color={COLORS.text} size={24} />
          </TouchableOpacity>
        </View>

        <View style={styles.weekDays}>
          {['日', '月', '火', '水', '木', '金', '土'].map((d, i) => (
            <ThemeText key={d} variant="caption" style={[styles.weekDayText, i === 0 && { color: '#ef4444' }, i === 6 && { color: '#3b82f6' }]}>{d}</ThemeText>
          ))}
        </View>

        <View style={styles.calendarGrid}>
          {renderCalendar()}
        </View>
      </ThemeCard>

      <View style={styles.detailScroll}>
        <ThemeCard style={styles.detailCard}>
          <View style={styles.detailHeader}>
            <ThemeText variant="h2">{selectedDate.getMonth() + 1}月{selectedDate.getDate()}日の詳細</ThemeText>
          </View>
          <View style={styles.detailRow}>
            <View style={styles.detailItem}>
              <View style={styles.detailTitleRow}><Users size={16} color={COLORS.primary} /><ThemeText variant="label" style={{ marginLeft: 8 }}>現在の出勤数 (全員)</ThemeText></View>
              <ThemeText variant="h1">
                {workingStaff.length}
                <ThemeText variant="caption"> 名</ThemeText>
              </ThemeText>
            </View>
          </View>

          {/* 出勤者一覧 */}
          <View style={styles.leavesSection}>
            <View style={styles.sectionDivider} />
            <View style={styles.leavesTitleRow}><Users size={16} color={COLORS.primary} /><ThemeText variant="label" style={{ color: COLORS.primary, marginLeft: 8 }}>出勤者一覧</ThemeText></View>
            {workingStaff.length > 0 ? workingStaff.map((item, idx) => {
              const isTarget = TARGET_UUID && item.staff?.id === TARGET_UUID;

              const isTransferType = (item.type || '').includes('振替') || 
                                     (item.details?.type || '').includes('振替') || 
                                     (item.status || '').includes('振替') || 
                                     (item.type || '').includes('振休') || 
                                     (item.details?.type || '').includes('振休') || 
                                     (item.status || '').includes('振休');
              
              const isAs = item.isAssistant || item.staff?.jobType === '助手' || item.staff?.role === '助手';
              const limit = isAs ? 7.5 : 7.75;

              let duration = item.hours ?? 
                               item.partialLeaveHours ?? 
                               item.leaveHours ?? 
                               item.details?.partialLeaveHours ?? 
                               item.details?.duration ?? 
                               item.details?.hours ?? 0;
              if (isTarget && isTransferType && !['振替7.75', '振7.75', '振替7.5', '振7.5', '振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5', '振替＋時間休'].includes(item.type || '')) {
                duration = limit;
              }

              if (['振替7.75', '振7.75', '振替7.5', '振7.5'].includes(item.type || '')) {
                return null;
              }

              if (isTransferType && duration >= limit && !['振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5'].includes(item.type || '')) {
                return null;
              }
              return (
                <TouchableOpacity 
                  key={idx} 
                  style={isAdmin ? styles.leafItemClickable : styles.leafItem}
                  onPress={() => isAdmin && openQuickEditModal(item, normalizeDate(getDateStr(selectedDate)))}
                  disabled={!isAdmin}
                >
                  <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
                    <ThemeText variant="caption" bold>
                      {item.staff.name} {item.isHomeVisit ? '[訪問リハ]' : (item.isAssistant ? '[助手]' : `[${item.staff.jobType || item.staff.profession}]`)}
                    </ThemeText>
                    {(() => {
                      let dur = item.details?.duration ?? item.hours ?? item.details?.hours ?? 0;

                      // 🚨 吉田のゴーストデータ（6月11日と7月1日の時間休3.75h）を強制スルー
                      const isYoshida = item.staff?.id === 'f003cc8e-2e9a-4cb0-8e1f-5c0bb03d024e' || item.staff?.name === '吉田';
                      const isGhostDate = item.date === '2026-06-11' || item.date === '2026-07-01';
                      if (isYoshida && isGhostDate && parseFloat(String(dur)) === 3.75 && item.type !== '振替3.75' && item.type !== '振3.75') {
                        dur = 0;
                      }

                      const customName = (item.type || '') !== '出張' ? (item.customType || item.details?.customType) : '';
                      const isCustom = (item.type || '') === 'カスタム' || ((item.type || '') !== '出張' && !!customName);
                      const tripTitle = (item.type || '') === '出張' ? (item.customTitle || item.customType || item.details?.customTitle || item.details?.customType || (item.details?.note && !['出張', '手動割当', '管理画面よりクイック変更', '管理画面より更新'].includes(item.details?.note) ? item.details?.note : '')) : '';

                      if (['出勤', '日勤', '公休'].includes(item.type || '') && !isCustom) {
                        return null;
                      }

                      if (dur > 0 || (item.type || '') === '振替4' || (item.type || '') === '振4' || (item.type || '') === '振替3.75' || (item.type || '') === '振3.75' || (item.type || '') === '振替3.5' || (item.type || '') === '振3.5' || (item.type || '') === '特別出勤' || isCustom) {
                        const text = isCustom
                          ? ` ${customName || 'カスタム'}`
                          : (item.type || '') === '特別出勤'
                          ? ` 特別出勤`
                          : ((item.type || '') === '振替4' || (item.type || '') === '振4')
                          ? ` 振4`
                          : ((item.type || '') === '振替3.75' || (item.type || '') === '振3.75')
                          ? ` 振3.75`
                          : ((item.type || '') === '振替3.5' || (item.type || '') === '振3.5')
                          ? ` 振3.5`
                          : (item.type || '') === '特休＋時間休'
                            ? ` 特休${item.details?.specialHours ?? 0}h＋時間休${item.details?.hourlyHours ?? 0}h`
                            : (item.type || '') === '振替＋時間休'
                              ? ` 振替4h＋時間休${item.details?.hourlyHours ?? (item.hours ? Math.max(0, item.hours - 4) : 0)}h`
                              : (item.type || '').includes('振替')
                              ? ` 振＋時`
                              : (item.type || '').includes('特')
                                ? ` 特休${dur}h`
                                : (item.type || '') === '出張'
                                  ? ` ${tripTitle || '出張'}${dur}h`
                                  : ` 時間休${dur}h`;
                        return (
                          <ThemeText variant="caption" style={{ color: isCustom ? '#38bdf8' : COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                            {text}
                          </ThemeText>
                        );
                      }
                      return null;
                    })()}
                    {item.details?.startTime && (
                      <ThemeText variant="caption" style={{ color: COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                        {`${item.details.startTime}-${item.details.endTime}`}
                      </ThemeText>
                    )}
                    {(() => {
                      const isApprovedItem = item.status === 'approved' || item.status === '承認' || item.is_manual === true || item.isManual === true;
                      const isPendingItem = !isApprovedItem && (item.status === 'pending' || item.status === '申請中');
                      return isPendingItem ? (
                        <ThemeText variant="caption" style={{ color: '#f59e0b', fontWeight: 'bold', marginLeft: 8 }}>
                          [申請中]
                        </ThemeText>
                      ) : null;
                    })()}
                  </View>
                  {isAdmin && <Edit3 size={14} color={COLORS.textSecondary} style={{ opacity: 0.6 }} />}
                </TouchableOpacity>
              );
            }) : (
              <ThemeText variant="caption" style={{ color: COLORS.textSecondary, marginTop: 4, marginLeft: 8 }}>出勤予定なし</ThemeText>
            )}
          </View>

          {/* 休暇・休日一覧 */}
          <View style={styles.leavesSection}>
            <View style={styles.sectionDivider} />
            <View style={styles.leavesTitleRow}><UserMinus size={16} color="#ef4444" /><ThemeText variant="label" style={{ color: '#ef4444', marginLeft: 8 }}>休暇・休日</ThemeText></View>
            {offStaff.length > 0 ? offStaff.map((item, idx) => {
              const isTarget = TARGET_UUID && item.staff?.id === TARGET_UUID;

              const isTransferType = (item.type || '').includes('振替') || 
                                     (item.details?.type || '').includes('振替') || 
                                     (item.status || '').includes('振替') || 
                                     (item.type || '').includes('振休') || 
                                     (item.details?.type || '').includes('振休') || 
                                     (item.status || '').includes('振休');
              
              const isAs = item.isAssistant || item.staff?.jobType === '助手' || item.staff?.role === '助手';
              const limit = isAs ? 7.5 : 7.75;

              let duration = item.hours ?? 
                               item.partialLeaveHours ?? 
                               item.leaveHours ?? 
                               item.details?.partialLeaveHours ?? 
                               item.details?.duration ?? 
                               item.details?.hours ?? 0;
              if (isTarget && isTransferType && !['振替7.75', '振7.75', '振替7.5', '振7.5', '振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5', '振替＋時間休'].includes(item.type || '')) {
                duration = limit;
              }
              const isException = isTransferType && duration >= limit && !['振替7.75', '振7.75', '振替7.5', '振7.5', '振替4', '振4', '振替3.75', '振3.75', '振替3.5', '振3.5'].includes(item.type || '');
              return (
                <TouchableOpacity 
                  key={idx} 
                  style={isAdmin ? styles.leafItemClickable : styles.leafItem}
                  onPress={() => isAdmin && openQuickEditModal(item, normalizeDate(getDateStr(selectedDate)))}
                  disabled={!isAdmin}
                >
                  <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
                    <ThemeText 
                      variant="caption" 
                      bold={item.type !== '公休' && item.type !== '年休'} 
                      style={{ color: (item.type !== '公休' && item.type !== '年休') ? COLORS.primary : COLORS.textSecondary }}
                    >
                      {item.staff.name} {item.isHomeVisit ? '[訪問リハ]' : (item.isAssistant ? '[助手]' : `[${item.staff.jobType || item.staff.profession}]`)}
                    </ThemeText>
                     {(item.type === '振替7.75' || item.type === '振7.75') ? (
                       <ThemeText variant="caption" style={{ color: COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                         {' 振7.75'}
                       </ThemeText>
                     ) : (item.type === '振替7.5' || item.type === '振7.5') ? (
                       <ThemeText variant="caption" style={{ color: COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                         {' 振7.5'}
                       </ThemeText>
                     ) : (isException || item.type === '振替＋時間休') ? (
                       <ThemeText variant="caption" style={{ color: COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                         {' 振＋時'}
                       </ThemeText>
                     ) : (item.type === '振替4' || item.type === '振4') ? (
                       <ThemeText variant="caption" style={{ color: COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                         {' 振4'}
                       </ThemeText>
                     ) : (item.type === '振替3.75' || item.type === '振3.75') ? (
                       <ThemeText variant="caption" style={{ color: COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                         {' 振3.75'}
                       </ThemeText>
                     ) : (item.type === '振替3.5' || item.type === '振3.5') ? (
                       <ThemeText variant="caption" style={{ color: COLORS.accent, fontWeight: 'bold', marginLeft: 8 }}>
                         {' 振3.5'}
                       </ThemeText>
                     ) : (
                      <ThemeText 
                        variant="caption" 
                        bold={item.type !== '公休' && item.type !== '年休'}
                        style={{ marginLeft: 8, color: (item.type !== '公休' && item.type !== '年休') ? COLORS.primary : COLORS.textSecondary }} 
                        numberOfLines={1}
                      >
                        {(() => {
                          const tripTitle = (item.type || '') === '出張' ? (item.customTitle || item.customType || item.details?.customTitle || item.details?.customType || (item.details?.note && !['出張', '手動割当', '管理画面よりクイック変更', '管理画面より更新'].includes(item.details?.note) ? item.details?.note : '')) : '';
                          const displayType = tripTitle || item.type;
                          const dur = item.details?.duration ?? item.hours ?? item.details?.hours ?? 0;
                          // 公休・年休・有給・夏季休暇などの全日休日は時間を絶対に非表示
                          const shouldShowHours = !['公休', '年休', '有給', '有給休暇', '年給', '夏季休暇', '全休', '特別出勤', 'カスタム', '振替7.75', '振7.75', '振替7.5', '振7.5', '振替3.5', '振3.5'].includes(item.type || '') && dur > 0;
                          return (
                            <>
                              ({displayType})
                              {item.details?.startTime && <ThemeText variant="caption" style={{ color: COLORS.accent }}> {item.details.startTime}-{item.details.endTime}</ThemeText>}
                              {(!item.details?.startTime && shouldShowHours) && (
                                <ThemeText variant="caption" style={{ color: COLORS.accent }}> {dur}h</ThemeText>
                              )}
                            </>
                          );
                        })()}
                        {(() => {
                          const isApprovedItem = item.status === 'approved' || item.status === '承認' || item.is_manual === true || item.isManual === true;
                          const isPendingItem = !isApprovedItem && (item.status === 'pending' || item.status === '申請中');
                          return isPendingItem ? (
                            <ThemeText variant="caption" style={{ color: '#f59e0b', fontWeight: 'bold' }}> [申請中]</ThemeText>
                          ) : null;
                        })()}
                      </ThemeText>
                    )}
                  </View>
                  {isAdmin && <Edit3 size={14} color={COLORS.textSecondary} style={{ opacity: 0.6, marginRight: 4 }} />}
                  {(isPrivileged || (profile && item.staff && normalizeName(profile.name) === normalizeName(item.staff.name))) && (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {(() => {
                        const isApprovedItem = item.status === 'approved' || item.status === '承認' || item.is_manual === true || item.isManual === true;
                        const isPendingItem = !isApprovedItem && (item.status === 'pending' || item.status === '申請中');
                        return isPendingItem ? (
                          <TouchableOpacity 
                            style={[styles.smallActionBtn, { borderColor: COLORS.primary, backgroundColor: 'rgba(56, 189, 248, 0.05)' }]}
                            onPress={() => item.requestId && approveRequest && approveRequest(item.requestId, 'approved')}
                          >
                            <Check size={14} color={COLORS.primary} />
                          </TouchableOpacity>
                        ) : null;
                      })()}
                    </View>
                  )}
                </TouchableOpacity>
              );
            }) : (
              <ThemeText variant="caption" style={{ color: COLORS.textSecondary, marginTop: 4, marginLeft: 8 }}>休暇者なし</ThemeText>
            )}
          </View>
        </ThemeCard>
      </View>
      </ScrollView>

      {/* Staff Assignment Modal */}
      <Modal visible={isAddStaffModalVisible} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <View>
                <ThemeText variant="h2">スタッフを出勤に割り当て</ThemeText>
                <ThemeText variant="caption">{formatDate(selectedDate)}</ThemeText>
              </View>
              <TouchableOpacity onPress={() => setIsAddStaffModalVisible(false)}>
                <XCircle color={COLORS.textSecondary} size={24} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 400 }}>
              {staffList
                .filter(s => {
                  const mStr = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;
                  const selDateStr = getDateStr(selectedDate);
                  const start = (s.leave_start_date || s.leaveStartDate || '').trim();
                  const end = (s.leave_end_date || s.leaveEndDate || '').trim();
                  const isLeavePeriod = (start && end) ? (start <= selDateStr && selDateStr <= end) : start ? (start <= selDateStr) : end ? (selDateStr <= end) : true;
                  const isLongTerm = (s.status === '長期休暇' && isLeavePeriod) || s.status === '無効' || isHiddenBeforeHireOnDate(s, selDateStr);
                  const isNoHoliday = (getDayType(selectedDate) !== 'weekday') && (s.monthlyNoHoliday?.[mStr] ?? s.noHoliday);
                  // [V61.3] 既に手動データが存在していても、何度でも上書き修正できるように除外フィルターを撤廃
                  
                  return !isLongTerm && !isNoHoliday;
                })
                .map((staff, idx) => {
                  const isSelected = selectedStaffToAdd.includes(staff.name);
                  return (
                    <TouchableOpacity 
                      key={staff.id || idx} 
                      style={[styles.staffSelectOption, isSelected && styles.staffSelectOptionActive]}
                      onPress={() => {
                        if (isSelected) {
                          setSelectedStaffToAdd(selectedStaffToAdd.filter(n => n !== staff.name));
                        } else {
                          setSelectedStaffToAdd([...selectedStaffToAdd, staff.name]);
                        }
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <ThemeText variant="body" bold={!isSelected} color={isSelected ? 'white' : COLORS.text}>{staff.name}</ThemeText>
                        <ThemeText variant="caption" color={isSelected ? 'white' : COLORS.textSecondary}>{staff.placement} / {staff.jobType || staff.profession}</ThemeText>
                      </View>
                      {isSelected && <Check color="white" size={20} />}
                    </TouchableOpacity>
                  );
                })}
            </ScrollView>

            <View style={styles.modalButtons}>
              <TouchableOpacity 
                style={[styles.modalButton, styles.modalCancelButton]} 
                onPress={() => setIsAddStaffModalVisible(false)}
              >
                <ThemeText bold>キャンセル</ThemeText>
              </TouchableOpacity>
              <TouchableOpacity 
                style={[styles.modalButton, styles.modalSubmitButton]} 
                onPress={() => setIsTypeModalVisible(true)}
                disabled={selectedStaffToAdd.length === 0}
              >
                <ThemeText bold color="white">次へ ({selectedStaffToAdd.length}名)</ThemeText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Type Selection Modal */}
      <Modal visible={isTypeModalVisible} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { padding: 24 }]}>
            <View style={{ marginBottom: 20 }}>
              <ThemeText variant="h2">種別を選択</ThemeText>
              <ThemeText variant="caption">{selectedStaffToAdd.join(', ')}</ThemeText>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 20 }}>
              {['出勤', 'カスタム', '時間休', '公休', '特休', '年休', '振替7.75', '振替7.5', '振替4', '振替3.75', '振替3.5', '特休＋時間休', '振替＋時間休', '出張', '空欄'].map(t => (
                <TouchableOpacity 
                  key={t}
                  style={[
                    { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border, backgroundColor: 'rgba(255,255,255,0.05)' },
                    selectedType === t && { backgroundColor: COLORS.primary, borderColor: COLORS.primary }
                  ]}
                  onPress={() => {
                    setSelectedType(t);
                    if (t === '振替7.75') {
                      setHourlyDuration(7.75);
                    } else if (t === '振替7.5') {
                      setHourlyDuration(7.5);
                    } else if (t === '振替3.75') {
                      setHourlyDuration(3.75);
                    } else if (t === '振替3.5') {
                      setHourlyDuration(3.5);
                    } else if (t === '振替4') {
                      setHourlyDuration(4.0);
                    } else if (t === '出張' && (!hourlyDuration || hourlyDuration <= 1.0)) {
                      setHourlyDuration(7.75);
                    }
                  }}
                >
                  <ThemeText color={selectedType === t ? 'white' : COLORS.text} bold={selectedType === t}>{t}</ThemeText>
                </TouchableOpacity>
              ))}
            </View>

            {selectedType === 'カスタム' && (
              <View style={{ marginBottom: 20 }}>
                <ThemeText variant="label" style={{ marginBottom: 8 }}>項目名 (出勤扱い・時間計算なし)</ThemeText>
                <TextInput
                  style={{
                    backgroundColor: 'rgba(255,255,255,0.08)',
                    borderRadius: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    color: COLORS.text,
                    borderWidth: 1,
                    borderColor: COLORS.border,
                    fontSize: 14,
                  }}
                  placeholder="項目名を入力 (例: 外部研修)"
                  placeholderTextColor={COLORS.textSecondary}
                  value={customTitle}
                  onChangeText={setCustomTitle}
                />
              </View>
            )}

            {selectedType === '出張' && (
              <View style={{ marginBottom: 20 }}>
                <ThemeText variant="label" style={{ marginBottom: 8 }}>出張・研修名 (任意・未入力時は「出張」)</ThemeText>
                <TextInput
                  style={{
                    backgroundColor: 'rgba(255,255,255,0.08)',
                    borderRadius: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    color: COLORS.text,
                    borderWidth: 1,
                    borderColor: COLORS.border,
                    fontSize: 14,
                  }}
                  placeholder="出張・研修名を入力 (例: 〇〇学会)"
                  placeholderTextColor={COLORS.textSecondary}
                  value={tripTitle}
                  onChangeText={setTripTitle}
                />
              </View>
            )}

            {(selectedType === '時間休' || selectedType === '特休' || selectedType === '特休＋時間休' || selectedType === '振替＋時間休' || selectedType === '出張') && (
              <View style={{ marginBottom: 20 }}>
                <ThemeText variant="label" style={{ marginBottom: 8 }}>時間設定 (15分単位)</ThemeText>
                {selectedType === '特休＋時間休' ? (
                  <View style={{ gap: 16 }}>
                    <View>
                      <ThemeText variant="caption" style={{ marginBottom: 6 }}>特休の時間数</ThemeText>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                        <TouchableOpacity onPress={() => setAdminSpecialHours(Math.max(0.25, adminSpecialHours - 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>-</ThemeText>
                        </TouchableOpacity>
                        <ThemeText variant="h2" color={COLORS.primary}>{adminSpecialHours.toFixed(2)}h</ThemeText>
                        <TouchableOpacity onPress={() => setAdminSpecialHours(Math.min(8.0, adminSpecialHours + 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>+</ThemeText>
                        </TouchableOpacity>
                      </View>
                    </View>
                    <View>
                      <ThemeText variant="caption" style={{ marginBottom: 6 }}>時間休の時間数</ThemeText>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                        <TouchableOpacity onPress={() => setAdminHourlyHours(Math.max(0.25, adminHourlyHours - 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>-</ThemeText>
                        </TouchableOpacity>
                        <ThemeText variant="h2" color={COLORS.primary}>{adminHourlyHours.toFixed(2)}h</ThemeText>
                        <TouchableOpacity onPress={() => setAdminHourlyHours(Math.min(8.0, adminHourlyHours + 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>+</ThemeText>
                        </TouchableOpacity>
                      </View>
                    </View>
                    <ThemeText variant="caption" bold style={{ marginTop: 4 }}>合計時間: {(adminSpecialHours + adminHourlyHours).toFixed(2)}h</ThemeText>
                  </View>
                ) : selectedType === '振替＋時間休' ? (
                  <View style={{ gap: 12 }}>
                    <View style={{ backgroundColor: 'rgba(56, 189, 248, 0.12)', padding: 10, borderRadius: 8, borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.3)' }}>
                      <ThemeText variant="caption" color={COLORS.primary} bold>
                        ※ 振替4時間 ＋ 時間休 {adminHourlyHours.toFixed(2)}時間（合計: {(4.0 + adminHourlyHours).toFixed(2)}h）
                      </ThemeText>
                      <ThemeText variant="caption" style={{ color: COLORS.textSecondary, fontSize: 11, marginTop: 2 }}>
                        ※ 時間休 {adminHourlyHours.toFixed(2)}h が年休から消化されます
                      </ThemeText>
                    </View>

                    <View>
                      <ThemeText variant="caption" style={{ marginBottom: 6 }}>時間休の時間数を選択</ThemeText>
                      <View style={{ flexDirection: 'row', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                        {[1.0, 2.0, 3.0, 3.5, 3.75].map((preset) => (
                          <TouchableOpacity
                            key={preset}
                            style={[
                              { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: COLORS.border, backgroundColor: 'rgba(255,255,255,0.05)' },
                              adminHourlyHours === preset && { backgroundColor: COLORS.primary, borderColor: COLORS.primary }
                            ]}
                            onPress={() => setAdminHourlyHours(preset)}
                          >
                            <ThemeText variant="caption" bold={adminHourlyHours === preset} color={adminHourlyHours === preset ? 'white' : COLORS.text}>
                              {preset}h
                            </ThemeText>
                          </TouchableOpacity>
                        ))}
                      </View>

                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                        <TouchableOpacity onPress={() => setAdminHourlyHours(Math.max(0.25, adminHourlyHours - 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>-</ThemeText>
                        </TouchableOpacity>
                        <ThemeText variant="h2" color={COLORS.primary}>{adminHourlyHours.toFixed(2)}h</ThemeText>
                        <TouchableOpacity onPress={() => setAdminHourlyHours(Math.min(8.0, adminHourlyHours + 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>+</ThemeText>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                    <TouchableOpacity onPress={() => setHourlyDuration(Math.max(0.25, hourlyDuration - 0.25))} style={styles.addStaffBtn}>
                      <ThemeText bold>-</ThemeText>
                    </TouchableOpacity>
                    <ThemeText variant="h2" color={COLORS.primary}>{hourlyDuration.toFixed(2)}h</ThemeText>
                    <TouchableOpacity onPress={() => setHourlyDuration(Math.min(8.0, hourlyDuration + 0.25))} style={styles.addStaffBtn}>
                      <ThemeText bold>+</ThemeText>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}

            <View style={styles.modalButtons}>
              <TouchableOpacity style={[styles.modalButton, styles.modalCancelButton]} onPress={() => setIsTypeModalVisible(false)}>
                <ThemeText>戻る</ThemeText>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalButton, styles.modalSubmitButton]} onPress={() => handleAddStaff(selectedStaffToAdd)}>
                <ThemeText bold color="white">確定する</ThemeText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Quick Shift Edit / Move / Delete Modal */}
      <Modal visible={!!selectedShiftToEdit} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxWidth: 450 }]}>
            <View style={styles.modalHeader}>
              <View>
                <ThemeText variant="h2">{selectedShiftToEdit?.staff?.name || selectedShiftToEdit?.staffName || 'スタッフ'} のシフト</ThemeText>
                <ThemeText variant="caption" color={COLORS.textSecondary}>
                  {selectedShiftToEdit?.date}（現在: {selectedShiftToEdit?.type || '未設定'}{selectedShiftToEdit?.hours ? ` ${selectedShiftToEdit?.hours}h` : ''}）
                </ThemeText>
              </View>
              <TouchableOpacity onPress={() => setSelectedShiftToEdit(null)}>
                <XCircle color={COLORS.textSecondary} size={24} />
              </TouchableOpacity>
            </View>

            {/* Tab Selection */}
            <View style={styles.tabBar}>
              <TouchableOpacity 
                style={[styles.tabItem, editActionTab === 'type' && styles.tabItemActive]}
                onPress={() => setEditActionTab('type')}
              >
                <Edit3 size={15} color={editActionTab === 'type' ? 'white' : COLORS.textSecondary} />
                <ThemeText variant="caption" bold={editActionTab === 'type'} color={editActionTab === 'type' ? 'white' : COLORS.textSecondary} style={{ marginLeft: 4, fontSize: 11 }} numberOfLines={1}>
                  種別変更
                </ThemeText>
              </TouchableOpacity>

              <TouchableOpacity 
                style={[styles.tabItem, editActionTab === 'move' && styles.tabItemActive]}
                onPress={() => setEditActionTab('move')}
              >
                <Move size={15} color={editActionTab === 'move' ? 'white' : COLORS.textSecondary} />
                <ThemeText variant="caption" bold={editActionTab === 'move'} color={editActionTab === 'move' ? 'white' : COLORS.textSecondary} style={{ marginLeft: 4, fontSize: 11 }} numberOfLines={1}>
                  別日へ移動
                </ThemeText>
              </TouchableOpacity>

              <TouchableOpacity 
                style={[styles.tabItem, editActionTab === 'copy' && styles.tabItemActive]}
                onPress={() => setEditActionTab('copy')}
              >
                <Copy size={15} color={editActionTab === 'copy' ? 'white' : COLORS.textSecondary} />
                <ThemeText variant="caption" bold={editActionTab === 'copy'} color={editActionTab === 'copy' ? 'white' : COLORS.textSecondary} style={{ marginLeft: 4, fontSize: 11 }} numberOfLines={1}>
                  別日へ複製
                </ThemeText>
              </TouchableOpacity>

              <TouchableOpacity 
                style={[styles.tabItem, editActionTab === 'delete' && styles.tabItemDeleteActive]}
                onPress={() => setEditActionTab('delete')}
              >
                <Trash2 size={15} color={editActionTab === 'delete' ? 'white' : '#ef4444'} />
                <ThemeText variant="caption" bold={editActionTab === 'delete'} color={editActionTab === 'delete' ? 'white' : '#ef4444'} style={{ marginLeft: 4, fontSize: 11 }} numberOfLines={1}>
                  削除
                </ThemeText>
              </TouchableOpacity>
            </View>

            {/* TAB 1: 種別変更 */}
            {editActionTab === 'type' && (
              <View style={{ marginTop: 16 }}>
                <ThemeText variant="label" style={{ marginBottom: 10 }}>変更後の種別を選択</ThemeText>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
                  {['出勤', 'カスタム', '年休', '公休', '特休', '時間休', '振替7.75', '振替7.5', '振替4', '振替3.75', '振替3.5', '夏季休暇', '特休＋時間休', '振替＋時間休', '出張'].map(t => (
                    <TouchableOpacity 
                      key={t}
                      style={[
                        styles.typeChip,
                        newEditType === t && styles.typeChipActive
                      ]}
                      onPress={() => {
                        setNewEditType(t);
                        if (t === '振替7.75') {
                          setNewEditHours(7.75);
                        } else if (t === '振替7.5') {
                          setNewEditHours(7.5);
                        } else if (t === '振替3.75') {
                          setNewEditHours(3.75);
                        } else if (t === '振替3.5') {
                          setNewEditHours(3.5);
                        } else if (t === '振替4') {
                          setNewEditHours(4.0);
                        } else if (t === '出張' && (!newEditHours || newEditHours <= 1.0)) {
                          const isAs = selectedShiftToEdit?.staff?.jobType === '助手' || selectedShiftToEdit?.staff?.role === '助手' || selectedShiftToEdit?.isAssistant;
                          setNewEditHours(isAs ? 7.5 : 7.75);
                        }
                      }}
                    >
                      <ThemeText variant="caption" bold={newEditType === t} color={newEditType === t ? 'white' : COLORS.text}>{t}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                {newEditType === 'カスタム' && (
                  <View style={{ marginBottom: 16 }}>
                    <ThemeText variant="label" style={{ marginBottom: 8 }}>項目名 (出勤扱い・時間計算なし)</ThemeText>
                    <TextInput
                      style={{
                        backgroundColor: 'rgba(255,255,255,0.08)',
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        color: COLORS.text,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        fontSize: 14,
                      }}
                      placeholder="項目名を入力 (例: 外部研修)"
                      placeholderTextColor={COLORS.textSecondary}
                      value={editCustomTitle}
                      onChangeText={setEditCustomTitle}
                    />
                  </View>
                )}

                {newEditType === '出張' && (
                  <View style={{ marginBottom: 16 }}>
                    <ThemeText variant="label" style={{ marginBottom: 8 }}>出張・研修名 (任意・未入力時は「出張」)</ThemeText>
                    <TextInput
                      style={{
                        backgroundColor: 'rgba(255,255,255,0.08)',
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        color: COLORS.text,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                        fontSize: 14,
                      }}
                      placeholder="出張・研修名を入力 (例: 〇〇学会)"
                      placeholderTextColor={COLORS.textSecondary}
                      value={editTripTitle}
                      onChangeText={setEditTripTitle}
                    />
                  </View>
                )}

                {/* 時間設定 */}
                {(newEditType === '時間休' || newEditType === '特休' || newEditType === '特休＋時間休' || newEditType === '振替＋時間休' || newEditType === '出張') && (
                  <View style={{ marginBottom: 16, padding: 12, backgroundColor: 'rgba(255,255,255,0.03)', borderRadius: 12 }}>
                    <ThemeText variant="label" style={{ marginBottom: 8 }}>時間設定 (15分単位)</ThemeText>
                    {newEditType === '特休＋時間休' ? (
                      <View style={{ gap: 12 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <ThemeText variant="caption">特休:</ThemeText>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                            <TouchableOpacity onPress={() => setNewEditSpecialHours(Math.max(0.25, newEditSpecialHours - 0.25))} style={styles.addStaffBtn}>
                              <ThemeText bold>-</ThemeText>
                            </TouchableOpacity>
                            <ThemeText bold color={COLORS.primary}>{newEditSpecialHours.toFixed(2)}h</ThemeText>
                            <TouchableOpacity onPress={() => setNewEditSpecialHours(Math.min(8.0, newEditSpecialHours + 0.25))} style={styles.addStaffBtn}>
                              <ThemeText bold>+</ThemeText>
                            </TouchableOpacity>
                          </View>
                        </View>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <ThemeText variant="caption">時間休:</ThemeText>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                            <TouchableOpacity onPress={() => setNewEditHourlyHours(Math.max(0.25, newEditHourlyHours - 0.25))} style={styles.addStaffBtn}>
                              <ThemeText bold>-</ThemeText>
                            </TouchableOpacity>
                            <ThemeText bold color={COLORS.primary}>{newEditHourlyHours.toFixed(2)}h</ThemeText>
                            <TouchableOpacity onPress={() => setNewEditHourlyHours(Math.min(8.0, newEditHourlyHours + 0.25))} style={styles.addStaffBtn}>
                              <ThemeText bold>+</ThemeText>
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>
                    ) : newEditType === '振替＋時間休' ? (
                      <View style={{ gap: 10 }}>
                        <View style={{ backgroundColor: 'rgba(56, 189, 248, 0.12)', padding: 8, borderRadius: 8, borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.3)' }}>
                          <ThemeText variant="caption" color={COLORS.primary} bold>
                            ※ 振替4時間 ＋ 時間休 {newEditHourlyHours.toFixed(2)}時間（合計: {(4.0 + newEditHourlyHours).toFixed(2)}h）
                          </ThemeText>
                          <ThemeText variant="caption" style={{ color: COLORS.textSecondary, fontSize: 11, marginTop: 2 }}>
                            ※ 時間休 {newEditHourlyHours.toFixed(2)}h が年休から消化されます
                          </ThemeText>
                        </View>
                        <View style={{ flexDirection: 'row', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                          {[1.0, 2.0, 3.0, 3.5, 3.75].map((preset) => (
                            <TouchableOpacity
                              key={preset}
                              style={[
                                { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: COLORS.border, backgroundColor: 'rgba(255,255,255,0.05)' },
                                newEditHourlyHours === preset && { backgroundColor: COLORS.primary, borderColor: COLORS.primary }
                              ]}
                              onPress={() => setNewEditHourlyHours(preset)}
                            >
                              <ThemeText variant="caption" bold={newEditHourlyHours === preset} color={newEditHourlyHours === preset ? 'white' : COLORS.text}>
                                {preset}h
                              </ThemeText>
                            </TouchableOpacity>
                          ))}
                        </View>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <ThemeText variant="caption">時間休:</ThemeText>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                            <TouchableOpacity onPress={() => setNewEditHourlyHours(Math.max(0.25, newEditHourlyHours - 0.25))} style={styles.addStaffBtn}>
                              <ThemeText bold>-</ThemeText>
                            </TouchableOpacity>
                            <ThemeText bold color={COLORS.primary}>{newEditHourlyHours.toFixed(2)}h</ThemeText>
                            <TouchableOpacity onPress={() => setNewEditHourlyHours(Math.min(8.0, newEditHourlyHours + 0.25))} style={styles.addStaffBtn}>
                              <ThemeText bold>+</ThemeText>
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>
                    ) : (
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 }}>
                        <TouchableOpacity onPress={() => setNewEditHours(Math.max(0.25, newEditHours - 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>-</ThemeText>
                        </TouchableOpacity>
                        <ThemeText variant="h2" color={COLORS.primary}>{newEditHours.toFixed(2)}h</ThemeText>
                        <TouchableOpacity onPress={() => setNewEditHours(Math.min(8.0, newEditHours + 0.25))} style={styles.addStaffBtn}>
                          <ThemeText bold>+</ThemeText>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                )}

                <View style={styles.modalButtons}>
                  <TouchableOpacity style={[styles.modalButton, styles.modalCancelButton]} onPress={() => setSelectedShiftToEdit(null)}>
                    <ThemeText>キャンセル</ThemeText>
                  </TouchableOpacity>
                  <TouchableOpacity 
                    style={[styles.modalButton, styles.modalSubmitButton]} 
                    onPress={handleQuickEditType}
                    disabled={isProcessingShift}
                  >
                    {isProcessingShift ? <ActivityIndicator color="white" /> : <ThemeText bold color="white">変更を保存</ThemeText>}
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* TAB 2: 日付移動 */}
            {editActionTab === 'move' && (
              <View style={{ marginTop: 16 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <ThemeText variant="label">移動先の日付を選択</ThemeText>

                  {/* 月切り替えコントロール */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 10, paddingHorizontal: 4, paddingVertical: 2 }}>
                    <TouchableOpacity 
                      style={{ padding: 6 }} 
                      onPress={() => {
                        const newM = new Date(moveTargetMonth.getFullYear(), moveTargetMonth.getMonth() - 1, 1);
                        setMoveTargetMonth(newM);
                      }}
                    >
                      <ChevronLeft size={16} color={COLORS.text} />
                    </TouchableOpacity>

                    <ThemeText variant="caption" bold style={{ paddingHorizontal: 8 }}>
                      {moveTargetMonth.getFullYear()}年 {moveTargetMonth.getMonth() + 1}月
                    </ThemeText>

                    <TouchableOpacity 
                      style={{ padding: 6 }} 
                      onPress={() => {
                        const newM = new Date(moveTargetMonth.getFullYear(), moveTargetMonth.getMonth() + 1, 1);
                        setMoveTargetMonth(newM);
                      }}
                    >
                      <ChevronRight size={16} color={COLORS.text} />
                    </TouchableOpacity>
                  </View>
                </View>
                
                <ScrollView style={{ maxHeight: 200, marginBottom: 16 }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {(() => {
                      const targetYear = moveTargetMonth.getFullYear();
                      const targetMonth = moveTargetMonth.getMonth();
                      const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();

                      return Array.from({ length: daysInTargetMonth }, (_, idx) => {
                        const dayNum = idx + 1;
                        const dateStr = `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                        const isCurrent = selectedShiftToEdit?.date === dateStr;
                        const isTarget = targetMoveDate === dateStr;
                        const tempDate = new Date(targetYear, targetMonth, dayNum);
                        const dType = getDayType(tempDate);

                        return (
                          <TouchableOpacity
                            key={dayNum}
                            disabled={isCurrent}
                            style={[
                              styles.moveDateChip,
                              isTarget && styles.moveDateChipActive,
                              isCurrent && { opacity: 0.35 }
                            ]}
                            onPress={() => setTargetMoveDate(dateStr)}
                          >
                            <ThemeText 
                              variant="caption" 
                              bold={isTarget}
                              color={isTarget ? 'white' : (dType === 'sun' || dType === 'holiday' ? '#ef4444' : dType === 'sat' ? '#3b82f6' : COLORS.text)}
                            >
                              {dayNum}日{isCurrent ? '(現在)' : ''}
                            </ThemeText>
                          </TouchableOpacity>
                        );
                      });
                    })()}
                  </View>
                </ScrollView>

                <View style={styles.modalButtons}>
                  <TouchableOpacity style={[styles.modalButton, styles.modalCancelButton]} onPress={() => setSelectedShiftToEdit(null)}>
                    <ThemeText>キャンセル</ThemeText>
                  </TouchableOpacity>
                  <TouchableOpacity 
                    style={[styles.modalButton, styles.modalSubmitButton]} 
                    onPress={() => handleMoveShift(selectedShiftToEdit, selectedShiftToEdit?.date, targetMoveDate, { source: 'modal' })}
                    disabled={isProcessingShift || !targetMoveDate || targetMoveDate === selectedShiftToEdit?.date}
                  >
                    {isProcessingShift ? <ActivityIndicator color="white" /> : (
                      <ThemeText bold color="white">
                        {targetMoveDate ? `${targetMoveDate.split('-')[1]}月${parseInt(targetMoveDate.split('-')[2], 10)}日へ移動` : 'この日付へ移動'}
                      </ThemeText>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* TAB: 日付複製 */}
            {editActionTab === 'copy' && (
              <View style={{ marginTop: 16 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <ThemeText variant="label">複製先の日付を選択</ThemeText>

                  {/* 月切り替えコントロール */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 10, paddingHorizontal: 4, paddingVertical: 2 }}>
                    <TouchableOpacity 
                      style={{ padding: 6 }} 
                      onPress={() => {
                        const newM = new Date(copyTargetMonth.getFullYear(), copyTargetMonth.getMonth() - 1, 1);
                        setCopyTargetMonth(newM);
                      }}
                    >
                      <ChevronLeft size={16} color={COLORS.text} />
                    </TouchableOpacity>

                    <ThemeText variant="caption" bold style={{ paddingHorizontal: 8 }}>
                      {copyTargetMonth.getFullYear()}年 {copyTargetMonth.getMonth() + 1}月
                    </ThemeText>

                    <TouchableOpacity 
                      style={{ padding: 6 }} 
                      onPress={() => {
                        const newM = new Date(copyTargetMonth.getFullYear(), copyTargetMonth.getMonth() + 1, 1);
                        setCopyTargetMonth(newM);
                      }}
                    >
                      <ChevronRight size={16} color={COLORS.text} />
                    </TouchableOpacity>
                  </View>
                </View>
                
                <ScrollView style={{ maxHeight: 200, marginBottom: 16 }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {(() => {
                      const targetYear = copyTargetMonth.getFullYear();
                      const targetMonth = copyTargetMonth.getMonth();
                      const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();

                      return Array.from({ length: daysInTargetMonth }, (_, idx) => {
                        const dayNum = idx + 1;
                        const dateStr = `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                        const isCurrent = selectedShiftToEdit?.date === dateStr;
                        const isTarget = targetCopyDate === dateStr;
                        const tempDate = new Date(targetYear, targetMonth, dayNum);
                        const dType = getDayType(tempDate);

                        return (
                          <TouchableOpacity
                            key={dayNum}
                            style={[
                              styles.moveDateChip,
                              isTarget && styles.moveDateChipActive,
                            ]}
                            onPress={() => setTargetCopyDate(dateStr)}
                          >
                            <ThemeText 
                              variant="caption" 
                              bold={isTarget}
                              color={isTarget ? 'white' : (dType === 'sun' || dType === 'holiday' ? '#ef4444' : dType === 'sat' ? '#3b82f6' : COLORS.text)}
                            >
                              {dayNum}日{isCurrent ? '(元の日)' : ''}
                            </ThemeText>
                          </TouchableOpacity>
                        );
                      });
                    })()}
                  </View>
                </ScrollView>

                <View style={styles.modalButtons}>
                  <TouchableOpacity style={[styles.modalButton, styles.modalCancelButton]} onPress={() => setSelectedShiftToEdit(null)}>
                    <ThemeText>キャンセル</ThemeText>
                  </TouchableOpacity>
                  <TouchableOpacity 
                    style={[styles.modalButton, styles.modalSubmitButton]} 
                    onPress={() => handleCopyShift(selectedShiftToEdit, targetCopyDate)}
                    disabled={isProcessingShift || !targetCopyDate}
                  >
                    {isProcessingShift ? <ActivityIndicator color="white" /> : (
                      <ThemeText bold color="white">
                        {targetCopyDate ? `${parseInt(targetCopyDate.split('-')[1], 10)}月${parseInt(targetCopyDate.split('-')[2], 10)}日へ複製` : 'この日付へ複製'}
                      </ThemeText>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* TAB: 削除 */}
            {editActionTab === 'delete' && (
              <View style={{ marginTop: 16 }}>
                <View style={{ padding: 16, backgroundColor: 'rgba(239, 68, 68, 0.08)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(239, 68, 68, 0.2)', marginBottom: 20 }}>
                  <ThemeText bold color="#ef4444" style={{ marginBottom: 4 }}>予定の削除確認</ThemeText>
                  <ThemeText variant="caption" color={COLORS.textSecondary}>
                    {selectedShiftToEdit?.staff?.name || selectedShiftToEdit?.staffName} さんの {selectedShiftToEdit?.date} のシフト（{selectedShiftToEdit?.type}）を完全に削除して空欄に戻しますか？
                  </ThemeText>
                </View>

                <View style={styles.modalButtons}>
                  <TouchableOpacity style={[styles.modalButton, styles.modalCancelButton]} onPress={() => setSelectedShiftToEdit(null)}>
                    <ThemeText>キャンセル</ThemeText>
                  </TouchableOpacity>
                  <TouchableOpacity 
                    style={[styles.modalButton, { backgroundColor: '#ef4444' }]} 
                    onPress={handleQuickDelete}
                    disabled={isProcessingShift}
                  >
                    {isProcessingShift ? <ActivityIndicator color="white" /> : <ThemeText bold color="white">削除する</ThemeText>}
                  </TouchableOpacity>
                </View>
              </View>
            )}

          </View>
        </View>
      </Modal>

      {/* シフト移動 / Undo / 警告トースト（下部タブバーより確実に上・最前面へ表示） */}
      {calendarToast && (() => {
        const toastCard = (
          <View
            style={[
              styles.toastContainer,
              calendarToast.type === 'error'
                ? styles.toastError
                : calendarToast.type === 'warning'
                  ? styles.toastWarning
                  : styles.toastSuccess,
            ]}
          >
            <ThemeText
              variant="caption"
              bold
              style={[
                styles.toastMessage,
                {
                  color:
                    calendarToast.type === 'error'
                      ? '#fca5a5'
                      : calendarToast.type === 'warning'
                        ? '#fde68a'
                        : '#e2e8f0',
                },
              ]}
            >
              {calendarToast.message}
            </ThemeText>
            <View style={styles.toastActions}>
              {calendarToast.undoPayload && (
                <TouchableOpacity
                  style={styles.toastUndoBtn}
                  onPress={() => calendarToast.undoPayload && handleUndoMove(calendarToast.undoPayload)}
                  disabled={isUndoingMove}
                  activeOpacity={0.75}
                >
                  <RotateCcw size={13} color="#22d3ee" />
                  <ThemeText variant="caption" bold color="#22d3ee" style={{ marginLeft: 5, fontSize: 12 }}>
                    元に戻す
                  </ThemeText>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.toastCloseBtn}
                onPress={dismissCalendarToast}
                accessibilityLabel="閉じる"
                activeOpacity={0.75}
              >
                <X size={16} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>
        );

        if (Platform.OS === 'web') {
          return renderWebPortal(
            <div
              style={{
                position: 'fixed',
                bottom: 'calc(92px + env(safe-area-inset-bottom, 0px))',
                left: 12,
                right: 12,
                zIndex: 9999,
                display: 'flex',
                justifyContent: 'center',
                pointerEvents: 'none',
              }}
            >
              <div style={{ pointerEvents: 'auto', width: '100%', maxWidth: 640 }}>
                {toastCard}
              </div>
            </div>
          );
        }

        return (
          <View style={styles.toastWrapper} pointerEvents="box-none">
            {toastCard}
          </View>
        );
      })()}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { 
    flex: 1, 
    backgroundColor: COLORS.background, 
    width: '100%',
    maxWidth: '100%',
    alignItems: 'stretch',
    alignSelf: 'stretch'
  },
  header: { 
    padding: SPACING.md, 
    marginTop: SPACING.md, 
    width: '100%',
    alignItems: 'stretch',
    alignSelf: 'stretch'
  },
  calendarContainer: { 
    marginVertical: SPACING.md, 
    padding: SPACING.md, 
    width: '100%',
    alignItems: 'stretch'
  },
  monthHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: SPACING.lg, width: '100%' },
  weekDays: { flexDirection: 'row', marginBottom: SPACING.sm, width: '100%' },
  weekDayText: { flex: 1, textAlign: 'center', color: COLORS.textSecondary },
  calendarGrid: { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.05)', width: '100%' },
  calendarRow: { flexDirection: 'row', height: 110, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)', width: '100%' },
  dayCell: { flex: 1, width: '100%', padding: 3, alignItems: 'center', justifyContent: 'flex-start' },
  selectedDay: { backgroundColor: 'rgba(56, 189, 248, 0.12)', borderWidth: 2, borderColor: '#38bdf8', borderRadius: BORDER_RADIUS.md },
  todayCell: { backgroundColor: 'rgba(56, 189, 248, 0.05)', borderRadius: BORDER_RADIUS.md, borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.4)' },
  dropTargetCell: {
    backgroundColor: 'rgba(8, 51, 68, 0.45)',
    borderWidth: 2,
    borderColor: '#22d3ee',
    borderRadius: BORDER_RADIUS.md,
  },
  dropTargetBlockedCell: {
    backgroundColor: 'rgba(127, 29, 29, 0.35)',
    borderWidth: 2,
    borderColor: '#ef4444',
    borderRadius: BORDER_RADIUS.md,
  },
  cellHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: '100%', paddingHorizontal: 2, marginBottom: 2 },
  dayCount: { fontSize: 9.5, fontWeight: 'bold' },
  holidayWorkersBox: { width: '100%', marginTop: 2, paddingHorizontal: 1, alignItems: 'center', gap: 2 },
  holidayWorkerName: { fontSize: 9.5, fontWeight: 'bold', width: '100%', textAlign: 'center' },
  badgeItem: { width: '98%', paddingVertical: 2, paddingHorizontal: 3, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  moreWorkersBadge: { width: '100%', alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  moreWorkersText: { fontSize: 8, color: COLORS.textSecondary, fontWeight: '600', textAlign: 'center' },
  requestBadge: { backgroundColor: '#ef4444', borderRadius: 4, paddingHorizontal: 2, paddingVertical: 1, marginTop: 1, alignItems: 'center', justifyContent: 'center', width: '90%' },
  requestText: { color: 'white', fontSize: 7, fontWeight: 'bold', textAlign: 'center' },
  detailScroll: { paddingHorizontal: SPACING.md, width: '100%' },
  detailCard: { padding: SPACING.md, marginBottom: 100, width: '100%' },
  detailHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: SPACING.md, width: '100%' },
  detailRow: { flexDirection: 'row', gap: SPACING.lg, marginTop: 8, width: '100%' },
  detailTitleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  detailItem: { flex: 1 },
  leavesSection: { marginTop: SPACING.md, width: '100%' },
  sectionDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.05)', marginBottom: SPACING.md, width: '100%' },
  leavesTitleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm },
  leafItem: { flexDirection: 'row', alignItems: 'center', marginBottom: 4, paddingLeft: 8, width: '100%' },
  leafItemClickable: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, paddingHorizontal: 10, marginBottom: 4, backgroundColor: 'rgba(255,255,255,0.03)', borderRadius: 8, width: '100%' },
  addStaffBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.1)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: BORDER_RADIUS.sm },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center', padding: 20, width: '100%' },
  modalContent: { backgroundColor: COLORS.card, borderRadius: 24, padding: 24, width: '100%', borderWidth: 1, borderColor: COLORS.border },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, width: '100%' },
  staffSelectOption: { flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)', width: '100%' },
  staffSelectOptionActive: { backgroundColor: COLORS.primary, borderRadius: 8 },
  modalButtons: { flexDirection: 'row', gap: SPACING.md, marginTop: 24, width: '100%' },
  modalButton: { flex: 1, height: 50, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  modalCancelButton: { backgroundColor: 'transparent', borderWidth: 1, borderColor: COLORS.border },
  modalSubmitButton: { backgroundColor: COLORS.primary },
  smallActionBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, borderWidth: 1, backgroundColor: 'rgba(239, 68, 68, 0.05)', zIndex: 10 },
  finishBtn: { backgroundColor: COLORS.primary, height: 54, borderRadius: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', shadowColor: COLORS.primary, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.2, shadowRadius: 8, elevation: 4, zIndex: 20, width: '100%' },
  tabBar: { flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 12, padding: 3, marginBottom: 12, gap: 2 },
  tabItem: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 8, paddingHorizontal: 2, borderRadius: 8 },
  tabItemActive: { backgroundColor: COLORS.primary },
  tabItemDeleteActive: { backgroundColor: 'rgba(239, 68, 68, 0.2)', borderWidth: 1, borderColor: '#ef4444' },
  typeChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border, backgroundColor: 'rgba(255,255,255,0.04)' },
  typeChipActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  moveDateChip: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: COLORS.border, backgroundColor: 'rgba(255,255,255,0.03)', minWidth: 52, alignItems: 'center' },
  moveDateChipActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  toastWrapper: {
    position: 'absolute',
    bottom: 92,
    left: 12,
    right: 12,
    alignItems: 'center',
    zIndex: 9999,
    elevation: 24,
  },
  toastContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    rowGap: 8,
    columnGap: 10,
    width: '100%',
    maxWidth: 640,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    backgroundColor: 'rgba(15, 23, 42, 0.97)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.45,
    shadowRadius: 18,
    elevation: 24,
  },
  toastSuccess: {
    borderColor: 'rgba(34, 211, 238, 0.65)',
  },
  toastError: {
    borderColor: 'rgba(239, 68, 68, 0.7)',
  },
  toastWarning: {
    borderColor: 'rgba(245, 158, 11, 0.7)',
  },
  toastMessage: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 160,
    fontSize: 13,
    lineHeight: 19,
  },
  toastActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
    marginLeft: 'auto',
  },
  toastUndoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(34, 211, 238, 0.65)',
    backgroundColor: 'rgba(34, 211, 238, 0.16)',
    flexShrink: 0,
  },
  toastCloseBtn: {
    minWidth: 32,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    flexShrink: 0,
  },
});
