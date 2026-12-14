package com.aepttas.shield;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.VpnService;
import android.os.Build;
import android.util.Log;

import androidx.annotation.NonNull;

import com.aepttas.shield.services.ShieldVpnService;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableArray;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * VpnFilterModule
 * React Native bridge exposing ShieldVpnService lifecycle and blocked domain sync.
 */
public class VpnFilterModule extends ReactContextBaseJavaModule {
    private static final String TAG = "VpnFilterModule";
    public static final int VPN_PERMISSION_REQUEST_CODE = 4402;

    private static Promise pendingVpnPromise;
    private static ReactApplicationContext staticContext;

    private final ReactApplicationContext reactContext;

    public VpnFilterModule(ReactApplicationContext reactContext) {
        super(reactContext);
        this.reactContext = reactContext;
        staticContext = reactContext;
    }

    @NonNull
    @Override
    public String getName() {
        return "VpnFilterModule";
    }

    /**
     * Prepare VpnService consent if needed and start ShieldVpnService.
     */
    @ReactMethod
    public void startVpnFilter(Promise promise) {
        try {
            Intent prepareIntent = VpnService.prepare(reactContext);
            if (prepareIntent != null) {
                Activity activity = reactContext.getCurrentActivity();
                if (activity == null) {
                    promise.reject("NO_ACTIVITY", "Current activity unavailable for VPN consent dialog");
                    return;
                }
                pendingVpnPromise = promise;
                activity.startActivityForResult(prepareIntent, VPN_PERMISSION_REQUEST_CODE);
                return;
            }

            launchVpnService(reactContext);
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "startVpnFilter error: " + e.getMessage());
            promise.reject("VPN_START_ERROR", e.getMessage());
        }
    }

    /**
     * Stop the running local DNS ShieldVpnService.
     */
    @ReactMethod
    public void stopVpnFilter(Promise promise) {
        try {
            Intent stopIntent = new Intent(reactContext, ShieldVpnService.class);
            stopIntent.setAction(ShieldVpnService.ACTION_STOP);
            reactContext.startService(stopIntent);
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "stopVpnFilter error: " + e.getMessage());
            promise.reject("VPN_STOP_ERROR", e.getMessage());
        }
    }

    /**
     * Store normalized blocked domains in SharedPreferences (`aepttas_blocked_domains`)
     * and refresh ShieldVpnService's live filter cache.
     */
    @ReactMethod
    public void setBlockedDomains(ReadableArray domains, Promise promise) {
        try {
            Set<String> domainSet = new HashSet<>();
            if (domains != null) {
                for (int i = 0; i < domains.size(); i++) {
                    String raw = domains.getString(i);
                    String normalized = normalizeDomain(raw);
                    if (!normalized.isEmpty()) {
                        domainSet.add(normalized);
                    }
                }
            }

            SharedPreferences prefs = reactContext.getSharedPreferences(
                ShieldVpnService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            prefs.edit()
                .putStringSet(ShieldVpnService.KEY_BLOCKED_DOMAINS, new HashSet<>(domainSet))
                .apply();

            ShieldVpnService.refreshBlockedDomains(reactContext);
            Log.d(TAG, "Synced blocked domains count: " + domainSet.size());
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "setBlockedDomains error: " + e.getMessage());
            promise.reject("VPN_DOMAINS_ERROR", e.getMessage());
        }
    }

    @ReactMethod
    public void isVpnActive(Promise promise) {
        promise.resolve(ShieldVpnService.isRunning());
    }

    public static void handleActivityResult(int resultCode) {
        Promise p = pendingVpnPromise;
        pendingVpnPromise = null;
        ReactApplicationContext ctx = staticContext;
        if (resultCode == Activity.RESULT_OK && ctx != null) {
            try {
                launchVpnService(ctx);
                if (p != null) p.resolve(true);
                return;
            } catch (Exception e) {
                if (p != null) p.reject("VPN_START_ERROR", e.getMessage());
                return;
            }
        }
        if (p != null) {
            p.resolve(false);
        }
    }

    private static void launchVpnService(Context context) {
        Intent startIntent = new Intent(context, ShieldVpnService.class);
        startIntent.setAction(ShieldVpnService.ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(startIntent);
        } else {
            context.startService(startIntent);
        }
    }

    private String normalizeDomain(String raw) {
        if (raw == null) return "";
        String d = raw.trim().toLowerCase(Locale.US);
        if (d.startsWith("http://")) d = d.substring(7);
        if (d.startsWith("https://")) d = d.substring(8);
        int slashIdx = d.indexOf('/');
        if (slashIdx >= 0) d = d.substring(0, slashIdx);
        int colonIdx = d.indexOf(':');
        if (colonIdx >= 0) d = d.substring(0, colonIdx);
        if (d.startsWith("www.")) d = d.substring(4);
        return d.trim();
    }
}
