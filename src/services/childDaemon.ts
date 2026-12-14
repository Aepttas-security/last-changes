import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';
import { getParentalBaseUrl } from '../config/apiConfig';
import { telemetryService } from './TelemetryService';
import { Storage } from '../utils/storage';

const { UsageStatsModule } = NativeModules;

export const CATEGORY_DOMAIN_MAP: Record<string, string[]> = {
  Adult: [
    'pornhub.com',
    'xvideos.com',
    'xnxx.com',
    'xhamster.com',
    'redtube.com',
    'onlyfans.com',
    'chaturbate.com',
  ],
  Gambling: [
    'bet365.com',
    'draftkings.com',
    'fanduel.com',
    'pokerstars.com',
    'betway.com',
    '888casino.com',
    'stake.com',
  ],
  Social: [
    'instagram.com',
    'facebook.com',
    'tiktok.com',
    'snapchat.com',
    'x.com',
    'twitter.com',
    'reddit.com',
  ],
  'Social Media': [
    'instagram.com',
    'facebook.com',
    'tiktok.com',
    'snapchat.com',
    'x.com',
    'twitter.com',
    'reddit.com',
  ],
  Gaming: [
    'roblox.com',
    'steampowered.com',
    'epicgames.com',
    'twitch.tv',
    'minecraft.net',
    'ea.com',
  ],
  Entertainment: [
    'netflix.com',
    'hulu.com',
    'disneyplus.com',
    'primevideo.com',
    'twitch.tv',
  ],
  Communication: [
    'discord.com',
    'discordapp.com',
    'telegram.org',
    'omegle.com',
  ],
  Shopping: [
    'amazon.com',
    'ebay.com',
    'temu.com',
    'shein.com',
  ],
};

