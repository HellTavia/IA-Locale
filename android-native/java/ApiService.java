package com.flo.ialocale;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import java.util.List;

/**
 * Service de premier plan qui garde le serveur local (127.0.0.1:11434) actif quand
 * IA Locale est en arrière-plan : Mon Budget et les autres applis du téléphone peuvent
 * alors utiliser le modèle déjà téléchargé, comme Ollama sur le PC.
 */
public class ApiService extends Service {
    static final String ACTION_STOP = "com.flo.ialocale.STOP_API";
    static final String EXTRA_MODEL = "model";
    static final String EXTRA_CTX = "nCtx";
    private static final String CHANNEL = "ialocale_api";
    private static final int NOTIF_ID = 4211;

    static volatile LocalApiServer server;
    static volatile String defaultModel;
    static volatile String lastError;

    static boolean isRunning() { return server != null && server.isRunning(); }

    static void start(Context ctx, String model, int nCtx) {
        Intent i = new Intent(ctx, ApiService.class);
        i.putExtra(EXTRA_MODEL, model);
        i.putExtra(EXTRA_CTX, nCtx);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, ApiService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        goForeground();
        if (intent != null && intent.getStringExtra(EXTRA_MODEL) != null) defaultModel = intent.getStringExtra(EXTRA_MODEL);
        int nCtx = intent != null ? intent.getIntExtra(EXTRA_CTX, 4096) : 4096;
        if (!isRunning()) {
            final Context app = getApplicationContext();
            LocalApiServer s = new LocalApiServer(new LocalApiServer.Backend() {
                @Override public List<String[]> models() { return LlmEngine.listModels(app); }
                @Override public String defaultModel() { return defaultModel; }
                @Override public String chat(String file, String[] roles, String[] contents, float temperature, int maxTokens, int ctx) throws Exception {
                    PowerManager.WakeLock w = ((PowerManager) app.getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ialocale:api");
                    w.acquire(15 * 60 * 1000L);
                    try { return LlmEngine.chatBlocking(app, file, roles, contents, temperature, maxTokens, ctx); }
                    finally { if (w.isHeld()) w.release(); }
                }
            }, LocalApiServer.DEFAULT_PORT, nCtx);
            try {
                s.start();
                server = s;
                lastError = null;
            } catch (Exception e) {
                lastError = "Port " + LocalApiServer.DEFAULT_PORT + " indisponible : " + e.getMessage();
                stopSelf();
            }
        }
        return START_STICKY;
    }

    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Serveur IA local", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Permet aux autres applis du téléphone d'utiliser le modèle d'IA Locale");
            nm.createNotificationChannel(ch);
        }
        Intent stopI = new Intent(this, ApiService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stopI, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent openPi = open == null ? null : PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(getApplicationInfo().icon)
         .setContentTitle("IA Locale : serveur local actif")
         .setContentText("Les autres applis (ex. Mon Budget) peuvent utiliser le modèle du téléphone.")
         .setOngoing(true)
         .addAction(new Notification.Action.Builder(null, "Arrêter", stopPi).build());
        if (openPi != null) b.setContentIntent(openPi);
        Notification n = b.build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(NOTIF_ID, n);
    }

    @Override
    public void onDestroy() {
        LocalApiServer s = server;
        server = null;
        if (s != null) s.stop();
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
