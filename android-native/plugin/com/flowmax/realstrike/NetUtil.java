package com.flowmax.realstrike;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

final class NetUtil {
    private NetUtil() {}

    /** Best local IPv4 for others to reach this phone: Wi-Fi client, hotspot (ap0/swlan0) or Wi-Fi Direct group. */
    static String bestLocalIpv4() {
        String fallback = "";
        try {
            List<NetworkInterface> ifs = Collections.list(NetworkInterface.getNetworkInterfaces());
            String[] preferred = {"wlan0", "ap0", "swlan0", "wlan1"};
            for (String want : preferred) {
                for (NetworkInterface ni : ifs) {
                    if (!ni.getName().equals(want) || !ni.isUp()) continue;
                    String ip = firstIpv4(ni);
                    if (ip != null) return ip;
                }
            }
            for (NetworkInterface ni : ifs) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                String n = ni.getName();
                if (n.startsWith("rmnet") || n.startsWith("ccmni") || n.startsWith("v4-") || n.startsWith("dummy")) continue; // mobile data
                String ip = firstIpv4(ni);
                if (ip != null) {
                    if (n.startsWith("p2p") || n.startsWith("wlan") || n.startsWith("eth")) return ip;
                    if (fallback.isEmpty()) fallback = ip;
                }
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }

    private static String firstIpv4(NetworkInterface ni) {
        List<String> all = new ArrayList<>();
        for (InetAddress a : Collections.list(ni.getInetAddresses())) {
            if (a instanceof Inet4Address && !a.isLoopbackAddress()) all.add(a.getHostAddress());
        }
        return all.isEmpty() ? null : all.get(0);
    }
}
