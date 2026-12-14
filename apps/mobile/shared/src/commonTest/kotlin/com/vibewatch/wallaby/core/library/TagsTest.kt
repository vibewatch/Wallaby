package com.vibewatch.wallaby.core.library

import com.vibewatch.wallaby.core.api.LibraryTag
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class TagsTest {
    @Test fun tidiesLabelsAndDropsRepeatsTheInstanceWouldMerge() {
        assertEquals(listOf("Climate", "long reads", "a b"), Tags.normalize(listOf(" Climate ", "climate", "long   reads", "", "a,b", "LONG READS")))
        assertEquals(listOf("one", "two"), Tags.parse("one, two ,, One"))
        assertEquals(50, Tags.normalize((1..60).map { "t$it" }).size)
    }

    @Test fun suggestsTagsStartingWithWhatWasTypedFirstThenMostUsed() {
        val all = listOf(LibraryTag(label = "science", entryCount = 3), LibraryTag(label = "neuroscience", entryCount = 9), LibraryTag(label = "news", entryCount = 20), LibraryTag(label = "Scifi", entryCount = 1))
        assertEquals(listOf("science", "Scifi", "neuroscience"), Tags.suggestions(all, "sc", chosen = emptyList()).map { it.label })
        assertEquals(listOf("news", "neuroscience", "Scifi"), Tags.suggestions(all, "", chosen = listOf("SCIENCE")).map { it.label })
    }

    @Test fun addsAndRemovesWithoutCaringAboutCase() {
        assertEquals(listOf("Climate"), Tags.add(listOf("Climate"), "climate"))
        assertEquals(listOf("Climate", "ocean"), Tags.add(listOf("Climate"), " ocean "))
        assertTrue(Tags.remove(listOf("Climate"), "CLIMATE").isEmpty())
    }
}
