package com.aepttas.shield;

import android.app.AppOpsManager;
import android.app.admin.DevicePolicyManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Process;
import android.os.UserManager;
import android.provider.Settings;
import android.telecom.TelecomManager;
import android.text.TextUtils;
import android.util.Base64;
import android.util.Log;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;

import androidx.annotation.NonNull;

import com.aepttas.shield.receivers.PackageInstallReceiver;
import com.aepttas.shield.receivers.ShieldDeviceAdminReceiver;
import com.aepttas.shield.services.AppBlockerService;
import com.aepttas.shield.services.ChildProtectionService;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * UsageStatsModule
 * Native Bridge for Android PACKAGE_USAGE_STATS permission, safe installed-app scanning,
 * and Accessibility-backed AppBlockerService package synchronization.
 */
public class UsageStatsModule extends ReactContextBaseJavaModule {
    private static final String TAG = "UsageStatsModule";
    private static final int ICON_SIZE_PX = 48;
    private static final Map<String, String> ICON_CACHE = new ConcurrentHashMap<>();
    private static final Set<String> CORE_PROTECTED_PACKAGES = new HashSet<>(Arrays.asList(
        "android",
        "com.android.systemui",
        "com.android.settings",
        "com.android.phone",
        "com.android.server.telecom",
        "com.android.incallui",
        "com.google.android.dialer",
        "com.samsung.android.dialer",
        "com.samsung.android.incallui",
        "com.android.dialer",
        "com.android.contacts",
        "com.android.providers.telephony",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.google.android.inputmethod.latin",
        "com.touchtype.swiftkey",
        "com.samsung.android.honeyboard"
    ));

    private final ReactApplicationContext reactContext;

    public UsageStatsModule(ReactApplicationContext reactContext) {
        super(reactContext);
        this.reactContext = reactContext;
    }

    @NonNull
    @Override
    public String getName() {
        return "UsageStatsModule";
    }

