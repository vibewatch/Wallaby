import AVFoundation
import MediaPlayer
import UIKit
import WallabyCore

/// The lock screen, Control Center, CarPlay and headphone controls for the listening session, and
/// the audio session: spoken audio that pauses for calls and when headphones are unplugged.
@MainActor
final class NowPlaying {
    private unowned let app: AppModel
    private var attached = false
    private var observers: [NSObjectProtocol] = []
    private var artworkFor: String?
    private var artwork: MPMediaItemArtwork?
    private var wasPlaying = false
    private var playingBeforeInterruption = false

    init(app: AppModel) {
        self.app = app
    }

    private var session: ListenSession? { app.graph?.listen }

    func attach() {
        guard !attached else { return }
        attached = true
        let audio = AVAudioSession.sharedInstance()
        try? audio.setCategory(.playback, mode: .spokenAudio, policy: .longFormAudio)

        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in self?.session?.resume(); return .success }
        center.pauseCommand.addTarget { [weak self] _ in self?.session?.pause(); return .success }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in self?.session?.toggle(); return .success }
        // Next and previous move by a paragraph, as on Android and the web (lock screen, headphones,
        // AirPods); the queue moves on to the next article by itself. There is no "15 seconds" skip:
        // the voice moves by paragraphs, not by time.
        center.nextTrackCommand.addTarget { [weak self] _ in self?.session?.nextParagraph(); return .success }
        center.previousTrackCommand.addTarget { [weak self] _ in self?.session?.previousParagraph(); return .success }
        center.skipForwardCommand.isEnabled = false
        center.skipBackwardCommand.isEnabled = false
        // Highlight sentence, where the system offers it (CarPlay, and the lock screen on some iOS versions).
        center.bookmarkCommand.localizedTitle = "Highlight sentence"
        center.bookmarkCommand.localizedShortTitle = "Highlight"
        center.bookmarkCommand.isEnabled = true
        center.bookmarkCommand.addTarget { [weak self] _ in
            guard let app = self?.app else { return .commandFailed }
            Task { _ = try? await app.highlightListening() }
            return .success
        }
        center.changePlaybackRateCommand.supportedPlaybackRates = NarratorKt.narrationSpeeds.map { NSNumber(value: $0.floatValue) }
        center.changePlaybackRateCommand.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackRateCommandEvent else { return .commandFailed }
            self?.app.speedChanged(event.playbackRate)
            return .success
        }

        let notifications = NotificationCenter.default
        observers.append(notifications.addObserver(forName: AVAudioSession.interruptionNotification, object: audio, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init(rawValue:)) ?? []
            MainActor.assumeIsolated { self?.interrupted(type, resume: options.contains(.shouldResume)) }
        })
        observers.append(notifications.addObserver(forName: AVAudioSession.routeChangeNotification, object: audio, queue: .main) { [weak self] note in
            let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            // Unplugged headphones: stop talking out loud.
            if reason == .oldDeviceUnavailable { MainActor.assumeIsolated { self?.session?.pause() } }
        })
    }

    func detach() {
        guard attached else { return }
        attached = false
        let center = MPRemoteCommandCenter.shared()
        for command in [center.playCommand, center.pauseCommand, center.togglePlayPauseCommand, center.nextTrackCommand, center.previousTrackCommand, center.skipForwardCommand, center.skipBackwardCommand, center.changePlaybackRateCommand, center.bookmarkCommand] {
            command.removeTarget(nil)
        }
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func update(_ state: ListenState) {
        let narration = state.narration
        let playing = narration.status == .playing || narration.status == .preparing
        if playing && !wasPlaying { try? AVAudioSession.sharedInstance().setActive(true) }
        wasPlaying = playing
        guard let track = state.track, state.active else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            MPNowPlayingInfoCenter.default().playbackState = .stopped
            return
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: track.title,
            MPMediaItemPropertyArtist: [track.subtitle, narration.paragraphCount > 0 ? "Paragraph \(narration.paragraph + 1) of \(narration.paragraphCount)" : nil]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "),
            MPNowPlayingInfoPropertyPlaybackRate: playing ? Double(narration.speed) : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if narration.paragraphCount > 0 {
            info[MPNowPlayingInfoPropertyChapterNumber] = Int(narration.paragraph)
            info[MPNowPlayingInfoPropertyChapterCount] = Int(narration.paragraphCount)
        }
        if let artwork, artworkFor == track.key { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
        loadArtwork(for: track)
    }

    /// Built outside the main actor: the system asks for the image on its own queue.
    nonisolated private static func artwork(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    /// A call or an alarm pauses the voice; afterwards it carries on only if it was playing when the
    /// interruption began (not when the reader had paused it themselves).
    private func interrupted(_ type: AVAudioSession.InterruptionType?, resume: Bool) {
        switch type {
        case .began:
            playingBeforeInterruption = session?.state.narration.status == .playing
            session?.pause()
        case .ended:
            if resume && playingBeforeInterruption { session?.resume() }
            playingBeforeInterruption = false
        default: break
        }
    }

    private func loadArtwork(for track: Track) {
        guard artworkFor != track.key else { return }
        artworkFor = track.key
        artwork = nil
        guard let base = app.graph?.connection.baseUrl, let url = ImageAddress.url(base: base, image: track.imageUrl) else { return }
        let key = track.key
        Task {
            guard let (data, _) = try? await URLSession.shared.data(from: url), let image = UIImage(data: data) else { return }
            guard artworkFor == key else { return }
            artwork = NowPlaying.artwork(image)
            if let state = app.listen { update(state) }
        }
    }
}

/// Preview images may be stored by the instance (a path under /media/) or remote.
enum ImageAddress {
    static func url(base: String, image: String?) -> URL? {
        guard let image, !image.isEmpty else { return nil }
        if image.hasPrefix("/") { return URL(string: base + image) }
        guard let url = URL(string: image), url.scheme == "https" || url.scheme == "http" else { return nil }
        return url
    }
}
