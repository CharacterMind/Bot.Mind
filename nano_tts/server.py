"""CPU-only Chatterbox Nano voice API. Requires adequate RAM and a voice reference."""
import io
import wave
import inspect
import hmac
import tempfile
import os
import threading
from pathlib import Path

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import Response

app = FastAPI(title="Bot.Mind Chatterbox Nano")
model = None
lock = threading.Lock()
reference_path = Path(os.environ.get("NANO_REFERENCE_WAV", "/tmp/poppy_reference.wav"))
bundled_reference = Path(__file__).resolve().parent / "poppy_reference.wav"
if not reference_path.is_file() and bundled_reference.is_file():
    reference_path = bundled_reference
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
    import torch
    data = await file.read()
    if not data or len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Provide a WAV file smaller than 15 MB")
    reference_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with wave.open(io.BytesIO(data), "rb") as source:
            rate = source.getframerate()
            channels = source.getnchannels()
            if source.getsampwidth() != 2:
                raise ValueError("Expected 16-bit PCM WAV")
            raw = source.readframes(rate * 15)
        audio = torch.frombuffer(bytearray(raw), dtype=torch.int16).float().reshape(-1, channels).T / 32768.0
        if audio.numel() == 0 or rate <= 0:
            raise ValueError("Empty recording")
        audio = audio.mean(dim=0, keepdim=True)
        audio = audio[:, :rate * 15]
        with lock:
            with tempfile.NamedTemporaryFile(dir=reference_path.parent, suffix=".wav", delete=False) as tmp:
                temp_path = Path(tmp.name)
            try:
                with wave.open(str(temp_path), "wb") as target:
                    target.setnchannels(1)
                    target.setsampwidth(2)
                    target.setframerate(rate)
                    target.writeframes((audio.clamp(-1, 0.9999) * 32768).to(torch.int16).numpy().tobytes())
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
    import torch
    import torchaudio
    from chatterbox.tts_turbo import ChatterboxTurboTTS
    with lock:
        if model is None:
            kwargs = {"device": "cpu"}
            if "nano" in inspect.signature(ChatterboxTurboTTS.from_pretrained).parameters:
                kwargs["nano"] = True
            model = ChatterboxTurboTTS.from_pretrained(**kwargs)
        with torch.inference_mode():
            wav = model.generate(text, audio_prompt_path=str(reference_path))
        out = io.BytesIO()
        torchaudio.save(out, wav.cpu(), model.sr, format="wav")
        return Response(content=out.getvalue(), media_type="audio/wav")
