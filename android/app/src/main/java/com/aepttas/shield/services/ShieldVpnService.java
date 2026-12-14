package com.aepttas.shield.services;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.VpnService;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.util.Log;

import com.aepttas.shield.MainActivity;

import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * ShieldVpnService
 * Lightweight local DNS-intercepting VpnService. Routes only the virtual DNS
 * resolver (10.10.0.1/32) through TUN, returning 0.0.0.0 / :: for domains in
 * `aepttas_blocked_domains` SharedPreferences and forwarding allowed queries upstream.
 */
public class ShieldVpnService extends VpnService {
    private static final String TAG = "ShieldVpnService";
    public static final String PREFS_NAME = "aepttas_vpn_prefs";
    public static final String KEY_BLOCKED_DOMAINS = "aepttas_blocked_domains";
    public static final String ACTION_START = "com.aepttas.shield.VPN_START";
    public static final String ACTION_STOP = "com.aepttas.shield.VPN_STOP";

    private static final String VIRTUAL_ADDR = "10.10.0.2";
    private static final String VIRTUAL_DNS = "10.10.0.1";
    private static final String CHANNEL_ID = "aepttas_vpn_filter_channel";
    private static final int NOTIFICATION_ID = 4401;

    private static final AtomicBoolean RUNNING = new AtomicBoolean(false);
    private static volatile Set<String> cachedBlockedDomains = Collections.emptySet();

    private ParcelFileDescriptor tunInterface;
    private Thread packetLoopThread;
    private ExecutorService dnsExecutor;
    private final Object tunWriteLock = new Object();

    public static boolean isRunning() {
        return RUNNING.get();
    }

    public static void refreshBlockedDomains(Context context) {
        if (context == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        Set<String> stored = prefs.getStringSet(KEY_BLOCKED_DOMAINS, Collections.emptySet());
        Set<String> normalized = new HashSet<>();
        if (stored != null) {
            for (String d : stored) {
                if (d != null && !d.trim().isEmpty()) {
                    normalized.add(d.trim().toLowerCase(Locale.US));
                }
            }
        }
        cachedBlockedDomains = Collections.unmodifiableSet(normalized);
        Log.d(TAG, "Refreshed blocked domains set: " + cachedBlockedDomains.size() + " entries");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            stopVpn();
            stopSelf();
            return START_NOT_STICKY;
        }

        refreshBlockedDomains(this);
        startForegroundNotification();
        startVpnTun();
        return START_STICKY;
    }

    @Override
    public void onRevoke() {
        Log.w(TAG, "VPN permission revoked by system/user.");
        stopVpn();
        super.onRevoke();
    }

    @Override
    public void onDestroy() {
        stopVpn();
        super.onDestroy();
    }

