package com.flowmax.realstrike;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.wifi.p2p.WifiP2pConfig;
import android.net.wifi.p2p.WifiP2pGroup;
import android.net.wifi.p2p.WifiP2pInfo;
import android.net.wifi.p2p.WifiP2pManager;
import android.net.wifi.p2p.nsd.WifiP2pDnsSdServiceInfo;
import android.net.wifi.p2p.nsd.WifiP2pDnsSdServiceRequest;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import androidx.core.content.ContextCompat;

import java.io.IOException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Wi-Fi Direct (Wi-Fi P2P) wrapper.
 *
 * Host:   createGroup() -> this phone becomes the Group Owner (a private Wi-Fi network between the phones,
 *         no router needed, owner IP is normally 192.168.49.1) and advertises the room with DNS-SD.
 * Joiner: join with the network name + passphrase from the QR code (Android 10+, no prompt), or find the
 *         room with discover() and connect to the host device (the host phone then shows Android's own
 *         "invitation" dialog). After the group is formed, the game uses the same TCP socket as on Wi-Fi.
 *
 * Needs the NEARBY_WIFI_DEVICES permission (Android 13+) or ACCESS_FINE_LOCATION (Android 12-) and, on older
 * devices, Location switched on. Check capabilities() in the plugin before offering this mode.
 */
@SuppressLint("MissingPermission")
final class P2pController {

    static final String SERVICE_TYPE = "_realstrike._tcp";

    interface Result<T> {
        void ok(T value);

        void fail(String error);
    }

    static final class GroupInfo {
        String ssid = "";
        String pass = "";
        String ownerIp = "192.168.49.1";
    }

    static final class P2pRoom {
        String roomId = "";
        String name = "";
        String deviceAddress = "";
        int port;
    }

    interface RoomListener {
        void onRoom(P2pRoom room);
    }

    private final Context ctx;
    private final WifiP2pManager mgr;
    private final Handler main = new Handler(Looper.getMainLooper());
    private WifiP2pManager.Channel channel;
    private BroadcastReceiver receiver;
    private WifiP2pDnsSdServiceInfo localService;

    private final Object lock = new Object();
    private volatile boolean groupFormed;
    private volatile boolean isOwner;
    private volatile String ownerIp;

    P2pController(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        this.mgr = (WifiP2pManager) this.ctx.getSystemService(Context.WIFI_P2P_SERVICE);
    }

    boolean available() {
        return mgr != null;
    }

    /** Owner IP of the group we are in as a *client*, or null. */
    String clientOwnerIp() {
        return (groupFormed && !isOwner) ? ownerIp : null;
    }

