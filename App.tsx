import React, { useState, useEffect, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, StatusBar, StyleSheet, View, LogBox, BackHandler, ToastAndroid, Platform, ActivityIndicator, Image } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ThemeProvider, useAppTheme } from './src/contexts/ThemeContext';
import { LanguageProvider, useLanguage } from './src/contexts/LanguageContext';
import { colors } from './src/styles/theme';
import { Storage } from './src/utils/storage';
import { ChildDaemon } from './src/services/childDaemon';
import { ParentalRepository } from './src/data/parentalRepository';
import { autoSyncContactsOnFirstLogin } from './src/services/ContactService';
import { requestAllPermissionsOnFirstLogin } from './src/services/PermissionService';

// Import Screens
import { LoginScreen } from './src/screens/LoginScreen';
import { SignUpScreen } from './src/screens/SignUpScreen';
import { DashboardScreen } from './src/screens/DashboardScreen';
import { GeoTrackingScreen } from './src/screens/GeoTrackingScreen';
import { ParentalControlScreen } from './src/screens/ParentalControlScreen';
import { MalwareAnalysisScreen } from './src/screens/MalwareAnalysisScreen';
import { CallerIntelligenceScreen } from './src/screens/CallerIntelligenceScreen';
import { CallDetectionScreen } from './src/screens/CallDetectionScreen';
import { ChildLinkScreen } from './src/screens/ChildLinkScreen';
import { ChildModeScreen } from './src/screens/ChildModeScreen';
import { VulnerabilityDetectionScreen } from './src/screens/VulnerabilityDetectionScreen';
import { ChildDashboardScreen } from './src/screens/ChildDashboardScreen';
import { AdminLogsScreen } from './src/screens/AdminLogsScreen';
import { DeviceRoleSelectionScreen } from './src/screens/DeviceRoleSelectionScreen';
import { TwoStepBindingScreen } from './src/screens/TwoStepBindingScreen';
import { ChildPermissionsScreen } from './src/screens/ChildPermissionsScreen';

type ScreenName =
  | 'Login'
  | 'SignUp'
  | 'Dashboard'
  | 'GeoTracking'
  | 'ParentalControl'
  | 'MalwareAnalysis'
  | 'CallerIntelligence'
  | 'CallDetection'
  | 'ChildLink'
  | 'ChildPermissions'
  | 'ChildMode'
  | 'VulnerabilityDetection'
  | 'ChildDashboard'
  | 'AdminLogs'
  | 'DeviceRoleSelection'
  | 'TwoStepBinding';

import { Text, TouchableOpacity } from 'react-native';

interface ErrorBoundaryProps {
  onReset: () => void;
  colors: any;
  t: (key: string) => string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ScreenErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: any) {
    console.error('[ScreenErrorBoundary] Caught error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      const { colors, onReset, t } = this.props;
      return (
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: colors?.background || '#090d16' }}>
          <Text style={{ color: '#ef4444', fontSize: 18, fontWeight: 'bold', marginBottom: 8, textAlign: 'center' }}>
            {t('Something went wrong')}
          </Text>
          <Text style={{ color: colors?.textMuted || '#94a3b8', fontSize: 13, marginBottom: 20, textAlign: 'center', lineHeight: 18 }}>
            {this.state.error?.message || 'An unexpected issue occurred while rendering this module.'}
          </Text>
          <TouchableOpacity
            style={{ backgroundColor: '#6366f1', paddingHorizontal: 20, paddingVertical: 12, borderRadius: 14 }}
            onPress={() => {
              this.setState({ hasError: false, error: null });
              onReset();
            }}
          >
            <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 14 }}>{t('Return to Dashboard')}</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

