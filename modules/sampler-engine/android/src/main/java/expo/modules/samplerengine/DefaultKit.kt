package expo.modules.samplerengine

import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin
import kotlin.random.Random

/** Synthesised starter kit so the pads make sound before any samples are loaded. */
object DefaultKit {
  private const val SR = 48_000

  data class Sound(val name: String, val audio: DecodedAudio)

  fun build(): List<Sound> = listOf(
    Sound("Kick", kick()),
    Sound("Snare", snare()),
    Sound("Hat", hat(0.06f)),
    Sound("Open Hat", hat(0.35f)),
    Sound("Clap", clap()),
    Sound("Low Tom", tom(110f)),
    Sound("Hi Tom", tom(180f)),
    Sound("Rim", rim()),
  )

  private fun render(seconds: Float, fn: (t: Float, i: Int) -> Float): DecodedAudio {
    val n = (seconds * SR).toInt()
    val out = FloatArray(n * 2)
    for (i in 0 until n) {
      val v = fn(i.toFloat() / SR, i).coerceIn(-1f, 1f)
      out[i * 2] = v
      out[i * 2 + 1] = v
    }
    return DecodedAudio(out, SR)
  }

  private fun kick(): DecodedAudio {
    var phase = 0.0
    return render(0.5f) { t, _ ->
      val freq = 45.0 + 110.0 * exp(-t * 30.0)
      phase += 2 * PI * freq / SR
      (sin(phase) * exp(-t * 7.0) * 0.95).toFloat()
    }
  }

  private fun snare(): DecodedAudio {
    val rnd = Random(1)
    return render(0.3f) { t, _ ->
      val tone = sin(2 * PI * 190 * t) * exp(-t * 25.0) * 0.5
      val noise = (rnd.nextFloat() * 2 - 1) * exp(-t * 14.0) * 0.6
      (tone + noise).toFloat()
    }
  }

  private fun hat(decay: Float): DecodedAudio {
    val rnd = Random(2)
    var prev = 0f
    return render(decay * 3) { t, _ ->
      val n = rnd.nextFloat() * 2 - 1
      val hp = n - prev  // crude high-pass
      prev = n
      (hp * exp(-t / decay) * 0.35).toFloat()
    }
  }

  private fun clap(): DecodedAudio {
    val rnd = Random(3)
    return render(0.35f) { t, _ ->
      val bursts = listOf(0f, 0.011f, 0.022f)
      var env = 0.0
      for (b in bursts) if (t >= b) env += exp(-(t - b) * 90.0) * 0.6
      env += if (t > 0.03f) exp(-(t - 0.03) * 12.0) * 0.5 else 0.0
      ((rnd.nextFloat() * 2 - 1) * env).toFloat()
    }
  }

  private fun tom(freq: Float): DecodedAudio {
    var phase = 0.0
    return render(0.45f) { t, _ ->
      val f = freq * (1 + 0.5 * exp(-t * 20.0))
      phase += 2 * PI * f / SR
      (sin(phase) * exp(-t * 8.0) * 0.8).toFloat()
    }
  }

  private fun rim(): DecodedAudio = render(0.08f) { t, _ ->
    ((sin(2 * PI * 1700 * t) * 0.6 + sin(2 * PI * 820 * t) * 0.4) * exp(-t * 70.0)).toFloat()
  }
}
