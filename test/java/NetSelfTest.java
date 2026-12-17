import com.flowmax.realstrike.net.Beacon;
import com.flowmax.realstrike.net.RsClient;
import com.flowmax.realstrike.net.RsServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BooleanSupplier;

/**
 * Real-socket tests of the transport (loopback, real TCP/UDP, no mocks).
 * Run: see scripts/test-native.sh
 */
public class NetSelfTest {

    static int passed = 0, failed = 0;

    static void check(String name, boolean ok) {
        if (ok) {
            passed++;
            System.out.println("  ok   " + name);
        } else {
            failed++;
            System.out.println("  FAIL " + name);
        }
    }

    static boolean waitFor(long ms, BooleanSupplier c) {
        long end = System.currentTimeMillis() + ms;
        while (System.currentTimeMillis() < end) {
            if (c.getAsBoolean()) return true;
            try { Thread.sleep(10); } catch (InterruptedException e) { return false; }
        }
        return c.getAsBoolean();
    }

    // --- recording helpers -------------------------------------------------------------------

    static class SrvRec implements RsServer.Listener {
        final List<String> events = new CopyOnWriteArrayList<>();
        final List<String> lines = new CopyOnWriteArrayList<>();
        public void onPeerConnected(int id, String a) { events.add("up:" + id); }
        public void onPeerDisconnected(int id, String r) { events.add("down:" + id + ":" + r); }
        public void onLine(int id, String l) { lines.add(id + ":" + l); }
        boolean has(String prefix) {
            for (String e : events) if (e.startsWith(prefix)) return true;
            return false;
        }
    }

    static class CliRec implements RsClient.Listener {
        final List<RsClient.State> states = new CopyOnWriteArrayList<>();
        final List<String> details = new CopyOnWriteArrayList<>();
        final List<String> lines = new CopyOnWriteArrayList<>();
        public void onState(RsClient.State s, String d) { states.add(s); details.add(d); }
        public void onLine(String l) { lines.add(l); }
        RsClient.State last() { return states.isEmpty() ? null : states.get(states.size() - 1); }
        int count(RsClient.State s) {
            int n = 0;
            for (RsClient.State x : states) if (x == s) n++;
            return n;
        }
    }

    static RsClient.Config fastCfg(int giveUpMs) {
        RsClient.Config c = new RsClient.Config();
        c.connectTimeoutMs = 800;
        c.pingMs = 100;
        c.timeoutMs = 600;
        c.giveUpMs = giveUpMs;
        c.initialAttempts = 2;
        return c;
    }

    static RsClient client(CliRec rec, int port, RsClient.Config cfg) {
        RsClient c = new RsClient(() -> new RsClient.Endpoint("127.0.0.1", port), rec, cfg);
        c.start();
        return c;
    }

    // --- tests -------------------------------------------------------------------------------

    static void testLinesBothWays() throws Exception {
        System.out.println("lines both ways (incl. Arabic UTF-8), broadcast");
        SrvRec srv = new SrvRec();
        RsServer s = new RsServer(srv, 4, 100, 600);
        int port = s.start(0);
        CliRec a = new CliRec(), b = new CliRec();
        RsClient ca = client(a, port, fastCfg(5000));
        RsClient cb = client(b, port, fastCfg(5000));
        check("both clients CONNECTED", waitFor(2000, () -> a.last() == RsClient.State.CONNECTED && b.last() == RsClient.State.CONNECTED));
        check("server saw 2 peers", waitFor(1000, () -> s.peerCount() == 2));

        String arabic = "{\"t\":\"hello\",\"name\":\"لاعب_١\"}";
        ca.send(arabic);
        check("server received Arabic line intact", waitFor(1000, () -> srv.lines.contains("1:" + arabic) || srv.lines.contains("2:" + arabic)));
        s.broadcast("{\"t\":\"snap\",\"n\":1}");
        check("broadcast reached both", waitFor(1000, () -> a.lines.size() == 1 && b.lines.size() == 1));
        s.send(1, "{\"t\":\"only1\"}");
        String only = "{\"t\":\"only1\"}";
        check("unicast reached exactly one client", waitFor(1000, () -> a.lines.contains(only) || b.lines.contains(only))
                && !(a.lines.contains(only) && b.lines.contains(only)));

        ca.close(); cb.close(); s.stop();
    }

