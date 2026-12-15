package com.vibewatch.wallaby.core.speech

import com.vibewatch.wallaby.core.api.WallabyException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The natural voice's speakers: English ones in Paradee's order (apps/web/lib/ondevice-tts/voices.ts),
 * then Chinese ones in Kokoro v1.1-zh's (apps/web/lib/ondevice-tts/speech-models.ts).
 */
enum class NarrationVoice(val id: String, val label: String, val accent: String, val language: String = "en") {
    Heart("af_heart", "Heart", "US English, female"),
    Puck("am_puck", "Puck", "US English, male"),
    Isabella("bf_isabella", "Isabella", "UK English, female"),
    Fable("bm_fable", "Fable", "UK English, male"),
    ChineseFemale1("zf_001", "Female 1", "Mandarin Chinese", "zh"),
    ChineseFemale2("zf_002", "Female 2", "Mandarin Chinese", "zh"),
    ChineseFemale3("zf_003", "Female 3", "Mandarin Chinese", "zh"),
    ChineseMale1("zm_009", "Male 1", "Mandarin Chinese", "zh"),
    ChineseMale2("zm_010", "Male 2", "Mandarin Chinese", "zh"),
    ChineseMale3("zm_011", "Male 3", "Mandarin Chinese", "zh");

    companion object {
        /**
         * The voice for [language] in a saved choice: one id, or one per language (`af_heart,zf_001`,
         * as [NarrationState.voicePreference] writes it); the language's first voice otherwise.
         */
        fun of(id: String?, language: String = "en"): NarrationVoice {
            val ids = id?.split(",")?.map { it.trim() }.orEmpty()
            return ids.firstNotNullOfOrNull { saved -> entries.firstOrNull { it.id == saved && it.language == language } }
                ?: entries.first { it.language == language }
        }

        /** The voices that speak [language] (`en` or `zh`), for a voice picker. */
        fun forLanguage(language: String): List<NarrationVoice> = entries.filter { it.language == language }.ifEmpty { forLanguage("en") }

        /** A saved choice as the speech plans ask for it: the English voice, then the Chinese one. */
        fun preference(id: String?): String = "${of(id, "en").id},${of(id, "zh").id}"
    }
}

val narrationSpeeds = listOf(0.8f, 1f, 1.2f, 1.5f, 2f)

/** Plays mono float PCM; [AudioTrackPlayer] on the phone, a fake in tests. */
interface PcmPlayer {
    /**
     * Plays [samples] to the end, reporting the position in milliseconds of audio; cancel to stop.
     * The position comes often, for the word highlight, only while [following] says a screen shows
     * the words; otherwise now and then, so listening with the screen off seldom wakes the phone.
     * While paused it waits without looking at the position at all.
     */
    suspend fun play(samples: FloatArray, sampleRate: Int, following: () -> Boolean, onPosition: (Long) -> Unit)
    fun pause()
    fun resume()
    fun setSpeed(speed: Float)
    /** 0 (silent) to 1; the sleep timer fades out with it. */
    fun setVolume(volume: Float)
    /** Nothing is going to play for now (stopped, finished, failed): lets the audio hardware rest. */
    fun idle() {}
    fun release()
}

/** Pages of a speech plan: an article's from the instance or the offline copy, or an audio overview's turns. */
fun interface PlanSource {
    suspend fun page(voice: String, from: Int): SpeechPlanPage
}

enum class NarrationStatus { Idle, Preparing, Playing, Paused, Finished, Failed }

