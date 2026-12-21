import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Switch,
  TouchableOpacity,
  StatusBar,
  ScrollView,
  Platform,
  PermissionsAndroid,
  AppState,
} from 'react-native';
import { useAppTheme } from '../contexts/ThemeContext';
import { useLanguage } from '../contexts/LanguageContext';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Icon } from '../components/Icon';
import { Storage } from '../utils/storage';
import { ParentalRepository } from '../data/parentalRepository';
import { ChildDaemon } from '../services/childDaemon';
import { UsageStatsBridge } from '../native/usageStats';

interface ChildPermissionsScreenProps {
  onBack: () => void;
  onConfirmPermissions: () => void;
}

export const ChildPermissionsScreen: React.FC<ChildPermissionsScreenProps> = ({
  onBack,
  onConfirmPermissions,
}) => {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const styles = React.useMemo(() => getStyles(colors), [colors]);

  const [gpsTracking, setGpsTracking] = useState(false);
  const [usageLogs, setUsageLogs] = useState(false);
  const [accessibilityEnabled, setAccessibilityEnabled] = useState(false);

  // Check live system permissions on mount & whenever returning to foreground
  const checkLivePermissions = async () => {
    if (Platform.OS === 'android') {
      try {
        const usageGranted = await UsageStatsBridge.checkUsagePermission();
        setUsageLogs(usageGranted);

        const fineLocGranted = await PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
        );
        setGpsTracking(fineLocGranted);

        const accessGranted = await UsageStatsBridge.checkAccessibilityPermission();
        setAccessibilityEnabled(accessGranted);
      } catch (e) {
        console.warn('[Permissions] Check error:', e);
      }
    }
  };

  useEffect(() => {
    checkLivePermissions();
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        checkLivePermissions();
      }
    });
    return () => sub.remove();
  }, []);

  const handleToggleUsage = async (targetValue: boolean) => {
    if (targetValue) {
      const isGranted = await UsageStatsBridge.checkUsagePermission();
      if (!isGranted) {
        await UsageStatsBridge.requestUsagePermission();
      } else {
        setUsageLogs(true);
      }
    } else {
      setUsageLogs(false);
    }
  };

  const handleToggleGps = async (targetValue: boolean) => {
    if (targetValue && Platform.OS === 'android') {
      try {
        const res = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
        ]);
        const granted =
          res[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] ===
          PermissionsAndroid.RESULTS.GRANTED;
        setGpsTracking(granted);

        // Also request background location on Android 10+ if fine location granted
        if (granted && Platform.Version >= 29) {
          try {
            await PermissionsAndroid.request(
              PermissionsAndroid.PERMISSIONS.ACCESS_BACKGROUND_LOCATION
            );
          } catch {}
        }
      } catch {
        setGpsTracking(false);
      }
    } else {
      setGpsTracking(targetValue);
    }
  };

  const handleToggleAccessibility = async (targetValue: boolean) => {
    if (targetValue) {
      const enabled = await UsageStatsBridge.checkAccessibilityPermission();
      if (!enabled) {
        await UsageStatsBridge.openAccessibilitySettings();
      } else {
        setAccessibilityEnabled(true);
      }
    } else {
      await UsageStatsBridge.openAccessibilitySettings();
    }
  };

  const allPermissionsGranted = gpsTracking && usageLogs && accessibilityEnabled;

  const handleConfirm = async () => {
    if (!allPermissionsGranted) return;
    try {
      const childId = (await Storage.getChildId()) || '1';
      await ParentalRepository.permissionsSync(childId);
      await Storage.setDeviceRole('child');
      await AsyncStorage.setItem('@aepttas_child_permissions_done', 'true');
      ChildDaemon.startDaemon();
      ChildDaemon.ensureNativeProtectionService().catch(() => {});
    } catch {
      await Storage.setDeviceRole('child');
      await AsyncStorage.setItem('@aepttas_child_permissions_done', 'true').catch(() => {});
    }
    onConfirmPermissions();
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={colors.background} />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={onBack}>
          <Icon name="arrow-back" color={colors.text} size={20} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('System Permissions Shield')}</Text>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <Text style={styles.title}>{t('System Integration Compliance')}</Text>
        <Text style={styles.subtitle}>
          {t('Grant hardware access permissions to allow parent monitoring and protection services.')}
        </Text>

        {/* Permission Gate 1: Background GPS Tracking */}
        <View style={styles.permissionCard}>
          <View style={styles.cardLeft}>
            <View style={styles.iconCircle}>
              <Icon name="location-on" color="#E50914" size={22} />
            </View>
            <View style={styles.textContainer}>
              <Text style={styles.permissionTitle}>{t('Background GPS Tracking')}</Text>
              <Text style={styles.permissionDesc}>
                {t('Real-time geolocation telemetry (ACCESS_BACKGROUND_LOCATION) and geofence alerts.')}
              </Text>
            </View>
          </View>
          <Switch
            value={gpsTracking}
            onValueChange={handleToggleGps}
            trackColor={{ false: colors.border, true: '#E50914' }}
            thumbColor="#ffffff"
          />
        </View>

        {/* Permission Gate 2: Window Usage Logs */}
        <View style={styles.permissionCard}>
          <View style={styles.cardLeft}>
            <View style={styles.iconCircle}>
              <Icon name="assessment" color="#E50914" size={22} />
            </View>
            <View style={styles.textContainer}>
              <Text style={styles.permissionTitle}>{t('App Usage & Window Metrics')}</Text>
              <Text style={styles.permissionDesc}>
                {t('Tracks app statistics, active screen time, and enforces app lockout rules.')}
              </Text>
              {Platform.OS === 'android' && !usageLogs && (
                <TouchableOpacity
                  onPress={() => UsageStatsBridge.showRestrictedSettingsGuide()}
                  style={{ marginTop: 6 }}
                >
                  <Text style={{ color: colors.cyanAccent, fontSize: 12, fontWeight: '600' }}>
                    {t('Tap if Android shows "Restricted setting" (Android 13/14)')}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
          <Switch
            value={usageLogs}
            onValueChange={handleToggleUsage}
            trackColor={{ false: colors.border, true: '#E50914' }}
            thumbColor="#ffffff"
          />
        </View>

        {/* Permission Gate 3: Accessibility App & Web Protection */}
        <TouchableOpacity
          activeOpacity={0.85}
          style={styles.permissionCard}
          onPress={() => UsageStatsBridge.openAccessibilitySettings()}
        >
          <View style={styles.cardLeft}>
            <View style={styles.iconCircle}>
              <Icon name="security" color="#E50914" size={22} />
            </View>
            <View style={styles.textContainer}>
              <Text style={styles.permissionTitle}>{t('App & Web Protection (Accessibility)')}</Text>
              <Text style={styles.permissionDesc}>
                {t('Enforces blocked apps, time limits, and restricted websites without VPN slowdown.')}
              </Text>
              <Text
                style={{
                  color: accessibilityEnabled ? '#10b981' : '#f59e0b',
                  fontSize: 12,
                  fontWeight: '700',
                  marginTop: 6,
                }}
              >
                {accessibilityEnabled
                  ? t('Enabled • Protection Active')
                  : t('Disabled • Tap to open Accessibility Settings')}
              </Text>
            </View>
          </View>
          <Switch
            value={accessibilityEnabled}
            onValueChange={handleToggleAccessibility}
            trackColor={{ false: colors.border, true: '#E50914' }}
            thumbColor="#ffffff"
          />
        </TouchableOpacity>

        {/* Bottom Full-Width Confirm Button Block */}
        <TouchableOpacity
          style={[styles.confirmBtn, !allPermissionsGranted && { opacity: 0.45 }]}
          onPress={handleConfirm}
          disabled={!allPermissionsGranted}
        >
          <Text style={styles.confirmBtnText}>
            {allPermissionsGranted ? t('GRANT & CONFIRM PERMISSIONS') : t('ENABLE ALL 3 PERMISSIONS TO ENFORCE')}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
};

const getStyles = (colors: any) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 24,
      paddingTop: 16,
      marginBottom: 16,
      maxWidth: 600,
      width: '100%',
      alignSelf: 'center',
    },
    backButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.cardBackground,
      borderWidth: 1,
      borderColor: colors.border,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 16,
    },
    headerTitle: {
      color: colors.text,
      fontSize: 18,
      fontWeight: 'bold',
    },
    scrollContent: {
      paddingHorizontal: 24,
      paddingBottom: 40,
      maxWidth: 600,
      width: '100%',
      alignSelf: 'center',
    },
    title: {
      color: colors.text,
      fontSize: 22,
      fontWeight: '900',
      marginBottom: 6,
    },
    subtitle: {
      color: colors.textMuted,
      fontSize: 13,
      lineHeight: 18,
      marginBottom: 28,
    },
    permissionCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.cardBackground,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 18,
      marginBottom: 16,
    },
    cardLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      marginRight: 12,
    },
    iconCircle: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: 'rgba(229, 9, 20, 0.12)',
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 14,
    },
    textContainer: {
      flex: 1,
    },
    permissionTitle: {
      color: colors.text,
      fontSize: 15,
      fontWeight: '800',
    },
    permissionDesc: {
      color: colors.textMuted,
      fontSize: 11,
      marginTop: 4,
      lineHeight: 15,
    },
    confirmBtn: {
      backgroundColor: '#E50914',
      borderRadius: 14,
      height: 56,
      justifyContent: 'center',
      alignItems: 'center',
      marginTop: 32,
      shadowColor: '#E50914',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.4,
      shadowRadius: 10,
    },
    confirmBtnText: {
      color: '#ffffff',
      fontSize: 14,
      fontWeight: '900',
      letterSpacing: 1.5,
    },
    vpnActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      marginTop: 10,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: 'rgba(229, 9, 20, 0.5)',
      backgroundColor: 'rgba(229, 9, 20, 0.1)',
    },
    vpnActionText: {
      color: '#E50914',
      fontSize: 12,
      fontWeight: '700',
      marginLeft: 6,
    },
  });
