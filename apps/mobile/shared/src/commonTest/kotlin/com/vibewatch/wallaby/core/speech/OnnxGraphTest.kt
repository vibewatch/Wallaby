package com.vibewatch.wallaby.core.speech

import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlin.test.Test

class OnnxGraphTest {
    // ModelProto { ir_version: 8 (field 1), graph (field 7): GraphProto { name: "g" (field 2) }, opset (field 8) }
    private val model = byteArrayOf(0x08, 0x08, 0x3a, 0x03, 0x12, 0x01, 'g'.code.toByte(), 0x42, 0x02, 0x08, 0x11)

    @Test fun addsTheOutputToTheGraphAndKeepsTheRestOfTheModel() {
        val patched = OnnxGraph.withOutput(model, "/Clip_output_0")
        val text = patched.map { (it.toInt() and 0xff).toChar() }.joinToString("")
        assertTrue(text.contains("/Clip_output_0"))
        assertContentEquals(model.copyOfRange(0, 2), patched.copyOfRange(0, 2))
        assertContentEquals(model.copyOfRange(7, 11), patched.copyOfRange(patched.size - 4, patched.size))
        // The graph's length grew by exactly the new output field.
        assertEquals(patched.size - model.size, patched[3] - model[3])
    }

    @Test fun leavesAModelThatAlreadyHasTheOutputAlone() {
        val patched = OnnxGraph.withOutput(model, "/Clip_output_0")
        assertContentEquals(patched, OnnxGraph.withOutput(patched, "/Clip_output_0"))
    }

    @Test fun refusesBytesWithoutAGraph() {
        assertFailsWith<IllegalArgumentException> {
            OnnxGraph.withOutput(byteArrayOf(0x08, 0x08), "/Clip_output_0")
        }
    }
}
