import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter, NativeEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { getParentalBaseUrl } from '../config/apiConfig';
import { Storage } from '../utils/storage';
import { UsageStatsBridge, InstalledAppUsage } from '../native/usageStats';

const { LocationModule, BatteryModule, RNDeviceInfo, ExpoBattery, UsageStatsModule } = NativeModules;

export interface BatteryStatusInfo {
  percentage: number | null;
  isCharging: boolean | null;
}

class TelemetryServiceWorker {
  private timerId: ReturnType<typeof setInterval> | null = null;
  private appsTimerId: ReturnType<typeof setInterval> | null = null;
  private blockSyncTimerId: ReturnType<typeof setInterval> | null = null;
  private isRunning: boolean = false;
  private latestBattery: BatteryStatusInfo = { percentage: null, isCharging: null };

  /**
   * Read real hardware model and OS version dynamically from React Native Platform
   */
  getDeviceHardwareInfo(): { device_model: string; os_version: string } {
    const constants = (Platform.constants as any) || {};
    const brand = String(constants.Brand || constants.Manufacturer || '').trim();
    const model = String(constants.Model || constants.model || '').trim();
    const device_model =
      brand && model
        ? `${brand} ${model}`
        : model || (Platform.OS === 'android' ? 'Android Device' : Platform.OS === 'ios' ? 'iOS Device' : 'Device');
    const release = constants.Release ? String(constants.Release) : String(Platform.Version || '');
    const os_version = Platform.OS === 'android' ? `Android ${release}`.trim() : `${Platform.OS} ${release}`.trim();
    return { device_model, os_version };
  }

  /**
   * Query real battery percentage from native battery bridges or Web Battery API (no mock fallback)
   */
  async getRealBatteryInfo(): Promise<BatteryStatusInfo> {
    try {
      if (Platform.OS === 'android' && UsageStatsModule?.getBatteryPercentage) {
        const pct = await UsageStatsModule.getBatteryPercentage();
        if (typeof pct === 'number' && Number.isFinite(pct)) {
          this.latestBattery = {
            percentage: Math.max(0, Math.min(100, Math.round(pct))),
            isCharging: this.latestBattery.isCharging,
          };
          return this.latestBattery;
        }
      }
      if (BatteryModule?.getBatteryLevel) {
        const res = await BatteryModule.getBatteryLevel();
        const rawPct = typeof res === 'number' ? res : res?.percentage ?? res?.level;
        const pct = typeof rawPct === 'number' && Number.isFinite(rawPct) ? Math.round(rawPct <= 1 && rawPct > 0 ? rawPct * 100 : rawPct) : null;
        const charging = typeof res?.isCharging === 'boolean' ? res.isCharging : null;
        if (pct !== null) {
          this.latestBattery = { percentage: Math.max(0, Math.min(100, pct)), isCharging: charging };
          return this.latestBattery;
        }
      }
      if (ExpoBattery?.getBatteryLevelAsync) {
        const lvl = await ExpoBattery.getBatteryLevelAsync();
        if (typeof lvl === 'number' && lvl >= 0) {
          const pct = Math.round(lvl <= 1 ? lvl * 100 : lvl);
          let charging: boolean | null = null;
          if (ExpoBattery.getBatteryStateAsync) {
            const state = await ExpoBattery.getBatteryStateAsync();
            charging = state === 2 || state === 3;
          }
          this.latestBattery = { percentage: Math.max(0, Math.min(100, pct)), isCharging: charging };
          return this.latestBattery;
        }
      }
      if (RNDeviceInfo?.getBatteryLevel) {
        const lvl = await RNDeviceInfo.getBatteryLevel();
        if (typeof lvl === 'number' && lvl >= 0) {
          const pct = Math.round(lvl <= 1 ? lvl * 100 : lvl);
          this.latestBattery = { percentage: Math.max(0, Math.min(100, pct)), isCharging: null };
          return this.latestBattery;
        }
      }
      const nav = (globalThis as any)?.navigator;
      if (nav?.getBattery) {
        const bat = await nav.getBattery();
        if (bat && typeof bat.level === 'number') {
          this.latestBattery = {
            percentage: Math.max(0, Math.min(100, Math.round(bat.level * 100))),
            isCharging: typeof bat.charging === 'boolean' ? bat.charging : null,
          };
          return this.latestBattery;
        }
      }
    } catch (e: any) {
      console.warn('[TelemetryWorker] Native battery read unavailable:', e?.message || e);
    }
    return this.latestBattery;
  }

