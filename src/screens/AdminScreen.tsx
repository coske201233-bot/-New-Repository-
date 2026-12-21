import React, { useState } from 'react';
import { StyleSheet, View, ScrollView, TouchableOpacity, TextInput, Alert, Modal, ActivityIndicator, SafeAreaView, Platform } from 'react-native';
import { ThemeText } from '../components/ThemeText';
import { ThemeCard } from '../components/ThemeCard';
import { COLORS, SPACING } from '../theme/theme';
import { 
  ChevronRight, ChevronLeft, Database, FileOutput, 
  QrCode, X, Check, Shield, User, Save, LogOut, Edit3, Printer, FileText, UserPlus, Clock, XCircle, RefreshCw, History,
  BarChart2, TrendingUp, ChevronDown, ChevronUp, Award, Layers, Calendar
} from 'lucide-react-native';
import { getMonthInfo, normalizeName, formatDate, getDayType, normalizeDateStr } from '../utils/dateUtils';
import {
  getStaffHireDate,
  isDateBeforeHire,
  isMonthEntirelyBeforeHire,
  isYearEntirelyBeforeHire,
  isMidMonthHire,
  getPreHireBadgeLabel,
  formatHireDateSlash,
  getStaffRotationStartDate,
  getStaffNextPlacement,
  isStaffBaseRotationTarget,
  isStaffRotationTargetForMonth,
  isMidMonthRotationStart,
  formatRotationStartDateSlash,
} from '../utils/staffUtils';
import { cloudStorage } from '../utils/cloudStorage';
import { supabase } from '../utils/supabase';
import { recordAuditLog } from '../utils/auditLogger';
import { approveShiftRequest } from '../utils/requestApi';
import { AuditLogModal } from '../components/AuditLogModal';
import * as Print from 'expo-print';
import { generateMonthlyShifts } from '../utils/shiftEngine';
import { forceAppUpdate } from '../utils/appReloader';
import { checkIsAdmin } from '../utils/authUtils';
import {
  isStaffRotationTarget,
  getStaffRotationExclusionReason,
  updateRotationOrderApi
} from '../utils/adminStaffApi';
import { 
  calculateRemainingLeaveHours, 
  formatRemainingLeave, 
  getLeaveHoursPerDay, 
  calculateUsedLeaveHours, 
  calculateMandatoryLeaveStatus, 
  calculateAnnualLeaveRate,
  calculateAutoGrantedLeaveDays,
  calculateLeaveSummaryForPeriod,
  formatAutoGrantBreakdown,
  calculateAllStaffMonthlyNonWorkingHours,
  calculateStaffMonthlyNonWorkingHours,
  calculateWeeklyFloorNonWorkingHours,
  getWeekdayWeeksForMonth,
  getStaffFloorAllocation,
  formatNonWorkingHours,
  isAccountingYearStaff,
  isFiscalYearLeaveStaff,
  getLeavePeriodRange,
  WeeklyFloorSummaryResult
} from '../utils/leaveUtils';

const DropdownSelector = ({ label, value, options, onSelect, style }: any) => {
  const [isVisible, setIsVisible] = useState(false);
  const displayValue = typeof value === 'boolean' 
    ? (options.find((o: any) => o.value === value)?.label || 'なし')
    : (Array.isArray(value) ? (options.find((o: any) => JSON.stringify(o.value) === JSON.stringify(value))?.label || value[0]) : value);
  const isSimpleArray = options.length > 0 && typeof options[0] !== 'object';
  return (
    <View style={[{ marginBottom: 16 }, style]}>
      <ThemeText bold style={{ marginBottom: 8, fontSize: 13, color: COLORS.textSecondary }}>{label}</ThemeText>
      <TouchableOpacity style={styles.dropdownBtn} onPress={() => setIsVisible(true)}>
        <ThemeText bold color="white">{typeof value === 'number' ? `${value}人` : (displayValue || '未選択')}</ThemeText>
        <ChevronRight size={18} color={COLORS.textSecondary} />
      </TouchableOpacity>
      <Modal visible={isVisible} transparent animationType="fade">
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setIsVisible(false)}>
          <View style={styles.pickerContainer}>
            <View style={styles.pickerHeader}>
              <ThemeText bold variant="h2">{label}</ThemeText>
              <TouchableOpacity onPress={() => setIsVisible(false)}><X size={24} color={COLORS.textSecondary} /></TouchableOpacity>
            </View>
            <ScrollView>{options.map((opt: any) => {
              const optVal = isSimpleArray ? opt : (typeof opt === 'number' ? opt : opt.value);
              const optLabel = isSimpleArray ? (typeof opt === 'number' ? `${opt}人` : opt) : opt.label;
              const isActive = typeof optVal === 'object' ? JSON.stringify(optVal) === JSON.stringify(value) : (typeof value === 'number' ? optVal === value : optVal === value);
              return (
                <TouchableOpacity key={String(optLabel)} style={[styles.pickerItem, isActive && styles.pickerItemActive]} onPress={() => { onSelect(optVal); setIsVisible(false); }}>
                  <ThemeText bold={isActive} color={isActive ? '#38bdf8' : 'white'} style={{ fontSize: 18 }}>{optLabel}</ThemeText>
                  {isActive && <Check size={20} color="#38bdf8" />}
                </TouchableOpacity>
              );
            })}</ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
};

interface AdminScreenProps {
  profile: any;
  setProfile: (p: any) => void;
  staffList: any[];
  setStaffList: (staff: any[] | ((prev: any[]) => any[])) => void;
  updateLimits: (type: string, val: number, monthStr?: string) => void;
  updatePassword: (pass: string) => void;
  adminPassword?: string;
  isAdminAuthenticated: boolean;
  setIsAdminAuthenticated: (auth: boolean) => void;
  monthlyLimits: any;
  onShareApp: () => void;
  onLogout: () => void;
  currentDate: Date;
  setCurrentDate?: (d: Date) => void;
  onAutoAssign: (year: number, month: number, limits: any) => Promise<void>;
  onUndoAutoAssign: () => Promise<void>;
  canUndoAutoAssign: boolean;
  requests: any[];
  setRequests: (requests: any[] | ((prev: any[]) => any[])) => void;
  updateStaffList: (update: any[] | ((prev: any[]) => any[])) => Promise<any>;
  patchStaff: (id: string, updates: any) => Promise<any>;
  fetchShifts?: (options?: any) => Promise<void>;
  fetchRequests?: (options?: any) => Promise<void>;
  approveRequest?: (id: string, status?: string) => Promise<void>;
  onNavigateToStaff?: () => void;
  onForceCloudSync?: () => Promise<any>;
  shifts?: any[];
  setShifts?: (shifts: any[] | ((prev: any[]) => any[])) => void;
  removeLocalShifts?: (criteria: { id?: string; staffId?: string; staffName?: string; date?: string }[]) => void;
}

