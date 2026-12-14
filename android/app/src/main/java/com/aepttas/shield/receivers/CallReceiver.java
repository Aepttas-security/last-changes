package com.aepttas.shield.receivers;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.telecom.TelecomManager;
import android.telephony.TelephonyManager;
import android.util.Log;

import androidx.core.content.ContextCompat;

import com.aepttas.shield.CallDetectionModule;
import com.aepttas.shield.services.BlockService;
import com.aepttas.shield.services.ScreeningService;

public class CallReceiver extends BroadcastReceiver {
    private static final String TAG = "CallReceiver";
    private static boolean wasRinging = false;

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();

        if (Intent.ACTION_NEW_OUTGOING_CALL.equals(action)) {
            String phoneNumber = intent.getStringExtra(Intent.EXTRA_PHONE_NUMBER);
            wasRinging = false;
            CallDetectionModule.onCallEvent(context, "OUTGOING", phoneNumber, null);
        }
        else if (TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(action)) {
            String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
            String incomingNumber = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);

            if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
                wasRinging = true;
                if (incomingNumber != null && !incomingNumber.isEmpty()) {
                    final Context appCtx = context.getApplicationContext();
                    final PendingResult pendingResult = goAsync();
                    new Thread(() -> {
                        try {
                            boolean blocked = BlockService.isBlockedLocal(appCtx, incomingNumber);
                            if (blocked) {
                                Log.w(TAG, "🚫 CallReceiver fallback blocking call from: " + incomingNumber);
                                endCallIfPermitted(appCtx);
                                return;
                            }

                            // Avoid duplicate popup if ScreeningService already handled this exact call within 3s
                            long elapsed = System.currentTimeMillis() - ScreeningService.lastScreenedTimestamp;
                            String lastTail = BlockService.lastDigits(ScreeningService.lastScreenedNumber);
                            String curTail = BlockService.lastDigits(incomingNumber);
                            boolean recentlyScreened = elapsed < 3000L && !curTail.isEmpty() && curTail.equals(lastTail);

                            if (!recentlyScreened) {
                                CallDetectionModule.onCallEvent(appCtx, "INCOMING", incomingNumber, null);
                            }
                        } finally {
                            pendingResult.finish();
                        }
                    }).start();
                }
            } else if (TelephonyManager.EXTRA_STATE_OFFHOOK.equals(state)) {
                // Logic: If it wasn't ringing, it's an outgoing call connecting
                if (!wasRinging) {
                    Log.d(TAG, "OFFHOOK detected without RINGING - Treating as OUTGOING");
                    CallDetectionModule.onCallEvent(context, "OFFHOOK", null, null);
                } else {
                    CallDetectionModule.onCallEvent(context, "OFFHOOK", null, null);
                }
            } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(state)) {
                wasRinging = false;
                CallDetectionModule.onCallEvent(context, "IDLE", null, null);
            }
        }
    }

    private static void endCallIfPermitted(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.ANSWER_PHONE_CALLS)
                    == PackageManager.PERMISSION_GRANTED) {
                try {
                    TelecomManager telecomManager = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
                    if (telecomManager != null) {
                        telecomManager.endCall();
                    }
                } catch (Exception e) {
                    Log.e(TAG, "TelecomManager.endCall failed: " + e.getMessage());
                }
            }
        }
    }
}
