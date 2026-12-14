package com.vibewatch.wallaby.scan

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Reads the text in a photo of a page, on the phone (ML Kit's bundled Latin-script model: no
 * download, nothing sent anywhere). Blocks become paragraphs separated by a blank line; the lines
 * of a block keep their breaks, which the instance joins, mending words hyphenated across them.
 */
object TextScan {
    suspend fun read(bitmap: Bitmap): String = read(InputImage.fromBitmap(bitmap, 0))

    suspend fun read(context: Context, photo: Uri): String = read(InputImage.fromFilePath(context, photo))

    private suspend fun read(image: InputImage): String {
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        try {
            val text = suspendCancellableCoroutine<Text> { done ->
                recognizer.process(image)
                    .addOnSuccessListener { done.resume(it) }
                    .addOnFailureListener { done.resumeWithException(it) }
            }
            return text.textBlocks.joinToString("\n\n") { block -> block.lines.joinToString("\n") { it.text } }
        } finally {
            recognizer.close()
        }
    }
}
