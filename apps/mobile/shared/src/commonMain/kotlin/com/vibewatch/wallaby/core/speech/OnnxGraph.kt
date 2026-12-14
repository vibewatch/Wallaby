package com.vibewatch.wallaby.core.speech

/**
 * Exposes an internal tensor of an ONNX model as a graph output by editing its protobuf, without
 * touching the weights. Paradee-8M computes each token's duration (`/Clip_output_0`) but does not
 * return it; word highlighting needs it. A port of the output half of `patchOnnxGraphOutput` in
 * apps/web/lib/ondevice-tts/paradee.ts (the rest rewrites nodes for WebGPU, which the apps do
 * not use).
 */
object OnnxGraph {
    private const val MODEL_GRAPH = 7
    private const val GRAPH_OUTPUT = 12
    private const val VALUE_INFO_NAME = 1

    /** The model with [name] added to the graph's outputs as a float tensor; unchanged when it already is one. */
    fun withOutput(model: ByteArray, name: String): ByteArray {
        var offset = 0
        while (offset < model.size) {
            val fieldStart = offset
            val key = readVarint(model, offset)
            offset = key.next
            val field = (key.value ushr 3).toInt()
            when ((key.value and 7).toInt()) {
                0 -> offset = readVarint(model, offset).next
                1 -> offset += 8
                5 -> offset += 4
                2 -> {
                    val length = readVarint(model, offset)
                    val start = length.next
                    val end = start + length.value.toInt()
                    require(end <= model.size) { "Corrupt length-delimited field in the ONNX model" }
                    if (field == MODEL_GRAPH) {
                        val graph = model.copyOfRange(start, end)
                        if (hasOutput(graph, name)) return model
                        return model.copyOfRange(0, fieldStart) + lengthDelimited(MODEL_GRAPH, graph + outputField(name)) + model.copyOfRange(end, model.size)
                    }
                    offset = end
                }
                else -> throw IllegalArgumentException("Unsupported wire type in the ONNX model")
            }
        }
        throw IllegalArgumentException("No graph in the ONNX model")
    }

    private fun hasOutput(graph: ByteArray, name: String): Boolean {
        var offset = 0
        while (offset < graph.size) {
            val key = readVarint(graph, offset)
            offset = key.next
            when ((key.value and 7).toInt()) {
                0 -> offset = readVarint(graph, offset).next
                1 -> offset += 8
                5 -> offset += 4
                2 -> {
                    val length = readVarint(graph, offset)
                    val end = length.next + length.value.toInt()
                    if ((key.value ushr 3).toInt() == GRAPH_OUTPUT && stringField(graph, length.next, end, VALUE_INFO_NAME) == name) return true
                    offset = end
                }
                else -> return false
            }
        }
        return false
    }

    private fun stringField(bytes: ByteArray, from: Int, to: Int, wanted: Int): String? {
        var offset = from
        while (offset < to) {
            val key = readVarint(bytes, offset)
            offset = key.next
            when ((key.value and 7).toInt()) {
                0 -> offset = readVarint(bytes, offset).next
                1 -> offset += 8
                5 -> offset += 4
                2 -> {
                    val length = readVarint(bytes, offset)
                    val end = length.next + length.value.toInt()
                    if ((key.value ushr 3).toInt() == wanted) return bytes.decodeToString(length.next, length.next + length.value.toInt())
                    offset = end
                }
                else -> return null
            }
        }
        return null
    }

    /** `GraphProto.output`: ValueInfoProto { name, type: TypeProto { tensor_type { elem_type: FLOAT } } }. */
    private fun outputField(name: String): ByteArray {
        val tensorType = lengthDelimited(1, byteArrayOf(0x08, 0x01))
        val valueInfo = lengthDelimited(VALUE_INFO_NAME, name.encodeToByteArray()) + lengthDelimited(2, tensorType)
        return lengthDelimited(GRAPH_OUTPUT, valueInfo)
    }

    private fun lengthDelimited(field: Int, payload: ByteArray): ByteArray =
        varint((field.toLong() shl 3) or 2) + varint(payload.size.toLong()) + payload

    private fun varint(value: Long): ByteArray {
        val out = ArrayList<Byte>(10)
        var rest = value
        while (rest > 0x7f) {
            out += ((rest and 0x7f) or 0x80).toByte()
            rest = rest ushr 7
        }
        out += rest.toByte()
        return out.toByteArray()
    }

    private class Varint(val value: Long, val next: Int)

    private fun readVarint(bytes: ByteArray, from: Int): Varint {
        var value = 0L
        var shift = 0
        var index = from
        while (index < bytes.size) {
            val byte = bytes[index++].toInt() and 0xff
            value = value or ((byte and 0x7f).toLong() shl shift)
            if (byte < 0x80) return Varint(value, index)
            shift += 7
            require(shift < 64) { "Varint too long in the ONNX model" }
        }
        throw IllegalArgumentException("Truncated varint in the ONNX model")
    }
}
