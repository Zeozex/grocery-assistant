import os
import subprocess
import tempfile
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from faster_whisper import WhisperModel

app = FastAPI()
MODEL_SIZE = os.getenv("WHISPER_MODEL_SIZE", "base")
_model = None

GROCERY_PROMPT = (
    "Indian English grocery shopping. Common brands: Nandini, Amul, Aashirvaad, "
    "Tata, Fortune, Britannia, Parle, Mother Dairy, Dabur, Surf Excel, Vim, Dettol. "
    "Items: milk, curd, rice, atta, dal, oil, sugar, salt, spices, fruits, vegetables. "
    "Preserve quantities, numbers, brands and pack sizes. Do not translate."
)

def get_model():
    global _model
    if _model is None:
        _model = WhisperModel(MODEL_SIZE, device="cpu", compute_type="int8")
    return _model

@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_SIZE, "loaded": _model is not None}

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
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                 "-i", str(source), "-vn", "-ac", "1", "-ar", "16000",
                 "-af", "loudnorm", str(wav)],
                capture_output=True, text=True, timeout=30, check=False,
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=504, detail="Audio conversion timed out. Try a shorter recording.")
        if converted.returncode != 0 or not wav.exists() or wav.stat().st_size < 100:
            raise HTTPException(status_code=400, detail="Audio format could not be decoded. Please record again.")

        try:
            model = get_model()
            segments, info = model.transcribe(
                str(wav),
                beam_size=5,
                vad_filter=True,
                condition_on_previous_text=False,
                initial_prompt=GROCERY_PROMPT,
            )
            text = " ".join(segment.text.strip() for segment in segments).strip()
        except Exception as exc:
            raise HTTPException(status_code=503, detail="Local speech model failed to transcribe. Please retry.") from exc

    return {"text": text, "model": f"faster-whisper-{MODEL_SIZE}", "language": info.language}
