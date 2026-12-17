package com.flowmax.realstrike.net;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * TCP room client with automatic reconnect. Pure Java.
 *
 * Lifecycle: CONNECTING -> CONNECTED -> (link drops) RECONNECTING -> CONNECTED ... or LOST once
 * giveUpMs passes without a link. If the very first connection cannot be made, the state is FAILED
 * (the UI should tell the player the room was not found / is full).
 *
 * Every reconnect attempt asks the Resolver for the endpoint again, so the Android layer can
 * re-discover the host (new DHCP address, Wi-Fi Direct group re-formed) instead of retrying a stale IP.
 */
public final class RsClient {

    public enum State { CONNECTING, CONNECTED, RECONNECTING, LOST, FAILED, CLOSED }

    public static final class Endpoint {
        public final String host;
        public final int port;

        public Endpoint(String host, int port) {
            this.host = host;
            this.port = port;
        }
    }

    public interface Resolver {
        /** May block (discovery, joining a Wi-Fi Direct group). Return null if nothing is known yet. */
        Endpoint resolve() throws Exception;
    }

    public interface Listener {
        void onState(State state, String detail);

        void onLine(String line);
    }

    public static final class Config {
        public int connectTimeoutMs = 3000;
        public int pingMs = 2000;
        public int timeoutMs = 6000;
        public int giveUpMs = 60000;
        public int initialAttempts = 2;
    }

    private static final String POISON = "\u0000poison";
    private static final int[] BACKOFF_MS = {300, 700, 1500, 2500, 3000};

    private final Resolver resolver;
    private final Listener listener;
    private final Config cfg;

    private final Object wake = new Object();
    private boolean wakeFlag;
    private volatile boolean closed;
    private volatile Session session;
    private volatile State state = State.CLOSED;
    private Thread loopThread;

    public RsClient(Resolver resolver, Listener listener, Config cfg) {
        this.resolver = resolver;
        this.listener = listener;
        this.cfg = cfg == null ? new Config() : cfg;
    }

    public synchronized void start() {
        if (loopThread != null) throw new IllegalStateException("already started");
        loopThread = new Thread(this::loop, "rs-client");
        loopThread.setDaemon(true);
        loopThread.start();
    }

    public State state() {
        return state;
    }

    /** False when there is no live link right now; the caller decides whether to resend later. */
    public boolean send(String line) {
        Session s = session;
        return s != null && s.enqueue(Wire.clean(line));
    }

    /** Call when Android reports a (new) usable network: skips the current backoff wait. */
    public void networkChanged() {
        synchronized (wake) {
            wakeFlag = true;
            wake.notifyAll();
        }
    }

    public void close() {
        closed = true;
        Session s = session;
        if (s != null) s.kill();
        networkChanged();
        Thread t = loopThread;
        if (t != null) t.interrupt();
        setState(State.CLOSED, "closed");
    }

    // ---------------------------------------------------------------------------------------

    private void setState(State s, String detail) {
        if (state == s && s != State.FAILED) return;
        if (state == State.CLOSED && s != State.CLOSED && closed) return;
        state = s;
        try {
            listener.onState(s, detail == null ? "" : detail);
        } catch (RuntimeException ignored) {
        }
    }

