package com.aepttas.shield.services;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.telecom.TelecomManager;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.aepttas.shield.BlockedAppActivity;
import com.aepttas.shield.MainActivity;
import com.aepttas.shield.UsageStatsModule;
import com.aepttas.shield.receivers.PackageInstallReceiver;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * AppBlockerService
 * Monitors foreground window transitions via AccessibilityService, dynamically receives
 * new installs & policy updates, and renders an immune TYPE_ACCESSIBILITY_OVERLAY
 * (works on POCO/MIUI even when background Activity launches are restricted) enforcing:
 *  1) System-wide remote device lock (`is_device_locked`)
 *  2) Total daily screen time limit (`daily_limit_minutes`)
 *  3) Play Store restriction (`block_play_store`)
 *  4) New-install quarantine (`pending_packages`)
 *  5) Blocked & hidden packages (`blocked_packages` / `hidden_packages`)
 *  6) Per-app daily time limits (`app_limits` vs `app_usage_minutes`)
 */
public class AppBlockerService extends AccessibilityService {
    private static final String TAG = "AppBlockerService";
    public static final String PREFS_NAME = "aepttas_blocker_prefs";
    public static final String KEY_BLOCKED_PACKAGES = "aepttas_blocked_packages";
    public static final String KEY_DEVICE_LOCKED = "is_device_locked";

    public static final String APP_MGMT_PREFS = "aepttas_prefs";
    public static final String KEY_MGMT_BLOCKED = "blocked_packages";
    public static final String KEY_MGMT_HIDDEN = "hidden_packages";
    public static final String KEY_MGMT_PENDING = "pending_packages";
    public static final String KEY_MGMT_BLOCK_PLAY_STORE = "block_play_store";
    public static final String KEY_MGMT_TOTAL_DAILY_LIMIT = "daily_limit_minutes";
    public static final String KEY_MGMT_LIMITS_JSON = "app_limits_json";
    public static final String KEY_MGMT_USAGE_JSON = "app_usage_minutes_json";
    public static final String KEY_BLOCKED_DOMAINS = "blocked_domains";
    public static final String ACTION_POLICY_UPDATED = "com.aepttas.shield.ACTION_POLICY_UPDATED";

    private static final String PLAY_STORE_PACKAGE = "com.android.vending";
    private static final long RELAUNCH_DEBOUNCE_MS = 400L;
    private static final long URL_CHECK_DEBOUNCE_MS = 120L;
    private static final Set<String> SUPPORTED_BROWSERS = new HashSet<>(Arrays.asList(
        "com.android.chrome",
        "com.mi.globalbrowser",
        "com.sec.android.app.sbrowser",
        "org.mozilla.firefox",
        "com.microsoft.emmx"
    ));

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private WindowManager windowManager;
    private View overlayView;
    private String lastOverlayKey = "";
    private long lastEnforceTimestampMs = 0L;
    private long lastUrlInspectMs = 0L;
    private volatile String currentForegroundPkg = "";