  /**
   * Subscribe to live battery level updates when native/browser battery listener is available
   */
  subscribeBatteryLevel(onChange: (info: BatteryStatusInfo) => void): () => void {
    let active = true;
    const unsubs: Array<() => void> = [];

    this.getRealBatteryInfo().then(info => {
      if (active) onChange(info);
    });

    try {
      const targetModule = BatteryModule || ExpoBattery;
      if (targetModule && (Platform.OS === 'android' || Platform.OS === 'ios')) {
        const emitter = new NativeEventEmitter(targetModule);
        const sub = emitter.addListener('batteryLevelChanged', (evt: any) => {
          const raw = typeof evt === 'number' ? evt : evt?.batteryLevel ?? evt?.level ?? evt?.percentage;
          if (typeof raw === 'number' && Number.isFinite(raw)) {
            const pct = Math.max(0, Math.min(100, Math.round(raw <= 1 && raw > 0 ? raw * 100 : raw)));
            this.latestBattery = {
              percentage: pct,
              isCharging: typeof evt?.isCharging === 'boolean' ? evt.isCharging : this.latestBattery.isCharging,
            };
            if (active) onChange(this.latestBattery);
          }
        });
        unsubs.push(() => sub.remove());
      } else {
        const devSub = DeviceEventEmitter.addListener('batteryLevelChanged', (evt: any) => {
          const raw = typeof evt === 'number' ? evt : evt?.percentage ?? evt?.level;
          if (typeof raw === 'number' && Number.isFinite(raw)) {
            const pct = Math.max(0, Math.min(100, Math.round(raw <= 1 && raw > 0 ? raw * 100 : raw)));
            this.latestBattery = { percentage: pct, isCharging: this.latestBattery.isCharging };
            if (active) onChange(this.latestBattery);
          }
        });
        unsubs.push(() => devSub.remove());
      }
    } catch {}

    try {
      const nav = (globalThis as any)?.navigator;
      if (nav?.getBattery) {
        nav.getBattery().then((bat: any) => {
          if (!bat || !active) return;
          const handler = () => {
            this.latestBattery = {
              percentage: Math.max(0, Math.min(100, Math.round(bat.level * 100))),
              isCharging: typeof bat.charging === 'boolean' ? bat.charging : null,
            };
            if (active) onChange(this.latestBattery);
          };
          bat.addEventListener?.('levelchange', handler);
          bat.addEventListener?.('chargingchange', handler);
          unsubs.push(() => {
            bat.removeEventListener?.('levelchange', handler);
            bat.removeEventListener?.('chargingchange', handler);
          });
        }).catch(() => {});
      }
    } catch {}

    return () => {
      active = false;
      unsubs.forEach(fn => {
        try {
          fn();
        } catch {}
      });
    };
  }

  private async getAuthHeaders(): Promise<Record<string, string>> {
    const token = await Storage.getAuthToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  /**
   * Start 30s GPS location telemetry and 60s App Usage sync
   */
  async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    console.log('[TelemetryWorker] Starting Background Telemetry Worker...');

    if (Platform.OS === 'android' && LocationModule?.startTelemetryService) {
      try {
        const fine = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
        const coarse = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION);
        if (fine || coarse) {
          await LocationModule.startTelemetryService();
        } else {
          console.log('[TelemetryWorker] Deferring LocationTelemetryService until runtime location permission is granted.');
        }
      } catch (e) {
        console.warn('[TelemetryWorker] Could not start foreground service:', e);
      }
    }