    private void loop() {
        boolean everConnected = false;
        int attempt = 0;
        long downSince = System.currentTimeMillis();
        setState(State.CONNECTING, "");
        while (!closed) {
            Socket sock = null;
            String err = "no endpoint";
            try {
                Endpoint ep = resolver.resolve();
                if (ep != null) {
                    Socket s = new Socket();
                    try {
                        s.connect(new InetSocketAddress(ep.host, ep.port), cfg.connectTimeoutMs);
                        if (s.getLocalPort() == s.getPort() && s.getLocalAddress().equals(s.getInetAddress())) {
                            // TCP simultaneous self-connect (only possible on loopback): not a real host
                            try { s.close(); } catch (IOException ignored) {}
                            err = "self-connect";
                        } else {
                            sock = s;
                        }
                    } catch (IOException e) {
                        err = String.valueOf(e.getMessage());
                        try { s.close(); } catch (IOException ignored) {}
                    }
                }
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) {
                err = String.valueOf(e.getMessage());
            }
            if (closed) return;

            if (sock != null) {
                Session s = new Session(sock);
                session = s;
                everConnected = true;
                attempt = 0;
                setState(State.CONNECTED, "");
                s.run(); // blocks until the link ends
                session = null;
                if (closed) return;
                if (s.full) {
                    setState(State.FAILED, "full");
                    return;
                }
                downSince = System.currentTimeMillis();
                setState(State.RECONNECTING, s.endReason);
            } else {
                attempt++;
                if (!everConnected && attempt >= cfg.initialAttempts) {
                    setState(State.FAILED, err);
                    return;
                }
                if (everConnected && System.currentTimeMillis() - downSince > cfg.giveUpMs) {
                    setState(State.LOST, err);
                    return;
                }
                if (everConnected) setState(State.RECONNECTING, err);
            }
            sleepBackoff(attempt);
        }
    }

    private void sleepBackoff(int attempt) {
        int ms = BACKOFF_MS[Math.min(Math.max(attempt, 0), BACKOFF_MS.length - 1)];
        long end = System.currentTimeMillis() + ms;
        synchronized (wake) {
            while (!closed && !wakeFlag) {
                long left = end - System.currentTimeMillis();
                if (left <= 0) break;
                try {
                    wake.wait(left);
                } catch (InterruptedException e) {
                    return;
                }
            }
            wakeFlag = false;
        }
    }

    private final class Session {
        final Socket socket;
        final BlockingQueue<String> out = new LinkedBlockingQueue<>(512);
        final AtomicBoolean dead = new AtomicBoolean(false);
        volatile long lastRx = System.currentTimeMillis();
        volatile boolean full;
        volatile String endReason = "closed";

        Session(Socket socket) {
            this.socket = socket;
        }

        boolean enqueue(String line) {
            if (dead.get()) return false;
            if (!out.offer(line)) {
                end("overflow");
                return false;
            }
            return true;
        }

        void kill() {
            end("closed");
        }

        void end(String reason) {
            if (!dead.compareAndSet(false, true)) return;
            endReason = reason;
            try { socket.close(); } catch (IOException ignored) {}
            out.clear();
            out.offer(POISON);
        }

        void run() {
            ScheduledExecutorService hb = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "rs-client-hb");
                t.setDaemon(true);
                return t;
            });
            Thread writer = new Thread(this::writeLoop, "rs-client-tx");
            writer.setDaemon(true);
            try {
                socket.setTcpNoDelay(true);
                socket.setKeepAlive(true);
                writer.start();
                hb.scheduleWithFixedDelay(() -> {
                    if (System.currentTimeMillis() - lastRx > cfg.timeoutMs) {
                        end("timeout");
                    } else {
                        enqueue(Wire.PING);
                    }
                }, cfg.pingMs, cfg.pingMs, TimeUnit.MILLISECONDS);

                InputStream in = new BufferedInputStream(socket.getInputStream(), 4096);
                String line;
                while ((line = Wire.readLine(in, Wire.MAX_LINE)) != null) {
                    lastRx = System.currentTimeMillis();
                    if (line.isEmpty()) continue;
                    if (line.charAt(0) == '#') {
                        if (line.equals(Wire.PING)) enqueue(Wire.PONG);
                        else if (line.equals(Wire.FULL)) full = true;
                        continue;
                    }
                    try {
                        listener.onLine(line);
                    } catch (RuntimeException ignored) {
                    }
                }
                end("eof");
            } catch (IOException e) {
                end("io");
            } finally {
                hb.shutdownNow();
                end(endReason);
                writer.interrupt();
            }
        }

        void writeLoop() {
            try {
                OutputStream os = new BufferedOutputStream(socket.getOutputStream(), 4096);
                while (true) {
                    String line = out.take();
                    if (line == POISON) return;
                    Wire.writeLine(os, line);
                }
            } catch (IOException e) {
                end("io");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