    private PackageInstallReceiver dynamicInstallReceiver;
    private BroadcastReceiver policyReceiver;

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        windowManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);

        AccessibilityServiceInfo info = getServiceInfo();
        if (info == null) {
            info = new AccessibilityServiceInfo();
        }
        info.eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
            | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED;
        info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC;
        info.notificationTimeout = 100;
        info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        setServiceInfo(info);

        registerDynamicReceivers();
        Log.i(TAG, "AppBlockerService connected with TYPE_ACCESSIBILITY_OVERLAY & URL filter.");
    }

    private void registerDynamicReceivers() {
        if (dynamicInstallReceiver == null) {
            dynamicInstallReceiver = new PackageInstallReceiver();
            IntentFilter installFilter = new IntentFilter(Intent.ACTION_PACKAGE_ADDED);
            installFilter.addDataScheme("package");
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    registerReceiver(dynamicInstallReceiver, installFilter, Context.RECEIVER_EXPORTED);
                } else {
                    registerReceiver(dynamicInstallReceiver, installFilter);
                }
            } catch (Exception e) {
                Log.w(TAG, "Dynamic PackageInstallReceiver register warning: " + e.getMessage());
            }
        }

        if (policyReceiver == null) {
            policyReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent == null) return;
                    String action = intent.getAction();
                    if (BlockedAppActivity.ACTION_UNLOCK.equals(action) || ACTION_POLICY_UPDATED.equals(action)) {
                        String pkg = currentForegroundPkg;
                        if (pkg != null && !pkg.isEmpty()) {
                            evaluatePackagePolicy(pkg, true);
                        } else {
                            SharedPreferences blockerPrefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                            if (!blockerPrefs.getBoolean(KEY_DEVICE_LOCKED, false)) {
                                dismissOverlay();
                            }
                        }
                    }
                }
            };
            IntentFilter policyFilter = new IntentFilter();
            policyFilter.addAction(ACTION_POLICY_UPDATED);
            policyFilter.addAction(BlockedAppActivity.ACTION_UNLOCK);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    registerReceiver(policyReceiver, policyFilter, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    registerReceiver(policyReceiver, policyFilter);
                }
            } catch (Exception e) {
                Log.w(TAG, "Dynamic policyReceiver register warning: " + e.getMessage());
            }
        }
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) {
            return;
        }
        int eventType = event.getEventType();
        if (eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
            && eventType != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) {
            return;
        }

        CharSequence pkgCs = event.getPackageName();
        if (pkgCs == null) {
            return;
        }
        String pkg = pkgCs.toString().trim();
        if (pkg.isEmpty()) {
            return;
        }

        if (eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            if (!pkg.equals(getPackageName())) {
                currentForegroundPkg = pkg;
            }
            if (evaluatePackagePolicy(pkg, false)) {
                return;
            }
        }

        if (SUPPORTED_BROWSERS.contains(pkg)) {
            long now = SystemClock.elapsedRealtime();
            if (eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED || (now - lastUrlInspectMs) >= URL_CHECK_DEBOUNCE_MS) {
                lastUrlInspectMs = now;
                checkBrowserAddressBarAndBlock(pkg);
            }
        }
    }

    private boolean evaluatePackagePolicy(String pkg, boolean fromPolicyUpdate) {
        if (pkg == null || pkg.isEmpty()) {
            return false;
        }

        if (isCoreSystemExemptPackage(pkg)) {
            if (pkg.equals(getPackageName())) {
                dismissOverlay();
            }
            return false;
        }

        SharedPreferences blockerPrefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences mgmtPrefs = getSharedPreferences(APP_MGMT_PREFS, Context.MODE_PRIVATE);

        boolean isDeviceLocked = blockerPrefs.getBoolean(KEY_DEVICE_LOCKED, false);
        Set<String> legacyBlocked = getSafeSet(blockerPrefs, KEY_BLOCKED_PACKAGES);
        Set<String> blockedPackages = getSafeSet(mgmtPrefs, KEY_MGMT_BLOCKED);
        Set<String> hiddenPackages = getSafeSet(mgmtPrefs, KEY_MGMT_HIDDEN);
        Log.i(TAG, "Checking package=" + pkg + " deviceLocked=" + isDeviceLocked + " blockedCount=" + (legacyBlocked.size() + blockedPackages.size()));

        // 1. System-wide remote device lock
        if (isDeviceLocked) {
            enforceLockOverlay(
                pkg,
                BlockedAppActivity.LOCK_MODE_DEVICE,
                "Device Locked by Parent",
                "Device Locked by Parent",
                "This device has been remotely locked by your parent. Only emergency phone calls and AEPTTAS Shield SOS remain accessible until unlocked.",
                !isLauncherPackage(pkg),
                fromPolicyUpdate
            );
            return true;
        }

        // Ignore exempt launcher / settings when device is not locked system-wide
        if ("com.android.settings".equals(pkg) || isLauncherPackage(pkg)) {
            dismissOverlay();
            return false;
        }

        // 2. Total daily screen time limit exceeded
        int totalDailyLimit = mgmtPrefs.getInt(KEY_MGMT_TOTAL_DAILY_LIMIT, 0);
        String usageJson = mgmtPrefs.getString(KEY_MGMT_USAGE_JSON, "{}");
        if (totalDailyLimit > 0 && computeTotalUsageMinutes(usageJson) >= totalDailyLimit) {
            enforceLockOverlay(
                pkg,
                BlockedAppActivity.LOCK_MODE_APP,
                resolveAppLabel(pkg),
                "Daily Screen Time Limit Reached",
                "Today's total screen time limit (" + totalDailyLimit + " min) has been reached.",
                true,
                fromPolicyUpdate
            );
            return true;
        }

        // 3. Play Store download restriction
        boolean blockPlayStore = mgmtPrefs.getBoolean(KEY_MGMT_BLOCK_PLAY_STORE, false);
        if (blockPlayStore && PLAY_STORE_PACKAGE.equals(pkg)) {
            enforceLockOverlay(
                pkg,
                BlockedAppActivity.LOCK_MODE_APP,
                "Google Play Store",
                "Play Store Downloads Restricted",
                "Downloading new apps from Google Play Store is disabled by your parent's safety policy.",
                true,
                fromPolicyUpdate
            );
            return true;
        }

        // 4. New install quarantine awaiting parent approval
        Set<String> pendingPackages = getSafeSet(mgmtPrefs, KEY_MGMT_PENDING);
        if (pendingPackages.contains(pkg)) {
            enforceLockOverlay(
                pkg,
                BlockedAppActivity.LOCK_MODE_APP,
                resolveAppLabel(pkg),
                "Waiting for Parent Approval",
                "This newly installed app is quarantined until your parent approves it.",
                true,
                fromPolicyUpdate
            );
            return true;
        }

        // 5. Explicitly blocked or hidden apps
        if (legacyBlocked.contains(pkg) || blockedPackages.contains(pkg) || hiddenPackages.contains(pkg)) {
            enforceLockOverlay(
                pkg,
                BlockedAppActivity.LOCK_MODE_APP,
                resolveAppLabel(pkg),
                "App Blocked by Parent",
                "This application is currently locked or hidden by your parent's safety policy.",
                true,
                fromPolicyUpdate
            );
            return true;
        }

        // 6. Per-app daily time limit exceeded
        int appLimit = getJsonInt(mgmtPrefs.getString(KEY_MGMT_LIMITS_JSON, "{}"), pkg);
        if (appLimit > 0) {
            int appUsed = getJsonInt(usageJson, pkg);
            if (appUsed >= appLimit) {
                enforceLockOverlay(
                    pkg,
                    BlockedAppActivity.LOCK_MODE_APP,
                    resolveAppLabel(pkg),
                    "Daily Time Limit Reached for This App",
                    "Daily usage limit (" + appUsed + " / " + appLimit + " min) has been reached for this app today.",
                    true,
                    fromPolicyUpdate
                );
                return true;
            }
        }

        if (SUPPORTED_BROWSERS.contains(pkg) && checkBrowserAddressBarAndBlock(pkg)) {
            return true;
        }

        dismissOverlay();
        return false;
    }

    private boolean checkBrowserAddressBarAndBlock(String browserPkg) {
        SharedPreferences mgmtPrefs = getSharedPreferences(APP_MGMT_PREFS, Context.MODE_PRIVATE);
        Set<String> blockedDomains = getSafeSet(mgmtPrefs, KEY_BLOCKED_DOMAINS);
        if (blockedDomains.isEmpty()) {
            return false;
        }

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            List<AccessibilityWindowInfo> windows = getWindows();
            if (windows != null) {
                for (AccessibilityWindowInfo w : windows) {
                    if (w != null && w.isActive()) {
                        root = w.getRoot();
                        if (root != null) break;
                    }
                }
            }
        }
        if (root == null) {
            return false;
        }

        String urlText = findAddressBarText(root, browserPkg);
        if (urlText == null || urlText.isEmpty()) {
            return false;
        }

        String candidateHost = UsageStatsModule.normalizeDomain(urlText);
        if (candidateHost.isEmpty() || !candidateHost.contains(".")) {
            return false;
        }

        for (String blocked : blockedDomains) {
            String cleanBlocked = UsageStatsModule.normalizeDomain(blocked);
            if (cleanBlocked.isEmpty()) continue;
            if (candidateHost.equals(cleanBlocked) || candidateHost.endsWith("." + cleanBlocked)) {
                Log.i(TAG, "BLOCKED website=" + candidateHost + " rule=" + cleanBlocked + " browser=" + browserPkg);
                enforceLockOverlay(
                    browserPkg,
                    BlockedAppActivity.LOCK_MODE_APP,
                    resolveAppLabel(browserPkg),
                    "Website Blocked by Parent",
                    "Access to \"" + cleanBlocked + "\" is blocked by your parent's web safety filter.",
                    true,
                    true
                );
                return true;
            }
        }
        return false;
    }

    private String findAddressBarText(AccessibilityNodeInfo root, String browserPkg) {
        String[] viewIds = new String[] {
            browserPkg + ":id/url_bar",
            browserPkg + ":id/location_bar_edit_text",
            browserPkg + ":id/url",
            "com.android.chrome:id/url_bar",
            "com.mi.globalbrowser:id/url",
            "com.sec.android.app.sbrowser:id/location_bar_edit_text",
            "org.mozilla.firefox:id/mozac_browser_toolbar_url_view",
            "com.microsoft.emmx:id/url_bar"
        };
        for (String vid : viewIds) {
            try {
                List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByViewId(vid);
                if (nodes != null) {
                    for (AccessibilityNodeInfo node : nodes) {
                        if (node != null && node.getText() != null) {
                            String txt = node.getText().toString().trim();
                            if (!txt.isEmpty()) return txt;
                        }
                    }
                }
            } catch (Exception ignored) {}
        }
        return scanAddressBarFallback(root, 0);
    }

    private String scanAddressBarFallback(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 8) return null;
        String viewId = node.getViewIdResourceName();
        if (viewId != null) {
            String lowerId = viewId.toLowerCase(Locale.US);
            if (lowerId.endsWith(":id/url_bar")
                || lowerId.endsWith(":id/location_bar_edit_text")
                || lowerId.endsWith(":id/url")
                || lowerId.endsWith(":id/mozac_browser_toolbar_url_view")) {
                CharSequence t = node.getText();
                if (t != null && t.length() > 0) {
                    return t.toString().trim();
                }
            }
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            String found = scanAddressBarFallback(node.getChild(i), depth + 1);
            if (found != null) return found;
        }
        return null;
    }

    private void enforceLockOverlay(
        String pkg,
        String lockMode,
        String appNameLabel,
        String titleText,
        String descText,
        boolean sendHome,
        boolean bypassDebounce
    ) {
        long now = SystemClock.elapsedRealtime();
        String key = titleText + ":" + pkg;
        if (!bypassDebounce && key.equals(lastOverlayKey) && (now - lastEnforceTimestampMs) < RELAUNCH_DEBOUNCE_MS) {
            return;
        }
        lastOverlayKey = key;
        lastEnforceTimestampMs = now;

        Log.i(TAG, "BLOCKED package=" + pkg + " reason=" + titleText + " mode=" + lockMode);
        if (sendHome) {
            performGlobalAction(GLOBAL_ACTION_HOME);
        }

        showAccessibilityOverlay(pkg, lockMode, appNameLabel, titleText, descText);

        // Also attempt Activity launch for OS environments where full-screen task swap is desired
        try {
            Intent blockIntent = new Intent(this, BlockedAppActivity.class);
            blockIntent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_NO_ANIMATION
            );
            blockIntent.putExtra(BlockedAppActivity.EXTRA_BLOCKED_PACKAGE, pkg);
            blockIntent.putExtra(BlockedAppActivity.EXTRA_BLOCKED_APP_NAME, appNameLabel);
            blockIntent.putExtra(BlockedAppActivity.EXTRA_LOCK_MODE, lockMode);
            blockIntent.putExtra(BlockedAppActivity.EXTRA_TITLE_OVERRIDE, titleText);
            blockIntent.putExtra(BlockedAppActivity.EXTRA_DESC_OVERRIDE, descText);
            startActivity(blockIntent);
        } catch (Exception ignored) {
            // Accessibility overlay remains visible on POCO/MIUI even if background Activity start is blocked
        }
    }

    private void showAccessibilityOverlay(
        String pkg,
        String lockMode,
        String appNameLabel,
        String titleText,
        String descText
    ) {
        mainHandler.post(() -> {
            if (windowManager == null) {
                windowManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
            }
            if (windowManager == null) return;

            removeOverlayViewInternal();

            LinearLayout root = new LinearLayout(AppBlockerService.this);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setGravity(Gravity.CENTER);
            root.setBackgroundColor(Color.parseColor("#F20B1120"));
            int pad = dp(24);
            root.setPadding(pad, pad, pad, pad);

            LinearLayout card = new LinearLayout(AppBlockerService.this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setGravity(Gravity.CENTER_HORIZONTAL);
            int cPad = dp(24);
            card.setPadding(cPad, cPad, cPad, cPad);
            GradientDrawable cardBg = new GradientDrawable();
            cardBg.setColor(Color.parseColor("#131C31"));
            cardBg.setCornerRadius(dp(18));
            cardBg.setStroke(dp(1), Color.parseColor("#EF4444"));
            card.setBackground(cardBg);

            TextView badge = new TextView(AppBlockerService.this);
            badge.setText("RESTRICTED");
            badge.setTextColor(Color.parseColor("#FCA5A5"));
            badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            badge.setTypeface(null, Typeface.BOLD);
            badge.setPadding(dp(14), dp(6), dp(14), dp(6));
            GradientDrawable badgeBg = new GradientDrawable();
            badgeBg.setColor(Color.parseColor("#3B1219"));
            badgeBg.setCornerRadius(dp(999));
            badge.setBackground(badgeBg);
            card.addView(badge);

            TextView title = new TextView(AppBlockerService.this);
            title.setText(titleText);
            title.setTextColor(Color.WHITE);
            title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21);
            title.setTypeface(null, Typeface.BOLD);
            title.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams tLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            );
            tLp.topMargin = dp(16);
            title.setLayoutParams(tLp);
            card.addView(title);

            TextView appTv = new TextView(AppBlockerService.this);
            appTv.setText(appNameLabel);
            appTv.setTextColor(Color.parseColor("#38BDF8"));
            appTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            appTv.setTypeface(null, Typeface.BOLD);
            appTv.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams aLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            );
            aLp.topMargin = dp(8);
            appTv.setLayoutParams(aLp);
            card.addView(appTv);

            TextView pkgTv = new TextView(AppBlockerService.this);
            pkgTv.setText(pkg);
            pkgTv.setTextColor(Color.parseColor("#94A3B8"));
            pkgTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            pkgTv.setGravity(Gravity.CENTER);
            card.addView(pkgTv);

            TextView descTv = new TextView(AppBlockerService.this);
            descTv.setText(descText);
            descTv.setTextColor(Color.parseColor("#CBD5E1"));
            descTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            descTv.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams dLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            );
            dLp.topMargin = dp(14);
            descTv.setLayoutParams(dLp);
            card.addView(descTv);

            Button actionBtn = new Button(AppBlockerService.this);
            boolean isDevice = BlockedAppActivity.LOCK_MODE_DEVICE.equals(lockMode);
            actionBtn.setText(isDevice ? "Open AEPTTAS Shield" : "Return to Home Screen");
            actionBtn.setAllCaps(false);
            actionBtn.setTextColor(Color.WHITE);
            actionBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            actionBtn.setTypeface(null, Typeface.BOLD);
            GradientDrawable btnBg = new GradientDrawable();
            btnBg.setColor(Color.parseColor("#6366F1"));
            btnBg.setCornerRadius(dp(12));
            actionBtn.setBackground(btnBg);
            LinearLayout.LayoutParams bLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            );
            bLp.topMargin = dp(20);
            actionBtn.setLayoutParams(bLp);
            actionBtn.setOnClickListener(v -> {
                removeOverlayViewInternal();
                if (isDevice) {
                    Intent shieldIntent = new Intent(AppBlockerService.this, MainActivity.class);
                    shieldIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    try {
                        startActivity(shieldIntent);
                    } catch (Exception ignored) {}
                } else {
                    performGlobalAction(GLOBAL_ACTION_HOME);
                }
            });
            card.addView(actionBtn);

            root.addView(card, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            ));

            WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1
                    ? WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY
                    : WindowManager.LayoutParams.TYPE_SYSTEM_ALERT,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
                PixelFormat.TRANSLUCENT
            );
            params.gravity = Gravity.CENTER;

            try {
                windowManager.addView(root, params);
                overlayView = root;
            } catch (Exception e) {
                Log.e(TAG, "Failed adding TYPE_ACCESSIBILITY_OVERLAY: " + e.getMessage());
            }
        });
    }

    private void dismissOverlay() {
        lastOverlayKey = "";
        mainHandler.post(this::removeOverlayViewInternal);
    }

    private void removeOverlayViewInternal() {
        if (overlayView != null && windowManager != null) {
            try {
                windowManager.removeView(overlayView);
            } catch (Exception ignored) {
            }
            overlayView = null;
        }
    }

    private Set<String> getSafeSet(SharedPreferences prefs, String key) {
        Set<String> stored = prefs.getStringSet(key, Collections.emptySet());
        if (stored == null || stored.isEmpty()) {
            return Collections.emptySet();
        }
        return new HashSet<>(stored);
    }

    private int getJsonInt(String jsonStr, String key) {
        if (jsonStr == null || jsonStr.isEmpty() || "{}".equals(jsonStr)) {
            return 0;
        }
        try {
            JSONObject obj = new JSONObject(jsonStr);
            return obj.optInt(key, 0);
        } catch (Exception ignored) {
            return 0;
        }
    }

    private int computeTotalUsageMinutes(String jsonStr) {
        if (jsonStr == null || jsonStr.isEmpty() || "{}".equals(jsonStr)) {
            return 0;
        }
        int total = 0;
        try {
            JSONObject obj = new JSONObject(jsonStr);
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                total += Math.max(0, obj.optInt(k, 0));
            }
        } catch (Exception ignored) {}
        return total;
    }

    @Override
    public void onInterrupt() {
        Log.w(TAG, "AppBlockerService interrupted.");
    }

    @Override
    public void onDestroy() {
        dismissOverlay();
        if (dynamicInstallReceiver != null) {
            try { unregisterReceiver(dynamicInstallReceiver); } catch (Exception ignored) {}
            dynamicInstallReceiver = null;
        }
        if (policyReceiver != null) {
            try { unregisterReceiver(policyReceiver); } catch (Exception ignored) {}
            policyReceiver = null;
        }
        super.onDestroy();
    }

    private boolean isCoreSystemExemptPackage(String pkg) {
        if (pkg.equals(getPackageName())) {
            return true;
        }
        if ("android".equals(pkg)
            || "com.android.systemui".equals(pkg)
            || "com.android.permissioncontroller".equals(pkg)
            || "com.google.android.permissioncontroller".equals(pkg)
            || "com.android.packageinstaller".equals(pkg)
            || "com.google.android.packageinstaller".equals(pkg)
            || "com.android.phone".equals(pkg)
            || "com.android.server.telecom".equals(pkg)
            || "com.android.incallui".equals(pkg)
            || "com.google.android.dialer".equals(pkg)
            || "com.samsung.android.dialer".equals(pkg)
            || "com.samsung.android.incallui".equals(pkg)
            || "com.android.dialer".equals(pkg)
            || "com.google.android.inputmethod.latin".equals(pkg)
            || "com.touchtype.swiftkey".equals(pkg)
            || "com.samsung.android.honeyboard".equals(pkg)) {
            return true;
        }

        // Exempt active input methods / keyboards dynamically
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                List<InputMethodInfo> imis = imm.getInputMethodList();
                if (imis != null) {
                    for (InputMethodInfo imi : imis) {
                        if (pkg.equals(imi.getPackageName())) {
                            return true;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }

        // Exempt active default dialer dynamically
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                TelecomManager tm = (TelecomManager) getSystemService(Context.TELECOM_SERVICE);
                if (tm != null && pkg.equals(tm.getDefaultDialerPackage())) {
                    return true;
                }
            }
            Intent dialIntent = new Intent(Intent.ACTION_DIAL, Uri.parse("tel:"));
            ResolveInfo dialer = getPackageManager().resolveActivity(dialIntent, PackageManager.MATCH_DEFAULT_ONLY);
            if (dialer != null && dialer.activityInfo != null && pkg.equals(dialer.activityInfo.packageName)) {
                return true;
            }
        } catch (Exception ignored) {
        }

        return false;
    }

    private boolean isLauncherPackage(String pkg) {
        try {
            Intent homeIntent = new Intent(Intent.ACTION_MAIN);
            homeIntent.addCategory(Intent.CATEGORY_HOME);
            List<ResolveInfo> homes = getPackageManager().queryIntentActivities(homeIntent, 0);
            if (homes != null) {
                for (ResolveInfo ri : homes) {
                    if (ri.activityInfo != null && pkg.equals(ri.activityInfo.packageName)) {
                        return true;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private String resolveAppLabel(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(info);
            if (label != null && label.length() > 0) {
                return label.toString();
            }
        } catch (Exception ignored) {
        }
        return pkg;
    }

    private int dp(int value) {
        return (int) TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            getResources().getDisplayMetrics()
        );
    }
}