    // Immediate startup query & sync
    this.restoreOfflineBlockedPackages().catch(() => {});
    this.syncBlockedAppsTick().catch(err =>
      console.error('[TelemetryWorker] Startup blocked-apps sync failed (will retry):', err?.message || err)
    );
    this.sendAppsUsageTick().catch(err =>
      console.error('[TelemetryWorker] Startup app sync failed (will retry):', err?.message || err)
    );
    this.sendLocationTick().catch(err =>
      console.error('[TelemetryWorker] Startup location sync failed (will retry):', err?.message || err)
    );

    this.timerId = setInterval(() => {
      this.sendLocationTick().catch(err =>
        console.error('[TelemetryWorker] Location sync failed (will retry):', err?.message || err)
      );
    }, 30000);

    this.appsTimerId = setInterval(() => {
      this.sendAppsUsageTick().catch(err =>
        console.error('[TelemetryWorker] Apps sync failed (will retry):', err?.message || err)
      );
    }, 60000);

    this.blockSyncTimerId = setInterval(() => {
      this.syncBlockedAppsTick().catch(err =>
        console.error('[TelemetryWorker] Blocked-apps sync failed (will retry):', err?.message || err)
      );
    }, 15000);
  }

  stop(): void {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.appsTimerId) {
      clearInterval(this.appsTimerId);
      this.appsTimerId = null;
    }
    if (this.blockSyncTimerId) {
      clearInterval(this.blockSyncTimerId);
      this.blockSyncTimerId = null;
    }
    this.isRunning = false;

    if (Platform.OS === 'android' && LocationModule?.stopTelemetryService) {
      try {
        LocationModule.stopTelemetryService();
      } catch {}
    }
    console.log('[TelemetryWorker] Telemetry Worker stopped.');
  }

  /**
   * Acquire live GPS coordinates + real battery + hardware metadata and POST /api/location/telemetry
   */
  async sendLocationTick(): Promise<void> {
    if (Platform.OS === 'android') {
      const fine = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
      const coarse = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION);
      if (!fine && !coarse) {
        console.log('[TelemetryWorker] Location permission not granted; skipping telemetry ping.');
        return;
      }
    }

    const childId = await Storage.getChildId();
    if (!childId) return;

    let latitude: number | null = null;
    let longitude: number | null = null;

    if (LocationModule?.getCurrentLocation) {
      try {
        const loc = await LocationModule.getCurrentLocation();
        if (loc && typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
          latitude = Number(loc.latitude);
          longitude = Number(loc.longitude);
        }
      } catch {
        try {
          const Geolocation = require('react-native-geolocation-service').default;
          await new Promise<void>((resolve) => {
            Geolocation.getCurrentPosition(
              (pos: any) => {
                if (pos?.coords && typeof pos.coords.latitude === 'number' && typeof pos.coords.longitude === 'number') {
                  latitude = pos.coords.latitude;
                  longitude = pos.coords.longitude;
                }
                resolve();
              },
              () => resolve(),
              { enableHighAccuracy: true, timeout: 5000, maximumAge: 10000 }
            );
          });
        } catch {}
      }
    }

    if (latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      console.log('[TelemetryWorker] No valid GPS fix available; skipping telemetry ping.');
      return;
    }

    const batteryInfo = await this.getRealBatteryInfo();
    const { device_model, os_version } = this.getDeviceHardwareInfo();
    const headers = await this.getAuthHeaders();

    const res = await fetch(`${getParentalBaseUrl()}/api/location/telemetry`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        child_id: childId,
        latitude,
        longitude,
        battery_percentage: batteryInfo.percentage,
        is_charging: batteryInfo.isCharging,
        device_model,
        os_version,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[TelemetryWorker] POST /api/location/telemetry failed with HTTP ${res.status}: ${errText}`);
      throw new Error(`Location telemetry HTTP ${res.status}`);
    }
  }

  /**
   * Query native UsageStatsModule daily foreground stats, compute screen_time_minutes,
   * and dispatch to POST /api/apps/sync with real battery & hardware info.
   */
  async sendAppsUsageTick(): Promise<{ screen_time_minutes: number; installed_apps: InstalledAppUsage[] } | null> {
    const childId = await Storage.getChildId();
    if (!childId) return null;

    const hasPermission = await UsageStatsBridge.checkUsagePermission();
    if (!hasPermission) {
      return null;
    }

    const rawApps = await UsageStatsBridge.getDailyAppUsage();
    const nonSystemApps = (Array.isArray(rawApps) ? rawApps : []).filter((a) => {
      const pkg = String(a?.package_name || '').toLowerCase();
      return (
        pkg.length > 0 &&
        pkg !== 'android' &&
        !pkg.startsWith('com.android.systemui') &&
        !pkg.startsWith('com.android.launcher')
      );
    });

    const screen_time_minutes = nonSystemApps.reduce(
      (total, item) => total + Math.max(0, Math.round(Number(item?.usage_minutes) || 0)),
      0
    );

    const batteryInfo = await this.getRealBatteryInfo();
    const { device_model, os_version } = this.getDeviceHardwareInfo();
    const headers = await this.getAuthHeaders();

    const res = await fetch(`${getParentalBaseUrl()}/api/apps/sync`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        child_id: childId,
        installed_apps: nonSystemApps,
        screen_time_minutes,
        current_usage_minutes: screen_time_minutes,
        battery_percentage: batteryInfo.percentage,
        is_charging: batteryInfo.isCharging,
        device_model,
        os_version,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[TelemetryWorker] POST /api/apps/sync failed with HTTP ${res.status}: ${errText}`);
      throw new Error(`Apps sync HTTP ${res.status}`);
    }

    return { screen_time_minutes, installed_apps: nonSystemApps };
  }

  private async restoreOfflineBlockedPackages(): Promise<void> {
    const childId = await Storage.getChildId();
    if (!childId) return;
    const raw = await AsyncStorage.getItem(`@aepttas_blocked_packages_${childId}`);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      if (UsageStatsModule?.setBlockedPackages) {
        await UsageStatsModule.setBlockedPackages(parsed);
      } else {
        await UsageStatsBridge.setBlockedPackages(parsed);
      }
    }
  }

  /**
   * Fetch /api/apps/{childId} every 15s and push all blocked package names
   * into native SharedPreferences via UsageStatsModule.setBlockedPackages.
   */
  async syncBlockedAppsTick(): Promise<string[]> {
    const childId = await Storage.getChildId();
    if (!childId) return [];

    const headers = await this.getAuthHeaders();
    const res = await fetch(`${getParentalBaseUrl()}/api/apps/${childId}`, { headers });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[TelemetryWorker] GET /api/apps/${childId} failed with HTTP ${res.status}: ${errText}`);
      await this.restoreOfflineBlockedPackages().catch(() => {});
      return [];
    }

    const appsList = await res.json();
    const blockedPackageNames = (Array.isArray(appsList) ? appsList : [])
      .filter((app: any) => app?.is_blocked === true)
      .map((app: any) => String(app?.package_name || '').trim())
      .filter(pkg => pkg.includes('.'));

    await AsyncStorage.setItem(
      `@aepttas_blocked_packages_${childId}`,
      JSON.stringify(blockedPackageNames)
    ).catch(() => {});

    try {
      if (UsageStatsModule?.setBlockedPackages) {
        await UsageStatsModule.setBlockedPackages(blockedPackageNames);
      } else {
        await UsageStatsBridge.setBlockedPackages(blockedPackageNames);
      }
    } catch (nativeErr) {
      console.warn('[TelemetryWorker] Native setBlockedPackages error:', nativeErr);
    }

    return blockedPackageNames;
  }
}

export const telemetryService = new TelemetryServiceWorker();
export const telemetryWorker = telemetryService;
export default telemetryService;
