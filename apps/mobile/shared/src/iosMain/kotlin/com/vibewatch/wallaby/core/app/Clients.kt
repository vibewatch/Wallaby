package com.vibewatch.wallaby.core.app

import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.reader.ReaderStyle
import com.vibewatch.wallaby.core.reader.ReaderTint

/** An API client with the platform's transport, for checking a connection before keeping it. */
fun wallabyApi(connection: Connection): WallabyApi = WallabyApi(connection)

/** The reader's default style; Swift does not see Kotlin's default arguments. */
fun defaultReaderStyle(): ReaderStyle = ReaderStyle()

fun readerTint(name: String?): ReaderTint = ReaderTint.entries.firstOrNull { it.name == name } ?: ReaderTint.None