    static void testFullRoom() throws Exception {
        System.out.println("room full");
        SrvRec srv = new SrvRec();
        RsServer s = new RsServer(srv, 2, 100, 600);
        int port = s.start(0);
        CliRec a = new CliRec(), b = new CliRec(), c = new CliRec();
        RsClient ca = client(a, port, fastCfg(5000));
        RsClient cb = client(b, port, fastCfg(5000));
        check("first two connected", waitFor(2000, () -> a.last() == RsClient.State.CONNECTED && b.last() == RsClient.State.CONNECTED));
        RsClient cc = client(c, port, fastCfg(5000));
        check("third gets FAILED(full)", waitFor(2000, () -> c.last() == RsClient.State.FAILED) && c.details.contains("full"));
        check("server still has 2 peers", s.peerCount() == 2);
        ca.close(); cb.close(); cc.close(); s.stop();
    }

    static void testServerDetectsSilentPeer() throws Exception {
        System.out.println("server detects a peer that goes silent");
        SrvRec srv = new SrvRec();
        RsServer s = new RsServer(srv, 4, 100, 500);
        int port = s.start(0);
        Socket raw = new Socket("127.0.0.1", port); // connects, never reads, never answers pings
        check("raw peer connected", waitFor(1000, () -> srv.has("up:")));
        check("dropped with reason timeout", waitFor(2500, () -> srv.has("down:") && srv.events.toString().contains("timeout")));
        raw.close();
        s.stop();
    }

    static void testServerSurvivesGarbage() throws Exception {
        System.out.println("oversized line / abrupt close do not break the server");
        SrvRec srv = new SrvRec();
        RsServer s = new RsServer(srv, 4, 100, 600);
        int port = s.start(0);
        Socket raw = new Socket("127.0.0.1", port);
        OutputStream os = raw.getOutputStream();
        byte[] big = new byte[100 * 1024];
        java.util.Arrays.fill(big, (byte) 'x');
        try { os.write(big); os.flush(); } catch (IOException ignored) {}
        check("oversized line peer dropped", waitFor(1500, () -> srv.has("down:")));
        raw.close();
        CliRec a = new CliRec();
        RsClient ca = client(a, port, fastCfg(5000));
        check("server still accepts new clients", waitFor(1500, () -> a.last() == RsClient.State.CONNECTED));
        ca.close(); s.stop();
    }

    static void testClientDetectsSilentServer() throws Exception {
        System.out.println("client detects a host that stops answering (no TCP error)");
        ServerSocket mute = new ServerSocket(0);
        Thread t = new Thread(() -> { try { mute.accept(); Thread.sleep(60000); } catch (Exception ignored) {} });
        t.setDaemon(true);
        t.start();
        CliRec a = new CliRec();
        RsClient ca = client(a, mute.getLocalPort(), fastCfg(60000));
        check("connected first", waitFor(1500, () -> a.last() == RsClient.State.CONNECTED));
        check("goes RECONNECTING after ping timeout", waitFor(2500, () -> a.count(RsClient.State.RECONNECTING) >= 1));
        ca.close(); mute.close();
    }

    static void testReconnectAfterHostRestart() throws Exception {
        System.out.println("reconnect when the host comes back, and networkChanged() skips the wait");
        SrvRec srv = new SrvRec();
        RsServer s = new RsServer(srv, 4, 100, 600);
        int port = s.start(0);
        CliRec a = new CliRec();
        RsClient ca = client(a, port, fastCfg(30000));
        check("connected", waitFor(1500, () -> a.last() == RsClient.State.CONNECTED));
        s.stop();
        check("client notices (RECONNECTING)", waitFor(2000, () -> a.last() == RsClient.State.RECONNECTING));

        SrvRec srv2 = new SrvRec();
        RsServer s2 = new RsServer(srv2, 4, 100, 600);
        // let backoff grow so the wake-up is measurable
        Thread.sleep(1200);
        s2.start(port);
        long t0 = System.currentTimeMillis();
        ca.networkChanged();
        check("CONNECTED again", waitFor(3000, () -> a.last() == RsClient.State.CONNECTED && a.count(RsClient.State.CONNECTED) == 2));
        long dt = System.currentTimeMillis() - t0;
        check("networkChanged() reconnect fast (<800ms), took " + dt + "ms", dt < 800);
        ca.send("{\"t\":\"after\"}");
        check("data flows after reconnect", waitFor(1000, () -> srv2.lines.size() == 1));
        ca.close(); s2.stop();
    }

