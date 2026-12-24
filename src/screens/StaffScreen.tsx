import React, { useState, useMemo, useEffect } from 'react';
import { StyleSheet, View, ScrollView, TouchableOpacity, Modal, ActivityIndicator, Alert, TextInput, SafeAreaView, Platform, Text, Button } from 'react-native';
import { ThemeText } from '../components/ThemeText';
import { ThemeCard } from '../components/ThemeCard';
import { COLORS, SPACING, BORDER_RADIUS } from '../theme/theme';
import { 
  ChevronLeft, ChevronRight, Calendar, User, 
  Check, X, Clock, MapPin, Briefcase, Settings, Shield, Printer, Plus, Pencil, LogOut,
  UserPlus, Key, Trash2, Eye, EyeOff, Lock, AlertTriangle, UserX, UserCheck, ShieldAlert
} from 'lucide-react-native';
import { getMonthInfo, getDayType, isHoliday, getDateStr, normalizeDateStr } from '../utils/dateUtils';
import {
  normalizeName,
  getStaffHireDate,
  getStaffShowBeforeHire,
  isDateBeforeHire,
  isMonthEntirelyBeforeHire,
  getPreHireBadgeLabel,
  formatHireDateSlash,
  getStaffRotationStartDate,
  getStaffRotationEndDate,
  getStaffNextPlacement,
  formatRotationStartDateSlash,
  formatRotationEndDateSlash,
  isStaffBaseRotationTarget,
} from '../utils/staffUtils';
import { cloudStorage } from '../utils/cloudStorage';
import { supabase } from '../utils/supabase';
import {
  calculateRemainingLeaveHours,
  formatRemainingLeave,
  calculateUsedLeaveHours,
  calculateMandatoryLeaveStatus,
  calculateAutoGrantedLeaveDays,
  calculateLeaveSummaryForPeriod,
  getStaffBaseInitialLeaveDays,
  getStaffLeaveGrantOverrides,
  normalizeLeaveGrantOverrides,
  formatAutoGrantBreakdown,
  AutoGrantedLeaveResult,
} from '../utils/leaveUtils';
import { createStaffApi, updateStaffInfoApi, updateStaffPasswordApi, deleteStaffApi, directStaffDbUpdate } from '../utils/adminStaffApi';
import { recordAuditLog } from '../utils/auditLogger';
import { checkIsAdmin } from '../utils/authUtils';
import * as Print from 'expo-print';
import { StaffCalendarModal, normalizeStaffKey, getReqHours } from '../components/StaffCalendarModal';
import {
  ScheduleIndex,
  createScheduleIndex,
  resolveStaffDaySchedule,
} from '../utils/scheduleResolver';

interface StaffScreenProps {
  staffList: any[];
  setStaffList: (staff: any[] | ((prev: any[]) => any[])) => void;
  requests: any[];
  setRequests: (requests: any[] | ((prev: any[]) => any[])) => void;
  profile: any;
  isAdminAuthenticated: boolean;
  isPrivileged?: boolean;
  onDeleteRequest?: (id: string) => void;
  initialWard?: string;
  currentDate: Date;
  setCurrentDate: (d: Date | ((prev: Date) => Date)) => void;
  onForceCloudSync?: () => Promise<boolean>;
  onLogout?: () => void;
  fetchShifts?: () => Promise<void>;
  shifts?: any[];
  setShifts?: (shifts: any[] | ((prev: any[]) => any[])) => void;
  upsertLocalShifts?: (items: any[]) => void;
  removeLocalShifts?: (criteria: { id?: string; staffId?: string; staffName?: string; date?: string }[]) => void;
}

interface MonthDay {
  day: number;
  dateStr: string;
  isH?: boolean;
  empty: boolean;
}

export const buildRequestMap = (
  requests: any[],
  shifts?: any[],
  staffList?: any[]
): Map<string, Map<string, any>> => {
  return createScheduleIndex(requests, shifts, staffList).byDate;
};

export const calculateMonthlyStats = (
  staff: any,
  activeDate: Date,
  scheduleIndex: ScheduleIndex
) => {
  if (!staff) return { workDays: 0, holidayWorkDays: 0, leaveHours: '0.00' };
  const year = activeDate.getFullYear();
  const month = activeDate.getMonth();
  const daysInMonthCount = new Date(year, month + 1, 0).getDate();

  let workDays = 0, holidayWorkDays = 0, leaveHours = 0;

  for (let day = 1; day <= daysInMonthCount; day++) {
    const date = new Date(year, month, day);
    const resolved = resolveStaffDaySchedule(staff, date, scheduleIndex);
    if (resolved.isBeforeHire || isDateBeforeHire(staff, resolved.dateStr)) continue;
    const rType = resolved.type;
    const req = resolved.record;

    if (resolved.category === 'working') {
      if (resolved.isHolidayWork) holidayWorkDays++;
      else workDays++;
    }

    if (!req) continue;

    if (rType === '振替＋時間休') {
      const hr = Number(req.details?.hourlyHours ?? (req.hours ? Math.max(0, req.hours - 4) : 0));
      if (!isNaN(hr) && hr > 0) leaveHours += hr;
      continue;
    }

    if (rType.includes('振替') || rType.includes('振休') || rType.startsWith('振') || rType === '公休') {
      continue;
    }

    const holidayTypes = [
      '年休', '有給休暇', '有休', '夏季休暇', '夏期休暇', '夏休',
      '特休', '時間休', '時間給', '時間給2', '午前休', '午後休',
      '年給', '有給', '特休＋時間休',
    ];
    if (holidayTypes.includes(rType)) {
      leaveHours += resolved.hours;
    }
  }
  return { workDays, holidayWorkDays, leaveHours: leaveHours.toFixed(2) };
};

const normalize = normalizeStaffKey;

