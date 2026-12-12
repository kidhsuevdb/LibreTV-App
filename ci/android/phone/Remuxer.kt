package com.libretv.app

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer

/**
 * TS → MP4 只转封装、不重新编码。输入是 Rust 拼好的 .ts，输出是单文件 MP4。
 * 通过 filesDir 下 remux 目录的 job.json 接收任务；done/cancel/progress 一律写在
 * job 所在目录，不再依赖外部传入的 home（3.7.0 两端口径不一致会静默卡死）。
 */
object Remuxer {
    @JvmStatic
    fun run(jobFile: File) {
        val dir = jobFile.parentFile
        val id = try {
            JSONObject(jobFile.readText()).optString("id", jobFile.name.removeSuffix(".job.json"))
        } catch (_: Throwable) {
            jobFile.name.removeSuffix(".job.json")
        }
        val result = JSONObject()
        try {
            val job = JSONObject(jobFile.readText())
            val ts = job.getString("ts")
            val mp4 = job.getString("mp4")
            val dur = remux(ts, mp4, id, dir)
            result.put("ok", true)
            result.put("path", mp4)
            result.put("duration", dur)
        } catch (t: Throwable) {
            result.put("ok", false)
            result.put("error", t.message ?: t.javaClass.simpleName)
        } finally {
            try {
                File(dir, "$id.done.json").writeText(result.toString())
            } catch (_: Throwable) {
            }
            try {
                jobFile.delete()
            } catch (_: Throwable) {
            }
        }
    }

    private fun remux(tsPath: String, outPath: String, id: String, dir: File?): Double {
        val out = File(outPath)
        val parent = out.parentFile ?: throw IllegalStateException("输出目录不存在")
        parent.mkdirs()
        val tmp = File(parent, out.name + ".part")
        if (tmp.exists()) tmp.delete()

        val extractor = MediaExtractor()
        var muxer: MediaMuxer? = null
        try {
            extractor.setDataSource(tsPath)
            val m = MediaMuxer(tmp.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            muxer = m
            val map = HashMap<Int, Int>()
            var hasVideo = false
            var durationUs = 0L
            for (i in 0 until extractor.trackCount) {
                val fmt = extractor.getTrackFormat(i)
                val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
                if (!mime.startsWith("video/") && !mime.startsWith("audio/")) continue
                extractor.selectTrack(i)
                map[i] = m.addTrack(fmt)
                if (mime.startsWith("video/")) {
                    hasVideo = true
                    if (fmt.containsKey(MediaFormat.KEY_DURATION)) {
                        durationUs = maxOf(durationUs, fmt.getLong(MediaFormat.KEY_DURATION))
                    }
                    if (fmt.containsKey(MediaFormat.KEY_ROTATION)) {
                        try {
                            m.setOrientationHint(fmt.getInteger(MediaFormat.KEY_ROTATION))
                        } catch (_: Throwable) {
                        }
                    }
                }
            }
            if (!hasVideo) throw IllegalStateException("这个流里没有视频轨")
            if (map.isEmpty()) throw IllegalStateException("没有可封装的轨道")

            val buf = ByteBuffer.allocateDirect(4 * 1024 * 1024)
            val info = MediaCodec.BufferInfo()
            val cancel = File(dir, "$id.cancel")
            var baseUs = Long.MIN_VALUE
            var maxPts = 0L
            var n = 0
            val progress = File(dir, "$id.progress")
            var lastReport = 0L

            m.start()
            while (true) {
                if (++n % 120 == 0) {
                    if (cancel.exists()) throw IllegalStateException("已取消")
                    val now = System.currentTimeMillis()
                    if (now - lastReport > 1500) {
                        lastReport = now
                        try {
                            val pct = if (durationUs > 0) (maxPts * 100 / durationUs).coerceIn(0L, 100L) else 0L
                            progress.writeText(pct.toString())
                        } catch (_: Throwable) {
                        }
                    }
                }
                val size = extractor.readSampleData(buf, 0)
                if (size < 0) break
                val src = extractor.sampleTrackIndex
                val dst = map[src] ?: continue
                var pts = extractor.sampleTime
                if (baseUs == Long.MIN_VALUE) baseUs = pts
                pts -= baseUs
                if (pts < 0) pts = 0
                buf.position(0)
                buf.limit(size)
                info.set(
                    0,
                    size,
                    pts,
                    if ((extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0)
                        MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                )
                m.writeSampleData(dst, buf, info)
                maxPts = maxOf(maxPts, pts)
                extractor.advance()
            }
            m.stop()
            m.release()
            muxer = null
            try {
                progress.delete()
            } catch (_: Throwable) {
            }
            try {
                cancel.delete()
            } catch (_: Throwable) {
            }
            if (out.exists()) out.delete()
            if (!tmp.renameTo(out)) throw IllegalStateException("MP4 落盘失败")
            return if (maxPts > 0) maxPts / 1_000_000.0 else durationUs / 1_000_000.0
        } catch (t: Throwable) {
            try {
                muxer?.release()
            } catch (_: Throwable) {
            }
            try {
                tmp.delete()
            } catch (_: Throwable) {
            }
            throw t
        } finally {
            try {
                extractor.release()
            } catch (_: Throwable) {
            }
        }
    }
}
