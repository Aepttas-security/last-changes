package com.aepttas.shield.receivers;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

import com.aepttas.shield.services.ChildProtectionService;

/**
 * ShieldBootReceiver
 * Automatically restarts ChildProtectionService after device reboot if this device
 * is actively linked in Child Mode (`protection_child_id` persisted in `aepttas_prefs`).
 */
public class ShieldBootReceiver extends BroadcastReceiver {
    private static final String TAG = "ShieldBootReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) {
            return;
        }
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
            && !"android.intent.action.QUICKBOOT_POWERON".equals(action)
            && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }

        SharedPreferences prefs = context.getSharedPreferences(PackageInstallReceiver.PREFS_NAME, Context.MODE_PRIVATE);
        String baseUrl = prefs.getString("protection_base_url", "");
        String childId = prefs.getString("protection_child_id", "");
        String authToken = prefs.getString("protection_auth_token", "");

        if (baseUrl != null && !baseUrl.trim().isEmpty() && childId != null && !childId.trim().isEmpty()) {
            Log.i(TAG, "Starting ChildProtectionService on boot for child_id=" + childId);
            ChildProtectionService.startService(context, baseUrl, childId, authToken);
        }
    }
}
