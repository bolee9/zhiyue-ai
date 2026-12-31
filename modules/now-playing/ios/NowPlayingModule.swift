import ExpoModulesCore
import MediaPlayer
import UIKit
import AVFoundation

// 锁屏/控制中心正在播放：expo-av 只管播放不写 MPNowPlayingInfoCenter，
// 旧版从未设置，故锁屏无标题/封面/进度且远程命令无响应（根因）。
public class NowPlayingModule: Module {
  private var commandsConfigured = false

  public func definition() -> ModuleDefinition {
    Name("NowPlaying")
    Events("onRemoteCommand", "onCarStateChanged")

    Function("setNowPlaying") { (options: [String: Any]) in
      DispatchQueue.main.async {
        self.configureCommands()
        var info: [String: Any] = [:]
        if let title = options["title"] as? String { info[MPMediaItemPropertyTitle] = title }
        if let artist = options["artist"] as? String { info[MPMediaItemPropertyArtist] = artist }
        if let album = options["album"] as? String { info[MPMediaItemPropertyAlbumTitle] = album }
        let duration = (options["duration"] as? NSNumber)?.doubleValue ?? 0
        let position = (options["position"] as? NSNumber)?.doubleValue ?? 0
        let playing = (options["playing"] as? NSNumber)?.boolValue ?? false
        let rate = (options["rate"] as? NSNumber)?.doubleValue ?? 1
        if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = position
        info[MPNowPlayingInfoPropertyPlaybackRate] = playing ? rate : 0
        info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
        if let uri = options["artworkUri"] as? String, uri.hasPrefix("file://"),
           let data = try? Data(contentsOf: URL(fileURLWithPath: String(uri.dropFirst(7)))),
           let image = UIImage(data: data) {
          info[MPMediaItemPropertyArtwork] =
            MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
      }
    }

    // 安全区实测（v0.6.13）：iOS 返回 keyWindow safeAreaInsets；
    // JS 侧 iOS 几何保持原值，此值仅供核对/未来使用。
    Function("getSafeInsets") { () -> [String: Double] in
      var result: [String: Double] = ["top": 0, "bottom": 0]
      let read = {
        let win = UIApplication.shared.connectedScenes
          .compactMap { $0 as? UIWindowScene }
          .flatMap { $0.windows }
          .first { $0.isKeyWindow }
        if let ins = win?.safeAreaInsets {
          result = ["top": Double(ins.top), "bottom": Double(ins.bottom)]
        }
      }
      if Thread.isMainThread { read() }
      else { DispatchQueue.main.sync(execute: read) }
      return result
    }

    // 车载识别（v0.6.13）：仅 CarPlay 路由（carAudio）算车载。
    // 普通蓝牙耳机/音箱与车载蓝牙在 AVAudioSession 路由层同为
    // bluetoothA2DP/HFP、不可区分，不误报为车载（如实降级）。
    Function("getCarState") { () -> [String: Any] in
      self.observeRouteChanges()
      return self.carState()
    }

    Function("clearNowPlaying") {
      DispatchQueue.main.async {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
      }
    }
  }

  private var routeObserver: NSObjectProtocol?

  private func carState() -> [String: Any] {
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    let car = outputs.contains { $0.portType == .carAudio }
    return ["connected": car, "kind": car ? "carplay" : ""]
  }

  private func observeRouteChanges() {
    guard routeObserver == nil else { return }
    routeObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification,
      object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] _ in
      guard let self = self else { return }
      self.sendEvent("onCarStateChanged", self.carState())
    }
  }

  private func configureCommands() {
    guard !commandsConfigured else { return }
    commandsConfigured = true
    let center = MPRemoteCommandCenter.shared()
    let emit: (String) -> (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus = { action in
      { _ in
        self.sendEvent("onRemoteCommand", ["action": action])
        return .success
      }
    }
    center.playCommand.addTarget(handler: emit("play"))
    center.pauseCommand.addTarget(handler: emit("pause"))
    center.togglePlayPauseCommand.addTarget(handler: emit("toggle"))
    center.nextTrackCommand.addTarget(handler: emit("next"))
    center.previousTrackCommand.addTarget(handler: emit("previous"))
    center.skipForwardCommand.preferredIntervals = [15]
    center.skipForwardCommand.addTarget(handler: emit("skipForward"))
    center.skipBackwardCommand.preferredIntervals = [15]
    center.skipBackwardCommand.addTarget(handler: emit("skipBackward"))
    center.changePlaybackPositionCommand.addTarget { event in
      if let e = event as? MPChangePlaybackPositionCommandEvent {
        self.sendEvent("onRemoteCommand", ["action": "seek", "position": e.positionTime])
      }
      return .success
    }
    for cmd in [center.playCommand, center.pauseCommand, center.togglePlayPauseCommand,
                center.nextTrackCommand, center.previousTrackCommand,
                center.skipForwardCommand, center.skipBackwardCommand,
                center.changePlaybackPositionCommand] {
      cmd.isEnabled = true
    }
  }
}