function AppContent({
  renderScreen,
  onResetToDashboard,
}: {
  renderScreen: () => React.ReactNode;
  onResetToDashboard: () => void;
}) {
  const { colors, mode } = useAppTheme();
  const { t } = useLanguage();

  return (
    <SafeAreaProvider>
      <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['top', 'left', 'right']}>
        <StatusBar barStyle={mode === 'dark' ? 'light-content' : 'dark-content'} backgroundColor={colors.background} />
        <View style={styles.safeArea}>
          <ScreenErrorBoundary onReset={onResetToDashboard} colors={colors} t={t}>
            {renderScreen()}
          </ScreenErrorBoundary>
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function AppNavigator() {
  const { t } = useLanguage();
  const [isInitializing, setIsInitializing] = useState(true);
  const [currentScreen, setCurrentScreen] = useState<ScreenName>('DeviceRoleSelection');
  const [screenStack, setScreenStack] = useState<ScreenName[]>(['DeviceRoleSelection']);
  const [signUpSuccessMessage, setSignUpSuccessMessage] = useState('');
  const lastBackPressRef = useRef<number>(0);
  const currentScreenRef = useRef<ScreenName>('DeviceRoleSelection');

  useEffect(() => {
    currentScreenRef.current = currentScreen;
  }, [currentScreen]);

  const navigateTo = useCallback((screen: ScreenName, replace = false) => {
    currentScreenRef.current = screen;
    setCurrentScreen(screen);
    setScreenStack(prev => {
      if (replace) {
        return [...prev.slice(0, -1), screen];
      }
      if (prev[prev.length - 1] === screen) {
        return prev;
      }
      return [...prev, screen];
    });
  }, []);

  const goBack = useCallback(() => {
    setScreenStack(prev => {
      if (prev.length > 1) {
        const nextStack = [...prev];
        nextStack.pop();
        const prevScreen = nextStack[nextStack.length - 1];
        setCurrentScreen(prevScreen);
        return nextStack;
      } else {
        if (currentScreen !== 'Dashboard' && currentScreen !== 'DeviceRoleSelection' && currentScreen !== 'ChildMode') {
          setCurrentScreen('Dashboard');
          return ['Dashboard'];
        }
        return prev;
      }
    });
  }, [currentScreen]);

  // Android hardware & gesture back button handling
  useEffect(() => {
    const onHardwareBackPress = () => {
      // If we are in sub-screens, navigate back rather than closing the app
      if (
        currentScreen !== 'Dashboard' &&
        currentScreen !== 'DeviceRoleSelection' &&
        currentScreen !== 'ChildMode'
      ) {
        goBack();
        return true; // handled
      }

      // If on Dashboard or root screen, prompt before closing or double tap to exit
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        return false; // let the system exit
      }
      lastBackPressRef.current = now;
      if (Platform.OS === 'android') {
        ToastAndroid.show(t('Press back again to exit'), ToastAndroid.SHORT);
      }
      return true;
    };

    const backSub = BackHandler.addEventListener('hardwareBackPress', onHardwareBackPress);
    return () => backSub.remove();
  }, [currentScreen, goBack, t]);

  useEffect(() => {
    LogBox.ignoreAllLogs();

    async function resolveSessionNavigation(isResume = false) {
      try {
        if (isResume && (currentScreenRef.current === 'ChildPermissions' || currentScreenRef.current === 'ChildLink')) {
          return;
        }
        console.log(`[App] Checking session (${isResume ? 'resume' : 'mount'})...`);
        const token = await Storage.getAuthToken();
        const profile = await Storage.getUserProfile();
        const deviceRole = await Storage.getDeviceRole();
        const legacyRole = await Storage.getAssignedRole();
        const childId = await Storage.getChildId();
        let childSession: any = null;
        try {
          const rawChildSession =
            (await AsyncStorage.getItem('@aepttas_child_session')) ||
            (await AsyncStorage.getItem('aepttas_child_session'));
          childSession = rawChildSession ? JSON.parse(rawChildSession) : null;
        } catch {}
        const isExistingUser = await Storage.getIsExistingUser();

        // Explicit immutable role check: ONLY route to ChildMode when @aepttas_device_role === 'child'
        // (or migrating a pre-existing un-flagged child_session when @aepttas_device_role is unset)
        const effectiveRole: 'parent' | 'child' | '' =
          deviceRole === 'parent' || deviceRole === 'child'
            ? deviceRole
            : legacyRole === 'PARENT' || Boolean(token || profile)
            ? 'parent'
            : legacyRole === 'CHILD' || childSession?.role === 'child' || childSession?.device_linked === true
            ? 'child'
            : '';

        if (effectiveRole && !deviceRole) {
          await Storage.setDeviceRole(effectiveRole);
        }

        if (effectiveRole === 'child') {
          if (isResume && currentScreenRef.current === 'ChildPermissions') {
            return;
          }
          if (!childId && childSession?.child_id) {
            await Storage.setChildId(String(childSession.child_id));
          }
          let permsDone = false;
          try {
            permsDone = (await AsyncStorage.getItem('@aepttas_child_permissions_done')) === 'true';
          } catch {}

          if (!permsDone) {
            console.log('[Auth] Child role active, permissions incomplete -> routing to ChildPermissions...');
            currentScreenRef.current = 'ChildPermissions';
            setCurrentScreen('ChildPermissions');
            setScreenStack(['ChildPermissions']);
            return;
          }

          console.log('[Auth] @aepttas_device_role === "child". Locking to ChildMode...');
          try {
            ChildDaemon.startDaemon();
          } catch (daemonErr) {
            console.warn('[App] ChildDaemon startup warning:', daemonErr);
          }
          currentScreenRef.current = 'ChildMode';
          setCurrentScreen('ChildMode');
          setScreenStack(['ChildMode']);
          return;
        }

        // Strict Parent guard: never enter ChildMode / ChildDashboard on token refresh or resume
        if (effectiveRole === 'parent') {
          if (token && token.startsWith('aepttas_tok.') && profile) {
            if (isResume) {
              setCurrentScreen(prev =>
                prev === 'ChildMode' || prev === 'ChildDashboard' || prev === 'Login' || prev === 'DeviceRoleSelection'
                  ? 'Dashboard'
                  : prev
              );
              return;
            }
            console.log('[Auth] Active parent session found. Auto-routing to Dashboard...');
            if (profile && (profile.user_id || profile.email)) {
              try {
                const backendCheck = await ParentalRepository.checkParentLinked(profile.user_id, profile.email);
                if (backendCheck?.is_linked && backendCheck?.linked_child) {
                  await Storage.setLinkedChild(backendCheck.linked_child);
                }
              } catch (e) {
                console.warn('[App] Backend link check failed during launch:', e);
              }
            }
            setCurrentScreen('Dashboard');
            setScreenStack(['Dashboard']);
            requestAllPermissionsOnFirstLogin(profile?.email).catch(e => console.warn('[App] Session restore permission error:', e));
          } else {
            // JWT / session expired or signed out while parent role active -> return to Parent Login (never ChildDashboard)
            setCurrentScreen('Login');
            setScreenStack(['Login']);
          }
          return;
        }

        if (isResume) return;

        if (isExistingUser) {
          console.log('[Auth] Existing user found without active session. Routing to Login...');
          setCurrentScreen('Login');
          setScreenStack(['Login']);
        } else {
          console.log('[Auth] Brand new user. Showing DeviceRoleSelection...');
          setCurrentScreen('DeviceRoleSelection');
          setScreenStack(['DeviceRoleSelection']);
        }
      } catch (error) {
        console.error('[Auth] Session restoration check failed:', error);
        if (!isResume) {
          setCurrentScreen('Login');
          setScreenStack(['Login']);
        }
      } finally {
        if (!isResume) {
          setIsInitializing(false);
        }
      }
    }

    resolveSessionNavigation(false);

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        resolveSessionNavigation(true);
      }
    });
    return () => {
      appStateSub.remove();
    };
  }, []);

  const handleSignOut = async () => {
    await Storage.clear();
    await Storage.setIsExistingUser(true);
    ChildDaemon.stopDaemon();
    setCurrentScreen('Login');
    setScreenStack(['Login']);
  };

  const handleChildUnlinked = async () => {
    ChildDaemon.stopDaemon();
    await Storage.clearDeviceRole();
    await Storage.setChildId('');
    await Storage.setLinkedChild(null);
    await Promise.all([
      AsyncStorage.removeItem('@aepttas_child_session'),
      AsyncStorage.removeItem('aepttas_child_session'),
      AsyncStorage.removeItem('@aepttas_child_permissions_done'),
    ]).catch(() => {});
    setCurrentScreen('DeviceRoleSelection');
    setScreenStack(['DeviceRoleSelection']);
  };

  const renderScreen = () => {
    switch (currentScreen) {
      case 'DeviceRoleSelection':
        return (
          <DeviceRoleSelectionScreen
            onSelectParent={() => navigateTo('Login')}
            onSelectChild={() => navigateTo('ChildLink')}
            onViewBindingCode={() => navigateTo('TwoStepBinding')}
          />
        );
      case 'Login':
        return (
          <LoginScreen
            onSignInSuccess={async (isLinked, userEmail) => {
              setSignUpSuccessMessage('');
              if (userEmail === 'admin@gmail.com') {
                navigateTo('AdminLogs');
              } else {
                await Storage.setDeviceRole('parent');
                await Storage.setChildId('');
                await Promise.all([
                  AsyncStorage.removeItem('@aepttas_child_session'),
                  AsyncStorage.removeItem('aepttas_child_session'),
                ]).catch(() => {});
                setCurrentScreen('Dashboard');
                setScreenStack(['Dashboard']);
                requestAllPermissionsOnFirstLogin(userEmail).catch(e => console.warn('[App] onSignInSuccess permission error:', e));
              }
            }}
            onSetUpChildDevice={() => navigateTo('DeviceRoleSelection')}
            onGoToSignUp={() => {
              setSignUpSuccessMessage('');
              navigateTo('SignUp');
            }}
            signUpSuccessMessage={signUpSuccessMessage}
          />
        );
      case 'TwoStepBinding':
        return (
          <TwoStepBindingScreen
            onBack={goBack}
            onCheckStatus={() => navigateTo('Dashboard')}
          />
        );
      case 'SignUp':
        return (
          <SignUpScreen
            onSignUpSuccess={() => {
              setSignUpSuccessMessage('Account created successfully! Please sign in.');
              navigateTo('Login', true);
            }}
            onGoToLogin={() => {
              setSignUpSuccessMessage('');
              navigateTo('Login', true);
            }}
          />
        );
      case 'Dashboard':
        return (
          <DashboardScreen
            onSignOut={handleSignOut}
            onOpenGeoTracking={() => navigateTo('GeoTracking')}
            onOpenParentalControl={() => navigateTo('ParentalControl')}
            onOpenMalwareAnalysis={() => navigateTo('MalwareAnalysis')}
            onOpenCallerIntelligence={() => navigateTo('CallerIntelligence')}
            onOpenCallDetection={() => navigateTo('CallDetection')}
            onOpenVulnerabilityDetection={() => navigateTo('VulnerabilityDetection')}
            onOpenChildDashboard={() => navigateTo('ChildDashboard')}
          />
        );
      case 'GeoTracking':
        return <GeoTrackingScreen onBack={goBack} />;
      case 'ParentalControl':
        return (
          <ParentalControlScreen
            onBack={goBack}
            onSignOut={handleSignOut}
          />
        );
      case 'MalwareAnalysis':
        return <MalwareAnalysisScreen onBack={goBack} />;
      case 'CallerIntelligence':
        return <CallerIntelligenceScreen onBack={goBack} />;
      case 'CallDetection':
        return <CallDetectionScreen onBack={goBack} />;
      case 'VulnerabilityDetection':
        return <VulnerabilityDetectionScreen onBack={goBack} />;
      case 'ChildDashboard':
        return <ChildDashboardScreen onBack={goBack} />;
      case 'ChildLink':
        return (
          <ChildLinkScreen
            onBack={goBack}
            onLinkSuccess={() => navigateTo('ChildPermissions')}
          />
        );
      case 'ChildPermissions':
        return (
          <ChildPermissionsScreen
            onBack={goBack}
            onConfirmPermissions={() => {
              setCurrentScreen('ChildMode');
              setScreenStack(['ChildMode']);
            }}
          />
        );
      case 'ChildMode':
        return <ChildModeScreen onUnlink={handleChildUnlinked} onFixPermissions={() => navigateTo('ChildPermissions')} />;
      case 'AdminLogs':
        return <AdminLogsScreen onBack={goBack} />;
      default:
        return (
          <DeviceRoleSelectionScreen
            onSelectParent={() => navigateTo('Login')}
            onSelectChild={() => navigateTo('ChildLink')}
            onViewBindingCode={() => navigateTo('TwoStepBinding')}
          />
        );
    }
  };

  if (isInitializing) {
    return (
      <SafeAreaProvider>
        <View style={{ flex: 1, backgroundColor: '#090d16', justifyContent: 'center', alignItems: 'center' }}>
          <StatusBar barStyle="light-content" backgroundColor="#090d16" />
          <Image
            source={require('./src/assets/app_logo.png')}
            style={{ width: 100, height: 100, marginBottom: 20 }}
            resizeMode="contain"
          />
          <ActivityIndicator size="large" color="#8b5cf6" />
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <AppContent
      renderScreen={renderScreen}
      onResetToDashboard={() => {
        setCurrentScreen('Dashboard');
        setScreenStack(['Dashboard']);
      }}
    />
  );
}

function App() {
  return (
    <LanguageProvider>
      <ThemeProvider>
        <AppNavigator />
      </ThemeProvider>
    </LanguageProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
  },
});

export default App;
