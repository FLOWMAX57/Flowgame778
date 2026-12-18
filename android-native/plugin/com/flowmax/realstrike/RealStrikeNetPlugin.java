package com.flowmax.realstrike;

import android.Manifest;
import android.content.Context;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import androidx.core.content.ContextCompat;
import java.io.FileInputStream;
import java.io.OutputStream;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.view.WindowManager;

import com.flowmax.realstrike.net.Beacon;
import com.flowmax.realstrike.net.RsClient;
import com.flowmax.realstrike.net.RsServer;
import com.flowmax.realstrike.net.Wire;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.List;

/**
 * Native side of REAL STRIKE's phone-to-phone connection (see docs/NETWORK.md).
 *
 * The WebView cannot open a listening socket or use Wi-Fi Direct, so this plugin does it natively and hands
 * the web layer plain text lines. It carries no game logic. Events to JS:
 *   host:    peerUp {id}, peerDown {id, reason}, line {id, line}
 *   client:  link {state, detail}, cline {line}
 *   both:    room {..}   (while scanning)
 */
@CapacitorPlugin(
        name = "RealStrikeNet",
        permissions = {
                @Permission(alias = "nearby", strings = {Manifest.permission.NEARBY_WIFI_DEVICES}),
                @Permission(alias = "location", strings = {Manifest.permission.ACCESS_FINE_LOCATION})
        })
public class RealStrikeNetPlugin extends Plugin {

    private RsServer server;
    private Beacon.Responder responder;
    private RsClient client;
    private P2pController p2p;
    private WifiManager.WifiLock wifiLock;
    private WifiManager.MulticastLock multicastLock;
    private ConnectivityManager.NetworkCallback netCallback;

    private String hostRoomId = "";
    private String hostName = "";
    private String hostMode = "lan";
    private int hostMax = 4;

    // ------------------------------------------------------------------------------ capabilities