    static void testGiveUp() throws Exception {
        System.out.println("gives up (LOST) when the host never returns; FAILED when never reachable");
        SrvRec srv = new SrvRec();
        RsServer s = new RsServer(srv, 4, 100, 600);
        int port = s.start(0);
        CliRec a = new CliRec();
        RsClient ca = client(a, port, fastCfg(1500));
        check("connected", waitFor(1500, () -> a.last() == RsClient.State.CONNECTED));
        s.stop();
        check("LOST after giveUp", waitFor(6000, () -> a.last() == RsClient.State.LOST));
        ca.close();

        ServerSocket tmp = new ServerSocket(0);
        int deadPort = tmp.getLocalPort();
        tmp.close();
        CliRec b = new CliRec();
        RsClient cb = client(b, deadPort, fastCfg(1500));
        check("FAILED when first connect impossible", waitFor(4000, () -> b.last() == RsClient.State.FAILED));
        cb.close();
    }

    static void testBeacon() throws Exception {
        System.out.println("UDP room discovery");
        int udp = 47911;
        Beacon.Responder r = new Beacon.Responder(udp);
        r.setInfo("7426", "Player|One", 47800, 2, 4, "lan", "lobby"); // '|' must be sanitised
        r.start();
        List<InetAddress> loop = Collections.singletonList(InetAddress.getByName("127.0.0.1"));

        List<Beacon.RoomInfo> a = Beacon.scan(udp, "7426", 900, loop, null);
        check("finds room 7426", a.size() == 1 && a.get(0).roomId.equals("7426") && a.get(0).port == 47800
                && a.get(0).players == 2 && a.get(0).max == 4 && a.get(0).ip.equals("127.0.0.1"));
        check("name sanitised", a.size() == 1 && a.get(0).name.equals("Player/One"));

        List<Beacon.RoomInfo> b = Beacon.scan(udp, "9999", 600, loop, null);
        check("wrong room id finds nothing", b.isEmpty());

        List<Beacon.RoomInfo> c = Beacon.scan(udp, "*", 600, loop, null);
        check("wildcard finds it", c.size() == 1);

        r.setInfo("7426", "Player", 47800, 3, 4, "lan", "playing");
        List<Beacon.RoomInfo> d = Beacon.scan(udp, "7426", 600, loop, null);
        check("info updates live", d.size() == 1 && d.get(0).players == 3 && d.get(0).state.equals("playing"));
        r.close();
        List<Beacon.RoomInfo> e = Beacon.scan(udp, "7426", 600, loop, null);
        check("closed responder not found", e.isEmpty());

        List<InetAddress> targets = Beacon.broadcastTargets();
        check("broadcastTargets includes 255.255.255.255", targets.toString().contains("255.255.255.255"));
    }

    static void testManyMessagesInOrder() throws Exception {
        System.out.println("500 messages arrive complete and in order");
        SrvRec srv = new SrvRec();
        RsServer s = new RsServer(srv, 4, 100, 600);
        int port = s.start(0);
        CliRec a = new CliRec();
        RsClient ca = client(a, port, fastCfg(5000));
        check("connected", waitFor(1500, () -> a.last() == RsClient.State.CONNECTED));
        for (int i = 0; i < 500; i++) ca.send("{\"i\":" + i + "}");
        check("all 500 received", waitFor(3000, () -> srv.lines.size() == 500));
        boolean ordered = true;
        for (int i = 0; i < srv.lines.size(); i++) if (!srv.lines.get(i).equals("1:{\"i\":" + i + "}")) { ordered = false; break; }
        check("in order", ordered);
        ca.close(); s.stop();
    }

    public static void main(String[] args) throws Exception {
        testLinesBothWays();
        testFullRoom();
        testServerDetectsSilentPeer();
        testServerSurvivesGarbage();
        testClientDetectsSilentServer();
        testReconnectAfterHostRestart();
        testGiveUp();
        testBeacon();
        testManyMessagesInOrder();
        System.out.println();
        System.out.println(passed + " passed, " + failed + " failed");
        System.exit(failed == 0 ? 0 : 1);
    }
}
