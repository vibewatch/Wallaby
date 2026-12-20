package com.vibewatch.wallaby.ui

import androidx.lifecycle.ViewModel
import com.vibewatch.wallaby.core.library.LibraryModel
import com.vibewatch.wallaby.core.offline.Library
import com.vibewatch.wallaby.data.LibraryOrders
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

/** Keeps the shared library list alive across configuration changes. */
class LibraryViewModel(library: Library, orders: LibraryOrders, graphScope: CoroutineScope) : ViewModel() {
    private val scope = CoroutineScope(graphScope.coroutineContext + SupervisorJob(graphScope.coroutineContext[Job]))
    val library = LibraryModel(scope, kept = library::keptPage, waiting = library::waitingLinks, refused = library::refusedLinks, dismissRefused = library::dismissRefusedLinks, stuck = library::stuckChange, discardStuck = library::discardStuckChange, reading = library::continueReading, savedOrder = orders::get, saveOrder = orders::set) { request -> library.entries(request.view, request.query, request.page, request.tag, request.site, request.order, request.length) }

    override fun onCleared() {
        scope.cancel()
    }
}
