import React, { useState, useEffect } from 'react';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import {
  StyleSheet,
  Text,
  View,
  Pressable,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  useFonts,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from '@expo-google-fonts/inter';
import { colors, radii, spacing, typography, fonts, fontFace, IOS } from '@repo/shared-ui';
import { Icon } from './components/Icon';
import { LivePulseScreen } from './screens/LivePulse';
import { TodayScreen as ApparelTodayScreen } from './screens/apparel/TodayScreen';
import { DayReport as HardwareDayReport } from './screens/hardware/ReportsScreen';
import { FloorObserverScreen } from './screens/FloorObserverScreen';
import { CatalogHub, CatalogView } from './screens/CatalogHub';
import { VoidApprovalsScreen } from './screens/VoidApprovals';
import { StaffPINsScreen } from './screens/StaffPINs';
import { SettingsScreen } from './screens/SettingsScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { InsightsHub, InsightsView } from './screens/InsightsHub';
import { TablesScreen } from './screens/TablesScreen';
import { AppStoreBottomBar, AppStoreTabKey } from './components/AppStoreBottomBar';
import { useAuthStore } from './stores/authStore';
import { ChangePasswordScreen } from './screens/ChangePasswordScreen';
import { SignInScreen } from './screens/SignInScreen';
import PosApp from '../../pos-app/src/App';
import { useEntryStore } from '../../pos-app/src/entry';
import './unifiedSession';
import { BranchPicker } from './components/BranchPicker';
import { Place, ScreenKey } from './portal/address';
import { openingPlace, usePageAddress } from './portal/usePageAddress';
import { navigationFor } from './portal/navigation';
import { SideNav } from './portal/SideNav';
import { useEntitlements, useVoidApprovals } from '@repo/api-client';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5000,
      refetchOnWindowFocus: true,
    },
  },
});

// In a browser this is the owners' portal, so it opens on their sign-in; on a phone the staff PIN sign-in comes first.
if (Platform.OS === 'web') useEntryStore.setState({ mode: 'owner' });

type TabType = ScreenKey;

/** From this width up, the web shows the portal's side menu instead of the phone's top and tab bars. */
const PORTAL_MIN_WIDTH = 960;

