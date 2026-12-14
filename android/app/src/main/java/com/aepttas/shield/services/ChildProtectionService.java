package com.aepttas.shield.services;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.os.UserManager;
import android.util.Log;

import androidx.annotation.Nullable;

import com.aepttas.shield.MainActivity;
import com.aepttas.shield.UsageStatsModule;
import com.aepttas.shield.receivers.PackageInstallReceiver;
import com.aepttas.shield.receivers.ShieldDeviceAdminReceiver;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * ChildProtectionService
 * Android Foreground Service (`dataSync`) that keeps policy enforcement and
 * exact local-midnight app usage telemetry running 24/7 even when RN UI is backgrounded.
 */
public class ChildProtectionService extends Service {
    private static final String TAG = "ChildProtectionSvc";
    private static final String CHANNEL_ID = "aepttas_protection_sync_channel";
    private static final int NOTIFICATION_ID = 9003;

    public static final String ACTION_START = "com.aepttas.shield.ACTION_START_PROTECTION";
    public static final String ACTION_STOP = "com.aepttas.shield.ACTION_STOP_PROTECTION";
    public static final String EXTRA_BASE_URL = "extra_base_url";
    public static final String EXTRA_CHILD_ID = "extra_child_id";
    public static final String EXTRA_AUTH_TOKEN = "extra_auth_token";

    private static final String PREF_BASE_URL = "protection_base_url";
    private static final String PREF_CHILD_ID = "protection_child_id";
    private static final String PREF_AUTH_TOKEN = "protection_auth_token";

    private ScheduledExecutorService scheduler;
    private volatile String baseUrl = "";
    private volatile String childId = "";
    private volatile String authToken = "";

    public static void startService(Context context, String baseUrl, String childId, String authToken) {
        try {
            Intent intent = new Intent(context, ChildProtectionService.class);
            intent.setAction(ACTION_START);
            intent.putExtra(EXTRA_BASE_URL, baseUrl != null ? baseUrl : "");
            intent.putExtra(EXTRA_CHILD_ID, childId != null ? childId : "");
            intent.putExtra(EXTRA_AUTH_TOKEN, authToken != null ? authToken : "");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to start ChildProtectionService: " + e.getMessage());
        }
    }

    public static void stopService(Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .remove(PREF_CHILD_ID)
                .remove(PREF_AUTH_TOKEN)
                .apply();

            Intent stopIntent = new Intent(context, ChildProtectionService.class);
            stopIntent.setAction(ACTION_STOP);
            context.startService(stopIntent);
        } catch (Exception e) {
            Log.w(TAG, "ACTION_STOP fallback stopService: " + e.getMessage());
        }
        try {
            Intent intent = new Intent(context, ChildProtectionService.class);
            context.stopService(intent);
        } catch (Exception e) {
            Log.e(TAG, "Failed to stop ChildProtectionService: " + e.getMessage());
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        startForegroundSafe();
        loadConfigFromPrefs();
        startScheduledLoops();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdownSchedulerAndForeground();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (intent != null) {
            String b = intent.getStringExtra(EXTRA_BASE_URL);
            String c = intent.getStringExtra(EXTRA_CHILD_ID);
            String t = intent.getStringExtra(EXTRA_AUTH_TOKEN);
            if (b != null && !b.trim().isEmpty()) {
                baseUrl = b.trim();
            }
            if (c != null && !c.trim().isEmpty()) {
                childId = c.trim();
            }
            if (t != null) {
                authToken = t.trim();
            }
            saveConfigToPrefs();
        } else {
            loadConfigFromPrefs();
        }

        startForegroundSafe();
        startScheduledLoops();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        shutdownSchedulerAndForeground();
        super.onDestroy();
    }

    private synchronized void shutdownSchedulerAndForeground() {
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {}
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startForegroundSafe() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "AEPTTAS Child Protection",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps parental policies and usage metrics synchronized");
            nm.createNotificationChannel(channel);
        }

