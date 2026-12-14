package com.vibewatch.wallaby.speech

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OnnxGraphTest {
    // ModelProto { ir_version: 8 (field 1), graph (field 7): GraphProto { name: "g" (field 2) }, opset (field 8) }
    private val model = byteArrayOf(0x08, 0x08, 0x3a, 0x03, 0x12, 0x01, 'g'.code.toByte(), 0x42, 0x02, 0x08, 0x11)

    @Test fun `adds the output to the graph and keeps the rest of the model`() {
        val patched = OnnxGraph.withOutput(model, "/Clip_output_0")
        val text = String(patched, Charsets.ISO_8859_1)
        assertTrue(text.contains("/Clip_output_0"))
        assertArrayEquals(model.copyOfRange(0, 2), patched.copyOfRange(0, 2))
        assertArrayEquals(model.copyOfRange(7, 11), patched.copyOfRange(patched.size - 4, patched.size))
        // The graph's length grew by exactly the new output field.
        assertEquals(patched.size - model.size, patched[3] - model[3])
    }

    @Test fun `leaves a model that already has the output alone`() {
        val patched = OnnxGraph.withOutput(model, "/Clip_output_0")
        assertArrayEquals(patched, OnnxGraph.withOutput(patched, "/Clip_output_0"))
    }

    @Test(expected = IllegalArgumentException::class) fun `refuses bytes without a graph`() {
        OnnxGraph.withOutput(byteArrayOf(0x08, 0x08), "/Clip_output_0")
    }
}