data class NarrationState(
    val status: NarrationStatus = NarrationStatus.Idle,
    val paragraph: Int = 0,
    val paragraphCount: Int = 0,
    val text: String = "",
    /** The sentence being read, as offsets in [text]. The word is [Narrator.words]. */
    val sentence: IntRange? = null,
    /** The English voice. */
    val voice: NarrationVoice = NarrationVoice.Heart,
    val speed: Float = 1f,
    val message: String? = null,
    /** The API's error code behind [message], such as `unsupported_language`. */
    val errorCode: String? = null,
    /** The Chinese voice. */
    val chineseVoice: NarrationVoice = NarrationVoice.ChineseFemale1,
    /** The language of what is being read, from its plan: `en` or `zh`. */
    val language: String = "en",
    /** How much of a voice download has arrived, from 0 to 1, while the Chinese voice is first fetched. */
    val download: Float? = null,
) {
    /** The voice reading now: the one for [language]. */
    val currentVoice: NarrationVoice get() = if (language == "zh") chineseVoice else voice

    /** Both choices, as the speech plans ask for them and the apps save them. */
    val voicePreference: String get() = "${voice.id},${chineseVoice.id}"
}

/** The model a plan needs, the voice it reads with, and where to fetch the model when the app does not ship it. */
class ModelChoice(val model: String, val voice: Voice, val download: ModelDownload?)

/** How long the audio output stays ready after reading ends, for the queue's next track. */
private const val REST_AFTER_MS = 30_000L

/**
 * Reads an article aloud with the natural voice, paragraph by paragraph, highlighting each word:
 * the server plans each paragraph, [model] speaks it on the phone, [player] plays it. The next
 * paragraph is prepared while one plays. Mirrors the web reader's Listen bar.
 */
