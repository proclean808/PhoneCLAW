// PlatFormula.ONE — Voice capture foreground service (native side).
// SOURCE ONLY — not compiled in the preview app.
//
// Streams `SpeechRecognizer` output to the JS control-plane while the app
// is not foreground. Requests RECORD_AUDIO / FOREGROUND_SERVICE_MICROPHONE
// permissions at install time; the JS layer requests runtime permission
// before starting this service.

package one.platformula.native.voice

import android.app.Notification
import android.app.Service
import android.content.Intent
import android.os.Bundle
import android.os.IBinder
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

class VoiceCaptureForegroundService : Service() {

  private var recognizer: SpeechRecognizer? = null

  override fun onCreate() {
    super.onCreate()
    startForeground(NOTIF_ID, buildNotif())
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    startRecognition()
    return START_STICKY
  }

  private fun startRecognition() {
    val r = SpeechRecognizer.createSpeechRecognizer(this)
    recognizer = r
    r.setRecognitionListener(object : RecognitionListener {
      override fun onReadyForSpeech(params: Bundle?) {}
      override fun onBeginningOfSpeech() {}
      override fun onRmsChanged(rmsdB: Float) {}
      override fun onBufferReceived(buffer: ByteArray?) {}
      override fun onEndOfSpeech() {}
      override fun onError(error: Int) { publish("", isFinal = true, error = error) }
      override fun onResults(results: Bundle?) {
        val txt = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
        publish(txt, isFinal = true, error = null)
      }
      override fun onPartialResults(results: Bundle?) {
        val txt = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
        publish(txt, isFinal = false, error = null)
      }
      override fun onEvent(eventType: Int, params: Bundle?) {}
    })
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    }
    r.startListening(intent)
  }

  private fun publish(transcript: String, isFinal: Boolean, error: Int?) {
    // Post to the JS layer via bound service or loopback HTTP.
    // Body: { "transcript": "...", "final": true, "error": null }
    TranscriptSink.publish(transcript, isFinal, error)
  }

  override fun onDestroy() {
    recognizer?.destroy()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun buildNotif(): Notification = TODO()

  companion object { const val NOTIF_ID = 8802 }
}

object TranscriptSink { fun publish(t: String, final: Boolean, err: Int?) = TODO() }
