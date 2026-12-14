package com.vibewatch.wallaby.core.library

import com.vibewatch.wallaby.core.api.LibraryTag

/** Tag labels as the apps edit them: tidied, without repeats, and suggested as the reader types. */
object Tags {
    /** The same tag to the instance, which tells tags apart by a lowercased slug. */
    fun same(a: String, b: String): Boolean = key(a) == key(b)

    /** Trimmed labels with inner spaces collapsed and commas removed (they separate tags), without empties or repeats, at most 50. */
    fun normalize(labels: List<String>): List<String> {
        val seen = mutableSetOf<String>()
        return labels.map { it.replace(",", " ").trim().replace(Regex("\\s+"), " ").take(MAX_LENGTH) }
            .filter { it.isNotEmpty() && seen.add(key(it)) }
            .take(MAX_TAGS)
    }

    /** Labels typed as one line, comma separated. */
    fun parse(text: String): List<String> = normalize(text.split(","))

    /**
     * Tags to offer while the reader types [typed]: ones not already [chosen], those starting with
     * it first, then those containing it, each most used first.
     */
    fun suggestions(all: List<LibraryTag>, typed: String, chosen: List<String>, limit: Int = 12): List<LibraryTag> {
        val needle = typed.trim().lowercase()
        return all.asSequence()
            .filter { tag -> chosen.none { same(it, tag.label) } }
            .filter { needle.isEmpty() || needle in it.label.lowercase() }
            .sortedWith(compareBy<LibraryTag> { if (needle.isNotEmpty() && it.label.lowercase().startsWith(needle)) 0 else 1 }.thenByDescending { it.entryCount }.thenBy { it.label.lowercase() })
            .take(limit)
            .toList()
    }

    /** Adds [label] to [chosen], unless it is there already. */
    fun add(chosen: List<String>, label: String): List<String> = normalize(chosen + label)

    fun remove(chosen: List<String>, label: String): List<String> = chosen.filterNot { same(it, label) }

    private fun key(label: String) = label.trim().replace(Regex("\\s+"), " ").lowercase()

    private const val MAX_TAGS = 50
    private const val MAX_LENGTH = 120
}
