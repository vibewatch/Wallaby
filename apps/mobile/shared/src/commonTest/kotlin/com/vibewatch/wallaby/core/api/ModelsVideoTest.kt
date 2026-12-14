package com.vibewatch.wallaby.core.api

import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals

class ModelsVideoTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun labelsAVideoByItsLengthAndAnArticleByItsReadingTime() {
        val video = json.decodeFromString(Entry.serializer(), """{"id":"1","url":"https://www.youtube.com/watch?v=x","readingTime":9,"video":{"id":"x","seconds":3729}}""")
        assertEquals(EntryVideo("x", 3729), video.video)
        assertEquals("1:02:09 video", video.lengthLabel)
        assertEquals("4:05 video", video.copy(video = EntryVideo("x", 245)).lengthLabel)
        assertEquals("Video", video.copy(video = EntryVideo("x")).lengthLabel)
        assertEquals("9 min read", video.copy(video = null).lengthLabel)
        assertEquals(null, json.decodeFromString(Entry.serializer(), """{"id":"2","url":"u","video":null}""").lengthLabel)
    }
}