export const AdminScreen: React.FC<AdminScreenProps> = ({
  profile, setProfile, staffList = [], setStaffList,
  updateLimits, updatePassword, adminPassword,
  isAdminAuthenticated, setIsAdminAuthenticated,
  monthlyLimits, onShareApp, onLogout, currentDate = new Date(), setCurrentDate,
  onAutoAssign, onUndoAutoAssign, canUndoAutoAssign,
  requests = [], setRequests, updateStaffList, patchStaff,
  fetchShifts, fetchRequests, approveRequest, onNavigateToStaff, onForceCloudSync, shifts = [], setShifts, removeLocalShifts
}) => {

  const [editStaff, setEditStaff] = useState<any>(null);
  const [showStaffEditModal, setShowStaffEditModal] = useState(false);
  const [showAuditLogModal, setShowAuditLogModal] = useState(false);
  const [editName, setEditName] = useState('');
  const [editJobType, setEditJobType] = useState('');
  const [editPlacement, setEditPlacement] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editStatus, setEditStatus] = useState('常勤');
  const [editNoHoliday, setEditNoHoliday] = useState(false);
  const [editPermissions, setEditPermissions] = useState(['スタッフ']);
  
  const [isAssigning, setIsAssigning] = useState(false);
  const [isUpdatingApp, setIsUpdatingApp] = useState(false);

  // 年休取得率集計モーダル・表示用ステート
  const [showLeaveStatsModal, setShowLeaveStatsModal] = useState(false);
  const [leaveStatsSort, setLeaveStatsSort] = useState<'rate_asc' | 'rate_desc' | 'name'>('rate_asc');

  // 🕒 月別「勤務を要しない時間」集計用ステート
  const [selectedExemptYear, setSelectedExemptYear] = useState<number>((currentDate || new Date()).getFullYear());
  const [selectedExemptMonth, setSelectedExemptMonth] = useState<number>((currentDate || new Date()).getMonth() + 1);
  const [showNonWorkingHoursModal, setShowNonWorkingHoursModal] = useState(false);
  const [nonWorkingHoursSort, setNonWorkingHoursSort] = useState<'hours_desc' | 'hours_asc' | 'name'>('hours_desc');
  const [expandedStaffId, setExpandedStaffId] = useState<string | null>(null);
  const [showOnlyWithHours, setShowOnlyWithHours] = useState(false);

  // 🏢 週別（平日5日間）フロア別「勤務を要しない時間」集計用ステート
  const [selectedWeeklyYear, setSelectedWeeklyYear] = useState<number>((currentDate || new Date()).getFullYear());
  const [selectedWeeklyMonth, setSelectedWeeklyMonth] = useState<number>((currentDate || new Date()).getMonth() + 1);
  const [selectedWeekIndex, setSelectedWeekIndex] = useState<number>(1);
  const [expandedWeeklyStaffId, setExpandedWeeklyStaffId] = useState<string | null>(null);

  // 🔄 休日出勤ローテーション順番管理用ステート（すべてトップレベルに配置）
  const [isSavingRotation, setIsSavingRotation] = useState<boolean>(false);
  const [rotationSaveMsg, setRotationSaveMsg] = useState<string>('');
  const [numberPickerTargetStaff, setNumberPickerTargetStaff] = useState<any>(null);
  const [showExcludedRotationStaff, setShowExcludedRotationStaff] = useState<boolean>(true);

  // 📅 必要人数設定＆シフト自動割り当て用の対象月ステート（トップレベル配置）
  const [targetAssignDate, setTargetAssignDate] = useState<Date>(() => currentDate || new Date());
  const propYear = (currentDate || new Date()).getFullYear();
  const propMonth = (currentDate || new Date()).getMonth();
  React.useEffect(() => {
    setTargetAssignDate(prev => {
      if (prev && prev.getFullYear() === propYear && prev.getMonth() === propMonth) {
        return prev;
      }
      return new Date(propYear, propMonth, 1);
    });
  }, [propYear, propMonth]);

  // 🔄 ローテーション対象スタッフ一覧（rotation_order 昇順・1始まりの連番）
  const rotationTargetList = React.useMemo(() => {
    if (!Array.isArray(staffList)) return [];
    return [...staffList]
      .filter(s => s && isStaffRotationTarget(s))
      .sort((a, b) => {
        const roA = a.rotation_order !== null && a.rotation_order !== undefined && a.rotation_order !== '' ? Number(a.rotation_order) : 999999;
        const roB = b.rotation_order !== null && b.rotation_order !== undefined && b.rotation_order !== '' ? Number(b.rotation_order) : 999999;
        if (roA !== roB) return roA - roB;
        const tA = a.createdAt || a.created_at ? new Date(a.createdAt || a.created_at).getTime() : 0;
        const tB = b.createdAt || b.created_at ? new Date(b.createdAt || b.created_at).getTime() : 0;
        if (tA !== tB) return tA - tB;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
  }, [staffList]);

  // 🔄 ローテーション対象外（自動割当除外）スタッフ一覧
  const rotationExcludedList = React.useMemo(() => {
    if (!Array.isArray(staffList)) return [];
    return [...staffList]
      .filter(s => s && !isStaffRotationTarget(s))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  }, [staffList]);

  // 全シフト＋リクエストデータ
  const allCalendarData = React.useMemo(() => {
    return [...(Array.isArray(requests) ? requests : []), ...(Array.isArray(shifts) ? shifts : [])];
  }, [requests, shifts]);

  // スタッフごとの年休取得率集計一覧（正職員: 1月1日〜12月31日 / 会計年度職員: 4月1日〜翌3月31日）
  const leaveCalendarYear = propYear;
  const leaveFiscalStartYear = propMonth + 1 >= 4 ? propYear : propYear - 1;
  const staffLeaveStatsList = React.useMemo(() => {
    if (!Array.isArray(staffList)) return [];
    const leaveRefDate = new Date(leaveCalendarYear, leaveFiscalStartYear === leaveCalendarYear ? 3 : 0, 1);

    return staffList
      .filter(s => {
        if (!s || s.status === '無効') return false;
        const isFiscal = isFiscalYearLeaveStaff(s);
        const periodRange = getLeavePeriodRange(isFiscal, leaveRefDate);
        if (isDateBeforeHire(s, periodRange.endDateStr)) return false;
        return true;
      })
      .map(s => {
        const staffPos = s?.position || s?.role || '';
        const isFiscal = isFiscalYearLeaveStaff(s, staffPos);
        const periodRange = getLeavePeriodRange(isFiscal, leaveRefDate);
        // 単一の真実のソース（calculateLeaveSummaryForPeriod）で付与・残年休・翌期繰越を一括算出
        const summary = calculateLeaveSummaryForPeriod(s, allCalendarData, leaveRefDate);
        const autoGrant = summary.autoGrant;
        const grantDays = autoGrant.totalDays;
        const grantBreakdownText = summary.grantBreakdownText;
        const hoursPerDay = autoGrant.hoursPerDay;
        
        // 正職員: 1月1日〜12月31日（暦年）、会計年度職員: 4月1日〜翌3月31日（年度）の残年休計算
        const remLeaveHours = summary.remainingHours;
        const remLeaveDays = Math.round((remLeaveHours / hoursPerDay) * 10) / 10;
        const formattedRemStr = summary.remainingText;

        // 取得日数（Used Days = 付与日数 - 残年休）
        const rawUsedDays = Math.max(0, grantDays - (remLeaveHours / hoursPerDay));
        const usedDays = Math.round(rawUsedDays * 10) / 10;

        // 年休取得率 (%)
        let ratePercent = 0;
        let rateStr = '-';
        if (grantDays > 0) {
          ratePercent = Math.round((rawUsedDays / grantDays) * 1000) / 10;
          rateStr = `${ratePercent.toFixed(1)}%`;
        } else {
          ratePercent = 0;
          rateStr = '0.0%';
        }

        // 5日必修化ステータス（正職員: 暦年 / 会計年度職員: 年度）
        const mStatus = calculateMandatoryLeaveStatus(s, allCalendarData, leaveRefDate);

        // 消化状況に応じたカラーリング (70%以上=#34d399, 40%以上=#38bdf8, 20%以上=#f59e0b, 20%未満=#f87171)
        let statusColor = '#f87171'; // 遅れ/低進捗（ローズ）
        if (ratePercent >= 70 || mStatus.isCompleted) {
          statusColor = '#34d399'; // 順調・高消化（グリーン）
        } else if (ratePercent >= 40) {
          statusColor = '#38bdf8'; // スカイブルー
        } else if (ratePercent >= 20) {
          statusColor = '#f59e0b'; // アンバー
        }

        const formattedUsedDays = usedDays % 1 === 0 ? usedDays.toFixed(0) : usedDays.toFixed(1);
        const formattedGrantDays = grantDays % 1 === 0 ? grantDays.toFixed(0) : grantDays.toFixed(1);
        const formattedRemDays = remLeaveDays % 1 === 0 ? remLeaveDays.toFixed(0) : remLeaveDays.toFixed(1);

        const periodYearTag = `${autoGrant.periodStartYear}${isFiscal ? '年度' : '年'}`;
        const displayText = `[${periodYearTag}] 取得 ${formattedUsedDays}日 / 付与 ${formattedGrantDays}日（${grantBreakdownText}）｜残 ${formattedRemDays}日 (${formattedRemStr})`;

        return {
          staff: s,
          isFiscalYear: isFiscal,
          periodLabel: periodRange.label,
          autoGrant,
          grantBreakdownText,
          grantDays,
          usedDays,
          remLeaveHours,
          remLeaveDays,
          formattedRemStr,
          ratePercent,
          rateStr,
          statusColor,
          mStatus,
          displayText,
        };
      });
  }, [staffList, allCalendarData, leaveCalendarYear, leaveFiscalStartYear]);

  // 🕒 時間フォーマット安全ガード（キャッシュ遅延・未定義対策）
  const safeFormatHours = (hours: number): string => {
    if (typeof formatNonWorkingHours === 'function') {
      try {
        return formatNonWorkingHours(hours);
      } catch (e) {
        console.warn('formatNonWorkingHours error:', e);
      }
    }
    if (isNaN(hours) || hours <= 0) return '0.0h';
    const rounded = Math.round(hours * 100) / 100;
    return rounded % 1 === 0 ? `${rounded.toFixed(1)}h` : `${rounded}h`;
  };

  // 🕒 スタッフごとの月別「勤務を要しない時間」集計一覧（管理者閲覧専用・安全ガード付き）
  const staffNonWorkingHoursList = React.useMemo(() => {
    try {
      if (typeof calculateAllStaffMonthlyNonWorkingHours === 'function') {
        return calculateAllStaffMonthlyNonWorkingHours(
          staffList,
          allCalendarData,
          selectedExemptYear,
          selectedExemptMonth
        );
      }
      if (typeof calculateStaffMonthlyNonWorkingHours === 'function' && Array.isArray(staffList)) {
        return staffList
          .filter(s => s && s.status !== '無効' && !isMonthEntirelyBeforeHire(s, selectedExemptYear, selectedExemptMonth))
          .map(s => calculateStaffMonthlyNonWorkingHours(s, allCalendarData, selectedExemptYear, selectedExemptMonth));
      }
    } catch (err) {
      console.error('[AdminScreen] calculateAllStaffMonthlyNonWorkingHours fallback triggered:', err);
    }
    return [];
  }, [staffList, allCalendarData, selectedExemptYear, selectedExemptMonth]);

  // 🕒 月別「勤務を要しない時間」サマリー集計
  const nonWorkingHoursSummary = React.useMemo(() => {
    const list = Array.isArray(staffNonWorkingHoursList) ? staffNonWorkingHoursList : [];
    const totalHours = list.reduce((sum, item) => sum + (Number(item?.totalHours) || 0), 0);
    const roundedTotal = Math.round(totalHours * 100) / 100;
    const staffWithHoursCount = list.filter(item => (Number(item?.totalHours) || 0) > 0).length;
    const avgHours = list.length > 0 
      ? Math.round((totalHours / list.length) * 10) / 10 
      : 0;

    return {
      totalHours: roundedTotal,
      totalHoursStr: safeFormatHours(roundedTotal),
      staffCount: list.length,
      staffWithHoursCount,
      avgHoursStr: `${avgHours.toFixed(1)}h`,
    };
  }, [staffNonWorkingHoursList]);

  // ソート・フィルター適用後のリスト
  const displayedNonWorkingHoursList = React.useMemo(() => {
    let list = [...staffNonWorkingHoursList];
    if (showOnlyWithHours) {
      list = list.filter(item => item.totalHours > 0);
    }
    return list.sort((a, b) => {
      if (nonWorkingHoursSort === 'hours_desc') return b.totalHours - a.totalHours;
      if (nonWorkingHoursSort === 'hours_asc') return a.totalHours - b.totalHours;
      return (a.staff.name || '').localeCompare(b.staff.name || '');
    });
  }, [staffNonWorkingHoursList, showOnlyWithHours, nonWorkingHoursSort]);

  // 🏢 週別（平日5日間）フロア別「勤務を要しない時間」集計リスト
  const weeklyFloorSummaryList = React.useMemo<WeeklyFloorSummaryResult[]>(() => {
    try {
      if (typeof calculateWeeklyFloorNonWorkingHours === 'function') {
        return calculateWeeklyFloorNonWorkingHours(
          staffList,
          allCalendarData,
          selectedWeeklyYear,
          selectedWeeklyMonth
        );
      }
    } catch (err) {
      console.error('[AdminScreen] calculateWeeklyFloorNonWorkingHours error:', err);
    }
    return [];
  }, [staffList, allCalendarData, selectedWeeklyYear, selectedWeeklyMonth]);

  // 🏢 月間フロア合計
  const monthlyFloorTotals = React.useMemo(() => {
    const list = Array.isArray(weeklyFloorSummaryList) ? weeklyFloorSummaryList : [];
    const f2Total = list.reduce((sum, w) => sum + (Number(w.floor2Total) || 0), 0);
    const f4Total = list.reduce((sum, w) => sum + (Number(w.floor4Total) || 0), 0);
    const roundedF2 = Math.round(f2Total * 100) / 100;
    const roundedF4 = Math.round(f4Total * 100) / 100;
    const overallTotal = Math.round((roundedF2 + roundedF4) * 100) / 100;

    return {
      floor2Total: roundedF2,
      floor4Total: roundedF4,
      overallTotal,
      floor2TotalStr: safeFormatHours(roundedF2),
      floor4TotalStr: safeFormatHours(roundedF4),
      overallTotalStr: safeFormatHours(overallTotal),
    };
  }, [weeklyFloorSummaryList]);

  // 🏢 現在フォーカスされている週
  const currentWeek = React.useMemo(() => {
    if (!Array.isArray(weeklyFloorSummaryList) || weeklyFloorSummaryList.length === 0) return null;
    const found = weeklyFloorSummaryList.find(w => w.weekIndex === selectedWeekIndex);
    return found || weeklyFloorSummaryList[0];
  }, [weeklyFloorSummaryList, selectedWeekIndex]);

  // 週別集計用: 月送りハンドラー
  const handlePrevWeeklyMonth = () => {
    if (selectedWeeklyMonth === 1) {
      setSelectedWeeklyYear(prev => prev - 1);
      setSelectedWeeklyMonth(12);
    } else {
      setSelectedWeeklyMonth(prev => prev - 1);
    }
    setSelectedWeekIndex(1);
  };

  const handleNextWeeklyMonth = () => {
    if (selectedWeeklyMonth === 12) {
      setSelectedWeeklyYear(prev => prev + 1);
      setSelectedWeeklyMonth(1);
    } else {
      setSelectedWeeklyMonth(prev => prev + 1);
    }
    setSelectedWeekIndex(1);
  };

  // 週別集計用: 週送りハンドラー（週数の算出は軽量な getWeekdayWeeksForMonth を使用）
  const handlePrevWeek = () => {
    if (selectedWeekIndex > 1) {
      setSelectedWeekIndex(prev => prev - 1);
    } else {
      // 前月の最終週へ
      if (selectedWeeklyMonth === 1) {
        const prevY = selectedWeeklyYear - 1;
        const prevM = 12;
        setSelectedWeeklyYear(prevY);
        setSelectedWeeklyMonth(prevM);
        const prevWeeksCount = getWeekdayWeeksForMonth(prevY, prevM).length;
        setSelectedWeekIndex(prevWeeksCount || 1);
      } else {
        const prevM = selectedWeeklyMonth - 1;
        setSelectedWeeklyMonth(prevM);
        const prevWeeksCount = getWeekdayWeeksForMonth(selectedWeeklyYear, prevM).length;
        setSelectedWeekIndex(prevWeeksCount || 1);
      }
    }
  };

  const handleNextWeek = () => {
    const totalWeeks = weeklyFloorSummaryList.length;
    if (selectedWeekIndex < totalWeeks) {
      setSelectedWeekIndex(prev => prev + 1);
    } else {
      // 翌月の第1週へ
      if (selectedWeeklyMonth === 12) {
        setSelectedWeeklyYear(prev => prev + 1);
        setSelectedWeeklyMonth(1);
      } else {
        setSelectedWeeklyMonth(prev => prev + 1);
      }
      setSelectedWeekIndex(1);
    }
  };

  // 🏢 週別フロア別集計表のA4印刷ハンドラー
  const handlePrintWeeklyFloorReport = async () => {
    try {
      const html = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <title>週別フロア別 勤務を要しない時間 集計表（${selectedWeeklyYear}年${selectedWeeklyMonth}月）</title>
          <style>
            body { font-family: sans-serif; padding: 24px; color: #1e293b; }
            h1 { font-size: 18px; margin-bottom: 6px; text-align: center; color: #0f172a; }
            .subtitle { font-size: 12px; color: #64748b; text-align: center; margin-bottom: 20px; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 24px; font-size: 12px; }
            th, td { border: 1px solid #cbd5e1; padding: 9px 12px; text-align: center; }
            th { background-color: #f8fafc; font-weight: bold; color: #334155; }
            .f2-col { color: #0284c7; font-weight: bold; }
            .f4-col { color: #d97706; font-weight: bold; }
            .tot-col { color: #059669; font-weight: bold; font-size: 13px; }
            .total-row { background-color: #f1f5f9; font-weight: bold; }
            .rules-box { font-size: 11px; color: #475569; margin-top: 15px; border-top: 1px dashed #cbd5e1; padding-top: 12px; line-height: 1.6; }
            .rules-box b { color: #1e293b; }
          </style>
        </head>
        <body>
          <h1>【週別・フロア別】勤務を要しない時間 集計表</h1>
          <div class="subtitle">対象年月: ${selectedWeeklyYear}年 ${selectedWeeklyMonth}月（平日5日間ベース・月またぎ対応）</div>
          <table>
            <thead>
              <tr>
                <th>対象週</th>
                <th>2F 合計時間</th>
                <th>4F 合計時間</th>
                <th>週全体合計時間</th>
              </tr>
            </thead>
            <tbody>
              ${weeklyFloorSummaryList.map(w => `
                <tr>
                  <td style="text-align: left; padding-left: 14px;"><b>第${w.weekIndex}週</b> (${w.label})</td>
                  <td class="f2-col">${w.floor2TotalStr}</td>
                  <td class="f4-col">${w.floor4TotalStr}</td>
                  <td class="tot-col">${w.weekTotalStr}</td>
                </tr>
              `).join('')}
              <tr class="total-row">
                <td style="text-align: left; padding-left: 14px;"><b>月間合計</b></td>
                <td class="f2-col">${monthlyFloorTotals.floor2TotalStr}</td>
                <td class="f4-col">${monthlyFloorTotals.floor4TotalStr}</td>
                <td class="tot-col">${monthlyFloorTotals.overallTotalStr}</td>
              </tr>
            </tbody>
          </table>

          <div class="rules-box">
            <b>【集計および按分ルール】</b><br/>
            ・対象期間: 月曜日〜金曜日の平日5日間に発生した勤務を要しない時間（年休、特休、時間休、夏季休暇、振替7.75、振替7.5、振替4、振替3.75、振替3.5、振替＋時間休、特休＋時間休、平日の出張）。<br/>
            ・除外基準: 役職・職種・所属等に「事務」が含まれるスタッフのみ除外（管理職は2F/4F/フォロー該当の場合は集計対象）。<br/>
            ・フロア按分比率:<br/>
            　- SC（包括）: 全て「2F」へ加算（2F: 1.0）<br/>
            　- SA: 「2F」に 0.5、「4F」に 0.5 で半分ずつ按分<br/>
            　- フォロー: 「2F」に 0.5、「4F」に 0.5 で半分ずつ按分<br/>
            　- 2F所属スタッフ: 全て「2F」へ加算（2F: 1.0）<br/>
            　- 4F所属スタッフ: 全て「4F」へ加算（4F: 1.0）<br/>
            ・週の定義: 月またぎの週も月曜〜金曜の5日間の合算として1つの週枠で表示。
          </div>
        </body>
        </html>
      `;
      if (Platform.OS === 'web') {
        const printWindow = window.open('', '_blank');
        if (printWindow) {
          printWindow.document.write(html);
          printWindow.document.close();
          printWindow.focus();
          setTimeout(() => {
            printWindow.print();
          }, 300);
        }
      } else {
        await Print.printAsync({ html });
      }
    } catch (e) {
      console.error('週別フロア別集計表の印刷に失敗しました:', e);
      Alert.alert('エラー', '印刷処理の開始に失敗しました。');
    }
  };

  // 前月・翌月移動
  const handlePrevExemptMonth = () => {
    if (selectedExemptMonth === 1) {
      setSelectedExemptYear(prev => prev - 1);
      setSelectedExemptMonth(12);
    } else {
      setSelectedExemptMonth(prev => prev - 1);
    }
  };

  const handleNextExemptMonth = () => {
    if (selectedExemptMonth === 12) {
      setSelectedExemptYear(prev => prev + 1);
      setSelectedExemptMonth(1);
    } else {
      setSelectedExemptMonth(prev => prev + 1);
    }
  };

  // 🕒 月別「勤務を要しない時間」集計表のA4印刷ハンドラー
  const handlePrintNonWorkingHoursReport = () => {
    if (Platform.OS !== 'web') return;

    try {
      let rowsHtml = '';
      displayedNonWorkingHoursList.forEach((item, index) => {
        const s = item.staff;
        const b = item.breakdown;
        const empType = item.isFiscalYear ? '<span style="color:#d97706; font-weight:bold;">会計年度</span>' : '常勤';
        
        rowsHtml += `
          <tr>
            <td>${index + 1}</td>
            <td style="text-align: left; padding-left: 6px; font-weight: bold;">${s.name}</td>
            <td>${s.jobType || s.profession || '-'}</td>
            <td>${s.placement || s.department || '-'}</td>
            <td>${empType}</td>
            <td style="font-weight: bold; color: #0284c7; font-size: 11px; background-color: #f0f9ff;">${item.totalHoursStr}</td>
            <td>${b.annualLeaveHours > 0 ? safeFormatHours(b.annualLeaveHours) : '-'}</td>
            <td>${b.specialLeaveHours > 0 ? safeFormatHours(b.specialLeaveHours) : '-'}</td>
            <td>${b.hourlyLeaveHours > 0 ? safeFormatHours(b.hourlyLeaveHours) : '-'}</td>
            <td>${b.summerLeaveHours > 0 ? safeFormatHours(b.summerLeaveHours) : '-'}</td>
            <td>${b.furikae775Hours > 0 ? safeFormatHours(b.furikae775Hours) : '-'}</td>
            <td>${b.furikae75Hours > 0 ? safeFormatHours(b.furikae75Hours) : '-'}</td>
            <td>${b.furikae4Hours > 0 ? safeFormatHours(b.furikae4Hours) : '-'}</td>
            <td>${b.furikae375Hours > 0 ? safeFormatHours(b.furikae375Hours) : '-'}</td>
            <td>${b.furikae35Hours > 0 ? safeFormatHours(b.furikae35Hours) : '-'}</td>
            <td>${b.furikaeHourlyHours > 0 ? safeFormatHours(b.furikaeHourlyHours) : '-'}</td>
            <td>${b.specialHourlyHours > 0 ? safeFormatHours(b.specialHourlyHours) : '-'}</td>
            <td>${b.weekdayTripHours > 0 ? safeFormatHours(b.weekdayTripHours) : '-'}</td>
          </tr>
        `;
      });

      const html = `
        <html>
          <head>
            <title>勤務を要しない時間 集計表（${selectedExemptYear}年${selectedExemptMonth}月）</title>
            <style>
              @page { size: A4 landscape; margin: 8mm; }
              body { font-family: sans-serif; padding: 6px; color: #1e293b; }
              .header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 8px; border-bottom: 2px solid #0284c7; padding-bottom: 4px; }
              .summary-box { display: flex; gap: 20px; margin-bottom: 8px; font-size: 11px; background: #f8fafc; padding: 6px 12px; border: 1px solid #e2e8f0; border-radius: 4px; }
              table { width: 100%; border-collapse: collapse; table-layout: fixed; border: 1px solid #cbd5e1; }
              th, td { border: 1px solid #cbd5e1; padding: 4px 2px; text-align: center; font-size: 9.5px; }
              th { background-color: #f1f5f9; font-weight: bold; }
              tr:nth-child(even) { background-color: #f8fafc; }
              .notes { margin-top: 8px; font-size: 9px; color: #64748b; line-height: 1.4; }
            </style>
          </head>
          <body>
            <div class="header">
              <div>
                <h1 style="margin:0; font-size:16px;">勤務を要しない時間 月別集計表</h1>
                <div style="font-size: 11px; color: #64748b; margin-top: 2px;">対象年月: ${selectedExemptYear}年${selectedExemptMonth}月（管理者専用）</div>
              </div>
              <div style="font-size: 10px;">印刷日: ${new Date().toLocaleDateString('ja-JP')}</div>
            </div>
            <div class="summary-box">
              <span>対象職員数: <b>${nonWorkingHoursSummary.staffCount}名</b> (取得者: <b>${nonWorkingHoursSummary.staffWithHoursCount}名</b>)</span>
              <span>全体合計時間: <b style="color:#0284c7; font-size:12px;">${nonWorkingHoursSummary.totalHoursStr}</b></span>
              <span>1人あたり平均: <b>${nonWorkingHoursSummary.avgHoursStr}</b></span>
            </div>
            <table>
              <thead>
                <tr>
                  <th style="width: 25px;">No</th>
                  <th style="width: 75px;">氏名</th>
                  <th style="width: 45px;">職種</th>
                  <th style="width: 55px;">所属</th>
                  <th style="width: 50px;">形態</th>
                  <th style="width: 65px; background-color: #e0f2fe; color: #0369a1;">合計時間</th>
                  <th style="width: 45px;">年休</th>
                  <th style="width: 45px;">特休</th>
                  <th style="width: 45px;">時間休</th>
                  <th style="width: 45px;">夏季</th>
                  <th style="width: 40px;">振7.75</th>
                  <th style="width: 40px;">振7.5</th>
                  <th style="width: 38px;">振4</th>
                  <th style="width: 40px;">振3.75</th>
                  <th style="width: 40px;">振3.5</th>
                  <th style="width: 46px;">振+時</th>
                  <th style="width: 46px;">特+時</th>
                  <th style="width: 48px;">平日出張</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
            <div class="notes">
              ※【集計基準】年休(常勤:7.75h/会計年度:7.5h) / 特休(登録時間、終日7.75h/7.5h) / 時間休(登録時間) / 夏季休暇(常勤:7.75h/会計年度:0h) / 振替7.75(7.75h) / 振替7.5(7.5h) / 振替4(4.0h) / 振替3.75(3.75h) / 振替3.5(3.5h) / 振替＋時間休(4.0h＋時間休) / 特休＋時間休(特休＋時間休) / 平日の出張(平日のみ登録時間、終日7.75h/7.5h、土日祝は除外) ※公休、休日出勤、通常の出勤は対象外
            </div>
            <script>window.onload=function(){window.print();};<\/script>
          </body>
        </html>
      `;

      const printWindow = window.open('', '_blank');
      if (printWindow) {
        printWindow.document.write(html);
        printWindow.document.close();
      } else {
        Alert.alert('ポップアップ制限', 'ブラウザのポップアップ設定を許可してください。');
      }
    } catch (err) {
      console.error('Print logic error:', err);
      Alert.alert('エラー', '集計表の印刷中に問題が発生しました。');
    }
  };

  // 年休取得状況集計表のA4印刷ハンドラー
  const handlePrintLeaveStatsReport = () => {
    if (Platform.OS !== 'web') return;

    try {
      const year = leaveCalendarYear;
      const fiscalYear = leaveFiscalStartYear;
      let rowsHtml = '';
      
      const sortedList = [...staffLeaveStatsList].sort((a, b) => {
        if (leaveStatsSort === 'rate_asc') return a.ratePercent - b.ratePercent;
        if (leaveStatsSort === 'rate_desc') return b.ratePercent - a.ratePercent;
        return (a.staff.name || '').localeCompare(b.staff.name || '');
      });

      sortedList.forEach((item, index) => {
        const s = item.staff;
        const statusText = item.mStatus.isCompleted 
          ? '<span style="color:#16a34a; font-weight:bold;">5日達成済</span>' 
          : `<span style="color:#dc2626; font-weight:bold;">${item.mStatus.displayText}</span>`;

        const formattedUsed = item.usedDays % 1 === 0 ? item.usedDays.toFixed(0) : item.usedDays.toFixed(1);
        const formattedGrant = item.grantDays % 1 === 0 ? item.grantDays.toFixed(0) : item.grantDays.toFixed(1);
        const formattedRem = item.remLeaveDays % 1 === 0 ? item.remLeaveDays.toFixed(0) : item.remLeaveDays.toFixed(1);
        const empTag = item.isFiscalYear ? '<br/><span style="font-size:9px; color:#d97706;">(会計年度: 4/1〜翌3/31)</span>' : '';

        rowsHtml += `
          <tr>
            <td>${index + 1}</td>
            <td style="text-align: left; padding-left: 8px; font-weight: bold;">${s.name}${empTag}</td>
            <td>${s.jobType || s.profession || '-'}</td>
            <td>${s.placement || s.department || '-'}</td>
            <td style="font-weight: bold;">${formattedGrant}日<br/><span style="font-size:9px; color:#64748b; font-weight:normal;">(${item.grantBreakdownText})</span></td>
            <td style="font-weight: bold; color: #0284c7;">${formattedUsed}日</td>
            <td>${formattedRem}日 (${item.formattedRemStr})</td>
            <td style="font-weight: bold; color: ${item.ratePercent >= 70 ? '#16a34a' : (item.ratePercent >= 40 ? '#0284c7' : '#ea580c')};">${item.rateStr}</td>
            <td>${statusText}</td>
          </tr>
        `;
      });

      const html = `
        <html>
          <head>
            <title>年休取得率・消化状況集計表（${year}年 / ${fiscalYear}年度）</title>
            <style>
              @page { size: A4 portrait; margin: 10mm; }
              body { font-family: sans-serif; padding: 10px; color: #1e293b; }
              .header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 12px; border-bottom: 2px solid #0284c7; padding-bottom: 6px; }
              table { width: 100%; border-collapse: collapse; table-layout: fixed; border: 1px solid #cbd5e1; }
              th, td { border: 1px solid #cbd5e1; padding: 6px 4px; text-align: center; font-size: 11px; }
              th { background-color: #f1f5f9; font-weight: bold; }
              tr:nth-child(even) { background-color: #f8fafc; }
              .summary { margin-top: 12px; font-size: 11px; color: #64748b; }
            </style>
          </head>
          <body>
            <div class="header">
              <div>
                <h1 style="margin:0; font-size:18px;">職員 年休取得率・消化状況集計表</h1>
                <div style="font-size: 12px; color: #64748b; margin-top: 2px;">集計期間: 正職員 ${year}年1月1日〜12月31日 ／ 会計年度職員 ${fiscalYear}年4月1日〜${fiscalYear + 1}年3月31日（管理者閲覧専用）</div>
              </div>
              <div style="font-size: 11px;">印刷日: ${new Date().toLocaleDateString('ja-JP')}</div>
            </div>
            <table>
              <thead>
                <tr>
                  <th style="width: 30px;">No</th>
                  <th style="width: 100px;">氏名</th>
                  <th style="width: 60px;">職種</th>
                  <th style="width: 70px;">所属</th>
                  <th style="width: 60px;">付与日数</th>
                  <th style="width: 60px;">取得日数</th>
                  <th style="width: 100px;">残年休</th>
                  <th style="width: 75px;">年休取得率</th>
                  <th style="width: 85px;">5日必修状況</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
            <div class="summary">
              ※取得日数 = 付与日数 - 残年休（日数換算） / 年休取得率(%) = (取得日数 / 付与日数) × 100<br/>
              ※自動付与ルール: 年間付与20日（正職員: 毎年1/1、会計年度: 毎年4/1）＋前年度残日数繰越（端数切捨・マイナス時は0日）／上限40日
            </div>
            <script>window.onload=function(){window.print();};<\/script>
          </body>
        </html>
      `;

      const printWindow = window.open('', '_blank');
      if (printWindow) {
        printWindow.document.write(html);
        printWindow.document.close();
      } else {
        Alert.alert('ポップアップ制限', 'ブラウザのポップアップ設定を許可してください。');
      }
    } catch (err) {
      console.error('Print logic error:', err);
      Alert.alert('エラー', '年休集計表の生成中に問題が発生しました。');
    }
  };
 
  const isEffectiveAdmin = checkIsAdmin(undefined, profile) || isAdminAuthenticated;

  // [CRITICAL VERSION 49.0] 自動管理者認証バイパス
  React.useEffect(() => {
    const isPowerUser = checkIsAdmin(undefined, profile);
    if (isPowerUser && !isAdminAuthenticated) {
      console.log('--- [AUTO_ADMIN] Role-based bypass activated for:', profile?.name);
      setIsAdminAuthenticated(true);
    }
  }, [profile, isAdminAuthenticated]);

  // Safeguard: Ensure targetAssignDate / currentDate exists
  const safeDate = targetAssignDate || currentDate || new Date();
  const currentYear = safeDate.getFullYear();
  const currentMonth = safeDate.getMonth();
  const currentMonthStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
  const limits = (monthlyLimits && monthlyLimits[currentMonthStr]) || { weekday: 12, sat: 1, sun: 0, pub: 1 };

  // 📅 統合カードの対象月切り替えハンドラー（前月・次月）
  const handlePrevTargetMonth = () => {
    const nextDate = new Date(currentYear, currentMonth - 1, 1);
    setTargetAssignDate(nextDate);
    if (setCurrentDate) setCurrentDate(nextDate);
  };

  const handleNextTargetMonth = () => {
    const nextDate = new Date(currentYear, currentMonth + 1, 1);
    setTargetAssignDate(nextDate);
    if (setCurrentDate) setCurrentDate(nextDate);
  };

  // --- Approvals Filtering with safeguards and logical fixes ---
  const pendingRequests = Array.isArray(requests) ? requests.filter(r => {
    if (!r || r.status === 'deleted' || r.status === '削除' || r.status === 'rejected' || r.status === '却下') return false;
    const isApproved = r.status === 'approved' || r.status === '承認' || r.is_manual === true || r.isManual === true;
    return !isApproved && (r.status === 'pending' || r.status === '申請中' || !r.status);
  }) : [];

  // --- Constant Options (Custom Hospital Structure) ---
  const PROFESSION_OPTS = ['PT', 'OT', 'ST', '助手'];
  const PLACEMENT_OPTS = ['２F', '包括', '4F', '外来', 'フォロー', '兼務', '管理', '事務', '排尿管理', '訪問リハ'];
  const POSITION_OPTS = ['科長', '科長補佐', '係長', '主査', '主任', '主事', '会計年度'];
  const STATUS_OPTS = ['常勤', '時短勤務', '長期休暇', 'その他'];
  const HOLIDAY_SETTING_OPTS = [{ label: '設定なし', value: false }, { label: '土日祝休み', value: true }];
  const ROLE_OPTS = [{ label: '一般スタッフ', value: ['スタッフ'] }, { label: 'シフト管理者', value: ['管理者', 'スタッフ'] }];

  // --- Handlers ---

  // 🔄 ローテーション順の連番再採番・DB保存処理
  const persistRotationOrder = async (newOrderedTargets: any[], actionLabel?: string) => {
    const orderedIds = newOrderedTargets.map(s => String(s.id));
    const orderMap = new Map<string, number>();
    orderedIds.forEach((id, idx) => orderMap.set(id, idx + 1));

    // 1. ローカルステートを即時更新（1始まりの歯抜けなし連番 + 対象外は null）
    setStaffList((prev: any[]) => {
      if (!Array.isArray(prev)) return [];
      const updated = prev.map(s => {
        if (!s) return s;
        const newOrder = orderMap.has(String(s.id)) ? orderMap.get(String(s.id))! : null;
        return {
          ...s,
          rotation_order: newOrder,
          rotationOrder: newOrder,
        };
      });
      return updated.sort((a, b) => {
        const roA = a.rotation_order !== null && a.rotation_order !== undefined ? Number(a.rotation_order) : 999999;
        const roB = b.rotation_order !== null && b.rotation_order !== undefined ? Number(b.rotation_order) : 999999;
        if (roA !== roB) return roA - roB;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
    });

    setIsSavingRotation(true);
    setRotationSaveMsg('🔄 ローテーション順を保存中...');

    try {
      await updateRotationOrderApi(orderedIds);

      // app_config / localStorage にもバックアップ保存
      await cloudStorage.upsertConfig('rotation_order_ids', orderedIds).catch(() => {});

      if (actionLabel) {
        await recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          actionType: 'STAFF_UPDATE',
          details: actionLabel,
          afterData: newOrderedTargets.map((s, idx) => ({ id: s.id, name: s.name, rotation_order: idx + 1 })),
        });
      }

      if (onForceCloudSync) {
        await onForceCloudSync().catch(() => {});
      }

      setRotationSaveMsg(`✅ ローテーション順（1〜${orderedIds.length}番）を保存しました`);
      setTimeout(() => {
        setRotationSaveMsg(prev => (prev.startsWith('✅') ? '' : prev));
      }, 3000);
    } catch (err: any) {
      console.error('[AdminScreen] ローテーション順保存エラー:', err);
      setRotationSaveMsg(`❌ 保存エラー: ${err?.message || '通信に失敗しました'}`);
    } finally {
      setIsSavingRotation(false);
    }
  };

  // 🔄 上下ボタン（↑ / ↓）による順番移動
  const handleMoveRotationStaff = async (currentIndex: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= rotationTargetList.length) return;

    const newList = [...rotationTargetList];
    const movedStaff = newList[currentIndex];
    const swappedStaff = newList[targetIndex];
    newList[currentIndex] = swappedStaff;
    newList[targetIndex] = movedStaff;

    await persistRotationOrder(
      newList,
      `休日ローテーション順を変更しました（${movedStaff?.name}: #${currentIndex + 1} → #${targetIndex + 1}）`
    );
  };

  // 🔄 番号指定による順番変更（1始まり）
  const handleChangeStaffRotationNumber = async (staff: any, targetOneBasedNumber: number) => {
    if (!staff) return;
    const currentIndex = rotationTargetList.findIndex(s => String(s.id) === String(staff.id));
    const targetIndex = Math.max(0, Math.min(rotationTargetList.length - 1, targetOneBasedNumber - 1));
    setNumberPickerTargetStaff(null);

    if (currentIndex === -1 || currentIndex === targetIndex) return;

    const newList = [...rotationTargetList];
    const [removed] = newList.splice(currentIndex, 1);
    newList.splice(targetIndex, 0, removed);

    await persistRotationOrder(
      newList,
      `休日ローテーション順を番号指定で変更しました（${staff?.name}: #${currentIndex + 1} → #${targetIndex + 1}）`
    );
  };

  // 🔄 手動での連番再採番＆クラウド同期ボタン
  const handleSyncAndReindexRotation = async () => {
    await persistRotationOrder(
      rotationTargetList,
      `休日ローテーション順（全${rotationTargetList.length}名）を再採番・同期しました`
    );
  };

  const handleApproveRequest = async (req: any) => {
    try {
      if (approveRequest) {
        // useAppLogic の楽観的UI更新版 approveRequest を実行（即座に画面反映＋裏側同期）
        await approveRequest(req.id, 'approved');
      } else {
        const prevReqs = requests;
        const now = new Date().toISOString();
        setRequests(prev => prev.map(r => r.id === req.id ? { ...r, status: 'approved', updatedAt: now } : r));
        approveShiftRequest(req, 'approved', {
          id: profile?.id,
          name: profile?.name || '管理者',
        }).catch((error: any) => {
          console.error("UPDATE ERROR (rolling back):", error);
          setRequests(prevReqs);
          Alert.alert("保存に失敗しました", (error.message || "不明なエラー") + "\n" + (error.details || ""));
        });
      }

      Alert.alert('完了', '申請を承認しました。');
    } catch (error: any) {
      console.error("UPDATE ERROR:", error);
      Alert.alert("保存に失敗しました", (error.message || "不明なエラー") + "\n" + (error.details || ""));
    }
  };

  const handleRejectRequest = async (id: string) => {
    const targetReq = requests.find(r => r.id === id);
    const prevRequestsSnap = requests;
    const prevShiftsSnap = shifts;

    // 1. 楽観的UI更新: 即座にステートから除外
    setRequests(prev => prev.filter(r => r.id !== id));
    if (removeLocalShifts && targetReq) {
      removeLocalShifts([{
        id,
        staffId: targetReq.staff_id || targetReq.staffId,
        staffName: targetReq.staff_name || targetReq.staffName,
        date: targetReq.date,
      }]);
    }
    Alert.alert('完了', '申請を却下し、削除しました。');

    // 2. バックグラウンドでDB削除＆監査ログ記録（失敗時のみロールバック）
    (async () => {
      try {
        await cloudStorage.deleteRequest(id);
        if (targetReq) {
          await recordAuditLog({
            operatorId: profile?.id,
            operatorName: profile?.name || '管理者',
            targetStaffId: targetReq.staff_id || targetReq.staffId,
            targetStaffName: targetReq.staff_name || targetReq.staffName,
            actionType: 'REQUEST_REJECT',
            targetDate: targetReq.date,
            details: `${targetReq.staff_name || targetReq.staffName || 'スタッフ'}さんの申請「${targetReq.type || '申請'}」(${targetReq.date}) を却下・削除しました`,
            beforeData: targetReq,
            afterData: null,
          });
        }
      } catch (e) {
        console.error('Reject background sync error (rolling back):', e);
        setRequests(prevRequestsSnap);
        if (setShifts) setShifts(prevShiftsSnap);
        Alert.alert('エラー', '却下処理の保存に失敗したため元に戻しました。');
      }
    })();
  };

  const handlePrintAttendanceReport = () => {
    if (Platform.OS !== 'web') return;
    
    try {
      // データの準備
      const year = currentYear;
      const month = currentMonth + 1;
      const monthInfoArr = getMonthInfo(year, currentMonth) || [];
      const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
      const currentMonthKey = `${year}-${String(month).padStart(2, '0')}`;
      
      // ヘッダー
      let headerHtml = '<th style="width: 80px;">氏名</th><th style="width: 40px;">職種</th>';
      monthInfoArr.forEach((d: any) => {
        if (!d.empty) {
          const dDate = new Date(d.dateStr.replace(/-/g, '/'));
          const dayIdx = isNaN(dDate.getTime()) ? 0 : dDate.getDay();
          const style = (d.isH || dayIdx === 0) ? 'color: #ef4444; background-color: #fef2f2;' : (dayIdx === 6 ? 'color: #3b82f6; background-color: #eff6ff;' : '');
          headerHtml += `<th style="${style}">${d.day}<br/><small>${dayNames[dayIdx]}</small></th>`;
        }
      });

      // 行データ
      let rowsHtml = '';
      // 長期休暇・無効・対象月全体が入職前のスタッフのみ除外
      const listToPrint = staffList.filter(s => {
        if (!s || s.status === '無効') return false;
        const start = (s.leave_start_date || s.leaveStartDate || '').slice(0, 7).trim();
        const end = (s.leave_end_date || s.leaveEndDate || '').slice(0, 7).trim();
        const isLeavePeriod = (start && end) ? (start <= currentMonthKey && currentMonthKey <= end) : start ? (start <= currentMonthKey) : end ? (currentMonthKey <= end) : true;
        if ((s.status === '長期休暇' && isLeavePeriod) || isMonthEntirelyBeforeHire(s, year, month)) return false;
        return true;
      });

      // requests と shifts を統合した全データプールから対象月の日付別インデックスを事前構築（O(N)）
      const allDataPool = [...(Array.isArray(requests) ? requests : []), ...(Array.isArray(shifts) ? shifts : [])];
      const monthDataByDate = new Map<string, any[]>();
      allDataPool.forEach((r: any) => {
        if (!r || !r.date) return;
        if (r.status === 'deleted' || r.status === '削除' || r.status === 'rejected' || r.status === '却下') return;
        const dStr = normalizeDateStr(r.date);
        if (!dStr.startsWith(currentMonthKey)) return;
        let arr = monthDataByDate.get(dStr);
        if (!arr) {
          arr = [];
          monthDataByDate.set(dStr, arr);
        }
        arr.push(r);
      });

      listToPrint.forEach(s => {
        let row = `<tr><td style="text-align: left; padding-left: 5px; font-weight: bold;">${s.name}</td><td>${s.jobType || s.profession || ''}</td>`;
        monthInfoArr.forEach((d: any) => {
          if (!d.empty) {
            const staffId = String(s.id || '').trim();
            const staffNameNormalized = normalizeName(s.name);
            const targetDateStr = normalizeDateStr(d.dateStr);

            if (isDateBeforeHire(s, targetDateStr)) {
              row += `<td style="background-color: #f1f5f9; color: #94a3b8;">-</td>`;
              return;
            }

            // 対象日のバケットから対象スタッフのレコードのみを O(当日件数) で抽出
            const dateBucket = monthDataByDate.get(targetDateStr) || [];
            const matchedRecords = dateBucket.filter((r: any) => {
              // 1. UUID / staff_id / user_id による直接照合
              const rStaffId = String(r.staff_id || r.staffId || r.user_id || r.userId || '').trim();
              if (staffId && rStaffId && rStaffId === staffId) return true;

              // 2. ID文字列からのUUID抽出照合 (例: m-UUID-DATE-...)
              const extractedId = r.id && typeof r.id === 'string' && r.id.includes('-') 
                ? (r.id.split('-').length >= 6 ? r.id.split('-').slice(1, 6).join('-') : null) 
                : null;
              if (staffId && extractedId && extractedId === staffId) return true;

              // 3. 名前による照合
              const rName = normalizeName(r.staff_name || r.staffName || '');
              if (rName && rName === staffNameNormalized) return true;

              return false;
            });

            // 優先度判定ヘルパー
            const isManualEntry = (rec: any) => {
              if (!rec) return false;
              if (rec.is_manual === true || rec.isManual === true || rec.details?.isManual === true) return true;
              if (rec.is_manual === false || rec.isManual === false || rec.details?.isManual === false || rec.details?.isAuto === true) return false;
              const idStr = String(rec.id || '');
              return idStr.startsWith('m-') || idStr.startsWith('manual-') || idStr.startsWith('req-');
            };

            const isApprovedEntry = (rec: any) => {
              if (!rec) return false;
              return rec.status === 'approved' || rec.status === '承認' || isManualEntry(rec);
            };

            const getRecTime = (rec: any) => {
              const t = rec.updatedAt || (rec.details && rec.details.updatedAt) || rec.updated_at || rec.createdAt || rec.created_at || 0;
              return typeof t === 'string' ? new Date(t).getTime() : (typeof t === 'number' ? t : 0);
            };

            matchedRecords.sort((a, b) => {
              const aMan = isManualEntry(a);
              const bMan = isManualEntry(b);
              if (aMan !== bMan) return aMan ? -1 : 1;

              const aApp = isApprovedEntry(a);
              const bApp = isApprovedEntry(b);
              if (aApp !== bApp) return aApp ? -1 : 1;

              return getRecTime(b) - getRecTime(a);
            });

            const req = matchedRecords[0] || null;

            let type = '';
            const dDate = new Date(d.dateStr.replace(/-/g, '/'));
            const dtype = getDayType(dDate);

            if (req && req.type) {
              type = String(req.type).trim();
            } else {
              // データ未設定の日：平日はデフォルト「出勤」、土日祝はデフォルト「公休」
              type = (dtype === 'weekday') ? '出勤' : '公休';
            }

            // 種別ごとにスタイルと略称を決定
            let cellStyle = '';
            let label = '';

            const isTrip = type === '出張';
            const customName = !isTrip ? (req?.customType || req?.details?.customType) : '';

            if (type === '出勤' || type === '日勤') {
              cellStyle = 'background-color: #ffffff; color: #1e293b; font-weight: bold;';
              label = '出';
            } else if (type === '出張') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              const tripName = req?.customTitle || req?.customType || req?.details?.customTitle || req?.details?.customType || (req?.details?.note && !['出張', '手動割当', '管理画面よりクイック変更', '管理画面より更新'].includes(req?.details?.note) ? req?.details?.note : '');
              label = tripName ? (tripName.length > 2 ? tripName.slice(0, 2) : tripName) : '張';
            } else if (type === 'カスタム' || customName) {
              cellStyle = 'background-color: #ffffff; color: #1e293b; font-weight: bold;';
              const cName = customName || 'カスタム';
              label = cName.length > 3 ? cName.slice(0, 3) : cName;
            } else if (type === '特別出勤') {
              cellStyle = 'background-color: #ffffff; color: #1e293b; font-weight: bold;';
              label = '特出';
            } else if (type === '公休') {
              cellStyle = 'background-color: #fef2f2; color: #dc2626;';
              label = '公';
            } else if (type === '年休' || type === '有給休暇' || type === '年給' || type === '有給') {
              cellStyle = 'background-color: #f0fdf4; color: #16a34a; font-weight: bold;';
              label = '年';
            } else if (type === '特休') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              const hrs = req?.hours ? `${req.hours}` : '';
              label = `特${hrs}`;
            } else if (type === '特休＋時間休') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              const spHrs = req?.details?.specialHours ?? 0;
              const hrHrs = req?.details?.hourlyHours ?? 0;
              label = `特${spHrs}時${hrHrs}`;
            } else if (type === '振替＋時間休') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              const hrHrs = req?.details?.hourlyHours ?? (req?.hours ? Math.max(0, req.hours - 4) : 0);
              label = `振4時${hrHrs}`;
            } else if (type === '振替7.75' || type === '振7.75') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '振7.75';
            } else if (type === '振替7.5' || type === '振7.5') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '振7.5';
            } else if (type === '振替4' || type === '振4') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '振4';
            } else if (type === '振替3.75' || type === '振3.75') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '振3.75';
            } else if (type === '振替3.5' || type === '振3.5') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '振3.5';
            } else if (type === '夏季休暇') {
              cellStyle = 'background-color: #fefce8; color: #ca8a04;';
              label = '夏';
            } else if (type === '時間休' || type === '時間給') {
              cellStyle = 'background-color: #f0fdf4; color: #16a34a;';
              const hrs = req?.hours ? `${req.hours}` : '';
              label = `時${hrs}`;
            } else if (type === '午前休' || type === '前休') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '前休';
            } else if (type === '午後休' || type === '後休') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '後休';
            } else if (type === '振替' || type === '振休') {
              cellStyle = 'background-color: #eff6ff; color: #2563eb; font-weight: bold;';
              label = '振';
            } else if (type === '研修') {
              cellStyle = 'background-color: #f5f3ff; color: #7c3aed; font-weight: bold;';
              label = '研';
            } else if (type === '欠勤') {
              cellStyle = 'background-color: #fff7ed; color: #ea580c;';
              label = '欠';
            } else {
              cellStyle = 'background-color: #f8fafc; color: #64748b;';
              label = type ? type.charAt(0) : '';
            }

            row += `<td style="${cellStyle}">${label}</td>`;
          }
        });
        row += '</tr>';
        rowsHtml += row;
      });

      const legendHtml = `
        <div style="display:flex; gap:16px; margin-top:8px; font-size:10px; flex-wrap:wrap;">
          <span><span style="display:inline-block;width:14px;height:14px;background:#ffffff;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>出 = 出勤</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#fef2f2;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>公 = 公休</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#f0fdf4;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>年 = 年休</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#eff6ff;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>特 = 特休</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#fefce8;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>夏 = 夏季休暇</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#f0fdf4;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>時 = 時間休</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#eff6ff;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>振 = 振替</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#eff6ff;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>前休/後休 = 午前休/午後休</span>
          <span><span style="display:inline-block;width:14px;height:14px;background:#eff6ff;border:1px solid #94a3b8;vertical-align:middle;margin-right:3px;"></span>特○時○ / 振4時○ = 複合休</span>
        </div>
      `;

      const html = `
        <html>
          <head>
            <title>勤務実績表</title>
            <style>
              @page { size: A4 landscape; margin: 5mm; }
              body { font-family: sans-serif; padding: 10px; color: #1e293b; }
              .header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 6px; border-bottom: 2px solid #38bdf8; padding-bottom: 5px; }
              table { width: 100%; border-collapse: collapse; table-layout: fixed; border: 2px solid #334155; }
              th, td { border: 1px solid #94a3b8; padding: 2px 1px; text-align: center; font-size: 9px; }
              th { background-color: #f1f5f9; font-weight: bold; }
              td { height: 22px; }
              .legend { font-size: 10px; margin-top: 8px; }
            </style>
          </head>
          <body>
            <div class="header">
              <h1 style="margin:0; font-size:18px;">勤務実績表（${year}年${month}月）</h1>
              <div style="font-size: 11px;">印刷日: ${new Date().toLocaleDateString('ja-JP')}</div>
            </div>
            <table><thead><tr>${headerHtml}</tr></thead><tbody>${rowsHtml}</tbody></table>
            ${legendHtml}
            <script>window.onload=function(){window.print();};<\/script>
          </body>
        </html>
      `;

      const printWindow = window.open('', '_blank');
      if (printWindow) {
        printWindow.document.write(html);
        printWindow.document.close();
      } else {
        Alert.alert('ポップアップ制限', 'ブラウザのポップアップ設定を許可してください。');
      }
    } catch (err) {
      console.error('Print logic error:', err);
      Alert.alert('エラー', 'データの生成中に問題が発生しました。');
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}><ThemeText variant="h1">設定 [V76.6]</ThemeText><ThemeText variant="caption" style={{ fontSize: 9, opacity: 0.3, color: COLORS.textSecondary }}>[BUILD: VERSION 76.6 - BULLETPROOF SYNC]</ThemeText></View>
      <ScrollView style={{ flex: 1 }}>
        <View style={{ padding: SPACING.md }}>



          {isEffectiveAdmin ? (
            <View style={{ marginTop: 24 }}>

              <ThemeText bold style={{ color: '#ef4444', marginBottom: 12, marginTop: 12 }}>🔔 承認が必要な申請</ThemeText>
              


              {pendingRequests.length > 0 ? (
                <View style={{ marginBottom: 16 }}>
                  <ThemeText variant="caption" bold color={COLORS.textSecondary} style={{marginBottom:8}}>📅 休暇・休日申請の承認待ち ({pendingRequests.length}件)</ThemeText>
                  {pendingRequests.map(r => (
                    <ThemeCard key={r.id} style={styles.approvalItem}>
                      <View style={{ flex: 1 }}><ThemeText bold>{r.staffName}</ThemeText><ThemeText variant="caption" color={COLORS.textSecondary}>{formatDate(r.date)} | {r.type} {r.hours ? `(${r.hours}h)` : ''}</ThemeText></View>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity style={[styles.miniApproveBtn, {backgroundColor: '#38bdf8'}]} onPress={() => handleApproveRequest(r)}><Check size={16} color="white" /></TouchableOpacity>
                        <TouchableOpacity style={[styles.miniApproveBtn, {backgroundColor: 'rgba(255,255,255,0.05)'}]} onPress={() => handleRejectRequest(r.id)}><X size={16} color={COLORS.textSecondary} /></TouchableOpacity>
                      </View>
                    </ThemeCard>
                  ))}
                </View>
              ) : null}

              {pendingRequests.length === 0 ? (
                <ThemeCard style={{ padding: 20, alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.02)', marginBottom: 20 }}>
                  <ThemeText color={COLORS.textSecondary}>現在、承認待ちの申請はありません</ThemeText>
                </ThemeCard>
              ) : null}

              <ThemeText bold style={{ color: COLORS.textSecondary, marginBottom: 12, marginTop: 12 }}>📋 レポーティング & ツール</ThemeText>
              
              <ThemeCard style={styles.itemRow}>
                <View style={[styles.iconCircle, { backgroundColor: 'rgba(56, 189, 248, 0.1)' }]}><UserPlus size={20} color="#38bdf8" /></View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <ThemeText bold>スタッフ管理・アカウント設定</ThemeText>
                  <ThemeText variant="caption" color={COLORS.textSecondary}>新規スタッフ登録、パスワード変更、権限・所属設定、無効化</ThemeText>
                </View>
                <TouchableOpacity style={styles.inlineBtn} onPress={onNavigateToStaff}>
                  <ThemeText bold color="#38bdf8" style={{marginRight:4}}>管理画面を開く</ThemeText>
                  <ChevronRight size={16} color="#38bdf8" />
                </TouchableOpacity>
              </ThemeCard>

              <ThemeCard style={styles.itemRow}>
                <View style={styles.iconCircle}><FileText size={20} color="#10b981" /></View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <ThemeText bold>全職員の勤務実績表</ThemeText>
                  <ThemeText variant="caption" color={COLORS.textSecondary}>{currentMonth + 1}月分の全スタッフ一覧表（A4横印刷用）</ThemeText>
                </View>
                <TouchableOpacity style={styles.inlineBtn} onPress={handlePrintAttendanceReport}>
                  <Printer size={18} color="#38bdf8" /><ThemeText bold color="#38bdf8" style={{marginLeft:6}}>生成</ThemeText>
                </TouchableOpacity>
              </ThemeCard>

              {/* ⚡ 統合カード: 対象月切り替え ＆ 必要人数設定（3列横並び） ＆ シフト自動割り当て実行 */}
              <ThemeCard style={styles.unifiedAssignCard}>
                {/* 1. 最上部: 対象月（年月）切り替えセレクター */}
                <View style={styles.unifiedMonthSelector}>
                  <TouchableOpacity
                    style={styles.monthNavBtn}
                    onPress={handlePrevTargetMonth}
                    disabled={isAssigning}
                  >
                    <ChevronLeft size={18} color="#38bdf8" />
                    <ThemeText variant="caption" bold color="#38bdf8">◀ 前月</ThemeText>
                  </TouchableOpacity>

                  <View style={{ alignItems: 'center' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Calendar size={18} color="#38bdf8" />
                      <ThemeText bold variant="h2" color="#38bdf8">
                        {currentYear}年 {currentMonth + 1}月
                      </ThemeText>
                    </View>
                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, marginTop: 2 }}>
                      休日出勤の必要人数設定 ＆ シフト自動割り当て
                    </ThemeText>
                  </View>

                  <TouchableOpacity
                    style={styles.monthNavBtn}
                    onPress={handleNextTargetMonth}
                    disabled={isAssigning}
                  >
                    <ThemeText variant="caption" bold color="#38bdf8">次月 ▶</ThemeText>
                    <ChevronRight size={18} color="#38bdf8" />
                  </TouchableOpacity>
                </View>

                {/* 2. 中段: 土曜・日曜・祝日の必要人数設定（横並び3列均等グリッド） */}
                <View style={{ marginBottom: 14 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <ThemeText bold style={{ fontSize: 14, color: 'white' }}>
                      📈 {currentMonth + 1}月の必要人数設定（休日出勤枠）
                    </ThemeText>
                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11 }}>
                      対象月: {currentMonthStr}
                    </ThemeText>
                  </View>

                  <View style={styles.threeColLimitGrid}>
                    <DropdownSelector
                      label="土曜"
                      value={limits.sat}
                      options={Array.from({ length: 21 }, (_, i) => i)}
                      onSelect={(v: number) =>
                        Promise.resolve(updateLimits('sat', v, currentMonthStr)).catch(err =>
                          console.warn('updateLimits error:', err)
                        )
                      }
                      style={{ flex: 1, marginBottom: 0 }}
                    />
                    <DropdownSelector
                      label="日曜"
                      value={limits.sun}
                      options={Array.from({ length: 21 }, (_, i) => i)}
                      onSelect={(v: number) =>
                        Promise.resolve(updateLimits('sun', v, currentMonthStr)).catch(err =>
                          console.warn('updateLimits error:', err)
                        )
                      }
                      style={{ flex: 1, marginBottom: 0 }}
                    />
                    <DropdownSelector
                      label="祝日"
                      value={limits.pub}
                      options={Array.from({ length: 21 }, (_, i) => i)}
                      onSelect={(v: number) =>
                        Promise.resolve(updateLimits('pub', v, currentMonthStr)).catch(err =>
                          console.warn('updateLimits error:', err)
                        )
                      }
                      style={{ flex: 1, marginBottom: 0 }}
                    />
                  </View>
                </View>

                {/* 3. 下段: シフト自動割り当て実行ボタン */}
                <View style={styles.unifiedAssignFooter}>
                  <View style={{ marginBottom: 10 }}>
                    <ThemeText bold style={{ fontSize: 14, color: 'white' }}>
                      ⚡ シフト自動割り当て（{currentYear}年{currentMonth + 1}月）
                    </ThemeText>
                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 2 }}>
                      {currentMonth + 1}月の残り枠（土曜:{limits.sat}人 / 日曜:{limits.sun}人 / 祝日:{limits.pub}人）をローテーション順で自動的に埋めます
                    </ThemeText>
                  </View>

                  <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                    <TouchableOpacity
                      style={[
                        styles.unifiedExecuteBtn,
                        isAssigning && { opacity: 0.5 },
                      ]}
                      onPress={async () => {
                        console.log('[AdminScreen] 「自動生成」ボタンが押されました。');
                        setIsAssigning(true);
                        try {
                          console.log('[AdminScreen] シフト生成開始: ' + currentYear + '年' + (currentMonth + 1) + '月');

                          const result = await generateMonthlyShifts(currentYear, currentMonth + 1, {
                            weekdayCap: limits.weekday,
                            satCap: limits.sat,
                            sunCap: limits.sun,
                            holidayCap: limits.pub,
                          });

                          console.log('[AdminScreen] シフト生成完了。レコード数: ' + (result?.length || 0));
                          Alert.alert('完了', `${currentYear}年${currentMonth + 1}月のシフト自動割り当てが完了しました。`);

                          // グローバルなシフトステートを最新化
                          if (fetchShifts) {
                            console.log('[AdminScreen] 全体ステートをリフレッシュ中...');
                            await fetchShifts({ baseYear: currentYear, force: true });
                          }

                          // ターゲット月の旧自動生成リクエスト（UI用）をパージ
                          const monthPrefix = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
                          setRequests((prev: any[]) =>
                            prev.filter(
                              r => !(String(r.id || '').startsWith('auto-') && r.date && r.date.startsWith(monthPrefix))
                            )
                          );
                        } catch (e: any) {
                          console.error('[AdminScreen] 自動割り当てエラー:', e);
                          Alert.alert(
                            'エラーが発生しました',
                            'シフト生成中に問題が発生しました。\n\n' + (e.message || '不明なエラー')
                          );
                        } finally {
                          setIsAssigning(false);
                          console.log('[AdminScreen] 処理終了 (Loading state cleared)');
                        }
                      }}
                      disabled={isAssigning}
                    >
                      {isAssigning ? (
                        <ActivityIndicator size="small" color="white" />
                      ) : (
                        <>
                          <Database size={18} color="white" />
                          <ThemeText bold color="white" style={{ marginLeft: 8, fontSize: 15 }}>
                            {currentYear}年{currentMonth + 1}月のシフト自動割り当てを実行
                          </ThemeText>
                        </>
                      )}
                    </TouchableOpacity>

                    {canUndoAutoAssign && !isAssigning && (
                      <TouchableOpacity
                        style={styles.unifiedUndoBtn}
                        onPress={onUndoAutoAssign}
                      >
                        <ThemeText bold color="#ef4444">1つ戻す</ThemeText>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              </ThemeCard>


              <ThemeCard style={styles.itemRow}>
                <View style={styles.iconCircle}><QrCode size={20} color="#f59e0b" /></View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <ThemeText bold>アプリ配布用QRコード</ThemeText>
                  <ThemeText variant="caption" color={COLORS.textSecondary}>スタッフにアプリを配布するためのQRコードを表示します</ThemeText>
                </View>
                <TouchableOpacity style={[styles.inlineBtn, { backgroundColor: 'rgba(245, 158, 11, 0.1)' }]} onPress={onShareApp}>
                  <ThemeText bold color="#f59e0b">表示</ThemeText>
                </TouchableOpacity>
              </ThemeCard>

              <ThemeCard style={styles.itemRow}>
                <View style={[styles.iconCircle, { backgroundColor: 'rgba(168, 85, 247, 0.1)' }]}>
                  <History size={20} color="#a855f7" />
                </View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <ThemeText bold>操作履歴（監査ログ）</ThemeText>
                  <ThemeText variant="caption" color={COLORS.textSecondary}>シフト手動変更や申請の提出・承認・却下・削除の履歴を確認</ThemeText>
                </View>
                <TouchableOpacity 
                  style={[styles.inlineBtn, { backgroundColor: 'rgba(168, 85, 247, 0.1)' }]} 
                  onPress={() => setShowAuditLogModal(true)}
                  activeOpacity={0.7}
                >
                  <ThemeText bold color="#a855f7" style={{ marginRight: 4 }}>履歴表示</ThemeText>
                  <ChevronRight size={16} color="#a855f7" />
                </TouchableOpacity>
              </ThemeCard>

              <ThemeCard style={styles.itemRow}>
                <View style={[styles.iconCircle, { backgroundColor: 'rgba(56, 189, 248, 0.1)' }]}>
                  <RefreshCw size={20} color="#38bdf8" />
                </View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <ThemeText bold>アプリ強制更新（キャッシュクリア）</ThemeText>
                  <ThemeText variant="caption" color={COLORS.textSecondary}>PWA・ブラウザのキャッシュとServiceWorkerを破棄し、最新版を強制再読み込みします</ThemeText>
                </View>
                <TouchableOpacity 
                  style={[styles.inlineBtn, { backgroundColor: 'rgba(56, 189, 248, 0.1)' }, isUpdatingApp && { opacity: 0.5 }]} 
                  onPress={async () => {
                    if (isUpdatingApp) return;
                    setIsUpdatingApp(true);
                    await forceAppUpdate();
                  }}
                  disabled={isUpdatingApp}
                >
                  {isUpdatingApp ? (
                    <ActivityIndicator size="small" color="#38bdf8" />
                  ) : (
                    <>
                      <RefreshCw size={18} color="#38bdf8" />
                      <ThemeText bold color="#38bdf8" style={{ marginLeft: 6 }}>実行</ThemeText>
                    </>
                  )}
                </TouchableOpacity>
              </ThemeCard>

              {/* 🔄 管理者専用: 休日出勤ローテーション順番管理セクション */}
              <View style={{ marginTop: 24 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <RefreshCw size={20} color="#38bdf8" />
                    <ThemeText bold variant="h2">🔄 休日出勤ローテーション順番管理</ThemeText>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <TouchableOpacity
                      style={[
                        styles.rotationSyncBtn,
                        isSavingRotation && { opacity: 0.6 },
                      ]}
                      onPress={handleSyncAndReindexRotation}
                      disabled={isSavingRotation}
                    >
                      {isSavingRotation ? (
                        <ActivityIndicator size="small" color="#38bdf8" />
                      ) : (
                        <>
                          <Save size={14} color="#38bdf8" />
                          <ThemeText variant="caption" bold color="#38bdf8" style={{ marginLeft: 5 }}>
                            順番を保存・再採番
                          </ThemeText>
                        </>
                      )}
                    </TouchableOpacity>
                    {onNavigateToStaff && (
                      <TouchableOpacity
                        style={styles.rotationStaffLinkBtn}
                        onPress={onNavigateToStaff}
                      >
                        <UserPlus size={14} color="#34d399" />
                        <ThemeText variant="caption" bold color="#34d399" style={{ marginLeft: 4 }}>
                          新規登録・削除
                        </ThemeText>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                <ThemeCard style={styles.rotationSectionCard}>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ lineHeight: 18, marginBottom: 10 }}>
                    土曜・日曜・祝日の自動割り当ては、このリストの番号順（#1 → #{rotationTargetList.length}）で前月の最終休日出勤者の直後から引き継がれます。{"\n"}
                    現在の判定対象月：<ThemeText bold color="#38bdf8">{currentYear}年{currentMonth + 1}月</ThemeText>（上のシフト自動割り当て対象月と連動しています）{"\n"}
                    番号バッジ（#1 等）をタップすると直接番号を指定して移動でき、右側の ↑ / ↓ ボタンで上下に入れ替えられます。訪問リハ等で配置転換予定日が設定されているスタッフも事前に枠を保持し、開始日以降の対象月から自動割り当てに組み込まれます。
                  </ThemeText>

                  {rotationSaveMsg ? (
                    <View
                      style={[
                        styles.rotationMsgBanner,
                        rotationSaveMsg.startsWith('❌')
                          ? { backgroundColor: 'rgba(239, 68, 68, 0.12)', borderColor: 'rgba(239, 68, 68, 0.35)' }
                          : { backgroundColor: 'rgba(16, 185, 129, 0.12)', borderColor: 'rgba(16, 185, 129, 0.35)' },
                      ]}
                    >
                      <ThemeText
                        variant="caption"
                        bold
                        color={rotationSaveMsg.startsWith('❌') ? '#ef4444' : '#34d399'}
                      >
                        {rotationSaveMsg}
                      </ThemeText>
                    </View>
                  ) : null}

                  {/* ローテーション対象スタッフ一覧（1〜N番） */}
                  <View style={{ gap: 8 }}>
                    {rotationTargetList.map((staff, idx) => {
                      const orderNum = idx + 1;
                      const statusStr = String(staff.status || '常勤').trim();
                      const lStart = String(staff.leave_start_date || staff.leaveStartDate || '').slice(0, 10).trim();
                      const lEnd = String(staff.leave_end_date || staff.leaveEndDate || '').slice(0, 10).trim();
                      const lStartMonth = lStart.slice(0, 7);
                      const lEndMonth = lEnd.slice(0, 7);
                      const isCurrentMonthLeave =
                        statusStr.includes('長期休暇') &&
                        (lStartMonth && lEndMonth
                          ? lStartMonth <= currentMonthStr && currentMonthStr <= lEndMonth
                          : lStartMonth
                          ? lStartMonth <= currentMonthStr
                          : lEndMonth
                          ? currentMonthStr <= lEndMonth
                          : true);
                      const staffHireDate = getStaffHireDate(staff);
                      const preHireTodayLabel = getPreHireBadgeLabel(staff);
                      const isEntireMonthPreHire = isMonthEntirelyBeforeHire(staff, currentYear, currentMonth + 1);
                      const isMidMonthHireHere = isMidMonthHire(staff, currentYear, currentMonth + 1);
                      const isPreJoin = isEntireMonthPreHire || !!preHireTodayLabel;
                      const staffRotStartDate = getStaffRotationStartDate(staff);
                      const staffNextPlacement = getStaffNextPlacement(staff);
                      const todayStr = normalizeDateStr(new Date()) || '';
                      const isFutureRotStart = !!staffRotStartDate && staffRotStartDate > todayStr;
                      const isNonBaseWithRotStart = !!staffRotStartDate && !isStaffBaseRotationTarget(staff);
                      const showRotTransferBadge = isFutureRotStart || isNonBaseWithRotStart;
                      const isRotTargetForCurrentMonth = isStaffRotationTargetForMonth(staff, currentYear, currentMonth + 1);
                      const isMidMonthRotStartHere = isMidMonthRotationStart(staff, currentYear, currentMonth + 1);
                      const isSkippedByRotStartThisMonth = !isRotTargetForCurrentMonth;
                      const isSkippedThisMonth = isCurrentMonthLeave || isEntireMonthPreHire || isSkippedByRotStartThisMonth;

                      return (
                        <View
                          key={`rot_target_${staff.id || staff.name}_${idx}`}
                          style={[
                            styles.rotationRow,
                            isSkippedThisMonth && { opacity: 0.75, borderColor: 'rgba(245, 158, 11, 0.25)' },
                          ]}
                        >
                          {/* 番号バッジ（タップで番号直接指定モーダルを開く） */}
                          <TouchableOpacity
                            style={[
                              styles.rotationNumberBtn,
                              isSkippedThisMonth && {
                                backgroundColor: 'rgba(245, 158, 11, 0.15)',
                                borderColor: 'rgba(245, 158, 11, 0.4)',
                              },
                            ]}
                            onPress={() => setNumberPickerTargetStaff({ staff, currentOrder: orderNum })}
                            disabled={isSavingRotation}
                          >
                            <ThemeText
                              bold
                              color={isSkippedThisMonth ? '#f59e0b' : '#38bdf8'}
                              style={{ fontSize: 13 }}
                            >
                              #{orderNum}
                            </ThemeText>
                            <ChevronDown size={11} color={isSkippedThisMonth ? '#f59e0b' : '#38bdf8'} />
                          </TouchableOpacity>

                          {/* スタッフ氏名・職種・所属・ステータスバッジ */}
                          <View style={{ flex: 1, marginLeft: 10, marginRight: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                              <ThemeText bold style={{ fontSize: 15, color: 'white' }}>
                                {staff.name}
                              </ThemeText>
                              <View style={styles.rotationMetaChip}>
                                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>
                                  {staff.jobType || staff.profession || '-'}
                                </ThemeText>
                              </View>
                              {staff.placement ? (
                                <View style={styles.rotationMetaChip}>
                                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>
                                    {staff.placement}
                                  </ThemeText>
                                </View>
                              ) : null}

                              {/* 配置転換予定（ローテーション開始日）バッジ */}
                              {showRotTransferBadge && staffRotStartDate ? (
                                <>
                                  <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(14, 165, 233, 0.16)', borderColor: '#38bdf8' }]}>
                                    <ThemeText variant="caption" bold color="#38bdf8" style={{ fontSize: 10 }}>
                                      {`🔄 配置転換予定（${formatRotationStartDateSlash(staffRotStartDate)}〜ローテーション対象${staffNextPlacement ? `・${staffNextPlacement}` : ''}）`}
                                    </ThemeText>
                                  </View>
                                  {isSkippedByRotStartThisMonth ? (
                                    <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(245, 158, 11, 0.16)', borderColor: '#f59e0b' }]}>
                                      <ThemeText variant="caption" bold color="#f59e0b" style={{ fontSize: 10 }}>
                                        {`当月スキップ（対象外）`}
                                      </ThemeText>
                                    </View>
                                  ) : isMidMonthRotStartHere ? (
                                    <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(52, 211, 153, 0.16)', borderColor: '#34d399' }]}>
                                      <ThemeText variant="caption" bold color="#34d399" style={{ fontSize: 10 }}>
                                        {`当月対象（${staffRotStartDate.slice(5).replace('-', '/')}〜）`}
                                      </ThemeText>
                                    </View>
                                  ) : (
                                    <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(52, 211, 153, 0.16)', borderColor: '#34d399' }]}>
                                      <ThemeText variant="caption" bold color="#34d399" style={{ fontSize: 10 }}>
                                        {`当月対象`}
                                      </ThemeText>
                                    </View>
                                  )}
                                </>
                              ) : null}

                              {/* ステータスバッジ */}
                              {statusStr.includes('長期休暇') ? (
                                <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(245, 158, 11, 0.16)', borderColor: '#f59e0b' }]}>
                                  <ThemeText variant="caption" bold color="#f59e0b" style={{ fontSize: 10 }}>
                                    🏖️ 長期休暇{lStart || lEnd ? ` (${lStart || ''}〜${lEnd || ''})` : ''}{isCurrentMonthLeave ? '・当月スキップ' : ''}
                                  </ThemeText>
                                </View>
                              ) : isPreJoin ? (
                                <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(168, 85, 247, 0.16)', borderColor: '#a855f7' }]}>
                                  <ThemeText variant="caption" bold color="#c084fc" style={{ fontSize: 10 }}>
                                    {isEntireMonthPreHire
                                      ? staffHireDate
                                        ? `🌱 入職前（${formatHireDateSlash(staffHireDate)}〜）・当月スキップ`
                                        : '🌱 入職前（自動割当スキップ）'
                                      : isMidMonthHireHere && staffHireDate
                                      ? `🌱 入職前（${formatHireDateSlash(staffHireDate)}〜）・入職日以降割当`
                                      : `${preHireTodayLabel || '🌱 入職前'}・当月稼働予定`}
                                  </ThemeText>
                                </View>
                              ) : statusStr === '時短勤務' ? (
                                <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(56, 189, 248, 0.14)', borderColor: '#38bdf8' }]}>
                                  <ThemeText variant="caption" bold color="#38bdf8" style={{ fontSize: 10 }}>
                                    ⏱️ 時短勤務
                                  </ThemeText>
                                </View>
                              ) : !showRotTransferBadge ? (
                                <View style={[styles.rotationStatusBadge, { backgroundColor: 'rgba(52, 211, 153, 0.12)', borderColor: 'rgba(52, 211, 153, 0.35)' }]}>
                                  <ThemeText variant="caption" bold color="#34d399" style={{ fontSize: 10 }}>
                                    稼働中 ({statusStr})
                                  </ThemeText>
                                </View>
                              ) : null}
                            </View>
                          </View>

                          {/* 上下移動ボタン (↑ / ↓) */}
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <TouchableOpacity
                              style={[
                                styles.rotationArrowBtn,
                                (idx === 0 || isSavingRotation) && { opacity: 0.25 },
                              ]}
                              onPress={() => handleMoveRotationStaff(idx, 'up')}
                              disabled={idx === 0 || isSavingRotation}
                            >
                              <ChevronUp size={18} color="#38bdf8" />
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[
                                styles.rotationArrowBtn,
                                (idx === rotationTargetList.length - 1 || isSavingRotation) && { opacity: 0.25 },
                              ]}
                              onPress={() => handleMoveRotationStaff(idx, 'down')}
                              disabled={idx === rotationTargetList.length - 1 || isSavingRotation}
                            >
                              <ChevronDown size={18} color="#38bdf8" />
                            </TouchableOpacity>
                          </View>
                        </View>
                      );
                    })}
                  </View>

                  {/* ローテーション対象外（除外）スタッフ一覧 */}
                  {rotationExcludedList.length > 0 && (
                    <View style={{ marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)' }}>
                      <TouchableOpacity
                        style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}
                        onPress={() => setShowExcludedRotationStaff(prev => !prev)}
                        activeOpacity={0.7}
                      >
                        <ThemeText variant="caption" bold color={COLORS.textSecondary}>
                          🚫 ローテーション対象外スタッフ（自動割当除外: {rotationExcludedList.length}名）
                        </ThemeText>
                        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                          <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, marginRight: 4 }}>
                            {showExcludedRotationStaff ? '閉じる' : '表示する'}
                          </ThemeText>
                          {showExcludedRotationStaff ? (
                            <ChevronUp size={14} color={COLORS.textSecondary} />
                          ) : (
                            <ChevronDown size={14} color={COLORS.textSecondary} />
                          )}
                        </View>
                      </TouchableOpacity>

                      {showExcludedRotationStaff && (
                        <View style={{ gap: 6 }}>
                          {rotationExcludedList.map((staff, idx) => {
                            const reason = getStaffRotationExclusionReason(staff) || '対象外';
                            const isInactive = String(staff.status || '').trim() === '無効';
                            return (
                              <View
                                key={`rot_excl_${staff.id || staff.name}_${idx}`}
                                style={[
                                  styles.rotationExcludedRow,
                                  isInactive && { opacity: 0.5, borderColor: 'rgba(239, 68, 68, 0.25)' },
                                ]}
                              >
                                <View style={styles.rotationExcludedBadge}>
                                  <ThemeText variant="caption" bold color={COLORS.textSecondary} style={{ fontSize: 10 }}>
                                    除外
                                  </ThemeText>
                                </View>
                                <View style={{ flex: 1, marginLeft: 10, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                  <ThemeText bold style={{ fontSize: 13, color: isInactive ? '#94a3b8' : 'white' }}>
                                    {staff.name}
                                  </ThemeText>
                                  <View style={styles.rotationMetaChip}>
                                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>
                                      {staff.jobType || staff.profession || '-'} / {staff.placement || '-'}
                                    </ThemeText>
                                  </View>
                                </View>
                                <View
                                  style={[
                                    styles.rotationStatusBadge,
                                    isInactive
                                      ? { backgroundColor: 'rgba(239, 68, 68, 0.15)', borderColor: '#ef4444' }
                                      : { backgroundColor: 'rgba(148, 163, 184, 0.12)', borderColor: 'rgba(148, 163, 184, 0.35)' },
                                  ]}
                                >
                                  <ThemeText
                                    variant="caption"
                                    bold
                                    color={isInactive ? '#ef4444' : '#94a3b8'}
                                    style={{ fontSize: 10 }}
                                  >
                                    {reason}
                                  </ThemeText>
                                </View>
                              </View>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  )}
                </ThemeCard>
              </View>

              {/* 🏢 管理者専用: 週別（平日5日間）フロア別「勤務を要しない時間」集計セクション */}
              <View style={{ marginTop: 24 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Layers size={20} color="#38bdf8" />
                    <ThemeText bold variant="h2">🏢 週別・フロア別 集計</ThemeText>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    {Platform.OS === 'web' && (
                      <TouchableOpacity 
                        style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.12)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}
                        onPress={handlePrintWeeklyFloorReport}
                      >
                        <Printer size={14} color="#38bdf8" />
                        <ThemeText variant="caption" bold color="#38bdf8" style={{ marginLeft: 4 }}>A4印刷</ThemeText>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                {/* 月送りナビゲーション ＆ 月間フロア合計カード */}
                <ThemeCard style={styles.weeklySummaryCard}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <TouchableOpacity onPress={handlePrevWeeklyMonth} style={styles.monthNavBtn}>
                      <ChevronLeft size={18} color="#38bdf8" />
                      <ThemeText variant="caption" bold color="#38bdf8">前月</ThemeText>
                    </TouchableOpacity>
                    <View style={{ alignItems: 'center' }}>
                      <ThemeText bold variant="h2" color="#38bdf8">{selectedWeeklyYear}年 {selectedWeeklyMonth}月</ThemeText>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, marginTop: 2 }}>週別（平日5日間）フロア按分集計</ThemeText>
                    </View>
                    <TouchableOpacity onPress={handleNextWeeklyMonth} style={styles.monthNavBtn}>
                      <ThemeText variant="caption" bold color="#38bdf8">翌月</ThemeText>
                      <ChevronRight size={18} color="#38bdf8" />
                    </TouchableOpacity>
                  </View>

                  {/* 月間フロア合計3項目 */}
                  <View style={styles.exemptSummaryGrid}>
                    <View style={[styles.exemptSummaryCell, { borderRightWidth: 1, borderRightColor: 'rgba(255, 255, 255, 0.06)' }]}>
                      <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 11 }}>2F スタッフ月合計</ThemeText>
                      <ThemeText bold style={{ fontSize: 17, color: '#38bdf8', marginTop: 3 }}>{monthlyFloorTotals.floor2TotalStr}</ThemeText>
                    </View>
                    <View style={[styles.exemptSummaryCell, { borderRightWidth: 1, borderRightColor: 'rgba(255, 255, 255, 0.06)' }]}>
                      <ThemeText variant="caption" color="#f59e0b" style={{ fontSize: 11 }}>4F スタッフ月合計</ThemeText>
                      <ThemeText bold style={{ fontSize: 17, color: '#f59e0b', marginTop: 3 }}>{monthlyFloorTotals.floor4TotalStr}</ThemeText>
                    </View>
                    <View style={styles.exemptSummaryCell}>
                      <ThemeText variant="caption" color="#34d399" style={{ fontSize: 11 }}>月間全合計</ThemeText>
                      <ThemeText bold style={{ fontSize: 17, color: '#34d399', marginTop: 3 }}>{monthlyFloorTotals.overallTotalStr}</ThemeText>
                    </View>
                  </View>
                </ThemeCard>

                {/* 週送りナビゲーション＆フォーカス週カード */}
                {currentWeek && (
                  <ThemeCard style={styles.currentWeekCard}>
                    {/* 週送りヘッダー */}
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <TouchableOpacity onPress={handlePrevWeek} style={styles.weekNavBtn}>
                        <ChevronLeft size={16} color="#38bdf8" />
                        <ThemeText variant="caption" bold color="#38bdf8">前週</ThemeText>
                      </TouchableOpacity>

                      <View style={{ alignItems: 'center' }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <View style={{ backgroundColor: 'rgba(56, 189, 248, 0.15)', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                            <ThemeText variant="caption" bold color="#38bdf8">第{currentWeek.weekIndex}週</ThemeText>
                          </View>
                          <ThemeText bold style={{ fontSize: 15, color: 'white' }}>{currentWeek.label}</ThemeText>
                        </View>
                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginTop: 2 }}>
                          ({currentWeek.startDateStr} 〜 {currentWeek.endDateStr})
                        </ThemeText>
                      </View>

                      <TouchableOpacity onPress={handleNextWeek} style={styles.weekNavBtn}>
                        <ThemeText variant="caption" bold color="#38bdf8">翌週</ThemeText>
                        <ChevronRight size={16} color="#38bdf8" />
                      </TouchableOpacity>
                    </View>

                    {/* 選択週の集計3項目（2F / 4F / 週全体合計） */}
                    <View style={styles.weekHoursRow}>
                      <View style={[styles.weekHourBox, { borderColor: 'rgba(56, 189, 248, 0.3)', backgroundColor: 'rgba(56, 189, 248, 0.08)' }]}>
                        <ThemeText variant="caption" bold color="#38bdf8" style={{ fontSize: 11 }}>2F 合計時間</ThemeText>
                        <ThemeText bold style={{ fontSize: 19, color: '#38bdf8', marginTop: 4 }}>{currentWeek.floor2TotalStr}</ThemeText>
                      </View>

                      <View style={[styles.weekHourBox, { borderColor: 'rgba(245, 158, 11, 0.3)', backgroundColor: 'rgba(245, 158, 11, 0.08)' }]}>
                        <ThemeText variant="caption" bold color="#f59e0b" style={{ fontSize: 11 }}>4F 合計時間</ThemeText>
                        <ThemeText bold style={{ fontSize: 19, color: '#f59e0b', marginTop: 4 }}>{currentWeek.floor4TotalStr}</ThemeText>
                      </View>

                      <View style={[styles.weekHourBox, { borderColor: 'rgba(52, 211, 153, 0.3)', backgroundColor: 'rgba(52, 211, 153, 0.08)' }]}>
                        <ThemeText variant="caption" bold color="#34d399" style={{ fontSize: 11 }}>週全体合計時間</ThemeText>
                        <ThemeText bold style={{ fontSize: 19, color: '#34d399', marginTop: 4 }}>{currentWeek.weekTotalStr}</ThemeText>
                      </View>
                    </View>

                    {/* 選択週の内訳スタッフリスト */}
                    {currentWeek.staffBreakdown.length > 0 ? (
                      <View style={{ marginTop: 14, paddingTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.06)' }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                          <ThemeText variant="caption" bold color={COLORS.textSecondary} style={{ fontSize: 11 }}>
                            第{currentWeek.weekIndex}週 対象スタッフ内訳 ({currentWeek.staffBreakdown.length}名)
                          </ThemeText>
                          <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>
                            ※按分比率を適用済み
                          </ThemeText>
                        </View>

                        <View style={{ gap: 6 }}>
                          {currentWeek.staffBreakdown.map(staffItem => {
                            const isStaffExpanded = expandedWeeklyStaffId === staffItem.staffId;
                            return (
                              <View key={`week_staff_${staffItem.staffId}`} style={styles.weeklyStaffItem}>
                                <TouchableOpacity 
                                  activeOpacity={0.7}
                                  onPress={() => setExpandedWeeklyStaffId(isStaffExpanded ? null : staffItem.staffId)}
                                >
                                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <View style={{ flex: 1 }}>
                                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                        <ThemeText bold style={{ fontSize: 13 }}>{staffItem.staffName}</ThemeText>
                                        <View style={styles.categoryBadge}>
                                          <ThemeText variant="caption" bold color="#38bdf8" style={{ fontSize: 10 }}>{staffItem.categoryName}</ThemeText>
                                        </View>
                                      </View>
                                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginTop: 2 }}>
                                        所属: {staffItem.placement} / 役職: {staffItem.role}
                                      </ThemeText>
                                    </View>

                                    <View style={{ alignItems: 'flex-end', gap: 2 }}>
                                      <ThemeText bold style={{ fontSize: 13, color: 'white' }}>
                                        計 {staffItem.totalHoursStr}
                                      </ThemeText>
                                      <View style={{ flexDirection: 'row', gap: 6 }}>
                                        {staffItem.floor2Hours > 0 && (
                                          <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>2F: {staffItem.floor2HoursStr}</ThemeText>
                                        )}
                                        {staffItem.floor4Hours > 0 && (
                                          <ThemeText variant="caption" color="#f59e0b" style={{ fontSize: 10 }}>4F: {staffItem.floor4HoursStr}</ThemeText>
                                        )}
                                      </View>
                                    </View>
                                  </View>
                                </TouchableOpacity>

                                {/* スタッフの日別詳細展開 */}
                                {isStaffExpanded && (
                                  <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.04)', flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                                    {staffItem.dayDetails.map((day, dIdx) => (
                                      <View key={dIdx} style={styles.breakdownChip}>
                                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>
                                          {day.date.slice(5)}: <ThemeText bold color="#38bdf8">{day.rawType}</ThemeText> ({safeFormatHours(day.hours)})
                                        </ThemeText>
                                      </View>
                                    ))}
                                  </View>
                                )}
                              </View>
                            );
                          })}
                        </View>
                      </View>
                    ) : (
                      <View style={{ paddingVertical: 12, alignItems: 'center' }}>
                        <ThemeText variant="caption" color={COLORS.textSecondary}>この週に対象となる勤務を要しない時間はありません</ThemeText>
                      </View>
                    )}
                  </ThemeCard>
                )}

                {/* 月内 全週一覧テーブル形式カード */}
                <ThemeCard style={styles.weeklyTableCard}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <ThemeText bold style={{ fontSize: 13, color: 'white' }}>📋 {selectedWeeklyMonth}月 全週サマリー一覧</ThemeText>
                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>月またぎの週を含む全{weeklyFloorSummaryList.length}週</ThemeText>
                  </View>

                  {/* テーブルヘッダー */}
                  <View style={styles.tableHeaderRow}>
                    <View style={{ flex: 1.5 }}><ThemeText variant="caption" bold color={COLORS.textSecondary} style={{ fontSize: 11 }}>対象週</ThemeText></View>
                    <View style={{ flex: 1, alignItems: 'center' }}><ThemeText variant="caption" bold color="#38bdf8" style={{ fontSize: 11 }}>2F 合計</ThemeText></View>
                    <View style={{ flex: 1, alignItems: 'center' }}><ThemeText variant="caption" bold color="#f59e0b" style={{ fontSize: 11 }}>4F 合計</ThemeText></View>
                    <View style={{ flex: 1, alignItems: 'flex-end' }}><ThemeText variant="caption" bold color="#34d399" style={{ fontSize: 11 }}>週全体合計</ThemeText></View>
                  </View>

                  {/* 各週の行 */}
                  {weeklyFloorSummaryList.map(week => {
                    const isSelected = currentWeek?.weekIndex === week.weekIndex;
                    return (
                      <TouchableOpacity 
                        key={`week_row_${week.weekIndex}`}
                        activeOpacity={0.7}
                        onPress={() => setSelectedWeekIndex(week.weekIndex)}
                        style={[styles.tableDataRow, isSelected && styles.tableDataRowSelected]}
                      >
                        <View style={{ flex: 1.5 }}>
                          <ThemeText bold={isSelected} style={{ fontSize: 12, color: isSelected ? '#38bdf8' : 'white' }}>
                            第{week.weekIndex}週 ({week.label})
                          </ThemeText>
                        </View>
                        <View style={{ flex: 1, alignItems: 'center' }}>
                          <ThemeText bold={isSelected} style={{ fontSize: 12, color: '#38bdf8' }}>
                            {week.floor2TotalStr}
                          </ThemeText>
                        </View>
                        <View style={{ flex: 1, alignItems: 'center' }}>
                          <ThemeText bold={isSelected} style={{ fontSize: 12, color: '#f59e0b' }}>
                            {week.floor4TotalStr}
                          </ThemeText>
                        </View>
                        <View style={{ flex: 1, alignItems: 'flex-end' }}>
                          <ThemeText bold={isSelected} style={{ fontSize: 12, color: '#34d399' }}>
                            {week.weekTotalStr}
                          </ThemeText>
                        </View>
                      </TouchableOpacity>
                    );
                  })}

                  {/* 合計行 */}
                  <View style={styles.tableTotalRow}>
                    <View style={{ flex: 1.5 }}>
                      <ThemeText bold style={{ fontSize: 12, color: 'white' }}>月間合計</ThemeText>
                    </View>
                    <View style={{ flex: 1, alignItems: 'center' }}>
                      <ThemeText bold style={{ fontSize: 13, color: '#38bdf8' }}>{monthlyFloorTotals.floor2TotalStr}</ThemeText>
                    </View>
                    <View style={{ flex: 1, alignItems: 'center' }}>
                      <ThemeText bold style={{ fontSize: 13, color: '#f59e0b' }}>{monthlyFloorTotals.floor4TotalStr}</ThemeText>
                    </View>
                    <View style={{ flex: 1, alignItems: 'flex-end' }}>
                      <ThemeText bold style={{ fontSize: 13, color: '#34d399' }}>{monthlyFloorTotals.overallTotalStr}</ThemeText>
                    </View>
                  </View>
                </ThemeCard>
              </View>

              {/* 🕒 管理者専用: 月別「勤務を要しない時間」集計一覧（時間換算表示） */}
              <View style={{ marginTop: 24 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Clock size={20} color="#38bdf8" />
                    <ThemeText bold variant="h2">🕒 勤務を要しない時間 集計</ThemeText>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    {Platform.OS === 'web' && (
                      <TouchableOpacity 
                        style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.12)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}
                        onPress={handlePrintNonWorkingHoursReport}
                      >
                        <Printer size={14} color="#38bdf8" />
                        <ThemeText variant="caption" bold color="#38bdf8" style={{ marginLeft: 4 }}>A4印刷</ThemeText>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity 
                      style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.15)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 }}
                      onPress={() => setShowNonWorkingHoursModal(true)}
                    >
                      <ThemeText variant="caption" bold color="#38bdf8">全体集計表</ThemeText>
                      <ChevronRight size={14} color="#38bdf8" style={{ marginLeft: 2 }} />
                    </TouchableOpacity>
                  </View>
                </View>

                {/* 月選択セレクタ ＆ サマリーカード */}
                <ThemeCard style={styles.exemptSummaryCard}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                    <TouchableOpacity onPress={handlePrevExemptMonth} style={styles.monthNavBtn}>
                      <ChevronLeft size={18} color="#38bdf8" />
                      <ThemeText variant="caption" bold color="#38bdf8">前月</ThemeText>
                    </TouchableOpacity>
                    <View style={{ alignItems: 'center' }}>
                      <ThemeText bold variant="h2" color="#38bdf8">{selectedExemptYear}年 {selectedExemptMonth}月</ThemeText>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, marginTop: 2 }}>月次実績・時間換算集計（管理者専用）</ThemeText>
                    </View>
                    <TouchableOpacity onPress={handleNextExemptMonth} style={styles.monthNavBtn}>
                      <ThemeText variant="caption" bold color="#38bdf8">翌月</ThemeText>
                      <ChevronRight size={18} color="#38bdf8" />
                    </TouchableOpacity>
                  </View>

                  {/* サマリー3項目 */}
                  <View style={styles.exemptSummaryGrid}>
                    <View style={[styles.exemptSummaryCell, { borderRightWidth: 1, borderRightColor: 'rgba(255, 255, 255, 0.06)' }]}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11 }}>全体合計時間</ThemeText>
                      <ThemeText bold style={{ fontSize: 18, color: '#38bdf8', marginTop: 3 }}>{nonWorkingHoursSummary.totalHoursStr}</ThemeText>
                    </View>
                    <View style={[styles.exemptSummaryCell, { borderRightWidth: 1, borderRightColor: 'rgba(255, 255, 255, 0.06)' }]}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11 }}>対象職員</ThemeText>
                      <ThemeText bold style={{ fontSize: 18, color: 'white', marginTop: 3 }}>{nonWorkingHoursSummary.staffCount}名</ThemeText>
                      <ThemeText variant="caption" style={{ fontSize: 10, color: COLORS.textSecondary }}>(取得者: {nonWorkingHoursSummary.staffWithHoursCount}名)</ThemeText>
                    </View>
                    <View style={styles.exemptSummaryCell}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11 }}>1人平均</ThemeText>
                      <ThemeText bold style={{ fontSize: 18, color: '#34d399', marginTop: 3 }}>{nonWorkingHoursSummary.avgHoursStr}</ThemeText>
                    </View>
                  </View>
                </ThemeCard>

                {/* フィルター＆ソートコントロール */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <TouchableOpacity 
                      style={[styles.filterChipSmall, nonWorkingHoursSort === 'hours_desc' && styles.filterChipSmallActive]}
                      onPress={() => setNonWorkingHoursSort('hours_desc')}
                    >
                      <ThemeText variant="caption" bold={nonWorkingHoursSort === 'hours_desc'} color={nonWorkingHoursSort === 'hours_desc' ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>多い順</ThemeText>
                    </TouchableOpacity>
                    <TouchableOpacity 
                      style={[styles.filterChipSmall, nonWorkingHoursSort === 'hours_asc' && styles.filterChipSmallActive]}
                      onPress={() => setNonWorkingHoursSort('hours_asc')}
                    >
                      <ThemeText variant="caption" bold={nonWorkingHoursSort === 'hours_asc'} color={nonWorkingHoursSort === 'hours_asc' ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>少ない順</ThemeText>
                    </TouchableOpacity>
                    <TouchableOpacity 
                      style={[styles.filterChipSmall, nonWorkingHoursSort === 'name' && styles.filterChipSmallActive]}
                      onPress={() => setNonWorkingHoursSort('name')}
                    >
                      <ThemeText variant="caption" bold={nonWorkingHoursSort === 'name'} color={nonWorkingHoursSort === 'name' ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>氏名順</ThemeText>
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity 
                    style={[styles.filterChipSmall, showOnlyWithHours && styles.filterChipSmallActive]}
                    onPress={() => setShowOnlyWithHours(prev => !prev)}
                  >
                    <ThemeText variant="caption" bold={showOnlyWithHours} color={showOnlyWithHours ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>
                      {showOnlyWithHours ? '取得者のみ' : '全員表示'}
                    </ThemeText>
                  </TouchableOpacity>
                </View>

                {/* スタッフ別カード一覧 */}
                <View style={{ gap: 8 }}>
                  {displayedNonWorkingHoursList.map(item => {
                    const isExpanded = expandedStaffId === (item.staff.id || item.staff.name);
                    const b = item.breakdown;
                    const empLabel = item.isFiscalYear ? '会計年度' : '常勤';
                    const empColor = item.isFiscalYear ? '#f59e0b' : '#38bdf8';

                    return (
                      <ThemeCard key={`exempt_card_${item.staff.id || item.staff.email || item.staff.name}`} style={styles.exemptStaffCard}>
                        <TouchableOpacity 
                          activeOpacity={0.7} 
                          onPress={() => setExpandedStaffId(isExpanded ? null : (item.staff.id || item.staff.name))}
                        >
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                            <View style={{ flex: 1, paddingRight: 8 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                <ThemeText bold style={{ fontSize: 15 }}>{item.staff.name}</ThemeText>
                                <View style={{ backgroundColor: 'rgba(255,255,255,0.06)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>{item.staff.jobType || item.staff.profession || '-'}</ThemeText>
                                </View>
                                <View style={{ backgroundColor: `${empColor}15`, borderColor: `${empColor}40`, borderWidth: 1, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                  <ThemeText variant="caption" bold color={empColor} style={{ fontSize: 10 }}>{empLabel}</ThemeText>
                                </View>
                              </View>
                              <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 4, fontSize: 11 }}>
                                所属: {item.staff.placement || item.staff.department || '未設定'}
                              </ThemeText>
                            </View>

                            <View style={{ alignItems: 'flex-end', gap: 4 }}>
                              <View style={[styles.rateBadge, { 
                                backgroundColor: item.totalHours > 0 ? 'rgba(56, 189, 248, 0.15)' : 'rgba(255, 255, 255, 0.04)', 
                                borderColor: item.totalHours > 0 ? '#38bdf8' : 'rgba(255, 255, 255, 0.08)' 
                              }]}>
                                <ThemeText bold color={item.totalHours > 0 ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 13 }}>
                                  勤務を要しない時間: {item.totalHoursStr}
                                </ThemeText>
                              </View>
                              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>
                                  {isExpanded ? '内訳を閉じる' : '内訳を表示'}
                                </ThemeText>
                                {isExpanded ? <ChevronUp size={12} color={COLORS.textSecondary} style={{ marginLeft: 2 }} /> : <ChevronDown size={12} color={COLORS.textSecondary} style={{ marginLeft: 2 }} />}
                              </View>
                            </View>
                          </View>
                        </TouchableOpacity>

                        {/* 展開時の内訳バッジ一覧 */}
                        {isExpanded && (
                          <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.06)' }}>
                            <ThemeText variant="caption" bold color={COLORS.textSecondary} style={{ marginBottom: 6, fontSize: 10 }}>
                              【{selectedExemptMonth}月の種別内訳詳細】
                            </ThemeText>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                              {b.annualLeaveHours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#34d399">年休: <ThemeText bold color="#34d399">{safeFormatHours(b.annualLeaveHours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.specialLeaveHours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">特休: <ThemeText bold color="#38bdf8">{safeFormatHours(b.specialLeaveHours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.hourlyLeaveHours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#a855f7">時間休: <ThemeText bold color="#a855f7">{safeFormatHours(b.hourlyLeaveHours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.summerLeaveHours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#ca8a04">夏季休暇: <ThemeText bold color="#ca8a04">{safeFormatHours(b.summerLeaveHours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.furikae775Hours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">振替7.75: <ThemeText bold color="#38bdf8">{safeFormatHours(b.furikae775Hours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.furikae75Hours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">振替7.5: <ThemeText bold color="#38bdf8">{safeFormatHours(b.furikae75Hours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.furikae4Hours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">振替4: <ThemeText bold color="#38bdf8">{safeFormatHours(b.furikae4Hours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.furikae375Hours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">振替3.75: <ThemeText bold color="#38bdf8">{safeFormatHours(b.furikae375Hours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.furikae35Hours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">振替3.5: <ThemeText bold color="#38bdf8">{safeFormatHours(b.furikae35Hours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.furikaeHourlyHours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">振替+時間休: <ThemeText bold color="#38bdf8">{safeFormatHours(b.furikaeHourlyHours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.specialHourlyHours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#38bdf8">特休+時間休: <ThemeText bold color="#38bdf8">{safeFormatHours(b.specialHourlyHours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {b.weekdayTripHours > 0 && (
                                <View style={styles.breakdownChip}>
                                  <ThemeText variant="caption" color="#2563eb">平日出張: <ThemeText bold color="#2563eb">{safeFormatHours(b.weekdayTripHours)}</ThemeText></ThemeText>
                                </View>
                              )}
                              {item.totalHours === 0 && (
                                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, fontStyle: 'italic' }}>
                                  今月の対象休暇・申請はありません
                                </ThemeText>
                              )}
                            </View>
                          </View>
                        )}
                      </ThemeCard>
                    );
                  })}
                </View>
              </View>

              {/* 📊 管理者専用: 全職員の年休取得率一覧（インライン表示） */}
              <View style={{ marginTop: 24 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <BarChart2 size={20} color="#34d399" />
                    <ThemeText bold variant="h2">📊 年休取得率 集計一覧 ({leaveCalendarYear}年 / {leaveFiscalStartYear}年度)</ThemeText>
                  </View>
                  <TouchableOpacity 
                    style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(52, 211, 153, 0.15)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 }}
                    onPress={() => setShowLeaveStatsModal(true)}
                  >
                    <ThemeText variant="caption" bold color="#34d399">全体集計表・印刷</ThemeText>
                    <ChevronRight size={14} color="#34d399" style={{ marginLeft: 2 }} />
                  </TouchableOpacity>
                </View>
                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 10, fontSize: 11 }}>
                  正職員: {leaveCalendarYear}年1月1日〜12月31日 ／ 会計年度職員: {leaveFiscalStartYear}年4月1日〜{leaveFiscalStartYear + 1}年3月31日
                </ThemeText>
                
                <View style={{ gap: 8 }}>
                  {staffLeaveStatsList.map(item => {
                    const barWidth = Math.min(100, Math.max(0, item.ratePercent));
                    return (
                      <ThemeCard key={`card_${item.staff.id || item.staff.email || item.staff.name}`} style={styles.leaveStaffCard}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                          <View style={{ flex: 1, paddingRight: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                              <ThemeText bold style={{ fontSize: 15 }}>{item.staff.name}</ThemeText>
                              <View style={{ backgroundColor: 'rgba(255,255,255,0.06)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>{item.staff.jobType || item.staff.profession || '-'}</ThemeText>
                              </View>
                              {item.staff.placement ? (
                                <View style={{ backgroundColor: 'rgba(255,255,255,0.04)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>{item.staff.placement}</ThemeText>
                                </View>
                              ) : null}
                              {item.isFiscalYear && (
                                <View style={{ backgroundColor: 'rgba(245, 158, 11, 0.14)', borderColor: 'rgba(245, 158, 11, 0.4)', borderWidth: 1, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 }}>
                                  <ThemeText variant="caption" bold color="#f59e0b" style={{ fontSize: 9 }}>会計年度 (4/1〜翌3/31)</ThemeText>
                                </View>
                              )}
                            </View>
                            <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 4, fontSize: 11 }}>
                              {item.displayText}
                            </ThemeText>
                          </View>
                          
                          <View style={{ alignItems: 'flex-end', gap: 4 }}>
                            <View style={[styles.rateBadge, { backgroundColor: `${item.statusColor}20`, borderColor: item.statusColor }]}>
                              <ThemeText bold color={item.statusColor} style={{ fontSize: 12 }}>
                                {item.rateStr}
                              </ThemeText>
                            </View>
                            <ThemeText bold color={item.mStatus.isCompleted ? '#10b981' : '#f59e0b'} style={{ fontSize: 10 }}>
                              {item.mStatus.isCompleted ? '5日達成済' : item.mStatus.displayText}
                            </ThemeText>
                          </View>
                        </View>

                        {/* プログレスバー */}
                        <View style={styles.leaveProgressBarTrack}>
                          <View style={[styles.leaveProgressBarFill, { width: `${barWidth}%`, backgroundColor: item.statusColor }]} />
                        </View>
                      </ThemeCard>
                    );
                  })}
                </View>
              </View>
            </View>
          ) : null}
          <TouchableOpacity style={styles.logoutBtn} onPress={onLogout}><LogOut size={20} color="#ef4444" /><ThemeText bold color="#ef4444" style={{ marginLeft: 10 }}>アプリからログアウト</ThemeText></TouchableOpacity>
        </View>
      </ScrollView>

      {/* 年休取得率 集計表モーダル */}
      <Modal visible={showLeaveStatsModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.statsModalBox}>
            <View style={styles.pickerHeader}>
              <View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <BarChart2 size={22} color="#34d399" />
                  <ThemeText variant="h2">職員 年休取得率 集計表</ThemeText>
                </View>
                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 2 }}>
                  正職員: {leaveCalendarYear}年1月1日〜12月31日 ／ 会計年度: {leaveFiscalStartYear}年4月1日〜{leaveFiscalStartYear + 1}年3月31日
                </ThemeText>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                {Platform.OS === 'web' && (
                  <TouchableOpacity onPress={handlePrintLeaveStatsReport} style={styles.iconBtn}>
                    <Printer size={20} color="#34d399" />
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => setShowLeaveStatsModal(false)}>
                  <X size={24} color={COLORS.textSecondary} />
                </TouchableOpacity>
              </View>
            </View>

            {/* ソートボタン */}
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 16 }}>
              <TouchableOpacity 
                style={[styles.filterChip, leaveStatsSort === 'rate_asc' && styles.filterChipActive]}
                onPress={() => setLeaveStatsSort('rate_asc')}
              >
                <ThemeText variant="caption" bold={leaveStatsSort === 'rate_asc'} color={leaveStatsSort === 'rate_asc' ? '#34d399' : COLORS.textSecondary}>取得率が低い順</ThemeText>
              </TouchableOpacity>
              <TouchableOpacity 
                style={[styles.filterChip, leaveStatsSort === 'rate_desc' && styles.filterChipActive]}
                onPress={() => setLeaveStatsSort('rate_desc')}
              >
                <ThemeText variant="caption" bold={leaveStatsSort === 'rate_desc'} color={leaveStatsSort === 'rate_desc' ? '#34d399' : COLORS.textSecondary}>取得率が高い順</ThemeText>
              </TouchableOpacity>
              <TouchableOpacity 
                style={[styles.filterChip, leaveStatsSort === 'name' && styles.filterChipActive]}
                onPress={() => setLeaveStatsSort('name')}
              >
                <ThemeText variant="caption" bold={leaveStatsSort === 'name'} color={leaveStatsSort === 'name' ? '#34d399' : COLORS.textSecondary}>氏名順</ThemeText>
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 20 }}>
              <View style={{ gap: 8 }}>
                {[...staffLeaveStatsList].sort((a, b) => {
                  if (leaveStatsSort === 'rate_asc') return a.ratePercent - b.ratePercent;
                  if (leaveStatsSort === 'rate_desc') return b.ratePercent - a.ratePercent;
                  return (a.staff.name || '').localeCompare(b.staff.name || '');
                }).map(item => {
                  const barWidth = Math.min(100, Math.max(0, item.ratePercent));
                  return (
                    <View key={`modal_${item.staff.id || item.staff.email || item.staff.name}`} style={styles.modalStaffRow}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                          <ThemeText bold style={{ fontSize: 15 }}>{item.staff.name}</ThemeText>
                          <ThemeText variant="caption" color={COLORS.textSecondary}>{item.staff.jobType || item.staff.profession || ''} / {item.staff.placement || ''}</ThemeText>
                          {item.isFiscalYear && (
                            <View style={{ backgroundColor: 'rgba(245, 158, 11, 0.14)', borderColor: 'rgba(245, 158, 11, 0.4)', borderWidth: 1, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4 }}>
                              <ThemeText variant="caption" bold color="#f59e0b" style={{ fontSize: 9 }}>会計年度 (4/1〜翌3/31)</ThemeText>
                            </View>
                          )}
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <View style={[styles.rateBadge, { backgroundColor: `${item.statusColor}20`, borderColor: item.statusColor }]}>
                            <ThemeText bold color={item.statusColor} style={{ fontSize: 11 }}>{item.rateStr}</ThemeText>
                          </View>
                        </View>
                      </View>
                      
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11 }}>
                          付与: <ThemeText bold color="white">{item.grantDays}日</ThemeText> | 取得: <ThemeText bold color="#38bdf8">{item.usedDays}日</ThemeText> | 残: <ThemeText bold color="#a855f7">{item.formattedRemStr}</ThemeText>
                        </ThemeText>
                        <ThemeText variant="caption" bold color={item.mStatus.isCompleted ? '#10b981' : '#f59e0b'} style={{ fontSize: 11 }}>
                          {item.mStatus.isCompleted ? '5日達成済' : item.mStatus.displayText}
                        </ThemeText>
                      </View>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginBottom: 6 }}>
                        付与内訳: {item.grantBreakdownText}
                      </ThemeText>

                      <View style={styles.leaveProgressBarTrack}>
                        <View style={[styles.leaveProgressBarFill, { width: `${barWidth}%`, backgroundColor: item.statusColor }]} />
                      </View>
                    </View>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* 🕒 月別「勤務を要しない時間」集計表モーダル */}
      <Modal visible={showNonWorkingHoursModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.statsModalBox}>
            <View style={styles.pickerHeader}>
              <View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Clock size={22} color="#38bdf8" />
                  <ThemeText variant="h2">勤務を要しない時間 集計表</ThemeText>
                </View>
                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 2 }}>
                  {selectedExemptYear}年{selectedExemptMonth}月（管理者専用・全職員一覧）
                </ThemeText>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                {Platform.OS === 'web' && (
                  <TouchableOpacity onPress={handlePrintNonWorkingHoursReport} style={styles.iconBtn}>
                    <Printer size={20} color="#38bdf8" />
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => setShowNonWorkingHoursModal(false)}>
                  <X size={24} color={COLORS.textSecondary} />
                </TouchableOpacity>
              </View>
            </View>

            {/* 月選択＆サマリー */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, backgroundColor: 'rgba(255,255,255,0.02)', padding: 10, borderRadius: 12 }}>
              <TouchableOpacity onPress={handlePrevExemptMonth} style={styles.monthNavBtn}>
                <ChevronLeft size={16} color="#38bdf8" />
                <ThemeText variant="caption" bold color="#38bdf8">前月</ThemeText>
              </TouchableOpacity>
              <View style={{ alignItems: 'center' }}>
                <ThemeText bold color="#38bdf8" style={{ fontSize: 16 }}>{selectedExemptYear}年 {selectedExemptMonth}月</ThemeText>
                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10 }}>合計: <ThemeText bold color="#38bdf8">{nonWorkingHoursSummary.totalHoursStr}</ThemeText> | 平均: <ThemeText bold color="#34d399">{nonWorkingHoursSummary.avgHoursStr}</ThemeText></ThemeText>
              </View>
              <TouchableOpacity onPress={handleNextExemptMonth} style={styles.monthNavBtn}>
                <ThemeText variant="caption" bold color="#38bdf8">翌月</ThemeText>
                <ChevronRight size={16} color="#38bdf8" />
              </TouchableOpacity>
            </View>

            {/* ソート＆フィルターボタン */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <TouchableOpacity 
                  style={[styles.filterChipSmall, nonWorkingHoursSort === 'hours_desc' && styles.filterChipSmallActive]}
                  onPress={() => setNonWorkingHoursSort('hours_desc')}
                >
                  <ThemeText variant="caption" bold={nonWorkingHoursSort === 'hours_desc'} color={nonWorkingHoursSort === 'hours_desc' ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>多い順</ThemeText>
                </TouchableOpacity>
                <TouchableOpacity 
                  style={[styles.filterChipSmall, nonWorkingHoursSort === 'hours_asc' && styles.filterChipSmallActive]}
                  onPress={() => setNonWorkingHoursSort('hours_asc')}
                >
                  <ThemeText variant="caption" bold={nonWorkingHoursSort === 'hours_asc'} color={nonWorkingHoursSort === 'hours_asc' ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>少ない順</ThemeText>
                </TouchableOpacity>
                <TouchableOpacity 
                  style={[styles.filterChipSmall, nonWorkingHoursSort === 'name' && styles.filterChipSmallActive]}
                  onPress={() => setNonWorkingHoursSort('name')}
                >
                  <ThemeText variant="caption" bold={nonWorkingHoursSort === 'name'} color={nonWorkingHoursSort === 'name' ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>氏名順</ThemeText>
                </TouchableOpacity>
              </View>

              <TouchableOpacity 
                style={[styles.filterChipSmall, showOnlyWithHours && styles.filterChipSmallActive]}
                onPress={() => setShowOnlyWithHours(prev => !prev)}
              >
                <ThemeText variant="caption" bold={showOnlyWithHours} color={showOnlyWithHours ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 11 }}>
                  {showOnlyWithHours ? '取得者のみ' : '全員表示'}
                </ThemeText>
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 20 }}>
              <View style={{ gap: 8 }}>
                {displayedNonWorkingHoursList.map(item => {
                  const b = item.breakdown;
                  const empLabel = item.isFiscalYear ? '会計年度' : '常勤';
                  const empColor = item.isFiscalYear ? '#f59e0b' : '#38bdf8';

                  return (
                    <View key={`modal_exempt_${item.staff.id || item.staff.email || item.staff.name}`} style={styles.modalStaffRow}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <ThemeText bold style={{ fontSize: 15 }}>{item.staff.name}</ThemeText>
                          <ThemeText variant="caption" color={COLORS.textSecondary}>{item.staff.jobType || item.staff.profession || ''} / {item.staff.placement || ''}</ThemeText>
                          <View style={{ backgroundColor: `${empColor}15`, borderColor: `${empColor}40`, borderWidth: 1, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4 }}>
                            <ThemeText variant="caption" bold color={empColor} style={{ fontSize: 9 }}>{empLabel}</ThemeText>
                          </View>
                        </View>
                        <View style={[styles.rateBadge, { 
                          backgroundColor: item.totalHours > 0 ? 'rgba(56, 189, 248, 0.15)' : 'rgba(255, 255, 255, 0.04)', 
                          borderColor: item.totalHours > 0 ? '#38bdf8' : 'rgba(255, 255, 255, 0.08)' 
                        }]}>
                          <ThemeText bold color={item.totalHours > 0 ? '#38bdf8' : COLORS.textSecondary} style={{ fontSize: 12 }}>
                            {item.totalHoursStr}
                          </ThemeText>
                        </View>
                      </View>
                      
                      {/* 内訳詳細タグ */}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 4 }}>
                        {b.annualLeaveHours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#34d399" style={{ fontSize: 10 }}>年休: {safeFormatHours(b.annualLeaveHours)}</ThemeText>
                          </View>
                        )}
                        {b.specialLeaveHours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>特休: {safeFormatHours(b.specialLeaveHours)}</ThemeText>
                          </View>
                        )}
                        {b.hourlyLeaveHours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#a855f7" style={{ fontSize: 10 }}>時間休: {safeFormatHours(b.hourlyLeaveHours)}</ThemeText>
                          </View>
                        )}
                        {b.summerLeaveHours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#ca8a04" style={{ fontSize: 10 }}>夏季: {safeFormatHours(b.summerLeaveHours)}</ThemeText>
                          </View>
                        )}
                        {b.furikae775Hours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>振7.75: {safeFormatHours(b.furikae775Hours)}</ThemeText>
                          </View>
                        )}
                        {b.furikae75Hours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>振7.5: {safeFormatHours(b.furikae75Hours)}</ThemeText>
                          </View>
                        )}
                        {b.furikae4Hours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>振4: {safeFormatHours(b.furikae4Hours)}</ThemeText>
                          </View>
                        )}
                        {b.furikae375Hours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>振3.75: {safeFormatHours(b.furikae375Hours)}</ThemeText>
                          </View>
                        )}
                        {b.furikae35Hours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>振3.5: {safeFormatHours(b.furikae35Hours)}</ThemeText>
                          </View>
                        )}
                        {b.furikaeHourlyHours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>振+時: {safeFormatHours(b.furikaeHourlyHours)}</ThemeText>
                          </View>
                        )}
                        {b.specialHourlyHours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#38bdf8" style={{ fontSize: 10 }}>特+時: {safeFormatHours(b.specialHourlyHours)}</ThemeText>
                          </View>
                        )}
                        {b.weekdayTripHours > 0 && (
                          <View style={styles.breakdownChip}>
                            <ThemeText variant="caption" color="#2563eb" style={{ fontSize: 10 }}>平日出張: {safeFormatHours(b.weekdayTripHours)}</ThemeText>
                          </View>
                        )}
                        {item.totalHours === 0 && (
                          <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, fontStyle: 'italic' }}>
                            取得時間なし
                          </ThemeText>
                        )}
                      </View>
                    </View>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* 🔄 ローテーション番号指定モーダル */}
      <Modal
        visible={!!numberPickerTargetStaff}
        transparent
        animationType="fade"
        onRequestClose={() => setNumberPickerTargetStaff(null)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setNumberPickerTargetStaff(null)}
        >
          <View style={styles.pickerContainer}>
            <View style={styles.pickerHeader}>
              <View>
                <ThemeText bold variant="h2">
                  ローテーション順番の番号指定
                </ThemeText>
                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 2 }}>
                  {numberPickerTargetStaff?.staff?.name || ''} さんの移動先番号を選択（現在: #{numberPickerTargetStaff?.currentOrder || '-'}）
                </ThemeText>
              </View>
              <TouchableOpacity onPress={() => setNumberPickerTargetStaff(null)}>
                <X size={24} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              {rotationTargetList.map((occupant, idx) => {
                const targetNum = idx + 1;
                const isCurrent = targetNum === numberPickerTargetStaff?.currentOrder;
                return (
                  <TouchableOpacity
                    key={`num_pick_${targetNum}`}
                    style={[styles.pickerItem, isCurrent && styles.pickerItemActive]}
                    onPress={() =>
                      handleChangeStaffRotationNumber(numberPickerTargetStaff?.staff, targetNum)
                    }
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <View
                        style={{
                          backgroundColor: isCurrent ? '#38bdf8' : 'rgba(56, 189, 248, 0.12)',
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 8,
                        }}
                      >
                        <ThemeText bold color={isCurrent ? '#0f172a' : '#38bdf8'} style={{ fontSize: 14 }}>
                          #{targetNum}
                        </ThemeText>
                      </View>
                      <ThemeText bold={isCurrent} color={isCurrent ? '#38bdf8' : 'white'} style={{ fontSize: 15 }}>
                        {isCurrent
                          ? `${occupant?.name}（現在の位置）`
                          : `${targetNum}番目へ移動（現在: ${occupant?.name}）`}
                      </ThemeText>
                    </View>
                    {isCurrent && <Check size={20} color="#38bdf8" />}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* 操作履歴（監査ログ）モーダル */}
      <AuditLogModal
        visible={showAuditLogModal}
        onClose={() => setShowAuditLogModal(false)}
      />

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
    paddingTop: 10, 
    width: '100%',
    alignItems: 'stretch',
    alignSelf: 'stretch'
  },
  itemRow: { flexDirection: 'row', alignItems: 'center', padding: 16, marginBottom: 12, backgroundColor: 'rgba(255,255,255,0.02)', borderRadius: 16, width: '100%' },
  approvalItem: { flexDirection: 'row', alignItems: 'center', padding: 12, marginBottom: 8, backgroundColor: 'rgba(255,255,255,0.03)', borderRadius: 12, borderLeftWidth: 3, borderLeftColor: '#ef4444', width: '100%' },
  miniApproveBtn: { width: 36, height: 36, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  iconCircle: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)', justifyContent: 'center', alignItems: 'center' },
  inlineBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.1)', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },

  staffAdminList: { marginBottom: 20, width: '100%' },
  staffAdminItem: { flexDirection: 'row', alignItems: 'center', padding: 12, marginBottom: 8, backgroundColor: 'rgba(255,255,255,0.015)', borderRadius: 12, width: '100%' },
  staffMiniEdit: { flexDirection: 'row', alignItems: 'center', padding: 8, backgroundColor: 'rgba(56, 189, 248, 0.1)', borderRadius: 8 },
  actionRow: { flexDirection: 'row', gap: 12, marginBottom: 20, width: '100%' },
  logoutBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 60, borderRadius: 16, marginTop: 20, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.05)', width: '100%' },
  dropdownBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 12, height: 52, paddingHorizontal: 16, width: '100%' },
  limitGrid: { flexDirection: 'row', gap: 12, width: '100%' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.85)', justifyContent: 'center', alignItems: 'center', width: '100%' },
  detailModal: { width: '90%', backgroundColor: '#0f172a', borderRadius: 24, padding: 24, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  modalInput: { backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 12, height: 52, paddingHorizontal: 16, color: 'white', fontSize: 16, marginBottom: 8, width: '100%' },
  cancelBtn: { flex: 1, height: 52, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.05)', justifyContent: 'center', alignItems: 'center' },
  confirmBtn: { flex: 1, height: 52, borderRadius: 12, backgroundColor: '#38bdf8', justifyContent: 'center', alignItems: 'center' },
  pickerContainer: { width: '90%', maxHeight: '70%', backgroundColor: '#0f172a', borderRadius: 24, padding: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  pickerHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)', width: '100%' },
  pickerItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.02)', width: '100%' },
  pickerItemActive: { backgroundColor: 'rgba(56, 189, 248, 0.05)' },

  // 年休取得率用スタイル
  leaveStaffCard: { padding: 14, marginBottom: 8, backgroundColor: 'rgba(255,255,255,0.02)', borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.04)', width: '100%' },
  leaveProgressBarTrack: { width: '100%', height: 6, backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 3, overflow: 'hidden', marginTop: 4 },
  leaveProgressBarFill: { height: '100%', borderRadius: 3 },
  rateBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, borderWidth: 1 },
  statsModalBox: { width: '92%', maxHeight: '85%', backgroundColor: '#0f172a', borderRadius: 24, padding: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  filterChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.04)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)' },
  filterChipActive: { backgroundColor: 'rgba(52, 211, 153, 0.15)', borderColor: '#34d399' },
  modalStaffRow: { padding: 12, backgroundColor: 'rgba(255,255,255,0.02)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.04)' },
  iconBtn: { width: 36, height: 36, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.05)', justifyContent: 'center', alignItems: 'center' },

  // 🕒 勤務を要しない時間用スタイル
  exemptSummaryCard: { padding: 14, marginBottom: 12, backgroundColor: 'rgba(56, 189, 248, 0.04)', borderColor: 'rgba(56, 189, 248, 0.15)', borderWidth: 1, borderRadius: 16, width: '100%' },
  exemptSummaryGrid: { flexDirection: 'row', justifyContent: 'space-between', backgroundColor: 'rgba(255, 255, 255, 0.03)', borderRadius: 12, padding: 12 },
  exemptSummaryCell: { flex: 1, alignItems: 'center' },
  monthNavBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.1)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, gap: 2 },
  filterChipSmall: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.04)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)' },
  filterChipSmallActive: { backgroundColor: 'rgba(56, 189, 248, 0.15)', borderColor: '#38bdf8' },
  exemptStaffCard: { padding: 14, marginBottom: 8, backgroundColor: 'rgba(255,255,255,0.02)', borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.04)', width: '100%' },
  breakdownChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: 'rgba(255, 255, 255, 0.04)', borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.08)' },

  // 🏢 週別フロア別集計用スタイル
  weeklySummaryCard: { padding: 14, marginBottom: 12, backgroundColor: 'rgba(56, 189, 248, 0.04)', borderColor: 'rgba(56, 189, 248, 0.15)', borderWidth: 1, borderRadius: 16, width: '100%' },
  currentWeekCard: { padding: 14, marginBottom: 12, backgroundColor: 'rgba(255, 255, 255, 0.02)', borderColor: 'rgba(255, 255, 255, 0.08)', borderWidth: 1, borderRadius: 16, width: '100%' },
  weekNavBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.12)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, gap: 4 },
  weekHoursRow: { flexDirection: 'row', gap: 8, marginTop: 6, width: '100%' },
  weekHourBox: { flex: 1, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 6, borderRadius: 12, borderWidth: 1 },
  weeklyStaffItem: { padding: 10, backgroundColor: 'rgba(255, 255, 255, 0.02)', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.04)' },
  categoryBadge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: 'rgba(56, 189, 248, 0.12)', borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.25)' },
  weeklyTableCard: { padding: 14, marginBottom: 12, backgroundColor: 'rgba(255, 255, 255, 0.02)', borderColor: 'rgba(255, 255, 255, 0.06)', borderWidth: 1, borderRadius: 16, width: '100%' },
  tableHeaderRow: { flexDirection: 'row', paddingVertical: 8, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: 'rgba(255, 255, 255, 0.08)', alignItems: 'center' },
  tableDataRow: { flexDirection: 'row', paddingVertical: 10, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: 'rgba(255, 255, 255, 0.04)', alignItems: 'center' },
  tableDataRowSelected: { backgroundColor: 'rgba(56, 189, 248, 0.08)', borderRadius: 8 },
  tableTotalRow: { flexDirection: 'row', paddingVertical: 10, paddingHorizontal: 6, borderTopWidth: 1.5, borderTopColor: 'rgba(255, 255, 255, 0.15)', backgroundColor: 'rgba(255, 255, 255, 0.03)', alignItems: 'center', marginTop: 4, borderRadius: 8 },

  // 🔄 休日出勤ローテーション順番管理用スタイル
  rotationSectionCard: { padding: 14, marginBottom: 12, backgroundColor: 'rgba(255, 255, 255, 0.02)', borderColor: 'rgba(56, 189, 248, 0.18)', borderWidth: 1, borderRadius: 16, width: '100%' },
  rotationSyncBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.14)', borderColor: 'rgba(56, 189, 248, 0.35)', borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  rotationStaffLinkBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(52, 211, 153, 0.12)', borderColor: 'rgba(52, 211, 153, 0.35)', borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  rotationMsgBanner: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, marginBottom: 10, alignItems: 'center' },
  rotationRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, backgroundColor: 'rgba(255, 255, 255, 0.025)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.06)' },
  rotationNumberBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, minWidth: 52, height: 34, paddingHorizontal: 8, borderRadius: 8, backgroundColor: 'rgba(56, 189, 248, 0.14)', borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.35)' },
  rotationMetaChip: { backgroundColor: 'rgba(255, 255, 255, 0.05)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  rotationStatusBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, borderWidth: 1 },
  rotationArrowBtn: { width: 34, height: 34, borderRadius: 8, backgroundColor: 'rgba(56, 189, 248, 0.1)', borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.25)', justifyContent: 'center', alignItems: 'center' },
  rotationExcludedRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 10, backgroundColor: 'rgba(255, 255, 255, 0.015)', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.04)' },
  rotationExcludedBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: 'rgba(148, 163, 184, 0.12)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.25)' },

  // ⚡ シフト自動割り当て＆必要人数設定 統合カード用スタイル
  unifiedAssignCard: { padding: 16, marginBottom: 12, backgroundColor: 'rgba(56, 189, 248, 0.04)', borderColor: 'rgba(56, 189, 248, 0.22)', borderWidth: 1, borderRadius: 16, width: '100%' },
  unifiedMonthSelector: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 14, marginBottom: 14, borderBottomWidth: 1, borderBottomColor: 'rgba(255, 255, 255, 0.08)' },
  threeColLimitGrid: { flexDirection: 'row', gap: 10, width: '100%', alignItems: 'flex-start' },
  unifiedAssignFooter: { paddingTop: 14, borderTopWidth: 1, borderTopColor: 'rgba(255, 255, 255, 0.08)' },
  unifiedExecuteBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#0284c7', height: 48, borderRadius: 12, paddingHorizontal: 16 },
  unifiedUndoBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(239, 68, 68, 0.12)', borderColor: 'rgba(239, 68, 68, 0.35)', borderWidth: 1, height: 48, borderRadius: 12, paddingHorizontal: 16 }
});
