package com.vibewatch.wallaby.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.vibewatch.wallaby.core.library.LibraryModel
import com.vibewatch.wallaby.core.offline.Library

/** Keeps the shared library list alive across configuration changes. */
class LibraryViewModel(library: Library) : ViewModel() {
    val library = LibraryModel(viewModelScope, kept = library::keptPage, waiting = library::waitingLinks) { view, query, page, tag, site -> library.entries(view, query, page, tag, site) }
}
