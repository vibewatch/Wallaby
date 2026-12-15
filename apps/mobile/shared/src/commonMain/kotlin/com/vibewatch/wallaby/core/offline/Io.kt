package com.vibewatch.wallaby.core.offline

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO

/** Where the offline store's file reads, writes and decryption run: never the main thread. */
internal val storeDispatcher: CoroutineDispatcher = Dispatchers.IO
