import { NativeModules, Platform, Alert, Linking } from 'react-native';

const { UsageStatsModule } = NativeModules;

export interface InstalledAppUsage {
  package_name: string;
  app_name: string;
  category: string;
  usage_minutes: number;
  icon_base64?: string;
}

/**
 * Native bridge wrapper for Android Special App Access (PACKAGE_USAGE_STATS)
 */
export const UsageStatsBridge = {
  /**
   * Check whether PACKAGE_USAGE_STATS permission has been granted by user
   */
  async checkUsagePermission(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    if (!UsageStatsModule?.checkUsagePermission) {
      console.warn('[UsageStatsBridge] UsageStatsModule not available on this platform.');
      return false;
    }
    try {
      return await UsageStatsModule.checkUsagePermission();
    } catch (e) {
      console.error('[UsageStatsBridge] checkUsagePermission error:', e);
      return false;
    }
  },

  /**
   * Open Android Special App Access -> Usage Access settings screen
   */
  async requestUsagePermission(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    if (!UsageStatsModule?.requestUsagePermission) {
      console.warn('[UsageStatsBridge] UsageStatsModule not available on this platform.');
      return false;
    }
    try {
      return await UsageStatsModule.requestUsagePermission();
    } catch (e) {
      console.error('[UsageStatsBridge] requestUsagePermission error:', e);
      return false;
    }
  },

  /**
   * Query aggregated daily usage minutes per installed application
   */
  async getDailyAppUsage(): Promise<InstalledAppUsage[]> {
    if (Platform.OS !== 'android') {
      return [];
    }
    if (!UsageStatsModule?.getDailyAppUsage) {
      console.warn('[UsageStatsBridge] getDailyAppUsage not implemented on this platform.');
      return [];
    }
    try {
      const stats = await UsageStatsModule.getDailyAppUsage();
      return Array.isArray(stats) ? stats : [];
    } catch (e) {
      console.error('[UsageStatsBridge] getDailyAppUsage error:', e);
      return [];
    }
  },

  /**
   * Sync blocked package names to native AccessibilityService SharedPreferences store
   */
  async setBlockedPackages(packages: string[]): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    if (!UsageStatsModule?.setBlockedPackages) {
      console.warn('[UsageStatsBridge] setBlockedPackages not available on this platform.');
      return false;
    }
    try {
      const cleaned = Array.from(
        new Set(
          (Array.isArray(packages) ? packages : [])
            .map(p => String(p || '').trim())
            .filter(Boolean)
        )
      );
      return await UsageStatsModule.setBlockedPackages(cleaned);
    } catch (e) {
      console.error('[UsageStatsBridge] setBlockedPackages error:', e);
      return false;
    }
  },

  /**
   * Store system-wide remote lock state in native SharedPreferences
   */
  async setDeviceLocked(locked: boolean): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    if (!UsageStatsModule?.setDeviceLocked) {
      return false;
    }
    try {
      return await UsageStatsModule.setDeviceLocked(Boolean(locked));
    } catch (e) {
      console.error('[UsageStatsBridge] setDeviceLocked error:', e);
      return false;
    }
  },

  /**
   * Open Android Accessibility Settings so AppBlockerService can be enabled
   */
  async openAccessibilitySettings(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    if (!UsageStatsModule?.openAccessibilitySettings) {
      console.warn('[UsageStatsBridge] openAccessibilitySettings not available on this platform.');
      return false;
    }
    try {
      return await UsageStatsModule.openAccessibilitySettings();
    } catch (e) {
      console.error('[UsageStatsBridge] openAccessibilitySettings error:', e);
      return false;
    }
  },

  /**
   * Check whether AppBlockerService is enabled in Android Accessibility settings
   */
  async checkAccessibilityPermission(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    const fn = UsageStatsModule?.checkAccessibilityPermission || UsageStatsModule?.isAccessibilityServiceEnabled;
    if (!fn) {
      return false;
    }
    try {
      return Boolean(await fn());
    } catch (e) {
      console.error('[UsageStatsBridge] checkAccessibilityPermission error:', e);
      return false;
    }
  },

  async isAccessibilityServiceEnabled(): Promise<boolean> {
    return this.checkAccessibilityPermission();
  },

  /**
   * Read real battery percentage from sticky ACTION_BATTERY_CHANGED intent
   */
  async getBatteryPercentage(): Promise<number | null> {
    if (Platform.OS !== 'android' || !UsageStatsModule?.getBatteryPercentage) {
      return null;
    }
    try {
      const pct = await UsageStatsModule.getBatteryPercentage();
      return typeof pct === 'number' && Number.isFinite(pct) ? Math.round(pct) : null;
    } catch (e) {
      console.error('[UsageStatsBridge] getBatteryPercentage error:', e);
      return null;
    }
  },

  /**
   * Helper to prompt user with instructions for Android 13/14 "Restricted settings" bypass
   */
  showRestrictedSettingsGuide(): void {
    if (Platform.OS !== 'android') return;
    Alert.alert(
      'Usage Access Restricted (Android 13/14)',
      'If Android displays "Restricted setting" when toggling Usage access:\n\n' +
      '1. Open device Settings > Apps > AEPTTAS Shield.\n' +
      '2. Tap the three dots (⋮) in the top-right corner.\n' +
      '3. Select "Allow restricted settings".\n' +
      '4. Return here and tap "Grant Usage Access".',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Open App Info',
          onPress: () => {
            Linking.openSettings();
          },
        },
      ]
    );
  },
};
