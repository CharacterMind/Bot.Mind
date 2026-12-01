"""CPU-only Chatterbox Nano voice API. Requires adequate RAM and a voice reference."""
import io
import hmac
import tempfile
import os
import threading
from pathlib import Path

import torch
import torchaudio
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import Response
from chatterbox.tts_turbo import ChatterboxTurboTTS

app = FastAPI(title="Bot.Mind Chatterbox Nano")
model = None
lock = threading.Lock()
reference_path = Path(os.environ.get("NANO_REFERENCE_WAV", "/tmp/poppy_reference.wav"))
api_key = os.environ.get("NANO_API_KEY", "")

def authorize(key: str | None):
    if not api_key or not hmac.compare_digest(key or '', api_key):
        raise HTTPException(status_code=401, detail="Missing or invalid API key")

@app.get("/health")
def health():
    return {"running": True, "model_loaded": model is not None, "reference_ready": reference_path.is_file()}

@app.post("/reference")
async def set_reference(file: UploadFile = File(...), x_api_key: str | None = Header(default=None)):
    authorize(x_api_key)
    data = await file.read()
    if not data or len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Provide a WAV file smaller than 15 MB")
    reference_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        audio, rate = torchaudio.load(io.BytesIO(data))
        if audio.numel() == 0 or rate <= 0:
            raise ValueError("Empty recording")
        audio = audio.mean(dim=0, keepdim=True)
        audio = audio[:, :rate * 15]
        with lock:
            with tempfile.NamedTemporaryFile(dir=reference_path.parent, suffix=".wav", delete=False) as tmp:
                temp_path = Path(tmp.name)
            try:
                torchaudio.save(str(temp_path), audio, rate, format="wav")
                temp_path.replace(reference_path)
            finally:
                temp_path.unlink(missing_ok=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid or unreadable WAV recording") from exc
    return {"reference_ready": True}

@app.post("/synthesize")
def synthesize(text: str = Form(...), x_api_key: str | None = Header(default=None)):
    global model
    authorize(x_api_key)
    if not reference_path.is_file():
        raise HTTPException(status_code=409, detail="Upload voice reference first")
    if not text.strip() or len(text) > 700:
        raise HTTPException(status_code=400, detail="Text must be 1-700 characters")
    with lock:
        if model is None:
            model = ChatterboxTurboTTS.from_pretrained(device="cpu", nano=True)
        with torch.inference_mode():
            wav = model.generate(text, audio_prompt_path=str(reference_path))
        out = io.BytesIO()
        torchaudio.save(out, wav.cpu(), model.sr, format="wav")
        return Response(content=out.getvalue(), media_type="audio/wav")
