import os
import asyncio
import subprocess
import tempfile
from pathlib import Path
from threading import Lock

import edge_tts
from fastapi import FastAPI, File, HTTPException, UploadFile, Response
from pydantic import BaseModel
from faster_whisper import WhisperModel
from starlette.concurrency import run_in_threadpool

app = FastAPI()
# "small" is more accurate than "base" for short requests and accents.
# Set WHISPER_MODEL_SIZE=base on a low-memory host if needed.
MODEL_SIZE = os.getenv("WHISPER_MODEL_SIZE", "small")
CPU_THREADS = max(1, int(os.getenv("WHISPER_CPU_THREADS", str(os.cpu_count() or 2))))
_model = None
_model_lock = Lock()
_transcription_lock = Lock()

GROCERY_PROMPT = (
    "Indian grocery shopping conversation in Indian English or Hindi. "
    "Names and words: Nandini, Amul, Aashirvaad, Tata, Fortune, Britannia, "
    "Parle, Mother Dairy, Dabur, Surf Excel, Vim, Dettol; doodh, dahi, chawal, "
    "atta, dal, tel, namak, cheeni, pyaaz, aloo, kela. "
    "Accurately preserve spoken quantities, numbers, brands, and pack sizes. "
    "Transcribe the speech as spoken; do not summarize or add words."
)

def get_model():
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                _model = WhisperModel(
                    MODEL_SIZE,
                    device="cpu",
                    compute_type="int8",
                    cpu_threads=CPU_THREADS,
                    num_workers=1,
                )
    return _model

def transcribe_file(wav_path: str):
    model = get_model()
    # Serialize inference to avoid memory spikes from simultaneous requests.
    with _transcription_lock:
        segments, info = model.transcribe(
            wav_path,
            beam_size=5,
            patience=1.5,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 350, "speech_pad_ms": 250},
            condition_on_previous_text=False,
            initial_prompt=GROCERY_PROMPT,
            temperature=[0.0, 0.2, 0.4],
            no_speech_threshold=0.6,
            log_prob_threshold=-1.0,
            compression_ratio_threshold=2.4,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()

        # Very short or quiet recordings can be removed by VAD. Retry once without VAD.
        if not text:
            segments, info = model.transcribe(
                wav_path,
                beam_size=7,
                vad_filter=False,
                condition_on_previous_text=False,
                initial_prompt=GROCERY_PROMPT,
                temperature=[0.0, 0.2, 0.4],
                no_speech_threshold=0.5,
                log_prob_threshold=-1.2,
                compression_ratio_threshold=2.6,
            )
            text = " ".join(segment.text.strip() for segment in segments).strip()
    return text, info.language

@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_SIZE, "loaded": _model is not None, "tts_provider": "edge-tts", "tts_voice": TTS_VOICE}

@app.post("/transcribe")
async def transcribe(file: UploadFile = File(...)):
    raw = await file.read()
    if len(raw) < 44:
        raise HTTPException(status_code=400, detail="Recording was empty. Please speak and try again.")
    if len(raw) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Recording is too large (10 MB maximum).")

    with tempfile.TemporaryDirectory(prefix="grocery-audio-") as temp_dir:
        source = Path(temp_dir) / "input"
        wav = Path(temp_dir) / "clean.wav"
        source.write_bytes(raw)
        try:
            converted = subprocess.run(
                [
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                    "-i", str(source), "-vn", "-ac", "1", "-ar", "16000",
                    "-af", "highpass=f=70,lowpass=f=7600,loudnorm=I=-16:TP=-1.5:LRA=11",
                    str(wav),
                ],
                capture_output=True, text=True, timeout=30, check=False,
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=504, detail="Audio conversion timed out. Try a shorter recording.")
        if converted.returncode != 0 or not wav.exists() or wav.stat().st_size < 100:
            raise HTTPException(status_code=400, detail="Audio format could not be decoded. Please record again.")

        try:
            text, language = await run_in_threadpool(transcribe_file, str(wav))
        except Exception as exc:
            # Keep internal details out of the public response, but log for Render diagnostics.
            print(f"Local Whisper transcription error: {type(exc).__name__}: {exc}", flush=True)
            raise HTTPException(status_code=503, detail="Local speech model failed. Check service logs and retry.") from exc

    return {"text": text, "model": f"faster-whisper-{MODEL_SIZE}", "language": language}


TTS_VOICE = "en-GB-RyanNeural"

class SpeechRequest(BaseModel):
    text: str

@app.post("/synthesize")
async def synthesize(request: SpeechRequest):
    text = request.text.strip()[:1200]
    if not text:
        raise HTTPException(status_code=400, detail="Text to speak is required.")
    try:
        communicate = edge_tts.Communicate(text, TTS_VOICE)
        with tempfile.TemporaryDirectory(prefix="grocery-tts-") as temp_dir:
            audio_path = Path(temp_dir) / "speech.mp3"
            await communicate.save(str(audio_path))
            audio = audio_path.read_bytes()
        return Response(content=audio, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})
    except Exception as exc:
        print(f"Edge TTS synthesis error: {type(exc).__name__}: {exc}", flush=True)
        raise HTTPException(status_code=502, detail="Edge TTS could not generate speech right now.") from exc
