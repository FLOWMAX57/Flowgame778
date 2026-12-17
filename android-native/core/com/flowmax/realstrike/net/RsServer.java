package com.flowmax.realstrike.net;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * TCP room host. Pure Java (no Android classes) so it can be tested on a normal JVM.
 *
 * Every connection gets an int peer id. Liveness is checked with a tiny ping/pong: a peer that
 * sends nothing (not even a pong) for timeoutMs is dropped, which is how a phone that walked out of
 * Wi-Fi range or went to sleep is detected, even when TCP never reports an error.
 */
public final class RsServer {

    public interface Listener {
        void onPeerConnected(int id, String remoteAddress);

        void onPeerDisconnected(int id, String reason);

        void onLine(int id, String line);
    }

    private final Listener listener;
    private final int maxPeers;
    private final int pingMs;
    private final int timeoutMs;

    private final ConcurrentHashMap<Integer, Peer> peers = new ConcurrentHashMap<>();
    private final AtomicInteger ids = new AtomicInteger(1);
    private volatile ServerSocket server;
    private volatile boolean running;
    private ScheduledExecutorService sched;

    public RsServer(Listener listener, int maxPeers, int pingMs, int timeoutMs) {
        this.listener = listener;
        this.maxPeers = maxPeers;
        this.pingMs = pingMs;
        this.timeoutMs = timeoutMs;
    }

    public RsServer(Listener listener, int maxPeers) {
        this(listener, maxPeers, 2000, 6000);
    }

    /** Binds to the port (falls back to any free port if busy). Returns the real port. */
    public synchronized int start(int port) throws IOException {
        if (running) throw new IllegalStateException("already running");
        ServerSocket ss = new ServerSocket();
        try {
            ss.setReuseAddress(true);
            ss.bind(new InetSocketAddress(port));
        } catch (IOException e) {
            try { ss.close(); } catch (IOException ignored) {}
            if (port == 0) throw e;
            ss = new ServerSocket();
            ss.setReuseAddress(true);
            ss.bind(new InetSocketAddress(0));
        }
        server = ss;
        running = true;
        sched = Executors.newSingleThreadScheduledExecutor(daemon("rs-heartbeat"));
        sched.scheduleWithFixedDelay(this::heartbeat, pingMs, pingMs, TimeUnit.MILLISECONDS);
        final ServerSocket accepting = ss;
        Thread t = new Thread(() -> acceptLoop(accepting), "rs-accept");
        t.setDaemon(true);
        t.start();
        return ss.getLocalPort();
    }

    public int port() {
        ServerSocket s = server;
        return s == null ? -1 : s.getLocalPort();
    }

    public int peerCount() {
        return peers.size();
    }

    public boolean send(int id, String line) {
        Peer p = peers.get(id);
        return p != null && p.enqueue(Wire.clean(line));
    }

    public void broadcast(String line) {
        String l = Wire.clean(line);
        for (Peer p : peers.values()) p.enqueue(l);
    }

    public void kick(int id) {
        Peer p = peers.get(id);
        if (p != null) drop(p, "kicked");
    }

    public synchronized void stop() {
        running = false;
        ServerSocket s = server;
        server = null;
        if (s != null) {
            try { s.close(); } catch (IOException ignored) {}
        }
        if (sched != null) sched.shutdownNow();
        for (Peer p : peers.values()) drop(p, "server-stop");
    }

    // ---------------------------------------------------------------------------------------

    private void acceptLoop(ServerSocket ss) {
        while (running) {
            Socket s;
            try {
                s = ss.accept();
            } catch (IOException e) {
                return; // closed
            }
            try {
                s.setTcpNoDelay(true);
                s.setKeepAlive(true);
                if (peers.size() >= maxPeers) {
                    try {
                        s.setSoTimeout(500);
                        Wire.writeLine(s.getOutputStream(), Wire.FULL);
                    } catch (IOException ignored) {
                    } finally {
                        try { s.close(); } catch (IOException ignored) {}
                    }
                    continue;
                }
                Peer p = new Peer(ids.getAndIncrement(), s);
                peers.put(p.id, p);
                String addr = String.valueOf(s.getRemoteSocketAddress());
                listener.onPeerConnected(p.id, addr);
                p.start();
            } catch (IOException e) {
                try { s.close(); } catch (IOException ignored) {}
            }
        }
    }

    private void heartbeat() {
        long now = System.currentTimeMillis();
        for (Peer p : peers.values()) {
            if (now - p.lastRx > timeoutMs) {
                drop(p, "timeout");
            } else {
                p.enqueue(Wire.PING);
            }
        }
    }

    private void drop(Peer p, String reason) {
        if (!p.closed.compareAndSet(false, true)) return;
        peers.remove(p.id, p);
        try { p.socket.close(); } catch (IOException ignored) {}
        p.out.clear();
        p.out.offer(Peer.POISON);
        try {
            listener.onPeerDisconnected(p.id, reason);
        } catch (RuntimeException ignored) {
            // listener errors must not break the transport
        }
    }

    private static ThreadFactory daemon(final String name) {
        return r -> {
            Thread t = new Thread(r, name);
            t.setDaemon(true);
            return t;
        };
    }

    private final class Peer {
        static final String POISON = "\u0000poison";
        final int id;
        final Socket socket;
        final BlockingQueue<String> out = new LinkedBlockingQueue<>(512);
        final AtomicBoolean closed = new AtomicBoolean(false);
        volatile long lastRx = System.currentTimeMillis();

        Peer(int id, Socket socket) {
            this.id = id;
            this.socket = socket;
        }

        boolean enqueue(String line) {
            if (closed.get()) return false;
            if (!out.offer(line)) {
                drop(this, "overflow");
                return false;
            }
            return true;
        }

        void start() {
            Thread r = new Thread(this::readLoop, "rs-rx-" + id);
            r.setDaemon(true);
            r.start();
            Thread w = new Thread(this::writeLoop, "rs-tx-" + id);
            w.setDaemon(true);
            w.start();
        }

        void readLoop() {
            String reason = "closed";
            try {
                InputStream in = new BufferedInputStream(socket.getInputStream(), 4096);
                String line;
                while ((line = Wire.readLine(in, Wire.MAX_LINE)) != null) {
                    lastRx = System.currentTimeMillis();
                    if (line.isEmpty()) continue;
                    if (line.charAt(0) == '#') {
                        if (line.equals(Wire.PING)) enqueue(Wire.PONG);
                        continue;
                    }
                    listener.onLine(id, line);
                }
            } catch (IOException e) {
                reason = "io";
            } catch (RuntimeException e) {
                reason = "listener-error";
            }
            drop(this, reason);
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
                drop(this, "io");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
