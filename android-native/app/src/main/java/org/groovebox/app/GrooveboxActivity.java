package org.groovebox.app;

import android.app.PendingIntent;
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

import org.libsdl.app.SDLActivity;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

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

    private MidiManager midi;
    private final Map<Integer, MidiDevice> devices = new HashMap<>();
    private final Map<Integer, MidiInputPort> controlPorts = new HashMap<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        startMidi();
    }

    @Override
    protected void onDestroy() {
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
            @Override public void onDeviceRemoved(MidiDeviceInfo info) { closeMidi(info.getId()); }
        }, h);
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