export const StaffScreen: React.FC<StaffScreenProps> = (props) => {
  const { 
    staffList, setStaffList, 
    requests, setRequests, onDeleteRequest, isPrivileged, profile, 
    currentDate, setCurrentDate,
    fetchShifts, shifts, setShifts, upsertLocalShifts, removeLocalShifts
  } = props;

  const [selectedStaff, setSelectedStaff] = useState<any>(null);
  const [isCalendarModalVisible, setIsCalendarModalVisible] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const activeDate = currentDate || new Date();
  const setActiveDate = setCurrentDate;

  const isUserAdmin = checkIsAdmin(undefined, profile) || props.isAdminAuthenticated || isPrivileged;
  const isAdminAuthenticated = !!isUserAdmin;
  const userRole = isUserAdmin ? 'admin' : 'staff';

  const activeMonthPrefix = activeDate
    ? `${activeDate.getFullYear()}-${String(activeDate.getMonth() + 1).padStart(2, '0')}`
    : '';
  const activeYear = activeDate ? activeDate.getFullYear() : new Date().getFullYear();
  const activeMonthNum = activeDate ? activeDate.getMonth() + 1 : new Date().getMonth() + 1;
  const activeFiscalYear = activeMonthNum >= 4 ? activeYear : activeYear - 1;

  // --- [CRITICAL: FORCE RE-FETCH ON FOCUS & DEBUG] ---
  const runDebugFetch = async () => {
    try {
      const { data, error } = await supabase.from('staff').select('*').order('rotation_order', { ascending: true, nullsFirst: false });
      if (error) {
        console.error("FETCH ERROR:", error);
      } else if (data) {
        const mappedData = data.map((item: any) => {
          const uKey = `initial_leave_days_${item.id || item.email || item.name}`;
          const dbInitRaw = item.initial_leave_days ?? item.initialLeaveDays;
          let initDays = 20;

          if (dbInitRaw !== null && dbInitRaw !== undefined && dbInitRaw !== '' && !isNaN(Number(dbInitRaw))) {
            initDays = Number(dbInitRaw);
            if (typeof window !== 'undefined') {
              localStorage.setItem(uKey, String(initDays));
            }
          } else if (typeof window !== 'undefined') {
            const saved = localStorage.getItem(uKey);
            if (saved !== null && !isNaN(parseFloat(saved))) {
              initDays = parseFloat(saved);
            }
          }

          let leaveStart = item.leave_start_date || item.leaveStartDate || null;
          let leaveEnd = item.leave_end_date || item.leaveEndDate || null;
          if (item.status !== '長期休暇') {
            leaveStart = null;
            leaveEnd = null;
            if (typeof window !== 'undefined') {
              localStorage.removeItem(`leave_start_date_${item.id}`);
              if (item.email) localStorage.removeItem(`leave_start_date_${item.email}`);
              if (item.name) localStorage.removeItem(`leave_start_date_${item.name}`);
              localStorage.removeItem(`leave_end_date_${item.id}`);
              if (item.email) localStorage.removeItem(`leave_end_date_${item.email}`);
              if (item.name) localStorage.removeItem(`leave_end_date_${item.name}`);
            }
          } else if (typeof window !== 'undefined') {
            const lsStart = localStorage.getItem(`leave_start_date_${item.id}`) || localStorage.getItem(`leave_start_date_${item.email}`) || localStorage.getItem(`leave_start_date_${item.name}`);
            const lsEnd = localStorage.getItem(`leave_end_date_${item.id}`) || localStorage.getItem(`leave_end_date_${item.email}`) || localStorage.getItem(`leave_end_date_${item.name}`);
            
            if (leaveStart) {
              localStorage.setItem(`leave_start_date_${item.id}`, leaveStart);
              if (item.email) localStorage.setItem(`leave_start_date_${item.email}`, leaveStart);
              if (item.name) localStorage.setItem(`leave_start_date_${item.name}`, leaveStart);
            } else if (lsStart) {
              leaveStart = lsStart;
            }

            if (leaveEnd) {
              localStorage.setItem(`leave_end_date_${item.id}`, leaveEnd);
              if (item.email) localStorage.setItem(`leave_end_date_${item.email}`, leaveEnd);
              if (item.name) localStorage.setItem(`leave_end_date_${item.name}`, leaveEnd);
            } else if (lsEnd) {
              leaveEnd = lsEnd;
            }
          }

          let hireDate = item.hire_date || item.hireDate || null;
          let showBeforeHire =
            item.show_before_hire !== undefined && item.show_before_hire !== null
              ? !!(item.show_before_hire === true || item.show_before_hire === 'true')
              : item.showBeforeHire !== undefined && item.showBeforeHire !== null
              ? !!(item.showBeforeHire === true || item.showBeforeHire === 'true')
              : false;
          if (typeof window !== 'undefined') {
            if (hireDate) {
              localStorage.setItem(`hire_date_${item.id}`, hireDate);
              if (item.email) localStorage.setItem(`hire_date_${item.email}`, hireDate);
              if (item.name) localStorage.setItem(`hire_date_${item.name}`, hireDate);
            } else if (item.hire_date === undefined) {
              const lsHire =
                localStorage.getItem(`hire_date_${item.id}`) ||
                (item.email ? localStorage.getItem(`hire_date_${item.email}`) : null) ||
                (item.name ? localStorage.getItem(`hire_date_${item.name}`) : null);
              if (lsHire) hireDate = lsHire;
            }
            if (item.show_before_hire !== undefined && item.show_before_hire !== null) {
              localStorage.setItem(`show_before_hire_${item.id}`, String(showBeforeHire));
              if (item.email) localStorage.setItem(`show_before_hire_${item.email}`, String(showBeforeHire));
              if (item.name) localStorage.setItem(`show_before_hire_${item.name}`, String(showBeforeHire));
            } else if (item.show_before_hire === undefined) {
              const lsShow =
                localStorage.getItem(`show_before_hire_${item.id}`) ??
                (item.email ? localStorage.getItem(`show_before_hire_${item.email}`) : null) ??
                (item.name ? localStorage.getItem(`show_before_hire_${item.name}`) : null);
              if (lsShow === 'true') showBeforeHire = true;
            }
          }

          let leaveGrantOverrides: Record<string, number> | null = null;
          if (item.leave_grant_overrides !== undefined) {
            const norm = normalizeLeaveGrantOverrides(item.leave_grant_overrides);
            leaveGrantOverrides = Object.keys(norm).length > 0 ? norm : null;
          } else if (item.leaveGrantOverrides !== undefined) {
            const norm = normalizeLeaveGrantOverrides(item.leaveGrantOverrides);
            leaveGrantOverrides = Object.keys(norm).length > 0 ? norm : null;
          }
          if (typeof window !== 'undefined') {
            if (item.leave_grant_overrides !== undefined) {
              if (leaveGrantOverrides) {
                const json = JSON.stringify(leaveGrantOverrides);
                localStorage.setItem(`leave_grant_overrides_${item.id}`, json);
                if (item.email) localStorage.setItem(`leave_grant_overrides_${item.email}`, json);
                if (item.name) localStorage.setItem(`leave_grant_overrides_${item.name}`, json);
              } else {
                localStorage.removeItem(`leave_grant_overrides_${item.id}`);
                if (item.email) localStorage.removeItem(`leave_grant_overrides_${item.email}`);
                if (item.name) localStorage.removeItem(`leave_grant_overrides_${item.name}`);
              }
            } else {
              const lsOv =
                localStorage.getItem(`leave_grant_overrides_${item.id}`) ||
                (item.email ? localStorage.getItem(`leave_grant_overrides_${item.email}`) : null) ||
                (item.name ? localStorage.getItem(`leave_grant_overrides_${item.name}`) : null);
              if (lsOv) {
                const norm = normalizeLeaveGrantOverrides(lsOv);
                if (Object.keys(norm).length > 0) leaveGrantOverrides = norm;
              }
            }
          }

          let rotationStartDate: string | null = item.rotation_start_date || item.rotationStartDate || null;
          if (typeof rotationStartDate === 'string' && rotationStartDate.trim()) {
            rotationStartDate = rotationStartDate.trim().replace(/\//g, '-').slice(0, 10);
          } else {
            rotationStartDate = null;
          }
          let rotationEndDate: string | null = item.rotation_end_date || item.rotationEndDate || null;
          if (typeof rotationEndDate === 'string' && rotationEndDate.trim()) {
            rotationEndDate = rotationEndDate.trim().replace(/\//g, '-').slice(0, 10);
          } else {
            rotationEndDate = null;
          }
          let nextPlacement: string | null = item.next_placement || item.nextPlacement || null;
          if (typeof nextPlacement === 'string' && nextPlacement.trim()) {
            nextPlacement = nextPlacement.trim();
          } else {
            nextPlacement = null;
          }
          if (typeof window !== 'undefined') {
            if (rotationStartDate) {
              localStorage.setItem(`rotation_start_date_${item.id}`, rotationStartDate);
              if (item.email) localStorage.setItem(`rotation_start_date_${item.email}`, rotationStartDate);
              if (item.name) localStorage.setItem(`rotation_start_date_${item.name}`, rotationStartDate);
            } else if (item.rotation_start_date === undefined) {
              const lsRot =
                localStorage.getItem(`rotation_start_date_${item.id}`) ||
                (item.email ? localStorage.getItem(`rotation_start_date_${item.email}`) : null) ||
                (item.name ? localStorage.getItem(`rotation_start_date_${item.name}`) : null);
              if (lsRot) rotationStartDate = lsRot;
            } else {
              localStorage.removeItem(`rotation_start_date_${item.id}`);
              if (item.email) localStorage.removeItem(`rotation_start_date_${item.email}`);
              if (item.name) localStorage.removeItem(`rotation_start_date_${item.name}`);
            }
            if (rotationEndDate) {
              localStorage.setItem(`rotation_end_date_${item.id}`, rotationEndDate);
              if (item.email) localStorage.setItem(`rotation_end_date_${item.email}`, rotationEndDate);
              if (item.name) localStorage.setItem(`rotation_end_date_${item.name}`, rotationEndDate);
            } else if (item.rotation_end_date === undefined) {
              const lsRotEnd =
                localStorage.getItem(`rotation_end_date_${item.id}`) ||
                (item.email ? localStorage.getItem(`rotation_end_date_${item.email}`) : null) ||
                (item.name ? localStorage.getItem(`rotation_end_date_${item.name}`) : null);
              if (lsRotEnd) rotationEndDate = lsRotEnd;
            } else {
              localStorage.removeItem(`rotation_end_date_${item.id}`);
              if (item.email) localStorage.removeItem(`rotation_end_date_${item.email}`);
              if (item.name) localStorage.removeItem(`rotation_end_date_${item.name}`);
            }
            if (nextPlacement) {
              localStorage.setItem(`next_placement_${item.id}`, nextPlacement);
              if (item.email) localStorage.setItem(`next_placement_${item.email}`, nextPlacement);
              if (item.name) localStorage.setItem(`next_placement_${item.name}`, nextPlacement);
            } else if (item.next_placement === undefined) {
              const lsNext =
                localStorage.getItem(`next_placement_${item.id}`) ||
                (item.email ? localStorage.getItem(`next_placement_${item.email}`) : null) ||
                (item.name ? localStorage.getItem(`next_placement_${item.name}`) : null);
              if (lsNext) nextPlacement = lsNext;
            }
          }

          return {
            ...item,
            initial_leave_days: initDays,
            initialLeaveDays: initDays,
            leave_grant_overrides: leaveGrantOverrides,
            leaveGrantOverrides: leaveGrantOverrides,
            leave_start_date: leaveStart,
            leaveStartDate: leaveStart,
            leave_end_date: leaveEnd,
            leaveEndDate: leaveEnd,
            hire_date: hireDate,
            hireDate: hireDate,
            show_before_hire: showBeforeHire,
            showBeforeHire: showBeforeHire,
            rotation_start_date: rotationStartDate,
            rotationStartDate: rotationStartDate,
            rotation_end_date: rotationEndDate,
            rotationEndDate: rotationEndDate,
            next_placement: nextPlacement,
            nextPlacement: nextPlacement,
          };
        });
        setDebugStaffList(mappedData);
        if (props.setStaffList) {
          props.setStaffList(mappedData);
        }
      }
    } catch (e) {
      console.error("DEBUG FETCH EXCEPTION:", e);
    }
  };

  // 初回または名簿未取得時のみクラウドからスタッフ一覧を取得（タブ切替ごとの無駄な再取得を防止）
  useEffect(() => {
    if (!Array.isArray(staffList) || staffList.length === 0) {
      runDebugFetch();
    } else {
      setDebugStaffList(staffList);
    }
  }, [staffList]);

  // 自動的に自分のカレンダーを開くロジック (一般スタッフ用) & 管理者時のリセット
  useEffect(() => {
    if (isAdminAuthenticated) {
      // 管理者の場合は一般スタッフ向け自動ポップアップを抑制し、選択状態をリセット
      setIsCalendarModalVisible(false);
      setSelectedStaff(null);
    } else if (profile && !selectedStaff && staffList.length > 0) {
      const me = staffList.find(s => s && (s.id === profile.id || normalize(s.name) === normalize(profile.name)));
      if (me) {
        setSelectedStaff(me);
        setIsCalendarModalVisible(true);
      }
    }
  }, [profile, staffList, isAdminAuthenticated]);

  // --- Staff Management Form States (Admin) ---
  const [isRegistrationModalVisible, setIsRegistrationModalVisible] = useState(false);
  const [isNewStaffModalVisible, setIsNewStaffModalVisible] = useState(false);
  
  // Edit Form States
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regAppRole, setRegAppRole] = useState('一般スタッフ');
  const [regTitle, setRegTitle] = useState('主事');
  const [regJobType, setRegJobType] = useState('PT');
  const [regPlacement, setRegPlacement] = useState('4F');
  const [regStatus, setRegStatus] = useState('常勤');
  const [regLeaveStartDate, setRegLeaveStartDate] = useState('');
  const [regLeaveEndDate, setRegLeaveEndDate] = useState('');
  const [regHireDate, setRegHireDate] = useState('');
  const [regShowBeforeHire, setRegShowBeforeHire] = useState(false);
  const [regRotationStartDate, setRegRotationStartDate] = useState('');
  const [regRotationEndDate, setRegRotationEndDate] = useState('');
  const [regNextPlacement, setRegNextPlacement] = useState('');
  const [activeLeaveDatePicker, setActiveLeaveDatePicker] = useState<'start' | 'end' | 'regHire' | 'newHire' | 'regRotationStart' | 'newRotationStart' | 'regRotationEnd' | 'newRotationEnd' | null>(null);
  const [leavePickerMonth, setLeavePickerMonth] = useState<Date>(new Date());
  const [regInitialLeaveDays, setRegInitialLeaveDays] = useState('20');
  const [regGrantOverride2026, setRegGrantOverride2026] = useState('');
  const [regGrantOverride2027, setRegGrantOverride2027] = useState('');
  const [regGrantOverride2028, setRegGrantOverride2028] = useState('');
  const [regExtraGrantOverrides, setRegExtraGrantOverrides] = useState<Record<string, number>>({});
  const [editingStaff, setEditingStaff] = useState<any>(null);
  const [regHolidaySetting, setRegHolidaySetting] = useState(false);
  const [showHolidayPicker, setShowHolidayPicker] = useState(false);
  
  // Password Change in Edit Modal
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordChangeMsg, setPasswordChangeMsg] = useState('');
  
  // New Staff Registration Form States
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewStaffPassword, setShowNewStaffPassword] = useState(false);
  const [newAppRole, setNewAppRole] = useState('一般スタッフ');
  const [newTitle, setNewTitle] = useState('主事');
  const [newJobType, setNewJobType] = useState('PT');
  const [newPlacement, setNewPlacement] = useState('4F');
  const [newStatus, setNewStatus] = useState('常勤');
  const [newHireDate, setNewHireDate] = useState('');
  const [newShowBeforeHire, setNewShowBeforeHire] = useState(false);
  const [newRotationStartDate, setNewRotationStartDate] = useState('');
  const [newRotationEndDate, setNewRotationEndDate] = useState('');
  const [newNextPlacement, setNewNextPlacement] = useState('');
  const [newInitialLeaveDays, setNewInitialLeaveDays] = useState('20');
  const [newHolidaySetting, setNewHolidaySetting] = useState(false);
  const [showNewHolidayPicker, setShowNewHolidayPicker] = useState(false);
  const [newStaffStatusMsg, setNewStaffStatusMsg] = useState('');
  const [isCreatingStaff, setIsCreatingStaff] = useState(false);

  // --- [ON-SCREEN DEBUGGING & FAIL-SAFE RENDER] ---
  const [statusMsg, setStatusMsg] = useState("");
  const [debugError, setDebugError] = useState<string | null>(null);
  const [debugStaffList, setDebugStaffList] = useState<any[]>(() => Array.isArray(staffList) ? staffList : []);
  const staff = debugStaffList; // Alias for user requirement snippet

  // Multi-choice options (Custom Hospital Structure)
  const APP_ROLES = ['管理者', '一般スタッフ'];
  const JOB_TYPES = ['PT', 'OT', 'ST', '助手'];
  const TITLES = ['科長', '科長補佐', '係長', '主査', '主任', '主事', '会計年度'];
  const PLACEMENTS = ['２F', '包括', '4F', '外来', 'フォロー', '兼務', '管理', '事務', '排尿管理', '訪問リハ'];
  const STATUSES = ['常勤', '時短勤務', '長期休暇', '入職前', '無効', 'その他'];

  const handleOpenRegistration = (staffToEdit: any) => {
    if (!staffToEdit) return;

    setEditingStaff(staffToEdit);
    setRegName(staffToEdit.name || '');
    setRegEmail(staffToEdit.email || '');

    const savedVal = getStaffBaseInitialLeaveDays(staffToEdit, 20);
    setRegInitialLeaveDays(String(savedVal));

    const existingOverrides = getStaffLeaveGrantOverrides(staffToEdit);
    setRegGrantOverride2026(existingOverrides['2026'] !== undefined ? String(existingOverrides['2026']) : '');
    setRegGrantOverride2027(existingOverrides['2027'] !== undefined ? String(existingOverrides['2027']) : '');
    setRegGrantOverride2028(existingOverrides['2028'] !== undefined ? String(existingOverrides['2028']) : '');
    const extraOverrides: Record<string, number> = {};
    Object.entries(existingOverrides).forEach(([yr, val]) => {
      if (yr !== '2026' && yr !== '2027' && yr !== '2028') {
        extraOverrides[yr] = val;
      }
    });
    setRegExtraGrantOverrides(extraOverrides);

    let leaveStartVal = staffToEdit.leave_start_date || staffToEdit.leaveStartDate || '';
    let leaveEndVal = staffToEdit.leave_end_date || staffToEdit.leaveEndDate || '';
    if (typeof window !== 'undefined') {
      const ls1 = localStorage.getItem(`leave_start_date_${staffToEdit.id}`) || localStorage.getItem(`leave_start_date_${staffToEdit.email}`) || localStorage.getItem(`leave_start_date_${staffToEdit.name}`);
      const le1 = localStorage.getItem(`leave_end_date_${staffToEdit.id}`) || localStorage.getItem(`leave_end_date_${staffToEdit.email}`) || localStorage.getItem(`leave_end_date_${staffToEdit.name}`);
      if (ls1) leaveStartVal = ls1;
      if (le1) leaveEndVal = le1;
    }
    setRegLeaveStartDate(leaveStartVal);
    setRegLeaveEndDate(leaveEndVal);
    setRegHireDate(getStaffHireDate(staffToEdit) || '');
    setRegShowBeforeHire(getStaffShowBeforeHire(staffToEdit));
    setRegRotationStartDate(getStaffRotationStartDate(staffToEdit) || '');
    setRegRotationEndDate(getStaffRotationEndDate(staffToEdit) || '');
    setRegNextPlacement(getStaffNextPlacement(staffToEdit) || '');
    
    // アプリ権限: DBの role カラム（"管理者,スタッフ" 等）を基に判定
    const isUserAdmin = staffToEdit.role?.includes('管理者') || staffToEdit.permissions?.includes('管理者');
    setRegAppRole(isUserAdmin ? '管理者' : '一般スタッフ');

    // 役職: DBの position カラムの値を優先、無い場合は role からのフォールバック
    setRegTitle(staffToEdit.position || (TITLES.includes(staffToEdit.role) ? staffToEdit.role : '主事'));

    // 職種: DBの profession カラムの値を優先
    setRegJobType(staffToEdit.profession || staffToEdit.jobType || 'PT');

    setRegPlacement(staffToEdit.placement || '4F');
    setRegStatus(staffToEdit.status || '常勤');
    
    // 休日設定: DBの no_holiday カラムの値を優先
    setRegHolidaySetting(!!(staffToEdit.no_holiday ?? staffToEdit.noHoliday));
    
    // パスワード変更ステート初期化
    setNewPasswordInput('');
    setPasswordChangeMsg('');
    setStatusMsg('');
    
    setIsRegistrationModalVisible(true);
  };

  const handleOpenNewStaffModal = () => {
    setNewName('');
    setNewEmail('');
    setNewPassword('');
    setNewAppRole('一般スタッフ');
    setNewTitle('主事');
    setNewJobType('PT');
    setNewPlacement('4F');
    setNewStatus('常勤');
    setNewHireDate('');
    setNewShowBeforeHire(false);
    setNewRotationStartDate('');
    setNewRotationEndDate('');
    setNewNextPlacement('');
    setNewInitialLeaveDays('20');
    setNewHolidaySetting(false);
    setNewStaffStatusMsg('');
    setIsNewStaffModalVisible(true);
  };

  const fetchStaff = async () => {
    await runDebugFetch();
    if (props.onForceCloudSync) {
      await props.onForceCloudSync();
    }
  };

  // 1. 新規スタッフ登録 (Auth & Staff 完全同期)
  const handleCreateStaff = async () => {
    const inputData = {
      name: newName,
      email: newEmail,
      hasPassword: !!newPassword,
      position: newTitle,
      profession: newJobType,
      placement: newPlacement,
      status: newStatus,
      role: newAppRole,
      initialLeaveDays: newInitialLeaveDays,
      holidaySetting: newHolidaySetting,
    };
    console.log('新規登録処理開始:', inputData);

    if (!newName.trim() || !newEmail.trim() || !newPassword.trim()) {
      const msg = '❌ 氏名、メールアドレス、初期パスワードを入力してください';
      setNewStaffStatusMsg(msg);
      Alert.alert('入力エラー', '氏名、メールアドレス、初期パスワードは必須項目です。');
      return;
    }

    if (newPassword.trim().length < 6) {
      const msg = '❌ パスワードは6文字以上で設定してください';
      setNewStaffStatusMsg(msg);
      Alert.alert('入力エラー', msg);
      return;
    }

    setNewStaffStatusMsg('登録処理中...');
    setIsCreatingStaff(true);

    try {
      const initLeaveDaysNum = parseFloat(newInitialLeaveDays) || 20;
      const cleanEmail = newEmail.trim().toLowerCase();
      const cleanName = newName.trim();
      const cleanHireDate = newHireDate.trim() ? newHireDate.trim().replace(/\//g, '-').slice(0, 10) : null;
      const cleanRotStartDate = newRotationStartDate.trim()
        ? newRotationStartDate.trim().replace(/\//g, '-').slice(0, 10)
        : null;
      const cleanRotEndDate = newRotationEndDate.trim()
        ? newRotationEndDate.trim().replace(/\//g, '-').slice(0, 10)
        : null;
      if (cleanRotStartDate && cleanRotEndDate && cleanRotStartDate > cleanRotEndDate) {
        const msg = '❌ 休日ローテーション開始日は終了日以前の日付を指定してください（開始日 > 終了日）';
        setNewStaffStatusMsg(msg);
        if (Platform.OS === 'web') {
          window.alert('入力エラー: 休日ローテーション開始日が終了日より後の日付になっています。日付を確認してください。');
        } else {
          Alert.alert('入力エラー', '休日ローテーション開始日が終了日より後の日付になっています。日付を確認してください。');
        }
        setIsCreatingStaff(false);
        return;
      }
      const cleanNextPlacement = newNextPlacement.trim() ? newNextPlacement.trim() : null;

      console.log('createStaffApi 呼び出し開始...');
      const result = await createStaffApi({
        name: cleanName,
        email: cleanEmail,
        password: newPassword.trim(),
        position: newTitle,
        profession: newJobType,
        jobType: newJobType,
        placement: newPlacement,
        status: newStatus,
        role: newAppRole === '管理者' ? '管理者,スタッフ' : 'スタッフ',
        initial_leave_days: initLeaveDaysNum,
        no_holiday: newHolidaySetting,
        holidaySetting: newHolidaySetting,
        hire_date: cleanHireDate,
        hireDate: cleanHireDate,
        show_before_hire: newShowBeforeHire,
        showBeforeHire: newShowBeforeHire,
        rotation_start_date: cleanRotStartDate,
        rotationStartDate: cleanRotStartDate,
        rotation_end_date: cleanRotEndDate,
        rotationEndDate: cleanRotEndDate,
        next_placement: cleanNextPlacement,
        nextPlacement: cleanNextPlacement,
      });

      if (typeof window !== 'undefined') {
        const createdId = result?.staff?.id;
        const keys = [createdId, cleanEmail, cleanName].filter(Boolean);
        keys.forEach((k) => {
          if (cleanHireDate) {
            localStorage.setItem(`hire_date_${k}`, cleanHireDate);
          } else {
            localStorage.removeItem(`hire_date_${k}`);
          }
          localStorage.setItem(`show_before_hire_${k}`, String(newShowBeforeHire));
          if (cleanRotStartDate) {
            localStorage.setItem(`rotation_start_date_${k}`, cleanRotStartDate);
          } else {
            localStorage.removeItem(`rotation_start_date_${k}`);
          }
          if (cleanRotEndDate) {
            localStorage.setItem(`rotation_end_date_${k}`, cleanRotEndDate);
          } else {
            localStorage.removeItem(`rotation_end_date_${k}`);
          }
          if (cleanNextPlacement) {
            localStorage.setItem(`next_placement_${k}`, cleanNextPlacement);
          } else {
            localStorage.removeItem(`next_placement_${k}`);
          }
        });
      }

      console.log('新規登録成功:', result);
      setNewStaffStatusMsg('🎉 スタッフを新規登録しました！');
      await fetchStaff();

      setTimeout(() => {
        setNewStaffStatusMsg('');
        setIsNewStaffModalVisible(false);
        Alert.alert('登録完了', `${cleanName} さんのアカウント（Auth & Staff）が作成されました。`);
      }, 1000);
    } catch (err: any) {
      console.error('登録エラー:', err);
      const errMsg = err.message || '登録に失敗しました';
      setNewStaffStatusMsg(`❌ エラー: ${errMsg}`);
      Alert.alert('登録エラー', errMsg);
    } finally {
      setIsCreatingStaff(false);
    }
  };

  // 2. スタッフ情報更新 (Auth & Staff 完全同期)
  const handleRegisterStaff = async () => {
    if (!regName.trim() || !regEmail.trim()) {
      setStatusMsg('❌ 氏名とメールアドレスを入力してください');
      return;
    }
    setStatusMsg("保存中...");

    const finalEmail = regEmail.trim().toLowerCase();
    const isMasterAdmin = finalEmail === 'admin@reha.local';

    setIsSaving(true);
    try {
      const initLeaveDaysNum = parseFloat(regInitialLeaveDays) || 20;

      const mergedGrantOverrides: Record<string, number> = { ...regExtraGrantOverrides };
      ([
        ['2026', regGrantOverride2026],
        ['2027', regGrantOverride2027],
        ['2028', regGrantOverride2028],
      ] as [string, string][]).forEach(([yr, rawVal]) => {
        const trimmed = rawVal.trim();
        if (trimmed === '') {
          delete mergedGrantOverrides[yr];
        } else {
          const parsed = parseFloat(trimmed);
          if (!isNaN(parsed) && Number.isFinite(parsed) && parsed >= 0) {
            mergedGrantOverrides[yr] = parsed;
          } else {
            delete mergedGrantOverrides[yr];
          }
        }
      });
      const finalGrantOverrides = Object.keys(mergedGrantOverrides).length > 0 ? mergedGrantOverrides : null;

      const leaveStart = regStatus === '長期休暇' ? (regLeaveStartDate.trim() || null) : null;
      const leaveEnd = regStatus === '長期休暇' ? (regLeaveEndDate.trim() || null) : null;
      const finalHireDate = regHireDate.trim() ? regHireDate.trim().replace(/\//g, '-').slice(0, 10) : null;
      const finalRotationStartDate = regRotationStartDate.trim()
        ? regRotationStartDate.trim().replace(/\//g, '-').slice(0, 10)
        : null;
      const finalRotationEndDate = regRotationEndDate.trim()
        ? regRotationEndDate.trim().replace(/\//g, '-').slice(0, 10)
        : null;
      if (finalRotationStartDate && finalRotationEndDate && finalRotationStartDate > finalRotationEndDate) {
        const msg = '❌ 休日ローテーション開始日は終了日以前の日付を指定してください（開始日 > 終了日）';
        setStatusMsg(msg);
        if (Platform.OS === 'web') {
          window.alert('入力エラー: 休日ローテーション開始日が終了日より後の日付になっています。日付を確認してください。');
        } else {
          Alert.alert('入力エラー', '休日ローテーション開始日が終了日より後の日付になっています。日付を確認してください。');
        }
        setIsSaving(false);
        return;
      }
      const finalNextPlacement = regNextPlacement.trim() ? regNextPlacement.trim() : null;

      const payload = {
        name: regName.trim(),
        email: finalEmail,
        position: regTitle,
        role: (isMasterAdmin || regAppRole === '管理者') ? '管理者,スタッフ' : 'スタッフ',
        profession: regJobType,
        placement: regPlacement,
        status: regStatus,
        leave_start_date: leaveStart,
        leave_end_date: leaveEnd,
        hire_date: finalHireDate,
        hireDate: finalHireDate,
        show_before_hire: regShowBeforeHire,
        showBeforeHire: regShowBeforeHire,
        rotation_start_date: finalRotationStartDate,
        rotationStartDate: finalRotationStartDate,
        rotation_end_date: finalRotationEndDate,
        rotationEndDate: finalRotationEndDate,
        next_placement: finalNextPlacement,
        nextPlacement: finalNextPlacement,
        no_holiday: regHolidaySetting,
        initial_leave_days: initLeaveDaysNum,
        leave_grant_overrides: finalGrantOverrides,
        leaveGrantOverrides: finalGrantOverrides,
      };

      if (editingStaff) {
        // localStorage 保存
        if (typeof window !== 'undefined') {
          const uKey1 = `initial_leave_days_${editingStaff.id}`;
          const uKey2 = `initial_leave_days_${finalEmail}`;
          const uKey3 = `initial_leave_days_${regName.trim()}`;
          localStorage.setItem(uKey1, String(initLeaveDaysNum));
          localStorage.setItem(uKey2, String(initLeaveDaysNum));
          localStorage.setItem(uKey3, String(initLeaveDaysNum));

          const lKeyStart1 = `leave_start_date_${editingStaff.id}`;
          const lKeyStart2 = `leave_start_date_${finalEmail}`;
          const lKeyStart3 = `leave_start_date_${regName.trim()}`;
          const lKeyEnd1 = `leave_end_date_${editingStaff.id}`;
          const lKeyEnd2 = `leave_end_date_${finalEmail}`;
          const lKeyEnd3 = `leave_end_date_${regName.trim()}`;
          if (leaveStart) {
            localStorage.setItem(lKeyStart1, leaveStart);
            localStorage.setItem(lKeyStart2, leaveStart);
            localStorage.setItem(lKeyStart3, leaveStart);
          } else {
            localStorage.removeItem(lKeyStart1);
            localStorage.removeItem(lKeyStart2);
            localStorage.removeItem(lKeyStart3);
          }
          if (leaveEnd) {
            localStorage.setItem(lKeyEnd1, leaveEnd);
            localStorage.setItem(lKeyEnd2, leaveEnd);
            localStorage.setItem(lKeyEnd3, leaveEnd);
          } else {
            localStorage.removeItem(lKeyEnd1);
            localStorage.removeItem(lKeyEnd2);
            localStorage.removeItem(lKeyEnd3);
          }

          const hireKeys = [editingStaff.id, finalEmail, regName.trim(), editingStaff.email, editingStaff.name].filter(Boolean);
          hireKeys.forEach((k) => {
            if (finalHireDate) {
              localStorage.setItem(`hire_date_${k}`, finalHireDate);
            } else {
              localStorage.removeItem(`hire_date_${k}`);
            }
            localStorage.setItem(`show_before_hire_${k}`, String(regShowBeforeHire));
            if (finalGrantOverrides) {
              localStorage.setItem(`leave_grant_overrides_${k}`, JSON.stringify(finalGrantOverrides));
            } else {
              localStorage.removeItem(`leave_grant_overrides_${k}`);
            }
            if (finalRotationStartDate) {
              localStorage.setItem(`rotation_start_date_${k}`, finalRotationStartDate);
            } else {
              localStorage.removeItem(`rotation_start_date_${k}`);
            }
            if (finalRotationEndDate) {
              localStorage.setItem(`rotation_end_date_${k}`, finalRotationEndDate);
            } else {
              localStorage.removeItem(`rotation_end_date_${k}`);
            }
            if (finalNextPlacement) {
              localStorage.setItem(`next_placement_${k}`, finalNextPlacement);
            } else {
              localStorage.removeItem(`next_placement_${k}`);
            }
          });
        }

        // サーバーサイド API 呼び出し (Auth & Staff 同期更新)
        let updatedStaffListFromApi: any[] | null = null;
        try {
          const apiRes = await updateStaffInfoApi({
            staffId: editingStaff.id,
            userId: editingStaff.user_id,
            ...payload,
          });
          if (Array.isArray(apiRes?.staffList) && apiRes.staffList.length > 0) {
            updatedStaffListFromApi = apiRes.staffList;
          }
        } catch (apiErr: any) {
          console.warn('⚠️ [StaffScreen] updateStaffInfoApi error, attempting directStaffDbUpdate fallback...', apiErr.message);
          try {
            await directStaffDbUpdate({
              staffId: editingStaff.id,
              userId: editingStaff.user_id,
              ...payload,
            });
          } catch (dbErr: any) {
            console.error('❌ [StaffScreen] directStaffDbUpdate also failed:', dbErr);
            throw apiErr;
          }
        }

        const reindexedOrderMap = new Map<string, number | null>();
        if (updatedStaffListFromApi) {
          updatedStaffListFromApi.forEach((row: any) => {
            if (row?.id) {
              reindexedOrderMap.set(
                String(row.id),
                row.rotation_order !== undefined ? row.rotation_order : null
              );
            }
          });
        }

        setStatusMsg('🎉 変更を保存しました！');
        const applyStaffPatch = (prev: any[]) => (prev || []).map(s => {
          const syncedOrder =
            s?.id && reindexedOrderMap.has(String(s.id))
              ? reindexedOrderMap.get(String(s.id))
              : undefined;
          if (s.id === editingStaff.id || s.email === finalEmail) {
            return {
              ...s,
              ...payload,
              leave_grant_overrides: finalGrantOverrides,
              leaveGrantOverrides: finalGrantOverrides,
              leave_start_date: leaveStart,
              leaveStartDate: leaveStart,
              leave_end_date: leaveEnd,
              leaveEndDate: leaveEnd,
              hire_date: finalHireDate,
              hireDate: finalHireDate,
              show_before_hire: regShowBeforeHire,
              showBeforeHire: regShowBeforeHire,
              rotation_start_date: finalRotationStartDate,
              rotationStartDate: finalRotationStartDate,
              rotation_end_date: finalRotationEndDate,
              rotationEndDate: finalRotationEndDate,
              next_placement: finalNextPlacement,
              nextPlacement: finalNextPlacement,
              ...(syncedOrder !== undefined
                ? { rotation_order: syncedOrder, rotationOrder: syncedOrder }
                : {}),
            };
          }
          if (syncedOrder !== undefined) {
            return {
              ...s,
              rotation_order: syncedOrder,
              rotationOrder: syncedOrder,
            };
          }
          return s;
        });
        setDebugStaffList(applyStaffPatch);
        if (props.setStaffList) {
          props.setStaffList(applyStaffPatch);
        }
        // 監査ログの記録 (STAFF_UPDATE)
        let logDetails = `${regName.trim()}さんの職員情報を更新しました`;
        if (regStatus === '長期休暇') {
          if (leaveStart && leaveEnd) {
            logDetails = `${regName.trim()}さんのステータスを【長期休暇（${leaveStart} 〜 ${leaveEnd}）】に更新しました`;
          } else if (leaveStart) {
            logDetails = `${regName.trim()}さんのステータスを【長期休暇（${leaveStart} 〜）】に更新しました`;
          } else {
            logDetails = `${regName.trim()}さんのステータスを【長期休暇】に更新しました`;
          }
        } else if (editingStaff?.status && editingStaff.status !== regStatus) {
          logDetails = `${regName.trim()}さんのステータスを「${editingStaff.status}」から【${regStatus}】に更新しました`;
        } else {
          logDetails = `${regName.trim()}さんの職員情報（${regTitle} / ${regJobType} / ${regPlacement}）を更新しました`;
        }

        // 監査ログは非同期で記録（多重フルリフェッチを廃止して即時反映）
        recordAuditLog({
          operatorId: profile?.id,
          operatorName: profile?.name || '管理者',
          targetStaffId: editingStaff.id,
          targetStaffName: regName.trim(),
          actionType: 'STAFF_UPDATE',
          details: logDetails,
          beforeData: editingStaff,
          afterData: { ...editingStaff, ...payload },
        }).catch(() => {});

        setTimeout(() => { 
          setStatusMsg(''); 
          setIsRegistrationModalVisible(false);
          setEditingStaff(null);
        }, 600);
      }
    } catch (error: any) {
      console.error("UPDATE ERROR:", error);
      setStatusMsg("❌ エラー: " + (error.message || "不明なエラー"));
    } finally {
      setIsSaving(false);
    }
  };

  // 3. パスワード強制変更 (Auth.users 即時更新)
  const handleChangePassword = async () => {
    if (!newPasswordInput.trim() || newPasswordInput.trim().length < 6) {
      setPasswordChangeMsg('❌ パスワードは6文字以上で入力してください');
      return;
    }

    if (!editingStaff) return;

    setIsChangingPassword(true);
    setPasswordChangeMsg('変更中...');

    try {
      await updateStaffPasswordApi(editingStaff.id, newPasswordInput.trim(), editingStaff.user_id);
      setPasswordChangeMsg('✅ パスワードを変更しました！');
      setNewPasswordInput('');
      Alert.alert('完了', `${editingStaff.name} さんのログインパスワードを変更しました。`);
    } catch (err: any) {
      console.error('Password change error:', err);
      setPasswordChangeMsg(`❌ エラー: ${err.message || 'パスワード変更に失敗しました'}`);
    } finally {
      setIsChangingPassword(false);
    }
  };

  // 4. スタッフの無効化または完全削除（Web & Native 完全対応）
  const handleDeleteStaff = async (permanent: boolean = false) => {
    if (!editingStaff) return;

    const targetId = editingStaff.id || editingStaff.user_id;
    if (!targetId) {
      if (Platform.OS === 'web') {
        window.alert('エラー: 対象スタッフのIDが取得できませんでした。');
      } else {
        Alert.alert('エラー', '対象スタッフのIDが取得できませんでした。');
      }
      return;
    }

    // 管理者自身の保護
    if (
      editingStaff.id === profile?.id ||
      editingStaff.email === profile?.email ||
      editingStaff.user_id === profile?.id
    ) {
      const selfMsg = '現在ログイン中の管理者自身を削除・無効化することはできません。';
      if (Platform.OS === 'web') {
        window.alert(selfMsg);
      } else {
        Alert.alert('操作不可', selfMsg);
      }
      return;
    }

    const actionText = permanent ? '完全削除（物理削除）' : '無効化（ログイン停止）';
    const confirmMessage = `${editingStaff.name} さんを${actionText}しますか？\n\n${
      permanent
        ? '【警告】この操作は取り消せません。Authアカウントおよびスタッフデータが完全に削除されます。'
        : '※過去のシフト履歴は保持されたまま、ログイン認証が停止されます。'
    }`;

    const executeDelete = async () => {
      setIsSaving(true);
      try {
        console.log('📡 削除/無効化リクエスト送信:', {
          targetId,
          permanent,
          userId: editingStaff.user_id,
        });
        await deleteStaffApi(targetId, permanent, editingStaff.user_id);

        const successMsg = `${editingStaff.name} さんの${actionText}が完了しました。`;
        if (Platform.OS === 'web') {
          window.alert(successMsg);
        } else {
          Alert.alert('完了', successMsg);
        }

        await fetchStaff();
        setIsRegistrationModalVisible(false);
        setEditingStaff(null);
      } catch (err: any) {
        console.error('削除エラー:', err);
        const errMsg = err.message || `${actionText}に失敗しました。`;
        if (Platform.OS === 'web') {
          window.alert(`エラー: ${errMsg}`);
        } else {
          Alert.alert('エラー', errMsg);
        }
      } finally {
        setIsSaving(false);
      }
    };

    // Web 環境の場合は window.confirm を使用
    if (Platform.OS === 'web') {
      if (window.confirm(confirmMessage)) {
        await executeDelete();
      }
    } else {
      Alert.alert(
        `${actionText}の確認`,
        confirmMessage,
        [
          { text: 'キャンセル', style: 'cancel' },
          {
            text: permanent ? '完全に削除する' : '無効化する',
            style: 'destructive',
            onPress: executeDelete,
          },
        ]
      );
    }
  };

  const handleDeactivateStaff = () => handleDeleteStaff(false);
  const handlePermanentDeleteStaff = () => handleDeleteStaff(true);

  const filteredStaff = useMemo(() => {
    // ✨ Supabaseから直接取ってきた、正しいUUID（id）を保持している debugStaffList を使って一覧を作ります
    if (!Array.isArray(debugStaffList)) return [];
    return [...debugStaffList.filter(s => s)].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [debugStaffList]);

  const allCalendarData = useMemo(() => [
    ...(Array.isArray(requests) ? requests : []),
    ...(Array.isArray(shifts) ? shifts : [])
  ], [requests, shifts]);

  // 【Single Source of Truth】全体カレンダーと100%同一の共通予定インデックスを構築
  // （複数日連動申請の展開・月またぎ反映・ステータス除外・UUID/名前統一照合を完全一致させる）
  const scheduleIndex = useMemo(
    () => createScheduleIndex(requests, shifts, debugStaffList),
    [requests, shifts, debugStaffList]
  );

  // 年間集計（自動付与・残年休・5日必修）は暦年または会計年度が変わった時のみ再計算（同年度内の月移動時は0ms）
  const staffAnnualLeaveMap = useMemo(() => {
    const map = new Map<string, { remLeaveText: string; mStatus: any; autoGrant: AutoGrantedLeaveResult; grantBreakdownText: string }>();
    const leaveReferenceDate = new Date(activeYear, activeFiscalYear === activeYear ? 3 : 0, 1);
    (filteredStaff || []).forEach(staff => {
      if (!staff) return;

      const summary = calculateLeaveSummaryForPeriod(staff, allCalendarData, leaveReferenceDate);
      const mStatus = calculateMandatoryLeaveStatus(staff, allCalendarData, leaveReferenceDate);

      map.set(String(staff.id), {
        remLeaveText: summary.remainingText,
        mStatus,
        autoGrant: summary.autoGrant,
        grantBreakdownText: summary.grantBreakdownText,
      });
    });
    return map;
  }, [filteredStaff, allCalendarData, activeYear, activeFiscalYear]);

  // 編集モーダル用: 自動付与（年20日＋前年度繰越・端数切捨／上限40日＋年別オーバーライド）のリアルタイムプレビュー（トップレベルHook配置）
  const editingStaffAutoGrantPreview = useMemo(() => {
    if (!editingStaff) return null;
    const leaveReferenceDate = new Date(activeYear, activeFiscalYear === activeYear ? 3 : 0, 1);
    const nextLeaveReferenceDate = new Date(activeYear + 1, activeFiscalYear === activeYear ? 3 : 0, 1);
    const parsedInput = parseFloat(regInitialLeaveDays);
    const customBase = !isNaN(parsedInput) && parsedInput >= 0 ? parsedInput : 20;

    const previewOverrides: Record<string, number> = { ...regExtraGrantOverrides };
    ([
      ['2026', regGrantOverride2026],
      ['2027', regGrantOverride2027],
      ['2028', regGrantOverride2028],
    ] as [string, string][]).forEach(([yr, rawVal]) => {
      const trimmed = rawVal.trim();
      if (trimmed === '') {
        delete previewOverrides[yr];
      } else {
        const parsed = parseFloat(trimmed);
        if (!isNaN(parsed) && Number.isFinite(parsed) && parsed >= 0) {
          previewOverrides[yr] = parsed;
        } else {
          delete previewOverrides[yr];
        }
      }
    });
    const normalizedPreviewOverrides = Object.keys(previewOverrides).length > 0 ? previewOverrides : null;

    const previewStaff = {
      ...editingStaff,
      position: regTitle,
      hire_date: regHireDate.trim() ? regHireDate.trim().replace(/\//g, '-').slice(0, 10) : null,
      hireDate: regHireDate.trim() ? regHireDate.trim().replace(/\//g, '-').slice(0, 10) : null,
      leave_grant_overrides: normalizedPreviewOverrides,
      leaveGrantOverrides: normalizedPreviewOverrides,
    };
    const currentGrant = calculateAutoGrantedLeaveDays(previewStaff, allCalendarData, leaveReferenceDate, {
      customBaseInitialDays: customBase,
      customGrantOverrides: normalizedPreviewOverrides,
    });
    const nextGrant = calculateAutoGrantedLeaveDays(previewStaff, allCalendarData, nextLeaveReferenceDate, {
      customBaseInitialDays: customBase,
      customGrantOverrides: normalizedPreviewOverrides,
    });
    return {
      current: currentGrant,
      currentBreakdown: formatAutoGrantBreakdown(currentGrant),
      next: nextGrant,
      nextBreakdown: formatAutoGrantBreakdown(nextGrant),
    };
  }, [
    editingStaff,
    regTitle,
    regHireDate,
    regInitialLeaveDays,
    regGrantOverride2026,
    regGrantOverride2027,
    regGrantOverride2028,
    regExtraGrantOverrides,
    allCalendarData,
    activeYear,
    activeFiscalYear,
  ]);

  // 月次統計（平日・休出）のみを月変更時に再計算し、年間集計結果と合流
  const staffCardDataMap = useMemo(() => {
    const map = new Map<string, { stats: { workDays: number; holidayWorkDays: number; leaveHours: string }; remLeaveText: string; mStatus: any; autoGrant?: AutoGrantedLeaveResult; grantBreakdownText?: string }>();
    (filteredStaff || []).forEach(staff => {
      if (!staff) return;
      const stats = calculateMonthlyStats(staff, activeDate, scheduleIndex);
      const annual = staffAnnualLeaveMap.get(String(staff.id)) || { remLeaveText: '0日0.00時間', mStatus: null, autoGrant: undefined, grantBreakdownText: '' };
      map.set(String(staff.id), { stats, remLeaveText: annual.remLeaveText, mStatus: annual.mStatus, autoGrant: annual.autoGrant, grantBreakdownText: annual.grantBreakdownText });
    });

    return map;
  }, [filteredStaff, activeDate, scheduleIndex, staffAnnualLeaveMap]);

  const selectedStaffLeaveStats = useMemo(() => {
    if (!selectedStaff) return { workDays: 0, holidayWorkDays: 0, leaveHours: '0.00' };
    return calculateMonthlyStats(selectedStaff, activeDate, scheduleIndex);
  }, [selectedStaff, activeDate, scheduleIndex]);

  if (!staffList || !requests) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center', padding: 20 }]}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <ThemeText style={{ marginTop: 24, marginBottom: 8 }} variant="h2">データを読み込み中...</ThemeText>
        <TouchableOpacity 
          style={{ marginTop: 40, backgroundColor: 'rgba(239, 68, 68, 0.1)', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: '#ef4444' }}
          onPress={() => props.onLogout ? props.onLogout() : supabase.auth.signOut()}
        >
          <ThemeText color="#ef4444" bold>ログアウトして戻る</ThemeText>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View>
            <ThemeText variant="h1">職員一覧</ThemeText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
              <ThemeText variant="caption" color={COLORS.textSecondary}>対象期間:</ThemeText>
              <TouchableOpacity
                onPress={() => setActiveDate && setActiveDate(new Date(activeYear, activeMonthNum - 2, 1))}
                style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(255,255,255,0.06)' }}
              >
                <ChevronLeft size={14} color="#38bdf8" />
              </TouchableOpacity>
              <ThemeText variant="caption" bold color="#38bdf8">
                {activeYear}年{activeMonthNum}月
              </ThemeText>
              <TouchableOpacity
                onPress={() => setActiveDate && setActiveDate(new Date(activeYear, activeMonthNum, 1))}
                style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(255,255,255,0.06)' }}
              >
                <ChevronRight size={14} color="#38bdf8" />
              </TouchableOpacity>
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            {isAdminAuthenticated && (
              <TouchableOpacity
                style={styles.addStaffHeaderBtn}
                onPress={handleOpenNewStaffModal}
              >
                <UserPlus size={18} color="white" />
                <ThemeText bold color="white" style={{ fontSize: 13, marginLeft: 6 }}>
                  新規スタッフ登録
                </ThemeText>
              </TouchableOpacity>
            )}
            <TouchableOpacity 
              style={{ padding: 8 }} 
              onPress={() => props.onLogout ? props.onLogout() : supabase.auth.signOut()}
            >
              <LogOut size={24} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* --- [CLEANUP] DEBUG RENDER AREA REMOVED --- */}

      <ScrollView 
        style={{ flex: 1, width: '100%' }} 
        contentContainerStyle={{ 
          paddingHorizontal: SPACING.md, 
          paddingBottom: 100,
          width: '100%',
          alignItems: 'stretch'
        }}
      >
        <View style={[styles.staffGrid, { width: '100%', alignSelf: 'stretch' }]}>
          {(filteredStaff || []).map(staff => {
            if (!staff) return null;
            const isInactive = staff?.status === '無効';
            const cardData = staffCardDataMap.get(String(staff.id));
            const stats = cardData?.stats || { workDays: 0, holidayWorkDays: 0, leaveHours: '0.00' };
            const todayStr = getDateStr(new Date());
            const lStart = (staff?.leave_start_date || staff?.leaveStartDate || (typeof window !== 'undefined' ? (localStorage.getItem(`leave_start_date_${staff?.id}`) || localStorage.getItem(`leave_start_date_${staff?.email}`) || localStorage.getItem(`leave_start_date_${staff?.name}`)) : null) || '').trim();
            const lEnd = (staff?.leave_end_date || staff?.leaveEndDate || (typeof window !== 'undefined' ? (localStorage.getItem(`leave_end_date_${staff?.id}`) || localStorage.getItem(`leave_end_date_${staff?.email}`) || localStorage.getItem(`leave_end_date_${staff?.name}`)) : null) || '').trim();

            const hasStartDate = !!lStart;
            const hasEndDate = !!lEnd;

            let isLongTerm = false;
            if (staff?.status === '長期休暇') {
              if (hasStartDate && hasEndDate) {
                isLongTerm = lStart <= todayStr && todayStr <= lEnd;
              } else if (hasStartDate) {
                isLongTerm = lStart <= todayStr;
              } else if (hasEndDate) {
                isLongTerm = todayStr <= lEnd;
              } else {
                isLongTerm = true;
              }
            }
            const preHireBadge = getPreHireBadgeLabel(staff, todayStr);
            const isPreHireNow = !!preHireBadge;
            const rotStartDate = getStaffRotationStartDate(staff);
            const rotEndDate = getStaffRotationEndDate(staff);
            const nextPlacementMemo = getStaffNextPlacement(staff);
            const showRotTransferBadge =
              !!rotStartDate && (rotStartDate > todayStr || !isStaffBaseRotationTarget(staff));
            const isRotEndPassed = !!rotEndDate && todayStr > rotEndDate;
            const isMonthPreHire = isMonthEntirelyBeforeHire(
              staff,
              activeDate.getFullYear(),
              activeDate.getMonth() + 1
            );
            return (
              <ThemeCard
                key={staff.id}
                style={[
                  styles.staffCard,
                  isLongTerm && { opacity: 0.6 },
                  isPreHireNow && !isInactive && { borderColor: 'rgba(168, 85, 247, 0.35)' },
                  isInactive && { opacity: 0.45, borderColor: '#ef4444' },
                ]}
              >
                <View style={styles.cardHeader}>
                  <TouchableOpacity style={{ flex: 1 }} onPress={() => { setSelectedStaff(staff); setIsCalendarModalVisible(true); }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
                      <ThemeText bold variant="h2" style={{ marginRight: 8, color: isInactive ? '#94a3b8' : 'white' }}>{staff?.name || '無名'}</ThemeText>
                      {(staff?.role || staff?.position) ? (
                        <View style={styles.badge}>
                          <ThemeText style={styles.badgeText}>{staff?.role || staff?.position}</ThemeText>
                        </View>
                      ) : null}
                      {preHireBadge && !isInactive && (
                        <View style={[styles.badge, { backgroundColor: 'rgba(168, 85, 247, 0.18)', borderWidth: 1, borderColor: 'rgba(168, 85, 247, 0.45)' }]}>
                          <ThemeText style={[styles.badgeText, { color: '#c084fc' }]}>{preHireBadge}</ThemeText>
                        </View>
                      )}
                      {showRotTransferBadge && rotStartDate && !isInactive && (
                        <View style={[styles.badge, { backgroundColor: 'rgba(14, 165, 233, 0.16)', borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.45)' }]}>
                          <ThemeText style={[styles.badgeText, { color: '#38bdf8' }]}>
                            {`🔄 配置転換予定（${formatRotationStartDateSlash(rotStartDate)}〜${nextPlacementMemo ? `→${nextPlacementMemo}` : 'ローテーション対象'}）`}
                          </ThemeText>
                        </View>
                      )}
                      {rotEndDate && !isInactive && (
                        <View style={[styles.badge, { backgroundColor: isRotEndPassed ? 'rgba(148, 163, 184, 0.16)' : 'rgba(239, 68, 68, 0.16)', borderWidth: 1, borderColor: isRotEndPassed ? 'rgba(148, 163, 184, 0.45)' : 'rgba(248, 113, 113, 0.45)' }]}>
                          <ThemeText style={[styles.badgeText, { color: isRotEndPassed ? '#cbd5e1' : '#f87171' }]}>
                            {isRotEndPassed
                              ? `🛑 ローテーション終了済み（〜${formatRotationEndDateSlash(rotEndDate)}）`
                              : `🛑 ローテーション終了予定（〜${formatRotationEndDateSlash(rotEndDate)}）`}
                          </ThemeText>
                        </View>
                      )}
                      {isInactive && (
                        <View style={[styles.badge, { backgroundColor: 'rgba(239, 68, 68, 0.2)' }]}>
                          <ThemeText style={[styles.badgeText, { color: '#ef4444' }]}>無効（停止中）</ThemeText>
                        </View>
                      )}
                    </View>
                    <View style={{ flexDirection: 'row', marginTop: 4, gap: 12 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Briefcase size={12} color={COLORS.textSecondary} />
                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginLeft: 4 }}>{staff?.jobType || staff?.profession || ''}</ThemeText>
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <MapPin size={12} color={COLORS.textSecondary} />
                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginLeft: 4 }}>{staff?.placement || staff?.department || ''}</ThemeText>
                      </View>
                    </View>
                  </TouchableOpacity>
                  {userRole === 'admin' && (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity style={[styles.miniBtn, { backgroundColor: 'rgba(56, 189, 248, 0.1)' }]} onPress={() => handleOpenRegistration(staff)}>
                        <Pencil size={18} color="#38bdf8" />
                      </TouchableOpacity>
                    </View>
                  )}
                  <TouchableOpacity style={styles.miniBtn} onPress={() => { setSelectedStaff(staff); setIsCalendarModalVisible(true); }}>
                    <Calendar size={18} color="#38bdf8" />
                  </TouchableOpacity>
                </View>
                {isMonthPreHire ? (
                  <View style={[styles.statsGrid, { justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(168, 85, 247, 0.08)', borderWidth: 1, borderColor: 'rgba(168, 85, 247, 0.2)' }]}>
                    <ThemeText variant="caption" color="#c084fc" bold>
                      {activeDate.getMonth() + 1}月は入職前（全体カレンダー・集計対象外 / 個人カレンダーから事前シフト作成可能）
                    </ThemeText>
                  </View>
                ) : (
                  <View style={styles.statsGrid}>
                    <View style={styles.statBox}><ThemeText variant="caption" color={COLORS.textSecondary}>平日</ThemeText><ThemeText bold>{stats?.workDays || 0}日</ThemeText></View>
                    <View style={styles.statBox}><ThemeText variant="caption" color={COLORS.textSecondary}>休出</ThemeText><ThemeText bold color="#f87171">{stats?.holidayWorkDays || 0}日</ThemeText></View>
                    <View style={styles.statBox}>
                      <ThemeText variant="caption" color={COLORS.textSecondary}>
                        残年休({cardData?.autoGrant ? `${cardData.autoGrant.periodStartYear}${cardData.autoGrant.isFiscalYear ? '年度' : '年'}` : `${activeYear}年`})
                      </ThemeText>
                      <ThemeText bold color="#38bdf8">
                        {cardData?.remLeaveText || '0.0日'}
                      </ThemeText>
                      {cardData?.autoGrant && (
                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 9, marginTop: 2, textAlign: 'center' }} numberOfLines={1}>
                          {cardData.autoGrant.periodStartYear}付与{cardData.autoGrant.totalDays}日 ({cardData.grantBreakdownText})
                        </ThemeText>
                      )}
                    </View>
                    <View style={styles.statBox}>
                      <ThemeText variant="caption" color={COLORS.textSecondary}>5日必修</ThemeText>
                      <ThemeText bold color={cardData?.mStatus?.isCompleted ? '#10b981' : '#f59e0b'} style={{ fontSize: 11 }}>
                        {cardData?.mStatus?.displayText || ''}
                      </ThemeText>
                    </View>
                  </View>
                )}
              </ThemeCard>
            );
          })}
        </View>
      </ScrollView>
      
      {/* Calendar Modal */}
      <StaffCalendarModal
        visible={isCalendarModalVisible}
        onClose={() => setIsCalendarModalVisible(false)}
        selectedStaff={selectedStaff}
        activeDate={activeDate}
        setActiveDate={setActiveDate}
        requests={requests}
        setRequests={setRequests}
        shifts={shifts}
        setShifts={setShifts}
        upsertLocalShifts={upsertLocalShifts}
        removeLocalShifts={removeLocalShifts}
        fetchShifts={fetchShifts}
        isPrivileged={isPrivileged}
        isAdminAuthenticated={isAdminAuthenticated}
        profile={profile}
        onDeleteRequest={onDeleteRequest}
        scheduleIndex={scheduleIndex}
        leaveStats={selectedStaffLeaveStats}
      />

      {/* ==================================================== */}
      {/* 1. 新規スタッフ登録モーダル (管理者専用) */}
      {/* ==================================================== */}
      {isNewStaffModalVisible && (
        <View style={styles.customModalOverlay}>
          <View style={styles.customModalBox}>
            <View style={styles.customModalHeader}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <UserPlus size={22} color="#38bdf8" />
                  <ThemeText variant="h2">新規スタッフ登録</ThemeText>
                </View>
                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 2 }}>
                  Auth 認証アカウントと Staff テーブルを同時に作成します
                </ThemeText>
              </View>
              <TouchableOpacity onPress={() => setIsNewStaffModalVisible(false)} style={styles.closeBtn}>
                <X size={20} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
              <View style={{ paddingVertical: 10 }}>
                {newStaffStatusMsg ? (
                  <View style={[styles.statusMsgBox, newStaffStatusMsg.includes('❌') ? styles.statusMsgError : styles.statusMsgSuccess]}>
                    <ThemeText bold style={{ color: newStaffStatusMsg.includes('❌') ? '#ef4444' : '#10b981', textAlign: 'center' }}>
                      {newStaffStatusMsg}
                    </ThemeText>
                  </View>
                ) : null}

                <ThemeText variant="label" style={{ marginBottom: 6 }}>氏名 <ThemeText color="#ef4444">*</ThemeText></ThemeText>
                <TextInput
                  style={styles.input}
                  placeholder="例: 山田 太郎"
                  placeholderTextColor="rgba(255,255,255,0.3)"
                  value={newName}
                  onChangeText={setNewName}
                />

                <ThemeText variant="label" style={{ marginBottom: 6, marginTop: 14 }}>メールアドレス（ログインID） <ThemeText color="#ef4444">*</ThemeText></ThemeText>
                <TextInput
                  style={styles.input}
                  placeholder="例: yamada@reha.local"
                  placeholderTextColor="rgba(255,255,255,0.3)"
                  value={newEmail}
                  onChangeText={setNewEmail}
                  autoCapitalize="none"
                  keyboardType="email-address"
                />

                <ThemeText variant="label" style={{ marginBottom: 6, marginTop: 14 }}>初期パスワード（6文字以上） <ThemeText color="#ef4444">*</ThemeText></ThemeText>
                <View style={styles.passwordInputContainer}>
                  <TextInput
                    style={[styles.input, { flex: 1, borderWidth: 0 }]}
                    placeholder="パスワードを入力"
                    placeholderTextColor="rgba(255,255,255,0.3)"
                    value={newPassword}
                    onChangeText={setNewPassword}
                    secureTextEntry={!showNewStaffPassword}
                    autoCapitalize="none"
                  />
                  <TouchableOpacity
                    style={styles.eyeBtn}
                    onPress={() => setShowNewStaffPassword(!showNewStaffPassword)}
                  >
                    {showNewStaffPassword ? <EyeOff size={18} color={COLORS.textSecondary} /> : <Eye size={18} color={COLORS.textSecondary} />}
                  </TouchableOpacity>
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>アプリ権限</ThemeText>
                <View style={styles.typeGrid}>
                  {APP_ROLES.map(r => (
                    <TouchableOpacity 
                      key={r} 
                      style={[styles.typeBtn, newAppRole === r && styles.typeBtnActive]} 
                      onPress={() => setNewAppRole(r)}
                    >
                      <ThemeText bold={newAppRole === r} color={newAppRole === r ? 'white' : COLORS.textSecondary}>{r}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>職種</ThemeText>
                <View style={styles.typeGrid}>
                  {JOB_TYPES.map(jt => (
                    <TouchableOpacity 
                      key={jt} 
                      style={[styles.typeBtn, newJobType === jt && styles.typeBtnActive]} 
                      onPress={() => setNewJobType(jt)}
                    >
                      <ThemeText bold={newJobType === jt} color={newJobType === jt ? 'white' : COLORS.textSecondary}>{jt}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>役職</ThemeText>
                <View style={styles.typeGrid}>
                  {TITLES.map(t => (
                    <TouchableOpacity 
                      key={t} 
                      style={[styles.typeBtn, newTitle === t && styles.typeBtnActive]} 
                      onPress={() => setNewTitle(t)}
                    >
                      <ThemeText bold={newTitle === t} color={newTitle === t ? 'white' : COLORS.textSecondary}>{t}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>配置</ThemeText>
                <View style={styles.typeGrid}>
                  {PLACEMENTS.map(p => (
                    <TouchableOpacity 
                      key={p} 
                      style={[styles.typeBtn, newPlacement === p && styles.typeBtnActive]} 
                      onPress={() => setNewPlacement(p)}
                    >
                      <ThemeText bold={newPlacement === p} color={newPlacement === p ? 'white' : COLORS.textSecondary}>{p}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>ステータス</ThemeText>
                <View style={styles.typeGrid}>
                  {STATUSES.filter(s => s !== '無効').map(s => (
                    <TouchableOpacity 
                      key={s} 
                      style={[styles.typeBtn, newStatus === s && styles.typeBtnActive]} 
                      onPress={() => setNewStatus(s)}
                    >
                      <ThemeText bold={newStatus === s} color={newStatus === s ? 'white' : COLORS.textSecondary}>{s}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                {/* 入職日・入職前表示設定（新規登録） */}
                <View style={{ marginTop: 12, padding: 12, backgroundColor: 'rgba(168, 85, 247, 0.06)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(168, 85, 247, 0.2)' }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <ThemeText variant="label" style={{ color: '#c084fc' }}>🌱 入職日（YYYY-MM-DD / 任意）</ThemeText>
                    {newHireDate ? (
                      <TouchableOpacity onPress={() => setNewHireDate('')} style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(239, 68, 68, 0.15)' }}>
                        <ThemeText variant="caption" color="#f87171" style={{ fontSize: 11 }}>クリア</ThemeText>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 8, fontSize: 11 }}>
                    未入力の場合は従来通り即時有効になります。未来日を指定すると入職日以降から自動で稼働対象になります。
                  </ThemeText>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={newHireDate}
                      onChange={(e: any) => setNewHireDate(e.target.value)}
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        color: '#ffffff',
                        fontSize: 14,
                        width: '100%',
                        boxSizing: 'border-box',
                        outline: 'none',
                        colorScheme: 'dark',
                        cursor: 'pointer',
                      }}
                    />
                  ) : (
                    <TouchableOpacity
                      style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                      onPress={() => {
                        const d = newHireDate ? new Date(newHireDate.replace(/-/g, '/')) : new Date();
                        setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                        setActiveLeaveDatePicker('newHire');
                      }}
                    >
                      <ThemeText color={newHireDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                        {newHireDate || '入職日を選択（未設定＝即時有効）'}
                      </ThemeText>
                      <Calendar size={16} color={COLORS.textSecondary} />
                    </TouchableOpacity>
                  )}

                  {(newHireDate || newStatus === '入職前') && (
                    <View style={{ marginTop: 12 }}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 6 }}>
                        入職前のカレンダー表示
                      </ThemeText>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                          style={[styles.typeBtn, { flex: 1 }, !newShowBeforeHire && styles.typeBtnActive]}
                          onPress={() => setNewShowBeforeHire(false)}
                        >
                          <ThemeText bold={!newShowBeforeHire} color={!newShowBeforeHire ? 'white' : COLORS.textSecondary} style={{ fontSize: 12 }}>
                            非表示（推奨）
                          </ThemeText>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.typeBtn, { flex: 1 }, newShowBeforeHire && styles.typeBtnActive]}
                          onPress={() => setNewShowBeforeHire(true)}
                        >
                          <ThemeText bold={newShowBeforeHire} color={newShowBeforeHire ? 'white' : COLORS.textSecondary} style={{ fontSize: 12 }}>
                            表示する
                          </ThemeText>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}
                </View>

                {/* 休日ローテーション開始日（配置転換予定日・新規登録） */}
                <View style={{ marginTop: 12, padding: 12, backgroundColor: 'rgba(14, 165, 233, 0.07)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.25)' }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <ThemeText variant="label" style={{ color: '#38bdf8' }}>🔄 休日ローテーション開始日（配置転換予定日 / YYYY-MM-DD）</ThemeText>
                    {newRotationStartDate ? (
                      <TouchableOpacity onPress={() => setNewRotationStartDate('')} style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(239, 68, 68, 0.15)' }}>
                        <ThemeText variant="caption" color="#f87171" style={{ fontSize: 11 }}>クリア</ThemeText>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 8, fontSize: 11 }}>
                    任意：訪問リハ等から病棟・外来へ配置転換が決まっている場合に入力します。開始日より前は対象外のまま維持され、開始日以降のシフト自動生成で事前に組み込まれます。
                  </ThemeText>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={newRotationStartDate}
                      onChange={(e: any) => setNewRotationStartDate(e.target.value)}
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        color: '#ffffff',
                        fontSize: 14,
                        width: '100%',
                        boxSizing: 'border-box',
                        outline: 'none',
                        colorScheme: 'dark',
                        cursor: 'pointer',
                      }}
                    />
                  ) : (
                    <TouchableOpacity
                      style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                      onPress={() => {
                        const d = newRotationStartDate ? new Date(newRotationStartDate.replace(/-/g, '/')) : new Date();
                        setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                        setActiveLeaveDatePicker('newRotationStart');
                      }}
                    >
                      <ThemeText color={newRotationStartDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                        {newRotationStartDate || '配置転換予定日を選択（任意）'}
                      </ThemeText>
                      <Calendar size={16} color={COLORS.textSecondary} />
                    </TouchableOpacity>
                  )}
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 10, marginBottom: 4, fontSize: 11 }}>
                    異動先所属メモ（任意・例：4F、外来、２F）
                  </ThemeText>
                  <TextInput
                    style={[styles.input, { paddingVertical: 10, fontSize: 14 }]}
                    placeholder="例: 4F（未入力可）"
                    placeholderTextColor="rgba(255,255,255,0.3)"
                    value={newNextPlacement}
                    onChangeText={setNewNextPlacement}
                  />
                </View>

                {/* 休日ローテーション終了日（新規登録） */}
                <View style={{ marginTop: 12, padding: 12, backgroundColor: 'rgba(239, 68, 68, 0.07)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(248, 113, 113, 0.25)' }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <ThemeText variant="label" style={{ color: '#f87171' }}>🛑 休日ローテーション終了日（任意 / YYYY-MM-DD）</ThemeText>
                    {newRotationEndDate ? (
                      <TouchableOpacity onPress={() => setNewRotationEndDate('')} style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(239, 68, 68, 0.15)' }}>
                        <ThemeText variant="caption" color="#f87171" style={{ fontSize: 11 }}>クリア</ThemeText>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 8, fontSize: 11 }}>
                    任意：退職・育休等の長期休暇入り・訪問リハ等への異動予定がある場合に入力します。終了日まではローテーション対象とし、終了日より後は自動的に除外されます。
                  </ThemeText>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={newRotationEndDate}
                      onChange={(e: any) => setNewRotationEndDate(e.target.value)}
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        color: '#ffffff',
                        fontSize: 14,
                        width: '100%',
                        boxSizing: 'border-box',
                        outline: 'none',
                        colorScheme: 'dark',
                        cursor: 'pointer',
                      }}
                    />
                  ) : (
                    <TouchableOpacity
                      style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                      onPress={() => {
                        const d = newRotationEndDate ? new Date(newRotationEndDate.replace(/-/g, '/')) : new Date();
                        setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                        setActiveLeaveDatePicker('newRotationEnd');
                      }}
                    >
                      <ThemeText color={newRotationEndDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                        {newRotationEndDate || 'ローテーション終了日を選択（任意）'}
                      </ThemeText>
                      <Calendar size={16} color={COLORS.textSecondary} />
                    </TouchableOpacity>
                  )}
                  {newRotationStartDate && newRotationEndDate && newRotationStartDate > newRotationEndDate ? (
                    <ThemeText variant="caption" color="#ef4444" bold style={{ marginTop: 6, fontSize: 11 }}>
                      ⚠️ 開始日（{newRotationStartDate}）が終了日（{newRotationEndDate}）より後になっています。
                    </ThemeText>
                  ) : null}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 6, marginTop: 14 }}>
                  {newTitle.includes('会計年度') ? '4月時点の付与年休数 (日数) (7.5h/日換算)' : '1月時点の付与年休数 (日数) (7.75h/日換算)'}
                </ThemeText>
                <TextInput
                  style={styles.input}
                  placeholder="例: 20"
                  placeholderTextColor="rgba(255,255,255,0.3)"
                  value={newInitialLeaveDays}
                  onChangeText={setNewInitialLeaveDays}
                  keyboardType="numeric"
                />
                <View style={{ marginTop: 8, padding: 10, borderRadius: 10, backgroundColor: 'rgba(56, 189, 248, 0.08)', borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.22)' }}>
                  <ThemeText variant="caption" color="#38bdf8" bold style={{ fontSize: 11 }}>
                    ✨ 年休の自動付与・繰越ルール（上限40日）
                  </ThemeText>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, marginTop: 2, lineHeight: 16 }}>
                    翌期以降（正職員: 毎年1/1、会計年度: 毎年4/1）は自動で「前年度残日数（端数切捨）＋ 20日（上限40日）」が算出されます。初年度や例外のみ上で手動設定してください。
                  </ThemeText>
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>休日設定 (自動割当条件)</ThemeText>
                <TouchableOpacity 
                  style={styles.selectRowBtn}
                  onPress={() => setShowNewHolidayPicker(true)}
                >
                  <ThemeText color="white">{newHolidaySetting ? '土日祝休み' : '設定なし'}</ThemeText>
                  <ChevronRight size={20} color={COLORS.textSecondary} />
                </TouchableOpacity>

                <View style={{ marginTop: 24, marginBottom: 16 }}>
                  <TouchableOpacity 
                    style={[styles.primaryActionBtn, isCreatingStaff && { opacity: 0.7 }]} 
                    onPress={handleCreateStaff}
                    disabled={isCreatingStaff}
                  >
                    {isCreatingStaff ? (
                      <ActivityIndicator color="white" style={{ marginRight: 8 }} />
                    ) : (
                      <UserPlus size={18} color="white" style={{ marginRight: 8 }} />
                    )}
                    <ThemeText bold color="white">
                      {isCreatingStaff ? '登録中...' : 'スタッフを新規登録する'}
                    </ThemeText>
                  </TouchableOpacity>
                </View>
              </View>
            </ScrollView>
          </View>
        </View>
      )}

      {/* ==================================================== */}
      {/* 2. 職員情報の編集モーダル (基本情報変更 + パスワード変更 + 削除/無効化) */}
      {/* ==================================================== */}
      {isRegistrationModalVisible && editingStaff && (
        <View style={styles.customModalOverlay}>
          <View style={styles.customModalBox}>
            <View style={styles.customModalHeader}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Pencil size={20} color="#38bdf8" />
                  <ThemeText variant="h2">職員情報の編集・管理</ThemeText>
                </View>
                <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 2 }}>
                  {`${editingStaff?.name || ''} さんの情報・アカウント設定`}
                </ThemeText>
              </View>
              <TouchableOpacity onPress={() => { setIsRegistrationModalVisible(false); setEditingStaff(null); }} style={styles.closeBtn}>
                <X size={20} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>
            
            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
              <View style={{ paddingVertical: 10 }}>
                {statusMsg ? (
                  <View style={[styles.statusMsgBox, statusMsg.includes('❌') ? styles.statusMsgError : styles.statusMsgSuccess]}>
                    <ThemeText bold style={{ color: statusMsg.includes('❌') ? '#ef4444' : '#10b981', textAlign: 'center' }}>
                      {statusMsg}
                    </ThemeText>
                  </View>
                ) : null}

                {/* --- セクション1: 基本情報 --- */}
                <ThemeText bold style={{ color: '#38bdf8', marginBottom: 12, fontSize: 15 }}>👤 基本情報（Auth & Staff 同期）</ThemeText>
                
                <ThemeText variant="label" style={{ marginBottom: 6 }}>氏名 <ThemeText color="#ef4444">*</ThemeText></ThemeText>
                <TextInput
                  style={styles.input}
                  placeholder="例: 山田 太郎"
                  placeholderTextColor="rgba(255,255,255,0.3)"
                  value={regName}
                  onChangeText={setRegName}
                />

                <ThemeText variant="label" style={{ marginBottom: 6, marginTop: 14 }}>メールアドレス（Auth ログインID） <ThemeText color="#ef4444">*</ThemeText></ThemeText>
                <TextInput
                  style={styles.input}
                  placeholder="例: yamada@example.com"
                  placeholderTextColor="rgba(255,255,255,0.3)"
                  value={regEmail}
                  onChangeText={setRegEmail}
                  autoCapitalize="none"
                  keyboardType="email-address"
                />

                <ThemeText variant="label" style={{ marginBottom: 6, marginTop: 14 }}>
                  {regTitle.includes('会計年度') ? '4月時点の付与年休数 (日数) (7.5h/日換算)' : '1月時点の付与年休数 (日数) (7.75h/日換算)'}
                </ThemeText>
                <TextInput
                  style={styles.input}
                  placeholder="例: 20"
                  placeholderTextColor="rgba(255,255,255,0.3)"
                  value={regInitialLeaveDays}
                  onChangeText={setRegInitialLeaveDays}
                  keyboardType="numeric"
                />

                <View style={{ marginTop: 10, padding: 10, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.03)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
                  <ThemeText variant="caption" color={COLORS.text} bold style={{ fontSize: 11, marginBottom: 6 }}>
                    📅 {regTitle.includes('会計年度') ? '年度別' : '年別'} 新規付与日数オーバーライド（任意・空欄は自動）
                  </ThemeText>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginBottom: 4 }}>
                        2026{regTitle.includes('会計年度') ? '年度' : '年'}
                      </ThemeText>
                      <TextInput
                        style={[styles.input, { paddingVertical: 8, textAlign: 'center' }]}
                        placeholder="自動"
                        placeholderTextColor="rgba(255,255,255,0.3)"
                        value={regGrantOverride2026}
                        onChangeText={setRegGrantOverride2026}
                        keyboardType="numeric"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginBottom: 4 }}>
                        2027{regTitle.includes('会計年度') ? '年度' : '年'}
                      </ThemeText>
                      <TextInput
                        style={[styles.input, { paddingVertical: 8, textAlign: 'center' }]}
                        placeholder="自動(20)"
                        placeholderTextColor="rgba(255,255,255,0.3)"
                        value={regGrantOverride2027}
                        onChangeText={setRegGrantOverride2027}
                        keyboardType="numeric"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginBottom: 4 }}>
                        2028{regTitle.includes('会計年度') ? '年度' : '年'}
                      </ThemeText>
                      <TextInput
                        style={[styles.input, { paddingVertical: 8, textAlign: 'center' }]}
                        placeholder="自動(20)"
                        placeholderTextColor="rgba(255,255,255,0.3)"
                        value={regGrantOverride2028}
                        onChangeText={setRegGrantOverride2028}
                        keyboardType="numeric"
                      />
                    </View>
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginTop: 6 }}>
                    ※ 初年度・2年目の個別付与（例: 2026=10日, 2027=15日）があるスタッフのみ入力してください。空欄の年は自動ルール（基準年は上の初期値、翌年以降は20日＋前年繰越・上限40日）が適用されます。
                  </ThemeText>
                </View>

                {editingStaffAutoGrantPreview && (
                  <View style={{ marginTop: 8, padding: 10, borderRadius: 10, backgroundColor: 'rgba(56, 189, 248, 0.08)', borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.22)' }}>
                    <ThemeText variant="caption" color="#38bdf8" bold style={{ fontSize: 11 }}>
                      ✨ 自動付与・繰越プレビュー（基本年20日／個別設定対応＋前年度繰越・端数切捨／上限40日）
                    </ThemeText>
                    <ThemeText variant="caption" color="white" style={{ fontSize: 11, marginTop: 4 }}>
                      当期（{editingStaffAutoGrantPreview.current.periodLabel}）：
                      <ThemeText bold color="#34d399"> {editingStaffAutoGrantPreview.current.totalDays}日 </ThemeText>
                      （{editingStaffAutoGrantPreview.currentBreakdown}）
                      {editingStaffAutoGrantPreview.current.isOverrideApplied ? ' [個別設定]' : ''}
                    </ThemeText>
                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 11, marginTop: 2 }}>
                      翌期見込（{editingStaffAutoGrantPreview.next.periodLabel}）：
                      <ThemeText bold color="#38bdf8"> {editingStaffAutoGrantPreview.next.totalDays}日 </ThemeText>
                      （{editingStaffAutoGrantPreview.nextBreakdown}）
                      {editingStaffAutoGrantPreview.next.isOverrideApplied ? ' [個別設定]' : ''}
                    </ThemeText>
                    <ThemeText variant="caption" color={COLORS.textSecondary} style={{ fontSize: 10, marginTop: 4 }}>
                      ※ 上の入力欄は基準年（{editingStaffAutoGrantPreview.current.baseStartYear}年{regTitle.includes('会計年度') ? '度' : ''}）の開始付与日数です。個別指定がない翌期以降はDBの手動更新なしで自動計算されます。
                    </ThemeText>
                  </View>
                )}

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>アプリ権限</ThemeText>
                <View style={styles.typeGrid}>
                  {APP_ROLES.map(r => (
                    <TouchableOpacity 
                      key={r} 
                      style={[styles.typeBtn, regAppRole === r && styles.typeBtnActive]} 
                      onPress={() => setRegAppRole(r)}
                    >
                      <ThemeText bold={regAppRole === r} color={regAppRole === r ? 'white' : COLORS.textSecondary}>{r}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>職種</ThemeText>
                <View style={styles.typeGrid}>
                  {JOB_TYPES.map(jt => (
                    <TouchableOpacity 
                      key={jt} 
                      style={[styles.typeBtn, regJobType === jt && styles.typeBtnActive]} 
                      onPress={() => setRegJobType(jt)}
                    >
                      <ThemeText bold={regJobType === jt} color={regJobType === jt ? 'white' : COLORS.textSecondary}>{jt}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>役職</ThemeText>
                <View style={styles.typeGrid}>
                  {TITLES.map(t => (
                    <TouchableOpacity 
                      key={t} 
                      style={[styles.typeBtn, regTitle === t && styles.typeBtnActive]} 
                      onPress={() => setRegTitle(t)}
                    >
                      <ThemeText bold={regTitle === t} color={regTitle === t ? 'white' : COLORS.textSecondary}>{t}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>配置</ThemeText>
                <View style={styles.typeGrid}>
                  {PLACEMENTS.map(p => (
                    <TouchableOpacity 
                      key={p} 
                      style={[styles.typeBtn, regPlacement === p && styles.typeBtnActive]} 
                      onPress={() => setRegPlacement(p)}
                    >
                      <ThemeText bold={regPlacement === p} color={regPlacement === p ? 'white' : COLORS.textSecondary}>{p}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>ステータス</ThemeText>
                <View style={styles.typeGrid}>
                  {STATUSES.map(s => (
                    <TouchableOpacity 
                      key={s} 
                      style={[styles.typeBtn, regStatus === s && styles.typeBtnActive]} 
                      onPress={() => setRegStatus(s)}
                    >
                      <ThemeText bold={regStatus === s} color={regStatus === s ? 'white' : COLORS.textSecondary}>{s}</ThemeText>
                    </TouchableOpacity>
                  ))}
                </View>

                {regStatus === '長期休暇' && (
                  <View style={{ marginTop: 12, padding: 12, backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
                    <ThemeText variant="label" style={{ marginBottom: 8, color: '#38bdf8' }}>長期休暇の期間指定</ThemeText>
                    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                      <View style={{ flex: 1 }}>
                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 4 }}>開始日</ThemeText>
                        {Platform.OS === 'web' ? (
                          <input
                            type="date"
                            value={regLeaveStartDate}
                            onChange={(e: any) => setRegLeaveStartDate(e.target.value)}
                            style={{
                              backgroundColor: 'rgba(255, 255, 255, 0.05)',
                              border: '1px solid rgba(255, 255, 255, 0.2)',
                              borderRadius: 8,
                              padding: '10px 12px',
                              color: '#ffffff',
                              fontSize: 14,
                              width: '100%',
                              boxSizing: 'border-box',
                              outline: 'none',
                              colorScheme: 'dark',
                              cursor: 'pointer',
                            }}
                          />
                        ) : (
                          <TouchableOpacity
                            style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                            onPress={() => {
                              const d = regLeaveStartDate ? new Date(regLeaveStartDate) : new Date();
                              setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                              setActiveLeaveDatePicker('start');
                            }}
                          >
                            <ThemeText color={regLeaveStartDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                              {regLeaveStartDate || '開始日を選択'}
                            </ThemeText>
                            <Calendar size={16} color={COLORS.textSecondary} />
                          </TouchableOpacity>
                        )}
                      </View>
                      <ThemeText color={COLORS.textSecondary} style={{ marginTop: 16 }}>〜</ThemeText>
                      <View style={{ flex: 1 }}>
                        <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 4 }}>終了日</ThemeText>
                        {Platform.OS === 'web' ? (
                          <input
                            type="date"
                            value={regLeaveEndDate}
                            onChange={(e: any) => setRegLeaveEndDate(e.target.value)}
                            style={{
                              backgroundColor: 'rgba(255, 255, 255, 0.05)',
                              border: '1px solid rgba(255, 255, 255, 0.2)',
                              borderRadius: 8,
                              padding: '10px 12px',
                              color: '#ffffff',
                              fontSize: 14,
                              width: '100%',
                              boxSizing: 'border-box',
                              outline: 'none',
                              colorScheme: 'dark',
                              cursor: 'pointer',
                            }}
                          />
                        ) : (
                          <TouchableOpacity
                            style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                            onPress={() => {
                              const d = regLeaveEndDate ? new Date(regLeaveEndDate) : new Date();
                              setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                              setActiveLeaveDatePicker('end');
                            }}
                          >
                            <ThemeText color={regLeaveEndDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                              {regLeaveEndDate || '終了日を選択'}
                            </ThemeText>
                            <Calendar size={16} color={COLORS.textSecondary} />
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  </View>
                )}

                {/* 入職日・入職前表示設定（編集） */}
                <View style={{ marginTop: 12, padding: 12, backgroundColor: 'rgba(168, 85, 247, 0.06)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(168, 85, 247, 0.2)' }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <ThemeText variant="label" style={{ color: '#c084fc' }}>🌱 入職日（YYYY-MM-DD / 任意）</ThemeText>
                    {regHireDate ? (
                      <TouchableOpacity onPress={() => setRegHireDate('')} style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(239, 68, 68, 0.15)' }}>
                        <ThemeText variant="caption" color="#f87171" style={{ fontSize: 11 }}>クリア</ThemeText>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 8, fontSize: 11 }}>
                    未入力の場合は従来通り即時有効です。入職日より前の日付ではカレンダー・集計・自動シフト生成から自動除外されます。
                  </ThemeText>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={regHireDate}
                      onChange={(e: any) => setRegHireDate(e.target.value)}
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        color: '#ffffff',
                        fontSize: 14,
                        width: '100%',
                        boxSizing: 'border-box',
                        outline: 'none',
                        colorScheme: 'dark',
                        cursor: 'pointer',
                      }}
                    />
                  ) : (
                    <TouchableOpacity
                      style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                      onPress={() => {
                        const d = regHireDate ? new Date(regHireDate.replace(/-/g, '/')) : new Date();
                        setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                        setActiveLeaveDatePicker('regHire');
                      }}
                    >
                      <ThemeText color={regHireDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                        {regHireDate || '入職日を選択（未設定＝即時有効）'}
                      </ThemeText>
                      <Calendar size={16} color={COLORS.textSecondary} />
                    </TouchableOpacity>
                  )}

                  {(regHireDate || regStatus === '入職前') && (
                    <View style={{ marginTop: 12 }}>
                      <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 6 }}>
                        入職前のカレンダー表示
                      </ThemeText>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                          style={[styles.typeBtn, { flex: 1 }, !regShowBeforeHire && styles.typeBtnActive]}
                          onPress={() => setRegShowBeforeHire(false)}
                        >
                          <ThemeText bold={!regShowBeforeHire} color={!regShowBeforeHire ? 'white' : COLORS.textSecondary} style={{ fontSize: 12 }}>
                            非表示（推奨）
                          </ThemeText>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.typeBtn, { flex: 1 }, regShowBeforeHire && styles.typeBtnActive]}
                          onPress={() => setRegShowBeforeHire(true)}
                        >
                          <ThemeText bold={regShowBeforeHire} color={regShowBeforeHire ? 'white' : COLORS.textSecondary} style={{ fontSize: 12 }}>
                            表示する
                          </ThemeText>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}
                </View>

                {/* 休日ローテーション開始日（配置転換予定日・編集） */}
                <View style={{ marginTop: 12, padding: 12, backgroundColor: 'rgba(14, 165, 233, 0.07)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.25)' }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <ThemeText variant="label" style={{ color: '#38bdf8' }}>🔄 休日ローテーション開始日（配置転換予定日 / YYYY-MM-DD）</ThemeText>
                    {regRotationStartDate ? (
                      <TouchableOpacity onPress={() => setRegRotationStartDate('')} style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(239, 68, 68, 0.15)' }}>
                        <ThemeText variant="caption" color="#f87171" style={{ fontSize: 11 }}>クリア</ThemeText>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 8, fontSize: 11 }}>
                    任意：訪問リハ等のローテーション対象外所属から配置転換が決まっている場合に入力します。開始日より前は対象外のまま維持され、開始日以降のシフト自動生成・ローテーションへ事前に組み込めます。
                  </ThemeText>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={regRotationStartDate}
                      onChange={(e: any) => setRegRotationStartDate(e.target.value)}
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        color: '#ffffff',
                        fontSize: 14,
                        width: '100%',
                        boxSizing: 'border-box',
                        outline: 'none',
                        colorScheme: 'dark',
                        cursor: 'pointer',
                      }}
                    />
                  ) : (
                    <TouchableOpacity
                      style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                      onPress={() => {
                        const d = regRotationStartDate ? new Date(regRotationStartDate.replace(/-/g, '/')) : new Date();
                        setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                        setActiveLeaveDatePicker('regRotationStart');
                      }}
                    >
                      <ThemeText color={regRotationStartDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                        {regRotationStartDate || '配置転換予定日を選択（任意）'}
                      </ThemeText>
                      <Calendar size={16} color={COLORS.textSecondary} />
                    </TouchableOpacity>
                  )}
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginTop: 10, marginBottom: 4, fontSize: 11 }}>
                    異動先所属メモ（任意・例：4F、外来、２F）
                  </ThemeText>
                  <TextInput
                    style={[styles.input, { paddingVertical: 10, fontSize: 14 }]}
                    placeholder="例: 4F（未入力可）"
                    placeholderTextColor="rgba(255,255,255,0.3)"
                    value={regNextPlacement}
                    onChangeText={setRegNextPlacement}
                  />
                </View>

                {/* 休日ローテーション終了日（編集） */}
                <View style={{ marginTop: 12, padding: 12, backgroundColor: 'rgba(239, 68, 68, 0.07)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(248, 113, 113, 0.25)' }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <ThemeText variant="label" style={{ color: '#f87171' }}>🛑 休日ローテーション終了日（任意 / YYYY-MM-DD）</ThemeText>
                    {regRotationEndDate ? (
                      <TouchableOpacity onPress={() => setRegRotationEndDate('')} style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(239, 68, 68, 0.15)' }}>
                        <ThemeText variant="caption" color="#f87171" style={{ fontSize: 11 }}>クリア</ThemeText>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 8, fontSize: 11 }}>
                    任意：退職・育休等の長期休暇入り・訪問リハ等への異動予定がある場合に入力します。終了日まではローテーション対象とし、終了日より後は自動的にローテーションおよび休出割当から除外されます。
                  </ThemeText>
                  {Platform.OS === 'web' ? (
                    <input
                      type="date"
                      value={regRotationEndDate}
                      onChange={(e: any) => setRegRotationEndDate(e.target.value)}
                      style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        color: '#ffffff',
                        fontSize: 14,
                        width: '100%',
                        boxSizing: 'border-box',
                        outline: 'none',
                        colorScheme: 'dark',
                        cursor: 'pointer',
                      }}
                    />
                  ) : (
                    <TouchableOpacity
                      style={[styles.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12 }]}
                      onPress={() => {
                        const d = regRotationEndDate ? new Date(regRotationEndDate.replace(/-/g, '/')) : new Date();
                        setLeavePickerMonth(isNaN(d.getTime()) ? new Date() : d);
                        setActiveLeaveDatePicker('regRotationEnd');
                      }}
                    >
                      <ThemeText color={regRotationEndDate ? 'white' : 'rgba(255,255,255,0.3)'}>
                        {regRotationEndDate || 'ローテーション終了日を選択（任意）'}
                      </ThemeText>
                      <Calendar size={16} color={COLORS.textSecondary} />
                    </TouchableOpacity>
                  )}
                  {regRotationStartDate && regRotationEndDate && regRotationStartDate > regRotationEndDate ? (
                    <ThemeText variant="caption" color="#ef4444" bold style={{ marginTop: 6, fontSize: 11 }}>
                      ⚠️ 開始日（{regRotationStartDate}）が終了日（{regRotationEndDate}）より後になっています。
                    </ThemeText>
                  ) : null}
                </View>

                <ThemeText variant="label" style={{ marginBottom: 8, marginTop: 14 }}>休日設定 (自動割当条件)</ThemeText>
                <TouchableOpacity 
                  style={styles.selectRowBtn}
                  onPress={() => setShowHolidayPicker(true)}
                >
                  <ThemeText color="white">{regHolidaySetting ? '土日祝休み' : '設定なし'}</ThemeText>
                  <ChevronRight size={20} color={COLORS.textSecondary} />
                </TouchableOpacity>

                <View style={{ marginTop: 20, marginBottom: 24 }}>
                  <TouchableOpacity 
                    style={[styles.primaryActionBtn, isSaving && { opacity: 0.7 }]} 
                    onPress={handleRegisterStaff}
                    disabled={isSaving}
                  >
                    {isSaving ? (
                      <ActivityIndicator color="white" style={{ marginRight: 8 }} />
                    ) : (
                      <Check size={20} color="white" style={{ marginRight: 8 }} />
                    )}
                    <ThemeText bold color="white">
                      {isSaving ? '保存中...' : '基本情報の変更を保存する'}
                    </ThemeText>
                  </TouchableOpacity>
                </View>

                {/* --- セクション2: パスワード強制変更 --- */}
                <View style={styles.subSectionBox}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <Key size={18} color="#f59e0b" />
                    <ThemeText bold style={{ color: '#f59e0b', fontSize: 15 }}>🔐 パスワード強制変更</ThemeText>
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 12 }}>
                    新しいパスワードを入力して即座に変更できます（ログイン認証に即時反映）
                  </ThemeText>

                  {passwordChangeMsg ? (
                    <View style={[styles.statusMsgBox, passwordChangeMsg.includes('❌') ? styles.statusMsgError : styles.statusMsgSuccess, { marginBottom: 10 }]}>
                      <ThemeText bold style={{ color: passwordChangeMsg.includes('❌') ? '#ef4444' : '#10b981', textAlign: 'center' }}>
                        {passwordChangeMsg}
                      </ThemeText>
                    </View>
                  ) : null}

                  <View style={styles.passwordInputContainer}>
                    <TextInput
                      style={[styles.input, { flex: 1, borderWidth: 0 }]}
                      placeholder="新しいパスワード（6文字以上）"
                      placeholderTextColor="rgba(255,255,255,0.3)"
                      value={newPasswordInput}
                      onChangeText={setNewPasswordInput}
                      secureTextEntry={!showNewPassword}
                      autoCapitalize="none"
                    />
                    <TouchableOpacity
                      style={styles.eyeBtn}
                      onPress={() => setShowNewPassword(!showNewPassword)}
                    >
                      {showNewPassword ? <EyeOff size={18} color={COLORS.textSecondary} /> : <Eye size={18} color={COLORS.textSecondary} />}
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity
                    style={[styles.warningActionBtn, isChangingPassword && { opacity: 0.7 }, { marginTop: 12 }]}
                    onPress={handleChangePassword}
                    disabled={isChangingPassword}
                  >
                    {isChangingPassword ? (
                      <ActivityIndicator color="white" style={{ marginRight: 8 }} />
                    ) : (
                      <Key size={16} color="white" style={{ marginRight: 8 }} />
                    )}
                    <ThemeText bold color="white">
                      {isChangingPassword ? 'パスワード変更中...' : 'パスワードを変更する'}
                    </ThemeText>
                  </TouchableOpacity>
                </View>

                {/* --- セクション3: アカウント無効化・削除 --- */}
                <View style={[styles.subSectionBox, { borderColor: 'rgba(239, 68, 68, 0.3)', marginTop: 20 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <ShieldAlert size={18} color="#ef4444" />
                    <ThemeText bold style={{ color: '#ef4444', fontSize: 15 }}>⚠️ アカウント操作・削除</ThemeText>
                  </View>
                  <ThemeText variant="caption" color={COLORS.textSecondary} style={{ marginBottom: 16 }}>
                    退職や休職時のアクセス停止（無効化）、または不要になったアカウントの完全削除を行います。
                  </ThemeText>

                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TouchableOpacity
                      style={[styles.dangerOutlineBtn, { flex: 1 }]}
                      onPress={handleDeactivateStaff}
                      disabled={isSaving}
                    >
                      <UserX size={16} color="#f87171" style={{ marginRight: 6 }} />
                      <ThemeText bold color="#f87171" style={{ fontSize: 13 }}>
                        無効化（停止）
                      </ThemeText>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.dangerFillBtn, { flex: 1 }]}
                      onPress={handlePermanentDeleteStaff}
                      disabled={isSaving}
                    >
                      <Trash2 size={16} color="white" style={{ marginRight: 6 }} />
                      <ThemeText bold color="white" style={{ fontSize: 13 }}>
                        完全削除
                      </ThemeText>
                    </TouchableOpacity>
                  </View>
                </View>

              </View>
            </ScrollView>
          </View>
        </View>
      )}

      {/* Holiday Setting Selection Modal (Edit Form) */}
      <Modal visible={showHolidayPicker} transparent animationType="fade">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.85)', justifyContent: 'center', alignItems: 'center' }}>
          <View style={{ width: '85%', backgroundColor: '#0f172a', borderRadius: 24, padding: 24, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <ThemeText variant="h2" style={{ marginBottom: 20 }}>休日設定 (自動割当条件)</ThemeText>
            
            <TouchableOpacity 
              style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)' }} 
              onPress={() => { setRegHolidaySetting(false); setShowHolidayPicker(false); }}
            >
              <ThemeText color={!regHolidaySetting ? '#38bdf8' : 'white'} style={{ fontSize: 18 }}>設定なし</ThemeText>
              {!regHolidaySetting && <Check size={20} color="#38bdf8" />}
            </TouchableOpacity>

            <TouchableOpacity 
              style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16 }} 
              onPress={() => { setRegHolidaySetting(true); setShowHolidayPicker(false); }}
            >
              <ThemeText color={regHolidaySetting ? '#38bdf8' : 'white'} style={{ fontSize: 18 }}>土日祝休み</ThemeText>
              {regHolidaySetting && <Check size={20} color="#38bdf8" />}
            </TouchableOpacity>

            <TouchableOpacity 
              style={{ marginTop: 24, height: 52, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.05)', justifyContent: 'center', alignItems: 'center' }} 
              onPress={() => setShowHolidayPicker(false)}
            >
              <ThemeText bold>キャンセル</ThemeText>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Holiday Setting Selection Modal (New Staff Form) */}
      <Modal visible={showNewHolidayPicker} transparent animationType="fade">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.85)', justifyContent: 'center', alignItems: 'center' }}>
          <View style={{ width: '85%', backgroundColor: '#0f172a', borderRadius: 24, padding: 24, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <ThemeText variant="h2" style={{ marginBottom: 20 }}>休日設定 (自動割当条件)</ThemeText>
            
            <TouchableOpacity 
              style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)' }} 
              onPress={() => { setNewHolidaySetting(false); setShowNewHolidayPicker(false); }}
            >
              <ThemeText color={!newHolidaySetting ? '#38bdf8' : 'white'} style={{ fontSize: 18 }}>設定なし</ThemeText>
              {!newHolidaySetting && <Check size={20} color="#38bdf8" />}
            </TouchableOpacity>

            <TouchableOpacity 
              style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16 }} 
              onPress={() => { setNewHolidaySetting(true); setShowNewHolidayPicker(false); }}
            >
              <ThemeText color={newHolidaySetting ? '#38bdf8' : 'white'} style={{ fontSize: 18 }}>土日祝休み</ThemeText>
              {newHolidaySetting && <Check size={20} color="#38bdf8" />}
            </TouchableOpacity>

            <TouchableOpacity 
              style={{ marginTop: 24, height: 52, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.05)', justifyContent: 'center', alignItems: 'center' }} 
              onPress={() => setShowNewHolidayPicker(false)}
            >
              <ThemeText bold>キャンセル</ThemeText>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Leave Date Picker Modal (Mobile Native Fallback) */}
      <Modal visible={!!activeLeaveDatePicker} transparent animationType="fade">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.85)', justifyContent: 'center', alignItems: 'center', padding: 16 }}>
          <View style={{ width: '90%', maxWidth: 360, backgroundColor: '#0f172a', borderRadius: 24, padding: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <ThemeText variant="h2">
                {activeLeaveDatePicker === 'start'
                  ? '休暇開始日を選択'
                  : activeLeaveDatePicker === 'end'
                  ? '休暇終了日を選択'
                  : activeLeaveDatePicker === 'regRotationStart' || activeLeaveDatePicker === 'newRotationStart'
                  ? '配置転換予定日を選択'
                  : activeLeaveDatePicker === 'regRotationEnd' || activeLeaveDatePicker === 'newRotationEnd'
                  ? '休日ローテーション終了日を選択'
                  : '入職日を選択'}
              </ThemeText>
              <TouchableOpacity onPress={() => setActiveLeaveDatePicker(null)}>
                <X size={20} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <TouchableOpacity 
                style={{ padding: 8 }} 
                onPress={() => setLeavePickerMonth(prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1))}
              >
                <ChevronLeft size={20} color="white" />
              </TouchableOpacity>
              <ThemeText bold variant="h2" style={{ fontSize: 16 }}>
                {`${leavePickerMonth.getFullYear()}年 ${leavePickerMonth.getMonth() + 1}月`}
              </ThemeText>
              <TouchableOpacity 
                style={{ padding: 8 }} 
                onPress={() => setLeavePickerMonth(prev => new Date(prev.getFullYear(), prev.getMonth() + 1, 1))}
              >
                <ChevronRight size={20} color="white" />
              </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', marginBottom: 8 }}>
              {['日', '月', '火', '水', '木', '金', '土'].map((d, i) => (
                <ThemeText 
                  key={d} 
                  style={{ flex: 1, textAlign: 'center', fontSize: 12, fontWeight: 'bold', color: i === 0 ? '#ef4444' : i === 6 ? '#38bdf8' : COLORS.textSecondary }}
                >
                  {d}
                </ThemeText>
              ))}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {(getMonthInfo(leavePickerMonth.getFullYear(), leavePickerMonth.getMonth()) || []).map((d, idx) => {
                if (d.empty) {
                  return <View key={`empty-${idx}`} style={{ width: `${100 / 7}%`, height: 40 }} />;
                }
                const isSelected =
                  activeLeaveDatePicker === 'start'
                    ? regLeaveStartDate === d.dateStr
                    : activeLeaveDatePicker === 'end'
                    ? regLeaveEndDate === d.dateStr
                    : activeLeaveDatePicker === 'regHire'
                    ? regHireDate === d.dateStr
                    : activeLeaveDatePicker === 'newHire'
                    ? newHireDate === d.dateStr
                    : activeLeaveDatePicker === 'regRotationStart'
                    ? regRotationStartDate === d.dateStr
                    : activeLeaveDatePicker === 'newRotationStart'
                    ? newRotationStartDate === d.dateStr
                    : activeLeaveDatePicker === 'regRotationEnd'
                    ? regRotationEndDate === d.dateStr
                    : newRotationEndDate === d.dateStr;
                return (
                  <TouchableOpacity
                    key={d.dateStr}
                    style={{
                      width: `${100 / 7}%`,
                      height: 40,
                      justifyContent: 'center',
                      alignItems: 'center',
                      borderRadius: 8,
                      backgroundColor: isSelected ? COLORS.primary : 'transparent',
                    }}
                    onPress={() => {
                      if (activeLeaveDatePicker === 'start') {
                        setRegLeaveStartDate(d.dateStr);
                      } else if (activeLeaveDatePicker === 'end') {
                        setRegLeaveEndDate(d.dateStr);
                      } else if (activeLeaveDatePicker === 'regHire') {
                        setRegHireDate(d.dateStr);
                      } else if (activeLeaveDatePicker === 'newHire') {
                        setNewHireDate(d.dateStr);
                      } else if (activeLeaveDatePicker === 'regRotationStart') {
                        setRegRotationStartDate(d.dateStr);
                      } else if (activeLeaveDatePicker === 'newRotationStart') {
                        setNewRotationStartDate(d.dateStr);
                      } else if (activeLeaveDatePicker === 'regRotationEnd') {
                        setRegRotationEndDate(d.dateStr);
                      } else if (activeLeaveDatePicker === 'newRotationEnd') {
                        setNewRotationEndDate(d.dateStr);
                      }
                      setActiveLeaveDatePicker(null);
                    }}
                  >
                    <ThemeText 
                      bold={isSelected} 
                      color={isSelected ? 'white' : d.isH ? '#ef4444' : 'white'}
                      style={{ fontSize: 13 }}
                    >
                      {d.day}
                    </ThemeText>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity 
                style={{ flex: 1, height: 44, borderRadius: 10, backgroundColor: 'rgba(239, 68, 68, 0.15)', borderWidth: 1, borderColor: 'rgba(239, 68, 68, 0.3)', justifyContent: 'center', alignItems: 'center' }} 
                onPress={() => {
                  if (activeLeaveDatePicker === 'start') setRegLeaveStartDate('');
                  else if (activeLeaveDatePicker === 'end') setRegLeaveEndDate('');
                  else if (activeLeaveDatePicker === 'regHire') setRegHireDate('');
                  else if (activeLeaveDatePicker === 'newHire') setNewHireDate('');
                  else if (activeLeaveDatePicker === 'regRotationStart') setRegRotationStartDate('');
                  else if (activeLeaveDatePicker === 'newRotationStart') setNewRotationStartDate('');
                  else if (activeLeaveDatePicker === 'regRotationEnd') setRegRotationEndDate('');
                  else if (activeLeaveDatePicker === 'newRotationEnd') setNewRotationEndDate('');
                  setActiveLeaveDatePicker(null);
                }}
              >
                <ThemeText bold color="#f87171">クリア</ThemeText>
              </TouchableOpacity>
              <TouchableOpacity 
                style={{ flex: 1, height: 44, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.08)', justifyContent: 'center', alignItems: 'center' }} 
                onPress={() => setActiveLeaveDatePicker(null)}
              >
                <ThemeText bold color="white">閉じる</ThemeText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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
    alignSelf: 'stretch',
    flexDirection: 'column'
  },
  header: { 
    padding: SPACING.md, 
    paddingTop: 10, 
    width: '100%', 
    maxWidth: '100%',
    alignItems: 'stretch',
    alignSelf: 'stretch'
  },
  input: {
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 12,
    padding: 14,
    color: 'white',
    fontSize: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    width: '100%'
  },
  wardScroll: { paddingVertical: 10, width: '100%' },
  wardTab: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)', marginRight: 8 },
  wardTabActive: { backgroundColor: '#38bdf8' },
  staffGrid: { gap: 12, width: '100%', alignItems: 'stretch' },
  staffCard: { padding: 16, borderRadius: 24, backgroundColor: 'rgba(30, 41, 59, 0.4)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.03)', width: '100%', alignItems: 'stretch' },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16, width: '100%', alignItems: 'center' },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(56, 189, 248, 0.15)', marginRight: 6, marginTop: 4 },
  badgeText: { fontSize: 10, color: '#38bdf8', fontWeight: 'bold' },
  miniBtn: { width: 44, height: 44, borderRadius: 14, backgroundColor: 'rgba(56, 189, 248, 0.1)', justifyContent: 'center', alignItems: 'center' },
  iconBtn: { padding: 8, backgroundColor: 'rgba(56, 189, 248, 0.1)', borderRadius: 10 },
  statsGrid: { flexDirection: 'row', backgroundColor: 'rgba(0,0,0,0.2)', borderRadius: 16, padding: 12, width: '100%' },
  statBox: { flex: 1, alignItems: 'center' },
  modalOverlay: { 
    flex: 1, 
    backgroundColor: 'rgba(0,0,0,0.85)', 
    justifyContent: 'flex-end', 
    alignItems: 'stretch',
    width: '100%'
  },
  calendarModal: { 
    backgroundColor: '#0f172a', 
    borderTopLeftRadius: 28, 
    borderTopRightRadius: 28, 
    padding: 12, 
    paddingTop: 20,
    maxHeight: '92%',
    width: '100%',
    alignSelf: 'stretch'
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, width: '100%' },
  calendarNav: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, width: '100%' },
  calendarContainer: { width: '100%', marginBottom: 10 },
  calendarRow: { flexDirection: 'row', width: '100%', justifyContent: 'space-between' },
  calendarHeaderCell: { flex: 1, height: 30, justifyContent: 'center', alignItems: 'center' },
  calendarDayCell: { 
    flex: 1, 
    height: 68, 
    justifyContent: 'center', 
    alignItems: 'center', 
    borderRadius: 12, 
    margin: 1,
    borderWidth: 1,
    borderColor: 'transparent',
    minWidth: 0
  },
  calendarDaySelected: { backgroundColor: 'rgba(56, 189, 248, 0.2)', borderColor: '#38bdf8' },
  statusLabelContainer: { height: 18, justifyContent: 'center', alignItems: 'center' },
  statusLabel: { fontSize: 9, fontWeight: 'bold', textAlign: 'center' },
  editorSection: { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.05)', paddingTop: 20 },
  typeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  typeBtn: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.05)', minWidth: 80, alignItems: 'center' },
  typeBtnActive: { backgroundColor: '#38bdf8' },
  hBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)', justifyContent: 'center', alignItems: 'center' },
  hBtnActive: { backgroundColor: '#38bdf8' },
  confirmBtn: { backgroundColor: '#38bdf8', padding: 16, borderRadius: 16, alignItems: 'center' },
  placeholderSection: { height: 100, justifyContent: 'center', alignItems: 'center' },
  adjustBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(56, 189, 248, 0.1)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  deleteBtn: { borderWidth: 1, borderColor: '#ef4444', padding: 16, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  
  // --- Admin Staff Management Specific Styles ---
  addStaffHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0284c7',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  customModalOverlay: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    zIndex: 99999,
    backgroundColor: 'rgba(0,0,0,0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  customModalBox: {
    width: '100%',
    maxWidth: 540,
    maxHeight: '92%',
    backgroundColor: '#0f172a',
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.5,
    shadowRadius: 20,
    elevation: 10,
    flexDirection: 'column',
  },
  customModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.08)',
    marginBottom: 10,
  },
  closeBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
  statusMsgBox: {
    padding: 10,
    borderRadius: 10,
    marginBottom: 14,
    borderWidth: 1,
  },
  statusMsgSuccess: {
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    borderColor: 'rgba(16, 185, 129, 0.3)',
  },
  statusMsgError: {
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    borderColor: 'rgba(239, 68, 68, 0.3)',
  },
  passwordInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    paddingRight: 10,
  },
  eyeBtn: {
    padding: 8,
  },
  selectRowBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 12,
    height: 52,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  primaryActionBtn: {
    height: 52,
    borderRadius: 12,
    backgroundColor: '#0284c7',
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
  },
  subSectionBox: {
    padding: 16,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.02)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  warningActionBtn: {
    height: 48,
    borderRadius: 12,
    backgroundColor: '#d97706',
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
  },
  dangerOutlineBtn: {
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#ef4444',
    backgroundColor: 'rgba(239, 68, 68, 0.08)',
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
  },
  dangerFillBtn: {
    height: 46,
    borderRadius: 12,
    backgroundColor: '#dc2626',
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
  },
});
