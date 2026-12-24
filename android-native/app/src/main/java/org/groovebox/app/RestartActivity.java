package org.groovebox.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/**
 * Runs in its own process (":restart"): ends Groovebox's process, then opens Groovebox again,
 * so a hot update's new code loads. Used by GrooveboxActivity.restartApp().
 */
public class RestartActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int pid = getIntent().getIntExtra("pid", -1);
        if (pid > 0) android.os.Process.killProcess(pid);
        try { Thread.sleep(300); } catch (InterruptedException ignored) { }
        Intent i = new Intent(this, GrooveboxActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(i);
        finish();
        Runtime.getRuntime().exit(0);
    }
}
