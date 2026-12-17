import com.flowmax.realstrike.net.RsClient;
import com.flowmax.realstrike.net.RsServer;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

/**
 * Test harness only: exposes the real Java transport (RsServer / RsClient) on stdin/stdout so Node
 * tests can run the real room logic over real TCP sockets. Tab separated, one command per line.
 */
public class Bridge {
    static RsServer server;
    static RsClient client;

    static void out(String s) {
        System.out.println(s);
        System.out.flush();
    }

    public static void main(String[] args) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String l;
        while ((l = in.readLine()) != null) {
            String[] f = l.split("\t", 6);
            switch (f[0]) {
                case "HOST": {
                    server = new RsServer(new RsServer.Listener() {
                        public void onPeerConnected(int id, String a) { out("UP\t" + id); }
                        public void onPeerDisconnected(int id, String r) { out("DOWN\t" + id + "\t" + r); }
                        public void onLine(int id, String line) { out("LINE\t" + id + "\t" + line); }
                    }, Integer.parseInt(f[2]), Integer.parseInt(f[3]), Integer.parseInt(f[4]));
                    out("READY\t" + server.start(Integer.parseInt(f[1])));
                    break;
                }
                case "CONNECT": {
                    final String host = f[1];
                    final int port = Integer.parseInt(f[2]);
                    RsClient.Config c = new RsClient.Config();
                    c.pingMs = Integer.parseInt(f[3]);
                    c.timeoutMs = Integer.parseInt(f[4]);
                    c.giveUpMs = Integer.parseInt(f[5]);
                    client = new RsClient(() -> new RsClient.Endpoint(host, port), new RsClient.Listener() {
                        public void onState(RsClient.State s, String d) { out("STATE\t" + s.name().toLowerCase() + "\t" + d); }
                        public void onLine(String line) { out("CLINE\t" + line); }
                    }, c);
                    client.start();
                    break;
                }
                case "SEND": if (server != null) server.send(Integer.parseInt(f[1]), f[2]); break;
                case "BCAST": if (server != null) server.broadcast(f[1]); break;
                case "KICK": if (server != null) server.kick(Integer.parseInt(f[1])); break;
                case "CSEND": if (client != null) client.send(f[1]); break;
                case "NETCHG": if (client != null) client.networkChanged(); break;
                case "STOP":
                    if (server != null) server.stop();
                    if (client != null) client.close();
                    System.exit(0);
                    break;
                default: break;
            }
        }
        System.exit(0);
    }
}
