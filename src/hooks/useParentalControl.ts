import { useState, useEffect, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ParentalRepository, BackendChild, ScreentimeDashboard, BackendApp, FilterRules, GeofenceZone, LocationTelemetry, ReportSummary } from '../data/parentalRepository';
import { Storage } from '../utils/storage';

const CHILD_LOC_CACHE_PREFIX = 'aepttas_child_loc_';

export function useParentalControl() {
  const [backendAvailable, setBackendAvailable] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Core profiles state
  const [children, setChildren] = useState<any[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');

  // Screentime state
  const [deviceLocked, setDeviceLocked] = useState(false);
  const [limitMinutes, setLimitMinutes] = useState(240);
  const [currentUsageMinutes, setCurrentUsageMinutes] = useState(0);

  // Apps state
  const [apps, setApps] = useState<BackendApp[]>([]);
  const [blockPlayStore, setBlockPlayStore] = useState<boolean>(false);

  // Filter state
  const [blockedUrls, setBlockedUrls] = useState<string[]>([]);
  const [blockedCategories, setBlockedCategories] = useState<{ [key: string]: boolean }>({});

  // Location & Geofencing state
  const [location, setLocation] = useState<any | null>(null);
  const [locationHistory, setLocationHistory] = useState<any[]>([]);
  const [geofences, setGeofences] = useState<GeofenceZone[]>([]);

  // Reports state
  const [reportSummary, setReportSummary] = useState<ReportSummary | null>(null);

  // SOS state
  const [sosActive, setSosActive] = useState(false);
  const [activeAlerts, setActiveAlerts] = useState<any[]>([]);

  // Offline/Local store (starts empty for new parent accounts until child device links)
  const localChildrenRef = useRef<any[]>([]);

  const localScreentimeRef = useRef<{ [key: string]: ScreentimeDashboard }>({});
  const localAppsRef = useRef<{ [key: string]: BackendApp[] }>({});
  const localFiltersRef = useRef<{ [key: string]: FilterRules }>({});
  const localGeofencesRef = useRef<{ [key: string]: GeofenceZone[] }>({});
  const localLocationRef = useRef<{ [key: string]: any }>({});
  const localLocationHistoryRef = useRef<{ [key: string]: any[] }>({});
  const localSosPreferencesRef = useRef<{ [key: string]: any }>({});
  const mutationCountRef = useRef<number>(0);
  const lastMutationAtRef = useRef<number>(0);
  const [isMutating, setIsMutating] = useState(false);

  const beginMutation = useCallback(() => {
    mutationCountRef.current += 1;
    lastMutationAtRef.current = Date.now();
    setIsMutating(true);
  }, []);

  const endMutation = useCallback(() => {
    lastMutationAtRef.current = Date.now();
    mutationCountRef.current = Math.max(0, mutationCountRef.current - 1);
    setIsMutating(mutationCountRef.current > 0);
  }, []);

  const isMutationSettling = useCallback(
    () => mutationCountRef.current > 0 || (Date.now() - lastMutationAtRef.current) < 3000,
    []
  );
  const acknowledgedSosIdRef = useRef<string | null>(null);
  const lastSosKeyRef = useRef<string | null>(null);

  useEffect(() => {
    async function loadLinkedChildFromStorage() {
      try {
        const userProfile = await Storage.getUserProfile();
        const parentEmail = (userProfile?.email || '').trim().toLowerCase();
        const linkedChild = await Storage.getLinkedChild(parentEmail);
        const storedMatches = linkedChild && (!linkedChild.parentEmail || !parentEmail ||
          linkedChild.parentEmail.trim().toLowerCase() === parentEmail);
        if (storedMatches && linkedChild.permissions_granted === true && linkedChild.status === 'LINKED') {
          const existingIdx = localChildrenRef.current.findIndex(
            c => c.id === linkedChild.id || c.name.toLowerCase() === linkedChild.name.toLowerCase()
          );
          if (existingIdx >= 0) {
            localChildrenRef.current[existingIdx] = { ...localChildrenRef.current[existingIdx], ...linkedChild };
          } else {
            localChildrenRef.current = [linkedChild, ...localChildrenRef.current];
          }

          localScreentimeRef.current[linkedChild.id] = {
            child_id: linkedChild.id,
            daily_limit_minutes: linkedChild.totalLimitMinutes || 240,
            current_usage_minutes: linkedChild.currentUsageMinutes || 0,
            is_locked_remotely: false,
          };

          const storedApps = await Storage.getApps(linkedChild.id);
          localAppsRef.current[linkedChild.id] = storedApps || [];

          setChildren([...localChildrenRef.current]);
          setSelectedProfileId(linkedChild.id);
        } else {
          localChildrenRef.current = [];
          setChildren([]);
          setSelectedProfileId('');
        }
      } catch (err) {
        localChildrenRef.current = [];
        setChildren([]);
        setSelectedProfileId('');
      }
    }
    loadLinkedChildFromStorage();
  }, []);

  /**
   * Check backend server availability
   */
  const checkBackend = useCallback(async (): Promise<boolean> => {
    const isOnline = await ParentalRepository.checkBackend();
    setBackendAvailable(isOnline);
    return isOnline;
  }, []);

  /**
   * Synchronize local memory data to UI state
   */
  const syncLocalToState = useCallback((profileId: string) => {
    if (localChildrenRef.current.length === 0) {
      setChildren([]);
      setSelectedProfileId('');
      return;
    }
    const targetId = profileId || localChildrenRef.current[0].id;
    setChildren([...localChildrenRef.current]);
    setSelectedProfileId(targetId);

    const sc = localScreentimeRef.current[targetId] || {
      child_id: targetId,
      daily_limit_minutes: 120,
      current_usage_minutes: 0,
      is_locked_remotely: false,
    };
    setLimitMinutes(sc.daily_limit_minutes);
    setCurrentUsageMinutes(sc.current_usage_minutes);
    setDeviceLocked(sc.is_locked_remotely);

    const appsList = localAppsRef.current[targetId] || [];
    setApps([...appsList]);

    const filters = localFiltersRef.current[targetId];
    if (filters) {
      setBlockedCategories({ ...filters.blocked_categories });
      setBlockedUrls([...filters.blacklisted_urls]);
    }

    const fences = localGeofencesRef.current[targetId] || [];
    setGeofences([...fences]);

    const loc = localLocationRef.current[targetId];
    setLocation(loc ? { ...loc } : null);
    setLocationHistory([...(localLocationHistoryRef.current[targetId] || [])]);

    setSosActive(false);
    setActiveAlerts([]);
  }, []);

  const refreshChildLocation = useCallback(async (childId: string) => {
    if (!childId) return null;
    try {
      const [locRes, histRes] = await Promise.allSettled([
        ParentalRepository.getLiveLocation(childId),
        ParentalRepository.getChildLocationHistory(childId, 30),
      ]);

      const locationData = locRes.status === 'fulfilled' ? locRes.value : null;
      const historyList =
        histRes.status === 'fulfilled' && Array.isArray(histRes.value?.history)
          ? histRes.value.history
          : [];

      if (locationData && typeof locationData.latitude === 'number' && typeof locationData.longitude === 'number') {
        const resolvedAddress =
          locationData.current_address ||
          `${Number(locationData.latitude).toFixed(4)}°, ${Number(locationData.longitude).toFixed(4)}°`;
        const nextLoc = {
          child_id: childId,
          latitude: locationData.latitude,
          longitude: locationData.longitude,
          accuracy: (locationData as any).accuracy ?? null,
          updated_at: (locationData as any).updated_at || null,
          is_stale: Boolean((locationData as any).is_stale),
          age_seconds: (locationData as any).age_seconds ?? null,
          current_address: resolvedAddress,
          battery_percentage: locationData.battery_percentage,
          is_offline: false,
        };
        localLocationRef.current[childId] = nextLoc;
        localLocationHistoryRef.current[childId] = historyList;
        setLocation(nextLoc);
        setLocationHistory(historyList);
        AsyncStorage.setItem(
          `${CHILD_LOC_CACHE_PREFIX}${childId}`,
          JSON.stringify({ location: nextLoc, history: historyList })
        ).catch(() => {});
        return nextLoc;
      }

      if (locationData) {
        const pendingLoc = {
          child_id: childId,
          latitude: null,
          longitude: null,
          accuracy: null,
          updated_at: null,
          is_stale: false,
          current_address: locationData.message || 'Waiting for live GPS signal from child device',
          battery_percentage: locationData.battery_percentage,
          is_offline: false,
        };
        setLocation(pendingLoc);
        setLocationHistory(historyList);
        return pendingLoc;
      }
    } catch {}

    // Offline / error fallback: read last-known cached location with its actual timestamp
    try {
      const cachedRaw = await AsyncStorage.getItem(`${CHILD_LOC_CACHE_PREFIX}${childId}`);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw);
        if (parsed?.location) {
          const cachedLoc = { ...parsed.location, is_stale: true, is_offline: true };
          localLocationRef.current[childId] = cachedLoc;
          localLocationHistoryRef.current[childId] = Array.isArray(parsed.history) ? parsed.history : [];
          setLocation(cachedLoc);
          setLocationHistory(localLocationHistoryRef.current[childId]);
          return cachedLoc;
        }
      }
    } catch {}
    return null;
  }, []);

  /**
   * Refresh all child data from the backend server
   */
  const refreshChildData = useCallback(async (childId: string) => {
    if (!childId || isMutationSettling()) return;
    setIsLoading(true);

    try {
      const [screentime, appsList, filters, , geofenceList, summary, activeSos, appsPolicy] = await Promise.all([
        ParentalRepository.getScreentime(childId),
        ParentalRepository.listApps(childId),
        ParentalRepository.getFilterRules(childId),
        refreshChildLocation(childId),
        ParentalRepository.listGeofences(childId),
        ParentalRepository.getReportSummary(childId),
        ParentalRepository.getActiveSOS(childId),
        ParentalRepository.getAppsPolicy(childId).catch(() => null),
      ]);

      if (isMutationSettling()) return;

      if (appsPolicy && typeof appsPolicy.block_play_store === 'boolean') {
        setBlockPlayStore(prev =>
          prev === appsPolicy.block_play_store ? prev : Boolean(appsPolicy.block_play_store)
        );
      }

      setLimitMinutes(prev =>
        JSON.stringify(prev) === JSON.stringify(screentime.daily_limit_minutes)
          ? prev
          : screentime.daily_limit_minutes
      );
      setCurrentUsageMinutes(prev =>
        JSON.stringify(prev) === JSON.stringify(screentime.current_usage_minutes)
          ? prev
          : screentime.current_usage_minutes
      );
      const remoteLocked = Boolean((screentime as any).is_locked ?? screentime.is_locked_remotely);
      setDeviceLocked(prev =>
        JSON.stringify(prev) === JSON.stringify(remoteLocked)
          ? prev
          : remoteLocked
      );
      setApps(prev => (JSON.stringify(prev) === JSON.stringify(appsList) ? prev : appsList));
      setChildren(prev => {
        const next = prev.map(c => {
          if (String(c.id) !== String(childId)) return c;
          const sourceApps =
            Array.isArray(screentime.top_apps) && screentime.top_apps.length > 0
              ? screentime.top_apps
              : Array.isArray(appsList)
              ? [...appsList].sort((a: any, b: any) => Number(b?.usage_minutes || 0) - Number(a?.usage_minutes || 0))
              : [];
          const formattedUsage = sourceApps.map((a: any) => ({
            name: a.app_name || a.package_name || a.app_id,
            time: `${Math.round(a.usage_minutes || 0)}m`,
            usage_minutes: Math.round(a.usage_minutes || 0),
            color: '#8b5cf6',
          }));
          const latestBat =
            screentime.battery_percentage != null
              ? Number(screentime.battery_percentage)
              : summary?.battery_percentage != null
              ? Number(summary.battery_percentage)
              : (c as any).battery_percentage ?? c.batteryLevel ?? null;
          return {
            ...c,
            currentUsageMinutes: screentime.current_usage_minutes,
            totalLimitMinutes: screentime.daily_limit_minutes,
            battery_percentage: latestBat,
            batteryLevel: latestBat,
            battery: latestBat != null ? `${latestBat}%` : '--',
            appUsage: formattedUsage.length > 0 ? formattedUsage : c.appUsage,
          };
        });
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
      });

      let nextCategories: { [key: string]: boolean } = {};
      let nextUrls: string[] = [];
      if (filters) {
        if (Array.isArray(filters.blocked_categories)) {
          filters.blocked_categories.forEach((cat: string) => {
            nextCategories[cat] = true;
          });
        } else {
          nextCategories = filters.blocked_categories || {};
        }
        nextUrls = filters.blacklisted_urls || filters.custom_blacklisted_urls || [];
      }
      setBlockedCategories(prev =>
        JSON.stringify(prev) === JSON.stringify(nextCategories) ? prev : nextCategories
      );
      setBlockedUrls(prev => (JSON.stringify(prev) === JSON.stringify(nextUrls) ? prev : nextUrls));

      setGeofences(geofenceList);
      setReportSummary(summary);
      const isSosActive = Boolean(activeSos?.is_active ?? activeSos?.is_panic_active);
      const sosKey = isSosActive
        ? String(
            activeSos?.alert_id ||
              activeSos?.sos_alert_id ||
              activeSos?.active_alerts?.[0]?.alert_id ||
              activeSos?.active_alerts?.[0]?.timestamp ||
              activeSos?.triggered_at ||
              `active_${childId}`
          )
        : null;
      lastSosKeyRef.current = sosKey;

      if (isSosActive && acknowledgedSosIdRef.current && acknowledgedSosIdRef.current === sosKey) {
        setSosActive(false);
        setActiveAlerts([]);
      } else {
        if (!isSosActive) {
          acknowledgedSosIdRef.current = null;
        }
        setSosActive(isSosActive);
        setActiveAlerts(isSosActive ? (activeSos.active_alerts || [activeSos]) : []);
      }
    } catch (err) {
      console.warn('Backend fetch failed, falling back to local storage:', err);
      syncLocalToState(childId);
      await refreshChildLocation(childId);
    } finally {
      setIsLoading(false);
    }
  }, [syncLocalToState, refreshChildLocation]);

  /**
   * Refresh children list (checks backend & local storage)
   */
  const refreshChildrenList = useCallback(async () => {
    setIsLoading(true);
    const isOnline = await checkBackend();
    const userProfile = await Storage.getUserProfile();
    const parentEmail = (userProfile?.email || '').trim().toLowerCase();
    const storedLinkedChild = await Storage.getLinkedChild(parentEmail);

    const storedMatches = storedLinkedChild && (!storedLinkedChild.parentEmail || !parentEmail ||
      storedLinkedChild.parentEmail.trim().toLowerCase() === parentEmail);
    const isChildValid = storedMatches && String(storedLinkedChild.status || '').toUpperCase() === 'LINKED';

    if (isChildValid) {
      const existingIdx = localChildrenRef.current.findIndex(
        c => c.id === storedLinkedChild.id || c.name.toLowerCase() === storedLinkedChild.name.toLowerCase()
      );
      if (existingIdx >= 0) {
        localChildrenRef.current[existingIdx] = { ...localChildrenRef.current[existingIdx], ...storedLinkedChild, status: 'LINKED', is_device_linked: true };
      } else {
        localChildrenRef.current = [{ ...storedLinkedChild, status: 'LINKED', is_device_linked: true }, ...localChildrenRef.current];
      }
    } else {
      localChildrenRef.current = [];
    }

    if (isOnline) {
      try {
        const linkCheck = await ParentalRepository.checkParentLinked(userProfile?.user_id, parentEmail);
        const hasBackendLinked = linkCheck.is_linked === true;
        if (hasBackendLinked && linkCheck.linked_child) {
          await Storage.setLinkedChild(linkCheck.linked_child);
        }

        let childList = await ParentalRepository.listChildren(userProfile?.user_id, parentEmail);
        if (!Array.isArray(childList)) {
          childList = (childList as any)?.data || (childList as any)?.children || [];
        }

        const mappedChildren = (Array.isArray(childList) ? childList : []).map((c: any, index: number) => {
          const isLinked = hasBackendLinked || String(c.status || '').toUpperCase() === 'LINKED' || c.is_device_linked === true || c.is_active_online === true;
          const parsedBattery =
            c.battery_percentage != null
              ? Number(c.battery_percentage)
              : (c.battery && !isNaN(parseInt(c.battery, 10)) ? parseInt(c.battery, 10) : null);
          const resolvedDevice = c.device_model || c.device || c.deviceName || null;
          return {
            id: String(c.id || c.child_id || index + 1),
            name: c.name || c.child_name || 'Child Device',
            age: c.age || 10,
            parent_email: c.parent_email,
            avatarColor: index === 0 ? '#A855F7' : '#EC4899',
            battery: isLinked && parsedBattery != null ? `${parsedBattery}%` : '--',
            battery_percentage: isLinked ? parsedBattery : null,
            batteryLevel: isLinked ? parsedBattery : null,
            device: isLinked ? (resolvedDevice || 'Connected Device') : 'Not Connected',
            deviceName: isLinked ? (resolvedDevice || 'Connected Device') : 'Not Connected',
            os_type: c.os_version || c.os_type || null,
            lastActive: isLinked ? (c.is_active_online ? 'Active Now' : 'Online') : 'Waiting for connection',
            is_active_online: isLinked ? (c.is_active_online ?? true) : false,
            is_device_linked: isLinked,
            status: isLinked ? 'LINKED' : 'PENDING',
            linking_code: c.linking_code,
            permissions_granted: isLinked,
            currentUsageMinutes: c.current_usage_minutes ?? null,
            appUsage: c.app_usage || c.appUsage || []
          };
        });

        const activeLinked = (storedLinkedChild && String(storedLinkedChild.status || '').toUpperCase() === 'LINKED')
          ? storedLinkedChild
          : (linkCheck.linked_child && (hasBackendLinked || String(linkCheck.linked_child.status || '').toUpperCase() === 'LINKED') ? linkCheck.linked_child : null);

        if (activeLinked) {
          const matchIdx = mappedChildren.findIndex(
            (c: any) => String(c.id) === String(activeLinked.id || activeLinked.child_id) || (c.name && activeLinked.name && c.name.toLowerCase() === activeLinked.name.toLowerCase())
          );
          if (matchIdx >= 0) {
            mappedChildren[matchIdx] = { ...mappedChildren[matchIdx], ...activeLinked, status: 'LINKED', is_device_linked: true, permissions_granted: true };
          } else {
            mappedChildren.unshift({ ...activeLinked, status: 'LINKED', is_device_linked: true, permissions_granted: true });
          }
        }

        setChildren(mappedChildren);

        let activeId = selectedProfileId || (await Storage.getSelectedChildId());
        if (!activeId || !mappedChildren.some((c: any) => c.id === activeId)) {
          activeId = mappedChildren.length > 0 ? mappedChildren[0].id : '';
        }
        setSelectedProfileId(activeId);
        await Storage.setSelectedChildId(activeId);
        if (activeId) {
          await refreshChildData(activeId);
        }
        setIsLoading(false);
        return;
      } catch (err) {
        console.error('Error fetching children:', err);
      }
    }

    // Offline / local fallback mode
    const fallbackList = [...localChildrenRef.current];
    setChildren(fallbackList);
    let activeId = selectedProfileId;
    if (!activeId || !fallbackList.some(c => c.id === activeId)) {
      activeId = fallbackList.length > 0 ? fallbackList[0].id : '';
    }
    setSelectedProfileId(activeId);
    if (activeId) {
      syncLocalToState(activeId);
    }
    setIsLoading(false);
  }, [selectedProfileId, checkBackend, refreshChildData, syncLocalToState]);

  // Initial load & reactive Storage listener
  useEffect(() => {
    refreshChildrenList();
    const unsubscribe = Storage.subscribe('*', () => {
      if (!isMutationSettling()) {
        refreshChildrenList();
      }
    });
    return () => {
      unsubscribe();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Background polling paused during in-flight / settling mutations, with explicit cleanup
  useEffect(() => {
    if (!selectedProfileId || !backendAvailable) return;
    const pollInterval = setInterval(() => {
      if (!isMutationSettling()) {
        refreshChildData(selectedProfileId);
      }
    }, 15000);
    return () => {
      clearInterval(pollInterval);
    };
  }, [selectedProfileId, backendAvailable, refreshChildData]);

  // Handle selected child profile changes
  const selectProfile = useCallback(async (id: string) => {
    setSelectedProfileId(id);
    await Storage.setSelectedChildId(id);
    if (backendAvailable) {
      await refreshChildData(id);
    } else {
      syncLocalToState(id);
    }
  }, [backendAvailable, refreshChildData, syncLocalToState]);

  /**
   * Action methods
   */
  const changeDeviceLock = useCallback(async (isLocked: boolean) => {
    beginMutation();
    setDeviceLocked(isLocked);
    const target = localScreentimeRef.current[selectedProfileId] || {
      child_id: selectedProfileId,
      daily_limit_minutes: limitMinutes,
      current_usage_minutes: currentUsageMinutes,
      is_locked_remotely: isLocked,
    };
    target.is_locked_remotely = isLocked;
    localScreentimeRef.current[selectedProfileId] = target;
    await Storage.setScreentime(selectedProfileId, target);

    try {
      if (backendAvailable) {
        await ParentalRepository.remoteLock(selectedProfileId, isLocked);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, limitMinutes, currentUsageMinutes, beginMutation, endMutation]);

  const changeChildDailyLimit = useCallback(async (minutes: number) => {
    beginMutation();
    setLimitMinutes(minutes);
    const target = localScreentimeRef.current[selectedProfileId] || {
      child_id: selectedProfileId,
      daily_limit_minutes: minutes,
      current_usage_minutes: currentUsageMinutes,
      is_locked_remotely: deviceLocked,
    };
    target.daily_limit_minutes = minutes;
    localScreentimeRef.current[selectedProfileId] = target;
    await Storage.setScreentime(selectedProfileId, target);

    try {
      if (backendAvailable) {
        await ParentalRepository.updateDailyLimit(selectedProfileId, minutes);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, currentUsageMinutes, deviceLocked, beginMutation, endMutation]);

  const toggleBlockApp = useCallback(async (appId: string, appName: string, isBlocked?: boolean) => {
    beginMutation();
    const currentApp =
      apps.find(a => a.app_id === appId) ??
      localAppsRef.current[selectedProfileId]?.find(a => a.app_id === appId);
    const nextBlocked = isBlocked !== undefined ? isBlocked : !(currentApp?.is_blocked ?? false);

    // Optimistic UI state flip
    setApps(prev => {
      const updated = prev.map(a =>
        a.app_id === appId ? { ...a, is_blocked: nextBlocked } : a
      );
      Storage.setApps(selectedProfileId, updated);
      return updated;
    });

    const list = localAppsRef.current[selectedProfileId] || [];
    const app = list.find(a => a.app_id === appId);
    if (app) {
      app.is_blocked = nextBlocked;
    }

    try {
      if (backendAvailable) {
        await ParentalRepository.toggleAppLockout(selectedProfileId, appId, nextBlocked);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [apps, backendAvailable, selectedProfileId, beginMutation, endMutation]);

  const approveApp = useCallback(async (packageName: string, approved: boolean) => {
    beginMutation();
    const nextStatus = approved ? 'APPROVED' : 'BLOCKED';
    const nextBlocked = !approved;

    setApps(prev => {
      const updated = prev.map(a =>
        (a.package_name || a.app_id) === packageName
          ? { ...a, approval_status: nextStatus, is_blocked: nextBlocked }
          : a
      );
      Storage.setApps(selectedProfileId, updated);
      return updated;
    });

    try {
      if (backendAvailable) {
        await ParentalRepository.approveApp(selectedProfileId, packageName, approved);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, beginMutation, endMutation]);

  const setAppDailyLimit = useCallback(async (packageName: string, dailyLimitMinutes: number) => {
    beginMutation();

    setApps(prev => {
      const updated = prev.map(a =>
        (a.package_name || a.app_id) === packageName
          ? { ...a, daily_limit_minutes: dailyLimitMinutes }
          : a
      );
      Storage.setApps(selectedProfileId, updated);
      return updated;
    });

    try {
      if (backendAvailable) {
        await ParentalRepository.setAppDailyLimit(selectedProfileId, packageName, dailyLimitMinutes);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, beginMutation, endMutation]);

  const toggleHideApp = useCallback(async (packageName: string, isHidden: boolean) => {
    beginMutation();

    setApps(prev => {
      const updated = prev.map(a =>
        (a.package_name || a.app_id) === packageName
          ? { ...a, is_hidden: isHidden, is_blocked: isHidden }
          : a
      );
      Storage.setApps(selectedProfileId, updated);
      return updated;
    });

    try {
      if (backendAvailable) {
        await ParentalRepository.toggleHideApp(selectedProfileId, packageName, isHidden);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, beginMutation, endMutation]);

  const setPlayStorePolicy = useCallback(async (blockDownloads: boolean) => {
    beginMutation();
    setBlockPlayStore(blockDownloads);

    try {
      if (backendAvailable) {
        await ParentalRepository.setPlayStorePolicy(selectedProfileId, blockDownloads);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, beginMutation, endMutation]);

  const toggleFilterCategory = useCallback(async (categoryName: string, isBlocked: boolean) => {
    beginMutation();
    setBlockedCategories(prev => ({ ...prev, [categoryName]: isBlocked }));
    try {
      if (backendAvailable) {
        await ParentalRepository.toggleFilterCategory(selectedProfileId, categoryName, isBlocked);
      } else {
        const target = localFiltersRef.current[selectedProfileId];
        if (target) target.blocked_categories[categoryName] = isBlocked;
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, beginMutation, endMutation]);

  const addBlacklistUrl = useCallback(async (url: string) => {
    if (!url) return;
    beginMutation();
    const cleanUrl = url.trim().toLowerCase();
    setBlockedUrls(prev => [...prev, cleanUrl]);

    try {
      if (backendAvailable) {
        await ParentalRepository.blacklistUrl(selectedProfileId, cleanUrl);
      } else {
        const target = localFiltersRef.current[selectedProfileId];
        if (target) target.blacklisted_urls.push(cleanUrl);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, beginMutation, endMutation]);

  const removeBlacklistUrl = useCallback(async (url: string) => {
    beginMutation();
    setBlockedUrls(prev => prev.filter(u => u !== url));
    try {
      if (backendAvailable) {
        await ParentalRepository.removeBlacklistUrl(selectedProfileId, url);
      } else {
        const target = localFiltersRef.current[selectedProfileId];
        if (target) target.blacklisted_urls = target.blacklisted_urls.filter(u => u !== url);
      }
    } catch (e) {
      console.error(e);
    } finally {
      endMutation();
    }
  }, [backendAvailable, selectedProfileId, beginMutation, endMutation]);


  const generateLinkingCode = useCallback(async () => {
    if (backendAvailable) {
      try {
        const res = await ParentalRepository.generateLinkingCode(selectedProfileId);
        if (res?.linking_code) {
          await Storage.setPendingCode(res.linking_code);
        }
        // Reload children to display the generated linking code
        await refreshChildrenList();
        return res.linking_code;
      } catch (e) {
        console.error(e);
      }
    }

    // Local code generation & persistence to Storage DB
    const partLeft = Math.floor(100 + Math.random() * 900);
    const partRight = Math.floor(100 + Math.random() * 900);
    const mockCode = `${partLeft}-${partRight}`;

    await Storage.setPendingCode(mockCode);
    const activeChild = localChildrenRef.current.find(c => c.id === selectedProfileId);
    if (activeChild) {
      activeChild.linking_code = mockCode;
    }
    setChildren([...localChildrenRef.current]);
    await Storage.setChildrenList(localChildrenRef.current);
    return mockCode;
  }, [backendAvailable, selectedProfileId, refreshChildrenList]);

  const createChildProfile = useCallback(async (name: string, age: number, linkingCode: string) => {
    await Storage.setPendingCode(linkingCode);

    if (backendAvailable) {
      try {
        const newChild = await ParentalRepository.createChild(name, age, linkingCode);
        await refreshChildrenList();
        return newChild;
      } catch (e) {
        console.error('Error creating child profile:', e);
        throw e;
      }
    } else {
      const newChild = {
        id: (localChildrenRef.current.length + 1).toString(),
        name,
        age,
        avatarColor: localChildrenRef.current.length % 2 === 0 ? '#EC4899' : '#A855F7',
        battery: '--',
        battery_percentage: null,
        batteryLevel: null,
        device: 'Child Device',
        deviceName: 'Child Device',
        lastActive: 'Active Now',
        is_active_online: true,
        linking_code: linkingCode,
        appUsage: []
      };
      localChildrenRef.current.push(newChild);
      setChildren([...localChildrenRef.current]);
      setSelectedProfileId(newChild.id);
      await Storage.setChildrenList(localChildrenRef.current);
      return newChild;
    }
  }, [backendAvailable, refreshChildrenList]);

  const addNewGeofence = useCallback(async (name: string, lat: number, lng: number, radius: number) => {
    const newFence: GeofenceZone = {
      id: String(Math.random()),
      child_id: selectedProfileId,
      name,
      latitude: lat,
      longitude: lng,
      radius_meters: radius,
      status: 'ACTIVE',
    };
    setGeofences(prev => [...prev, newFence]);

    if (backendAvailable) {
      try {
        await ParentalRepository.createGeofence(selectedProfileId, name, lat, lng, radius);
      } catch (e) {
        console.error(e);
      }
    } else {
      const list = localGeofencesRef.current[selectedProfileId] || [];
      list.push(newFence);
    }
  }, [backendAvailable, selectedProfileId]);

  const triggerSOS = useCallback(async (lat: number, lng: number, message: string) => {
    setSosActive(true);
    if (backendAvailable) {
      try {
        await ParentalRepository.triggerSOS(selectedProfileId, lat, lng, message);
      } catch (e) {
        console.error(e);
      }
    }
  }, [backendAvailable, selectedProfileId]);

  const resolveSOS = useCallback(async (resolveOnServer: boolean = true) => {
    acknowledgedSosIdRef.current = lastSosKeyRef.current || `active_${selectedProfileId}`;
    setSosActive(false);
    setActiveAlerts([]);
    if (resolveOnServer && backendAvailable && selectedProfileId) {
      mutationCountRef.current += 1;
      setIsMutating(true);
      try {
        await ParentalRepository.resolveSOS(selectedProfileId);
      } catch (e) {
        console.error(e);
      } finally {
        mutationCountRef.current = Math.max(0, mutationCountRef.current - 1);
        setIsMutating(mutationCountRef.current > 0);
      }
    }
  }, [backendAvailable, selectedProfileId]);

  const updateSosPreferences = useCallback(async (emailEnabled: boolean, email: string, phoneEnabled: boolean, phone: string) => {
    if (backendAvailable) {
      try {
        await ParentalRepository.updateSOSPreferences(selectedProfileId, emailEnabled, email, phoneEnabled, phone);
      } catch (e) {
        console.error(e);
      }
    } else {
      localSosPreferencesRef.current[selectedProfileId] = {
        email_enabled: emailEnabled,
        parent_email: email,
        phone_enabled: phoneEnabled,
        parent_phone: phone,
      };
    }
  }, [backendAvailable, selectedProfileId]);

  const getSosPreferences = useCallback(() => {
    if (backendAvailable) {
      // Fetch or use mock
      return localSosPreferencesRef.current[selectedProfileId] || { email_enabled: false, parent_email: '', phone_enabled: false, parent_phone: '' };
    }
    return localSosPreferencesRef.current[selectedProfileId] || { email_enabled: false, parent_email: '', phone_enabled: false, parent_phone: '' };
  }, [backendAvailable, selectedProfileId]);

  const unlinkChildDevice = useCallback(async (childId: string) => {
    try {
      await Storage.setLinkedChild(null);
      await Storage.removeLinkedChild();
      await Storage.setSelectedChildId('');
    } catch {}

    if (backendAvailable) {
      try {
        await ParentalRepository.unlinkChildDevice(childId);
      } catch (e) {
        console.error(e);
      }
    }

    localChildrenRef.current = localChildrenRef.current.filter(c => c.id !== childId);
    setChildren(prev => prev.filter(c => c.id !== childId));
    if (selectedProfileId === childId) {
      const remaining = localChildrenRef.current;
      setSelectedProfileId(remaining.length > 0 ? remaining[0].id : '');
    }

    try {
      await refreshChildrenList();
    } catch {}
  }, [backendAvailable, selectedProfileId, refreshChildrenList]);

  return {
    isLoading,
    isMutating,
    backendAvailable,
    children,
    selectedProfileId,
    selectProfile,
    unlinkChildDevice,
    deviceLocked,
    changeDeviceLock,
    limitMinutes,
    currentUsageMinutes,
    changeChildDailyLimit,
    apps,
    toggleBlockApp,
    blockPlayStore,
    approveApp,
    setAppDailyLimit,
    toggleHideApp,
    setPlayStorePolicy,
    blockedUrls,
    addBlacklistUrl,
    removeBlacklistUrl,
    blockedCategories,
    toggleFilterCategory,
    location,
    locationHistory,
    refreshChildLocation,
    geofences,
    addNewGeofence,
    reportSummary,
    sosActive,
    triggerSOS,
    resolveSOS,
    activeAlerts,
    updateSosPreferences,
    getSosPreferences,
    generateLinkingCode,
    createChildProfile,
    refreshData: () => refreshChildrenList(),
  };
}
