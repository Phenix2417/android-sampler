package org.groovebox.app;

import android.Manifest;
import android.app.PendingIntent;
import android.app.Presentation;
import android.hardware.display.DeviceProductInfo;
import android.hardware.display.DisplayManager;
import android.view.Display;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.pm.PackageManager;
import android.os.ParcelUuid;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiInputPort;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import org.libsdl.app.SDL;
import org.libsdl.app.SDLActivity;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.HashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * Groovebox: SDL runs the app (libmain.so, the same C++ as the handheld version). This class adds
 * what only Java can do on Android: USB / Bluetooth MIDI devices, web downloads and installing
 * the app's own updates.
 */
public class GrooveboxActivity extends SDLActivity {
    private static final String INSTALL_STATUS = "org.groovebox.app.INSTALL_STATUS";

    // ---- native (libmain.so, android.cpp) ----
    static native void nativeMidiDevice(int id, String name, int ports);
    static native void nativeMidiData(int id, int port, byte[] data, int offset, int count);
    static native void nativeMidiRemoved(int id);
    static native void nativeSecondSurface(Surface surface);
    static native void nativeSecondTouch(int action, int id, float x, float y);

    // ---------------------------------------------------------------- SECOND SCREEN
    // Retroid Pocket Duo (and handhelds like it): Groovebox's second window, on the built-in
    // screen the app isn't on. Only a surface to draw on and touches; C++ draws it.
    private Presentation second;
    private DisplayManager displays;
    private boolean started;

