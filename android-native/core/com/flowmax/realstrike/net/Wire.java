package com.flowmax.realstrike.net;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Wire format shared by RsServer and RsClient.
 *
 * Plain TCP, UTF-8, one message per line ('\n' terminated). The transport knows nothing about
 * the game: a line is an opaque string (the JS layer sends JSON). Lines that start with '#'
 * are transport control lines and are never delivered upward.
 */
public final class Wire {
    public static final int TCP_PORT = 47800;
    public static final int DISCOVERY_PORT = 47801;

    public static final String PING = "#p";
    public static final String PONG = "#q";
    public static final String FULL = "#full";

    public static final int MAX_LINE = 64 * 1024;

    private Wire() {}

    /** Reads one line; null on EOF. Throws if a line exceeds max bytes. */
    static String readLine(InputStream in, int max) throws IOException {
        byte[] buf = new byte[256];
        int n = 0;
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') {
                int len = n;
                if (len > 0 && buf[len - 1] == '\r') len--;
                return new String(buf, 0, len, StandardCharsets.UTF_8);
            }
            if (n >= max) throw new IOException("line too long");
            if (n == buf.length) buf = Arrays.copyOf(buf, Math.min(max, n * 2));
            buf[n++] = (byte) b;
        }
        return null;
    }

    static void writeLine(OutputStream out, String line) throws IOException {
        byte[] b = line.getBytes(StandardCharsets.UTF_8);
        ByteArrayOutputStream bo = new ByteArrayOutputStream(b.length + 1);
        bo.write(b, 0, b.length);
        bo.write('\n');
        out.write(bo.toByteArray());
        out.flush();
    }

    static String clean(String line) {
        if (line.indexOf('\n') < 0 && line.indexOf('\r') < 0) return line;
        return line.replace('\n', ' ').replace('\r', ' ');
    }
}
