package io.github.ravindu644.heirloom;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;

/** The bell's, a called lap's and the reminders' exact alarms, the buttons, and boot and update: alarms do not survive a reboot. */
public class Receiver extends BroadcastReceiver {

    static final String BELL = "io.github.ravindu644.heirloom.BELL";
    static final String CALL = "io.github.ravindu644.heirloom.CALL";
    static final String HUSH = "io.github.ravindu644.heirloom.HUSH";
    /** "I'm in" or "I'm out" on a new call's notification. */
    static final String IN = "io.github.ravindu644.heirloom.IN";
    /** A countdown or bell button (Shade.button), or a reminder's Start. */
    static final String ACT = "io.github.ravindu644.heirloom.TAP";
    /** A task's reminder or a morning note, at its minute (Shade.reminders). */
    static final String REMIND = "io.github.ravindu644.heirloom.REMIND";

    /** A tap on the countdown or the bell stops the bell's sound; a reminder's Start is about another thing and leaves a bell ringing. */
    static boolean hushes(String act) {
        return !"start".equals(act);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        // The bell holds the receiver for as long as it sounds, a few seconds, so the process lives through it.
        if (BELL.equals(action)) Shade.rang(context, intent, goAsync());
        else if (HUSH.equals(action)) Bell.hush(context);
        else if (IN.equals(action)) {
            PendingResult hold = goAsync();
            Shade.answering(context, intent.getStringExtra("room"), intent.getStringExtra("call"), intent.getBooleanExtra("in", true));
            KeepService.in(context, intent.getStringExtra("room"), intent.getStringExtra("call"), intent.getBooleanExtra("in", true), (status) -> {
                Shade.answered(context, intent, status);
                hold.finish();
            });
        }
        else if (ACT.equals(action)) {
            // The sound stops at once: they acted. The rest waits for the server, held so the process
            // keeps its network and is not frozen: the request ends before the hold does.
            String act = intent.getStringExtra(CountdownPlugin.ACT), run = intent.getStringExtra(CountdownPlugin.RUN), task = intent.getStringExtra(CountdownPlugin.TASK);
            if (hushes(act)) Bell.hush(context);
            PendingResult hold = goAsync();
            Context app = context.getApplicationContext();
            int bell = intent.getIntExtra(Shade.BELL_ID, 0);
            KeepService.act(app, act, run, task, (reply, status, wrote, tried) ->
                // The page's listeners want the main thread.
                new Handler(Looper.getMainLooper()).post(() -> {
                    try {
                        Shade.tapped(app, reply, status, wrote, tried, act, run, task, bell);
                    } finally {
                        hold.finish();
                    }
                }));
        }
        else if (CALL.equals(action)) Shade.called(context, intent);
        else if (REMIND.equals(action)) Shade.reminded(context, intent.getIntExtra("id", 0));
        else if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            Shade.rearm(context);
            KeepService.sync(context);
        }
    }
}