class Narrator(
    private val scope: CoroutineScope,
    private var plans: PlanSource,
    /** Loads (and, for the Chinese voice, first downloads) the model a plan needs. */
    private val model: suspend (ModelChoice) -> SpeechModel,
    private val player: PcmPlayer,
    voice: NarrationVoice = NarrationVoice.Heart,
    speed: Float = 1f,
    private val compute: CoroutineDispatcher = Dispatchers.Default,
    chineseVoice: NarrationVoice = NarrationVoice.ChineseFemale1,
    /** Bytes received and expected of a voice being downloaded ([SpeechModelFiles.downloads]). */
    downloads: StateFlow<Pair<Long, Long>?>? = null,
) {
    private val flow = MutableStateFlow(NarrationState(voice = voice, speed = speed, chineseVoice = chineseVoice))

    /**
     * The narration as it changes, for the apps' screens and media controls: by paragraph and
     * sentence, not by word, so what only shows the title or the controls isn't redrawn a few
     * times a second.
     */
    val states: StateFlow<NarrationState> get() = flow

    private val word = MutableStateFlow<IntRange?>(null)

    /** The word being spoken, as offsets in [NarrationState.text], for what highlights it. */
    val words: StateFlow<IntRange?> get() = word

    @kotlin.concurrent.Volatile private var following = true

    /**
     * Whether a screen shows the words as they're read (the app is in front). When not, the word
     * highlight isn't followed and the position is looked at only now and then.
     */
    fun setFollowing(on: Boolean) {
        following = on
        if (!on) word.value = null
    }

    init {
        if (downloads != null) scope.launch {
            downloads.collect { progress ->
                val fraction = progress?.let { (received, total) -> if (total > 0) (received.toFloat() / total).coerceIn(0f, 1f) else 0f }
                flow.update { it.copy(download = fraction) }
            }
        }
    }

    var state: NarrationState
        get() = flow.value
        private set(value) { flow.value = value }

    private var job: Job? = null
    /** Lets the audio output rest a while after reading ended, unless reading starts again first. */
    private var resting: Job? = null
    private val planned = mutableMapOf<Int, PlannedParagraph>()
    private val spoken = mutableMapOf<Int, Deferred<SpokenParagraph>>()
    private val planLock = Mutex()
    private var paragraphCount: Int? = null
    private var sampleRate = 24_000

    /** Switches to another article or overview, ready to read from paragraph [from]. */
    fun open(plans: PlanSource, from: Int = 0) {
        job?.cancel()
        job = null
        clear()
        this.plans = plans
        pauseAfterParagraph = false
        state = state.copy(status = NarrationStatus.Idle, paragraph = from, paragraphCount = 0, text = "", sentence = null, message = null, errorCode = null)
        word.value = null
    }

    /** Finishes the paragraph being read, then pauses at the start of the next one. */
    fun pauseAfterParagraph() {
        pauseAfterParagraph = true
    }

    private var pauseAfterParagraph = false

    /** Starts reading at paragraph [from]. */
    fun start(from: Int = state.paragraph) {
        job?.cancel()
        resting?.cancel()
        resting = null
        // Paragraphs skipped past are not made after all; what is already made is kept.
        spoken.entries.removeAll { (index, speech) ->
            val drop = index != from && index != from + 1 && !speech.isCompleted
            if (drop) speech.cancel()
            drop
        }
        player.setSpeed(state.speed)
        val run = scope.launch { readFrom(from) }
        job = run
    }

    fun toggle() {
        when (state.status) {
            NarrationStatus.Playing -> { player.pause(); state = state.copy(status = NarrationStatus.Paused) }
            NarrationStatus.Paused -> if (job?.isActive == true) {
                player.resume()
                state = state.copy(status = NarrationStatus.Playing)
            } else {
                // Paused between paragraphs (the sleep timer): nothing is playing, so start again.
                state = state.copy(status = NarrationStatus.Preparing)
                player.resume()
                start(state.paragraph)
            }
            NarrationStatus.Finished -> start(0)
            NarrationStatus.Idle, NarrationStatus.Failed -> start()
            // The apps show Pause while the next paragraph is being made: it pauses there.
            NarrationStatus.Preparing -> pause()
        }
    }

    fun next() {
        val count = paragraphCount ?: return
        if (state.paragraph + 1 < count) start(state.paragraph + 1)
    }

    fun previous() = start((state.paragraph - 1).coerceAtLeast(0))

    fun pause() {
        if (state.status == NarrationStatus.Playing || state.status == NarrationStatus.Preparing) {
            player.pause()
            state = state.copy(status = NarrationStatus.Paused)
        }
    }

    fun resume() {
        if (state.status != NarrationStatus.Playing) toggle()
    }

    fun setVolume(volume: Float) = player.setVolume(volume.coerceIn(0f, 1f))

    /**
     * Another voice for its language. When it is the language being read, plans and audio are
     * remade from the paragraph being read; otherwise it is kept for the next article in it.
     */
    fun setVoice(voice: NarrationVoice) {
        if (voice == state.voice || voice == state.chineseVoice) return
        val next = if (voice.language == "zh") state.copy(chineseVoice = voice) else state.copy(voice = voice)
        if (voice.language != state.language) {
            state = next
            return
        }
        job?.cancel()
        clear()
        state = next
        start(state.paragraph)
    }

    fun setSpeed(speed: Float) {
        state = state.copy(speed = speed)
        player.setSpeed(speed)
    }

    fun stop() {
        job?.cancel()
        job = null
        resting?.cancel()
        resting = null
        word.value = null
        state = state.copy(status = NarrationStatus.Idle)
        player.idle()
    }

    /**
     * Reading ended (finished, failed, or paused by the sleep timer): the audio output rests once
     * nothing has played for [REST_AFTER_MS]. Not at once, as the queue's next track usually starts
     * within seconds, and on iOS starting the audio again from the background can be refused.
     */
    private fun restSoon() {
        resting?.cancel()
        resting = scope.launch {
            delay(REST_AFTER_MS)
            player.idle()
        }
    }

    fun release() {
        stop()
        clear()
        player.release()
    }

    private fun clear() {
        spoken.values.forEach { it.cancel() }
        spoken.clear()
        planned.clear()
        paragraphCount = null
    }

    private suspend fun readFrom(from: Int) {
        var index = from
        try {
            while (true) {
                val ready = spoken[index]?.isCompleted == true
                if (!ready && state.status != NarrationStatus.Paused) {
                    word.value = null
                    state = state.copy(status = NarrationStatus.Preparing, paragraph = index, message = null, errorCode = null)
                }
                val count = paragraphCount ?: run { plan(index); paragraphCount ?: 0 }
                if (index >= count) {
                    word.value = null
                    state = state.copy(status = NarrationStatus.Finished, paragraph = (count - 1).coerceAtLeast(0), paragraphCount = count)
                    restSoon()
                    return
                }
                val paragraph = speech(index).await()
                // Prepare the next paragraph while this one plays; drop what has been read, but for
                // the last one, which Previous plays again.
                if (index + 1 < count) speech(index + 1)
                spoken.keys.filter { it < index - 1 }.forEach { spoken.remove(it) }

                state = state.copy(
                    status = if (state.status == NarrationStatus.Paused) NarrationStatus.Paused else NarrationStatus.Playing,
                    paragraph = index, paragraphCount = count, text = paragraph.text,
                    sentence = paragraph.chunks.firstOrNull(), message = null, errorCode = null,
                )
                word.value = null
                if (state.status == NarrationStatus.Paused) player.pause() else player.resume()
                player.play(paragraph.samples, paragraph.sampleRate, { following }) { at -> follow(paragraph, at) }
                index++
                if (pauseAfterParagraph) {
                    pauseAfterParagraph = false
                    player.pause()
                    word.value = null
                    state = if (index >= count) {
                        state.copy(status = NarrationStatus.Finished)
                    } else {
                        state.copy(status = NarrationStatus.Paused, paragraph = index, text = planned[index]?.text ?: state.text, sentence = null)
                    }
                    restSoon()
                    return
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            word.value = null
            state = state.copy(status = NarrationStatus.Failed, message = messageFor(error), errorCode = (error as? WallabyException)?.code)
            restSoon()
        }
    }

    private fun follow(paragraph: SpokenParagraph, atMs: Long) {
        val spoken = paragraph.words.lastOrNull { it.startMs <= atMs }
        val sentence = spoken?.let { w -> paragraph.chunks.firstOrNull { w.start in it } } ?: state.sentence
        // The position comes from the player's own thread (an IO thread on Android) while the controls
        // change the state on the main one: only the sentence is changed here, atomically, so a pause
        // or a speed set meanwhile is never written over with the state from before it.
        if (sentence != state.sentence) flow.update { if (it.sentence == sentence) it else it.copy(sentence = sentence) }
        if (following) word.value = spoken?.let { it.start until it.end }
    }

    private fun speech(index: Int): Deferred<SpokenParagraph> = spoken.getOrPut(index) {
        scope.async(compute) {
            val paragraph = plan(index)
            val choice = modelChoice ?: throw WallabyException("This article has nothing to read aloud.")
            val loaded = model(choice)
            val job = coroutineContext.job
            // A paragraph no longer wanted stops between model calls.
            val stoppable = SpeechModel { ids, voice, speed -> job.ensureActive(); loaded.synthesize(ids, voice, speed) }
            speak(stoppable, paragraph, paragraph.voice ?: choice.voice, sampleRate)
        }
    }

    private var modelChoice: ModelChoice? = null

    private suspend fun plan(index: Int): PlannedParagraph = planLock.withLock {
        planned[index]?.let { return it }
        val page = plans.page(state.voicePreference, index)
        if (page.model !in SPEECH_MODELS) throw WallabyException("Your Wallaby instance uses a different voice model. Update the app to listen.")
        paragraphCount = page.paragraphCount
        sampleRate = page.sampleRate
        modelChoice = ModelChoice(page.model, page.voice, page.download)
        page.paragraphs.forEach { planned[it.index] = it }
        state = state.copy(paragraphCount = page.paragraphCount, language = page.language)
        planned[index] ?: throw WallabyException("This article has nothing to read aloud.")
    }

    private fun messageFor(error: Exception): String = when ((error as? WallabyException)?.code) {
        "plan_required" -> "The natural voice comes with Wallaby Plus. See Plans on the web."
        "unsupported_language" -> "The natural voice speaks English and Chinese; this article is in another language."
        "unavailable" -> "The natural voice isn’t set up on your Wallaby instance."
        else -> error.message ?: "The voice could not start."
    }
}
