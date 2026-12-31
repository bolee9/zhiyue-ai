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
import android.Manifest
import android.app.UiModeManager
import android.bluetooth.BluetoothA2dp
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothProfile
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.WindowInsets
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
    Events("onRemoteCommand", "onCarStateChanged")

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

    // 安全区实测（v0.6.13）：edge-to-edge 下窗口铺满状态栏/导航区，
    // 返回状态栏+挖孔+导航栏 insets（dp），JS 单一来源注入各页面。
    Function("getSafeInsets") {
      val act = appContext.currentActivity ?: return@Function null
      val decor = act.window?.decorView ?: return@Function null
      val density = act.resources.displayMetrics.density.toDouble()
      val wi = decor.rootWindowInsets
      if (wi == null) return@Function null
      var topPx = 0
      var bottomPx = 0
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val ins = wi.getInsets(
          WindowInsets.Type.statusBars() or
            WindowInsets.Type.displayCutout() or
            WindowInsets.Type.navigationBars()
        )
        topPx = ins.top
        bottomPx = ins.bottom
      } else {
        @Suppress("DEPRECATION")
        topPx = wi.systemWindowInsetTop
        @Suppress("DEPRECATION")
        bottomPx = wi.systemWindowInsetBottom
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
          wi.displayCutout?.let { topPx = maxOf(topPx, it.safeInsetTop) }
        }
      }
      mapOf("top" to topPx / density, "bottom" to bottomPx / density)
    }

    // 车载识别（v0.6.13）：Android Auto/车载模式（UiMode=CAR）、
    // 已连接蓝牙设备类别为车载音频、或音频设备名含车载标识。
    // 普通蓝牙耳机不触发；识别不了如实返回未连接，不假装。
    Function("getCarState") {
      ensureCarWatchers()
      carState()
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

  private var a2dpProxy: BluetoothA2dp? = null
  private var carWatchersReady = false
  private var btPermissionAsked = false

  private fun ensureCarWatchers() {
    if (carWatchersReady) return
    carWatchersReady = true
    val ctx = appContext.reactContext ?: return
    // 音频设备增减（连/断车载蓝牙）即时通知 JS
    try {
      val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      am.registerAudioDeviceCallback(object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) {
          sendEvent("onCarStateChanged", carState())
        }
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) {
          sendEvent("onCarStateChanged", carState())
        }
      }, Handler(Looper.getMainLooper()))
    } catch (e: Exception) { /* 设备回调不可用时靠打开播放页时查询 */ }
    // A2DP profile：拿已连接设备列表判车载类别
    try {
      val adapter = BluetoothAdapter.getDefaultAdapter()
      adapter?.getProfileProxy(ctx, object : BluetoothProfile.ServiceListener {
        override fun onServiceConnected(profile: Int, proxy: BluetoothProfile?) {
          if (profile == BluetoothProfile.A2DP) {
            a2dpProxy = proxy as? BluetoothA2dp
            sendEvent("onCarStateChanged", carState())
          }
        }
        override fun onServiceDisconnected(profile: Int) {
          if (profile == BluetoothProfile.A2DP) a2dpProxy = null
        }
      }, BluetoothProfile.A2DP)
    } catch (e: Exception) { /* 无蓝牙/无权限时降级 */ }
    // Android 12+ 读蓝牙设备类别需 BLUETOOTH_CONNECT，首次打开
    // 播放页时申请一次；拒绝则只靠 UiMode/设备名识别。
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !btPermissionAsked) {
        btPermissionAsked = true
        val act = appContext.currentActivity
        if (act != null &&
          act.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) !=
            PackageManager.PERMISSION_GRANTED) {
          act.requestPermissions(
            arrayOf(Manifest.permission.BLUETOOTH_CONNECT), 9528)
        }
      }
    } catch (e: Exception) { /* 申请失败降级 */ }
  }

  private fun carState(): Map<String, Any> {
    val ctx = appContext.reactContext
      ?: return mapOf("connected" to false, "kind" to "")
    try {
      val ui = ctx.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
      if (ui?.currentModeType == Configuration.UI_MODE_TYPE_CAR) {
        return mapOf("connected" to true, "kind" to "android-auto")
      }
    } catch (e: Exception) {}
    // 已连接 A2DP 设备类别为车载音频
    try {
      val connected = a2dpProxy?.connectedDevices ?: emptyList()
      for (dev in connected) {
        val cls = try { dev.bluetoothClass?.deviceClass } catch (e: Exception) { null }
        if (cls == BluetoothClass.Device.AUDIO_VIDEO_CAR_AUDIO) {
          return mapOf("connected" to true, "kind" to "bluetooth-car")
        }
      }
    } catch (e: Exception) {}
    // 音频输出设备名含车载标识（部分车机蓝牙名带 Car/Auto/车载）
    try {
      val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      val keywords = listOf("carplay", "android auto", "car audio", "车载", "汽车")
      for (d in devices) {
        if (d.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
          d.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) {
          val name = (d.productName?.toString() ?: "").lowercase()
          if (keywords.any { name.contains(it) }) {
            return mapOf("connected" to true, "kind" to "bluetooth-car")
          }
        }
      }
    } catch (e: Exception) {}
    return mapOf("connected" to false, "kind" to "")
  }
}
