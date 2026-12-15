package com.vibewatch.wallaby.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.vibewatch.wallaby.core.library.LibraryModel
import com.vibewatch.wallaby.core.offline.Library
import com.vibewatch.wallaby.data.LibraryOrders

/** Keeps the shared library list alive across configuration changes. */
class LibraryViewModel(library: Library, orders: LibraryOrders) : ViewModel() {
    val library = LibraryModel(viewModelScope, kept = library::keptPage, waiting = library::waitingLinks, refused = library::refusedLinks, dismissRefused = library::dismissRefusedLinks, stuck = library::stuckChange, discardStuck = library::discardStuckChange, reading = library::continueReading, savedOrder = orders::get, saveOrder = orders::set) { request -> library.entries(request.view, request.query, request.page, request.tag, request.site, request.order, request.length) }
}
