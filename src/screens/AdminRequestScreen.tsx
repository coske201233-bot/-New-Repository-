import React, { useState, useEffect, useMemo } from 'react';
import { StyleSheet, View, SafeAreaView, ScrollView, TouchableOpacity, Alert, Platform, ActivityIndicator } from 'react-native';
import { ThemeText } from '../components/ThemeText';
import { ThemeCard } from '../components/ThemeCard';
import { COLORS, SPACING, BORDER_RADIUS } from '../theme/theme';
import { ClipboardList, CheckCircle2, AlertCircle, Clock, Calendar, User, Search, Filter, ChevronLeft, RefreshCw } from 'lucide-react-native';
import { formatDate } from '../utils/dateUtils';
import { supabase } from '../utils/supabase';

interface AdminRequestScreenProps {
  requests: any[];
  approveRequest: (id: string, status: string) => void;
  handleBulkApprove: (ids: string[]) => Promise<void>;
  deleteRequest: (id: string) => void;
  handleReject: (id: string) => Promise<void>;
  onBack: () => void;
  fetchRequests?: (options?: any) => Promise<void>;
}

export const AdminRequestScreen: React.FC<AdminRequestScreenProps> = ({ 
  requests, approveRequest, handleBulkApprove, deleteRequest, handleReject, onBack, fetchRequests 
}) => {
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved'>('pending');
  const [isRefreshing, setIsRefreshing] = useState(false);

  // 画面表示時にサイレントで最新データを取得（クールダウン付きでタブ遷移を阻害しない）
  useEffect(() => {
    if (fetchRequests) {
      fetchRequests().catch(err => console.warn('[AdminRequestScreen] Auto fetchRequests error:', err));
    }
  }, [fetchRequests]);

  const handleRefresh = async () => {
    if (!fetchRequests || isRefreshing) return;
    setIsRefreshing(true);
    try {
      await fetchRequests({ force: true });
    } catch (err: any) {
      console.error('[AdminRequestScreen] Manual refresh error:', err);
    } finally {
      setIsRefreshing(false);
    }
  };

  
  const filteredRequests = useMemo(() => {
    let list = requests.filter(r => r && r.type !== '出勤' && r.type !== '公休' && r.status !== 'deleted' && r.status !== '削除' && r.status !== 'rejected' && r.status !== '却下' && r.status !== 'superseded');
    if (filter === 'pending') {
      list = list.filter(r => {
        const isApproved = r.status === 'approved' || r.status === '承認';
        return !isApproved && (r.status === 'pending' || r.status === '申請中' || !r.status);
      });
    } else if (filter === 'approved') {
      list = list.filter(r => r.status === 'approved' || r.status === '承認');
    }
    // Sort by date (newest first), then by updated time
    return [...list].sort((a, b) => {
      const dateA = a.date ? new Date(String(a.date).replace(/-/g, '/')).getTime() : 0;
      const dateB = b.date ? new Date(String(b.date).replace(/-/g, '/')).getTime() : 0;
      
      if (dateB !== dateA) return dateB - dateA;
      
      const timeA = new Date(a.updatedAt || a.createdAt || a.created_at || 0).getTime();
      const timeB = new Date(b.updatedAt || b.createdAt || b.created_at || 0).getTime();
      return timeB - timeA;
    });
  }, [requests, filter]);

  const handleApproveAll = async () => {
    const pendings = filteredRequests.filter(r => {
      const isApproved = r.status === 'approved' || r.status === '承認';
      return !isApproved && (r.status === 'pending' || r.status === '申請中' || !r.status);
    });
    if (pendings.length === 0) return;

    if (Platform.OS === 'web') {
      const confirmOk = window.confirm(`表示中の承認待ち申請 ${pendings.length} 件をすべて承認しますか？`);
      if (!confirmOk) return;
    }

    try {
      const ids = pendings.map(r => r.id);
      await handleBulkApprove(ids); // 親コンポーネントの正規関数を使用（ステートが同期される）
    } catch (err: any) {
      if (Platform.OS === 'web') window.alert("エラーが発生しました: " + err.message);
      else Alert.alert("エラー", err.message);
    }
  };

  const handleHardwiredApprove = async (id: string) => {
    try {
      await approveRequest(id, 'approved'); // 親コンポーネントの正規関数を使用
      if (Platform.OS === 'web') {
        window.alert("承認が完了しました！");
      }
    } catch (err: any) {
      if (Platform.OS === 'web') window.alert("承認エラー: " + err.message);
      else Alert.alert("エラー", err.message);
    }
  };

  const handleHardwiredReject = async (id: string) => {
    if (Platform.OS === 'web') {
      const confirmOk = window.confirm("この申請を却下しますか？\n（カレンダーからも削除されます）");
      if (!confirmOk) return;
    }

    try {
      await handleReject(id); // 親コンポーネントの正規関数を使用
    } catch (err: any) {
      if (Platform.OS === 'web') window.alert("却下エラー: " + err.message);
      else Alert.alert("エラー", err.message);
    }
  };

  const handleUndoApprove = async (id: string) => {
    if (Platform.OS === 'web') {
      const confirmOk = window.confirm("この申請の承認を取り消しますか？\n（シフトが承認前の元の状態に復元されます）");
      if (!confirmOk) return;
    }

    try {
      await approveRequest(id, 'pending');
      if (Platform.OS === 'web') {
        window.alert("承認を取り消しました（シフトが元の状態に復元されました）");
      } else {
        Alert.alert("完了", "承認を取り消しました（シフトが元の状態に復元されました）");
      }
    } catch (err: any) {
      if (Platform.OS === 'web') window.alert("取消エラー: " + err.message);
      else Alert.alert("エラー", err.message);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <ChevronLeft color={COLORS.text} size={24} />
        </TouchableOpacity>
        <ThemeText variant="h1" style={{ flex: 1, textAlign: 'center' }}>申請一覧・承認</ThemeText>
        <TouchableOpacity 
          onPress={handleRefresh} 
          disabled={isRefreshing}
          style={styles.refreshBtn}
          activeOpacity={0.7}
        >
          {isRefreshing ? (
            <ActivityIndicator size="small" color={COLORS.primary} />
          ) : (
            <RefreshCw size={20} color={COLORS.primary} />
          )}
        </TouchableOpacity>
      </View>

      <View style={styles.filterBar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
          <TouchableOpacity 
            style={[styles.filterChip, filter === 'all' && styles.filterChipActive]} 
            onPress={() => setFilter('all')}
          >
            <ThemeText variant="caption" color={filter === 'all' ? COLORS.background : COLORS.text}>すべて</ThemeText>
          </TouchableOpacity>
          <TouchableOpacity 
            style={[styles.filterChip, filter === 'pending' && styles.filterChipActive]} 
            onPress={() => setFilter('pending')}
          >
            <ThemeText variant="caption" color={filter === 'pending' ? COLORS.background : COLORS.text}>承認待ち</ThemeText>
          </TouchableOpacity>
          <TouchableOpacity 
            style={[styles.filterChip, filter === 'approved' && styles.filterChipActive]} 
            onPress={() => setFilter('approved')}
          >
            <ThemeText variant="caption" color={filter === 'approved' ? COLORS.background : COLORS.text}>承認済み</ThemeText>
          </TouchableOpacity>
        </ScrollView>
      </View>

      {filter === 'pending' && filteredRequests.length > 0 && (
        <View style={styles.bulkActionRow}>
          <ThemeText variant="caption" color={COLORS.textSecondary}>
            承認待ち: {filteredRequests.length}件
          </ThemeText>
          <TouchableOpacity style={styles.batchBtn} onPress={handleApproveAll}>
            <CheckCircle2 size={16} color="white" />
            <ThemeText style={styles.batchBtnText}>すべて承認する</ThemeText>
          </TouchableOpacity>
        </View>
      )}

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {filteredRequests.length === 0 ? (
          <View style={styles.emptyState}>
            <ClipboardList size={48} color="rgba(255,255,255,0.05)" />
            <ThemeText color={COLORS.textSecondary} style={{ marginTop: 16 }}>
              該当する申請はありません
            </ThemeText>
          </View>
        ) : (
          filteredRequests.map(item => {
            const isApproved = item.status === 'approved' || item.status === '承認';
            const isPending = !isApproved && (item.status === 'pending' || item.status === '申請中' || !item.status);
            
            return (
            <ThemeCard key={item.id} style={styles.requestCard}>
              <View style={styles.cardHeader}>
                <View style={styles.userInfo}>
                  <View style={styles.avatar}>
                    <ThemeText bold color={COLORS.primary}>{item.staffName?.[0] || '?'}</ThemeText>
                  </View>
                  <View>
                    <ThemeText bold>{item.staffName}</ThemeText>
                    <ThemeText variant="caption" color={COLORS.textSecondary}>対象日: {formatDate(item.date)}</ThemeText>
                  </View>
                </View>
                <View style={[
                  styles.statusBadge, 
                  { backgroundColor: isApproved ? 'rgba(34, 197, 94, 0.1)' : 'rgba(234, 179, 8, 0.1)' }
                ]}>
                  {isApproved ? (
                    <CheckCircle2 size={14} color="#22c55e" />
                  ) : (
                    <AlertCircle size={14} color="#eab308" />
                  )}
                  <ThemeText 
                    variant="caption" 
                    style={{ color: isApproved ? '#22c55e' : '#eab308', marginLeft: 4 }}
                  >
                    {isApproved ? '承認済み' : '承認待ち'}
                  </ThemeText>
                </View>
              </View>

              <View style={styles.cardBody}>
                <View style={styles.typeRow}>
                  <View style={[styles.typeBadge, { backgroundColor: 'rgba(56, 189, 248, 0.1)' }]}>
                    <ThemeText variant="caption" bold color="#38bdf8">{item.type}</ThemeText>
                  </View>
                  {item.type === '特休＋時間休' ? (
                    <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                      特休:{item.details?.specialHours}h + 時間休:{item.details?.hourlyHours}h (計:{item.hours}h)
                    </ThemeText>
                  ) : item.type === '振替＋時間休' ? (
                    <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                      振替:{item.details?.furikaeHours ?? 4}h + 時間休:{item.details?.hourlyHours ?? (item.hours ? Math.max(0, item.hours - 4) : 0)}h (計:{item.hours}h)
                    </ThemeText>
                  ) : (item.type === '振替7.75' || item.type === '振7.75') ? (
                    <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                      振替:7.75h (終日振休)
                    </ThemeText>
                  ) : (item.type === '振替7.5' || item.type === '振7.5') ? (
                    <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                      振替:7.5h (終日振休)
                    </ThemeText>
                  ) : (item.type === '振替4' || item.type === '振4') ? (
                    <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                      振替:4h (実働3.75h)
                    </ThemeText>
                  ) : (item.type === '振替3.75' || item.type === '振3.75') ? (
                    <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                      振替:3.75h (半日振休)
                    </ThemeText>
                  ) : (item.type === '振替3.5' || item.type === '振3.5') ? (
                    <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                      振替:3.5h (半日振休)
                    </ThemeText>
                  ) : (
                    (item.details?.duration || item.hours) ? (
                      <ThemeText variant="caption" bold style={{ color: COLORS.accent, marginLeft: 8 }}>
                        {item.details?.duration || item.hours}時間
                      </ThemeText>
                    ) : null
                  )}
                </View>
                <ThemeText variant="body" style={styles.reasonText}>
                  {item.reason || '（詳細なし）'}
                </ThemeText>
                {item.details?.startTime && (
                  <ThemeText variant="caption" color={COLORS.textSecondary}>
                    時間: {item.details.startTime} 〜 {item.details.endTime}
                  </ThemeText>
                )}
              </View>

              <View style={styles.cardActions}>
                {isPending ? (
                  <>
                    <TouchableOpacity 
                      style={[styles.actionBtn, styles.approveBtn]} 
                      onPress={() => handleHardwiredApprove(item.id)}
                    >
                      <CheckCircle2 size={16} color="white" />
                      <ThemeText variant="caption" color="white" bold style={{ marginLeft: 4 }}>承認</ThemeText>
                    </TouchableOpacity>
                    <TouchableOpacity 
                      style={[styles.actionBtn, styles.rejectBtn]} 
                      onPress={() => handleHardwiredReject(item.id)}
                    >
                      <ThemeText variant="caption" color={COLORS.danger}>却下</ThemeText>
                    </TouchableOpacity>
                  </>
                ) : (
                  <TouchableOpacity 
                    style={[styles.actionBtn, styles.undoBtn]} 
                    onPress={() => handleUndoApprove(item.id)}
                  >
                    <ThemeText variant="caption" color={COLORS.textSecondary}>承認を戻す</ThemeText>
                  </TouchableOpacity>
                )}
              </View>
            </ThemeCard>
          )})
        )}
      </ScrollView>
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
    flexDirection: 'row', 
    alignItems: 'center', 
    padding: SPACING.md, 
    marginTop: SPACING.md,
    width: '100%',
    alignSelf: 'stretch'
  },
  backBtn: { marginRight: 16 },
  filterBar: { borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)', paddingVertical: 8 },
  filterScroll: { paddingHorizontal: SPACING.md, gap: 8 },
  filterChip: { paddingHorizontal: 16, paddingVertical: 6, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  filterChipActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  bulkActionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: SPACING.md, marginTop: 12 },
  batchBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#10b981', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8, gap: 6 },
  batchBtnText: { color: 'white', fontWeight: 'bold', fontSize: 13 },
  scrollContent: { 
    padding: SPACING.md, 
    paddingBottom: 100,
    width: '100%',
    alignItems: 'stretch'
  },
  requestCard: { 
    marginBottom: SPACING.md, 
    padding: SPACING.md,
    width: '100%',
    alignSelf: 'stretch'
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 },
  userInfo: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(56, 189, 248, 0.1)', justifyContent: 'center', alignItems: 'center' },
  statusBadge: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: BORDER_RADIUS.full },
  cardBody: { backgroundColor: 'rgba(255,255,255,0.02)', padding: 10, borderRadius: 8, gap: 6 },
  typeRow: { flexDirection: 'row', alignItems: 'center' },
  typeBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4 },
  reasonText: { fontSize: 13, color: COLORS.text },
  cardActions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 12, gap: 8 },
  actionBtn: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  approveBtn: { backgroundColor: '#22c55e' },
  rejectBtn: { backgroundColor: 'rgba(239, 68, 68, 0.1)', borderWidth: 1, borderColor: 'rgba(239, 68, 68, 0.2)' },
  undoBtn: { backgroundColor: 'rgba(255,255,255,0.05)' },
  emptyState: { padding: 80, alignItems: 'center', justifyContent: 'center' },
  refreshBtn: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 20,
    backgroundColor: 'rgba(56, 189, 248, 0.1)',
  },
});
