import com.flowmax.realstrike.net.ResumableDownload;
import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.concurrent.atomic.AtomicInteger;

/** Real HTTP over loopback: a server that supports Range, cuts connections, ignores Range, redirects. */
public class DownloadSelfTest {
    static int pass = 0, fail = 0;
    static void check(boolean ok, String name) { if (ok) pass++; else fail++; System.out.println((ok ? "PASS " : "FAIL ") + name); }

    static byte[] DATA = new byte[3 * 1024 * 1024 + 123];
    static String SHA;
    static volatile int cutsLeft = 0;        // how many requests get cut short
    static volatile int cutAt = 700_000;     // bytes sent before the cut
    static volatile boolean ignoreRange = false;
    static volatile boolean alwaysCut = false;
    static final List<String> ranges = Collections.synchronizedList(new ArrayList<>());

    static String hex(byte[] d) throws Exception {
        StringBuilder h = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(d)) h.append(String.format("%02x", b));
        return h.toString();
    }

    public static void main(String[] a) throws Exception {
        new Random(7).nextBytes(DATA);
        SHA = hex(DATA);
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/f.apk", ex -> {
            String r = ex.getRequestHeaders().getFirst("Range");
            ranges.add(r == null ? "-" : r);
            long from = 0;
            boolean partial = false;
            if (r != null && !ignoreRange) { from = Long.parseLong(r.replace("bytes=", "").replace("-", "")); partial = true; }
            if (from >= DATA.length) { ex.sendResponseHeaders(416, -1); ex.close(); return; }
            long len = DATA.length - from;
            if (partial) ex.getResponseHeaders().add("Content-Range", "bytes " + from + "-" + (DATA.length - 1) + "/" + DATA.length);
            ex.sendResponseHeaders(partial ? 206 : 200, len);
            boolean cut = alwaysCut || cutsLeft > 0;
            if (cut && !alwaysCut) cutsLeft--;
            try (OutputStream o = ex.getResponseBody()) {
                int n = cut ? (int) Math.min(len, cutAt) : (int) len;
                o.write(DATA, (int) from, n);
                o.flush();
                if (cut) { ex.close(); return; }
            } catch (Exception ignored) { }
        });
        s.createContext("/redir", ex -> { ex.getResponseHeaders().add("Location", "/f.apk"); ex.sendResponseHeaders(302, -1); ex.close(); });
        s.createContext("/missing", ex -> { ex.sendResponseHeaders(404, -1); ex.close(); });
        s.start();
        String base = "http://127.0.0.1:" + s.getAddress().getPort();
        ResumableDownload.HostCheck any = u -> true;

        // 1 plain
        File d1 = Files.createTempDirectory("dl1").toFile();
        File f = ResumableDownload.run(base + "/f.apk", SHA, d1, any, null, 20000);
        check(f.exists() && SHA.equals(ResumableDownload.sha(f)), "plain download verifies");

        // 2 cut twice -> resumes with Range from the cut offset, never from 0, final file identical
        ranges.clear(); cutsLeft = 2;
        File d2 = Files.createTempDirectory("dl2").toFile();
        AtomicInteger waits = new AtomicInteger();
        f = ResumableDownload.run(base + "/f.apk", SHA, d2, any, (dn, t, w) -> { if (w) waits.incrementAndGet(); }, 30000);
        check(SHA.equals(ResumableDownload.sha(f)), "two network cuts: result identical");
        check(ranges.size() == 3 && ranges.get(0).equals("-") && ranges.get(1).equals("bytes=700000-") && ranges.get(2).equals("bytes=1400000-"), "resumed from where it stopped: " + ranges);
        check(waits.get() == 2, "reported waiting-for-network twice");

        // 3 server ignores Range (always 200): still correct, file restarts instead of being corrupted
        ranges.clear(); cutsLeft = 1; ignoreRange = true;
        File d3 = Files.createTempDirectory("dl3").toFile();
        f = ResumableDownload.run(base + "/f.apk", SHA, d3, any, null, 30000);
        check(SHA.equals(ResumableDownload.sha(f)), "server without Range support: file still correct");
        ignoreRange = false;

        // 4 app closed mid-way: first run gives up (always cut), part stays, second run continues from it
        File d4 = Files.createTempDirectory("dl4").toFile();
        alwaysCut = true; ranges.clear();
        boolean threw = false;
        try { ResumableDownload.run(base + "/f.apk", SHA, d4, any, null, 1500); } catch (java.io.IOException e) { threw = true; }
        check(threw, "gives up after the deadline");
        long partSize = new File(d4, "update.apk.part").length();
        check(partSize > 0, "partial file kept on disk (" + partSize + " bytes)");
        alwaysCut = false; ranges.clear();
        f = ResumableDownload.run(base + "/f.apk", SHA, d4, any, null, 30000);
        check(ranges.get(0).startsWith("bytes=") && SHA.equals(ResumableDownload.sha(f)), "next launch resumes from the kept part: " + ranges.get(0));

        // 5 already downloaded: no request at all
        ranges.clear();
        f = ResumableDownload.run(base + "/f.apk", SHA, d4, any, null, 5000);
        check(ranges.isEmpty() && f.exists(), "finished file is reused");

        // 6 checksum mismatch is fatal and removes the part
        File d6 = Files.createTempDirectory("dl6").toFile();
        boolean mism = false;
        try { ResumableDownload.run(base + "/f.apk", "00".repeat(32), d6, any, null, 20000); } catch (ResumableDownload.Fatal e) { mism = e.getMessage().equals("sha-mismatch"); }
        check(mism && !new File(d6, "update.apk.part").exists() && !new File(d6, "update.apk").exists(), "wrong checksum rejected");

        // 7 redirect followed, 404 fatal, blocked host fatal
        File d7 = Files.createTempDirectory("dl7").toFile();
        f = ResumableDownload.run(base + "/redir", SHA, d7, any, null, 20000);
        check(SHA.equals(ResumableDownload.sha(f)), "redirect followed");
        boolean nf = false;
        try { ResumableDownload.run(base + "/missing", SHA, Files.createTempDirectory("dl8").toFile(), any, null, 20000); } catch (ResumableDownload.Fatal e) { nf = e.getMessage().equals("http-404"); }
        check(nf, "404 is fatal (no endless retry)");
        boolean bl = false;
        try { ResumableDownload.run(base + "/f.apk", SHA, Files.createTempDirectory("dl9").toFile(), u -> false, null, 20000); } catch (ResumableDownload.Fatal e) { bl = e.getMessage().equals("blocked-host"); }
        check(bl, "host not on allow-list is refused");

        s.stop(0);
        System.out.println(pass + " passed, " + fail + " failed");
        System.exit(fail == 0 ? 0 : 1);
    }
}
