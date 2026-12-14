@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.vibewatch.wallaby.core.platform

import kotlinx.cinterop.CPointer
import kotlinx.cinterop.FloatVar
import kotlinx.cinterop.LongVar
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import platform.Foundation.NSData
import platform.Foundation.create
import platform.posix.memcpy

/**
 * Bulk copies between Kotlin arrays and the native memory Swift hands over, so samples and token
 * ids cross the language boundary in one copy instead of one call per element.
 */
object NativeBytes {
    fun data(bytes: ByteArray): NSData = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.convert()) }

    fun bytes(data: NSData): ByteArray = ByteArray(data.length.toInt()).also { array ->
        if (array.isNotEmpty()) array.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
    }

    fun longData(values: LongArray): NSData = values.usePinned { NSData.create(bytes = it.addressOf(0), length = (values.size * Long.SIZE_BYTES).convert()) }

    fun floatData(values: FloatArray): NSData = values.usePinned { NSData.create(bytes = it.addressOf(0), length = (values.size * Float.SIZE_BYTES).convert()) }

    fun floats(data: NSData): FloatArray = FloatArray(data.length.toInt() / Float.SIZE_BYTES).also { array ->
        if (array.isNotEmpty()) array.usePinned { memcpy(it.addressOf(0), data.bytes, (array.size * Float.SIZE_BYTES).convert()) }
    }

    fun copyFloats(source: FloatArray, destination: CPointer<FloatVar>) {
        if (source.isNotEmpty()) source.usePinned { memcpy(destination, it.addressOf(0), (source.size * Float.SIZE_BYTES).convert()) }
    }

    fun floats(source: CPointer<FloatVar>, count: Int): FloatArray = FloatArray(count).also { array ->
        if (count > 0) array.usePinned { memcpy(it.addressOf(0), source, (count * Float.SIZE_BYTES).convert()) }
    }

    fun copyLongs(source: LongArray, destination: CPointer<LongVar>) {
        if (source.isNotEmpty()) source.usePinned { memcpy(destination, it.addressOf(0), (source.size * Long.SIZE_BYTES).convert()) }
    }
}
