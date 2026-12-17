package com.flowmax.realstrike.net;

import java.io.Closeable;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Room discovery over plain UDP, no mDNS and no server.
 *
 * A searching phone broadcasts a probe  "RSQ|1|<roomId or *>"  on its subnet(s). The host phone
 * answers the sender directly with      "RSA|1|roomId|name|tcpPort|players|max|mode|state".
 * The searcher takes the host IP from the packet's source address.
 *
 * Works on a router's Wi-Fi, on a phone hotspot, and on the Wi-Fi Direct group network. If the
 * router isolates clients (guest Wi-Fi, "AP isolation") broadcasts are dropped; then the QR code
 * (which carries IP and port) is the way in.
 */
public final class Beacon {

    private Beacon() {}

    public static final class RoomInfo {
        public String roomId = "";
        public String name = "";
        public String ip = "";
        public int port;
        public int players;
        public int max;
        public String mode = "lan";
        public String state = "lobby";
    }

    public interface RoomCallback {
        void onRoom(RoomInfo room);
    }

    private static String clean(String s) {
        return s == null ? "" : s.replace('|', '/').replace('\n', ' ').replace('\r', ' ');
    }

    /** Answers probes while a room is open. Cheap: one blocked thread, wakes only on a probe. */
    public static final class Responder implements Closeable {
        private final int udpPort;
        private volatile String reply = "";
        private volatile String roomId = "";
        private volatile DatagramSocket socket;
        private volatile boolean running;

        public Responder(int udpPort) {
            this.udpPort = udpPort;
        }

        public void setInfo(String roomId, String name, int tcpPort, int players, int max, String mode, String state) {
            this.roomId = clean(roomId);
            this.reply = "RSA|1|" + this.roomId + "|" + clean(name) + "|" + tcpPort + "|" + players + "|" + max + "|"
                    + clean(mode) + "|" + clean(state);
        }

        public synchronized void start() throws IOException {
            if (running) return;
            DatagramSocket s = new DatagramSocket(null);
            s.setReuseAddress(true);
            s.setBroadcast(true);
            s.bind(new InetSocketAddress(udpPort));
            socket = s;
            running = true;
            Thread t = new Thread(() -> loop(s), "rs-beacon-rx");
            t.setDaemon(true);
            t.start();
        }

        private void loop(DatagramSocket s) {
            byte[] buf = new byte[512];
            while (running) {
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                try {
                    s.receive(p);
                } catch (IOException e) {
                    return;
                }
                String msg = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8);
                String[] f = msg.split("\\|", -1);
                if (f.length < 3 || !f[0].equals("RSQ") || !f[1].equals("1")) continue;
                String want = f[2];
                String r = reply;
                if (r.isEmpty()) continue;
                if (!want.equals("*") && !want.equals(roomId)) continue;
                byte[] out = r.getBytes(StandardCharsets.UTF_8);
                try {
                    s.send(new DatagramPacket(out, out.length, p.getAddress(), p.getPort()));
                } catch (IOException ignored) {
                }
            }
        }

        @Override
        public synchronized void close() {
            running = false;
            DatagramSocket s = socket;
            socket = null;
            if (s != null) s.close();
        }
    }

    /**
     * Probes for rooms for timeoutMs. roomFilter is a room id or "*". Probes are repeated every
     * ~400 ms because UDP is lossy. Returns the rooms found (also reported through cb as they arrive).
     */
    public static List<RoomInfo> scan(int udpPort, String roomFilter, int timeoutMs, List<InetAddress> targets,
                                      RoomCallback cb) throws IOException {
        Map<String, RoomInfo> found = new LinkedHashMap<>();
        DatagramSocket s = new DatagramSocket();
        try {
            s.setBroadcast(true);
            s.setSoTimeout(150);
            byte[] probe = ("RSQ|1|" + clean(roomFilter)).getBytes(StandardCharsets.UTF_8);
            long end = System.currentTimeMillis() + timeoutMs;
            long nextProbe = 0;
            byte[] buf = new byte[512];
            while (System.currentTimeMillis() < end && !Thread.currentThread().isInterrupted()) {
                long now = System.currentTimeMillis();
                if (now >= nextProbe) {
                    for (InetAddress a : targets) {
                        try {
                            s.send(new DatagramPacket(probe, probe.length, a, udpPort));
                        } catch (IOException ignored) {
                            // e.g. network unreachable for one interface; try the others
                        }
                    }
                    nextProbe = now + 400;
                }
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                try {
                    s.receive(p);
                } catch (SocketTimeoutException e) {
                    continue;
                }
                RoomInfo r = parse(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8),
                        p.getAddress().getHostAddress());
                if (r == null) continue;
                String key = r.roomId + "@" + r.ip;
                if (!found.containsKey(key)) {
                    found.put(key, r);
                    if (cb != null) cb.onRoom(r);
                }
            }
        } finally {
            s.close();
        }
        return new ArrayList<>(found.values());
    }

    static RoomInfo parse(String msg, String ip) {
        String[] f = msg.split("\\|", -1);
        if (f.length < 9 || !f[0].equals("RSA") || !f[1].equals("1")) return null;
        try {
            RoomInfo r = new RoomInfo();
            r.roomId = f[2];
            r.name = f[3];
            r.port = Integer.parseInt(f[4]);
            r.players = Integer.parseInt(f[5]);
            r.max = Integer.parseInt(f[6]);
            r.mode = f[7];
            r.state = f[8];
            r.ip = ip;
            return r;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** 255.255.255.255 plus the directed broadcast address of every active IPv4 interface. */
    public static List<InetAddress> broadcastTargets() {
        List<InetAddress> out = new ArrayList<>();
        try {
            out.add(InetAddress.getByName("255.255.255.255"));
            Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
            if (ifs == null) return out;
            for (NetworkInterface ni : Collections.list(ifs)) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    InetAddress b = ia.getBroadcast();
                    if (b instanceof Inet4Address && !out.contains(b)) out.add(b);
                }
            }
        } catch (IOException ignored) {
        }
        return out;
    }
}