    @PluginMethod
    public void capabilities(PluginCall call) {
        Context c = getContext();
        PackageManager pm = c.getPackageManager();
        WifiManager wm = (WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        JSObject o = new JSObject();
        o.put("nativeLevel", 1); // raise together with NATIVE_LEVEL in scripts/make-update.mjs
        o.put("sdk", Build.VERSION.SDK_INT);
        boolean direct = pm.hasSystemFeature(PackageManager.FEATURE_WIFI_DIRECT);
        o.put("wifiDirect", direct);
        o.put("wifiDirectQrJoin", direct && Build.VERSION.SDK_INT >= 29);
        o.put("wifiEnabled", wm != null && wm.isWifiEnabled());
        o.put("locationEnabled", locationEnabled());
        o.put("p2pPermission", hasP2pPermission());
        o.put("ip", NetUtil.bestLocalIpv4());
        o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
        call.resolve(o);
    }

    private boolean locationEnabled() {
        try {
            LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return false;
            return Build.VERSION.SDK_INT >= 28 ? lm.isLocationEnabled()
                    : lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        } catch (RuntimeException e) {
            return false;
        }
    }

    private boolean hasP2pPermission() {
        String perm = Build.VERSION.SDK_INT >= 33 ? Manifest.permission.NEARBY_WIFI_DEVICES : Manifest.permission.ACCESS_FINE_LOCATION;
        return getContext().checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void requestP2pPermission(PluginCall call) {
        if (hasP2pPermission()) {
            JSObject o = new JSObject();
            o.put("granted", true);
            call.resolve(o);
            return;
        }
        requestPermissionForAlias(Build.VERSION.SDK_INT >= 33 ? "nearby" : "location", call, "p2pPermissionResult");
    }

    @PermissionCallback
    private void p2pPermissionResult(PluginCall call) {
        JSObject o = new JSObject();
        o.put("granted", hasP2pPermission());
        call.resolve(o);
    }

    // ------------------------------------------------------------------------------------ host

    @PluginMethod
    public void startHost(final PluginCall call) {
        stopHostInternal();
        hostRoomId = call.getString("roomId", "0000");
        hostName = call.getString("name", "Host");
        hostMode = call.getString("mode", "lan");
        hostMax = call.getInt("maxPlayers", 4);
        final boolean p2pMode = "p2p".equals(hostMode);

        if (p2pMode && !hasP2pPermission()) {
            call.reject("permission");
            return;
        }
        try {
            server = new RsServer(new RsServer.Listener() {
                @Override
                public void onPeerConnected(int id, String remoteAddress) {
                    JSObject o = new JSObject();
                    o.put("id", id);
                    o.put("addr", remoteAddress);
                    notifyListeners("peerUp", o);
                }

                @Override
                public void onPeerDisconnected(int id, String reason) {
                    JSObject o = new JSObject();
                    o.put("id", id);
                    o.put("reason", reason);
                    notifyListeners("peerDown", o);
                }

                @Override
                public void onLine(int id, String line) {
                    JSObject o = new JSObject();
                    o.put("id", id);
                    o.put("line", line);
                    notifyListeners("line", o);
                }
            }, hostMax);
            final int port = server.start(Wire.TCP_PORT);

            acquireLocks();
            responder = new Beacon.Responder(Wire.DISCOVERY_PORT);
            responder.setInfo(hostRoomId, hostName, port, 1, hostMax, hostMode, "lobby");
            responder.start();

            if (!p2pMode) {
                JSObject o = new JSObject();
                o.put("ip", NetUtil.bestLocalIpv4());
                o.put("port", port);
                o.put("roomId", hostRoomId);
                o.put("mode", "lan");
                call.resolve(o);
                return;
            }

            p2p = new P2pController(getContext());
            p2p.createGroup(hostRoomId, hostName, port, new P2pController.Result<P2pController.GroupInfo>() {
                @Override
                public void ok(P2pController.GroupInfo g) {
                    JSObject o = new JSObject();
                    o.put("ip", g.ownerIp);
                    o.put("port", port);
                    o.put("roomId", hostRoomId);
                    o.put("mode", "p2p");
                    o.put("ssid", g.ssid);
                    o.put("pass", g.pass);
                    call.resolve(o);
                }

                @Override
                public void fail(String error) {
                    stopHostInternal();
                    call.reject(error);
                }
            });
        } catch (Exception e) {
            stopHostInternal();
            call.reject("start-failed:" + e.getMessage());
        }
    }

    /** Keeps the discovery answer (players/state) current. */
    @PluginMethod
    public void setRoomInfo(PluginCall call) {
        if (responder != null && server != null) {
            responder.setInfo(hostRoomId, hostName, server.port(), call.getInt("players", 1), hostMax, hostMode,
                    call.getString("state", "lobby"));
        }
        call.resolve();
    }

    @PluginMethod
    public void hostSend(PluginCall call) {
        if (server != null) server.send(call.getInt("id", -1), call.getString("line", ""));
        call.resolve();
    }

    @PluginMethod
    public void hostBroadcast(PluginCall call) {
        if (server != null) server.broadcast(call.getString("line", ""));
        call.resolve();
    }

    @PluginMethod
    public void hostKick(PluginCall call) {
        if (server != null) server.kick(call.getInt("id", -1));
        call.resolve();
    }

    @PluginMethod
    public void stopHost(PluginCall call) {
        stopHostInternal();
        call.resolve();
    }

    private void stopHostInternal() {
        if (server != null) { server.stop(); server = null; }
        if (responder != null) { responder.close(); responder = null; }
        if (p2p != null && client == null) { p2p.release(); p2p = null; }
        if (client == null) releaseLocks();
    }

    // ----------------------------------------------------------------------------------- scan

    /** mode "lan": UDP broadcast probe. mode "p2p": Wi-Fi Direct service discovery. */
    @PluginMethod
    public void scan(final PluginCall call) {
        final String mode = call.getString("mode", "lan");
        final String roomId = call.getString("roomId", "*");
        final int timeoutMs = call.getInt("timeoutMs", 3000);

        if ("p2p".equals(mode)) {
            if (!hasP2pPermission()) { call.reject("permission"); return; }
            if (p2p == null) p2p = new P2pController(getContext());
            p2p.discover(timeoutMs, new P2pController.RoomListener() {
                @Override
                public void onRoom(P2pController.P2pRoom r) { notifyListeners("room", p2pRoomJson(r)); }
            }, new P2pController.Result<List<P2pController.P2pRoom>>() {
                @Override
                public void ok(List<P2pController.P2pRoom> rooms) {
                    JSArray arr = new JSArray();
                    for (P2pController.P2pRoom r : rooms) arr.put(p2pRoomJson(r));
                    JSObject o = new JSObject();
                    o.put("rooms", arr);
                    call.resolve(o);
                }

                @Override
                public void fail(String error) { call.reject(error); }
            });
            return;
        }

        new Thread(() -> {
            try {
                List<Beacon.RoomInfo> rooms = Beacon.scan(Wire.DISCOVERY_PORT, roomId, timeoutMs, Beacon.broadcastTargets(),
                        r -> notifyListeners("room", lanRoomJson(r)));
                JSArray arr = new JSArray();
                for (Beacon.RoomInfo r : rooms) arr.put(lanRoomJson(r));
                JSObject o = new JSObject();
                o.put("rooms", arr);
                call.resolve(o);
            } catch (Exception e) {
                call.reject("scan-failed:" + e.getMessage());
            }
        }, "rs-scan").start();
    }

    private static JSObject lanRoomJson(Beacon.RoomInfo r) {
        JSObject o = new JSObject();
        o.put("mode", "lan");
        o.put("roomId", r.roomId);
        o.put("name", r.name);
        o.put("ip", r.ip);
        o.put("port", r.port);
        o.put("players", r.players);
        o.put("max", r.max);
        o.put("state", r.state);
        return o;
    }

    private static JSObject p2pRoomJson(P2pController.P2pRoom r) {
        JSObject o = new JSObject();
        o.put("mode", "p2p");
        o.put("roomId", r.roomId);
        o.put("name", r.name);
        o.put("deviceAddress", r.deviceAddress);
        o.put("port", r.port);
        return o;
    }

    // --------------------------------------------------------------------------------- client

    /**
     * Starts the client; progress is reported through the "link" event (connecting / connected / reconnecting /
     * lost / failed). The call itself resolves immediately.
     *
     * lan: ip, port, roomId        p2p: ssid+pass (QR) or deviceAddress (found by scan), port, roomId
     */
    @PluginMethod
    public void connect(final PluginCall call) {
        disconnectInternal();
        final String mode = call.getString("mode", "lan");
        final String roomId = call.getString("roomId", "");
        final String ip = call.getString("ip", "");
        final int port = call.getInt("port", Wire.TCP_PORT);
        final String ssid = call.getString("ssid", "");
        final String pass = call.getString("pass", "");
        final String deviceAddress = call.getString("deviceAddress", "");
        final boolean p2pMode = "p2p".equals(mode);

        if (p2pMode && !hasP2pPermission()) { call.reject("permission"); return; }
        if (!p2pMode && ip.isEmpty()) { call.reject("no-ip"); return; }

        acquireLocks();
        if (p2pMode && p2p == null) p2p = new P2pController(getContext());

        RsClient.Resolver resolver = new RsClient.Resolver() {
            private String lastIp = ip;
            private int lastPort = port;
            private int calls = 0;

            @Override
            public RsClient.Endpoint resolve() throws Exception {
                calls++;
                if (p2pMode) {
                    String owner = p2p.join(ssid, pass, deviceAddress, 15000);
                    return new RsClient.Endpoint(owner, port);
                }
                // Reconnect attempts: the host may have a new address (DHCP) -> look for the room id again.
                if (calls > 1 && calls % 2 == 0 && !roomId.isEmpty()) {
                    try {
                        List<Beacon.RoomInfo> r = Beacon.scan(Wire.DISCOVERY_PORT, roomId, 900, Beacon.broadcastTargets(), null);
                        if (!r.isEmpty()) { lastIp = r.get(0).ip; lastPort = r.get(0).port; }
                    } catch (Exception ignored) {
                    }
                }
                return new RsClient.Endpoint(lastIp, lastPort);
            }
        };

        RsClient.Config cfg = new RsClient.Config();
        cfg.initialAttempts = 2;
        client = new RsClient(resolver, new RsClient.Listener() {
            @Override
            public void onState(RsClient.State state, String detail) {
                JSObject o = new JSObject();
                o.put("state", state.name().toLowerCase());
                o.put("detail", detail);
                notifyListeners("link", o);
            }

            @Override
            public void onLine(String line) {
                JSObject o = new JSObject();
                o.put("line", line);
                notifyListeners("cline", o);
            }
        }, cfg);
        watchNetwork();
        client.start();
        call.resolve();
    }

    @PluginMethod
    public void clientSend(PluginCall call) {
        boolean ok = client != null && client.send(call.getString("line", ""));
        JSObject o = new JSObject();
        o.put("sent", ok);
        call.resolve(o);
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        disconnectInternal();
        call.resolve();
    }

    private void disconnectInternal() {
        if (netCallback != null) {
            try {
                ((ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE)).unregisterNetworkCallback(netCallback);
            } catch (RuntimeException ignored) {
            }
            netCallback = null;
        }
        if (client != null) { client.close(); client = null; }
        if (server == null) {
            if (p2p != null) { p2p.release(); p2p = null; }
            releaseLocks();
        }
    }

    /** When Wi-Fi comes back, retry right away instead of waiting out the backoff. */
    private void watchNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            netCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    RsClient c = client;
                    if (c != null) c.networkChanged();
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    RsClient c = client;
                    if (c != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) c.networkChanged();
                }
            };
            cm.registerNetworkCallback(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), netCallback);
        } catch (RuntimeException e) {
            netCallback = null;
        }
    }


    // ------------------------------------------------------------------------- in-app APK update

    @PluginMethod
    public void appInfo(PluginCall call) {
        try {
            Context c = getContext();
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            JSObject o = new JSObject();
            o.put("versionCode", Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode);
            o.put("versionName", pi.versionName);
            o.put("canInstall", Build.VERSION.SDK_INT < 26 || c.getPackageManager().canRequestPackageInstalls());
            call.resolve(o);
        } catch (Exception e) {
            call.reject("appinfo:" + e.getMessage());
        }
    }

    private static void deleteDir(File d) {
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) f.delete();
    }

    private static boolean allowedHost(String host) {
        return host != null && (host.equals("github.com") || host.endsWith(".github.com") || host.endsWith(".githubusercontent.com"));
    }

    /** Deletes the downloaded update (called once the installed version is already as new as the downloaded one). */
    @PluginMethod
    public void clearUpdate(PluginCall call) {
        deleteDir(new File(getContext().getCacheDir(), "updates"));
        call.resolve();
    }

    /**
     * Downloads the APK into the app cache with "dlProgress" events {done,total,waiting}. A dropped connection
     * resumes from the bytes already on disk (also after the app is closed); verifies SHA-256 when given.
     */
    @PluginMethod
    public void downloadApk(final PluginCall call) {
        final String url = call.getString("url", "");
        final String want = call.getString("sha256", "");
        new Thread(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "updates");
                File f = com.flowmax.realstrike.net.ResumableDownload.run(url, want, dir,
                        u -> "https".equals(u.getProtocol()) && allowedHost(u.getHost()),
                        (done, total, waiting) -> {
                            JSObject p = new JSObject();
                            p.put("done", done);
                            p.put("total", total);
                            p.put("waiting", waiting);
                            notifyListeners("dlProgress", p);
                        },
                        20L * 60 * 1000);
                JSObject o = new JSObject();
                o.put("size", f.length());
                call.resolve(o);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        }, "rs-download").start();
    }

    private static final String INSTALL_ACTION = "com.flowmax.realstrike.INSTALL_RESULT";
    private BroadcastReceiver installReceiver;

    /** Opens a web page in the phone's browser (manual fallback for downloading the APK). */
    @PluginMethod
    public void openUrl(PluginCall call) {
        try {
            String url = call.getString("url", "");
            if (!url.startsWith("https://")) { call.reject("bad-url"); return; }
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("open:" + e.getMessage());
        }
    }

    @SuppressWarnings("deprecation")
    private void ensureInstallReceiver() {
        if (installReceiver != null) return;
        installReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                JSObject o = new JSObject();
                o.put("code", status);
                o.put("message", msg == null ? "" : msg);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        try { ctx.startActivity(confirm); } catch (Exception e) { o.put("code", PackageInstaller.STATUS_FAILURE); o.put("message", "confirm:" + e.getMessage()); notifyListeners("installState", o); return; }
                    }
                    o.put("state", "pending");
                } else if (status == PackageInstaller.STATUS_SUCCESS) {
                    o.put("state", "success");
                } else {
                    o.put("state", "failed");
                }
                notifyListeners("installState", o);
            }
        };
        ContextCompat.registerReceiver(getContext(), installReceiver, new IntentFilter(INSTALL_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    /**
     * Installs the downloaded APK through Android's PackageInstaller (the system's own session API), which does not
     * depend on the installer being able to open a file URI and reports the real failure reason ("installState").
     * Asks for "install unknown apps" first if needed.
     */
    @PluginMethod
    public void installApk(PluginCall call) {
        Context c = getContext();
        File f = new File(new File(c.getCacheDir(), "updates"), "update.apk");
        if (!f.exists()) { call.reject("no-file"); return; }
        JSObject o = new JSObject();
        if (Build.VERSION.SDK_INT >= 26 && !c.getPackageManager().canRequestPackageInstalls()) {
            Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName()));
            s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(s);
            o.put("needsPermission", true);
            call.resolve(o);
            return;
        }
        try {
            ensureInstallReceiver();
            PackageInstaller pi = c.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int id = pi.createSession(sp);
            try (PackageInstaller.Session ss = pi.openSession(id)) {
                try (InputStream in = new FileInputStream(f); OutputStream out = ss.openWrite("base.apk", 0, f.length())) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    ss.fsync(out);
                }
                Intent cb = new Intent(INSTALL_ACTION).setPackage(c.getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                PendingIntent pend = PendingIntent.getBroadcast(c, id, cb, flags);
                ss.commit(pend.getIntentSender());
            }
            o.put("started", true);
            call.resolve(o);
        } catch (Exception e) {
            call.reject("install:" + e.getMessage());
        }
    }

    // --------------------------------------------------------------------------- power / screen

    /** Keeps the screen (and so the camera) on during a match. Released when the match ends. */
    @PluginMethod
    public void keepAwake(final PluginCall call) {
        final boolean on = call.getBoolean("on", false);
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    /**
     * Low-latency Wi-Fi + multicast are only held while a room is open or joined, never in the menus.
     */
    @SuppressWarnings("deprecation")
    private void acquireLocks() {
        try {
            WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm == null) return;
            if (wifiLock == null) {
                int mode = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wm.createWifiLock(mode, "realstrike");
                wifiLock.setReferenceCounted(false);
            }
            if (!wifiLock.isHeld()) wifiLock.acquire();
            if (multicastLock == null) {
                multicastLock = wm.createMulticastLock("realstrike");
                multicastLock.setReferenceCounted(false);
            }
            if (!multicastLock.isHeld()) multicastLock.acquire();
        } catch (RuntimeException ignored) {
        }
    }

    private void releaseLocks() {
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
            if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        } catch (RuntimeException ignored) {
        }
    }

    @Override
    protected void handleOnDestroy() {
        disconnectInternal();
        stopHostInternal();
        if (installReceiver != null) { try { getContext().unregisterReceiver(installReceiver); } catch (RuntimeException ignored) { } installReceiver = null; }
        if (p2p != null) { p2p.release(); p2p = null; }
        releaseLocks();
    }
}
