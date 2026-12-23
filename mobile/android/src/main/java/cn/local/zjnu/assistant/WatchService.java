package cn.local.zjnu.assistant;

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
import android.widget.Toast;

/** Keeps the current process visible during user-initiated course synchronization.
 * No task, account data, or service restart is persisted. */
public final class WatchService extends Service {
    private static final String CHANNEL = "smart_watch";
    private static final int NOTIFICATION_ID = 27;
    static final String FOREGROUND_ONLY = "后台通知不可用，请保持应用在前台。锁屏或切换应用可能中断监控。";

    static boolean notificationsEnabled(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "智能补选监控",
                NotificationManager.IMPORTANCE_LOW));
            return manager.getNotificationChannel(CHANNEL).getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        return true;
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP |
                    Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
            if (Build.VERSION.SDK_INT >= 31)
                builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
            Notification notification = builder.setSmallIcon(R.drawable.ic_watch)
                .setContentTitle("智能补选监控已开启")
                .setContentText("点此返回查看或停止。锁屏、省电可能中断监控。")
                .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE).build();
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTIFICATION_ID, notification);
        } catch (IllegalStateException | SecurityException e) {
            stopSelf();
            Toast.makeText(this, FOREGROUND_ONLY, Toast.LENGTH_LONG).show();
        }
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