function normalizeDomainEntry(raw: string): string {
  let d = String(raw || '').trim().toLowerCase();
  if (!d) return '';
  d = d.replace(/^https?:\/\//, '');
  d = d.split('/')[0].split('?')[0].split('#')[0].split(':')[0];
  if (d.startsWith('www.')) d = d.slice(4);
  return d.trim();
}

export function expandFilterRulesToDomains(
  blockedCategories: Record<string, boolean> | undefined,
  blacklistedUrls: string[] | undefined
): string[] {
  const domains = new Set<string>();

  if (blockedCategories && typeof blockedCategories === 'object') {
    const blockAll = Boolean(blockedCategories['All Apps and Categories']);
    for (const [category, list] of Object.entries(CATEGORY_DOMAIN_MAP)) {
      if (blockAll || blockedCategories[category] === true) {
        list.forEach(d => domains.add(d));
      }
    }
    for (const [catKey, isBlocked] of Object.entries(blockedCategories)) {
      if (!isBlocked) continue;
      const matched = Object.keys(CATEGORY_DOMAIN_MAP).find(
        k => k.toLowerCase() === catKey.trim().toLowerCase()
      );
      if (matched) {
        CATEGORY_DOMAIN_MAP[matched].forEach(d => domains.add(d));
      }
    }
  }

  if (Array.isArray(blacklistedUrls)) {
    for (const url of blacklistedUrls) {
      const normalized = normalizeDomainEntry(url);
      if (normalized) domains.add(normalized);
    }
  }

  return Array.from(domains);
}

class ChildDaemonService {
  private isRunning = false;
  private filterTimerId: ReturnType<typeof setInterval> | null = null;
  private appsBlockTimerId: ReturnType<typeof setInterval> | null = null;
  private deviceLockTimerId: ReturnType<typeof setInterval> | null = null;

  /**
   * Start background telemetry worker (GPS telemetry every 30s, app usage sync every 60s,
   * blocked apps sync every 15s, remote device lock sync every 10s, web DNS filter rules sync every 30s)
   */
  startDaemon(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    console.log('[ChildDaemon] 🚀 Starting child background telemetry daemon...');

    try {
      telemetryService.start().catch(err =>
        console.warn('[ChildDaemon] TelemetryService start warning:', err?.message || err)
      );
    } catch (e) {
      console.warn('[ChildDaemon] TelemetryService start error:', e);
    }

    this.ensureNativeProtectionService().catch(err =>
      console.warn('[ChildDaemon] Native ChildProtectionService start warning:', err?.message || err)
    );

    this.restoreOfflineDeviceLock().catch(() => {});
    this.syncDeviceLockTick().catch(err =>
      console.error('[ChildDaemon] Startup lock sync failed:', err?.message || err)
    );
    this.syncBlockedAppsTick().catch(err =>
      console.error('[ChildDaemon] Startup blocked-apps sync failed:', err?.message || err)
    );
    this.restoreOfflineBlockedDomains().catch(() => {});
    this.syncFilterRulesTick().catch(err =>
      console.error('[ChildDaemon] Startup filter rules sync failed:', err?.message || err)
    );

    this.deviceLockTimerId = setInterval(() => {
      this.syncDeviceLockTick().catch(err =>
        console.error('[ChildDaemon] Device lock sync failed (will retry):', err?.message || err)
      );
    }, 10000);

    this.appsBlockTimerId = setInterval(() => {
      this.syncBlockedAppsTick().catch(err =>
        console.error('[ChildDaemon] Blocked apps sync failed (will retry):', err?.message || err)
      );
    }, 15000);

    this.filterTimerId = setInterval(() => {
      this.syncFilterRulesTick().catch(err =>
        console.error('[ChildDaemon] Filter rules sync failed (will retry):', err?.message || err)
      );
    }, 30000);
  }

  stopDaemon(): void {
    this.isRunning = false;
    if (this.deviceLockTimerId) {
      clearInterval(this.deviceLockTimerId);
      this.deviceLockTimerId = null;
    }
    if (this.appsBlockTimerId) {
      clearInterval(this.appsBlockTimerId);
      this.appsBlockTimerId = null;
    }
    if (this.filterTimerId) {
      clearInterval(this.filterTimerId);
      this.filterTimerId = null;
    }
    try {
      telemetryService.stop();
    } catch {}
    if (Platform.OS === 'android') {
      try {
        const { UsageStatsModule } = NativeModules;
        UsageStatsModule?.stopProtectionService?.().catch(() => {});
      } catch {}
    }
    console.log('[ChildDaemon] 🛑 Stopped child background telemetry daemon.');
  }

  async ensureNativeProtectionService(): Promise<void> {
    if (Platform.OS !== 'android') return;
    try {
      const childId = await Storage.getChildId();
      if (!childId) return;
      const token = (await Storage.getAuthToken()) || '';
      const { UsageStatsModule } = NativeModules;
      if (UsageStatsModule?.startProtectionService) {
        await UsageStatsModule.startProtectionService(getParentalBaseUrl(), String(childId), String(token));
      }
    } catch (e) {
      console.warn('[ChildDaemon] startProtectionService warning:', e);
    }
  }

  private async pushBlockedPackagesNative(packages: string[]): Promise<void> {
    if (Platform.OS !== 'android') return;
    try {
      const { UsageStatsModule } = NativeModules;
      if (UsageStatsModule?.setBlockedPackages) {
        await UsageStatsModule.setBlockedPackages(packages);
      }
    } catch (e) {
      console.warn('[ChildDaemon] Native setBlockedPackages error:', e);
    }
  }

  private async pushDeviceLockedNative(locked: boolean): Promise<void> {
    if (Platform.OS !== 'android') return;
    try {
      const { UsageStatsModule } = NativeModules;
      if (UsageStatsModule?.setDeviceLocked) {
        await UsageStatsModule.setDeviceLocked(Boolean(locked));
      }
    } catch (e) {
      console.warn('[ChildDaemon] Native setDeviceLocked error:', e);
    }
  }

  private async restoreOfflineDeviceLock(): Promise<void> {
    const childId = await Storage.getChildId();
    if (!childId) return;
    const raw = await AsyncStorage.getItem(`@aepttas_device_locked_${childId}`);
    if (raw === 'true' || raw === 'false') {
      await this.pushDeviceLockedNative(raw === 'true');
    }
  }

  /**
   * Poll GET /api/apps/{childId}/policy, flush pending installs to backend,
   * sync today's per-app usage map, and push policy JSON to UsageStatsModule.syncAppManagementPolicy().
   */
  async syncBlockedAppsTick(): Promise<string[]> {
    const childId = await Storage.getChildId();
    if (!childId) return [];

    const token = await Storage.getAuthToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const { UsageStatsModule } = NativeModules;

    // 1. Flush newly installed packages captured by PackageInstallReceiver
    if (Platform.OS === 'android' && UsageStatsModule?.popPendingInstallPackages) {
      try {
        const pendingInstalls: string[] = await UsageStatsModule.popPendingInstallPackages();
        if (Array.isArray(pendingInstalls)) {
          for (const pkg of pendingInstalls) {
            const cleanPkg = String(pkg || '').trim();
            if (!cleanPkg) continue;
            await fetch(`${getParentalBaseUrl()}/api/apps/${childId}/new-install`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ package_name: cleanPkg, app_name: cleanPkg }),
            }).catch(() => {});
          }
        }
      } catch (e) {
        console.warn('[ChildDaemon] popPendingInstallPackages warning:', e);
      }
    }

    // 2. Push today's per-app usage_minutes map for instant native per-app timer checks
    if (Platform.OS === 'android' && UsageStatsModule?.getDailyAppUsage && UsageStatsModule?.setAppUsageMinutes) {
      try {
        const usageStats = await UsageStatsModule.getDailyAppUsage();
        if (Array.isArray(usageStats)) {
          const usageMap: Record<string, number> = {};
          for (const item of usageStats) {
            const pkg = String(item?.package_name || '').trim();
            if (pkg) {
              usageMap[pkg] = Math.max(0, Math.round(Number(item?.usage_minutes) || 0));
            }
          }
          await UsageStatsModule.setAppUsageMinutes(JSON.stringify(usageMap));
        }
      } catch {}
    }

    // 3. Fetch unified App Management policy and pass to UsageStatsModule.syncAppManagementPolicy
    const policyRes = await fetch(`${getParentalBaseUrl()}/api/apps/${childId}/policy`, { headers });
    if (policyRes.ok) {
      const policy = await policyRes.json();
      const policyJson = JSON.stringify(policy);
      await AsyncStorage.setItem(`@aepttas_app_policy_${childId}`, policyJson).catch(() => {});

      if (Platform.OS === 'android' && UsageStatsModule?.syncAppManagementPolicy) {
        try {
          await UsageStatsModule.syncAppManagementPolicy(policyJson);
        } catch (e) {
          console.warn('[ChildDaemon] syncAppManagementPolicy error:', e);
        }
      }

      const blockedPkgs = Array.isArray(policy?.blocked_packages)
        ? policy.blocked_packages.map((p: any) => String(p || '').trim()).filter((p: string) => p.includes('.'))
        : [];
      await this.pushBlockedPackagesNative(blockedPkgs);
      return blockedPkgs;
    }

    // Fallback to cached offline policy or /api/apps/{childId}
    const cachedPolicy = await AsyncStorage.getItem(`@aepttas_app_policy_${childId}`);
    if (cachedPolicy && Platform.OS === 'android' && UsageStatsModule?.syncAppManagementPolicy) {
      await UsageStatsModule.syncAppManagementPolicy(cachedPolicy).catch(() => {});
    }
    return [];
  }

  /**
   * Poll GET /api/screentime/{childId}/dashboard every 10s and pass lock flag
   * to UsageStatsModule.setDeviceLocked().
   */
  async syncDeviceLockTick(): Promise<boolean> {
    const childId = await Storage.getChildId();
    if (!childId) return false;

    const token = await Storage.getAuthToken();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${getParentalBaseUrl()}/api/screentime/${childId}/dashboard`, { headers });
    if (!res.ok) {
      await this.restoreOfflineDeviceLock().catch(() => {});
      return false;
    }

    const dashboard = await res.json();
    const locked = Boolean(dashboard?.is_locked ?? dashboard?.is_locked_remotely);

    await AsyncStorage.setItem(
      `@aepttas_device_locked_${childId}`,
      locked ? 'true' : 'false'
    ).catch(() => {});

    await this.pushDeviceLockedNative(locked);
    return locked;
  }

  private async pushBlockedDomainsNative(domains: string[]): Promise<void> {
    if (Platform.OS === 'android' && UsageStatsModule?.setBlockedDomains) {
      try {
        await UsageStatsModule.setBlockedDomains(domains);
      } catch (e) {
        console.warn('[ChildDaemon] Native setBlockedDomains error:', e);
      }
    }
  }

  private async restoreOfflineBlockedDomains(): Promise<void> {
    const childId = await Storage.getChildId();
    if (!childId) return;
    const raw = await AsyncStorage.getItem(`@aepttas_blocked_domains_${childId}`);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      await this.pushBlockedDomainsNative(parsed);
    }
  }

  /**
   * Fetch GET /api/filters/{childId}/rules every 30s and push combined category
   * + blacklisted domains into Accessibility URL filter SharedPreferences via UsageStatsModule.setBlockedDomains().
   */
  async syncFilterRulesTick(): Promise<string[]> {
    const childId = await Storage.getChildId();
    if (!childId) return [];

    const token = await Storage.getAuthToken();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${getParentalBaseUrl()}/api/filters/${childId}/rules`, { headers });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[ChildDaemon] GET /api/filters/${childId}/rules failed with HTTP ${res.status}: ${errText}`);
      await this.restoreOfflineBlockedDomains().catch(() => {});
      return [];
    }

    const rules = await res.json();
    const combinedDomains = expandFilterRulesToDomains(
      rules?.blocked_categories,
      rules?.blacklisted_urls || rules?.custom_blacklisted_urls
    );

    await AsyncStorage.setItem(
      `@aepttas_blocked_domains_${childId}`,
      JSON.stringify(combinedDomains)
    ).catch(() => {});

    await this.pushBlockedDomainsNative(combinedDomains);
    return combinedDomains;
  }

  /**
   * Trigger an immediate single telemetry & filter rule sync ping
   */
  async triggerImmediateTick(): Promise<void> {
    await this.syncDeviceLockTick();
    await this.syncBlockedAppsTick();
    await this.syncFilterRulesTick();
    await telemetryService.sendAppsUsageTick();
    await telemetryService.sendLocationTick();
  }
}

export const ChildDaemon = new ChildDaemonService();
export default ChildDaemon;