        Intent launchIntent = new Intent(this, MainActivity.class);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        Notification notif = builder
            .setContentTitle("AEPTTAS Child Protection Active")
            .setContentText("Background policy sync and safety guard running")
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentIntent(pi)
            .setOngoing(true)
            .build();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, notif);
            }
        } catch (Exception e) {
            Log.e(TAG, "startForeground warning: " + e.getMessage());
        }
    }

    private void loadConfigFromPrefs() {
        SharedPreferences prefs = getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
        if (baseUrl.isEmpty()) baseUrl = prefs.getString(PREF_BASE_URL, "");
        if (childId.isEmpty()) childId = prefs.getString(PREF_CHILD_ID, "");
        if (authToken.isEmpty()) authToken = prefs.getString(PREF_AUTH_TOKEN, "");
    }

    private void saveConfigToPrefs() {
        SharedPreferences prefs = getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(PREF_BASE_URL, baseUrl)
            .putString(PREF_CHILD_ID, childId)
            .putString(PREF_AUTH_TOKEN, authToken)
            .apply();
    }

    private synchronized void startScheduledLoops() {
        if (scheduler != null && !scheduler.isShutdown()) {
            return;
        }
        scheduler = Executors.newScheduledThreadPool(2);
        scheduler.scheduleAtFixedRate(this::runPolicySyncTick, 1, 15, TimeUnit.SECONDS);
        scheduler.scheduleAtFixedRate(this::runUsageSyncTick, 3, 30, TimeUnit.SECONDS);
    }

    private void runPolicySyncTick() {
        if (baseUrl.isEmpty() || childId.isEmpty()) {
            return;
        }
        try {
            flushPendingInstalls();

            String response = httpGet(baseUrl + "/api/apps/" + childId + "/policy");
            if (response == null || response.isEmpty()) {
                return;
            }
            JSONObject obj = new JSONObject(response);

            PackageManager pm = getPackageManager();
            Set<String> excluded = UsageStatsModule.computeExcludedPackages(this, pm);

            boolean isDeviceLocked = obj.optBoolean("is_device_locked", false);
            int dailyLimitMinutes = obj.optInt("daily_limit_minutes", 0);
            boolean blockPlayStore = obj.optBoolean("block_play_store", false);
            Set<String> blocked = jsonArrayToSet(obj.optJSONArray("blocked_packages"), excluded);
            Set<String> hidden = jsonArrayToSet(obj.optJSONArray("hidden_packages"), excluded);
            Set<String> pending = jsonArrayToSet(obj.optJSONArray("pending_packages"), excluded);
            JSONObject limitsObj = obj.optJSONObject("app_limits");
            String limitsJson = limitsObj != null ? limitsObj.toString() : "{}";

            SharedPreferences mgmtPrefs = getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
            Set<String> previouslyHidden = new HashSet<>(
                mgmtPrefs.getStringSet("dpm_hidden_packages", Collections.emptySet())
            );

            mgmtPrefs.edit()
                .putBoolean(AppBlockerService.KEY_MGMT_BLOCK_PLAY_STORE, blockPlayStore)
                .putInt(AppBlockerService.KEY_MGMT_TOTAL_DAILY_LIMIT, dailyLimitMinutes)
                .putStringSet(AppBlockerService.KEY_MGMT_BLOCKED, new HashSet<>(blocked))
                .putStringSet(AppBlockerService.KEY_MGMT_HIDDEN, new HashSet<>(hidden))
                .putStringSet(PackageInstallReceiver.KEY_PENDING_PACKAGES, new HashSet<>(pending))
                .putString(AppBlockerService.KEY_MGMT_LIMITS_JSON, limitsJson)
                .apply();

            SharedPreferences blockerPrefs = getSharedPreferences(AppBlockerService.PREFS_NAME, Context.MODE_PRIVATE);
            blockerPrefs.edit()
                .putBoolean(AppBlockerService.KEY_DEVICE_LOCKED, isDeviceLocked)
                .putStringSet(AppBlockerService.KEY_BLOCKED_PACKAGES, new HashSet<>(blocked))
                .apply();

            applyDeviceOwnerPoliciesIfActive(previouslyHidden, hidden, blockPlayStore, mgmtPrefs);

            syncBlockedDomainsFromRules(mgmtPrefs);

            Intent updateIntent = new Intent(AppBlockerService.ACTION_POLICY_UPDATED);
            updateIntent.setPackage(getPackageName());
            sendBroadcast(updateIntent);
        } catch (Exception e) {
            Log.w(TAG, "Policy sync tick error: " + e.getMessage());
        }
    }

    private void syncBlockedDomainsFromRules(SharedPreferences mgmtPrefs) {
        try {
            String rulesResp = httpGet(baseUrl + "/api/filters/" + childId + "/rules");
            if (rulesResp == null || rulesResp.isEmpty()) {
                return;
            }
            JSONObject rulesObj = new JSONObject(rulesResp);
            Set<String> domains = new HashSet<>();

            JSONObject cats = rulesObj.optJSONObject("blocked_categories");
            if (cats != null) {
                Map<String, List<String>> catMap = getCategoryDomainMap();
                boolean blockAll = cats.optBoolean("All Apps and Categories", false);
                if (blockAll) {
                    for (List<String> list : catMap.values()) {
                        domains.addAll(list);
                    }
                } else {
                    Iterator<String> keys = cats.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        if (cats.optBoolean(k, false)) {
                            for (Map.Entry<String, List<String>> entry : catMap.entrySet()) {
                                if (entry.getKey().equalsIgnoreCase(k.trim())) {
                                    domains.addAll(entry.getValue());
                                }
                            }
                        }
                    }
                }
            }

            JSONArray urlsArr = rulesObj.optJSONArray("blacklisted_urls");
            if (urlsArr == null) {
                urlsArr = rulesObj.optJSONArray("custom_blacklisted_urls");
            }
            if (urlsArr != null) {
                for (int i = 0; i < urlsArr.length(); i++) {
                    String norm = UsageStatsModule.normalizeDomain(urlsArr.optString(i, ""));
                    if (!norm.isEmpty()) {
                        domains.add(norm);
                    }
                }
            }

            mgmtPrefs.edit()
                .putStringSet(AppBlockerService.KEY_BLOCKED_DOMAINS, new HashSet<>(domains))
                .apply();
        } catch (Exception e) {
            Log.w(TAG, "Filter domain sync warning: " + e.getMessage());
        }
    }

    private Map<String, List<String>> getCategoryDomainMap() {
        Map<String, List<String>> map = new HashMap<>();
        map.put("Adult", Arrays.asList("pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com", "redtube.com", "onlyfans.com", "chaturbate.com"));
        map.put("Gambling", Arrays.asList("bet365.com", "draftkings.com", "fanduel.com", "pokerstars.com", "betway.com", "888casino.com", "stake.com"));
        map.put("Social", Arrays.asList("instagram.com", "facebook.com", "tiktok.com", "snapchat.com", "x.com", "twitter.com", "reddit.com"));
        map.put("Social Media", Arrays.asList("instagram.com", "facebook.com", "tiktok.com", "snapchat.com", "x.com", "twitter.com", "reddit.com"));
        map.put("Gaming", Arrays.asList("roblox.com", "steampowered.com", "epicgames.com", "twitch.tv", "minecraft.net", "ea.com"));
        map.put("Entertainment", Arrays.asList("netflix.com", "hulu.com", "disneyplus.com", "primevideo.com", "twitch.tv"));
        map.put("Communication", Arrays.asList("discord.com", "discordapp.com", "telegram.org", "omegle.com"));
        map.put("Shopping", Arrays.asList("amazon.com", "ebay.com", "temu.com", "shein.com"));
        return map;
    }

    private void runUsageSyncTick() {
        if (baseUrl.isEmpty() || childId.isEmpty()) {
            return;
        }
        try {
            List<UsageStatsModule.AppUsageRecord> records = UsageStatsModule.queryTodayUsageRecords(this, false);
            if (records == null || records.isEmpty()) {
                return;
            }

            JSONArray appsArray = new JSONArray();
            JSONObject usageSnapshot = new JSONObject();
            int totalMinutes = 0;

            for (UsageStatsModule.AppUsageRecord rec : records) {
                totalMinutes += Math.max(0, rec.usageMinutes);
                usageSnapshot.put(rec.packageName, rec.usageMinutes);

                JSONObject item = new JSONObject();
                item.put("package_name", rec.packageName);
                item.put("app_name", rec.appName);
                item.put("category", rec.category);
                item.put("usage_minutes", rec.usageMinutes);
                appsArray.put(item);
            }

            SharedPreferences mgmtPrefs = getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
            mgmtPrefs.edit()
                .putString(AppBlockerService.KEY_MGMT_USAGE_JSON, usageSnapshot.toString())
                .apply();

            JSONObject body = new JSONObject();
            body.put("child_id", childId);
            body.put("installed_apps", appsArray);
            body.put("screen_time_minutes", totalMinutes);
            body.put("current_usage_minutes", totalMinutes);

            Integer batPct = readBatteryPercentageSafe();
            if (batPct != null) {
                body.put("battery_percentage", batPct);
            }
            String model = (Build.BRAND + " " + Build.MODEL).trim();
            body.put("device_model", model.isEmpty() ? "Android Device" : model);
            body.put("os_version", "Android " + Build.VERSION.RELEASE);

            httpPostJson(baseUrl + "/api/apps/sync", body.toString());

            Intent updateIntent = new Intent(AppBlockerService.ACTION_POLICY_UPDATED);
            updateIntent.setPackage(getPackageName());
            sendBroadcast(updateIntent);
        } catch (Exception e) {
            Log.w(TAG, "Usage sync tick error: " + e.getMessage());
        }
    }

    private void flushPendingInstalls() {
        SharedPreferences mgmtPrefs = getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
        Set<String> pending = new HashSet<>(
            mgmtPrefs.getStringSet(PackageInstallReceiver.KEY_PENDING_UPLOAD_PACKAGES, Collections.emptySet())
        );
        if (pending.isEmpty()) return;

        PackageManager pm = getPackageManager();
        Set<String> remaining = new HashSet<>();
        for (String pkg : pending) {
            if (pkg == null || pkg.trim().isEmpty()) continue;
            try {
                String label = pkg;
                try {
                    label = pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
                } catch (Exception ignored) {}

                JSONObject payload = new JSONObject();
                payload.put("package_name", pkg);
                payload.put("app_name", label);
                if (!httpPostJson(baseUrl + "/api/apps/" + childId + "/new-install", payload.toString())) {
                    remaining.add(pkg);
                }
            } catch (Exception e) {
                remaining.add(pkg);
            }
        }
        mgmtPrefs.edit().putStringSet(PackageInstallReceiver.KEY_PENDING_UPLOAD_PACKAGES, remaining).apply();
    }

    private void applyDeviceOwnerPoliciesIfActive(
        Set<String> previouslyHidden,
        Set<String> hidden,
        boolean blockPlayStore,
        SharedPreferences mgmtPrefs
    ) {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) getSystemService(Context.DEVICE_POLICY_SERVICE);
            if (dpm != null && dpm.isDeviceOwnerApp(getPackageName())) {
                ComponentName adminComp = new ComponentName(this, ShieldDeviceAdminReceiver.class);
                for (String prev : previouslyHidden) {
                    if (!hidden.contains(prev)) {
                        try { dpm.setApplicationHidden(adminComp, prev, false); } catch (Exception ignored) {}
                    }
                }
                for (String pkg : hidden) {
                    try { dpm.setApplicationHidden(adminComp, pkg, true); } catch (Exception ignored) {}
                }
                mgmtPrefs.edit().putStringSet("dpm_hidden_packages", new HashSet<>(hidden)).apply();
                if (blockPlayStore) {
                    dpm.addUserRestriction(adminComp, UserManager.DISALLOW_INSTALL_APPS);
                } else {
                    dpm.clearUserRestriction(adminComp, UserManager.DISALLOW_INSTALL_APPS);
                }
            }
        } catch (Exception ignored) {}
    }

    private Integer readBatteryPercentageSafe() {
        try {
            Intent bat = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (bat == null) return null;
            int level = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
            if (level < 0 || scale <= 0) return null;
            return Math.max(0, Math.min(100, Math.round((level * 100f) / scale)));
        } catch (Exception e) {
            return null;
        }
    }

    private Set<String> jsonArrayToSet(JSONArray arr, Set<String> excluded) {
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

    private String httpGet(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Accept", "application/json");
            if (!authToken.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + authToken);
            }
            if (conn.getResponseCode() >= 400) return null;
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                return sb.toString();
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private boolean httpPostJson(String urlStr, String jsonBody) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "application/json");
            if (!authToken.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + authToken);
            }
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            return conn.getResponseCode() < 400;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
