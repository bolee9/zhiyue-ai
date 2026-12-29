import ExpoModulesCore
import MediaPlayer
import UIKit

// 锁屏/控制中心正在播放：expo-av 只管播放不写 MPNowPlayingInfoCenter，
// 旧版从未设置，故锁屏无标题/封面/进度且远程命令无响应（根因）。
public class NowPlayingModule: Module {
  private var commandsConfigured = false

  public func definition() -> ModuleDefinition {
    Name("NowPlaying")
    Events("onRemoteCommand")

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

    Function("clearNowPlaying") {
      DispatchQueue.main.async {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
      }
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