    /**
     * Check if PACKAGE_USAGE_STATS permission is granted via AppOpsManager
     */
    @ReactMethod
    public void checkUsagePermission(Promise promise) {
        try {
            AppOpsManager appOps = (AppOpsManager) reactContext.getSystemService(Context.APP_OPS_SERVICE);
            if (appOps == null) {
                promise.resolve(false);
                return;
            }
            int mode = appOps.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                reactContext.getPackageName()
            );
            boolean granted = (mode == AppOpsManager.MODE_ALLOWED);
            Log.d(TAG, "checkUsagePermission: " + granted);
            promise.resolve(granted);
        } catch (Exception e) {
            Log.e(TAG, "Error checking usage permission: " + e.getMessage());
            promise.resolve(false);
        }
    }

    /**
     * Open Android Usage Access Settings screen for this application
     */
    @ReactMethod
    public void requestUsagePermission(Promise promise) {
        try {
            Intent intent = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                intent.setData(Uri.parse("package:" + reactContext.getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            if (intent.resolveActivity(reactContext.getPackageManager()) != null) {
                reactContext.startActivity(intent);
            } else {
                Intent fallback = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                reactContext.startActivity(fallback);
            }
            promise.resolve(true);
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                reactContext.startActivity(fallback);
                promise.resolve(true);
            } catch (Exception ex) {
                Log.e(TAG, "Error launching usage access settings: " + ex.getMessage());
                promise.reject("ACTIVITY_NOT_FOUND", ex.getMessage());
            }
        }
    }

    /**
     * Sync the blocked package list from JS into SharedPreferences for AppBlockerService.
     */
    @ReactMethod
    public void setBlockedPackages(ReadableArray packages, Promise promise) {
        try {
            PackageManager pm = reactContext.getPackageManager();
            Set<String> excluded = getExcludedPackages(pm);
            Set<String> nextSet = new HashSet<>();

            if (packages != null) {
                for (int i = 0; i < packages.size(); i++) {
                    String pkg = packages.getString(i);
                    if (pkg != null) {
                        String trimmed = pkg.trim();
                        if (!trimmed.isEmpty() && !excluded.contains(trimmed)) {
                            nextSet.add(trimmed);
                        }
                    }
                }
            }

            SharedPreferences prefs = reactContext.getSharedPreferences(
                AppBlockerService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            prefs.edit()
                .putStringSet(AppBlockerService.KEY_BLOCKED_PACKAGES, new HashSet<>(nextSet))
                .apply();

            broadcastPolicyUpdated();
            Log.d(TAG, "Synced blocked packages count: " + nextSet.size());
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "Error saving blocked packages: " + e.getMessage());
            promise.reject("SET_BLOCKED_ERROR", e.getMessage());
        }
    }

    /**
     * Store system-wide remote device lock state in SharedPreferences for AppBlockerService.
     */
    @ReactMethod
    public void setDeviceLocked(boolean locked, Promise promise) {
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences(
                AppBlockerService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            prefs.edit()
                .putBoolean(AppBlockerService.KEY_DEVICE_LOCKED, locked)
                .apply();

            if (!locked) {
                Intent unlockIntent = new Intent(BlockedAppActivity.ACTION_UNLOCK);
                unlockIntent.setPackage(reactContext.getPackageName());
                reactContext.sendBroadcast(unlockIntent);
            }
            broadcastPolicyUpdated();
            Log.d(TAG, "Updated native is_device_locked: " + locked);
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "Error setting device lock state: " + e.getMessage());
            promise.reject("SET_LOCKED_ERROR", e.getMessage());
        }
    }

    /**
     * Sync unified App Management enforcement policy JSON into SharedPreferences("aepttas_prefs")
     * and apply OS-level DevicePolicyManager hiding/Play Store restriction when Device Owner is active.
     */
    @ReactMethod
    public void syncAppManagementPolicy(String policyJson, Promise promise) {
        try {
            JSONObject obj = new JSONObject(policyJson != null && !policyJson.trim().isEmpty() ? policyJson : "{}");
            PackageManager pm = reactContext.getPackageManager();
            Set<String> excluded = getExcludedPackages(pm);

            boolean blockPlayStore = obj.optBoolean("block_play_store", false);
            int dailyLimitMinutes = obj.optInt("daily_limit_minutes", 0);
            Set<String> blocked = jsonArrayToPackageSet(obj.optJSONArray("blocked_packages"), excluded);
            Set<String> hidden = jsonArrayToPackageSet(obj.optJSONArray("hidden_packages"), excluded);
            Set<String> pending = jsonArrayToPackageSet(obj.optJSONArray("pending_packages"), excluded);
            JSONObject limitsObj = obj.optJSONObject("app_limits");
            String limitsJson = limitsObj != null ? limitsObj.toString() : "{}";

            SharedPreferences mgmtPrefs = reactContext.getSharedPreferences(
                PackageInstallReceiver.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            Set<String> previouslyHidden = new HashSet<>(
                mgmtPrefs.getStringSet("dpm_hidden_packages", Collections.emptySet())
            );

            SharedPreferences.Editor mgmtEditor = mgmtPrefs.edit()
                .putBoolean(AppBlockerService.KEY_MGMT_BLOCK_PLAY_STORE, blockPlayStore)
                .putStringSet(AppBlockerService.KEY_MGMT_BLOCKED, new HashSet<>(blocked))
                .putStringSet(AppBlockerService.KEY_MGMT_HIDDEN, new HashSet<>(hidden))
                .putStringSet(PackageInstallReceiver.KEY_PENDING_PACKAGES, new HashSet<>(pending))
                .putString(AppBlockerService.KEY_MGMT_LIMITS_JSON, limitsJson);
            if (obj.has("daily_limit_minutes")) {
                mgmtEditor.putInt(AppBlockerService.KEY_MGMT_TOTAL_DAILY_LIMIT, dailyLimitMinutes);
            }
            mgmtEditor.apply();

            SharedPreferences blockerPrefs = reactContext.getSharedPreferences(
                AppBlockerService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            SharedPreferences.Editor blockerEditor = blockerPrefs.edit()
                .putStringSet(AppBlockerService.KEY_BLOCKED_PACKAGES, new HashSet<>(blocked));
            if (obj.has("is_device_locked")) {
                blockerEditor.putBoolean(AppBlockerService.KEY_DEVICE_LOCKED, obj.optBoolean("is_device_locked", false));
            }
            blockerEditor.apply();

            // Hybrid Device Owner OS-level hiding & Play Store install restriction
            try {
                DevicePolicyManager dpm = (DevicePolicyManager) reactContext.getSystemService(Context.DEVICE_POLICY_SERVICE);
                if (dpm != null && dpm.isDeviceOwnerApp(reactContext.getPackageName())) {
                    ComponentName adminComp = new ComponentName(reactContext, ShieldDeviceAdminReceiver.class);
                    for (String prevPkg : previouslyHidden) {
                        if (!hidden.contains(prevPkg)) {
                            try {
                                dpm.setApplicationHidden(adminComp, prevPkg, false);
                            } catch (Exception ignored) {}
                        }
                    }
                    for (String hidePkg : hidden) {
                        try {
                            dpm.setApplicationHidden(adminComp, hidePkg, true);
                        } catch (Exception ignored) {}
                    }
                    mgmtPrefs.edit()
                        .putStringSet("dpm_hidden_packages", new HashSet<>(hidden))
                        .apply();

                    if (blockPlayStore) {
                        dpm.addUserRestriction(adminComp, UserManager.DISALLOW_INSTALL_APPS);
                    } else {
                        dpm.clearUserRestriction(adminComp, UserManager.DISALLOW_INSTALL_APPS);
                    }
                }
            } catch (Exception dpmErr) {
                Log.w(TAG, "DevicePolicyManager enforcement skipped: " + dpmErr.getMessage());
            }

            broadcastPolicyUpdated();
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "syncAppManagementPolicy error: " + e.getMessage());
            promise.reject("SYNC_POLICY_ERROR", e.getMessage());
        }
    }

    /**
     * Save today's per-app usage minutes map into SharedPreferences("aepttas_prefs")
     * so AppBlockerService can enforce per-app daily timers instantaneously.
     */
    @ReactMethod
    public void setAppUsageMinutes(String usageMapJson, Promise promise) {
        try {
            SharedPreferences mgmtPrefs = reactContext.getSharedPreferences(
                PackageInstallReceiver.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            mgmtPrefs.edit()
                .putString(AppBlockerService.KEY_MGMT_USAGE_JSON, usageMapJson != null ? usageMapJson : "{}")
                .apply();
            broadcastPolicyUpdated();
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "setAppUsageMinutes error: " + e.getMessage());
            promise.reject("SET_USAGE_ERROR", e.getMessage());
        }
    }

    /**
     * Pop newly installed package names captured by PackageInstallReceiver for upload to backend.
     */
    @ReactMethod
    public void popPendingInstallPackages(Promise promise) {
        try {
            SharedPreferences mgmtPrefs = reactContext.getSharedPreferences(
                PackageInstallReceiver.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            Set<String> pending = new HashSet<>(
                mgmtPrefs.getStringSet(PackageInstallReceiver.KEY_PENDING_UPLOAD_PACKAGES, Collections.emptySet())
            );
            if (!pending.isEmpty()) {
                mgmtPrefs.edit().putStringSet(PackageInstallReceiver.KEY_PENDING_UPLOAD_PACKAGES, new HashSet<>()).apply();
            }
            WritableArray arr = Arguments.createArray();
            for (String pkg : pending) {
                if (pkg != null && !pkg.trim().isEmpty()) {
                    arr.pushString(pkg.trim());
                }
            }
            promise.resolve(arr);
        } catch (Exception e) {
            Log.e(TAG, "popPendingInstallPackages error: " + e.getMessage());
            promise.resolve(Arguments.createArray());
        }
    }

    private Set<String> jsonArrayToPackageSet(JSONArray arr, Set<String> excluded) {
        Set<String> set = new HashSet<>();
        if (arr == null) return set;
        for (int i = 0; i < arr.length(); i++) {
            String pkg = arr.optString(i, "").trim();
            if (!pkg.isEmpty() && !excluded.contains(pkg)) {
                set.add(pkg);
            }
        }
        return set;
    }

    /**
     * Start the 24/7 Foreground Service (`ChildProtectionService`, type=dataSync)
     */
    @ReactMethod
    public void startProtectionService(String baseUrl, String childId, String authToken, Promise promise) {
        try {
            ChildProtectionService.startService(reactContext, baseUrl, childId, authToken);
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "startProtectionService error: " + e.getMessage());
            promise.reject("PROTECTION_SERVICE_ERROR", e.getMessage());
        }
    }

    @ReactMethod
    public void stopProtectionService(Promise promise) {
        try {
            SharedPreferences prefs = reactContext.getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .remove("protection_child_id")
                .remove("protection_auth_token")
                .remove(AppBlockerService.KEY_BLOCKED_DOMAINS)
                .remove(AppBlockerService.KEY_MGMT_BLOCKED)
                .remove(AppBlockerService.KEY_MGMT_HIDDEN)
                .remove(PackageInstallReceiver.KEY_PENDING_PACKAGES)
                .apply();
            ChildProtectionService.stopService(reactContext);
            broadcastPolicyUpdated();
            promise.resolve(true);
        } catch (Exception e) {
            promise.resolve(false);
        }
    }

    @ReactMethod
    public void setBlockedDomains(ReadableArray domains, Promise promise) {
        try {
            Set<String> domainSet = new HashSet<>();
            if (domains != null) {
                for (int i = 0; i < domains.size(); i++) {
                    String normalized = normalizeDomain(domains.getString(i));
                    if (!normalized.isEmpty()) {
                        domainSet.add(normalized);
                    }
                }
            }
            SharedPreferences prefs = reactContext.getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .putStringSet(AppBlockerService.KEY_BLOCKED_DOMAINS, new HashSet<>(domainSet))
                .apply();
            broadcastPolicyUpdated();
            Log.i(TAG, "Synced blocked_domains count=" + domainSet.size());
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "setBlockedDomains error: " + e.getMessage());
            promise.reject("DOMAINS_SYNC_ERROR", e.getMessage());
        }
    }

    public static String normalizeDomain(String raw) {
        if (raw == null) return "";
        String d = raw.trim().toLowerCase();
        if (d.isEmpty()) return "";
        if (d.startsWith("http://")) d = d.substring(7);
        else if (d.startsWith("https://")) d = d.substring(8);
        int slash = d.indexOf('/');
        if (slash >= 0) d = d.substring(0, slash);
        int q = d.indexOf('?');
        if (q >= 0) d = d.substring(0, q);
        int hash = d.indexOf('#');
        if (hash >= 0) d = d.substring(0, hash);
        int colon = d.indexOf(':');
        if (colon >= 0) d = d.substring(0, colon);
        if (d.startsWith("www.")) d = d.substring(4);
        return d.trim();
    }

    private void broadcastPolicyUpdated() {
        try {
            Intent intent = new Intent(AppBlockerService.ACTION_POLICY_UPDATED);
            intent.setPackage(reactContext.getPackageName());
            reactContext.sendBroadcast(intent);
        } catch (Exception ignored) {}
    }

    public static class AppUsageRecord {
        public final String packageName;
        public final String appName;
        public final String category;
        public final int usageMinutes;
        public final String iconBase64;

        public AppUsageRecord(String packageName, String appName, String category, int usageMinutes, String iconBase64) {
            this.packageName = packageName;
            this.appName = appName;
            this.category = category;
            this.usageMinutes = usageMinutes;
            this.iconBase64 = iconBase64;
        }
    }

    public static List<AppUsageRecord> queryTodayUsageRecords(Context context, boolean includeIcons) {
        UsageStatsManager usm = (UsageStatsManager) context.getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) {
            return Collections.emptyList();
        }

        Calendar calendar = Calendar.getInstance();
        calendar.set(Calendar.HOUR_OF_DAY, 0);
        calendar.set(Calendar.MINUTE, 0);
        calendar.set(Calendar.SECOND, 0);
        calendar.set(Calendar.MILLISECOND, 0);
        long startTime = calendar.getTimeInMillis();
        long endTime = System.currentTimeMillis();

        PackageManager pm = context.getPackageManager();
        Set<String> excludedPackages = computeExcludedPackages(context, pm);
        Map<String, Long> aggregatedUsage = new HashMap<>();

        UsageEvents usageEvents = usm.queryEvents(startTime, endTime);
        if (usageEvents != null) {
            UsageEvents.Event event = new UsageEvents.Event();
            String activePkg = null;
            long activeStartMs = 0L;

            while (usageEvents.hasNextEvent()) {
                if (!usageEvents.getNextEvent(event)) {
                    break;
                }
                String pkg = event.getPackageName();
                if (pkg == null || pkg.isEmpty()) {
                    continue;
                }

                int type = event.getEventType();
                long ts = event.getTimeStamp();

                boolean isResume = type == UsageEvents.Event.MOVE_TO_FOREGROUND
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && type == UsageEvents.Event.ACTIVITY_RESUMED);
                boolean isPause = type == UsageEvents.Event.MOVE_TO_BACKGROUND
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && type == UsageEvents.Event.ACTIVITY_PAUSED)
                    || type == 23
                    || type == 16
                    || type == 17
                    || type == 26;

                if (isResume) {
                    if (activePkg != null && !activePkg.equals(pkg) && activeStartMs > 0L && ts > activeStartMs) {
                        long prev = aggregatedUsage.containsKey(activePkg) ? aggregatedUsage.get(activePkg) : 0L;
                        aggregatedUsage.put(activePkg, prev + (ts - activeStartMs));
                        activePkg = null;
                        activeStartMs = 0L;
                    }
                    if (!excludedPackages.contains(pkg) && pm.getLaunchIntentForPackage(pkg) != null) {
                        if (activePkg == null) {
                            activePkg = pkg;
                            activeStartMs = ts;
                        }
                    }
                } else if (isPause) {
                    boolean screenOrKeyguardEnd = (type == 16 || type == 17 || type == 26);
                    if ((screenOrKeyguardEnd || pkg.equals(activePkg)) && activePkg != null && activeStartMs > 0L && ts > activeStartMs) {
                        long prev = aggregatedUsage.containsKey(activePkg) ? aggregatedUsage.get(activePkg) : 0L;
                        aggregatedUsage.put(activePkg, prev + (ts - activeStartMs));
                        activePkg = null;
                        activeStartMs = 0L;
                    }
                }
            }

            if (activePkg != null && activeStartMs > 0L && endTime > activeStartMs) {
                long prev = aggregatedUsage.containsKey(activePkg) ? aggregatedUsage.get(activePkg) : 0L;
                aggregatedUsage.put(activePkg, prev + (endTime - activeStartMs));
            }
        }

        Set<String> candidatePackages = new LinkedHashSet<>(aggregatedUsage.keySet());
        Intent launcherIntent = new Intent(Intent.ACTION_MAIN);
        launcherIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> launchables = pm.queryIntentActivities(launcherIntent, 0);
        if (launchables != null) {
            for (ResolveInfo info : launchables) {
                if (info.activityInfo != null && info.activityInfo.packageName != null) {
                    candidatePackages.add(info.activityInfo.packageName);
                }
            }
        }

        List<AppUsageRecord> out = new ArrayList<>();
        for (String pkg : candidatePackages) {
            if (pkg == null || pkg.isEmpty() || excludedPackages.contains(pkg)) {
                continue;
            }
            if (pm.getLaunchIntentForPackage(pkg) == null) {
                continue;
            }
            ApplicationInfo appInfo;
            try {
                appInfo = pm.getApplicationInfo(pkg, 0);
            } catch (PackageManager.NameNotFoundException e) {
                continue;
            }

            CharSequence label = pm.getApplicationLabel(appInfo);
            String appName = label != null ? label.toString().trim() : pkg;
            if ("Call Management".equalsIgnoreCase(appName)) {
                continue;
            }

            long millis = aggregatedUsage.containsKey(pkg) ? aggregatedUsage.get(pkg) : 0L;
            int minutes = (int) Math.round(millis / 60000.0);
            if (minutes <= 0 && millis > 5000) {
                minutes = 1;
            }

            String category = resolveCategoryStatic(appInfo, pkg);
            String iconBase64 = includeIcons ? getAppIconBase64Static(pm, appInfo, pkg) : null;
            out.add(new AppUsageRecord(pkg, appName, category, minutes, iconBase64));
        }
        return out;
    }

    /**
     * Open Android Accessibility Settings so the user/parent can enable AppBlockerService.
     */
    @ReactMethod
    public void openAccessibilitySettings(Promise promise) {
        try {
            Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            reactContext.startActivity(intent);
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "Error opening accessibility settings: " + e.getMessage());
            promise.reject("ACCESSIBILITY_SETTINGS_ERROR", e.getMessage());
        }
    }

    /**
     * Check whether AppBlockerService is currently enabled in Android Accessibility settings.
     */
    @ReactMethod
    public void checkAccessibilityPermission(Promise promise) {
        promise.resolve(isAppBlockerAccessibilityEnabled());
    }

    @ReactMethod
    public void isAccessibilityServiceEnabled(Promise promise) {
        promise.resolve(isAppBlockerAccessibilityEnabled());
    }

    private boolean isAppBlockerAccessibilityEnabled() {
        try {
            String expectedService = new ComponentName(reactContext, AppBlockerService.class).flattenToString();
            String pkgPrefix = reactContext.getPackageName() + "/";
            String enabledServices = Settings.Secure.getString(
                reactContext.getContentResolver(),
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
            );
            if (enabledServices == null || enabledServices.isEmpty()) {
                return false;
            }
            TextUtils.SimpleStringSplitter splitter = new TextUtils.SimpleStringSplitter(':');
            splitter.setString(enabledServices);
            while (splitter.hasNext()) {
                String componentName = splitter.next();
                if (expectedService.equalsIgnoreCase(componentName)
                    || (componentName.startsWith(pkgPrefix) && componentName.contains("AppBlockerService"))) {
                    return true;
                }
            }
            return false;
        } catch (Exception e) {
            Log.e(TAG, "Error checking accessibility service state: " + e.getMessage());
            return false;
        }
    }

    /**
     * Read current battery percentage from sticky ACTION_BATTERY_CHANGED broadcast.
     */
    @ReactMethod
    public void getBatteryPercentage(Promise promise) {
        try {
            IntentFilter ifilter = new IntentFilter(Intent.ACTION_BATTERY_CHANGED);
            Intent batteryStatus = reactContext.registerReceiver(null, ifilter);
            if (batteryStatus == null) {
                promise.resolve(null);
                return;
            }
            int level = batteryStatus.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = batteryStatus.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
            if (level < 0 || scale <= 0) {
                promise.resolve(null);
                return;
            }
            int pct = Math.max(0, Math.min(100, Math.round((level * 100f) / scale)));
            promise.resolve(pct);
        } catch (Exception e) {
            Log.e(TAG, "getBatteryPercentage error: " + e.getMessage());
            promise.resolve(null);
        }
    }

    /**
     * Query today-only foreground usage minutes per safe launchable application
     * using UsageStatsManager.queryEvents(midnightLocalMillis, nowMillis).
     */
    @ReactMethod
    public void getDailyAppUsage(Promise promise) {
        try {
            List<AppUsageRecord> records = queryTodayUsageRecords(reactContext, true);
            WritableArray result = Arguments.createArray();
            JSONObject usageSnapshot = new JSONObject();
            for (AppUsageRecord rec : records) {
                usageSnapshot.put(rec.packageName, rec.usageMinutes);

                WritableMap item = Arguments.createMap();
                item.putString("package_name", rec.packageName);
                item.putString("app_name", rec.appName);
                item.putString("category", rec.category);
                item.putInt("usage_minutes", rec.usageMinutes);
                if (rec.iconBase64 != null) {
                    item.putString("icon_base64", rec.iconBase64);
                }
                result.pushMap(item);
            }

            try {
                reactContext.getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(AppBlockerService.KEY_MGMT_USAGE_JSON, usageSnapshot.toString())
                    .apply();
            } catch (Exception ignored) {}

            promise.resolve(result);
        } catch (Exception e) {
            Log.e(TAG, "Error querying daily app usage: " + e.getMessage());
            promise.reject("USAGE_STATS_ERROR", e.getMessage());
        }
    }

    private Set<String> getExcludedPackages(PackageManager pm) {
        return computeExcludedPackages(reactContext, pm);
    }

    public static Set<String> computeExcludedPackages(Context context, PackageManager pm) {
        Set<String> excluded = new HashSet<>(CORE_PROTECTED_PACKAGES);
        excluded.add(context.getPackageName());

        // Exclude default & installed Home launchers
        try {
            Intent homeIntent = new Intent(Intent.ACTION_MAIN);
            homeIntent.addCategory(Intent.CATEGORY_HOME);
            ResolveInfo defaultHome = pm.resolveActivity(homeIntent, PackageManager.MATCH_DEFAULT_ONLY);
            if (defaultHome != null && defaultHome.activityInfo != null) {
                excluded.add(defaultHome.activityInfo.packageName);
            }
            List<ResolveInfo> homeApps = pm.queryIntentActivities(homeIntent, 0);
            if (homeApps != null) {
                for (ResolveInfo ri : homeApps) {
                    if (ri.activityInfo != null) {
                        excluded.add(ri.activityInfo.packageName);
                    }
                }
            }
        } catch (Exception ignored) {
        }

        // Exclude installed input methods / keyboards (e.g. Gboard)
        try {
            InputMethodManager imm = (InputMethodManager) context.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                List<InputMethodInfo> imis = imm.getInputMethodList();
                if (imis != null) {
                    for (InputMethodInfo imi : imis) {
                        if (imi.getPackageName() != null) {
                            excluded.add(imi.getPackageName());
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }

        // Exclude default phone / dialer apps
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                TelecomManager tm = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
                if (tm != null && tm.getDefaultDialerPackage() != null) {
                    excluded.add(tm.getDefaultDialerPackage());
                }
            }
            Intent dialIntent = new Intent(Intent.ACTION_DIAL, Uri.parse("tel:"));
            ResolveInfo dialer = pm.resolveActivity(dialIntent, PackageManager.MATCH_DEFAULT_ONLY);
            if (dialer != null && dialer.activityInfo != null) {
                excluded.add(dialer.activityInfo.packageName);
            }
        } catch (Exception ignored) {
        }

        return excluded;
    }

    private String resolveCategory(ApplicationInfo appInfo, String pkg) {
        return resolveCategoryStatic(appInfo, pkg);
    }

    private static String resolveCategoryStatic(ApplicationInfo appInfo, String pkg) {
        String category = "Other";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && appInfo != null) {
            int cat = appInfo.category;
            if (cat == ApplicationInfo.CATEGORY_GAME) {
                category = "Gaming";
            } else if (cat == ApplicationInfo.CATEGORY_AUDIO) {
                category = "Music & Audio";
            } else if (cat == ApplicationInfo.CATEGORY_VIDEO) {
                category = "Entertainment";
            } else if (cat == ApplicationInfo.CATEGORY_IMAGE) {
                category = "Photography";
            } else if (cat == ApplicationInfo.CATEGORY_SOCIAL) {
                category = "Social";
            } else if (cat == ApplicationInfo.CATEGORY_NEWS) {
                category = "News";
            } else if (cat == ApplicationInfo.CATEGORY_MAPS) {
                category = "Navigation";
            } else if (cat == ApplicationInfo.CATEGORY_PRODUCTIVITY) {
                category = "Productivity";
            }
        }

        if ("Other".equals(category)) {
            String lower = pkg.toLowerCase();
            if (lower.contains("game") || lower.contains("roblox") || lower.contains("minecraft")
                    || lower.contains("pubg") || lower.contains("freefire") || lower.contains("candycrush")) {
                category = "Gaming";
            } else if (lower.contains("spotify") || lower.contains("music") || lower.contains("soundcloud")) {
                category = "Music & Audio";
            } else if (lower.contains("youtube") || lower.contains("netflix") || lower.contains("primevideo")
                    || lower.contains("hotstar") || lower.contains("twitch") || lower.contains("disney")) {
                category = "Entertainment";
            } else if (lower.contains("instagram") || lower.contains("whatsapp") || lower.contains("snapchat")
                    || lower.contains("tiktok") || lower.contains("telegram") || lower.contains("facebook")
                    || lower.contains("discord") || lower.contains("reddit")) {
                category = "Social";
            } else if (lower.contains("chrome") || lower.contains("browser") || lower.contains("firefox")
                    || lower.contains("opera") || lower.contains("brave") || lower.contains("emmx")) {
                category = "Browsing";
            } else if (lower.contains("maps") || lower.contains("waze") || lower.contains("uber")) {
                category = "Navigation";
            } else if (lower.contains("docs") || lower.contains("drive") || lower.contains("gmail")
                    || lower.contains("outlook") || lower.contains("zoom") || lower.contains("teams")) {
                category = "Productivity";
            }
        }
        return category;
    }

    private static String getAppIconBase64Static(PackageManager pm, ApplicationInfo appInfo, String pkg) {
        String cached = ICON_CACHE.get(pkg);
        if (cached != null) {
            return cached;
        }
        try {
            Drawable drawable = pm.getApplicationIcon(appInfo);
            if (drawable == null) {
                return null;
            }
            Bitmap bitmap = Bitmap.createBitmap(ICON_SIZE_PX, ICON_SIZE_PX, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            drawable.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
            drawable.draw(canvas);

            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 90, baos);
            bitmap.recycle();

            String dataUri = "data:image/png;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
            ICON_CACHE.put(pkg, dataUri);
            return dataUri;
        } catch (Throwable t) {
            Log.w(TAG, "Failed to encode icon for " + pkg + ": " + t.getMessage());
            return null;
        }
    }
}
