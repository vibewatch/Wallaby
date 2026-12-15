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
    /// What the lock screen shows now: it is written again only when this changes, not for every
    /// sentence the voice reads (each write is a call into the system's media service).
    private var shown: Shown?
    /// Whether the audio session is let go, after the voice stopped or finished.
    private var released = true
    /// Letting the session go a while after an article finished or failed, unless the queue's next
    /// one starts first: starting audio again from the background (locked, CarPlay) can be refused.
    private var releasing: Task<Void, Never>?

    private struct Shown: Equatable {
        let key: String
        let title: String
        let artist: String
        let playing: Bool
        let speed: Float
        let paragraph: Int32
        let count: Int32
        let artwork: Bool
    }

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
        shown = nil
        releaseSession()
    }

    private func releaseSession() {
        releasing?.cancel()
        releasing = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        released = true
    }

    func update(_ state: ListenState) {
        let narration = state.narration
        let playing = narration.status == .playing || narration.status == .preparing
        if playing {
            releasing?.cancel()
            releasing = nil
            if !wasPlaying || released {
                try? AVAudioSession.sharedInstance().setActive(true)
                released = false
            }
        }
        wasPlaying = playing
        // Stopped: nothing will play until the reader asks, so the audio session is let go at once,
        // letting the hardware rest and other apps' audio resume. Finished or failed (or between two
        // queued articles, while the next one is made): after the same while the voice's engine
        // waits, so the next article starts in a session that is still active.
        let over = narration.status == .idle || narration.status == .finished || narration.status == .failed
        if over && !released {
            if state.track == nil {
                releaseSession()
            } else if releasing == nil {
                releasing = Task { [weak self] in
                    try? await Task.sleep(nanoseconds: 30_000_000_000)
                    if Task.isCancelled { return }
                    self?.releaseSession()
                }
            }
        }
        guard let track = state.track, state.active else {
            if shown != nil || MPNowPlayingInfoCenter.default().nowPlayingInfo != nil {
                MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
                MPNowPlayingInfoCenter.default().playbackState = .stopped
            }
            shown = nil
            return
        }
        let artist = [track.subtitle, narration.paragraphCount > 0 ? "Paragraph \(narration.paragraph + 1) of \(narration.paragraphCount)" : nil]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        let hasArtwork = artwork != nil && artworkFor == track.key
        let now = Shown(key: track.key, title: track.title, artist: artist, playing: playing, speed: narration.speed,
                        paragraph: narration.paragraph, count: narration.paragraphCount, artwork: hasArtwork)
        if now != shown {
            shown = now
            var info: [String: Any] = [
                MPMediaItemPropertyTitle: track.title,
                MPMediaItemPropertyArtist: artist,
                MPNowPlayingInfoPropertyPlaybackRate: playing ? Double(narration.speed) : 0,
                MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
                MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            ]
            if narration.paragraphCount > 0 {
                info[MPNowPlayingInfoPropertyChapterNumber] = Int(narration.paragraph)
                info[MPNowPlayingInfoPropertyChapterCount] = Int(narration.paragraphCount)
            }
            if hasArtwork, let artwork { info[MPMediaItemPropertyArtwork] = artwork }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
        }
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
        guard let base = app.graph?.connection.baseUrl, let url = ImageAddress.url(base: base, image: track.imageUrl, width: 640) else { return }
        let key = track.key
        Task {
            // Decoded at the size the lock screen and CarPlay show, not the picture's own.
            guard let image = await Thumbnails.load(url, fill: 600) else { return }
            guard artworkFor == key else { return }
            artwork = NowPlaying.artwork(image)
            if let state = app.listen { update(state) }
        }
    }
}

/// Preview images may be stored by the instance (a path under /media/) or remote. Stored ones are
/// asked for as a thumbnail [width] pixels wide (160, 320 or 640), a fraction of the original's
/// bytes to download and decode.
enum ImageAddress {
    static func url(base: String, image: String?, width: Int = 320) -> URL? {
        guard let image, !image.isEmpty else { return nil }
        if image.hasPrefix("/") { return URL(string: thumbnail(base + image, stored: image.hasPrefix("/media/"), width: width)) }
        guard let url = URL(string: image), url.scheme == "https" || url.scheme == "http" else { return nil }
        let base = base.hasSuffix("/") ? String(base.dropLast()) : base
        return URL(string: thumbnail(image, stored: image.hasPrefix(base + "/media/"), width: width))
    }

    private static func thumbnail(_ address: String, stored: Bool, width: Int) -> String {
        guard stored, let components = URLComponents(string: address),
              !(components.queryItems ?? []).contains(where: { $0.name == "w" }) else { return address }
        return address + (components.query == nil ? "?" : "&") + "w=\(width)"
    }
}
