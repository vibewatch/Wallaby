package com.vibewatch.wallaby.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.library.LibraryModel

/** Keeps the shared library list alive across configuration changes. */
class LibraryViewModel(api: WallabyApi) : ViewModel() {
    val library = LibraryModel(api, viewModelScope)
}
