package com.flowmax.realstrike.net;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;

/**
 * Downloads one file so that a dropped connection never means starting over:
 *  - the partial file stays on disk and the next attempt continues from its size (HTTP Range);
 *  - short reads / timeouts / 5xx just trigger another attempt (with a pause) until the deadline;
 *  - the partial file survives the app being closed: the same url+sha256 resumes later;
 *  - the finished file is verified against its SHA-256 before it is handed back.
 * Pure Java (no Android classes) so it is unit-tested on the JVM.
 */
public final class ResumableDownload {
    public interface Progress { void onProgress(long done, long total, boolean waitingForNetwork); }
    public interface HostCheck { boolean ok(URL u); }
    /** Not worth retrying (blocked host, 404, checksum mismatch...). */
    public static final class Fatal extends Exception { public Fatal(String m) { super(m); } }

    private ResumableDownload() { }

    public static File run(String url, String sha256, File dir, HostCheck hosts, Progress progress, long maxMillis) throws Exception {
        final String want = sha256 == null ? "" : sha256.toLowerCase();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new Fatal("no-dir");
        File part = new File(dir, "update.apk.part");
        File meta = new File(dir, "update.apk.meta");
        File done = new File(dir, "update.apk");
        String key = url + "\n" + want;

        if (done.exists()) {
            if (!want.isEmpty() && want.equals(sha(done))) { if (progress != null) progress.onProgress(done.length(), done.length(), false); return done; }
            done.delete();
        }
        String old = meta.exists() ? new String(Files.readAllBytes(meta.toPath()), StandardCharsets.UTF_8) : "";
        if (!old.equals(key)) { part.delete(); Files.write(meta.toPath(), key.getBytes(StandardCharsets.UTF_8)); }

        long deadline = System.currentTimeMillis() + maxMillis;
        long total = -1;
        int attempt = 0;
        while (true) {
            long got = part.length();
            try {
                HttpURLConnection con = open(url, got, hosts);
                int code = con.getResponseCode();
                if (code == 416) { // we already have everything the server has (or the part is bad)
                    con.disconnect();
                    if (!want.isEmpty() && want.equals(sha(part))) break;
                    part.delete();
                    throw new IOException("range-416");
                }
                boolean append;
                if (code == 206) {
                    append = true;
                    String cr = con.getHeaderField("Content-Range"); // bytes a-b/total
                    int slash = cr == null ? -1 : cr.lastIndexOf('/');
                    total = slash > 0 && !cr.endsWith("*") ? Long.parseLong(cr.substring(slash + 1).trim()) : got + con.getContentLengthLong();
                } else if (code == 200) {
                    append = false; // server ignored Range: restart this file from 0
                    total = con.getContentLengthLong();
                } else if (code >= 500 || code == 429 || code == 408) {
                    con.disconnect();
                    throw new IOException("http-" + code);
                } else {
                    con.disconnect();
                    throw new Fatal("http-" + code);
                }
                long n = append ? got : 0;
                try (InputStream in = con.getInputStream(); FileOutputStream out = new FileOutputStream(part, append)) {
                    byte[] buf = new byte[32 * 1024];
                    int r;
                    long last = 0;
                    if (progress != null) progress.onProgress(n, total, false);
                    while ((r = in.read(buf)) > 0) {
                        out.write(buf, 0, r);
                        n += r;
                        long now = System.currentTimeMillis();
                        if (progress != null && now - last > 250) { last = now; progress.onProgress(n, total, false); }
                    }
                } finally { con.disconnect(); }
                if (total > 0 && part.length() != total) throw new IOException("short " + part.length() + "/" + total);
                break;
            } catch (Fatal f) {
                throw f;
            } catch (IOException e) {
                attempt++;
                if (System.currentTimeMillis() > deadline) throw new IOException("gave-up:" + e.getMessage());
                if (progress != null) progress.onProgress(part.length(), total, true);
                try { Thread.sleep(Math.min(5000, 400L * attempt)); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); throw new IOException("interrupted"); }
            }
        }
        if (progress != null) progress.onProgress(part.length(), part.length(), false);
        String got = sha(part);
        if (!want.isEmpty() && !want.equals(got)) { part.delete(); meta.delete(); throw new Fatal("sha-mismatch"); }
        if (!part.renameTo(done)) throw new Fatal("rename");
        meta.delete();
        return done;
    }

    private static HttpURLConnection open(String url, long from, HostCheck hosts) throws Exception {
        String cur = url;
        for (int hop = 0; hop < 6; hop++) {
            URL u = new URL(cur);
            if (hosts != null && !hosts.ok(u)) throw new Fatal("blocked-host");
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            if (from > 0) c.setRequestProperty("Range", "bytes=" + from + "-");
            c.setRequestProperty("Accept-Encoding", "identity"); // byte offsets must match the file
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && code != 304) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Fatal("redirect");
                cur = new URL(u, loc).toString();
                continue;
            }
            return c;
        }
        throw new Fatal("redirects");
    }

    public static String sha(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] b = new byte[64 * 1024];
            int r;
            while ((r = in.read(b)) > 0) md.update(b, 0, r);
        }
        StringBuilder h = new StringBuilder();
        for (byte x : md.digest()) h.append(String.format("%02x", x));
        return h.toString();
    }
}