export function AdminAppMain(): React.JSX.Element {
  const [opening] = useState(openingPlace);
  const [activeTab, setActiveTab] = useState<TabType>(opening?.screen ?? 'LivePulse');
  const [insightsView, setInsightsView] = useState<InsightsView>(opening?.insights ?? 'reports');
  const [catalogView, setCatalogView] = useState<CatalogView>(opening?.catalog ?? 'items');
  const portal = useWindowDimensions().width >= PORTAL_MIN_WIDTH && Platform.OS === 'web';
  // The Dashboard tab reopens whichever half was open last: today's live numbers or the insights.
  const [dashboardView, setDashboardView] = useState<'LivePulse' | 'Insights'>('LivePulse');
  const { currentUser, activeBranchId, activeBranchName, branches } = useAuthStore();

  // Cancel requests only exist with the kitchen display; without it a KOT is cancelled at the till with a manager's PIN.
  const entitlements = useEntitlements();
  const hasKitchenScreen = !!entitlements.data?.modules.includes('kds');
  // Restaurants and cafés seat guests at tables (the API allows floors and tables for both).
  const hasTables = ['restaurant', 'cafe'].includes(entitlements.data?.category ?? '');
  const { data: pendingRequests = [] } = useVoidApprovals(activeBranchId, 'pending', hasKitchenScreen);
  const pendingCount = pendingRequests.length;
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const initials = (currentUser?.full_name ?? '?')
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const handleBottomTabSelect = (key: AppStoreTabKey) => {
    const target: Record<AppStoreTabKey, TabType> = {
      Dashboard: dashboardView,
      Tables: 'Tables',
      Menu: 'MenuBuilder',
      Staff: 'StaffPINs',
      Approvals: 'VoidApprovals',
    };
    setActiveTab(target[key]);
  };

  const handleNavigateFromScreen = (tab: string) => {
    if (tab === 'ZReports') {
      setInsightsView('reports');
      showDashboard('Insights');
    } else {
      setActiveTab(tab as TabType);
    }
  };

  const showDashboard = (view: 'LivePulse' | 'Insights') => {
    setDashboardView(view);
    setActiveTab(view);
  };

  const place: Place = { screen: activeTab, insights: insightsView, catalog: catalogView };
  const openPlace = (next: Place) => {
    if (next.insights) setInsightsView(next.insights);
    if (next.catalog) setCatalogView(next.catalog);
    if (next.screen === 'LivePulse' || next.screen === 'Insights') setDashboardView(next.screen);
    setActiveTab(next.screen);
  };
  usePageAddress(place, openPlace);

  const renderActiveScreen = () => {
    switch (activeTab) {
      case 'LivePulse':
        // Dress and hardware shops keep their sales in their own modules, which the live pulse (orders, bills, tables) does not read.
        if (entitlements.data?.category === 'apparel') return <ApparelTodayScreen />;
        if (entitlements.data?.category === 'hardware') return <HardwareDayReport />;
        return <LivePulseScreen onNavigateToTab={handleNavigateFromScreen} hasKitchenScreen={hasKitchenScreen} />;
      case 'Insights':
        return <InsightsHub view={insightsView} onChangeView={setInsightsView} hideSwitch={portal} />;
      case 'FloorObserver':
        return <FloorObserverScreen />;
      case 'Tables':
        return hasTables ? <TablesScreen /> : <LivePulseScreen onNavigateToTab={handleNavigateFromScreen} hasKitchenScreen={hasKitchenScreen} />;
      case 'MenuBuilder':
        return <CatalogHub view={catalogView} onChangeView={setCatalogView} hideSwitch={portal} />;
      case 'VoidApprovals':
        return hasKitchenScreen ? <VoidApprovalsScreen /> : <LivePulseScreen onNavigateToTab={handleNavigateFromScreen} hasKitchenScreen={false} />;
      case 'StaffPINs':
        return <StaffPINsScreen />;
      case 'Settings':
        return <SettingsScreen />;
      case 'Profile':
        return <ProfileScreen />;
    }
  };

  if (portal) {
    const category = entitlements.data?.category;
    const groups = navigationFor({
      category,
      hasTables,
      hasKitchenScreen,
      hasStock: category === 'apparel' || category === 'hardware' || !!entitlements.data?.modules.includes('inventory'),
    });
    return (
      <View style={styles.portal}>
        <SideNav
          groups={groups}
          current={place}
          onOpen={openPlace}
          branchName={activeBranchName}
          onChangeBranch={branches.length > 1 ? () => setBranchPickerOpen(true) : undefined}
          userName={currentUser?.full_name ?? 'Owner'}
          initials={initials}
          pendingApprovals={pendingCount}
        />
        <View style={styles.portalMain} role="main">
          <View style={styles.portalPage}>{renderActiveScreen()}</View>
        </View>
        <BranchPicker visible={branchPickerOpen} onClose={() => setBranchPickerOpen(false)} />
      </View>
    );
  }

  return (
    // No bottom edge: screens run to the very bottom behind the floating tab bar, which places itself above the home indicator.
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <StatusBar style="dark" />

      {/* Top bar: where you are and who you are */}
      <View style={styles.topBar}>
        <Pressable
          style={{ flex: 1 }}
          onPress={() => branches.length > 1 && setBranchPickerOpen(true)}
          disabled={branches.length <= 1}
          accessibilityRole="button"
          accessibilityLabel={branches.length > 1 ? `Branch: ${activeBranchName}. Change branch` : `Branch: ${activeBranchName}`}
        >
          <Text style={styles.branchLabel}>Branch</Text>
          <View style={styles.branchRow}>
            <Text style={styles.branchName} numberOfLines={1}>{activeBranchName}</Text>
            {branches.length > 1 ? <Icon name="chevron-down" size={18} color={colors.textSecondary} /> : null}
          </View>
        </Pressable>

        <View style={styles.topRightRow}>
          <Pressable
            style={({ pressed }) => [styles.iconBtn, pressed ? { backgroundColor: colors.surfaceBorder } : null]}
            onPress={() => {
              setActiveTab('Settings');
            }}
            accessibilityRole="button"
            accessibilityLabel="Settings"
            hitSlop={6}
          >
            <Icon name="settings" size={18} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => setActiveTab('Profile')}
            accessibilityRole="button"
            accessibilityLabel={`Your profile (signed in as ${currentUser?.full_name ?? 'owner'})`}
            hitSlop={6}
            style={({ pressed }) => [styles.avatar, activeTab === 'Profile' ? styles.avatarActive : null, pressed ? { opacity: 0.8 } : null]}
          >
            <Text style={styles.avatarText}>{initials}</Text>
          </Pressable>
        </View>
      </View>

      {/* Main Screen Body */}
      {activeTab === 'LivePulse' || activeTab === 'Insights' ? (
        <View style={styles.dashSwitchWrap}>
          <View style={styles.dashSwitch} accessibilityRole="tablist">
            {([['LivePulse', 'Today'], ['Insights', 'Insights']] as const).map(([key, text]) => (
              <Pressable
                key={key}
                onPress={() => showDashboard(key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: activeTab === key }}
                style={[styles.dashSegment, activeTab === key ? styles.dashSegmentActive : null]}
              >
                <Text style={[styles.dashSegmentText, activeTab === key ? styles.dashSegmentTextActive : null]}>{text}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
      <View style={styles.screenContainer}>{renderActiveScreen()}</View>

      {/* iOS App Store Styled Bottom Bar */}
      <AppStoreBottomBar
        currentTab={activeTab}
        onSelectTab={handleBottomTabSelect}
        pendingApprovalsCount={pendingCount}
        showApprovals={hasKitchenScreen}
        category={entitlements.data?.category}
        showTables={hasTables}
      />

      <BranchPicker visible={branchPickerOpen} onClose={() => setBranchPickerOpen(false)} />
    </SafeAreaView>
  );
}

export default function App(): React.JSX.Element {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  // Hold the first frame until Inter is ready so text never jumps between faces.
  // If loading fails, carry on with the system font rather than blocking the app.
  const status = useAuthStore((s) => s.status);
  const restore = useAuthStore((s) => s.restore);
  const mode = useEntryStore((s) => s.mode);
  const setMode = useEntryStore((s) => s.setMode);
  const setToOwner = useEntryStore((s) => s.setToOwner);

  // The staff sign-in offers a way back to the owner sign-in.
  useEffect(() => setToOwner(() => setMode('owner')), [setToOwner, setMode]);

  useEffect(() => {
    void restore();
  }, [restore]);

  useEffect(() => {
    // Never show one account's cached data to the next person who signs in.
    if (status === 'signed_out') queryClient.clear();
  }, [status]);

  if ((!fontsLoaded && !fontError) || status === 'restoring') {
    return <View style={styles.container} />;
  }

  // Signed in as an owner or manager: always the admin screens. Otherwise the person picks how to sign in, and the till
  // (tables, orders, kitchen) is what a staff sign-in opens, by the role the server gave them.
  if (status !== 'signed_in' && mode === 'staff') return <PosApp />;

  // Android draws apps edge to edge: without safe areas the top bar sits under the status bar and the tab bar under the
  // navigation bar. The sign-in screen gets the same insets as the signed-in app.
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        {status === 'signed_in' ? (
          <AdminAppMain />
        ) : (
          <SafeAreaView style={styles.container}>
            {status === 'password_change' ? <ChangePasswordScreen /> : <SignInScreen />}
          </SafeAreaView>
        )}
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  portal: { flex: 1, flexDirection: 'row', backgroundColor: colors.background },
  portalMain: { flex: 1, minWidth: 0, alignItems: 'center' },
  // Wide enough for tables and charts, narrow enough that a row's label and its amount still read as one line.
  portalPage: { flex: 1, width: '100%', maxWidth: 1080, paddingTop: spacing.md },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    // iOS: a large-title header on the grouped grey, with no dividing line.
    backgroundColor: IOS ? colors.background : colors.surface,
    borderBottomWidth: IOS ? 0 : StyleSheet.hairlineWidth,
    borderBottomColor: colors.surfaceBorder,
  },
  greeting: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  branchLabel: {
    ...typography.caption,
    color: colors.textMuted,
  },
  branchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  onlineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.success,
    marginRight: spacing.sm,
  },
  branchName: {
    ...(IOS ? typography.display : typography.h2),
    color: colors.text,
    flexShrink: 1,
  },
  topRightRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginLeft: spacing.md,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceLight,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  avatarActive: {
    borderWidth: 2,
    borderColor: colors.primaryLight,
  },
  avatarText: {
    color: colors.textInverse,
    fontSize: 14,
    ...fontFace.bold,
  },
  // Screens run the full height and scroll behind the floating glass tab bar; each list leaves BOTTOM_BAR_CLEARANCE at its end.
  screenContainer: {
    flex: 1,
  },
  dashSwitchWrap: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  dashSwitch: { flexDirection: 'row', backgroundColor: colors.surfaceLight, borderRadius: radii.md, padding: 3 },
  dashSegment: { flex: 1, minHeight: 34, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm },
  dashSegmentActive: { backgroundColor: colors.surface },
  dashSegmentText: { fontSize: 13, ...fontFace.medium, color: colors.textSecondary },
  dashSegmentTextActive: { color: colors.text, ...fontFace.semibold },
});
