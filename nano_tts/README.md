# Bot.Mind — Chatterbox Nano CPU service

Uses Resemble AI's official 110M-parameter Nano model, not full Chatterbox. The model is loaded on first synthesis to allow health checks before allocating RAM.

## Run
Python 3.11 recommended.

```bash
pip install -r requirements.txt
export NANO_API_KEY="choose-a-long-random-secret"
uvicorn server:app --host 0.0.0.0 --port 8000
```

Run from the nano_tts directory. Requires a host with enough RAM for PyTorch, Nano and voice encoding. **Render Free (512 MB) is not verified and may still fail.**

Upload a clean, permitted WAV voice reference to `POST /reference` (multipart field `file` with `X-API-Key` header). Then POST multipart `text` to `/synthesize` with the same header; response is WAV. GET `/health` reports readiness.

Security: Never expose NANO_API_KEY in client-side JavaScript. Proxy calls through Bot.Mind's authenticated backend. The reference stored under /tmp is ephemeral. This is a starter backend, not a production-ready unlimited service. It has no per-day application quota but hosting may have limits.