    private void startForegroundNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "AEPTTAS Web Protection",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Local DNS filtering for child web safety");
            nm.createNotificationChannel(channel);
        }

        Intent launchIntent = new Intent(this, MainActivity.class);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        Notification notif = builder
            .setContentTitle("AEPTTAS Web Protection Active")
            .setContentText("Safe DNS filtering is protecting web browsing")
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .build();

        startForeground(NOTIFICATION_ID, notif);
    }

    private synchronized void startVpnTun() {
        if (RUNNING.get() && tunInterface != null) {
            return;
        }

        try {
            Builder builder = new Builder();
            builder.setSession("AEPTTAS Web Shield");
            builder.setMtu(1500);
            builder.addAddress(VIRTUAL_ADDR, 32);
            builder.addDnsServer(VIRTUAL_DNS);
            // Route only virtual DNS IP so normal non-DNS traffic stays direct
            builder.addRoute(VIRTUAL_DNS, 32);

            try {
                builder.addDisallowedApplication(getPackageName());
            } catch (Exception ignored) {
            }

            tunInterface = builder.establish();
            if (tunInterface == null) {
                Log.e(TAG, "Failed to establish VPN TUN interface (consent missing).");
                RUNNING.set(false);
                return;
            }

            dnsExecutor = Executors.newCachedThreadPool();
            RUNNING.set(true);

            packetLoopThread = new Thread(this::runDnsLoop, "ShieldVpnDnsLoop");
            packetLoopThread.start();
            Log.i(TAG, "ShieldVpnService started local DNS filter on " + VIRTUAL_DNS);
        } catch (Exception e) {
            Log.e(TAG, "Failed starting TUN interface: " + e.getMessage());
            stopVpn();
        }
    }

    private synchronized void stopVpn() {
        RUNNING.set(false);
        if (packetLoopThread != null) {
            packetLoopThread.interrupt();
            packetLoopThread = null;
        }
        if (dnsExecutor != null) {
            dnsExecutor.shutdownNow();
            dnsExecutor = null;
        }
        if (tunInterface != null) {
            try {
                tunInterface.close();
            } catch (IOException ignored) {
            }
            tunInterface = null;
        }
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
        Log.i(TAG, "ShieldVpnService stopped.");
    }

    private void runDnsLoop() {
        ParcelFileDescriptor pfd = tunInterface;
        if (pfd == null) return;

        FileInputStream in = new FileInputStream(pfd.getFileDescriptor());
        FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor());
        byte[] buffer = new byte[4096];

        while (RUNNING.get() && !Thread.currentThread().isInterrupted()) {
            try {
                int len = in.read(buffer);
                if (len <= 0) {
                    Thread.sleep(10);
                    continue;
                }
                if (len < 28) continue;

                int version = (buffer[0] >> 4) & 0x0F;
                if (version != 4) continue;

                int ihl = (buffer[0] & 0x0F) * 4;
                int protocol = buffer[9] & 0xFF;
                if (protocol != 17 || len < ihl + 8 + 12) continue;

                int srcPort = ((buffer[ihl] & 0xFF) << 8) | (buffer[ihl + 1] & 0xFF);
                int dstPort = ((buffer[ihl + 2] & 0xFF) << 8) | (buffer[ihl + 3] & 0xFF);
                if (dstPort != 53) continue;

                byte[] srcIp = new byte[4];
                byte[] dstIp = new byte[4];
                System.arraycopy(buffer, 12, srcIp, 0, 4);
                System.arraycopy(buffer, 16, dstIp, 0, 4);

                int dnsOffset = ihl + 8;
                int dnsLen = len - dnsOffset;
                byte[] dnsPayload = new byte[dnsLen];
                System.arraycopy(buffer, dnsOffset, dnsPayload, 0, dnsLen);

                DnsQuestion question = parseDnsQuestion(dnsPayload);
                if (question == null || question.domain.isEmpty()) {
                    continue;
                }

                if (isDomainBlocked(question.domain)) {
                    Log.w(TAG, "Blocked DNS query: " + question.domain);
                    byte[] blockedResp = buildBlockedDnsResponse(dnsPayload, question);
                    if (blockedResp != null) {
                        writeUdpResponse(out, dstIp, 53, srcIp, srcPort, blockedResp);
                    }
                } else {
                    ExecutorService exec = dnsExecutor;
                    if (exec != null && !exec.isShutdown()) {
                        exec.execute(() -> forwardDnsQuery(out, dstIp, srcIp, srcPort, dnsPayload));
                    }
                }
            } catch (InterruptedException ie) {
                break;
            } catch (Exception e) {
                if (RUNNING.get()) {
                    Log.w(TAG, "DNS loop packet error: " + e.getMessage());
                }
            }
        }
    }

    private void forwardDnsQuery(
        FileOutputStream out,
        byte[] virtualDnsIp,
        byte[] clientIp,
        int clientPort,
        byte[] dnsPayload
    ) {
        String upstreamDns = resolveUpstreamDns();
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket();
            protect(socket);
            socket.setSoTimeout(3000);

            InetAddress serverAddr = InetAddress.getByName(upstreamDns);
            DatagramPacket req = new DatagramPacket(dnsPayload, dnsPayload.length, serverAddr, 53);
            socket.send(req);

            byte[] respBuf = new byte[2048];
            DatagramPacket resp = new DatagramPacket(respBuf, respBuf.length);
            socket.receive(resp);

            byte[] dnsResp = new byte[resp.getLength()];
            System.arraycopy(resp.getData(), 0, dnsResp, 0, resp.getLength());
            writeUdpResponse(out, virtualDnsIp, 53, clientIp, clientPort, dnsResp);
        } catch (Exception e) {
            Log.d(TAG, "Upstream DNS forward error (" + upstreamDns + "): " + e.getMessage());
        } finally {
            if (socket != null) {
                socket.close();
            }
        }
    }

    private String resolveUpstreamDns() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network net = cm.getActiveNetwork();
                if (net != null) {
                    LinkProperties lp = cm.getLinkProperties(net);
                    if (lp != null) {
                        List<InetAddress> servers = lp.getDnsServers();
                        for (InetAddress addr : servers) {
                            if (addr instanceof Inet4Address) {
                                String host = addr.getHostAddress();
                                if (host != null && !VIRTUAL_DNS.equals(host)) {
                                    return host;
                                }
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return "8.8.8.8";
    }

    private boolean isDomainBlocked(String rawDomain) {
        Set<String> blocked = cachedBlockedDomains;
        if (blocked == null || blocked.isEmpty()) {
            return false;
        }
        String candidate = rawDomain.toLowerCase(Locale.US).trim();
        while (!candidate.isEmpty()) {
            if (blocked.contains(candidate)) {
                return true;
            }
            int dot = candidate.indexOf('.');
            if (dot < 0 || dot + 1 >= candidate.length()) {
                break;
            }
            candidate = candidate.substring(dot + 1);
        }
        return false;
    }

    private static class DnsQuestion {
        final String domain;
        final int qType;
        final int questionEndOffset;

        DnsQuestion(String domain, int qType, int questionEndOffset) {
            this.domain = domain;
            this.qType = qType;
            this.questionEndOffset = questionEndOffset;
        }
    }

    private DnsQuestion parseDnsQuestion(byte[] dns) {
        if (dns.length < 13) return null;
        int pos = 12;
        StringBuilder sb = new StringBuilder();
        while (pos < dns.length) {
            int labelLen = dns[pos] & 0xFF;
            if (labelLen == 0) {
                pos++;
                break;
            }
            if ((labelLen & 0xC0) != 0 || pos + 1 + labelLen > dns.length) {
                return null;
            }
            if (sb.length() > 0) sb.append('.');
            for (int i = 0; i < labelLen; i++) {
                sb.append((char) (dns[pos + 1 + i] & 0xFF));
            }
            pos += 1 + labelLen;
        }
        if (pos + 4 > dns.length) return null;
        int qType = ((dns[pos] & 0xFF) << 8) | (dns[pos + 1] & 0xFF);
        int questionEnd = pos + 4;
        return new DnsQuestion(sb.toString().toLowerCase(Locale.US), qType, questionEnd);
    }

    private byte[] buildBlockedDnsResponse(byte[] query, DnsQuestion question) {
        int qEnd = question.questionEndOffset;
        if (qEnd > query.length) return null;

        boolean isIpv6 = question.qType == 28;
        int rdataLen = isIpv6 ? 16 : 4;
        int answerLen = 12 + rdataLen;
        byte[] resp = new byte[qEnd + answerLen];

        // Copy header + question section
        System.arraycopy(query, 0, resp, 0, qEnd);

        // DNS response flags: Standard response (0x8180), 1 question, 1 answer (0.0.0.0 or ::)
        resp[2] = (byte) 0x81;
        resp[3] = (byte) 0x80;
        resp[4] = 0x00;
        resp[5] = 0x01;
        resp[6] = 0x00;
        resp[7] = 0x01;
        resp[8] = 0x00;
        resp[9] = 0x00;
        resp[10] = 0x00;
        resp[11] = 0x00;

        int ans = qEnd;
        resp[ans++] = (byte) 0xC0;
        resp[ans++] = 0x0C; // Name pointer to offset 12
        resp[ans++] = (byte) ((question.qType >> 8) & 0xFF);
        resp[ans++] = (byte) (question.qType & 0xFF);
        resp[ans++] = 0x00;
        resp[ans++] = 0x01; // Class IN
        resp[ans++] = 0x00;
        resp[ans++] = 0x00;
        resp[ans++] = 0x00;
        resp[ans++] = 60; // TTL = 60s
        resp[ans++] = 0x00;
        resp[ans++] = (byte) rdataLen;
        // Remaining rdataLen bytes remain 0 (0.0.0.0 or ::)

        return resp;
    }

    private void writeUdpResponse(
        FileOutputStream out,
        byte[] srcIp,
        int srcPort,
        byte[] dstIp,
        int dstPort,
        byte[] udpPayload
    ) {
        int udpLen = 8 + udpPayload.length;
        int totalLen = 20 + udpLen;
        byte[] packet = new byte[totalLen];

        // IPv4 Header
        packet[0] = 0x45; // Version 4, IHL 5
        packet[1] = 0x00;
        packet[2] = (byte) ((totalLen >> 8) & 0xFF);
        packet[3] = (byte) (totalLen & 0xFF);
        packet[4] = 0x00;
        packet[5] = 0x01;
        packet[6] = 0x40;
        packet[7] = 0x00;
        packet[8] = 64; // TTL
        packet[9] = 17; // UDP
        // Checksum [10..11] filled below
        System.arraycopy(srcIp, 0, packet, 12, 4);
        System.arraycopy(dstIp, 0, packet, 16, 4);

        int ipSum = computeIpChecksum(packet, 20);
        packet[10] = (byte) ((ipSum >> 8) & 0xFF);
        packet[11] = (byte) (ipSum & 0xFF);

        // UDP Header
        packet[20] = (byte) ((srcPort >> 8) & 0xFF);
        packet[21] = (byte) (srcPort & 0xFF);
        packet[22] = (byte) ((dstPort >> 8) & 0xFF);
        packet[23] = (byte) (dstPort & 0xFF);
        packet[24] = (byte) ((udpLen >> 8) & 0xFF);
        packet[25] = (byte) (udpLen & 0xFF);
        packet[26] = 0x00;
        packet[27] = 0x00;

        System.arraycopy(udpPayload, 0, packet, 28, udpPayload.length);

        synchronized (tunWriteLock) {
            try {
                if (RUNNING.get()) {
                    out.write(ByteBuffer.wrap(packet).array());
                    out.flush();
                }
            } catch (IOException e) {
                Log.d(TAG, "TUN write error: " + e.getMessage());
            }
        }
    }

    private int computeIpChecksum(byte[] buf, int length) {
        int sum = 0;
        for (int i = 0; i < length; i += 2) {
            int word = ((buf[i] & 0xFF) << 8) | (buf[i + 1] & 0xFF);
            sum += word;
        }
        while ((sum >> 16) != 0) {
            sum = (sum & 0xFFFF) + (sum >> 16);
        }
        return (~sum) & 0xFFFF;
    }
}
