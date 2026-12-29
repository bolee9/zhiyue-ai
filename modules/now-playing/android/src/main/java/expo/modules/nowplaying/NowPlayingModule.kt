package expo.modules.nowplaying

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

// Android 媒体通知会话：旧版从未建 MediaSession/媒体通知，锁屏与通知栏无正在播放（根因）。
object NowPlayingBridge {
  var onCommand: ((String, Double) -> Unit)? = null
}

class NowPlayingService : Service() {
  private var session: MediaSession? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action?.startsWith("CMD_") == true) {
      NowPlayingBridge.onCommand?.invoke(intent.action!!.removePrefix("CMD_"), 0.0)
      return START_STICKY
    }
    if (intent?.action == "CLEAR") {
      session?.release(); session = null
      stopForeground(STOP_FOREGROUND_REMOVE); stopSelf()
      return START_NOT_STICKY
    }
    val title = intent?.getStringExtra("title") ?: "知阅 AI"
    val artist = intent?.getStringExtra("artist") ?: ""
    val album = intent?.getStringExtra("album") ?: ""
    val duration = intent?.getDoubleExtra("duration", 0.0) ?: 0.0
    val position = intent?.getDoubleExtra("position", 0.0) ?: 0.0
    val playing = intent?.getBooleanExtra("playing", false) ?: false
    val rate = (intent?.getDoubleExtra("rate", 1.0) ?: 1.0).toFloat()
    val artworkUri = intent?.getStringExtra("artworkUri")

    if (session == null) {
      session = MediaSession(this, "ZhiyueNowPlaying").apply {
        setCallback(object : MediaSession.Callback() {
          override fun onPlay() { NowPlayingBridge.onCommand?.invoke("play", 0.0) }
          override fun onPause() { NowPlayingBridge.onCommand?.invoke("pause", 0.0) }
          override fun onSkipToNext() { NowPlayingBridge.onCommand?.invoke("next", 0.0) }
          override fun onSkipToPrevious() { NowPlayingBridge.onCommand?.invoke("previous", 0.0) }
          override fun onFastForward() { NowPlayingBridge.onCommand?.invoke("skipForward", 0.0) }
          override fun onRewind() { NowPlayingBridge.onCommand?.invoke("skipBackward", 0.0) }
          override fun onSeekTo(pos: Long) { NowPlayingBridge.onCommand?.invoke("seek", pos / 1000.0) }
        })
        isActive = true
      }
    }
    val s = session!!
    val meta = MediaMetadata.Builder()
      .putString(MediaMetadata.METADATA_KEY_TITLE, title)
      .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
      .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
      .putLong(MediaMetadata.METADATA_KEY_DURATION, (duration * 1000).toLong())
    if (artworkUri != null && artworkUri.startsWith("file://")) {
      val f = File(artworkUri.removePrefix("file://"))
      if (f.exists()) BitmapFactory.decodeFile(f.absolutePath)?.let {
        meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it)
      }
    }
    s.setMetadata(meta.build())
    s.setPlaybackState(
      PlaybackState.Builder()
        .setActions(
          PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT or
            PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO or
            PlaybackState.ACTION_FAST_FORWARD or PlaybackState.ACTION_REWIND
        )
        .setState(
          if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
          (position * 1000).toLong(), if (playing) rate else 0f
        )
        .build()
    )

    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      nm.createNotificationChannel(
        NotificationChannel("now_playing", "正在播放", NotificationManager.IMPORTANCE_LOW)
      )
    }
    fun actionIntent(action: String, code: Int): PendingIntent {
      val i = Intent(this, NowPlayingService::class.java).setAction(action)
      return PendingIntent.getService(
        this, code, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }
    // 通知按钮走 onStartCommand 的 CMD_* 分支转发给 JS
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val contentIntent = launch?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, "now_playing")
    } else {
      @Suppress("DEPRECATION") Notification.Builder(this)
    }
    val notification = builder
      .setContentTitle(title)
      .setContentText(if (artist.isNotEmpty()) artist else album)
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setContentIntent(contentIntent)
      .setOngoing(playing)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addAction(android.R.drawable.ic_media_previous, "上一段", actionIntent("CMD_previous", 1))
      .addAction(
        if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
        if (playing) "暂停" else "播放", actionIntent("CMD_toggle", 2)
      )
      .addAction(android.R.drawable.ic_media_next, "下一段", actionIntent("CMD_next", 3))
      .setStyle(
        Notification.MediaStyle()
          .setMediaSession(s.sessionToken)
          .setShowActionsInCompactView(0, 1, 2)
      )
      .build()
    startForeground(9527, notification)
    return START_STICKY
  }

  override fun onDestroy() {
    session?.release(); session = null
    super.onDestroy()
  }
}

class NowPlayingModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NowPlaying")
    Events("onRemoteCommand")

    OnCreate {
      NowPlayingBridge.onCommand = { action, position ->
        sendEvent("onRemoteCommand", mapOf("action" to action, "position" to position))
      }
    }
    OnDestroy { NowPlayingBridge.onCommand = null }

    Function("setNowPlaying") { options: Map<String, Any?> ->
      val ctx = appContext.reactContext ?: return@Function null
      val intent = Intent(ctx, NowPlayingService::class.java).apply {
        putExtra("title", options["title"] as? String ?: "知阅 AI")
        putExtra("artist", options["artist"] as? String ?: "")
        putExtra("album", options["album"] as? String ?: "")
        putExtra("duration", (options["duration"] as? Number)?.toDouble() ?: 0.0)
        putExtra("position", (options["position"] as? Number)?.toDouble() ?: 0.0)
        putExtra("playing", options["playing"] as? Boolean ?: false)
        putExtra("rate", (options["rate"] as? Number)?.toDouble() ?: 1.0)
        putExtra("artworkUri", options["artworkUri"] as? String)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(intent)
      else ctx.startService(intent)
    }

    Function("clearNowPlaying") {
      val ctx = appContext.reactContext ?: return@Function null
      val intent = Intent(ctx, NowPlayingService::class.java).setAction("CLEAR")
      // 绝不能用 startForegroundService 发 CLEAR：服务 CLEAR 分支直接 stopSelf
      // 不调 startForeground，系统约5秒后抛 ForegroundServiceDidNotStartInTimeException
      // 杀进程（v0.6.4 启动闪退根因，模拟器 logcat 实证）。普通 startService 即可，
      // 调用时 App 在前台；后台被拒时服务本就随进程状态处理，吞异常防崩。
      try { ctx.startService(intent) } catch (e: Exception) { /* 后台启动限制，忽略 */ }
    }
  }
}
