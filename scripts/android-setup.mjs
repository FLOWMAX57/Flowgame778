// Run after `npx cap add android`: installs the native network plugin + transport into the generated
// Android project, registers the plugin, and patches AndroidManifest (permissions, landscape).
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'android', 'app', 'src', 'main');
if (!existsSync(app)) { console.error('android/ not found. Run: npx cap add android'); process.exit(1); }

const javaRoot = join(app, 'java');
cpSync(join(root, 'android-native', 'core'), javaRoot, { recursive: true });
cpSync(join(root, 'android-native', 'plugin'), javaRoot, { recursive: true });

const pkgDir = join(javaRoot, 'com', 'flowmax', 'realstrike');
mkdirSync(pkgDir, { recursive: true });
writeFileSync(join(pkgDir, 'MainActivity.java'), `package com.flowmax.realstrike;

import android.os.Bundle;
import android.webkit.WebSettings;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RealStrikeNetPlugin.class);
        super.onCreate(savedInstanceState);
        // The layout is sized in rem from the screen height: ignore the system font-size setting so text never overflows.
        WebSettings ws = getBridge().getWebView().getSettings();
        ws.setTextZoom(100);
        // Full screen: hide status/navigation bars (swipe to reveal) for a bigger camera view.
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.hide(WindowInsetsCompat.Type.systemBars());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }
}
`);

const mf = join(app, 'AndroidManifest.xml');
let x = readFileSync(mf, 'utf8');
const perms = `
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
    <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="32" />
    <uses-permission android:name="android.permission.NEARBY_WIFI_DEVICES" android:usesPermissionFlags="neverForLocation" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.VIBRATE" />
    <uses-feature android:name="android.hardware.camera" android:required="true" />
    <uses-feature android:name="android.hardware.wifi" android:required="true" />
    <uses-feature android:name="android.hardware.wifi.direct" android:required="false" />
`;
if (!x.includes('NEARBY_WIFI_DEVICES')) {
  // generated manifest already declares INTERNET; drop ours to avoid a duplicate
  const p = x.includes('android.permission.INTERNET') ? perms.replace(/.*android.permission.INTERNET.*\n/, '') : perms;
  x = x.replace('<application', p + '\n    <application');
}
if (!x.includes('screenOrientation')) x = x.replace('<activity', '<activity android:screenOrientation="sensorLandscape"');
writeFileSync(mf, x);
console.log('Android project prepared (plugin, transport, permissions, landscape).');