    synchronized boolean init() {
        if (mgr == null) return false;
        if (channel != null) return true;
        channel = mgr.initialize(ctx, Looper.getMainLooper(), null);
        if (channel == null) return false;
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                if (WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION.equals(i.getAction())) refreshConnectionInfo();
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION);
        ContextCompat.registerReceiver(ctx, receiver, f, ContextCompat.RECEIVER_NOT_EXPORTED);
        return true;
    }

    private void refreshConnectionInfo() {
        if (channel == null) return;
        mgr.requestConnectionInfo(channel, (WifiP2pInfo info) -> {
            synchronized (lock) {
                groupFormed = info != null && info.groupFormed;
                isOwner = info != null && info.isGroupOwner;
                ownerIp = (info != null && info.groupOwnerAddress != null) ? info.groupOwnerAddress.getHostAddress() : null;
                lock.notifyAll();
            }
        });
    }

    // ------------------------------------------------------------------------------------ host

    void createGroup(final String roomId, final String roomName, final int tcpPort, final Result<GroupInfo> cb) {
        if (!init()) { cb.fail("p2p-unavailable"); return; }
        // Remove a leftover group first so the new name/passphrase really apply.
        // The framework often answers BUSY while discovery / an old group is still winding down:
        // stop those and retry a few times before giving up.
        mgr.stopPeerDiscovery(channel, new Noop() {
            @Override
            void done() {
                mgr.cancelConnect(channel, new Noop() {
                    @Override
                    void done() {
                        mgr.removeGroup(channel, new Noop() {
                            @Override
                            void done() { main.postDelayed(() -> doCreate(roomId, roomName, tcpPort, cb, 0), 600); }
                        });
                    }
                });
            }
        });
    }

    private void doCreate(final String roomId, final String roomName, final int tcpPort, final Result<GroupInfo> cb, final int attempt) {
        final String ssid = "DIRECT-RS-" + roomId;
        final String pass = randomPass(10);
        WifiP2pManager.ActionListener l = new WifiP2pManager.ActionListener() {
            @Override
            public void onSuccess() { waitForGroup(ssid, pass, roomId, roomName, tcpPort, cb, 0); }

            @Override
            public void onFailure(int reason) {
                if (reason == WifiP2pManager.BUSY && attempt < 4) {
                    mgr.removeGroup(channel, new Noop() {
                        @Override
                        void done() { main.postDelayed(() -> doCreate(roomId, roomName, tcpPort, cb, attempt + 1), 1000); }
                    });
                    return;
                }
                cb.fail("createGroup:" + reasonName(reason));
            }
        };
        if (Build.VERSION.SDK_INT >= 29) {
            WifiP2pConfig cfg = new WifiP2pConfig.Builder()
                    .setNetworkName(ssid)
                    .setPassphrase(pass)
                    .enablePersistentMode(false)
                    .setGroupOperatingBand(WifiP2pConfig.GROUP_OWNER_BAND_2GHZ)
                    .build();
            mgr.createGroup(channel, cfg, l);
        } else {
            mgr.createGroup(channel, l);
        }
    }

    private void waitForGroup(final String ssid, final String pass, final String roomId, final String roomName,
                              final int tcpPort, final Result<GroupInfo> cb, final int attempt) {
        mgr.requestGroupInfo(channel, (WifiP2pGroup g) -> {
            if (g != null && g.isGroupOwner() && g.getNetworkName() != null) {
                final GroupInfo gi = new GroupInfo();
                gi.ssid = g.getNetworkName();
                gi.pass = (g.getPassphrase() != null && !g.getPassphrase().isEmpty()) ? g.getPassphrase() : pass;
                mgr.requestConnectionInfo(channel, (WifiP2pInfo info) -> {
                    if (info != null && info.groupOwnerAddress != null) gi.ownerIp = info.groupOwnerAddress.getHostAddress();
                    advertise(roomId, roomName, tcpPort);
                    cb.ok(gi);
                });
            } else if (attempt < 25) {
                main.postDelayed(() -> waitForGroup(ssid, pass, roomId, roomName, tcpPort, cb, attempt + 1), 200);
            } else {
                cb.fail("group-timeout");
            }
        });
    }

    /** DNS-SD over Wi-Fi Direct: lets nearby phones list this room by name without any IP. */
    private void advertise(String roomId, String roomName, int tcpPort) {
        Map<String, String> txt = new HashMap<>();
        txt.put("room", roomId);
        txt.put("port", String.valueOf(tcpPort));
        txt.put("name", roomName == null ? "" : roomName);
        localService = WifiP2pDnsSdServiceInfo.newInstance("RS-" + roomId, SERVICE_TYPE, txt);
        mgr.clearLocalServices(channel, new Noop() {
            @Override
            void done() { mgr.addLocalService(channel, localService, new Noop()); }
        });
    }

    // -------------------------------------------------------------------------------- discovery

    /** Lists nearby REAL STRIKE rooms (Wi-Fi Direct hosts) for timeoutMs. */
    void discover(final int timeoutMs, final RoomListener live, final Result<List<P2pRoom>> cb) {
        if (!init()) { cb.fail("p2p-unavailable"); return; }
        final Map<String, P2pRoom> found = new LinkedHashMap<>();

        mgr.setDnsSdResponseListeners(channel,
                (instanceName, registrationType, srcDevice) -> { /* TXT record carries what we need */ },
                (fullDomainName, txt, srcDevice) -> {
                    String room = txt.get("room");
                    if (room == null || srcDevice == null) return;
                    P2pRoom r = new P2pRoom();
                    r.roomId = room;
                    r.name = txt.get("name") == null ? "" : txt.get("name");
                    r.deviceAddress = srcDevice.deviceAddress;
                    try { r.port = Integer.parseInt(txt.get("port")); } catch (Exception e) { r.port = 47800; }
                    synchronized (found) {
                        if (found.put(room + "@" + r.deviceAddress, r) == null && live != null) live.onRoom(r);
                    }
                });

        final WifiP2pDnsSdServiceRequest req = WifiP2pDnsSdServiceRequest.newInstance();
        mgr.clearServiceRequests(channel, new Noop() {
            @Override
            void done() {
                mgr.addServiceRequest(channel, req, new WifiP2pManager.ActionListener() {
                    @Override
                    public void onSuccess() {
                        // some devices only answer service queries while peer discovery runs
                        mgr.discoverPeers(channel, new Noop() {
                            @Override
                            void done() { mgr.discoverServices(channel, new Noop()); }
                        });
                    }

                    @Override
                    public void onFailure(int reason) { cb.fail("serviceRequest:" + reasonName(reason)); }
                });
            }
        });

        main.postDelayed(() -> {
            mgr.clearServiceRequests(channel, new Noop());
            mgr.stopPeerDiscovery(channel, new Noop());
            synchronized (found) { cb.ok(new ArrayList<>(found.values())); }
        }, timeoutMs);
    }

    // ----------------------------------------------------------------------------------- joining

    /**
     * Blocking (call from a worker thread, never the main thread). Joins the host's group and returns the
     * group owner IP. Uses ssid+pass when given (Android 10+, no prompt), otherwise connects to deviceAddress.
     */
    String join(String ssid, String pass, String deviceAddress, int timeoutMs) throws IOException, InterruptedException {
        if (!init()) throw new IOException("p2p-unavailable");
        String already = clientOwnerIp();
        if (already != null) return already;

        final WifiP2pConfig cfg;
        if (ssid != null && !ssid.isEmpty() && pass != null && !pass.isEmpty() && Build.VERSION.SDK_INT >= 29) {
            cfg = new WifiP2pConfig.Builder().setNetworkName(ssid).setPassphrase(pass).build();
        } else if (deviceAddress != null && !deviceAddress.isEmpty()) {
            cfg = new WifiP2pConfig();
            cfg.deviceAddress = deviceAddress;
            cfg.wps.setup = android.net.wifi.WpsInfo.PBC;
        } else {
            throw new IOException("no-p2p-target");
        }

        final String[] err = {null};
        final boolean[] answered = {false};
        mgr.connect(channel, cfg, new WifiP2pManager.ActionListener() {
            @Override
            public void onSuccess() { synchronized (lock) { answered[0] = true; lock.notifyAll(); } }

            @Override
            public void onFailure(int reason) { synchronized (lock) { err[0] = reasonName(reason); answered[0] = true; lock.notifyAll(); } }
        });

        long end = System.currentTimeMillis() + timeoutMs;
        synchronized (lock) {
            while (System.currentTimeMillis() < end) {
                if (err[0] != null) throw new IOException("connect:" + err[0]);
                if (groupFormed && !isOwner && ownerIp != null) return ownerIp;
                lock.wait(300);
                if (answered[0]) refreshConnectionInfo(); // some devices skip the broadcast
            }
        }
        throw new IOException("p2p-join-timeout");
    }

    // ------------------------------------------------------------------------------------ stop

    void leave() {
        if (channel == null) return;
        try {
            mgr.clearLocalServices(channel, new Noop());
            mgr.clearServiceRequests(channel, new Noop());
            mgr.cancelConnect(channel, new Noop());
            mgr.removeGroup(channel, new Noop());
        } catch (RuntimeException ignored) {
        }
        synchronized (lock) { groupFormed = false; isOwner = false; ownerIp = null; }
    }

    synchronized void release() {
        leave();
        if (receiver != null) {
            try { ctx.unregisterReceiver(receiver); } catch (RuntimeException ignored) {}
            receiver = null;
        }
        if (channel != null && Build.VERSION.SDK_INT >= 27) {
            try { channel.close(); } catch (RuntimeException ignored) {}
        }
        channel = null;
    }

    // ----------------------------------------------------------------------------------- helpers

    private static String randomPass(int n) {
        String abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        SecureRandom r = new SecureRandom();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n; i++) sb.append(abc.charAt(r.nextInt(abc.length())));
        return sb.toString();
    }

    static String reasonName(int r) {
        switch (r) {
            case WifiP2pManager.P2P_UNSUPPORTED: return "unsupported";
            case WifiP2pManager.BUSY: return "busy";
            case WifiP2pManager.ERROR: return "error";
            default: return "code" + r;
        }
    }

    /** ActionListener that ignores the outcome and just continues (used for best-effort cleanup steps). */
    private static class Noop implements WifiP2pManager.ActionListener {
        void done() {}

        @Override
        public void onSuccess() { done(); }

        @Override
        public void onFailure(int reason) { done(); }
    }
}
