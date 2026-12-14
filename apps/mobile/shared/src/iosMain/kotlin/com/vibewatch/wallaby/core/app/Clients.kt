package com.vibewatch.wallaby.core.app

import com.vibewatch.wallaby.core.api.AccountSignIn
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.reader.ReaderStyle
import com.vibewatch.wallaby.core.reader.ReaderTint

/** An API client with the platform's transport, for checking a connection before keeping it. */
fun wallabyApi(connection: Connection): WallabyApi = WallabyApi(connection)

/** Signing in with an account, for a token named after this phone, with the platform's transport. */
fun accountSignIn(baseUrl: String, deviceName: String): AccountSignIn = AccountSignIn(baseUrl, deviceName)

/** The reader's default style; Swift does not see Kotlin's default arguments. */
fun defaultReaderStyle(): ReaderStyle = ReaderStyle()

fun readerTint(name: String?): ReaderTint = ReaderTint.entries.firstOrNull { it.name == name } ?: ReaderTint.None