    private final DisplayManager.DisplayListener displayListener = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) { showSecond(); }
        @Override public void onDisplayRemoved(int id) {
            if (second != null && second.getDisplay().getDisplayId() == id) hideSecond();
            showSecond();
        }
        @Override public void onDisplayChanged(int id) { }
    };

    /** A second screen that is part of the device: not a TV, a cast or a screen recorder. */
    private Display findSecond() {
        int mine = getWindowManager().getDefaultDisplay().getDisplayId();
        String device = (Build.MANUFACTURER + " " + Build.BRAND + " " + Build.MODEL + " " + Build.DEVICE).toLowerCase(java.util.Locale.ROOT);
        boolean retroid = device.contains("retroid") || device.contains("moorechip");
        for (Display d : displays.getDisplays()) {
            if (d.getDisplayId() == mine || (d.getFlags() & Display.FLAG_PRIVATE) != 0) continue;
            boolean builtIn = false;
            if (Build.VERSION.SDK_INT >= 31) {
                DeviceProductInfo info = d.getDeviceProductInfo();
                builtIn = info != null && info.getConnectionToSinkType() == DeviceProductInfo.CONNECTION_TO_SINK_BUILT_IN;
            }
            if (retroid || builtIn) return d;
        }
        return null;
    }

    private void showSecond() {
        if (!started || second != null || displays == null) return;
        Display d = findSecond();
        if (d == null) return;
        Presentation p = new Presentation(this, d, android.R.style.Theme_Black_NoTitleBar_Fullscreen) {
            @Override protected void onCreate(Bundle b) {
                super.onCreate(b);
                SurfaceView v = new SurfaceView(getContext());
                v.getHolder().addCallback(new SurfaceHolder.Callback() {
                    @Override public void surfaceCreated(SurfaceHolder h) { }
                    @Override public void surfaceChanged(SurfaceHolder h, int f, int w, int ht) { nativeSecondSurface(h.getSurface()); }
                    @Override public void surfaceDestroyed(SurfaceHolder h) { nativeSecondSurface(null); }
                });
                v.setOnTouchListener((view, e) -> { touchSecond(e); return true; });
                setContentView(v);
            }
            // The buttons always go to the app, whichever screen Android sends them to.
            @Override public boolean dispatchKeyEvent(KeyEvent e) { return GrooveboxActivity.this.dispatchKeyEvent(e); }
            @Override public boolean dispatchGenericMotionEvent(MotionEvent e) { return GrooveboxActivity.this.dispatchGenericMotionEvent(e); }
        };
        try {
            Window w = p.getWindow();
            // Not focusable: a touch there must not take the buttons away from the main screen.
            w.addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS);
            w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
            p.setCancelable(false);
            p.show();
            w.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
            second = p;
            p.setOnDismissListener(x -> { if (second == p) second = null; });
        } catch (Exception e) {  // the screen went away, or won't take a window: one screen
            second = null;
        }
    }

    private void hideSecond() {
        Presentation p = second;
        second = null;
        if (p != null) try { p.dismiss(); } catch (Exception ignored) { }
    }

    private static void touchSecond(MotionEvent e) {
        int a = e.getActionMasked(), i = e.getActionIndex();
        switch (a) {
            case MotionEvent.ACTION_DOWN:
            case MotionEvent.ACTION_POINTER_DOWN: nativeSecondTouch(0, e.getPointerId(i), e.getX(i), e.getY(i)); break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_POINTER_UP: nativeSecondTouch(1, e.getPointerId(i), e.getX(i), e.getY(i)); break;
            case MotionEvent.ACTION_MOVE:
                for (int k = 0; k < e.getPointerCount(); k++) nativeSecondTouch(2, e.getPointerId(k), e.getX(k), e.getY(k));
                break;
            case MotionEvent.ACTION_CANCEL:
                for (int k = 0; k < e.getPointerCount(); k++) nativeSecondTouch(1, e.getPointerId(k), e.getX(k), e.getY(k));
                break;
            default: break;
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
        showSecond();
    }

    @Override
    protected void onStop() {
        started = false;
        hideSecond();  // the other screen goes back to Android
        super.onStop();
    }

    // ---------------------------------------------------------------- HOT UPDATES
    // A newer build's app code (libmain.so) and files are unpacked from its APK into files/hot/N;
    // the next start loads that libmain.so instead of the APK's, so updates need no install.
    // Only while this Java side is the same (BuildConfig.GB_JNI, a hash of the Java sources,
    // manifest and resources) and every other native library is unchanged; otherwise a normal
    // APK install. A hot build that doesn't survive 15 s is dropped at the next start.
    private String hotLib;

    private File hotDir() { return new File(getFilesDir(), "hot"); }

    private String pickHot() {
        try {
            File dir = hotDir(), cur = new File(dir, "current.txt"), boot = new File(dir, "booting");
            if (!cur.exists()) return null;
            if (boot.exists()) {  // the last start with it didn't last: back to the APK's code
                cur.delete();
                boot.delete();
                return null;
            }
            String[] f = new String(readAll(new FileInputStream(cur)), "UTF-8").trim().split("\\s+");
            int build = Integer.parseInt(f[0]);
            if (f.length < 2 || !f[1].equals(BuildConfig.GB_JNI) || build <= BuildConfig.VERSION_CODE) return null;
            File lib = new File(new File(dir, String.valueOf(build)), "libmain.so");
            if (!lib.exists()) return null;
            new FileOutputStream(boot).close();
            return lib.getAbsolutePath();
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    public void loadLibraries() {
        hotLib = pickHot();
        for (String lib : getLibraries()) {
            if (lib.equals("main") && hotLib != null) {
                try {
                    System.load(hotLib);
                    continue;
                } catch (Throwable t) {
                    new File(hotDir(), "current.txt").delete();
                    hotLib = null;
                }
            }
            SDL.loadLibrary(lib, this);
        }
    }

    @Override
    protected String getMainSharedObject() {
        return hotLib != null ? hotLib : super.getMainSharedObject();
    }

    private static byte[] readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        copy(in, b);
        in.close();
        return b.toByteArray();
    }

    /**
     * From native: makes a downloaded APK of build N this app's code without installing it.
     * Returns N when it will run at the next start, 0 when it needs a normal install (its Java
     * or other libraries differ), -1 on errors.
     */
    public int hotInstall(String apkPath, String root, int build) {
        try (ZipFile apk = new ZipFile(apkPath); ZipFile mine = new ZipFile(getApplicationInfo().sourceDir)) {
            ZipEntry jni = apk.getEntry("assets/jni.txt");
            if (jni == null) return 0;
            if (!new String(readAll(apk.getInputStream(jni)), "UTF-8").trim().equals(BuildConfig.GB_JNI)) return 0;
            ZipEntry main = null;
            for (Enumeration<? extends ZipEntry> e = apk.entries(); e.hasMoreElements();) {
                ZipEntry z = e.nextElement();
                String n = z.getName();
                if (!n.startsWith("lib/")) continue;
                if (n.endsWith("/libmain.so")) {
                    if (n.startsWith("lib/arm64-v8a/")) main = z;
                    continue;
                }
                ZipEntry m = mine.getEntry(n);  // SDL, oboe, C++ runtime: must be the same
                if (m == null || m.getCrc() != z.getCrc()) return 0;
            }
            if (main == null) return 0;
            File dir = new File(hotDir(), String.valueOf(build));
            dir.mkdirs();
            File tmp = new File(dir, "libmain.so.part");
            try (InputStream in = apk.getInputStream(main); OutputStream out = new FileOutputStream(tmp)) { copy(in, out); }
            if (!tmp.renameTo(new File(dir, "libmain.so"))) return -1;
            // Its fonts, icons and sounds, where the app reads them (root/assets).
            File assets = new File(root, "assets");
            for (Enumeration<? extends ZipEntry> e = apk.entries(); e.hasMoreElements();) {
                ZipEntry z = e.nextElement();
                String n = z.getName();
                if (!n.startsWith("assets/") || z.isDirectory() || n.equals("assets/files.txt") || n.equals("assets/jni.txt")) continue;
                File out = new File(assets, n.substring(7));
                out.getParentFile().mkdirs();
                try (InputStream in = apk.getInputStream(z); OutputStream o = new FileOutputStream(out)) { copy(in, o); }
            }
            try (OutputStream o = new FileOutputStream(new File(assets, ".build"))) { o.write(String.valueOf(build).getBytes("UTF-8")); }
            try (OutputStream o = new FileOutputStream(new File(hotDir(), "current.txt"))) {
                o.write((build + " " + BuildConfig.GB_JNI).getBytes("UTF-8"));
            }
            File[] old = hotDir().listFiles();  // earlier hot builds
            if (old != null)
                for (File f : old)
                    if (f.isDirectory() && !f.getName().equals(String.valueOf(build)) && !(hotLib != null && hotLib.startsWith(f.getAbsolutePath()))) {
                        File[] in = f.listFiles();
                        if (in != null) for (File x : in) x.delete();
                        f.delete();
                    }
            new File(apkPath).delete();
            return build;
        } catch (Exception e) {
            return -1;
        }
    }

    /** From native (after saving): starts Groovebox again in a fresh process (loads the new code). */
    public void restartApp() {
        Intent i = new Intent(this, RestartActivity.class);
        i.putExtra("pid", android.os.Process.myPid());
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(i);
    }

    private MidiManager midi;
    private final Map<Integer, MidiDevice> devices = new HashMap<>();
    private final Map<Integer, MidiInputPort> controlPorts = new HashMap<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // It started fine: after 15 s the hot build counts as good (see pickHot).
        new Handler(Looper.getMainLooper()).postDelayed(() -> new File(hotDir(), "booting").delete(), 15000);
        displays = (DisplayManager) getSystemService(DISPLAY_SERVICE);
        displays.registerDisplayListener(displayListener, new Handler(Looper.getMainLooper()));
        startMidi();
        reconnectSaved();
    }

    @Override
    protected void onResume() {
        super.onResume();
        reconnectSaved();
    }

    @Override
    protected void onDestroy() {
        if (displays != null) displays.unregisterDisplayListener(displayListener);
        hideSecond();
        stopBleScan();
        synchronized (bleDevices) {
            for (MidiDevice d : bleDevices.values()) {
                try { d.close(); } catch (Exception ignored) { }
            }
            bleDevices.clear();
        }
        synchronized (devices) {
            for (MidiDevice d : devices.values()) {
                try { d.close(); } catch (Exception ignored) { }
            }
            devices.clear();
        }
        super.onDestroy();
    }

    // ---------------------------------------------------------------- MIDI
    private void startMidi() {
        midi = (MidiManager) getSystemService(MIDI_SERVICE);
        if (midi == null) return;
        Handler h = new Handler(Looper.getMainLooper());
        for (MidiDeviceInfo info : midi.getDevices()) openMidi(info, h);
        midi.registerDeviceCallback(new MidiManager.DeviceCallback() {
            @Override public void onDeviceAdded(MidiDeviceInfo info) { openMidi(info, h); }
            @Override public void onDeviceRemoved(MidiDeviceInfo info) {
                closeMidi(info.getId());
                if (info.getType() == MidiDeviceInfo.TYPE_BLUETOOTH) {
                    // A Bluetooth keyboard went away (switched off, out of range): let it go.
                    BluetoothDevice bd = info.getProperties().getParcelable(MidiDeviceInfo.PROPERTY_BLUETOOTH_DEVICE);
                    if (bd != null) dropBle(bd.getAddress());
                    h.postDelayed(() -> reconnectSaved(), 3000);  // a saved one comes back by itself
                }
            }
        }, h);
    }

    // ------------------------------------------------ Bluetooth (BLE) MIDI: LUMI Keys and the like
    // Android does not open Bluetooth MIDI keyboards by itself, even paired ones. Only when asked
    // (Project page > Search nearby) the app scans for the BLE MIDI service for 10 s, lists what it
    // finds, and opens the one you choose with openBluetoothDevice.
    private static final ParcelUuid BLE_MIDI = ParcelUuid.fromString("03B80E5A-EDE8-4B33-A751-6CE34EC4C700");
    private static final int REQ_BT = 0x6B1E;
    private final Map<String, MidiDevice> bleDevices = new HashMap<>();
    private final Set<String> bleOpening = Collections.synchronizedSet(new HashSet<>());
    private final Map<String, String> bleFound = Collections.synchronizedMap(new java.util.LinkedHashMap<>());
    private BluetoothLeScanner bleScanner;
    private ScanCallback bleCallback;
    private volatile int bleState = 0;  // 0 idle, 1 searching, 2 Bluetooth off, 3 not allowed, 4 no Bluetooth LE
    private final Handler bleHandler = new Handler(Looper.getMainLooper());

    private boolean btAllowed() {
        if (Build.VERSION.SDK_INT >= 31) {
            return checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
        }
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** From native: search nearby for 10 s (asks for "Nearby devices" the first time). */
    public void bleSearch() {
        runOnUiThread(() -> {
            if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) { bleState = 4; return; }
            if (!btAllowed()) {
                bleState = 1;  // waiting for the answer
                if (Build.VERSION.SDK_INT >= 31) {
                    requestPermissions(new String[]{Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT}, REQ_BT);
                } else {
                    requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION}, REQ_BT);
                }
                return;
            }
            startBleScan();
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_BT) {
            if (btAllowed()) startBleScan();
            else bleState = 3;
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    /** From native: 0 idle, 1 searching, 2 Bluetooth off, 3 not allowed, 4 no Bluetooth LE. */
    public int bleState() { return bleState; }

    // Saved keyboards (connected once): they connect again by themselves, by address (no search).
    private Map<String, String> saved() {
        Map<String, String> m = new java.util.LinkedHashMap<>();
        for (String line : getSharedPreferences("ble", MODE_PRIVATE).getString("saved", "").split("\n")) {
            int t = line.indexOf('\t');
            if (t > 0) m.put(line.substring(0, t), line.substring(t + 1));
        }
        return m;
    }

    private void putSaved(Map<String, String> m) {
        StringBuilder b = new StringBuilder();
        for (Map.Entry<String, String> e : m.entrySet()) b.append(e.getKey()).append('\t').append(e.getValue()).append('\n');
        getSharedPreferences("ble", MODE_PRIVATE).edit().putString("saved", b.toString()).apply();
    }

    private boolean reconnecting = false;

    /** Opens each saved keyboard that is not connected; tries again every 15 s while Groovebox is open. */
    @SuppressWarnings("MissingPermission")
    private void reconnectSaved() {
        if (Build.VERSION.SDK_INT >= 31 ? checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED : false) return;
        Map<String, String> m = saved();
        if (m.isEmpty()) return;
        try {
            BluetoothManager bm = (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
            BluetoothAdapter ad = bm == null ? null : bm.getAdapter();
            if (ad != null && ad.isEnabled()) for (String addr : m.keySet()) openBle(ad.getRemoteDevice(addr));
        } catch (Exception ignored) { }
        if (!reconnecting) {
            reconnecting = true;
            new Handler(Looper.getMainLooper()).postDelayed(() -> { reconnecting = false; if (hasWindowFocus()) reconnectSaved(); }, 15000);
        }
    }

    /** From native: found and saved keyboards, "address\tname\tconnected(0/1)\tsaved(0/1)" each. */
    public String[] bleList() {
        List<String> out = new ArrayList<>();
        Map<String, String> sv = saved();
        synchronized (bleFound) {
            for (Map.Entry<String, String> e : bleFound.entrySet()) {
                boolean on;
                synchronized (bleDevices) { on = bleDevices.containsKey(e.getKey()); }
                out.add(e.getKey() + "\t" + e.getValue() + "\t" + (on ? "1" : "0") + "\t" + (sv.containsKey(e.getKey()) ? "1" : "0"));
            }
        }
        for (Map.Entry<String, String> e : sv.entrySet()) {  // saved ones the last search did not see
            if (bleFound.containsKey(e.getKey())) continue;
            boolean on;
            synchronized (bleDevices) { on = bleDevices.containsKey(e.getKey()); }
            out.add(e.getKey() + "\t" + e.getValue() + "\t" + (on ? "1" : "0") + "\t1");
        }
        synchronized (bleDevices) {  // connected ones the last search did not see
            for (Map.Entry<String, MidiDevice> e : bleDevices.entrySet()) {
                if (bleFound.containsKey(e.getKey()) || sv.containsKey(e.getKey())) continue;
                String n = e.getValue().getInfo().getProperties().getString(MidiDeviceInfo.PROPERTY_NAME);
                out.add(e.getKey() + "\t" + (n == null ? "Bluetooth MIDI" : n) + "\t1\t0");
            }
        }
        return out.toArray(new String[0]);
    }

    /** From native: connect to / disconnect from a found keyboard. */
    @SuppressWarnings("MissingPermission")
    public void bleConnect(String addr) {
        runOnUiThread(() -> {
            try {
                BluetoothManager bm = (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
                BluetoothAdapter ad = bm == null ? null : bm.getAdapter();
                if (ad != null) openBle(ad.getRemoteDevice(addr));
            } catch (Exception ignored) { }
        });
    }

    /** From native: disconnect and forget (it no longer connects by itself). */
    public void bleForget(String addr) {
        runOnUiThread(() -> {
            Map<String, String> m = saved();
            m.remove(addr);
            putSaved(m);
            dropBle(addr);
        });
    }

    @SuppressWarnings("MissingPermission")
    private void startBleScan() {
        if (midi == null) midi = (MidiManager) getSystemService(MIDI_SERVICE);
        if (midi == null || bleScanner != null) return;
        try {
            BluetoothManager bm = (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
            BluetoothAdapter ad = bm == null ? null : bm.getAdapter();
            if (ad == null || !ad.isEnabled()) { bleState = 2; return; }
            BluetoothLeScanner sc = ad.getBluetoothLeScanner();
            if (sc == null) { bleState = 2; return; }
            bleFound.clear();
            List<ScanFilter> filters = new ArrayList<>();
            filters.add(new ScanFilter.Builder().setServiceUuid(BLE_MIDI).build());
            ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
            bleCallback = new ScanCallback() {
                @Override public void onScanResult(int type, ScanResult r) { found(r); }
                @Override public void onBatchScanResults(List<ScanResult> rs) { for (ScanResult r : rs) found(r); }
                @Override public void onScanFailed(int code) { stopBleScan(); }
            };
            bleScanner = sc;
            bleState = 1;
            sc.startScan(filters, settings, bleCallback);
            bleHandler.postDelayed(this::stopBleScan, 10000);
        } catch (Exception e) {
            bleScanner = null;
            bleState = 0;
        }
    }

    @SuppressWarnings("MissingPermission")
    private void found(ScanResult r) {
        BluetoothDevice d = r.getDevice();
        if (d == null) return;
        String n = r.getScanRecord() != null ? r.getScanRecord().getDeviceName() : null;
        if (n == null) try { n = d.getName(); } catch (Exception ignored) { }
        if (n == null) n = "Bluetooth MIDI (" + d.getAddress() + ")";
        bleFound.put(d.getAddress(), n);
    }

    @SuppressWarnings("MissingPermission")
    private void stopBleScan() {
        bleHandler.removeCallbacksAndMessages(null);
        if (bleScanner != null && bleCallback != null) {
            try { bleScanner.stopScan(bleCallback); } catch (Exception ignored) { }
        }
        bleScanner = null;
        bleCallback = null;
        if (bleState == 1) bleState = 0;
    }

    private void openBle(BluetoothDevice bd) {
        if (bd == null || midi == null) return;
        final String addr = bd.getAddress();
        synchronized (bleDevices) { if (bleDevices.containsKey(addr)) return; }
        if (!bleOpening.add(addr)) return;
        try {
            midi.openBluetoothDevice(bd, device -> {
                bleOpening.remove(addr);
                if (device == null) return;
                synchronized (bleDevices) { bleDevices.put(addr, device); }  // kept open: it holds the link
                Map<String, String> m = saved();  // saved: it connects by itself next time
                if (!m.containsKey(addr)) {
                    String n = bleFound.get(addr);
                    if (n == null) n = device.getInfo().getProperties().getString(MidiDeviceInfo.PROPERTY_NAME);
                    m.put(addr, n == null ? "Bluetooth MIDI" : n);
                    putSaved(m);
                }
                openMidi(device.getInfo(), new Handler(Looper.getMainLooper()));
            }, new Handler(Looper.getMainLooper()));
        } catch (Exception e) {
            bleOpening.remove(addr);
        }
    }

    private void dropBle(String addr) {
        MidiDevice d;
        synchronized (bleDevices) { d = bleDevices.remove(addr); }
        if (d != null) try { d.close(); } catch (Exception ignored) { }
    }

    private void openMidi(MidiDeviceInfo info, Handler h) {
        final int id = info.getId();
        synchronized (devices) { if (devices.containsKey(id)) return; }
        midi.openDevice(info, device -> {
            if (device == null) return;
            synchronized (devices) { devices.put(id, device); }
            Bundle p = info.getProperties();
            String name = p.getString(MidiDeviceInfo.PROPERTY_NAME);
            if (name == null) name = p.getString(MidiDeviceInfo.PROPERTY_PRODUCT);
            if (name == null) name = "MIDI device";
            final int outs = info.getOutputPortCount();  // device -> us
            nativeMidiDevice(id, name, outs);
            for (int port = 0; port < outs; port++) {
                MidiOutputPort op = device.openOutputPort(port);
                if (op == null) continue;
                final int portNo = port;
                op.connect(new MidiReceiver() {
                    @Override public void onSend(byte[] msg, int offset, int count, long timestamp) {
                        nativeMidiData(id, portNo, msg, offset, count);
                    }
                });
            }
            // Where pad lights and the like go: a port named "DAW" (Akai MPK), else the second one.
            int control = -1;
            for (MidiDeviceInfo.PortInfo pi : info.getPorts()) {
                if (pi.getType() == MidiDeviceInfo.PortInfo.TYPE_INPUT && pi.getName() != null && pi.getName().contains("DAW")) {
                    control = pi.getPortNumber();
                }
            }
            if (control < 0) control = info.getInputPortCount() >= 2 ? 1 : info.getInputPortCount() == 1 ? 0 : -1;
            if (control >= 0) {
                MidiInputPort ip = device.openInputPort(control);
                if (ip != null) synchronized (controlPorts) { controlPorts.put(id, ip); }
            }
        }, h);
    }

    private void closeMidi(int id) {
        nativeMidiRemoved(id);
        synchronized (controlPorts) {
            MidiInputPort ip = controlPorts.remove(id);
            if (ip != null) try { ip.close(); } catch (Exception ignored) { }
        }
        synchronized (devices) {
            MidiDevice d = devices.remove(id);
            if (d != null) try { d.close(); } catch (Exception ignored) { }
        }
    }

    /** From native: bytes for a device's control (DAW) port. */
    // Wi-Fi for the status bar: -1 not on Wi-Fi, else signal 0-4.
    /** Wi-Fi bars 0-4 as the system shows them; -1 when Wi-Fi is off or not connected. */
    @SuppressWarnings("deprecation")
    public int wifiLevel() {
        try {
            android.net.wifi.WifiManager wm = (android.net.wifi.WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            if (wm == null || !wm.isWifiEnabled()) return -1;
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            // Any Wi-Fi network, not only the default one (a VPN or mobile data can be the default).
            int rssi = Integer.MIN_VALUE;
            boolean connected = false;
            for (android.net.Network n : cm.getAllNetworks()) {
                android.net.NetworkCapabilities nc = cm.getNetworkCapabilities(n);
                if (nc == null || !nc.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)) continue;
                connected = true;
                int s = nc.getSignalStrength();
                if (s != android.net.NetworkCapabilities.SIGNAL_STRENGTH_UNSPECIFIED && s < 0) rssi = Math.max(rssi, s);
            }
            android.net.wifi.WifiInfo info = wm.getConnectionInfo();
            if (info != null && info.getNetworkId() != -1) connected = true;
            if (!connected) return -1;
            if (rssi == Integer.MIN_VALUE && info != null && info.getRssi() > -127 && info.getRssi() < 0) rssi = info.getRssi();
            if (rssi == Integer.MIN_VALUE) return 4;  // connected, strength not reported
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                int max = wm.getMaxSignalLevel();
                return max <= 0 ? 0 : Math.round(wm.calculateSignalLevel(rssi) * 4f / max);
            }
            return android.net.wifi.WifiManager.calculateSignalLevel(rssi, 5);
        } catch (Exception e) {
            return -1;
        }
    }

    // Android's dark theme setting (the app follows it).
    public boolean isNight() {
        // The system's own setting first (the activity's copy can lag behind when it changes),
        // then the activity's, then the dark-theme switch itself.
        final int mask = android.content.res.Configuration.UI_MODE_NIGHT_MASK, yes = android.content.res.Configuration.UI_MODE_NIGHT_YES;
        if ((android.content.res.Resources.getSystem().getConfiguration().uiMode & mask) == yes) return true;
        if ((getResources().getConfiguration().uiMode & mask) == yes) return true;
        try {
            android.app.UiModeManager ui = (android.app.UiModeManager) getSystemService(UI_MODE_SERVICE);
            return ui != null && ui.getNightMode() == android.app.UiModeManager.MODE_NIGHT_YES;
        } catch (Exception e) {
            return false;
        }
    }

    public void midiSend(int id, byte[] data) {
        MidiInputPort ip;
        synchronized (controlPorts) { ip = controlPorts.get(id); }
        if (ip == null) return;
        try { ip.send(data, 0, data.length); } catch (Exception ignored) { }
    }

    // ---------------------------------------------------------------- web
    /** From native: the reply body (also for HTTP errors), or null when nothing came back. */
    public byte[] httpGet(String url) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(25000);
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in == null) return new byte[0];
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            copy(in, out);
            in.close();
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    /** From native: saves url to file; false on failure. */
    public boolean httpDownload(String url, String file) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(60000);
            if (c.getResponseCode() >= 400) return false;
            File tmp = new File(file + ".part");
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(tmp)) { copy(in, out); }
            return tmp.renameTo(new File(file));
        } catch (Exception e) {
            return false;
        }
    }

    private static void copy(InputStream in, OutputStream out) throws java.io.IOException {
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
    }

    // ---------------------------------------------------------------- updates
    /**
     * From native: installs a downloaded APK over this app. On Android 12+ no prompt is needed
     * once Groovebox installed itself before; otherwise Android shows its install screen.
     */
    public int installApk(String path) {
        try {
            PackageInstaller pi = getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            sp.setAppPackageName(getPackageName());
            if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int sid = pi.createSession(sp);
            try (PackageInstaller.Session s = pi.openSession(sid)) {
                File f = new File(path);
                try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("groovebox.apk", 0, f.length())) {
                    copy(in, out);
                    s.fsync(out);
                }
                Intent i = new Intent(this, GrooveboxActivity.class).setAction(INSTALL_STATUS);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                s.commit(PendingIntent.getActivity(this, 0, i, flags).getIntentSender());
            }
            return 0;
        } catch (Exception e) {
            final String m = "Update failed: " + e.getMessage();
            runOnUiThread(() -> Toast.makeText(this, m, Toast.LENGTH_LONG).show());
            return -1;
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null || !INSTALL_STATUS.equals(intent.getAction())) return;
        final int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -1);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);  // Android's install screen
            if (confirm != null) startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) return;
        // Say why it failed, instead of nothing happening.
        String why = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        String msg;
        if (status == PackageInstaller.STATUS_FAILURE_CONFLICT || status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE)
            msg = "Update can't install over this copy (different signature). Uninstall Groovebox once and install the new APK; updates work after that.";
        else if (status == PackageInstaller.STATUS_FAILURE_ABORTED)
            msg = "Update cancelled.";
        else if (status == PackageInstaller.STATUS_FAILURE_BLOCKED)
            msg = "Update blocked: allow Groovebox to install unknown apps in Android's settings.";
        else
            msg = "Update failed" + (why != null ? ": " + why : ".");
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
    }
}
